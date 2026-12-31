// Optional offline integration. DSH_RUNTIME_DIR points to the installed @deepseek-ai/dsh package.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import * as guard from "../lib/index.js";

const dir = process.env.DSH_RUNTIME_DIR;
const scenarios = [
  { name: "wait:true yields and wakes once" },
  { name: "a repeated nonblocking read yields and wakes once", poll: true },
  { name: "completion before idle injects inline output once", early: true },
];

for (const { name, poll, early } of scenarios) {
  test(name, { skip: !dir && "set DSH_RUNTIME_DIR to run with DSH" }, async (t) => {
    const runtime = createRequire(resolve(dir, "package.json"));
    const load = (pkg) => import(pathToFileURL(runtime.resolve("@deepseek-ai/" + pkg)));
    const { Context } = await load("cordis");
    const ctx = new Context();
    t.after(() => ctx.fiber.dispose());

    // Stand in for the model, session log, and agent inbox. DSH owns dispatch and job delivery.
    const id = "test-owner";
    let seq = 0;
    const session = {
      id, header: { id, delegationDepth: 0 },
      append(type, data) {
        const event = { seq: ++seq, type, data };
        ctx.emit("session/event", this, event);
        return event;
      },
    };
    const inbox = { nextStep: [], nextTurn: [], remove() {} };
    const agent = {
      id, ctx, session, inbox, status: "running",
      followup: (msg) => inbox.nextTurn.push(msg),
      inject: (msg) => inbox.nextStep.push(msg),
    };
    ctx.provide("agents", { list: () => [agent], get: (key) => key === id ? agent : undefined });
    ctx.provide("systemPrompt", { tools() {}, section() {}, getSectionOrder: () => 10 });
    await ctx.plugin((await load("dsh-tools")).ToolsService);
    await ctx.plugin((await load("dsh-jobs-local")).LocalJobRegistry, {});
    // DSH 0.3 renamed the native dispatcher.
    await ctx.plugin(await load("dsh-tool-registry-native").catch(() => load("dsh-tool-executor-native")));
    await ctx.plugin(await load("dsh-tool-jobs"), { waitTimeoutMs: 200, inlineOutputBytes: early ? 2048 : 0 });
    await ctx.plugin(guard, { locale: "zh", audit: false, autoYield: true });

    let turn = 1, step = 0;
    const end = () => session.append("turn/end", { turn, reason: { kind: "completed" } });
    session.append("turn/start", { turn });
    const { promise: done, resolve: finish } = Promise.withResolvers();
    let stream;
    const job_id = ctx.jobs.start({
      owner: id, kind: "bash", label: "offline fixture",
      run(handle) {
        stream = handle;
        return { done, cancel: () => finish({ status: "killed" }) };
      },
    });

    async function read(wait, concluded, status) {
      const log = { turn, step: ++step };
      session.append("step/start", log);
      const calls = [{ type: "tool-call", id: `c-${turn}-${step}`, name: "job_output", arguments: JSON.stringify({ job_id, wait }) }];
      session.append("assistant/message", { ...log, message: { role: "assistant", content: calls }, stream: [] });
      const batch = await ctx.tools.execute({ agent, calls, log, signal: AbortSignal.timeout(2000) });
      session.append("step/end", log);
      const { result } = batch.results[0];
      assert.equal(result.isError, false, result.error?.message);
      assert.equal(result.value.job.id, job_id);
      assert.equal(result.value.job.status, status);
      assert.equal(batch.concluded, concluded);
      return result.value.text;
    }

    if (poll) assert.equal(await read(false, false, "running"), "");
    await read(!poll, true, "running");
    assert.equal(inbox.nextTurn.length + inbox.nextStep.length, 0);
    if (!early) {
      end();
      agent.status = "idle";
    }
    stream.append("stdout\n", { channel: "stdout" });
    stream.append("stderr\n", { channel: "stderr" });
    finish({ status: "completed", result: "final result" });
    await setImmediate(); // Let the producer settle without a registry wait that would suppress delivery.
    assert.equal(inbox.nextTurn.length, early ? 0 : 1);
    assert.equal(inbox.nextStep.length, early ? 1 : 0);
    if (!early) {
      agent.status = "running";
      session.append("turn/start", { turn: ++turn });
      step = 0;
    }
    const notice = (early ? inbox.nextStep : inbox.nextTurn).shift();
    assert.equal(notice.source.kind, "tool-jobs");
    assert.ok(notice.content[0].text.includes(job_id));
    session.append("user/message", notice);
    const output = "stdout\n[stderr]\nstderr\nfinal result";
    assert.equal(notice.content[0].text.endsWith(output), !!early);
    assert.equal(await read(true, false, "completed"), early ? "" : output);
    assert.equal(inbox.nextTurn.length + inbox.nextStep.length, 0);
    end();
  });
}
