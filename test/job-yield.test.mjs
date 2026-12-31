import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../lib/index.js";

function fixture(config = {}, watched = false) {
  const hooks = {};
  const session = { header: { id: "owner" } };
  const agent = { session, id: session.header.id, inbox: { nextStep: [] } };
  const job = { id: "j", owner: agent.id, status: "running", kind: "bash", label: "private command",
    startedAt: 1000, output: { total: 0 } };
  const goals = { get: () => undefined };
  apply({
    effect: () => () => {},
    on: (event, handler) => { hooks[event] = handler; },
    get: (service) => service === "goals" ? goals : undefined,
    jobs: { get(id, owner) {
      assert.equal(owner, agent.id);
      if (id !== job.id) throw new Error("unknown job");
      return job;
    }, ...(watched ? { events: { subscribe() {} }, readAt() {}, wait() {} } : {}) },
  }, { audit: false, locale: "zh", ...config });
  let id = 0;
  const emit = (type, data) => hooks["session/event"]?.(session, { type, data });
  async function read(wait, { extra = {}, args = {}, siblings = [], skipMessage, nativeError } = {}) {
    const callId = String(++id);
    const content = [{ type: "tool-call", name: "job_output", id: callId }, ...siblings];
    if (!skipMessage) emit("assistant/message", { message: { content } });
    let ended = 0, dispatched = 0;
    const exec = { agent, name: "job_output", callId, concludeTurn() { ended++; },
      arguments: Object.freeze({ job_id: "j", wait, ...args }), ...extra };
    const next = async () => { dispatched++; return { isError: !!nativeError, value: { job: { status: job.status } } }; };
    const result = hooks["tools/execute"] ? await hooks["tools/execute"](exec, next) : await next();
    assert.equal(dispatched + ended, 1);
    assert.equal(result.isError, !!nativeError);
    if (ended) {
      assert.equal(result.value.job.id, job.id);
      assert.equal(result.value.job.status, job.status);
      assert.equal(result.value.job.owner, undefined);
      assert.equal(result.value.job.output, undefined);
    }
    return ended ? "yield" : "native";
  }
  const promote = () => hooks["tools/execute"]({ agent, name: "bash", arguments: {} }, async () => ({ value: { kind: "promoted", jobId: "j" } }));
  return { read, emit, goals, job, agent, session, promote };
}

test("a single wait or repeated empty peek concludes without an error, never logging the label", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "guard-yield-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const auditPath = join(dir, "events");
  const { read, emit } = fixture({ audit: true, auditPath });
  assert.equal(await read(false), "native");
  assert.equal(await read(true), "yield");
  emit("turn/end");
  assert.equal(await read(false), "native");
  assert.equal(await read(false), "yield");
  const log = readFileSync(auditPath, "utf8");
  assert.doesNotMatch(log, /private command/);
  const events = log.trim().split("\n").map((s) => JSON.parse(s));
  assert.deepEqual(events.slice(1).map((e) => [e.event, e.rule]), [["yielded", "job-wait"], ["yielded", "busy-poll"]]);
});

test("never hide new output, progress or a terminal transition", async () => {
  const { read, job } = fixture();
  assert.equal(await read(false), "native");
  job.output.total = 5;
  assert.equal(await read(true), "native");
  assert.equal(await read(false), "native");
  job.progress = "3/5";
  assert.equal(await read(false), "native");
  assert.equal(await read(false), "yield");
  job.status = "stopping";
  assert.equal(await read(false), "native");
  assert.equal(await read(true), "native"); // killed a moment ago: ending the turn would wait for a notice that never comes
  for (job.status of ["completed", "failed", "killed"]) {
    assert.equal(await read(false), "native");
    assert.equal(await read(true), "native");
  }
});

test("no early conclusion across sibling calls, cancellation, user input or delegation", async () => {
  const { read, goals, agent, session } = fixture();
  assert.equal(await read(true, { siblings: [{ type: "tool-call", name: "read", id: "b" }] }), "native");
  assert.equal(await read(true, { skipMessage: true }), "native");
  for (const extra of [{ parent: Symbol() }, { signal: AbortSignal.abort() }, { concludeTurn: undefined }]) {
    assert.equal(await read(true, { extra }), "native");
  }
  agent.inbox.nextStep.push({});
  assert.equal(await read(true), "native");
  agent.inbox.nextStep.pop();
  session.header.delegationDepth = 1;
  assert.equal(await read(true), "native");
  session.header.delegationDepth = 0;
  goals.get = () => ({ phase: "active", activation: "armed" });
  assert.equal(await read(true), "native");
});

test("unknown, malformed and unowned reads reach native validation", async () => {
  const { read, job } = fixture();
  for (const args of [{ job_id: "foreign" }, { wait: "true" }, { timeout_ms: 0 }, { unknown: 1 }]) {
    assert.equal(await read(true, { args }), "native");
  }
  delete job.owner;
  assert.equal(await read(true), "native");
  job.owner = "elsewhere";
  assert.equal(await read(true), "native");
});

test("failed peeks do not count, and a new turn or new job gets its own first read", async () => {
  const { read, job, emit } = fixture();
  assert.equal(await read(false, { nativeError: true }), "native");
  assert.equal(await read(false), "native");
  job.id = "other";
  assert.equal(await read(false, { args: { job_id: job.id } }), "native");
  emit("turn/start");
  assert.equal(await read(false, { args: { job_id: job.id } }), "native");
});

test("per-rule switches, poll window and hosts without automatic wakeup", async () => {
  const waitOff = fixture({ rules: { "job-wait": false } });
  assert.equal(await waitOff.read(true), "native");
  assert.equal(await waitOff.read(false), "native");
  assert.equal(await waitOff.read(false), "yield");
  for (const config of [{ rules: { "busy-poll": false } }, { pollWindowSec: 0 }, { autoYield: false }]) {
    const { read } = fixture(config);
    assert.equal(await read(false), "native");
    assert.equal(await read(false), "native");
    assert.equal(await read(true), config.autoYield === false ? "native" : "yield");
  }
});

test("output the agent already has is not new: a command promoted with output can be yielded at once", async () => {
  const { read, job, promote } = fixture();
  job.output.total = 40;
  await promote();
  assert.equal(await read(true), "yield");
  job.output.total = 41;
  assert.equal(await read(true), "native");
});

test("one look at unread output per turn, then waiting ends the turn", async () => {
  const { read, job, emit } = fixture({}, true);
  job.output.total = 10;
  assert.equal(await read(true), "native");
  job.output.total = 20;
  assert.equal(await read(true), "yield");
  assert.equal(await read(false), "native");
  emit("turn/start");
  assert.equal(await read(true), "yield"); // everything has been read
  job.output.total = 30;
  assert.equal(await read(true), "native");
});
