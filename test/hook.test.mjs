// Drive the tools/pre-execute hook with a fake DSH context and check every rule end to end.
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
    return r.includes("wait_agent") ? "agent-wait" : r.includes("wait: true") ? "job-wait"
      : r.includes("reading it again") ? "busy-poll" : r.includes("sleep") ? "sleep" : "deny?";
  };
}

const root = agent("root", { status: "running" });
const wait = (a = root, extra = {}) => ({ name: "wait_agent", arguments: { timeout_ms: 60000 }, agent: a, callId: "c", ...extra });
const child = (status = "inactive") => agent("c1", { status, parent: "root", depth: 1 });

const CASES = [
  ["wait_agent: no subagent, a background job running", { agents: [root], jobs: { root: [["j1", "running"]] } }, wait(), "agent-wait"],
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
  ["job_output wait:true on a running job", { agents: [root], jobs: { root: [["j1", "running"]] } }, { name: "job_output", arguments: { job_id: "j1", wait: true }, agent: root }, "job-wait"],
  ["job_output wait:true on a finished job", { agents: [root], jobs: { root: [["j1", "completed"]] } }, { name: "job_output", arguments: { job_id: "j1", wait: true }, agent: root }, "allow"],
  ["job_output wait:true during an active goal", { agents: [root], goal: true, jobs: { root: [["j1", "running"]] } }, { name: "job_output", arguments: { job_id: "j1", wait: true }, agent: root }, "allow"],
  ["foreground sleep 20", { agents: [root] }, { name: "bash", arguments: { command: "sleep 20; echo hi" }, agent: root }, "sleep"],
  ["sleep 20 with run_in_background", { agents: [root] }, { name: "bash", arguments: { command: "sleep 20; echo hi", run_in_background: true }, agent: root }, "allow"],
  ["sleep in an MCP *_shell tool", { agents: [root] }, { name: "mcp__box__computer_shell", arguments: { command: "sleep 12; echo waited" }, agent: root }, "sleep"],
  ["fixed-sleep rule turned off", { agents: [root], config: { rules: { "fixed-sleep": false } } }, { name: "bash", arguments: { command: "sleep 20" }, agent: root }, "allow"],
  ["other tools pass", { agents: [root] }, { name: "read", arguments: { file_path: "/x" }, agent: root }, "allow"],
];

for (const [label, w, exec, want] of CASES) {
  test(label, async () => assert.equal(await world(w)(exec), want));
}

test("busy-poll: the same running job read twice within the window", async () => {
  const run = world({ agents: [root], jobs: { root: [["j1", "running"]] } });
  const exec = { name: "job_output", arguments: { job_id: "j1" }, agent: root };
  assert.equal(await run(exec), "allow");
  assert.equal(await run(exec), "busy-poll");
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
