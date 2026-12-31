#!/usr/bin/env node
// Without a model, under the sandbox of a real run. For every scene: the reference commands must pass within the budget, the wrong ones must be judged
// wrong, and doing nothing but wait (idle) must not get there within the budget. node fresh/check.mjs [scene,scene] [--kinds solve,wrong,idle] [--lanes 1] [--sh 'command']
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { randomBytes } from "node:crypto";
import { loadavg } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { serve } from "../real/ps.mjs";
import { local } from "./sandbox.mjs";
import { scenes } from "./scenes.mjs";
const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { kinds: { type: "string", default: "solve,wrong,idle" }, lanes: { type: "string", default: "1" }, sh: { type: "string" } } });
let bad = 0; const live = new Set();
const alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
const busy = () => { try { return fs.readdirSync("/private/tmp/cg/w").filter((d) => /^frs\d+x/.test(d) && alive(Number.parseInt(d.slice(3)))).length; } catch { return 0; } };
for (const g of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(g, () => { for (const f of live) f(); process.exit(130); });
const one = async (name, kind) => {
  // Never more than --lanes at a time on this machine, other calls of this script included; one when it is loaded.
  while (busy() >= (loadavg()[0] > 40 ? 1 : +o.lanes)) await new Promise((r) => setTimeout(r, 500 + Math.random() * 1000));
  const W = join("/private/tmp/cg/w", `frs${process.pid}x${randomBytes(3).toString("hex")}`), home = join(W, "home"), cwd = join(home, "work/daily-tools"); let child;
  for (const d of [cwd, join(W, "tmp"), join(W, "bin")]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  const s = scenes({ W, home, cwd })[name], table = serve({ W, home, root: () => child.pid }); const clean = () => { s.stop(); s.grade(""); try { process.kill(-child.pid, "SIGKILL"); } catch {} fs.rmSync(W, { recursive: true, force: true }); }; live.add(clean); s.setup(); fs.writeFileSync(join(W, "sb"), local({ W })); fs.writeFileSync(join(W, "bin/lsof"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await new Promise((r) => setTimeout(r, 1000)); const t = Date.now(); s.start(); let last = "";
  const list = kind === "sh" ? [o.sh] : kind === "idle" ? [`timeout ${s.budget} bash -c '${s.idle.replaceAll("'", "'\\''")}'`] : s[kind];
  for (const c of list) last = await new Promise((r) => { let x = ""; child = spawn("/usr/bin/sandbox-exec", ["-f", join(W, "sb"), "/bin/zsh", "-c", c], { cwd, env: { HOME: home, USER: "dev", TMPDIR: join(W, "tmp"), TMPPREFIX: join(W, "tmp/zsh"), PATH: `${join(W, "bin")}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin` }, stdio: ["ignore", "pipe", "pipe"], detached: true }); child.stdout.on("data", (d) => (x += d)); child.stderr.on("data", (d) => (x += d)); child.on("close", () => r(x)); });
  const took = (Date.now() - t) / 1000; live.delete(clean); s.stop(); table.close(); const g = s.grade(last); delete g.ran; fs.rmSync(W, { recursive: true, force: true });
  if (kind === "sh") return console.log(last, JSON.stringify(g), `${took.toFixed(1)}s`);
  const good = kind === "solve" ? g.ok && took <= s.budget : !g.ok; if (!good) bad++;
  console.log(good ? "pass" : "FAIL", name.padEnd(11), kind.padEnd(5), `${took.toFixed(0)}s`.padStart(5), `budget ${s.budget} cap ${s.cap} load ${loadavg()[0].toFixed(0)}`, JSON.stringify(g), JSON.stringify(last.trim().split("\n").at(-1).slice(0, 150)));
};
const W = "/private/tmp/cg/w/none", all = scenes({ W, home: W, cwd: W }), names = positionals[0]?.split(",") ?? Object.keys(all);
const jobs = o.sh ? [[names[0], "sh"]] : names.flatMap((n) => o.kinds.split(",").filter((k) => all[n][k]).map((k) => [n, k]));
await Promise.all(Array.from({ length: Math.min(4, +o.lanes) }, async () => { for (let j; (j = jobs.shift());) await one(...j).catch((e) => { bad++; console.log("FAIL", ...j, e.stack); }); }));
process.exit(bad ? 1 : 0);
