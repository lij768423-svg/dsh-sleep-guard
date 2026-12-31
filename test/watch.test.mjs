// What counts as worth telling the agent, and delivery through a real DSH job registry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import * as guard from "../lib/index.js";
import { overtimeAt } from "../lib/advice.js";
import { breakFixes, NESTED } from "./broken-fixes.mjs";
import { etaSeconds, heard, judge, newState, saidSeconds, scanText, WATCH_DEFAULTS } from "../lib/output.js";

/** Feed [second, text] output to a job started at 0 and return the first finding by `until`. */
function run(output, until, cfg = WATCH_DEFAULTS) {
  const state = { startedAt: 0, lastOutputAt: 0, carry: "", errors: 0, counters: [] };
  for (let now = 0; now <= until; now++) {
    for (const [at, text] of output) if (at === now) { state.lastOutputAt = now; scanText(state, text, now); }
    const found = judge(state, now, cfg);
    if (found) return [found.rule, now];
  }
  return undefined;
}

const every = (step, until, line) => Array.from({ length: Math.floor(until / step) }, (_, i) => [(i + 1) * step, line(i + 1)]);
const CASES = [
  ["an error, then silence", [[3, "Traceback (most recent call last):\n  File x\nValueError: bad\n"]], 60, ["early-error", 8]],
  ["usage text without a newline", [[1, "usage: train.py [-h] --data DATA"]], 60, ["early-error", 6]],
  ["the same error on every retry", every(2, 60, () => "curl: (7) Connection refused\n"), 60, ["early-error", 15]],
  ["one error in output that keeps flowing", [[2, "ModuleNotFoundError: No module named 'x'\n"], ...every(1, 300, (n) => `step ${n}\n`)], 300, undefined],
  ["log levels and words are not errors", [[2, "[1:ERROR:dbus/bus.cc:405] Failed to connect\n0 errors, error rate 0.1\n"]], 300, undefined],
  ["90 silent seconds", [], 90, undefined],
  ["silent for good: reported at ten minutes", [], 700, ["stalled", 600]],
  ["a server goes quiet", [[2, "Uvicorn running on http://127.0.0.1:8000\n"]], 3600, undefined],
  ["steady output for half an hour", every(5, 1800, (n) => `epoch ${n}\n`), 1800, undefined],
  ["batch size far too small", [[0, "done 10/2400\n"], ...every(50, 400, (n) => `done ${n * 10 + 10}/2400\n`)], 400, ["slow-progress", 15]],
  ["a healthy counter", every(1, 100, (n) => `${n}/100\n`), 100, undefined],
  ["dates, paths and test totals are not counters", [[2, "2026/12/29 10/11/2026 a/1/5000 http://h/1/3000 v1.2/40\n"]], 500, undefined],
];
for (const [name, output, until, want] of CASES) test(name, () => assert.deepEqual(run(output, until), want));

test("eta uses the measured rate, not the slow start", () => {
  assert.equal(etaSeconds([{ n: 1, total: 101, at: 1 }], 20), 2000);
  assert.equal(etaSeconds([{ n: 1, total: 101, at: 20 }, { n: 51, total: 101, at: 30 }], 30), 10);
  assert.equal(etaSeconds([], 5), undefined);
});

const dir = process.env.DSH_RUNTIME_DIR;
async function world(t, config, { status = "idle", depth = 0, label = "python3 job.py", attached = false } = {}) {
  const runtime = createRequire(resolve(dir, "package.json"));
  const load = (pkg) => import(pathToFileURL(runtime.resolve("@deepseek-ai/" + pkg)));
  const ctx = new (await load("cordis")).Context();
  t.after(() => ctx.fiber.dispose());
  const got = [];
  const session = { id: "o", header: { id: "o", delegationDepth: depth }, append() {} };
  const agent = { id: "o", ctx, session, status,
    inbox: { nextStep: [], remove: (id) => got.push(["removed", id]) },
    followup: (m) => got.push(["woken", m]), inject: (m) => got.push(["injected", m]) };
  ctx.provide("agents", { list: () => [agent], get: (id) => (id === "o" ? agent : undefined) });
  await ctx.plugin((await load("dsh-jobs-local")).LocalJobRegistry, {});
  ctx.jobs.attachController("test");
  const plugin = ctx.plugin(guard, { locale: "zh", audit: false, errorQuietSec: 0.1, stallMin: 0.02, ...config });
  await plugin;
  let finish, out;
  const id = ctx.jobs.start({ owner: "o", kind: "bash", label, ...attached ? { attached } : {}, run(handle) {
    out = handle;
    const { promise, resolve: done } = Promise.withResolvers();
    finish = done;
    return { done: promise, cancel: () => done({ status: "killed" }) };
  } });
  return { ctx, agent, got, id, out, finish, plugin };
}
const skip = !dir && "set DSH_RUNTIME_DIR to run with DSH";

test("an idle agent is woken once with the error; a waiting call returns the running job", { skip }, async (t) => {
  const w = await world(t, { stallMin: 60 });
  w.out.append("Traceback (most recent call last):\n");
  const started = Date.now();
  const view = await w.ctx.jobs.wait(w.id, 30000, "o");
  assert.equal(view.status, "running");
  assert.ok(Date.now() - started < 4000);
  await delay(2200);
  assert.deepEqual(w.got.map(([how]) => how), ["woken"]);
  assert.match(w.got[0][1].content[0].text, /报错：Traceback/);
  // The model's cursor has not moved.
  assert.equal(w.ctx.jobs.read(w.id, "o").chunks.length, 1);
  w.finish({ status: "completed" });
  await delay(20);
  assert.equal(w.got[1][0], "removed");
});

test("silence is reported once to a busy agent and never restarts an idle subagent", { skip }, async (t) => {
  const busy = await world(t, {}, { status: "running" });
  const child = await world(t, {}, { depth: 1 });
  await delay(4200);
  assert.deepEqual(busy.got.map(([how]) => how), ["injected"]);
  assert.deepEqual(child.got, []);
});

test("a normal wait still ends with the job, times out and aborts as before; unloading restores it", { skip }, async (t) => {
  const w = await world(t, { stallMin: 60 });
  assert.equal((await w.ctx.jobs.wait(w.id, 50, "o")).status, "running");
  await assert.rejects(w.ctx.jobs.wait(w.id, 5000, "o", AbortSignal.timeout(50)), { name: "AbortError" });
  setTimeout(() => w.finish({ status: "completed" }), 50);
  assert.equal((await w.ctx.jobs.wait(w.id, 5000, "o")).status, "completed");
  assert.ok(Object.hasOwn(w.ctx.jobs, "wait"));
  await w.plugin.dispose();
  assert.ok(!Object.hasOwn(w.ctx.jobs, "wait"));
});

test("overtime: reminded past the estimate; without one only when long and silent", () => {
  const over = (command, output, until) => {
    const state = { startedAt: 0, lastOutputAt: 0, carry: "", errors: 0, counters: [], over: overtimeAt(command) };
    for (let now = 0; now <= until; now++) {
      for (const [at, text] of output) if (at === now) { state.lastOutputAt = now; scanText(state, text, now); }
      const found = judge(state, now, WATCH_DEFAULTS);
      if (found) return [found.rule, now];
    }
    return undefined;
  };
  const busy = every(5, 500, (n) => `row ${n}\n`);
  assert.deepEqual(over("# 预计 20 秒\npython3 a.py", busy, 500), ["overtime", 40]);
  assert.deepEqual(over("python3 a.py", [], 500), ["overtime", 90]);
  assert.equal(over("python3 a.py", busy, 500), undefined);
  assert.equal(over("npm run build", [], 500), undefined);
  assert.deepEqual(over("scp a.txt box:b/ && ssh box ./run b/a.txt", [], 500), ["overtime", 150]);
  assert.deepEqual(over("timeout 600 bash -c 'until grep -q READY run.log; do sleep 5; done'", busy, 500), ["loop-check", 90]);
});

test("a named time counts even if the output looks like that of a server: reminded once when it is over, never again", () => {
  const told = (command, line) => {
    const state = newState(command, overtimeAt(command), 0), got = [];
    for (let now = 0; now <= 4000; now++) {
      if (now === 2) { state.lastOutputAt = now; scanText(state, line, now); }
      if (now === 60) heard(state, now, "预计还要 5 分钟");
      const found = judge(state, now, WATCH_DEFAULTS);
      if (found) got.push([found.rule, now]);
    }
    return got;
  };
  for (const line of ["listening on port 8080\n", "Serving HTTP on 0.0.0.0\n"]) for (const note of ["# 预计 20 秒", "# est 20s"]) {
    assert.deepEqual(told(`${note}\npython3 a.py`, line), [["overtime", 40]], note + line);
    assert.deepEqual(told("python3 a.py", line), []);
  }
  assert.deepEqual(told("# est 20s\npython3 -m http.server", ""), [["overtime", 40]]);
  assert.deepEqual(told("python3 -m http.server", ""), []);
});

test("DSH: the same with a real job, in both languages", { skip }, async (t) => {
  const make = (label, locale) => world(t, { stallMin: 0.03, overMinSec: 0.5, locale }, { label });
  const [zh, en, plain] = await Promise.all([make("# 预计 0.5 秒\npython3 a.py", "zh"), make("# est 0.5s\npython3 a.py", "en"), make("python3 a.py", "zh")]);
  for (const w of [zh, en, plain]) w.out.append("listening on port 8080\n");
  await delay(5200);
  assert.deepEqual([zh, en, plain].map((w) => w.got.length), [1, 1, 0]);
  assert.match(zh.got[0][1].content[0].text, /你预计/);
  assert.match(en.got[0][1].content[0].text, /you expected/);
});

test("a command started in the foreground was meant to end: reminded once at the usual time, server or not", () => {
  const told = (command, output, foreground) => {
    const state = Object.assign(newState(command, overtimeAt(command), 0), { foreground }), got = [];
    for (let now = 0; now <= 4000; now++) {
      for (const [at, text] of output) if (at === now) { state.lastOutputAt = now; scanText(state, text, now); }
      if (now === 200) heard(state, now, "预计还要 5 分钟");
      const found = judge(state, now, WATCH_DEFAULTS);
      if (found) got.push([found.rule, now]);
    }
    return got;
  };
  const line = [[2, "listening on port 8080\n"]];
  for (const [command, output, want] of [["python3 a.py", line, ["overtime", 90]], ["python3 -m http.server", [], ["overtime", 90]], ["ssh -N -L 1:b:2 box", [], ["overtime", 90]], ["python3 a.py", [[50, "Serving HTTP on 0.0.0.0\n"]], ["overtime", 95]],
    ["npm run dev", [[2, "Local: http://localhost:5173\n"]], ["overtime", 90]], ["npm run build && npm run preview", [[2, "Local: http://localhost:4173\n"]], ["stalled", 602]]]) {
    assert.deepEqual(told(command, output, true), [want], command);
    assert.deepEqual(told(command, output, false), [], command);
  }
  // Not a server: as before, wherever it was started.
  for (const command of ["python3 a.py", "npm run build", "# est 20s\npython3 a.py"]) assert.deepEqual(told(command, [], true), told(command, [], false), command);
});

test("DSH: a foreground command that moved to the background is reminded once, one started there is not", { skip }, async (t) => {
  const make = (locale, attached, label = "python3 a.py") => world(t, { stallMin: 60, unstatedSec: 2, unstatedQuietSec: 1, againSec: 1, locale }, { label, attached });
  const all = await Promise.all([make("zh", true), make("en", true), make("zh", true, "python3 -m http.server"), make("zh", false), make("zh", false, "python3 -m http.server")]);
  for (const w of all) w.out.append("listening on port 8080\n");
  await delay(500);
  for (const w of all.slice(0, 3)) w.ctx.jobs.detach(w.id, "o"); // what DSH does when the wait in front is over
  await delay(6000);
  assert.deepEqual(all.map((w) => w.got.length), [1, 1, 1, 0, 0]);
  assert.match(all[0].got[0][1].content[0].text, /还没结束/);
  assert.match(all[1].got[0][1].content[0].text, /is not done/);
});

test("still silent after the reminder: once more after 75 seconds, then never again", () => {
  const told = (command, output = [], until = 3000, say = {}, looked = true) => {
    const state = Object.assign(newState(command, overtimeAt(command), 0), { looked }), got = [];
    for (let now = 0; now <= until; now++) {
      for (const [at, text] of output) if (at === now) { state.lastOutputAt = now; scanText(state, text, now); }
      if (say[now]) heard(state, now, say[now]);
      const found = judge(state, now, WATCH_DEFAULTS);
      if (found) got.push([found.rule, now, !!found.again]);
    }
    return got;
  };
  assert.deepEqual(told("render a.html"), [["overtime", 90, false], ["stalled", 165, true]]);
  assert.deepEqual(told("# 预计 15 秒\nrender a.html"), [["overtime", 30, false], ["stalled", 105, true]]);
  assert.deepEqual(told("render a.html", [[120, "page 1\n"]]), [["overtime", 90, false], ["stalled", 720, false]]);
  assert.deepEqual(told("until test -f x; do sleep 5; done"), [["loop-check", 90, false], ["stalled", 600, false]]);
  assert.deepEqual(told("npm run build"), [["stalled", 600, false]]);
  // Before the agent has looked itself its word about the time does not count: once more after 75 seconds.
  assert.deepEqual(told("while pgrep -f a.py; do sleep 5; done", [], 500, { 100: "预计还要 8 分钟" }, false), [["loop-check", 90, false], ["loop-check", 165, true]]);
  // The same error again and again with other lines in between: once, at the third.
  const busy = Array.from({ length: 20 }, (_, i) => [i * 15 + 1, `HTTP 429: too many open places, 3 is the limit\nopening try ${i + 1} failed, retrying in 15 s\nstill here\n`]);
  assert.deepEqual(told("labtool run", busy, 85), [["early-error", 31, false]]);
  assert.deepEqual(told("labtool run", Array.from({ length: 5 }, (_, i) => [i * 15 + 1, `case_${i} FAILED\ncase ok\ncase ok\n`]), 85), []);
  // A loop that does not look for errors gets one more look halfway to the time named; one that does is left alone.
  assert.deepEqual(told("while pgrep -f a.py; do sleep 5; done", [], 500, { 100: "预计还要 8 分钟" }), [["loop-check", 90, false], ["loop-check", 330, false]]);
  assert.deepEqual(told("until grep -qE 'DONE|Error' a.log; do sleep 5; done", [], 500, { 100: "预计还要 8 分钟" }), [["loop-check", 90, false]]);
  // It named the time left: nothing before that, whatever it is that runs. A normal run of 5 to 8 minutes is reported once.
  assert.deepEqual(told("render a.html", [], 470, { 100: "进程在动，预计还要 6 分钟。" }), [["overtime", 90, false]]);
  assert.deepEqual(told("# 预计 7 分钟\nrender a.html", [], 480), []);
  assert.deepEqual(told("render a.html", [], 900, { 100: "还在渲染，预计还要约 3-5 分钟" }), [["overtime", 90, false], ["overtime", 460, false], ["stalled", 535, true]]);
  // An error is told at once, the same one never again; a very long time still has the ten silent minutes.
  assert.deepEqual(told("render a.html", [[200, "Traceback (most recent call last):\n"], [260, "Traceback (most recent call last):\n"]], 400, { 100: "预计还要 1 小时" }), [["overtime", 90, false], ["early-error", 205, false], ["stalled", 335, true]].slice(0, 2));
  assert.deepEqual(told("render a.html", [], 3000, { 100: "预计还要 2 小时" }), [["overtime", 90, false], ["stalled", 600, false]]);
  assert.equal(told("render a.html", [], 30000, Object.fromEntries(Array.from({ length: 500 }, (_, i) => [i * 60, "预计还要 1 分钟"]))).length, WATCH_DEFAULTS.maxTold);
});

test("the time left is read from what the agent tells the user", () => {
  for (const [text, want] of [["预计还要 5 分钟", 300], ["构建还在跑，预计还要约 3～5 分钟，跑完告诉你", 300], ["还需要 90 秒", 90], ["about 10 more minutes", 600], ["Another 2 hours", 7200],
    ["已经跑了大约 2 分钟，还在等", undefined], ["预计很快结束；3 个页面", undefined], ["等它跑完", undefined]]) assert.equal(saidSeconds(text), want, text);
});

test("the second reminder wakes an agent that has ended its turn", { skip }, async (t) => {
  const w = await world(t, { stallMin: 60, overMinSec: 0.5, againSec: 1 }, { label: "# 预计 0.5 秒\nrender a.html" });
  await delay(4500);
  assert.deepEqual(w.got.map(([how]) => how), ["woken", "woken"]);
  assert.match(w.got[1][1].content[0].text, /多半卡死[\s\S]*job_kill/);
});

test("DSH: the time left in the agent's own words keeps the second reminder away", { skip }, async (t) => {
  const w = await world(t, { stallMin: 60, overMinSec: 0.5, againSec: 1 }, { label: "# 预计 0.5 秒\nrender a.html" });
  await delay(1500);
  await w.ctx.parallel("session/event", w.agent.session, { type: "assistant/message", data: { message: { content: [{ type: "text", text: "还在渲染，预计还要 5 分钟。" }] } } });
  await delay(3000);
  assert.equal(w.got.length, 1);
});

test("long-run through DSH: the wait ends early once, the advice is in the result, the job goes on", { skip }, async (t) => {
  const command = "# 预计 20 分钟\nloadgen --pause 50", w = await world(t, { stallMin: 60, longNoticeSec: 1 }, { label: command, status: "running" });
  assert.equal((await w.ctx.jobs.wait(w.id, 30000, "o")).status, "running");
  const after = () => w.ctx.waterfall("tools/post-execute", { name: "bash", arguments: { command }, agent: w.agent }, { content: [{ type: "text", text: "still running" }] }, async () => ({ kind: "accept" }));
  assert.match((await after()).content[1].text, /20 分钟[\s\S]*--pause 50[\s\S]*job_kill/);
  assert.equal((await after()).content, undefined);
  assert.equal(w.got.length, 0);
  assert.equal(w.ctx.jobs.get(w.id, "o").status, "running");
});

test("long-run: nothing for a finished job or when switched off", { skip }, async (t) => {
  const command = "# 预计 20 分钟\nloadgen --pause 50";
  for (const config of [{}, { rules: { "long-run": false } }]) {
    const w = await world(t, { stallMin: 60, longNoticeSec: 1, ...config }, { label: command, status: "running" });
    if (!config.rules) { w.finish({ status: "completed", exitCode: 0 }); await delay(50); }
    const r = await w.ctx.waterfall("tools/post-execute", { name: "bash", arguments: { command }, agent: w.agent }, { content: [] }, async () => ({ kind: "accept" }));
    assert.equal(r.content, undefined);
  }
});

test("overtime through DSH: the wait ends, the note has the estimate and fixes, a killed command is not rerun", { skip }, async (t) => {
  const w = await world(t, { stallMin: 60, overMinSec: 0.5 }, { label: "# 预计 0.5 秒\npython3 job.py --delay 50" });
  assert.equal((await w.ctx.jobs.wait(w.id, 30000, "o")).status, "running");
  assert.match(w.got[0][1].content[0].text, /你预计 1 秒[\s\S]*没有任何输出[\s\S]*--delay 50[\s\S]*job_kill/);
  const ask = (command) => w.ctx.waterfall("tools/pre-execute", { name: "bash", arguments: { command }, agent: w.agent }, async () => ({ kind: "allow" }));
  assert.match((await ask("python3 job.py --delay 50")).reason, /还在后台跑/);
  w.ctx.jobs.kill(w.id, "o");
  await delay(50);
  assert.match((await ask("python3 job.py --delay 50")).reason, /原样重跑/);
  const tool = (name, isError) => w.ctx.waterfall("tools/post-execute", { name, arguments: {}, agent: w.agent }, { content: [], isError }, async () => ({ kind: "accept" }));
  await tool("edit", true); await tool("read", false);
  assert.match((await ask("python3 job.py --delay 50")).reason, /原样重跑/);
  await tool("edit", false);
  assert.equal((await ask("python3 job.py --delay 50")).kind, "allow");
  assert.equal((await ask("python3 job.py --delay 0.05")).kind, "allow");
  assert.equal((await ask("# 预计 60 秒，因为 数据多\npython3 job.py --delay 50")).kind, "allow");
});

test("early-error: nearly every item fails, not just a few", () => {
  const run = (line, until = 60) => { const state = { startedAt: 0, lastOutputAt: 0, carry: "", errors: 0, counters: [] };
    for (let now = 1; now <= until; now++) { state.lastOutputAt = now; scanText(state, line(now), now); const found = judge(state, now, WATCH_DEFAULTS); if (found) return [found.rule, now]; } };
  assert.deepEqual(run((n) => `item ${n} FAILED: field is missing\n`), ["early-error", 15]);
  assert.equal(run((n) => (n % 3 ? `item ${n} ok\n` : `item ${n} FAILED: x\n`)), undefined);
  assert.equal(run((n) => `step ${n}: failed 0\n`), undefined);
  assert.deepEqual(run((n) => `poll ${n} last='ERROR: cache is full, waiting'\n`), ["early-error", 15]);
  assert.equal(run((n) => (n === 5 ? "poll 5 last='ERROR: x y'\n" : `poll ${n} ok\n`)), undefined);
  assert.equal(run((n) => `[${n}:ERROR:gpu_init.cc(523)] no display\n`), undefined);
});

test("one line that starts with ERROR: and then silence is reported at once", () => {
  const at = (line) => {
    const state = newState("ssh box 'tail -n +1 -F build.log --pid=12'", undefined, 0);
    scanText(state, `[ 5/24] target_05 built\n${line}\n`, 6); state.lastOutputAt = 6;
    return judge(state, 12, WATCH_DEFAULTS)?.rule;
  };
  assert.equal(at("ERROR: compiler cache /tmp/cc is full, waiting for space"), "early-error");
  assert.equal(at("ERROR:gpu_init.cc(523) Passthrough is not supported"), undefined);
  assert.equal(at("0 ERROR: none so far"), undefined);
});

test("escaped quotes over several layers: the reminder comes and the waiting call gets the running job", { skip }, async (t) => {
  for (const [locale, want] of [["zh", /还没结束[\s\S]*引号套了多层[\s\S]*job\.sh/], ["en", /is not done[\s\S]*Quotes over several layers[\s\S]*job\.sh/]]) {
    const w = await world(t, { stallMin: 60, unstatedSec: 1, unstatedQuietSec: 0, locale }, { label: NESTED, status: "running", attached: true });
    const started = Date.now(), view = await w.ctx.jobs.wait(w.id, 6000, "o");
    assert.equal(view.status, "running");
    assert.ok(Date.now() - started < 4000, "handed back by the reminder, not by the limit of the wait");
    assert.deepEqual(w.got.map(([how]) => how), ["injected"]);
    assert.match(w.got[0][1].content[0].text, want);
  }
});

test("suggestions that fail: the reminder goes out without them, and the error is on record", { skip }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "guard-audit-")), auditPath = join(dir, "audit.ndjson");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  breakFixes(t);
  for (const [config, label, output, want] of [
    [{ unstatedSec: 1, unstatedQuietSec: 0 }, "python3 a.py", "", /还没结束[\s\S]*先看它占不占 CPU、写的文件变没变。\n都没动/],
    [{}, "python3 a.py", "Traceback (most recent call last):\n", /报错：Traceback[\s\S]*不要反复查询。\n最近输出/],
  ]) {
    const w = await world(t, { stallMin: 60, audit: true, auditPath, ...config }, { label, status: "running", attached: true });
    if (output) w.out.append(output);
    const view = await w.ctx.jobs.wait(w.id, 6000, "o");
    assert.equal(view.status, "running");
    assert.equal(w.got.length, 1);
    assert.match(w.got[0][1].content[0].text, want);
    assert.doesNotMatch(w.got[0][1].content[0].text, /可以这样查|undefined/);
  }
  const log = readFileSync(auditPath, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.event === "advice-failed");
  assert.deepEqual(log.map((e) => [e.session, e.error]), [["o", "broken on purpose"], ["o", "broken on purpose"]]);
});
