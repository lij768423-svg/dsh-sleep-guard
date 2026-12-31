import "./leftovers.mjs";
import { strict as assert } from "node:assert";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseEstimate, explained, normalize } from "../../lib/advice.js";
import { createLanguage, languageOf } from "../../lib/language.js";
import { saidSeconds } from "../../lib/output.js";
import { createAdvised } from "../../pi/advised.mjs";
import { FILE, readConfig } from "../../pi/config.mjs";
import { createGuard } from "../../pi/runner.mjs";
import { FINISHED, SAMPLE_OK, TEXT } from "../../pi/text.mjs";

test("the language of a message", () => {
  for (const [text, want] of [["帮我运行 `python3 crunch.py`，把 code 告诉我", "zh"], ["Run python3 crunch.py and tell me the code", "en"], ["用 Docker Compose 起 Postgres Redis", "zh"],
    ["Please explain what 你好 means in this sentence", "en"], ["ok", undefined], ["/tmp/a.log", undefined], ["42", undefined], ["テストを実行してください", "en"],
    ["这个报错怎么回事？\nTraceback (most recent call last) in the main module while it was loading the data", "zh"], ["Why does it stop here? ```\n错误：文件不存在\n```", "en"]])
    assert.equal(languageOf(text), want, text);
});

test("the latest clear message decides; a setting wins; another agent's words count only at the start", () => {
  const l = createLanguage("auto", { LANG: "zh_CN.UTF-8" });
  assert.equal(l.of("a"), "zh");
  l.heard("a", "Please run the whole test suite", true);
  assert.equal(l.of("a"), "en");
  l.heard("a", "把测试跑一遍");
  l.heard("a", "ok");
  l.heard("a", "Please run the whole test suite", true);
  assert.deepEqual([l.of("a"), l.first("a"), l.of("b")], ["zh", "en", "zh"]);
  const fixed = createLanguage("en", { LANG: "zh_CN.UTF-8" });
  fixed.heard("a", "把测试跑一遍");
  assert.equal(fixed.of("a"), "en");
});

test("estimates written in English", () => {
  for (const [line, want] of [["# estimate: 30s", 30], ["# est. 30s", 30], ["# estimated time: ~2 minutes", 120], ["# ETA: 5m", 300], ["# expected to take 2-3 min", 180], ["# should take about 40 seconds", 40], ["# takes 1.5 hours", 5400],
    ["# install 3 packages", undefined], ["# takes 3 arguments", undefined], ["# will need 2 files", undefined]]) assert.equal(parseEstimate(line + "\nx")?.seconds, want, line);
  assert.ok(explained("# estimated time: 900s because the model is large\nx"));
  assert.ok(!explained("# estimated time: 900s\nx"));
  assert.equal(normalize("# ETA: 5m\nmake all"), "make all");
  for (const [text, want] of [["about 4 more minutes", 240], ["4 more minutes", 240], ["roughly 5 minutes left", 300], ["It should take around 90 seconds", 90], ["ETA 4 min", 240], ["expected to finish in 10 minutes", 600], ["I will check after about 3 more minutes", 180],
    ["It has been running for about 5 minutes", undefined], ["It ran 90 s", undefined], ["about N more minutes", undefined], ["3 pages left", undefined]]) assert.equal(saidSeconds(text), want, text);
});

test("both languages say the same things", () => {
  assert.deepEqual(Object.keys(TEXT.en), Object.keys(TEXT.zh));
  for (const [k, v] of Object.entries(TEXT.zh)) assert.equal(typeof TEXT.en[k], typeof v, k);
  for (const [k, v] of Object.entries(TEXT.en)) assert.doesNotMatch(String(v), /[\u4e00-\u9fff]/, k);
  for (const l of ["zh", "en"]) assert.ok(SAMPLE_OK.test(TEXT[l].sampleOk) && FINISHED.test("[guard] " + TEXT[l].finished(3)));
});

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "guard-en-")));
process.on("exit", () => rmSync(cwd, { recursive: true, force: true }));

test("an English session: refusal, reminder, stop, sample and limit without a Chinese word", async () => {
  let locale = "en";
  const at = () => locale, advised = createAdvised(createGuard({ locale: at, hideSecrets: true }), { locale: at, hideSecrets: true, soft: 0.5, ended() {} });
  const run = async (command, extra = {}) => { let text = ""; const r = await advised.run({ command, ...extra }, { cwd, ctx: { mode: "rpc", sessionManager: { getSessionId: () => "s" } }, output: (c) => { text += c; } }); return text + (r.message ?? ""); };
  const all = [];
  const see = (text, re) => { assert.match(text, re); all.push(text); };
  see(await run("bash -c 'if true; then echo a'"), /the command did not run/);
  see(await run("echo begin; sleep 30"), /^begin\n\[guard\] The command is still running as job-1\. Has run [\s\S]*guard-job stop job-1[\s\S]*about N more minutes/);
  see(await run("guard-job status"), /not a program[\s\S]*Running now: job-1/);
  see(await run("guard-job stop job-1 && echo next"), /job-1 is stopped[\s\S]*next/);
  see(await run("guard-job stop job-1"), /job-1 has been stopped/);
  see(await run("sleep 5", { timeout: 1 }), /Timed out[\s\S]*raise timeout and add a first line: # est 2s because/);
  see(await run("# est 900s\ntouch x"), /small sample/);
  see(await run("echo full", { timeout: 900, sample: "echo small" }), /Running the sample\nsmall\n\[guard\] Sample passed/);
  see(await run("exit 3"), /ended with exit code 3/);
  see(await run("cat missing.txt"), /No such input path/);
  see(await run("echo 'password: hunter2'"), /password: \[hidden\]/);
  for (const text of all) assert.doesNotMatch(text, /[\u4e00-\u9fff]/);
  locale = "zh";
  assert.match(await run("cat missing.txt"), /找不到输入路径/);
});

test("sleep-guard.json: locale, rules and hideSecrets; anything else falls back", () => {
  const write = (x) => writeFileSync(join(cwd, FILE), typeof x === "string" ? x : JSON.stringify(x)), said = [], read = () => readConfig(cwd, (t) => said.push(t));
  assert.deepEqual(read(), { locale: "auto", rules: {}, hideSecrets: false });
  write({ locale: "en", rules: { nested: true }, hideSecrets: true });
  assert.deepEqual(read(), { locale: "en", rules: { nested: true }, hideSecrets: true });
  assert.equal(said.length, 0);
  for (const bad of ["{", { locale: "fr" }, { nested: true }, { rules: { nested: 1 } }, { hideSecrets: "yes" }]) { write(bad); assert.deepEqual(read(), { locale: "auto", rules: {}, hideSecrets: false }); }
  assert.equal(said.length, 5);
});
