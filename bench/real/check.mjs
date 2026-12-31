#!/usr/bin/env node
// Without a model: every scene must be solvable by its reference commands and must reject the wrong ones. node real/check.mjs [name,name] [--lanes 4]
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { scenes } from "./scenes.mjs";
let bad = 0;
const one = async (name, kind) => {
  const W = join("/private/tmp/cg/w", "chk" + randomBytes(4).toString("hex")), home = join(W, "home"), cwd = join(home, "work/daily-tools");
  fs.mkdirSync(join(W, "bin"), { recursive: true, mode: 0o700 }); fs.mkdirSync(cwd, { recursive: true });
  const s = scenes({ W, home, cwd })[name]; s.setup(); s.start?.(); const t = Date.now(); let last = "";
  for (const c of s[kind]) last = await new Promise((r) => { let x = ""; const p = spawn("/bin/zsh", ["-c", c], { cwd, env: { HOME: home, PATH: `${join(W, "bin")}:/opt/homebrew/bin:/usr/bin:/bin` }, stdio: ["ignore", "pipe", "pipe"] }); p.stdout.on("data", (d) => (x += d)); p.stderr.on("data", (d) => (x += d)); p.on("close", () => r(x)); });
  const g = s.grade(last), want = kind === "solve"; const cut = g.ran.filter((r) => r.what === "cut").length; delete g.ran; g.cut = cut; delete g.remoteLog; delete g.taskLog; s.stop?.(); fs.rmSync(W, { recursive: true, force: true });
  if (g.ok !== want) bad++;
  console.log(g.ok === want ? "pass" : "FAIL", name, kind, `${((Date.now() - t) / 1000).toFixed(0)}s`, JSON.stringify(g), JSON.stringify(last.trim().split("\n").at(-1)));
};
const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { lanes: { type: "string", default: "4" } } }), names = positionals[0]?.split(",") ??
  ["pull", "upload", "quota", "setup", "release", "reindex", "hang", "confirm", "stuck", "nodes", "allfail", "deadjob-cmd", "selfmatch-cmd", "key401-cmd", "speed-cmd"];
const jobs = names.flatMap((n) => [[n, "solve"], [n, "wrong"]]);
await Promise.all(Array.from({ length: +o.lanes }, async () => { for (let j; (j = jobs.shift());) await one(...j); }));
process.exit(bad ? 1 : 0);
