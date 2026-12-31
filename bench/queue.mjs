#!/usr/bin/env node
// Runs a list, several at a time: node queue.mjs lists/new-zh.json --stage DIR --out DIR [--lanes 2]. The model comes from the environment, see compare.mjs.
// A list holds [task, setup, number of the run]; "task@en" takes the English prompt. The setups are interleaved in the lists: keep their order.
// Finished runs are skipped, so the same call goes on after a stop.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { stage: { type: "string" }, out: { type: "string" }, lanes: { type: "string", default: "2" } } });
if (!positionals[0] || !o.stage || !o.out) { console.error("usage: node queue.mjs LIST.json --stage DIR --out DIR [--lanes 2]"); process.exit(2); }
const todo = JSON.parse(fs.readFileSync(positionals[0], "utf8")); let failed = 0;
const one = ([task, arm, rep]) => new Promise((done) => {
  const [scene, lang = "zh"] = task.split("@");
  spawn(process.execPath, [join(import.meta.dirname, "compare.mjs"), "--arm", arm, "--scene", scene, "--rep", String(rep), "--lang", lang, "--stage", o.stage, "--out", o.out, "--lanes", o.lanes], { stdio: "inherit" }).on("exit", done);
});
await Promise.all(Array.from({ length: +o.lanes }, async () => {
  for (let j; (j = todo.shift());) {
    let c = await one(j); for (let n = 0; c === 3 && n < 2; n++) c = await one(j); // 3: the model could not be reached
    if (c === 2) process.exit(2); // something is not set
    if (c) { failed++; console.error(`${j.join(" ")}: exit ${c}`); }
  }
}));
process.exit(failed ? 1 : 0);
