// Drive the tools/pre-execute hook with a fake DSH context and check the pre-dispatch rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply, resolveLocale } from "../lib/index.js";

const dir = mkdtempSync(join(tmpdir(), "sleep-guard-test-"));
const AUDIT = join(dir, "audit.ndjson");
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

function agent(id, { status = "inactive", parent, origin, depth = 0 } = {}) {
  return { id, status, session: { header: { id, delegationDepth: depth, parentSession: parent, origin: origin ?? (parent ? "subagent" : undefined) } } };
}

/** A fake ctx; returns a function that runs one tool call through the hook and names the outcome. */
function world({ agents = [], jobs = {}, goal = false, rootOf, noAgents = false, config = {} } = {}) {
  let hook;
  const byId = new Map(agents.map((a) => [a.id, a]));
  const services = {
    agents: noAgents ? undefined : { list: () => [...byId.values()], get: (id) => byId.get(id) },
    subagents: rootOf ? { rootOf } : undefined,
    goals: { get: () => (goal ? { phase: "active", activation: "armed" } : undefined) },
  };
  apply({
    on: (name, fn) => { if (name === "tools/pre-execute") hook = fn; },
    get: (name) => services[name],
    jobs: { list: (id) => (jobs[id] ?? []).map(([jid, status]) => ({ id: jid, status })) },
    logger: { warn: () => {} },
  }, { auditPath: AUDIT, locale: "en", ...config });
  return async (exec) => {
    const result = await hook(exec, async () => ({ kind: "allow" }));
    if (result.kind !== "deny") return "allow";
    const r = result.reason;
    return r.includes("syntax error") ? "syntax" : r.includes("waits for") ? "wait-path" : r.includes("huge") ? "wide" : r.includes("wait_agent") ? "agent-wait" : r.includes("sleep") ? "sleep" : "deny?";
  };
}

const root = agent("root", { status: "running" });
const wait = (a = root, extra = {}) => ({ name: "wait_agent", arguments: { timeout_ms: 60000 }, agent: a, callId: "c", ...extra });
const child = (status = "inactive") => agent("c1", { status, parent: "root", depth: 1 });

const CASES = [
  ["wait_agent: no subagent, a background job running", { agents: [root], jobs: { root: [["j1", "running"]] } }, wait(), "allow"],
  ["wait_agent: input already arrived", { agents: [root] }, wait({ ...root, inbox: { nextStep: [{}] } }), "allow"],
  ["wait_agent: no subagent, no job", { agents: [root] }, wait(), "agent-wait"],
  ["wait_agent: only finished jobs", { agents: [root], jobs: { root: [["j1", "completed"]] } }, wait(), "agent-wait"],
  ["wait_agent: a subagent is running", { agents: [root, child("running")] }, wait(), "allow"],
  ["wait_agent: an idle subagent has a running job", { agents: [root, child()], jobs: { c1: [["cj", "running"]] } }, wait(), "allow"],
  ["wait_agent: an idle subagent with no job", { agents: [root, child()] }, wait(), "agent-wait"],
  ["wait_agent: a grandchild is running", { agents: [root, child(), agent("g1", { status: "running", parent: "c1", depth: 2 })] }, wait(), "allow"],
  ["wait_agent: another session's subagent is running", { agents: [root, agent("other", { status: "running" }), agent("x1", { status: "running", parent: "other", depth: 1 })] }, wait(), "agent-wait"],
  ["wait_agent: orphan subagent (parent not loaded) is allowed", { agents: [root, agent("o1", { status: "running", parent: "gone", depth: 1 })] }, wait(), "allow"],
  ["wait_agent: rootOf says the subagent is ours", { agents: [root, agent("r1", { status: "running", origin: "subagent", depth: 1 })], rootOf: (a) => (a.id === "r1" ? root : a) }, wait(), "allow"],
  ["wait_agent: rootOf throws, parentSession chain decides", { agents: [root, child("running")], rootOf: () => { throw new Error("no owner"); } }, wait(), "allow"],
  ["wait_agent: active goal", { agents: [root], goal: true, jobs: { root: [["j1", "running"]] } }, wait(), "allow"],
  ["wait_agent: caller is a subagent", { agents: [root, child("running")] }, wait(child("running")), "allow"],
  ["wait_agent: nested call inside run_code", { agents: [root] }, wait(root, { parent: { callId: "p" } }), "allow"],
  ["wait_agent: no agents service", { agents: [root], noAgents: true }, wait(), "allow"],
  ["wait_agent: rule turned off", { agents: [root], config: { rules: { "agent-wait": false } } }, wait(), "allow"],
  ["job_output wait:true on a running job", { agents: [root], jobs: { root: [["j1", "running"]] } }, { name: "job_output", arguments: { job_id: "j1", wait: true }, agent: root }, "allow"],
  ["job_output wait:true on a finished job", { agents: [root], jobs: { root: [["j1", "completed"]] } }, { name: "job_output", arguments: { job_id: "j1", wait: true }, agent: root }, "allow"],
  ["job_output wait:true during an active goal", { agents: [root], goal: true, jobs: { root: [["j1", "running"]] } }, { name: "job_output", arguments: { job_id: "j1", wait: true }, agent: root }, "allow"],
  ["foreground sleep 20", { agents: [root] }, { name: "bash", arguments: { command: "sleep 20; echo hi" }, agent: root }, "sleep"],
  ["sleep 20 with run_in_background", { agents: [root] }, { name: "bash", arguments: { command: "sleep 20; echo hi", run_in_background: true }, agent: root }, "allow"],
  ["sleep in an MCP *_shell tool", { agents: [root] }, { name: "mcp__box__computer_shell", arguments: { command: "sleep 12; echo waited" }, agent: root }, "sleep"],
  ["fixed-sleep rule turned off", { agents: [root], config: { rules: { "fixed-sleep": false } } }, { name: "bash", arguments: { command: "sleep 20" }, agent: root }, "allow"],
  ["find / in the main session", { agents: [root] }, { name: "bash", arguments: { command: "find / -name x" }, agent: root }, "wide"],
  ["find / in a subagent", { agents: [root, child("running")] }, { name: "bash", arguments: { command: "find / -name x" }, agent: child("running") }, "wide"],
  ["find / on a remote box tool", { agents: [root] }, { name: "mcp__box__shell", arguments: { command: "find / -name x" }, agent: root }, "allow"],
  ["wide-search rule turned off", { agents: [root], config: { rules: { "wide-search": false } } }, { name: "bash", arguments: { command: "find / -name x" }, agent: root }, "allow"],
  ["broken python inside ssh", { agents: [root] }, { name: "bash", arguments: { command: "ssh h 'python3 -c \"print(1\"'" }, agent: root }, "syntax"],
  ["inner-syntax rule turned off", { agents: [root], config: { rules: { "inner-syntax": false } } }, { name: "bash", arguments: { command: "ssh h 'python3 -c \"print(1\"'" }, agent: root }, "allow"],
  ["a loop waits for a missing file, rule switched on", { agents: [root], config: { rules: { "wait-path": true } } }, { name: "bash", arguments: { command: "until [ -f /nonexistent-dir/a.log ]; do sleep 1; done", run_in_background: true }, agent: root }, "wait-path"],
  ["other tools pass", { agents: [root] }, { name: "read", arguments: { file_path: "/x" }, agent: root }, "allow"],
];

for (const [label, w, exec, want] of CASES) {
  test(label, async () => assert.equal(await world(w)(exec), want));
}

test("pre-execute never denies a repeated job read", async () => {
  const run = world({ agents: [root], jobs: { root: [["j1", "running"]] } });
  const exec = { name: "job_output", arguments: { job_id: "j1" }, agent: root };
  assert.equal(await run(exec), "allow");
  assert.equal(await run(exec), "allow");
});

test("audit log records loads, blocks and allowed wait_agent calls", () => {
  const events = readFileSync(AUDIT, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const kinds = new Set(events.map((e) => e.event));
  for (const kind of ["loaded", "blocked", "allowed"]) assert.ok(kinds.has(kind), kind);
  assert.ok(events.find((e) => e.event === "loaded").version);
});

test("audit: false writes nothing", async () => {
  const before = readFileSync(AUDIT, "utf8");
  await world({ agents: [root], config: { audit: false, auditPath: AUDIT } })({ name: "bash", arguments: { command: "sleep 20" }, agent: root });
  assert.equal(readFileSync(AUDIT, "utf8"), before);
});

test("locale: explicit setting wins, auto follows the environment", () => {
  assert.equal(resolveLocale("zh", {}), "zh");
  assert.equal(resolveLocale("en", { LANG: "zh_CN.UTF-8" }), "en");
  assert.equal(resolveLocale("auto", { LANG: "zh_CN.UTF-8" }), "zh");
  assert.equal(resolveLocale("auto", { LANG: "en_US.UTF-8" }), "en");
  assert.equal(resolveLocale("auto", { LC_ALL: "zh_TW.UTF-8", LANG: "en_US.UTF-8" }), "zh");
});

test("zh reasons are Chinese and name the plugin", async () => {
  let hook;
  apply({ on: (n, fn) => { hook = fn; }, get: () => undefined, jobs: { list: () => [] } }, { audit: false, locale: "zh" });
  const result = await hook({ name: "bash", arguments: { command: "sleep 20" }, agent: root }, async () => ({ kind: "allow" }));
  assert.equal(result.kind, "deny");
  assert.match(result.reason, /^\[sleep-guard 已拦截/);
});

test("the same command again goes through, and a quoting error gets advice appended to its output", async () => {
  const hooks = {};
  apply({ on: (n, fn) => { hooks[n] = fn; }, get: () => undefined, jobs: { list: () => [] } }, { audit: false, locale: "zh", rules: { nested: true } });
  const allow = async () => ({ kind: "allow" }), call = (command) => ({ name: "bash", arguments: { command }, agent: root });
  const broken = call("ssh h 'python3 -c \"print(1\"'");
  assert.equal((await hooks["tools/pre-execute"](broken, allow)).kind, "deny");
  assert.equal((await hooks["tools/pre-execute"](broken, allow)).kind, "allow");
  const after = (text, exec = call(`ssh h 'bash -c "echo \\"$x\\""'`)) => hooks["tools/post-execute"](exec, { content: [{ type: "text", text }] }, async () => ({ kind: "accept" }));
  assert.equal((await after("fine")).content, undefined);
  const told = await after("bash: -c: line 1: syntax error near unexpected token `('");
  assert.equal(told.content.length, 2);
  assert.match(told.content[1].text, /套了 2 层（ssh h → bash）[\s\S]*ssh h 'bash -s' < job\.sh/);
  assert.match((await after("71\n", call("ssh h 'nohup ./job.sh > a.log 2>&1 & echo $!'"))).content[1].text, /run_in_background 跑[\s\S]*-F a\.log --pid=71'/);
  assert.deepEqual(await hooks["tools/post-execute"](broken, { content: [] }, async () => ({ kind: "block", feedback: [] })), { kind: "block", feedback: [] });
});

test("auto: refusals, guide and notes follow the latest message of the user, not of the plugin; the guide keeps the first language", async () => {
  const hooks = {}, sections = [];
  const ctx = { on: (n, fn) => { (hooks[n] ??= []).push(fn); }, get: () => undefined, jobs: { list: () => [] },
    inject: (_names, fn) => fn({ systemPrompt: { getSectionOrder: () => 1, section: (s) => sections.push(s) } }) };
  apply(ctx, { audit: false, locale: "auto" });
  const session = { id: "s1", header: { id: "s1", delegationDepth: 0 } }, agent = { id: "s1", session };
  const say = (type, kind, text) => { const m = { role: "user", source: { kind }, content: [{ type: "text", text }] }; for (const fn of hooks["session/event"]) fn(session, { type, data: type === "user/message" ? m : { inserted: [m] } }); };
  const refusal = async () => (await hooks["tools/pre-execute"][0]({ name: "bash", arguments: { command: "sleep 20" }, agent }, async () => ({ kind: "allow" }))).reason;
  say("agent/inbox/spliced", "user", "把测试全部跑一遍");
  assert.match(sections[0].text({ session }), /预计 N 秒/);
  assert.match(await refusal(), /已拦截/);
  say("user/message", "sleep-guard", "Background job x has run for a long time without exiting");
  assert.match(await refusal(), /已拦截/);
  say("user/message", "user", "Now run the slow tests again, please");
  assert.match(await refusal(), /did not run/);
  assert.match(sections[0].text({ session }), /预计 N 秒/);
  assert.equal(typeof sections[0].text({}), "string");
});
