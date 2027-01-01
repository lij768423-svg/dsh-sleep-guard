// Code inside code, and waits for files: what is read out of a command, what is refused, what is let through.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GUIDE, RULES, afterRun, createHistory, fixes, innerCode, isOn, longEstimate, longText, parseShell, precheck, programs, refusalText, review, trialDiff, trialFinding, waitedFiles } from "../lib/advice.js";
import { list, probe, syntax } from "../lib/probe.js";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "precheck-")));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(dir, "logs"));
for (const f of ["train-v2.log", "metrics.json", "run1.log"]) writeFileSync(join(dir, "logs", f), "x\n");
const session = (extra = {}) => { const history = createHistory(); return (command) => precheck(command, { history, probe, cwd: dir, home: "/Users/me", on: () => true, ...extra }); };
const rule = async (command) => (await session()(command))?.rule;
const shape = (command) => innerCode(command).map((x) => [x.lang, x.depth, x.sure, x.code]);

test("words, quotes and heredocs are read like a shell does", () => {
  const words = (t) => parseShell(t).commands.map((c) => c.words.map((w) => w.text));
  assert.deepEqual(words(`a 'b c' "d \\"e\\"" f\\ g; h|i && j # k`), [["a", "b c", 'd "e"', "f g"], ["h"], ["i"], ["j"]]);
  assert.deepEqual(words("for i in 1 2; do echo $i; done 2>&1"), [["for", "i", "in", "1", "2"], ["echo", "$i"]]);
  assert.equal(parseShell("cat <<'E'\n$a 'b\nE\nls").commands.length, 2);
  for (const bad of ["echo 'a", 'echo "a', "echo $(ls", "echo `ls"]) assert.equal(parseShell(bad), undefined, bad);
});

test("code handed to another interpreter, layer by layer", () => {
  assert.deepEqual(shape("ssh -o BatchMode=yes -p 22 me@h 'ls -la'"), [["sh", 1, true, "ls -la"]]);
  assert.deepEqual(shape(`ssh h "docker exec -it web sh -c \\"echo \\\\\\"hi\\\\\\"\\""`), [["sh", 1, true, 'docker exec -it web sh -c "echo \\"hi\\""'], ["sh", 2, true, 'echo "hi"']]);
  assert.deepEqual(shape("ssh h 'python3 -' <<'E'\nx = 1\nE"), [["sh", 1, true, "python3 -"], ["python", 2, true, "x = 1"]]);
  assert.deepEqual(shape("sudo -n timeout 9 bash -lc 'date'"), [["sh", 1, true, "date"]]);
  assert.deepEqual(shape("cat a | python3 -u -c 'import sys'"), [["python", 1, true, "import sys"]]);
  assert.deepEqual(shape("bash <<E\necho $x\nE"), [["sh", 1, false, "echo $x"]]);
  assert.equal(shape('bash -c "echo $x"')[0][2], false);
  for (const c of ["python3 a.py -c 3", "bash run.sh", "python3 -m http.server", "echo bash -c 'x('", "cat > a.py <<'E'\nif (\nE", "git commit -m 'ssh h (x'"]) assert.deepEqual(shape(c), [], c);
});

const BROKEN = [
  ["ssh h 'for i in 1 2; do echo $i'", "sh"], ["ssh h 'echo \"a'", "sh"], ["bash -c 'if true; then echo a'", "sh"], ["python3 -c 'print(1'", "py"],
  ["python3 - <<'E'\ndef f()\n  pass\nE", "py"], ["ssh h bash -s <<'E'\necho (a)\nE", "sh"], [`ssh h 'docker exec web python3 -c "print(\\"a)"'`, "py"],
  ["ssh h '" + `python3 -c "d={}; print(f\\"{d[\\"a\\"]\\")"'`, "py"],
];
// An older Python cannot judge the f-strings of 3.12, and then nothing is said.
const oldPython = process.platform !== "darwin" && !/ 3\.(?:1[2-9]|[2-9]\d)/.test(spawnSync("python3", ["--version"], { encoding: "utf8" }).stdout ?? "");
for (const [command, ext] of BROKEN) {
  test(`inner syntax: ${command.split("\n")[0]}`, { skip: oldPython && command.includes('f\\"') && "needs Python 3.12" }, async () => {
    const check = session(), d = await check(command);
    assert.equal(d?.rule, "inner-syntax");
    const text = refusalText(d);
    assert.match(text, /^\[命令检查 已拦截/);
    assert.ok(text.includes(`job.${ext}`) && text.length < 600, text);
    assert.match(refusalText(d, "en"), /syntax error/);
    assert.equal(await check(command), undefined, "again");
  });
}

test("inner syntax: right code, Windows, expansions and stated reasons pass", async () => {
  for (const c of ["ssh h 'for i in 1 2; do echo $i; done'", "ssh h 'case $x in a) echo 1;; esac'", "python3 -c 'print(1)'", "ssh win 'if exist C:\\x (echo y)'", "ssh win \"for %i in (1 2) do echo %i\"",
    'bash -c "echo ( $x"', "python2 -c 'print 1'", "# 预计 3 秒，因为 就要看它报错\npython3 -c 'print(1'", "ssh h", "ssh -N -L 1:h:2 h", "bash -c 'shopt -s extglob; ls !(a)'",
    "ssh h 'x=$(case a in a) echo 1;; esac); echo $x'", "python3 -c 'match 1:\n  case 1: pass'"]) assert.equal(await rule(c), undefined, c);
});

test("nothing that is checked gets executed", async () => {
  const mark = join(dir, "ran");
  for (const [lang, code] of [["sh", `touch ${mark}`], ["zsh", `touch ${mark}`], ["python", `open(${JSON.stringify(mark)}, "w")`], ["sh", `$(touch ${mark})`], ["sh", `(\n touch ${mark}`]]) await syntax(lang, code);
  assert.ok(!list(dir).includes("ran"));
});

test("the script form runs the same code without the outer quotes", async () => {
  const text = refusalText(await session()(`ssh -p 2 h "sudo docker exec -it web python3 -c \\"print(\\\\\\"a)\\""`));
  assert.match(text, /ssh -p 2 h 'sudo docker exec -i web python3 -' < job\.py/);
  assert.match(refusalText(await session()(`ssh h 'cd /x && bash -c "echo ("'`)), /ssh h 'bash -s' < job\.sh/);
  assert.match(refusalText(await session()("timeout 9 bash -c 'echo ('")), /timeout 9 bash job\.sh/);
  assert.match(refusalText(await session()(`ssh h 'docker exec -i a cat; bash -c "echo ("'`)), /cat > \/tmp\/job\.sh && bash \/tmp\/job\.sh/);
});

test("defaults: nested and wait-path are off, the rest is on, and a switch wins", async () => {
  assert.deepEqual(Object.keys(RULES).filter((r) => !isOn(undefined, r)), ["nested", "wait-path"]);
  assert.equal(isOn({ nested: true }, "nested"), true);
  assert.equal(isOn({ rerun: false }, "rerun"), false);
  assert.equal(await precheck("until [ -f no/such ]; do sleep 1; done", { history: createHistory(), probe, cwd: dir }), undefined);
  assert.equal((await precheck("bash -c 'echo ('", { history: createHistory(), probe, cwd: dir })).rule, "inner-syntax");
});

test("the standing instruction is short and speaks only of the estimate and huge searches", () => {
  assert.ok(GUIDE.zh.length < 120, `${GUIDE.zh.length}`);
  assert.match(GUIDE.zh, /# 预计 N 秒[\s\S]*mdfind/);
  assert.doesNotMatch(GUIDE.zh + GUIDE.en, /bash -s|两层|layers|小的输入|tiny/);
});

const PILED = `ssh h "docker exec web sh -c \\"echo \\\\\\"a\\\\\\" \\\\\\"b\\\\\\"\\""`;
test("nested: advice after quotes went wrong, never a refusal", async () => {
  const history = createHistory(), check = (c) => precheck(c, { history, probe, cwd: dir, on: () => true });
  assert.equal(await check(PILED), undefined);
  assert.equal(afterRun(PILED, "a b\n", history), undefined);
  assert.equal(afterRun("ssh h 'bash -s' < job.sh", "bash: line 1: syntax error near", history), undefined);
  assert.match(afterRun(PILED, "sh: 1: Syntax error: Unterminated quoted string", history), /ssh h 'docker exec -i web sh -s' < job\.sh/);
  assert.equal(await check(PILED.replace("echo", "printf")), undefined);
  assert.match(fixes(PILED).join("\n"), /job\.sh/);
});

test("waits: which files", () => {
  const files = (c) => waitedFiles(c, { cwd: "/w", home: "/Users/me" }).map((x) => (x.remote ? "remote " : "") + x.path);
  assert.deepEqual(files("until [ -f out/done ]; do sleep 1; done"), ["/w/out/done"]);
  assert.deepEqual(files("while ! grep -q ok ~/a.log; do sleep 1; done"), ["/Users/me/a.log"]);
  assert.deepEqual(files("L=/tmp/x.log; timeout 60 bash -c 'until grep -qE \"a|b\" /tmp/y.log; do sleep 1; done'; tail -f $L"), ["/tmp/x.log", "/tmp/y.log"]);
  assert.deepEqual(files("for i in $(seq 9); do [ -s r.json ] && break; sleep 2; done"), ["/w/r.json"]);
  assert.deepEqual(files("cd sub && tail -n 5 -F a.log"), ["/w/sub/a.log"]);
  assert.deepEqual(files("ssh h 'until test -e /srv/ok; do sleep 1; done'"), ["remote /srv/ok"]);
  for (const c of ["while [ -f lock ]; do sleep 1; done", "until ! test -f lock; do sleep 1; done", "until curl -s x; do sleep 1; done", "python3 a.py > r.log & until grep -q ok r.log; do sleep 1; done", "tail -n 5 a.log",
    "until [ -f $x ]; do sleep 1; done", "until ls *.done; do sleep 1; done", "for f in a b; do cat $f.txt; done", "until ps | grep -q abc; do sleep 1; done", "for i in 1 2; do curl -o v.json x && [ -s v.json ] && break; sleep 1; done"]) assert.deepEqual(files(c), [], c);
});

test("waits: the command's own log, compared by its full path", async () => {
  for (const c of ["nohup x > logs/n.log 2>&1 & timeout 9 bash -c 'until grep -q ok logs/n.log; do sleep 1; done'", "cd logs && x > n.log & timeout 9 bash -c 'until grep -q ok n.log; do sleep 1; done'",
    "ssh h 'docker exec -d w sh -c \"x > /tmp/n.log\"; docker exec w sh -c \"until grep -q ok /tmp/n.log; do sleep 1; done\"'", `x > ${dir}/n.log & until grep -q ok n.log; do sleep 1; done`]) assert.equal(await rule(c), undefined, c);
  const d = await session()("nohup x > logs/n.log 2>&1 & timeout 9 bash -c 'until grep -q ok log/n.log; do sleep 1; done'");
  assert.deepEqual(d.near, [join(dir, "logs/n.log")]);
  assert.match(refusalText(d), /这条命令写入的却是/);
  assert.match(refusalText(await session()("ssh h 'x > /srv/logs/n.log & until grep -q ok /srv/log/n.log; do sleep 1; done'")), /远端的 \/srv\/log\/n\.log，但写入的是另一个路径[\s\S]*\/srv\/logs\/n\.log/);
});

test("waits: a wrong name is refused once with the real one", async () => {
  const check = session(), c = "until grep -q done logs/train_v3.log; do sleep 1; done", d = await check(c);
  assert.equal(d.rule, "wait-path");
  assert.ok(refusalText(d).includes(join(dir, "logs/train-v2.log")));
  assert.equal(await check(c), undefined);
  assert.equal(await rule("until grep -q done logs/train-v2.log; do sleep 1; done"), undefined);
  assert.match(refusalText(await session()("tail -f log/run1.log")), /目录 \S+\/log 不存在[\s\S]*logs\/run1\.log/);
  assert.match(refusalText(await session()("tail -f nowhere/a.log")), /先确认：ls -la/);
});

test("waits: files that an earlier command writes are left alone, unless it wrote them elsewhere", async () => {
  const check = session();
  await check("nohup python3 a.py > logs/run2.log 2>&1 &");
  assert.equal(await check("until grep -q ok logs/run2.log; do sleep 1; done"), undefined);
  await check("nohup python3 a.py > logs/run1.log 2>&1 &");
  const d = await check("until grep -q ok run1.log; do sleep 1; done");
  assert.deepEqual(d.near, [join(dir, "logs/run1.log")]);
});

test("waits: remote paths can only be compared with earlier commands", async () => {
  const check = session(), wait = (p) => `ssh h 'until grep -q ok ${p}; do sleep 2; done'`;
  assert.match(refusalText(await check(wait("/srv/a.log"))), /远端的 \/srv\/a\.log[\s\S]*ls -la \/srv/);
  await check("ssh h 'nohup x > /srv/app/b.log &'");
  assert.equal(await check(wait("/srv/app/b.log")), undefined);
  assert.deepEqual((await check(wait("/srv/b.log"))).near, ["/srv/app/b.log"]);
});

const diff = (a, b) => trialDiff(a, b).map((d) => `${d.option} ${d.small} ${d.full}`);
test("small run and full run: options with other values, whatever the program", () => {
  assert.deepEqual(diff("loadgen --pause 0.2 --limit 3", "loadgen --pause 200"), ["--pause 0.2 200"]);
  assert.deepEqual(diff("python3 -u fit.py --lr 0.1 --epochs 1", "cd /w && timeout 900 python3 fit.py --lr=0.01 --epochs 40 | tee a.log"), ["--lr 0.1 0.01"]);
  assert.deepEqual(diff("bash -c 'render -r 24 a.mov'", "ssh h 'render -r 60 b.mov'"), ["-r 24 60"]);
  assert.deepEqual(diff("PAUSE_MS=5 ./go.sh", "PAUSE_MS=5000 ./go.sh"), ["PAUSE_MS 5 5000"]);
  assert.deepEqual(diff("node a.mjs --rate 5m --mode exact", "node a.mjs --rate 5k --mode fuzzy"), ["--rate 5m 5k", "--mode exact fuzzy"]);
});

test("small run and full run: amounts, files, equal numbers and what cannot be known are not compared", () => {
  for (const [a, b] of [["t --limit 3 --epochs 1 --batch-size 2 --maxRows 5 -n 1", "t --limit 900 --epochs 50 --batch-size 64 --maxRows 99 -n 7"], ["t --config a.yml --in x/1 --out /tmp/o", "t --config b.yml --in x/2 --out /data/o"],
    ["t --pause 50", "t --pause 50.0"], ["t --pause 5", "t"], ["t --pause 5", "u --pause 6"], ["t --pause $P", "t --pause 6"], ["t --mode quick", "t --mode full"], ["t run --x 1", "t build --x 2"],
    ["for p in 1 2; do t --pause 5; t --pause 6; done", "t --pause 6"], ["python3 -c 'f(1)'", "python3 -c 'f(2)'"], ["echo --pause 5", "echo --pause 6"]]) assert.deepEqual(diff(a, b), [], b);
  assert.deepEqual(programs("echo 'a"), []);
});

test("trial-args: refused once for a pair of values, twice at most for a command", () => {
  const h = createHistory(), full = "# 预计 1200 秒：24 组 × 50 秒\nloadgen --pause 50", d = trialFinding("loadgen --pause 0.05 --limit 1", full, h);
  assert.equal(d.rule, "trial-args");
  assert.match(refusalText(d), /loadgen 的 --pause：试跑 0\.05，正式 50（正好差 1000 倍，像是单位弄错）/);
  assert.match(refusalText(d, "en"), /exactly 1000 times apart/);
  assert.equal(trialFinding("loadgen --pause 0.05 --limit 1", full, h), undefined);
  assert.equal(trialFinding("loadgen --pause 0.5 --limit 1", full, h).rule, "trial-args");
  assert.equal(trialFinding("loadgen --pause 5 --limit 1", full, h), undefined);
  assert.equal(trialFinding("loadgen --pause 0.05", "# 预计 1200 秒，因为 用户要的就是 50 秒\nloadgen --pause 50", createHistory()), undefined);
  assert.equal(trialFinding("loadgen --pause 50 --limit 1", full, createHistory()), undefined);
});

test("trial-args: compared with earlier quick runs when there is no sample", () => {
  let now = 0;
  const start = (...runs) => { const h = createHistory(undefined, () => now); for (const [c, seconds, ok = true] of runs) { h.started(c, "j"); now += seconds; h.ended(c, { ok, seconds }); } return (c) => review(c, { history: h })?.rule; };
  const full = "# 预计 600 秒\npython3 fit.py --lr 5", small = "python3 fit.py --lr 0.5 --limit 2";
  assert.equal(start([small, 3])(full), "trial-args");
  assert.equal(start([small, 3], ["python3 fit.py --lr 5 --limit 2", 3])(full), undefined);
  assert.equal(start([small, 400])(full), undefined, "a full run with other values is no trial");
  assert.equal(start([small, 3])("python3 fit.py --lr 5"), undefined, "no estimate");
  assert.equal(start(["loadgen --pause 1", 3])("# 预计 600 秒\nloadgen --pause 60"), "trial-args");
});

test("long-run: said once, from ten minutes on", () => {
  const h = createHistory(), c = "# 预计 20 分钟\nloadgen --pause 50";
  assert.equal(longEstimate("# 预计 9 分钟\nloadgen", h), undefined);
  assert.equal(longEstimate(c, h), 1200);
  assert.match(longText({ command: c, estimate: 1200, stop: "停", keep: "等。" }, h), /20 分钟[\s\S]*核对单位[\s\S]*（--pause 50）[\s\S]*先告诉用户预计多久/);
  assert.equal(longEstimate(c, h), undefined);
});

test("fixed waits on Windows: only where the host has no sleep rules of its own, half a minute or more, outside a loop", async () => {
  const ask = async (c, extra) => (await precheck(c, { history: createHistory(), probe, waits: true, ...extra }))?.rule, wait = "ssh win 'start app.exe & ping -n 90 127.0.0.1 >nul & type out.txt'";
  assert.equal(await ask(wait), "fixed-sleep");
  assert.equal(await ask(wait, { waits: false }), undefined);
  assert.equal(await ask(`ssh win 'powershell -Command "Start-Sleep -Seconds 60; Get-Content o.txt"'`), "fixed-sleep");
  for (const c of ["ssh win 'ping -n 5 127.0.0.1'", "grep 'Start-Sleep 60' a.ps1", "cat > a.ps1 <<'EOF'\nStart-Sleep 60\nEOF", `ssh win 'powershell -Command "while(1){ Start-Sleep 30 }"'`, "ssh win 'ping -n 90 192.0.2.4'"]) assert.equal(await ask(c), undefined, c);
  const h = createHistory(), d = await precheck(wait, { history: h, probe, waits: true });
  assert.match(refusalText(d), /固定等 90 秒[\s\S]*Test-Path/);
  assert.equal(await precheck(wait, { history: h, probe, waits: true }), undefined, "the same command again goes through");
});

test("the merged rules are switches that are on, and nested-block stays away", () => {
  for (const rule of ["self-match", "loop-check", "loop-again"]) assert.equal(RULES[rule], true);
  for (const file of ["advice", "index", "watch"]) assert.doesNotMatch(readFileSync(new URL(`../lib/${file}.js`, import.meta.url), "utf8"), /nested-block/);
  assert.deepEqual([RULES.nested, RULES["wait-path"]], [false, false]);
});

test("the shared files import nothing they should not", () => {
  assert.doesNotMatch(readFileSync(new URL("../lib/advice.js", import.meta.url), "utf8"), /^import /m);
  assert.doesNotMatch(readFileSync(new URL("../lib/probe.js", import.meta.url), "utf8"), /from "\.\//);
});
