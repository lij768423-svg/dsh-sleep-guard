// The shared command rules: what is refused, what is left alone, and what the agent reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { looksInto, followText, mayStop, nixWork, selfMatch, waitLoop, ranOutText, ADVICE_DEFAULTS, createHistory, editsFiles, fixes, isEdit, kindOf, normalize, overtimeAt, overtimeText, parseEstimate, refusalText, review, stoppedText, wideSearch } from "../lib/advice.js";

const where = { home: "/Users/me", cwd: "/Users/me/work/app", mac: true };
const WIDE = [
  ["find / -name nginx.conf 2>/dev/null", "find", "/", "nginx.conf"],
  ['find ~ -name "*.toml" | head', "find", "~", "*.toml"],
  ["find /Users/me -type f -iname '*notes*'", "find", "~", "*notes*"],
  ["cd ~ && find . -name a.txt", "find", "~", "a.txt"],
  ["sudo -u root find / \\( -name a -o -name b \\) -print", "find", "/", "a"],
  ["timeout 300 find / -name a", "find", "/", "a"],
  ["ssh host 'find / -name x.yml 2>/dev/null | head'", "find", "/", "x.yml"],
  ['ssh host "sudo -n find /data -type f -name \\"a*.log\\""', "find", "/data", "a*.log"],
  ["ssh host bash -s <<'EOF'\ngrep -rl key /data/compose\nEOF", "grep", "/data/compose", "key"],
  ["for d in a b; do grep -rn foo /; done", "grep", "/", "foo"],
  ["grep -rln '报错' ~/.codex/sessions 2>/dev/null", "grep", "~/.codex/sessions", "报错"],
  ["rg -l foo /Users/me", "rg", "~", "foo"],
  ["du -xhd1 / | sort -h", "du", "/", undefined],
  ["du -sh ~/*", "du", "~", undefined],
  ["ls -lR /data", "ls", "/data", undefined],
  ["ls -laR /data | tail -n 200", "ls", "/data", undefined],
  ["ls -laR /data | sort | head", "ls", "/data", undefined],
  ["ls -laR /data > all.txt | head", "ls", "/data", undefined],
  ["ls -laR /data | head -n -5", "ls", "/data", undefined],
  ["ls -laR /data; ps aux | head", "ls", "/data", undefined],
  ["find / -name a | head -n 200", "find", "/", "a"],
  ["grep -rn foo / | head -5", "grep", "/", "foo"],
  ["rg -l foo ~ | head", "rg", "~", "foo"],
  ["du -a / | head", "du", "/", undefined],
];
for (const [command, tool, root, pattern] of WIDE) {
  test(`wide: ${command.split("\n")[0]}`, () => {
    const d = wideSearch(command, where);
    assert.deepEqual([d?.tool, d?.root, d?.pattern], [tool, root, pattern]);
    assert.equal(d.mac, !command.startsWith("ssh"));
  });
}
const FINE = [
  "find ~ -maxdepth 3 -name a", "find . -name '*.js'", "find src -type f", "timeout 20 find / -name a", "find ~/work/app -name a", "find /etc -name a",
  "grep -rn foo .", "grep -rn foo src", "grep foo /data/file", "cat log | grep -r foo", "cat a | rg foo", "rg foo", "rg -d 3 foo ~", "rg --version", "du -sh ~/.cache", "du -sh .",
  "ls -laR /data | head -n 200", "ls -R ~ 2>/dev/null | head", "ls -R / 2>&1 |head -50", "ssh box 'ls -laR /data | head -n 200'", "cd / && ls -R | head -20",
  "ls -la /data", "ls -ltr /", "echo 'find / -name x'", 'git commit -m "find / is slow"', "# find / -name x\nls", "cat > run.sh <<'EOF'\nfind / -name x\nEOF", "python3 - <<'EOF'\nfind / x\nEOF",
  "docker exec box find / -name x", "ssh win 'cmd /c \"dir | find /c /v \"\"\"'", `rg -o '"api":"[a-z]+"' data.json`, "xcrun --find clang", "mdfind -name x",
];
for (const command of FINE) test(`not wide: ${command.split("\n")[0]}`, () => assert.equal(wideSearch(command, where), undefined));

test("estimates in both languages, with and without a reason", () => {
  assert.deepEqual(parseEstimate("# 预计 90 秒\nls"), { seconds: 90, reason: "" });
  assert.deepEqual(parseEstimate("ls # 预计5分钟，因为 数据有八万行"), { seconds: 300, reason: "数据有八万行" });
  assert.deepEqual(parseEstimate("# est 2m because the set is big\nls"), { seconds: 120, reason: "the set is big" });
  for (const [text, seconds] of [["预计最多 6 分钟轮询", 360], ["预计需要约 3 分钟", 180], ["预计耗时：2 个小时", 7200], ["预计 3-5 分钟", 300]]) assert.equal(parseEstimate(`# ${text}\nls`)?.seconds, seconds, text);
  for (const text of ["预计几分钟", "预计输出 3 行"]) assert.equal(parseEstimate(`# ${text}\nls`), undefined, text);
  assert.equal(parseEstimate("echo 预计 3 秒"), undefined);
  assert.equal(parseEstimate("ls # estimate later"), undefined);
});

test("the same command: estimate comments, timeout values and spacing do not count", () => {
  assert.equal(normalize("# 预计 60 秒，因为 慢\ntimeout 60 python3 a.py  --n 3"), normalize("timeout -k 5 300 python3 a.py --n 3"));
  assert.notEqual(normalize("python3 a.py --n 3"), normalize("python3 a.py --n 4"));
});

test("when to remind", () => {
  assert.deepEqual(overtimeAt("# 预计 5 秒\nls"), { seconds: 20, quiet: 0, estimate: 5, again: true });
  assert.equal(overtimeAt("# 预计 100 秒\nls").seconds, 200);
  assert.deepEqual(overtimeAt("python3 a.py"), { seconds: ADVICE_DEFAULTS.unstatedSec, quiet: ADVICE_DEFAULTS.unstatedQuietSec, again: true });
  for (const c of ["npm run build", "docker compose build x", "pytest -q", "git clone https://x/y"]) assert.equal(overtimeAt(c), undefined, c);
});

test("a wait loop that only checks the process gets its look at 90 seconds, whatever it expects", () => {
  const loop = (test) => `# 预计 5 分钟\nwhile ${test}; do sleep 10; done; tail b.log`;
  assert.equal(overtimeAt(loop("kill -0 88454")).seconds, 90);
  assert.equal(overtimeAt(loop("kill -0 88454 && ! grep -q ERROR b.log")).seconds, 600);
});

test("ls -R over ssh is let through without a path, not with a huge one", () => {
  for (const c of ["ssh box 'ls -laR; ps aux'", "ssh box 'cd ~ && ls -laR . 2>/dev/null'"]) assert.equal(wideSearch(c), undefined, c);
  for (const c of ["ssh box 'ls -laR /data'", "ssh box 'cd / && ls -laR'", "ssh box 'ls -laR ~/'"]) assert.equal(wideSearch(c)?.tool, "ls", c);
});

test("may be stopped: only what is short by nature, silent and gave no reason for either", () => {
  for (const c of ["render page.html page.png", "time loader load data/orders.csv", "ssh box 'python3 check.py'", "render a.html </dev/null; echo $?", "a x && b y 2>&1"]) assert.ok(mayStop(c), c);
  for (const c of ["# 预计 20 秒\nrender page.html", "cp -r a b", "scp a box:", "curl -s http://x/y", "npm install", "pytest -q", "./build_all", "make all", "python3 server.py", "ssh box 'nohup srv &'",
    "srv &", "tail -f a.log", "python3 a.py > a.log 2>&1", "ssh box 'setup.exe /quiet > C:\\t\\log.txt'", "python3 a.py | tail -5", "timeout 300 python3 a.py", "sleep 300; echo x", "until test -f x; do sleep 5; done", "tar xf big.tar", "docker compose up"]) assert.ok(!mayStop(c), c);
});

test("silent: the advice names the usual cause; with output the old question stays", () => {
  const say = (recent) => overtimeText({ command: "timeout 150 viewer --open x", seconds: 90, recent, stop: "停", keep: "等" });
  assert.match(say(""), /CPU[\s\S]*在等输入、等人操作，或做完了不退出：别等到时限/);
  assert.match(say("row 1"), /先判断是写错了还是只是慢/);
});

test("the look at a loop's condition can be pasted, with ssh only once", () => {
  const first = (c) => fixes(c)[0].split(": ").slice(1).join(": ");
  assert.equal(first(`until ssh edge "cd ~ && tail -n 5 b.log" | grep -q DONE; do sleep 5; done`), "ssh edge 'cd ~ && tail -n 5 b.log'");
  assert.equal(first(`while true; do out=$(ssh edge "tail -n 5 $LOG; pgrep -f x"); echo "$out" | grep -q DONE && break; sleep 5; done`), `ssh edge "tail -n 5 $LOG; pgrep -f x"`);
  assert.equal(first(`ssh edge 'until systemctl is-active x; do sleep 5; done'`), "ssh edge 'systemctl is-active x'");
});

function session() {
  let now = 1000;
  const history = createHistory(ADVICE_DEFAULTS, () => now);
  return {
    check: (c) => review(c, { history, ...where })?.rule,
    find: (c) => review(c, { history, ...where }),
    run(c, seconds, end = {}) { history.started(c, "job-1"); now += seconds; history.ended(c, { ok: true, seconds, ...end }); },
    edited: () => history.edited(),
    start: (c) => history.started(c, "job-1"), pass: (s) => { now += s; },
  };
}

test("rerun: refused after a timeout until it is changed, or explained with more time", () => {
  const s = session(), c = "python3 job.py --delay 50";
  s.run(c, 60, { ok: false, timedOut: true });
  assert.equal(s.check(c), "rerun");
  assert.equal(s.check(`timeout 300 ${c}`), "rerun");
  assert.equal(s.check(`# 预计 30 秒，因为 这次会快\n${c}`), "rerun");
  assert.equal(s.check(`# 预计 100 秒\n${c}`), "rerun");
  assert.equal(s.check(`# 预计 100 秒，因为 数据多\n${c}`), undefined);
  assert.equal(s.check("python3 job.py --delay 0.05"), undefined);
  s.pass(3700);
  assert.equal(s.check(c), undefined);
});

test("rerun: fine after a file was changed since the timeout, not before it", () => {
  const c = "python3 job.py", timeout = { ok: false, timedOut: true };
  for (const edit of ["sed -i '' 's/50/0.05/' job.py", "cat > job.py <<'E'\nprint(1)\nE", "python3 - <<'E'\nopen('job.py', 'w').write('x')\nE", "ssh h \"sed -i s/a/b/ job.py\""]) {
    const s = session();
    s.run(edit, 1); s.pass(1); s.run(c, 60, timeout);
    assert.equal(s.check(c), "rerun", "edited before the run");
    s.pass(1); s.run(edit, 1, { ok: false });
    assert.equal(s.check(c), "rerun", "the edit failed");
    s.run(edit, 1);
    assert.equal(s.check(c), undefined, edit);
    s.pass(1); s.run(c, 60, timeout);
    assert.equal(s.check(c), "rerun", "timed out again");
    s.pass(1); s.edited();
    assert.equal(s.check(c), undefined, "edit tool");
  }
});

test("what counts as changing a file", () => {
  for (const c of ["echo a > b.txt", "echo a >> conf/x.yml", "sed -i.bak s/a/b/ f", "perl -pi -e s/a/b/ f", "patch -p1 < a.diff", "git apply a.diff", "echo x | tee a.py", "bash -c 'echo 1 > a.py'"]) assert.ok(editsFiles(c), c);
  for (const c of ["ls 2>/dev/null", "ls > /dev/null 2>&1", "python3 a.py > run.log 2>&1", "sed -n 1,5p f", "sed s/a/i/ f", "echo '> a.py'", "make | tee build.log", "python3 -c \"open('a').read()\"", "git status"]) assert.ok(!editsFiles(c), c);
  assert.deepEqual([isEdit("write"), isEdit("edit"), isEdit("apply_patch"), isEdit("str_replace_editor", { command: "view" }), isEdit("read"), isEdit("bash"), isEdit("todo_write")], [true, true, true, false, false, false, false]);
});

test("rerun: refused while the same command still runs, fine after a normal end or failure", () => {
  const s = session();
  s.start("make all");
  assert.equal(s.find("make all").running, true);
  const t = session();
  t.run("make all", 5); assert.equal(t.check("make all"), undefined);
  t.run("make all", 5, { ok: false }); assert.equal(t.check("make all"), undefined);
});

test("trial: a script expected to take minutes must first have worked once", () => {
  const s = session(), full = "# 预计 10 分钟\npython3 embed.py --all";
  assert.equal(s.check(full), "trial");
  s.run("python3 embed.py --limit 3", 2, { ok: false });
  assert.equal(s.find(full).failed, true);
  s.run("python3 embed.py --limit 3", 2);
  assert.equal(s.check(full), undefined);
});

test("trial: never for builds, tests, downloads, short estimates or a stated reason, and at most twice", () => {
  const s = session();
  for (const c of ["# 预计 10 分钟\nnpm run build", "# 预计 10 分钟\npytest tests/a.py", "# 预计 20 分钟\nwget https://x/y.py", "# 预计 60 秒\npython3 a.py",
    "python3 a.py --all", "# 预计 10 分钟，因为 没有小样本可用\npython3 a.py"]) assert.equal(s.check(c), undefined, c);
  const c = "# 预计 10 分钟\npython3 b.py";
  assert.deepEqual([s.check(c), s.check(c), s.check(c)], ["trial", "trial", undefined]);
});

test("a stated reason passes a wide search, an estimate alone does not", () => {
  assert.equal(review("# 预计 300 秒，因为 索引里没有\nfind / -name a", where), undefined);
  assert.equal(review("# 预计 300 秒\nfind / -name a", where).rule, "wide-search");
});

test("refusals carry commands that can be copied, and those pass the rules", () => {
  for (const [command] of WIDE) {
    const text = refusalText(wideSearch(command, where));
    assert.match(text, /^\[命令检查 已拦截/);
    assert.ok(text.length < 420, `${text.length}`);
    for (const line of text.split("\n").filter((l) => /^\d\. /.test(l))) assert.equal(wideSearch(line.replace(/^[^:]*: /, ""), where), undefined, line);
  }
  assert.match(refusalText(wideSearch(WIDE[1][0], where)), /mdfind -name '\.toml'/);
  assert.match(refusalText(wideSearch(WIDE[6][0], where)), /systemctl cat[\s\S]*docker inspect[\s\S]*-xdev -maxdepth 4 -name 'x\.yml'/);
  assert.doesNotMatch(refusalText(wideSearch("grep -r foo ~/.codex", where)), /mdfind/);
});

test("fixes fit the kind of command", () => {
  assert.deepEqual(["until curl -s x; do sleep 1; done", "grep -r a src", "npm test", "python3 a.py", "curl -s http://x", "ssh h uptime", "ls"].map(kindOf), ["loop", "search", "long", "script", "http", "ssh", "other"]);
  assert.match(fixes("python3 export.py --batch 10 --delay 50").join("\n"), /--batch 10，--delay 50/);
  assert.match(fixes("# 预计 5 秒\nbatchx --delay 50")[0], /--delay 50。看说明：batchx --help/);
  assert.match(fixes("# 预计 60 秒\nbatchx --delay 50; echo \"EXIT:$?\"")[0], /--delay 50。看说明：batchx --help/);
  assert.match(fixes("batchx --delay 50 2>&1 | head -5")[0], /batchx --help/);
  for (const c of ["time batchx --delay 50", "(batchx --delay 50) && echo ok", "nohup batchx --delay 50 &"]) assert.match(fixes(c)[0], /：batchx --help/, c);
  assert.match(fixes("cd /w && timeout 90 ./bin/tool --size 9 x")[0], /\.\/bin\/tool --help/);
  assert.doesNotMatch(fixes("ls -la").join("\n"), /--help/);
  assert.match(fixes("python3 a.py > out/run.log 2>&1")[0], /tail -n 20 out\/run\.log/);
  assert.match(fixes("ssh -o ConnectTimeout=8 home 'uptime'").join("\n"), /BatchMode=yes home true/);
  for (const c of ["ls", "ssh h x", "curl x", "make x", "python3 a.py"]) { const n = fixes(c).length; assert.ok(n >= 2 && n <= 3, c); }
});

test("the reminder says how long, what was printed and what to do", () => {
  const base = { command: "python3 a.py", seconds: 40, estimate: 10, stop: "STOP", keep: "KEEP" };
  assert.match(overtimeText(base), /已经跑了 40 秒（你预计 10 秒）[\s\S]*没有任何输出[\s\S]*1\. [\s\S]*2\. [\s\S]*STOP[\s\S]*KEEP/);
  assert.match(overtimeText({ ...base, recent: "a\nb\nc\nd\ne\nf\n" }), /最后几行输出：\nb\nc\nd\ne\nf\n/);
  assert.match(overtimeText(base, "en"), /Has run 40s \(you expected 10s\)/);
});

test("a text search limited to one kind of file passes, except from / and in file listings", () => {
  const at = { home: "/Users/me", cwd: "/Users/me/p", mac: true };
  for (const c of ["ssh h 'grep -rn x /data/compose --include=\"*.yml\" | head'", "grep -rl x ~/.codex/sessions --include '*.md'", "rg -n x /Users/me --glob '*.md' -g '!Library'", "rg -n x ~ -g '*.py'", "rg -tpy x ~"]) assert.equal(wideSearch(c, at), undefined, c);
  for (const c of ["grep -rn x / --include='*.yml'", "grep -rn x ~ --include='*.yml'", "grep -rn x ~/.codex/sessions", "rg -n x ~ -g '!Library'", "rg --files ~ -g 'a.py'", "rg -n x / -g '*.md'", "rg -l x /Users/me"]) assert.ok(wideSearch(c, at), c);
});

const UNTIL = "ssh box 'timeout 600 bash -c \"until grep -q READY /srv/job/run.log; do sleep 5; done\"'";
test("a loop that only waits is recognised, with its limit and whether it can end on a failure", () => {
  assert.deepEqual((({ cap, fails, files }) => ({ cap, fails, files }))(waitLoop(UNTIL)), { cap: 600, fails: false, files: ["/srv/job/run.log"] });
  assert.equal(waitLoop("for i in $(seq 1 40); do grep -q done a.log && break; sleep 5; done").cap, 200);
  assert.equal(waitLoop("until grep -qE 'done|Traceback' a.log || ! pgrep -f job.py; do sleep 3; done").fails, true);
  for (const c of ["for f in a b c; do ffmpeg -i $f $f.mp4; sleep 1; done", "for i in 1 2 3; do curl -s http://x/$i; sleep 1; done", "sleep 5; ls", "while read f; do cp $f b/; sleep 1; done < list"]) assert.equal(waitLoop(c), undefined, c);
});

test("a wait loop is looked at after 90 seconds, unless it ends about then or states its time and can fail", () => {
  assert.deepEqual(overtimeAt(UNTIL), { seconds: 90, quiet: 0, loop: true, blind: true });
  assert.deepEqual(overtimeAt(`# 预计 300 秒\n${UNTIL}`), { seconds: 90, quiet: 0, loop: true, blind: true, estimate: 300 });
  assert.equal(overtimeAt("# 预计 300 秒\nuntil grep -qE 'done|error' a.log; do sleep 3; done").seconds, 600);
  assert.notEqual(overtimeAt("timeout 60 bash -c 'until test -f a; do sleep 2; done'")?.loop, true);
  assert.match(fixes(UNTIL).join("\n"), /ssh box '.*tail -n 30 \/srv\/job\/run\.log'/);
});

test("after a loop ran to its limit the same wait is refused once, and a look clears it", () => {
  let now = 0; const h = createHistory(ADVICE_DEFAULTS, () => now), end = (c, seconds) => { h.started(c, "j"); now += seconds; h.ended(c, { ok: true, seconds }); };
  end(UNTIL, 598);
  assert.match(ranOutText(h.ranOut(UNTIL)), /跑满 10 分钟/);
  assert.equal(h.ranOut(UNTIL), undefined);
  const again = UNTIL.replace("600", "900");
  assert.equal(review(again, { history: h }).rule, "loop-again");
  assert.match(refusalText(review(again, { history: h }) ?? { rule: "loop-again", seconds: 598, files: [], command: again }), /tail -n 30/);
  assert.equal(review(again, { history: h }), undefined);
  end(UNTIL, 598); end("ssh box 'tail -n 30 /srv/job/run.log'", 1);
  assert.equal(review(again, { history: h }), undefined);
  end(UNTIL, 40); // the condition held
  assert.equal(review(again, { history: h }), undefined);
});

test("pgrep -f in a loop on another machine matches its own shell", () => {
  const f = (c) => selfMatch(c)?.fixed;
  assert.equal(f("ssh box 'while pgrep -f fetch_all.py >/dev/null; do sleep 5; done; tail -3 a.log'"), "[f]etch_all.py");
  assert.equal(f("ssh box 'until grep -q DONE a.log || ! pgrep -f fetch_all.py; do sleep 5; done'"), "[f]etch_all.py");
  assert.equal(f("docker exec box sh -c 'while ps aux | grep -q fetch_all.py; do sleep 5; done'"), "[f]etch_all.py");
  for (const c of ["ssh box 'while pgrep -f \"[f]etch_all.py\"; do sleep 5; done'", "ssh box 'while pgrep nginx; do sleep 5; done'", "while pgrep -f fetch_all.py; do sleep 5; done",
    "ssh box bash -s <<'EOF'\nwhile pgrep -f fetch_all.py; do sleep 5; done\nEOF", "ssh box 'pgrep -f fetch_all.py'"]) assert.equal(f(c), undefined, c);
  assert.match(refusalText(selfMatch("ssh box 'while pgrep -f fetch_all.py; do sleep 5; done'")), /'\[f\]etch_all\.py'/);
});

test("a task left in the background on another machine gets a command that follows its log", () => {
  const line = (c, out = "started\n") => followText(c, out, "跑")?.split("\n")[1];
  const S = "ssh -o ServerAliveInterval=15";
  assert.equal(line("timeout 20 ssh -p 22 box 'cd /srv/job && nohup python3 -u fetch.py > run.log 2>&1 & echo pid=$!'", "pid=4711\n"), `${S} -p 22 box 'tail -n +1 -F /srv/job/run.log --pid=4711'`);
  assert.equal(line("ssh box 'nohup ./all.sh >> ~/a.log 2>&1 & P=$!; echo $P > /tmp/a.pid'"), `${S} box 'tail -n 20 -F ~/a.log --pid=$(cat /tmp/a.pid)'`);
  assert.equal(line("ssh box 'nohup python3 fetch.py > /srv/run.log 2>&1 & echo started'"), `${S} box 'tail -n +1 -F /srv/run.log --pid=$(pgrep -o -f fetch\\\\.py || echo 2147483647)'`);
  assert.equal(line("ssh box 'sudo -n docker exec -d -u me web sh -c \"nohup python3 a.py > /w/a.log 2>&1 & echo \\$!\"'", "88\n"), `${S} box 'sudo -n docker exec -i -u me web tail -n +1 -F /w/a.log --pid=88'`);
  const kept = followText("ssh box \"nohup sh -c 'python3 a.py > /w/a.log 2>&1; echo exit=\\$? >> /w/a.log' > /dev/null 2>&1 & echo \\$!\"", "88\n", "跑");
  assert.match(kept, /-F \/w\/a\.log --pid=88/); assert.doesNotMatch(kept, /退出码/);
  for (const c of ["nohup python3 a.py > a.log 2>&1 &", "ssh box 'nohup python3 relay.py --listen 1 > a.log 2>&1 & echo $!'", "ssh box 'nohup ./job > a.log 2>&1 & sleep 2; curl -s localhost:80'", "ssh box './job > a.log 2>&1 & wait'",
    "ssh box 'nohup ./job > \"$(date +%s).log\" 2>&1 & echo $!'", "ssh box 'nohup ./job > /dev/null 2>&1 & echo $!'", "ssh box 'nohup a.sh > a.log & nohup b.sh > b.log & echo ok'", "ssh box 'nohup docker build . > a.log 2>&1 & echo ok'", "ssh winbox 'powershell -c \"Start-Process a.exe\"'", "ssh box './job > a.log 2>&1'"]) assert.equal(line(c, "77\n"), undefined, c);
  assert.equal(line("ssh box 'nohup ./job > a.log 2>&1 & echo $!'", "ssh: connect to host box port 22: Operation timed out\n"), undefined);
});

test("a change in between lets the same command run again; looking around does not", () => {
  const run = (between) => { let now = 0; const h = createHistory(ADVICE_DEFAULTS, () => now), one = (c, r) => { h.started(c, "j"); now += 100; h.ended(c, r); };
    one("labtool run a.txt", { ok: false, timedOut: true, seconds: 100 }); one(between, { ok: true, seconds: 1 }); return review("labtool run a.txt", { history: h })?.rule; };
  for (const c of ["labtool close s-1", "rm -f run.lock", "ssh box 'sudo systemctl restart db'"]) assert.equal(run(c), undefined, c);
  for (const c of ["labtool sessions", "labtool close --help", "ps aux | grep labtool", "kill -0 12", "grep -n close a.txt"]) assert.equal(run(c), "rerun", c);
});

test("looking into a wait loop, slow downloads without a limit, the login directory of another machine", () => {
  const loop = "ssh box 'until grep -q DONE job/run.log; do sleep 5; done'";
  assert.equal(looksInto("ssh box 'tail -n 20 job/run.log'", loop), true);
  for (const c of ["ls -la", "tail run.log", loop]) assert.equal(looksInto(c, loop), false, c);
  assert.match(fixes("for m in a b; do curl -s -o /dev/null -w '%{speed_download}' http://$m/x; done").join("\n"), /curl 加 -m 10/);
  assert.match(fixes("wget http://a/x.bin").join("\n"), /timeout 300/);
  assert.doesNotMatch(fixes("curl -m 60 -o x.bin http://a/x.bin").join("\n"), /没写时限|正常的/);
  assert.match(fixes("npm run build").join("\n"), /编译、测试慢是正常的/);
  assert.equal(wideSearch("ssh box 'pwd; grep -R chunk_rows . | head'"), undefined);
  assert.equal(wideSearch("ssh box 'cd srv/job && grep -R chunk_rows .'"), undefined);
  assert.equal(wideSearch("ssh box 'cd /data && grep -R x .'")?.root, "/data");
  assert.equal(wideSearch("ssh box 'grep -R x ~'")?.root, "~");
});

test("ssh that does not return because of the background chain it started: the reminder names the cause", () => {
  const held = (c) => /换成分号/.test(fixes(c).join("\n"));
  assert.ok(held("ssh edge-1 'cd ~ && nohup ./build/build_all > build/build.log 2>&1 & echo pid:$!; sleep 1; cat build/build.log'"));
  assert.ok(held("ssh box 'cd /srv/app && CACHE_DIR=$HOME/cc nohup python3 job.py >> run.log 2>&1 </dev/null &'"));
  assert.ok(!held("ssh edge-1 'cd ~; nohup ./build/build_all > build/build.log 2>&1 </dev/null & echo $!'"));
  assert.ok(!held("ssh edge-1 'nohup ./build/build_all > build/build.log 2>&1 & echo $!'"));
  assert.ok(!held("ssh edge-1 'cd ~ && ./build/build_all > build/build.log 2>&1 && echo ok'"));
  assert.ok(!held("cd ~/app && nohup ./build_all > build.log 2>&1 & echo $!"));
  // The log comes first, as a command that works from here.
  assert.match(fixes("ssh edge-1 'cd /srv/app && nohup ./build_all > build.log 2>&1 & echo $!'")[0], /ssh edge-1 'tail -n 20 \/srv\/app\/build\.log'/);
  assert.match(followText("ssh edge-1 'cd ~ && nohup ./build/build_all > build/build.log 2>&1 & echo started pid $!'", "started pid 35168\n", "run"), /-F ~\/build\/build\.log --pid=35168'/);
});

test("suggestions with escaped quotes over several layers; without suggestions the texts still read well", () => {
  const nested = `bash -c "bash -c \\"echo \\\\\\"a b\\\\\\"; sleep 6\\"; true"`;
  assert.match(fixes(nested).join("\n"), /里层代码存成 job\.sh，再跑 bash job\.sh/);
  // Something that cannot be read as a command makes every one of them fail.
  const command = { toString() { throw new Error("broken on purpose"); } };
  const errors = [], failed = (error) => errors.push(error.message);
  for (const locale of ["zh", "en"]) for (const text of [
    overtimeText({ command, seconds: 90, stop: "S", keep: "K", failed }, locale),
    overtimeText({ command, seconds: 90, recent: "line", stop: "S", keep: "K", failed }, locale),
    stoppedText({ command, seconds: 90, more: "M", failed }, locale),
    ranOutText({ command, seconds: 90 }, locale, failed),
    refusalText({ rule: "rerun", command, seconds: 90 }, locale, failed),
    refusalText({ rule: "loop-again", command, seconds: 90 }, locale, failed),
    refusalText({ rule: "wide-search", tool: "find", root: "/", pattern: command, mac: true }, locale, failed),
  ]) assert.doesNotMatch(text.replace(/\S*(?:输出|of output)[：:]\nline/, ""), /[：:，,]\s*(?:\n|$)|\n\n|undefined|What to check|可以这样查/);
  assert.equal(errors.length, 14);
});

test("nix: building is a build, a program run by nix is reminded once and never stopped, short commands stay ordinary", () => {
  const ordinary = { seconds: 90, quiet: 45, again: true };
  const build = ["nix build", "nix build .#x -L", "nix --extra-experimental-features 'nix-command flakes' build .#x", "nix --option cores 4 build", "nix-build", "nix-build '<nixpkgs>' -A hello",
    "sudo nixos-rebuild switch --flake .#h", "darwin-rebuild switch", "home-manager switch", "nix flake check", "nix-env -iA nixpkgs.hello", "nix-env -f '<nixpkgs>' -iA hello", "nix profile install nixpkgs#hello", "nix-store -r /nix/store/x.drv",
    "nix develop", "nix shell nixpkgs#hello", "nix-shell", "nix-shell -p hello", "timeout 900 nix build", "cd a && nix build && ./result/bin/x", "ssh box 'cd /etc/nixos && nixos-rebuild switch'", "bash -c \"nix build\"",
    "nix develop -c make", "nix develop -c bash -c 'cd x && make'", "nix-shell --run make", "nix develop -c npm test"];
  for (const c of build) { assert.equal(overtimeAt(c), undefined, c); assert.ok(!mayStop(c), c); assert.equal(nixWork(c)?.type, "build", c); }
  for (const c of ["nix run nixpkgs#hello", "nix run .#app -- --version", "nix develop -c ./run.sh", "nix develop .#a --command python3 a.py --n 3", "nix shell nixpkgs#hello -c hello --help", "nix env shell nixpkgs#hello -c hello", "nix-shell -p hello --run hello", "nix-shell --run 'find . -name x'", "echo ls | nix-shell -p hello", "nix fmt"]) {
    assert.deepEqual(overtimeAt(c), { seconds: 150, quiet: 45 }, c); assert.ok(!mayStop(c), c); assert.equal(nixWork(c)?.type, "run", c);
  }
  for (const c of ["nix eval .#x", "nix eval nixpkgs#build", "nix --version", "nix build --help", "nix build --dry-run .#x", "nix search nixpkgs hello", "nix flake show", "nix flake check --no-build", "nix profile list", "nix-env -q", "nix-store -q --tree /run/current-system", "nixos-rebuild list-generations", "home-manager generations",
    "grep -rn \"nix build\" docs", "echo nix build", "cat ~/.config/nix/nix.conf"]) { assert.deepEqual(overtimeAt(c), ordinary, c); assert.equal(nixWork(c), undefined, c); }
  for (const c of ["nix eval .#x", "nix --version", "nix flake show", "nix-env -q", "home-manager generations"]) assert.ok(mayStop(c), c);
  // An estimate counts as for any command, without the "most likely it hangs" that follows for others.
  assert.deepEqual(overtimeAt("# est 60s\nnix build"), { seconds: 120, quiet: 0, estimate: 60 });
});

test("make without arguments and bazel build are builds; other tools and mere mentions are not", () => {
  for (const c of ["make", "make -j8", "cd x && make", "(make)", "make; echo $?", "make\n./app", "sudo make", "ssh box make", "bazel build //x", "bazel --output_base=/tmp/b build //x"]) { assert.equal(overtimeAt(c), undefined, c); assert.ok(!mayStop(c), c); }
  for (const c of ["which make", "ls /usr/bin/make", "echo make", "./make", "bazel query //...", "bazel clean", "ninja", "python3 a.py", "render a.html"]) assert.equal(overtimeAt(c)?.seconds, c === "./make" ? undefined : 90, c);
});

test("reminders for nix look at the builders of the daemon, not at the process of nix", () => {
  const say = (command, locale = "zh", recent = "") => overtimeText({ command, seconds: 700, recent, stop: "S", keep: "K" }, locale), ps = 'ps -eo user,pid,etime,time,command | grep -E "[n]ixbld|[n]ix-daemon" | cut -c1-150';
  for (const [l, re] of [["zh", /不占 CPU、没有输出都正常/], ["en", /no CPU use and no output from this command are normal/]]) for (const recent of ["", "building '/nix/store/a.drv'..."]) {
    const text = say("nix build .#x", l, recent);
    assert.match(text, re); assert.ok(text.includes(`${ps}\n`)); assert.match(text, /df -h \/nix\n[\s\S]*nix build -L/); assert.doesNotMatch(text, /先看它占不占 CPU|See whether it uses CPU|等输入|waits for input/);
  }
  assert.doesNotMatch(say("nix build -L .#x"), /下次加 -L/);
  assert.doesNotMatch(say("nix-build"), /-L/); // prints the log anyway and does not know -L
  assert.ok(say("ssh box 'nixos-rebuild switch'").includes(`ssh box '${ps}'\n`));
  assert.match(say("nix run .#x"), /它可能卡住[\s\S]*按普通程序查它[\s\S]*\.\/result\/bin\//);
  assert.match(say("nix-shell -p a --run b"), /nix-shell … --run true/);
  assert.match(say("render a.html"), /先看它占不占 CPU/);
  assert.ok(fixes("nix build", false)[0].endsWith(ps));
});
