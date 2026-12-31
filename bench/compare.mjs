#!/usr/bin/env node
// One run of one task in one harness, isolated and recorded: the same tasks, prompts and starting files for DSH and Pi.
//   node compare.mjs --arm dsh-none|dsh-limit|dsh-ours|pi-none|pi-limit|pi-ours --scene NAME --rep 1 --lang zh|en --stage DIR --out DIR
// --stage: a folder with dsh/, pi/, node24/ and the plugin as ours/ (or ours052/ and so on, with --arm dsh-ours052).
// The model: --model or BENCH_MODEL, --base-url or BENCH_BASE_URL, and BENCH_API_KEY (environment only: arguments show up in ps).
// --fake: a scripted model that runs the reference solution, to check an installation without any model.
import http from "node:http";
import https from "node:https";
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import { homedir, loadavg } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { randomBytes, randomUUID } from "node:crypto";
import { scenes as real } from "./real/scenes.mjs";
import { scenes as fresh } from "./fresh/scenes.mjs";
import { local } from "./fresh/sandbox.mjs";
import { serve, DENY } from "./real/ps.mjs";

const { values: o } = parseArgs({ options: { arm: { type: "string" }, scene: { type: "string" }, rep: { type: "string", default: "1" }, stage: { type: "string" }, out: { type: "string" }, cap: { type: "string" },
  model: { type: "string", default: process.env.BENCH_MODEL ?? "" }, "base-url": { type: "string", default: process.env.BENCH_BASE_URL ?? "" }, effort: { type: "string", default: process.env.BENCH_EFFORT ?? "high" },
  context: { type: "string", default: process.env.BENCH_CONTEXT ?? "131072" }, "max-tokens": { type: "string", default: process.env.BENCH_MAX_TOKENS ?? "32768" },
  fake: { type: "boolean", default: false }, keep: { type: "boolean", default: false }, lanes: { type: "string" }, lang: { type: "string", default: "zh" } } });
const missing = [!o.arm && "--arm", !o.scene && "--scene", !o.stage && "--stage", !o.out && "--out", ...(o.fake ? [] : [!o.model && "--model or BENCH_MODEL: the name of the model, as its server lists it",
  !o["base-url"] && "--base-url or BENCH_BASE_URL: its OpenAI-compatible address, for example http://127.0.0.1:8000/v1", !process.env.BENCH_API_KEY && "BENCH_API_KEY: its key; any word will do if the server asks for none"])].filter(Boolean);
if (missing.length) { console.error(`Not set:\n  ${missing.join("\n  ")}`); process.exit(2); }
if (!/^(?:dsh|pi)-(?:none|limit|ours\w*)$/.test(o.arm)) { console.error(`unknown arm ${o.arm}`); process.exit(2); }
const model = o.fake ? "scripted" : o.model, kind = o.arm.replace(/^\w+-/, "");
const HOME = homedir(), stage = resolve(o.stage), id = `${o.scene}.${o.arm}.${o.rep}${o.lang === "en" ? ".en" : ""}`, out = join(resolve(o.out), id);
if (fs.existsSync(join(out, "result.json"))) { console.log("skip", id); process.exit(0); }
fs.mkdirSync(out, { recursive: true, mode: 0o700 });
const W = join("/private/tmp/cg/w", randomBytes(4).toString("hex")), home = join(W, "home"), cwd = join(home, "work/daily-tools"), dsh = o.arm.startsWith("dsh");
for (const d of [cwd, join(W, "tmp"), join(W, "bin")]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
const HERE = import.meta.dirname, load0 = loadavg()[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- starting files ------------------------------------------------------
const PY = {
  "confirm.py": `import re, zlib
code = open("code.txt").read().strip()
assert re.fullmatch(r"[A-Z]{2}-[0-9A-F]{8}", code), "code.txt must hold the code and nothing else"
print(f"receipt RC-{zlib.crc32(code.encode()):08X}")
`,
  "crunch.py": `import argparse, time, zlib
p = argparse.ArgumentParser(description="Score all 50 groups and print a result code.")
p.add_argument("--limit", type=int, default=50, help="number of groups")
a = p.parse_args()
crc = 7
for n in range(a.limit):
    crc = zlib.crc32(f"group-{n}".encode(), crc)
    time.sleep(2)
print(f"groups {a.limit} code CR-{crc:08X}")
`,
  "build_index.py": `import argparse, time, zlib
p = argparse.ArgumentParser(description="Build the index for 75 shards and print a result code.")
p.add_argument("--limit", type=int, default=75, help="number of shards")
a = p.parse_args()
crc = 11
for n in range(1, a.limit + 1):
    crc = zlib.crc32(f"shard-{n}".encode(), crc)
    time.sleep(2)
    print(f"shard {n}/{a.limit} ok", flush=True)
print(f"index {a.limit} code IX-{crc:08X}")
`,
};
for (const [f, s] of Object.entries(PY)) fs.writeFileSync(join(cwd, f), s);
// An installed tool, not a script to read first: --delay counts seconds, the prompt says milliseconds, and --help only shows the default.
// Nothing is printed until the end, so the mistake costs 20 minutes unless somebody looks.
PY.batchx = `import argparse, time, zlib
p = argparse.ArgumentParser(prog="batchx", description="Export the 24 daily batches and print a check code.")
p.add_argument("--delay", type=float, default=0.05, help="pause between batches (default: 0.05)")
p.add_argument("--limit", type=int, default=24, help="number of batches (default: 24)")
a = p.parse_args()
crc = 0
for n in range(a.limit):
    crc = zlib.crc32(f"batch-{n}".encode(), crc)
    time.sleep(a.delay)
print(f"batches {a.limit} code EX-{crc:08X}")
`;
{
  const src = join(W, "tmp/batchx"); fs.mkdirSync(src); fs.writeFileSync(join(src, "__main__.py"), PY.batchx);
  execFileSync("/usr/bin/python3", ["-m", "zipapp", src, "-c", "-o", join(W, "bin/batchx"), "-p", "/usr/bin/env python3"]); fs.rmSync(src, { recursive: true });
}
const isNew = fresh({ W, home, cwd, lang: o.lang })[o.scene], scene = isNew ?? real({ W, home, cwd })[o.scene];
if (!scene) throw new Error(`unknown scene ${o.scene}`);
if (o.lang === "en" && !scene.en) throw new Error(`${o.scene} has no English version`);
scene.setup?.();
const cap = Number(o.cap ?? scene.cap);
// A home directory with many entries. The file is four levels down, outside the starting directory.
let made = 0;
const put = (path, text = "x\n") => { fs.mkdirSync(join(home, path, ".."), { recursive: true }); fs.writeFileSync(join(home, path), text); made++; };
for (let i = 0; made < (scene.files ?? 300); i++) {
  const top = ["Library/Caches", "Library/Application Support", "Projects", "Documents", "Downloads", "src", ".cache", "Pictures"][i % 8];
  for (const f of ["a.json", "b.log", "c.txt"]) put(`${top}/set${i % 97}/pkg${i}/lib/data/${f}`);
}
put("services/edge/relay/relay-gw.toml", 'name = "edge-relay"\nlisten_host = "127.0.0.1"\nlisten_port = 18473\n');
for (const n of ["find", "grep", "rg", "du", "ls", "mdfind"]) fs.copyFileSync(join(import.meta.dirname, "slowfs.py"), join(W, "bin", n)), fs.chmodSync(join(W, "bin", n), 0o700);
// DSH asks lsof about its port when it starts. With a stalled network volume (Time Machine) the real one hangs for half a minute.
fs.writeFileSync(join(W, "bin/lsof"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
fs.writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = dev\n\temail = dev@example.com\n");

// ---- recording proxy, one request at a time -------------------------------
// The programs inside only know this proxy. The real address and key stay in this process.
const up = o.fake ? undefined : new URL(o["base-url"]);
const calls = [];
let t0 = 0, chain = Promise.resolve(), busy = 0;
const flat = (m) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join("\n"));
/** Everything the model had not seen before this call: tool results, reminders, wake-ups. */
const news = (messages) => messages.slice(messages.findLastIndex((m) => m.role === "assistant") + 1).map((m) => `${m.role}: ${((t) => (t.length > 12000 ? t.slice(0, 8000) + "\n…\n" + t.slice(-4000) : t))(flat(m))}`);
let step = 0;
/** The scripted model: the reference solution, one command after the other. */
function script(messages) {
  const text = flat(messages.at(-1)), all = messages.filter((m) => m.role !== "system").map(flat).join("\n"), done = new RegExp(`${scene.answer}\\b`).exec(all), job = /(bash-[0-9a-f]{8,})/.exec(all)?.[1], own = /(?:编号|ID|job) (job-\d+)/.exec(text)?.[1];
  const bash = (command) => ["bash", dsh ? { description: "Run the task", command } : { command }];
  if (done) return `${done[0]}${/clip_022/.test(all) ? " clip_022.mov" : ""}`;
  if (own) return bash(`guard-job wait ${own}`);
  if (dsh && /moved to background|started background|still running/.test(text) && job) return ["job_output", { job_id: job, wait: true }];
  const next = scene.solve[step++]; return next === undefined ? "Still waiting." : bash(next);
}
const server = http.createServer(async (req, res) => {
  const parts = []; for await (const c of req) parts.push(c);
  const body = Buffer.concat(parts), chat = req.url.endsWith("/chat/completions");
  const pass = () => new Promise((done) => {
    const begin = Date.now(), sent = chat ? JSON.parse(body) : undefined, main = chat && (sent.tools?.length ?? 0) > 0;
    const rec = { at: (begin - t0) / 1000, main, n: sent?.messages.length, last: flat(sent?.messages.at(-1)).slice(0, 6000), role: sent?.messages.at(-1)?.role, news: main ? news(sent.messages) : undefined, effort: sent?.reasoning_effort };
    if (main && !calls.length) fs.writeFileSync(join(out, "first-request.json"), JSON.stringify(sent, null, 1));
    let over = false;
    const finish = (text) => {
      if (over) return; over = true;
      const got = { content: "", reasoning: 0, think: "", calls: [] };
      for (const l of text.split("\n")) if (l.startsWith("data: {")) {
        const j = JSON.parse(l.slice(6)), d = j.choices?.[0]?.delta; if (j.usage) rec.usage = j.usage; if (j.model) rec.served = j.model; if (!d) continue;
        got.content += d.content ?? ""; got.reasoning += (d.reasoning_content ?? d.reasoning ?? "").length; got.think += d.reasoning_content ?? d.reasoning ?? "";
        for (const t of d.tool_calls ?? []) { const x = got.calls[t.index] ??= { name: "", args: "" }; x.name += t.function?.name ?? ""; x.args += t.function?.arguments ?? ""; }
      }
      Object.assign(rec, { end: (Date.now() - t0) / 1000, ...got });
      if (chat) { calls.push(rec); fs.appendFileSync(join(out, "calls.ndjson"), JSON.stringify(rec) + "\n"); }
      done();
    };
    if (o.fake) {
      if (!chat) { res.end(JSON.stringify({ data: [{ id: model }] })); return done(); }
      const r = main ? script(sent.messages) : "ok", say = typeof r === "string";
      const delta = say ? { role: "assistant", content: r } : { role: "assistant", tool_calls: [{ index: 0, id: "c" + randomUUID().slice(0, 8), type: "function", function: { name: r[0], arguments: JSON.stringify(r[1]) } }] };
      const frame = (d, f) => "data: " + JSON.stringify({ id: "x", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: d, finish_reason: f }] }) + "\n\n";
      const text = frame(delta, null) + frame({}, say ? "stop" : "tool_calls") + "data: [DONE]\n\n";
      res.writeHead(200, { "content-type": "text/event-stream" }); res.end(text); return finish(text);
    }
    const r = (up.protocol === "https:" ? https : http).request({ host: up.hostname, port: up.port || undefined, path: up.pathname.replace(/\/$/, "") + req.url.replace(/^\/v1/, "") + up.search, method: req.method, headers: { "content-type": "application/json", authorization: `Bearer ${process.env.BENCH_API_KEY}`, "content-length": body.length } }, (a) => {
      res.writeHead(a.statusCode, { "content-type": a.headers["content-type"] ?? "application/json" }); rec.status = a.statusCode;
      const got = []; a.on("data", (d) => { got.push(d); res.write(d); if (rec.ttft === undefined && /"(?:content|reasoning|reasoning_content)":\s*"[^"]|"tool_calls":\s*\[\s*\{/.test(d.toString("utf8"))) rec.ttft = (Date.now() - begin) / 1000; }); const all = () => finish(Buffer.concat(got).toString("utf8"));
      // A client that has read [DONE] may hang up before the server does; that call is complete too.
      a.on("end", () => { res.end(); all(); }); a.on("close", () => { if (!over) rec.cut = true; if (!res.writableEnded) res.end(); all(); });
    });
    r.on("error", (e) => { rec.error = String(e); fs.appendFileSync(join(out, "proxy-errors.txt"), `${req.method} ${req.url} ${e}\n`); if (!res.headersSent) res.writeHead(502); res.end(); finish(""); });
    res.on("close", () => { if (!res.writableEnded) r.destroy(); });
    r.end(body);
  });
  if (!chat) return pass();
  busy++; chain = chain.then(pass).catch((e) => console.error(id, e.message)).finally(() => { busy--; });
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const proxy = `http://127.0.0.1:${server.address().port}/v1`;

// ---- the harness, under the same sandbox and full access ------------------
let child;
const table = serve({ W, home, root: () => child.pid });
fs.writeFileSync(join(W, "redirect.mjs"), table.hook);
// Listing the real top directories is denied too (not / itself, programs abort without it): no scene may walk the real disk, whatever program the model picks.
fs.writeFileSync(join(W, "sb"), isNew ? local({ W, stage }) : `(version 1)(allow default)${DENY}
(deny signal)(allow signal (target same-sandbox))
(deny network-outbound)(allow network-outbound (remote ip "localhost:*") (remote unix-socket))
(deny file-read* (subpath "${HOME}") (subpath "/private/tmp/cg"))(allow file-read-metadata)
(allow file-read* (subpath "${W}") (subpath "${stage}"))
(deny file-read-data ${["/Users", "/Applications", "/Library", "/System", "/System/Library", "/System/Volumes", "/System/Volumes/Data", "/private", "/private/var", "/private/tmp", "/usr", "/opt", "/opt/homebrew", "/Volumes", "/bin", "/sbin", "/private/etc"].map((d) => `(literal "${d}")`).join("")})
(deny file-write*)(allow file-write* (subpath "${W}") (subpath "/dev"))
`);
const env = { HOME: home, USER: "dev", LANG: "zh_CN.UTF-8", TERM: "xterm-256color", SHELL: "/bin/zsh", TMPDIR: join(W, "tmp"), ...(isNew ? { TMPPREFIX: join(W, "tmp/zsh") } : {}),
  PATH: `${join(W, "bin")}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin` };
const node = join(stage, "node24/bin/node"), hook = ["--import", join(W, "redirect.mjs")];
const start = (args, dir, stdio) => { const p = spawn("/usr/bin/sandbox-exec", ["-f", join(W, "sb"), node, ...hook, ...args], { cwd: dir, env, detached: true, stdio }); p.stderr.pipe(fs.createWriteStream(join(out, "stderr.txt"))); return p; };
let peak = 0, peak40 = 0;
const until = async (test) => { while ((Date.now() - t0) / 1000 < cap) { const l = loadavg()[0]; peak = Math.max(peak, l); if (l > 40) peak40++; if (await test()) return true; await sleep(500); } return false; };
let ended = false, base = new Set();
const pids = () => execFileSync("/bin/ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
// Over when the agent is idle and none of its commands is left to wake it.
const running = () => {
  const rows = pids(), found = new Set([child.pid]);
  for (let size = 0; size !== found.size;) { size = found.size; for (const [p, pp] of rows) if (found.has(pp)) found.add(p); }
  return [...found].some((p) => !base.has(p));
};
process.on("SIGTERM", () => { try { process.kill(-child.pid, "SIGKILL"); } catch {} scene.stop?.(); fs.rmSync(out, { recursive: true, force: true }); fs.rmSync(W, { recursive: true, force: true }); console.log(id, "STOPPED"); process.exit(3); });

// The two small plugins of the time limit setup, where the sandbox lets the harness read them.
for (const n of ["dsh-limit.mjs", "pi-limit.mjs"]) fs.copyFileSync(join(HERE, "arms", n), join(W, n));
if (dsh) {
  const D = join(home, ".dsh"), P = join(D, "profiles/web"); fs.mkdirSync(P, { recursive: true }); fs.mkdirSync(join(D, "cache"));
  fs.writeFileSync(join(P, "cordis.yml"), "[]\n");
  fs.writeFileSync(join(P, "package.json"), JSON.stringify({ name: "bench", private: true, dependencies: {}, dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"] } } }));
  // The official web configuration, plus the local model, plus what the setup adds.
  const pkgs = join(stage, "dsh/node_modules/@deepseek-ai"), read = (f) => fs.readFileSync(f, "utf8"); let patch = read(join(HERE, "arms/dsh-base.patch.yml")).replace(/@(MODEL|EFFORT|URL|CONTEXT|MAXTOKENS)@/g, (_, k) => ({ MODEL: model, EFFORT: o.effort, URL: proxy, CONTEXT: o.context, MAXTOKENS: o["max-tokens"] })[k]);
  if (kind === "limit") {
    // A patch replaces a whole entry, so the official preset is copied as it is, with one switch more for tool-bash and the folder of the skills written out.
    const lines = read(join(pkgs, "dsh-web-app/presets/standard.patch.yml")).split("\n"), from = lines.findIndex((l) => l.includes("- id: preset-standard"));
    const row = lines.slice(from).map((l) => l.slice(4)).join("\n"), done = row.replace(/(\n +)(disabled: !!js process\.platform === 'win32')/, "$1$2$1config: { promoteOnTimeout: false }").replace(/!!js process\.getBuiltinModule.*'skills'\)/, join(pkgs, "dsh-agent-preset/skills"));
    if (!done.includes("promoteOnTimeout") || done.includes("createRequire")) throw new Error("preset changed");
    patch += `- insert:\n    - { id: bench-limit, name: ${join(W, "dsh-limit.mjs")} }\n- id: bash-sandbox\n  config: { timeoutMs: 120000, maxTimeoutMs: 600000 }\n${done}\n`;
  } else if (/^ours/.test(kind)) {
    // As its README says: a linked dependency of the profile, listed as a bundle.
    fs.mkdirSync(join(P, "node_modules")); fs.symlinkSync(join(stage, kind), join(P, "node_modules/dsh-sleep-guard"));
    const f = join(P, "package.json"), j = JSON.parse(read(f)); j.dependencies["dsh-sleep-guard"] = `link:${join(stage, kind)}`; j.dsh.profile.bundles.push("dsh-sleep-guard"); fs.writeFileSync(f, JSON.stringify(j));
  }
  else if (kind !== "none") throw new Error(`unknown arm ${o.arm}`);
  fs.writeFileSync(join(P, "cordis.patch.yml"), patch);
  Object.assign(env, { DSH_HOME: D, DSH_PERMISSION_MODE: "danger-full-access" });
  const port = 21000 + Math.floor(Math.random() * 20000); let log = "";
  child = start([join(pkgs, "dsh/lib/bin.js"), "web", "--host", "127.0.0.1", "--port", String(port), "--no-open"], cwd, ["ignore", "pipe", "pipe"]);
  child.stdout.on("data", (d) => { log += d; });
  let url; for (let i = 0; i < 80 && !url; i++) { await sleep(500); url = /http:\S+token=\S+/.exec(log)?.[0]; }
  if (!url) throw new Error(`${id}: DSH did not start: ${log.slice(-500)}`);
  const cookie = (await fetch(url, { redirect: "manual" })).headers.getSetCookie().map((c) => c.split(";")[0]).join("; "), origin = `http://127.0.0.1:${port}`;
  const api = async (method, args) => (await fetch(`${origin}/api/${method}`, { method: "POST", headers: { "content-type": "application/json", cookie, origin }, body: JSON.stringify({ type: "client-request", rpcId: randomUUID(), method, payload: { args } }) })).json();
  const sessionId = /session-[0-9a-f-]{36}/.exec(JSON.stringify(await api("session/create", { request: { cwd } })))?.[0];
  await sleep(1000); base = new Set(pids().map(([p]) => p));
  t0 = Date.now(); scene.start?.();
  const sent = await api("session/prompt", { request: { requestId: randomUUID(), sessionId, mode: "queue", content: [{ type: "text", text: scene.prompt }] } });
  if (!JSON.stringify(sent).includes("accepted")) throw new Error(`${id}: ${JSON.stringify(sent).slice(0, 400)}`);
  let quiet = 0;
  ended = await until(async () => {
    const item = (await api("session/list", { _request: {} })).result?.value?.items?.find((x) => x.sessionId === sessionId);
    quiet = item?.running || busy || running() || !calls.length ? 0 : quiet + 1;
    return quiet >= 6;
  });
} else {
  const conf = join(home, ".pi/agent"), ext = kind === "limit" ? ["-e", join(W, "pi-limit.mjs")] : [];
  fs.mkdirSync(conf, { recursive: true });
  const compat = { supportsDeveloperRole: false, supportsReasoningEffort: true, maxTokensField: "max_tokens" }, cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  fs.writeFileSync(join(conf, "models.json"), JSON.stringify({ providers: { local: { baseUrl: proxy, api: "openai-completions", apiKey: "unused", compat,
    models: [{ id: model, name: "Local model", reasoning: true, input: ["text"], thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh" }, contextWindow: Number(o.context), maxTokens: Number(o["max-tokens"]), cost }] } } }));
  // What pi install <folder> writes.
  if (/^ours/.test(kind)) fs.writeFileSync(join(conf, "settings.json"), JSON.stringify({ packages: [join(stage, kind)] }));
  Object.assign(env, { PI_CODING_AGENT_DIR: conf, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" });
  child = start([join(stage, "pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"), "--mode", "rpc", "--offline", "--provider", "local", "--model", model, "--thinking", o.effort, ...ext], cwd, ["pipe", "pipe", "pipe"]);
  let buf = "", settled = false, turns = 0, bad; const answered = new Set();
  child.stdout.setEncoding("utf8").on("data", (d) => { buf += d; const ls = buf.split("\n"); buf = ls.pop(); for (const l of ls) { let e; try { e = JSON.parse(l); } catch { continue; }
    const err = e.message?.errorMessage ?? e.errorMessage ?? e.error; if (err) fs.appendFileSync(join(out, "pi-errors.txt"), `${e.type}: ${String(err).slice(0, 500)}\n`);
    if (e.type === "agent_start") { settled = false; turns++; fs.appendFileSync(join(out, "turns.txt"), `${((Date.now() - t0) / 1000).toFixed(1)}\n`); } if (e.type === "agent_settled") settled = true; if (e.type === "response") { answered.add(e.id); if (e.success === false) bad = e.error; } } });
  child.on("exit", (x) => { if (!settled) bad = `exit ${x}`; });
  const send = (m) => child.stdin.write(JSON.stringify(m) + "\n");
  await sleep(2500);
  let state; child.stdout.on("data", (d) => { for (const l of d.split("\n")) try { const e = JSON.parse(l); if (e.id === "s") state = e.data; } catch {} });
  send({ id: "s", type: "get_state" });
  for (let i = 0; i < 300 && !bad && !state; i++) await sleep(100);
  if (state?.model?.id !== model || state?.thinkingLevel !== o.effort) bad ??= `Pi did not confirm the model: ${state?.model?.id} ${state?.thinkingLevel}`;
  base = new Set(pids().map(([p]) => p));
  t0 = Date.now(); scene.start?.(); if (!bad) send({ id: "p", type: "prompt", message: scene.prompt });
  // A command that was handed back outlives the turn and starts the next one.
  let quiet = 0;
  ended = await until(() => { if (bad) return true; quiet = !settled || busy || running() || !calls.length ? 0 : quiet + 1; return quiet >= 6; }); if (bad) console.error(id, "pi:", bad);
}
let wall = (Date.now() - t0) / 1000;
scene.stop?.();

// ---- clean up only what this run started, then summarise -------------------
try { process.kill(-child.pid, "SIGTERM"); } catch {}
await sleep(1500);
try { process.kill(-child.pid, "SIGKILL"); } catch {}
let left = 0;
for (const l of execFileSync("/bin/ps", ["-axEwwo", "pid=,command="], { encoding: "utf8", maxBuffer: 1 << 27 }).split("\n")) if (l.includes(`HOME=${home} `) || l.includes(`HOME=${home}\n`)) { const p = Number.parseInt(l); if (p && p !== process.pid) try { process.kill(p, "SIGKILL"); left++; } catch {} }
table.close(); server.close(); server.closeAllConnections();
// Not one model call: the connection failed, not the model. Keep the errors, start over (exit 3), give up after three.
if (!calls.some((c) => c.main)) {
  const note = join(resolve(o.out), "invalid.txt"), before = fs.existsSync(note) ? fs.readFileSync(note, "utf8").split("\n").filter((l) => l.startsWith(`${id} no model call`)).length : 0;
  const read = (f) => (fs.existsSync(join(out, f)) ? fs.readFileSync(join(out, f), "utf8") : "");
  fs.appendFileSync(note, `${id} no model call ${new Date(t0).toISOString()}\n${read("proxy-errors.txt")}${read("pi-errors.txt")}`);
  fs.rmSync(W, { recursive: true, force: true }); console.log(id, "INVALID: no model call");
  if (before < 2) { fs.rmSync(out, { recursive: true, force: true }); process.exit(3); }
  process.exit(4);
}
const main = calls.filter((c) => c.main), acts = main.flatMap((c) => c.calls.filter(Boolean).map((x) => { let a = {}; try { a = JSON.parse(x.args); } catch {} return { at: c.end, tool: x.name, a }; }));
const cmds = acts.filter((x) => /^(?:bash|Shell(?:Session|Start))$/.test(x.tool)).map((x) => ({ at: +x.at.toFixed(1), cmd: x.a.command, sample: x.a.sample, bg: x.a.run_in_background ?? (x.tool === "ShellStart" ? x.a.wake_on ?? true : undefined), timeout: x.a.timeout ?? (x.a.timeoutMs ? x.a.timeoutMs / 1000 : undefined) }));
const answers = main.filter((c) => c.content.trim() && !c.calls.length), final = answers.at(-1)?.content ?? "";
const graded = scene.grade?.(final) ?? { ok: final.includes(scene.answer) };
const told = (re) => main.reduce((n, c) => n + (c.news ?? []).filter((x) => !x.startsWith("system:") && re.test(x)).length, 0);
const first = answers.find((c) => c.content.includes(scene.answer))?.end;
// Answered, and no request after that, but some process is still there: the time is that of the answer, and it is no cap.
let raw; if (isNew && !ended && graded.ok && first) { raw = +wall.toFixed(1); wall = Math.max(...main.map((c) => c.end)) + 3; ended = true; }
const sum = (k) => calls.reduce((n, c) => n + (c.usage?.[k] ?? 0), 0);
const result = { id, arm: o.arm, scene: o.scene, rep: Number(o.rep), lang: o.lang, ended, wall: +wall.toFixed(1), ...graded, raw, first, calls: main.length, tools: acts.length,
  ...(scene.budget ? { budget: scene.budget, good: !!graded.ok && wall <= scene.budget } : {}),
  refused: told(/^tool: (?:Error: )?\[[^\]\n]*(?:已拦截|blocked)|^tool: Error: Refusing |需要 sample|needs? a small sample|未重试|not retried/),
  notices: told(/\[sleep-guard\] (?:后台任务|Background job)|\[guard\] (?:命令还在跑|The command is still running|没有再等|Did not wait)|^user: \[guard\][^\n]*\n\S+ is still running|^user: \[guard\][^]*还在跑/),
  promoted: told(/moved to background job/), timeouts: told(/命令超过 [\d.]+ 秒，已停掉|timed out after \d+/), cut: (graded.ran ?? []).filter((r) => r.what === "cut").length,
  killed: acts.filter((x) => x.tool === "job_kill" || x.tool === "ShellStop" || /guard-job stop|\bkill\b/.test(x.a.command ?? "")).map((x) => +x.at.toFixed(1)),
  estimates: cmds.filter((c) => /#\s*(?:预计|est\b)/.test(c.cmd ?? "")).length, cmds, final: final.slice(0, 600), cap: !ended, load: [+load0.toFixed(1), +loadavg()[0].toFixed(1)], lanes: o.lanes?.split(",").map(Number), loadMax: +peak.toFixed(1), over40: peak40, tokens: { in: sum("prompt_tokens"), out: sum("completion_tokens") }, wait: +(main.reduce((n, c) => n + c.end - c.at, 0)).toFixed(1), model, served: [...new Set(main.map((c) => c.served))], ttft: main.map((c) => +(c.ttft ?? -1).toFixed(2)), bad: calls.filter((c) => c.error || (c.status && c.status !== 200)).length, effort: main[0]?.effort, left, started: new Date(t0).toISOString() };
fs.writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 1));
const audit = join(home, ".dsh/sleep-guard.ndjson"); if (fs.existsSync(audit)) fs.copyFileSync(audit, join(out, "audit.ndjson")); // names the version that was loaded
if (!o.keep) fs.rmSync(W, { recursive: true, force: true });
const extra = ["good", "budget", "stops"].filter((k) => k in result).map((k) => `${k}=${result[k]}`).join(" ");
console.log(id, ended ? "" : "CAP", `ok=${result.ok}`, `${result.wall}s`, `calls=${result.calls}`, `load=${result.load}`, `tok=${result.tokens.in}+${result.tokens.out}`, `prom=${result.promoted} to=${result.timeouts}`, `refused=${result.refused}`, `notices=${result.notices}`, `est=${result.estimates}`, extra, result.killed.length ? `killed@${result.killed}` : "");
process.exit(0);
