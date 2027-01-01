// The sample check, pipes that end in head, and a named time next to server-like output, in both languages.
import "./leftovers.mjs";
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ADVICE_DEFAULTS } from "../../lib/advice.js";
import { WATCH_DEFAULTS } from "../../lib/output.js";
import { createAdvised } from "../../pi/advised.mjs";
import { createGuard } from "../../pi/runner.mjs";

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "pi-checks-")));
process.on("exit", () => rmSync(cwd, { recursive: true, force: true }));
writeFileSync(join(cwd, "a.sh"), "echo ran $*\n");
const LANGS = { zh: { sample: /需要 sample/, est: (s) => `# 预计 ${s} 秒`, why: "，因为 数据大" }, en: { sample: /small sample/, est: (s) => `# est ${s}s`, why: " because the data is big" } };
const each = (name, fn) => { for (const [locale, l] of Object.entries(LANGS)) test(`${locale}: ${name}`, () => fn(l, locale)); };
function world(locale, cfg = {}, hooks = {}) {
  const at = () => locale, advised = createAdvised(createGuard({ locale: at }), { locale: at, cfg: { ...WATCH_DEFAULTS, ...ADVICE_DEFAULTS, ...cfg }, ...hooks });
  return async (command, extra = {}) => { let text = ""; const r = await advised.run({ command, ...extra }, { cwd, ctx: { mode: "rpc", sessionManager: { getSessionId: () => "s" } }, output: (x) => { text += x; } }); return { ...r, text, all: text + (r.message ?? "") }; };
}

each("no sample for a generous limit, an option called --batch or a command with a short limit of its own", async (l, locale) => {
  const run = world(locale);
  for (const [c, extra] of [["bash a.sh 1", { timeout: 600 }], ["bash a.sh 2", { timeout: 7200 }], [`${l.est(30)}\nbash a.sh 3`, { timeout: 3600 }], ["bash a.sh --batch", {}], ["bash a.sh --batch 32", { timeout: 1800 }],
    ["timeout 20 bash a.sh --epochs 3", {}], ["FOO=1 timeout -k 5 20s bash a.sh --full-run", {}]]) assert.match((await run(c, extra)).all, /^ran /, c);
  // A sample that is the command itself is dropped when none was needed.
  assert.equal((await run("bash a.sh 9", { timeout: 900, sample: "bash a.sh 9" })).text, "ran 9\n");
});

each("still a sample for ten minutes and more and for batch jobs", async (l, locale) => {
  const run = world(locale);
  for (const [c, extra] of [[`${l.est(600)}\nbash a.sh 1`, {}], [`${l.est(1200)}\nbash a.sh 2`, { timeout: 30 }], ["echo f | xargs -P 2 echo", {}], ["bash a.sh --epochs 3", {}], ["bash a.sh --full-run", {}], ["timeout 900 bash a.sh --all-shards", {}],
    ["timeout 20 echo g | xargs -P 2 echo", {}], ["timeout 20 bash a.sh; bash a.sh --epochs 3", {}]]) { const r = await run(c, extra); assert.equal(r.code, 2, c); assert.match(r.all, l.sample, c); }
  assert.equal((await run("bash a.sh --epochs 3", { sample: "bash a.sh --epochs 1" })).code, 0);
});

each("the same command is sent back for a sample once at most", async (l, locale) => {
  const batch = "bash a.sh --epochs 3";
  for (const again of [batch, `${l.est(900)}\n${batch}`, `${l.est(900)}${l.why}\n${batch}`, `# note\ntimeout 900 ${batch}`]) {
    const run = world(locale);
    assert.match((await run(batch)).all, l.sample);
    assert.equal((await run(again)).text, "ran --epochs 3\n", again);
    assert.match((await run("bash a.sh --epochs 4")).all, l.sample);
  }
  const run = world(locale);
  assert.equal((await run(batch, { sample: batch })).code, 2);
  assert.equal((await run(batch, { sample: batch })).text, "ran --epochs 3\n");
});

each("a command cut short by head has succeeded; a failure in front of head stays one", async (l, locale) => {
  const run = world(locale), long = "yes abcdefgh";
  for (const [c, text] of [[`${long} | head -1`, "abcdefgh\n"], [`${long} | head -n 1 && echo next`, "abcdefgh\nnext\n"], [`if ${long} | head -1; then echo yes; fi`, "abcdefgh\nyes\n"], [`x=$(${long} | head -1) && echo "$x"`, "abcdefgh\n"],
    [`echo "<$(${long} | head -1)>"`, "<abcdefgh>\n"], [`${long} | cat | head -1 2>&1 # a comment; | head`, "abcdefgh\n"], [`${long} |\n  head -2 | tail -1`, "abcdefgh\n"], [`set -e; ${long} | LC_ALL=C ${existsSync("/usr/bin/head") ? "/usr/bin/" : ""}head -1; echo end`, "abcdefgh\nend\n"],
    [`for i in 1 2; do ${long} | head -1; done`, "abcdefgh\nabcdefgh\n"], [`while :; do echo l; done | head -1`, "l\n"], [`(${long} | head -1)`, "abcdefgh\n"], [`${long} | head -1 | while read a; do echo "$a!"; done; echo z`, "abcdefgh!\nz\n"],
    [`${long} | head -1; cat <<'EOF'\na | head -1\nEOF`, "abcdefgh\na | head -1\n"], [`echo 'a | head -1' "b | head"`, "a | head -1 b | head\n"]]) {
    const r = await run(c); assert.equal(r.code, 0, c + "\n" + r.all); assert.equal(r.text, text, c);
  }
  for (const [c, code] of [["false | head -1", 1], ["(echo a; exit 3) | head -5", 3], [`(exit 4) | ${long} | head -1`, 4], [`${long} | head -1; exit 5`, 5], ["false | head -1 || exit 6", 6], ["echo a | head -1 nofile.txt", 1], ["false | true", 1],
    ["set -e; (exit 7) | head -1; echo never", 7], ["exit 141", 141], [`${long} | true && echo never | head -1`, 141], ["echo a | head -1 | grep b", 1]]) { const r = await run(c); assert.equal(r.code, code, c + "\n" + r.all); assert.doesNotMatch(r.text, /never/); }
  // What was run is shown and remembered as written.
  assert.doesNotMatch((await run(`${long} | head -1; exit 9`)).all, /__guard/);
});

each("a named time counts even if the output looks like that of a server; a server without one is only handed back", async (l, locale) => {
  const said = [], run = world(locale, { overMinSec: 0.4, stallMin: 0.02, againSec: 0.5, lateSec: 0.2 }, { soft: 30, ended() {}, notice: (job, text) => said.push(text) });
  const r = await run(`${l.est(0.4)}\necho listening on port 8080; sleep 8`);
  assert.equal(r.running, "job-1"); assert.match(r.text, /guard-job stop job-1/);
  await new Promise((done) => setTimeout(done, 3000));
  assert.deepEqual(said, []);
  await run("guard-job stop job-1");
});
