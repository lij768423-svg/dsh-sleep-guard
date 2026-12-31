import { test } from "node:test";
import assert from "node:assert/strict";
import { hidesOutput, sleepDecision } from "../lib/index.js";

// [command, opts, expected rule or null]
const CASES = [
  ["sleep 20; echo finished", {}, "fixed-sleep"],
  ["sleep 75; ssh host 'tail -4 /srv/x/run.log'", {}, "fixed-sleep"],
  ["systemctl --user restart x; sleep 12; curl -s localhost:1/health", {}, "fixed-sleep"],
  // One pause of up to ten seconds and then a look.
  ["systemctl --user restart x; sleep 10; curl -s localhost:1/health", {}, null],
  ["ssh box 'nohup srv >srv.log 2>&1 & sleep 8; ss -ltn | grep 80'", {}, null],
  ["sleep 5; echo ---; ssh box 'tail -n 5 run.log'", {}, null],
  ["open app; sleep 6; b=$(ls out | wc -l); echo $b", {}, null],
  ["app open x; sleep 3; sleep 6; app list-items", {}, "fixed-sleep"],
  ["app open x; sleep 6; app list-items", {}, null],
  ["sleep 8; python3 next.py", {}, "fixed-sleep"],
  ["sleep 8", {}, "fixed-sleep"],
  ["sleep 8; tail a.log; sleep 8; tail a.log", {}, "fixed-sleep"],
  ["sleep 2m && ls", {}, "fixed-sleep"],
  ["python3 -c 'import time; time.sleep(30); print(1)'", {}, "fixed-sleep"],
  ["ssh h 'bash -s' <<'EOF'\ncd /d\nfor i in $(seq 1 22); do\n  grep -q DONE log && break\n  sleep 60\ndone\nEOF", {}, "slow-poll"],
  ["while ! curl -fs x; do sleep 15; done", {}, "slow-poll"],
  ["ssh h 'sleep 60; tail log'", {}, "fixed-sleep"],
  ["bash -c \"sleep 30\"", {}, "fixed-sleep"],
  // allowed
  ["sleep 3; tail log", {}, null],
  ["nohup ./srv > log 2>&1 & sleep 2; tail -2 log", {}, null],
  ["timeout 90 bash -c 'until curl -fsS -m 2 http://127.0.0.1:8080/ >/dev/null; do sleep 1; done' && echo READY", {}, null],
  ["timeout 1800 bash -c \"until [ -f x.rc ]; do sleep 5; done\"", {}, null],
  ["for i in $(seq 1 22); do grep -q DONE log && break; sleep 60; done", { background: true }, null],
  ["sleep 300; tail -50 run.log", { background: true }, "background-sleep"],
  ["ssh h 'sleep 240; tail log'", { background: true }, "background-sleep"],
  ["sleep 20; tail log", { background: true }, null],
  ["python3 -c 'import time; time.sleep(60)'", { background: true }, null],
  ["(sleep 30; kill $PID) & wait $PID", {}, null],
  ["nohup bash -c 'while true; do date; sleep 60; done' > tick.log 2>&1 &", {}, null],
  ["cat > run.sh <<'EOF'\n#!/bin/bash\nsleep 60\nEOF\nchmod +x run.sh", {}, null],
  ["ssh h 'bash -s' <<'OUTER'\ncat > /d/run.sh <<'EOF'\nsleep 120\nEOF\nnohup /d/run.sh &\nOUTER", {}, null],
  ["grep -rn 'sleep 60' src/", {}, null],
  ["echo \"sleep 60\" >> notes.txt", {}, null],
  ["ssh -o ConnectTimeout=10 host 'cd /d && nohup ./run.sh >/dev/null 2>&1 </dev/null & echo \"pid $!\"; sleep 3; tail -2 log'", {}, null],
  ["(sleep 4; printf 'QUIT\\r\\n') | nc -w 6 192.0.2.10 21", {}, null],
  ["echo $((60*2)); ls -la ~/sleep-logs", {}, null],
  // Quoted text that is searched for, printed or replaced is no wait, in the foreground, in a loop or in the background.
  ...[
    'pgrep -f "sleep 30"', 'pgrep -af "holder.sh|sleep 30" | head', 'pkill -f "sleep 30"', `python3 -c "print('sleep 30')"`, `python3 -c "s = open('a.sh').read(); open('a.sh', 'w').write(s.replace('sleep 30','sleep 3'))"`, `node -e "console.log('sleep 60')"`,
    `ssh h 'pgrep -f "sleep 30"'`, `ssh h pgrep -f "sleep 30"`, `bash -c "pkill -f 'sleep 60'"`, 'MSG="sleep 60"', `python3 - <<'EOF'\nimport re\nprint(re.sub('sleep 60', '', "it's"))\nEOF`, `python3 -c "\nfor x in ['sleep 60']:\n    print(x)\n"`,
    `python3 -c "print('time.sleep(60)')"`, 'pgrep -f "time.sleep(60)"', 'test "$(pgrep -f "sleep 60")" = ""', `python3 -c "import subprocess; subprocess.run(['pgrep', '-f', 'sleep 60'])"`, `docker exec c pgrep -f "sleep 60"`, `node -e "/x/.exec('sleep 60')"`,
    `ssh win 'powershell -c "Write-Host \\"Start-Sleep 60\\""'`,
  ].flatMap((c) => [[c, {}, null], [c, { background: true }, null], [`while ${c.includes("\n") ? "true" : c}; do ${c.includes("\n") ? c + "\n" : ""} sleep 1; done`, {}, null]]),
  // What the quotes hold does run.
  ...["sleep 30", "sleep 60; cat log", "(sleep 60)", "true && sleep 60", "timeout 90 sleep 60", 'bash -c "sleep 60"', 'nohup sh -c "sleep 60; echo"', 'eval "sleep 60"', "ssh h 'sleep 60; tail log'",
    `ssh -o ConnectTimeout=5 h bash -lc "'sleep 60'"`, `ssh h "bash -c 'sleep 60'"`, "bash -c \\\n  \"date; sleep 60\"", `ssh h 'cat > a.sh <<'"'"'EOF'"'"'\necho hi\nEOF\nbash a.sh & sleep 60; tail log'`, "timeout 90 ssh -p 22 h './go & sleep 60; tail log'", "timeout -k 5 90 sudo -u me ssh h 'sleep 60; ls'", "tailscale ssh root@h 'date; sleep 60'", "sshpass -p x ssh h 'sleep 60'", `docker exec c sh -c "sleep 60"`, `sudo -u me timeout 90 bash -c 'echo "a"; sleep 60'`, 'x="$(sleep 60)"', "bash <<< 'sleep 60'", "bash -s <<'EOF'\necho \"it's\"; sleep 60\nEOF", "echo \"don't\"; sleep 60", "# don't\nsleep 60",
    "cat <<'EOF'\ndon't\nEOF\nsleep 60", `python3 -c "import os; os.system('sleep 60')"`, `python3 -c "import subprocess; subprocess.run('sleep 60', shell=True)"`, `python3 -c "import subprocess; subprocess.run(['bash', '-c', 'sleep 60'])"`, `python3 -c "import subprocess as s; c = 'sleep 60'; s.run(c, shell=True)"`,
    `python3 -c "from subprocess import run; run('sleep 60', shell=True)"`, `node -e "require('child_process').execSync('sleep 60')"`, "perl -e 'sleep 60'"].flatMap((c) => [[c, {}, "fixed-sleep"], [c, { background: true }, "background-sleep"]]),
  ...[`python3 -c "import time; time.sleep(60)"`, `python3 -c "import time; print('x'); time.sleep(60)"`, "python3 - <<'EOF'\nimport time\ntime.sleep(60)\nEOF"].flatMap((c) => [[c, {}, "fixed-sleep"], [c, { background: true }, null]]),
  [`while pgrep -f "sleep 30"; do sleep 15; done`, {}, "slow-poll"],
  [`bash -c "while pgrep -f 'x y'; do sleep 60; done"`, {}, "slow-poll"],
];

for (const [command, opts, want] of CASES) {
  test(`${want ?? "allow"}: ${command.replace(/\n/g, " ⏎ ").slice(0, 80)}`, () => {
    assert.equal(sleepDecision(command, opts)?.rule ?? null, want);
  });
}

test("thresholds come from the config", () => {
  const cfg = { fixedSleepMaxSec: 30, loopSleepMaxSec: 60 };
  assert.equal(sleepDecision("sleep 20; ls", {}, cfg), undefined);
  assert.equal(sleepDecision("sleep 30; ls", {}, cfg)?.rule, "fixed-sleep");
  assert.equal(sleepDecision("while true; do sleep 59; done", {}, cfg), undefined);
});

test("only a long command piped into tail hides its output", () => {
  const bg = { background: true };
  assert.equal(hidesOutput("python3 train.py 2>&1 | tail -40", bg), true);
  assert.equal(hidesOutput("timeout 300 ssh h 'make test 2>&1 | tail -n 20'"), true);
  assert.equal(hidesOutput("timeout 5m ./run | tail; echo done", {}), true);
  assert.equal(hidesOutput("python3 train.py 2>&1 | tail -40", {}), false);
  assert.equal(hidesOutput("tail -40 run.log", bg), false);
  // One line taken to decide whether a loop goes on is not the output of the command.
  assert.equal(hidesOutput("timeout 900 bash -c 'while true; do s=$(ssh h \"cat a.log\" | tail -1); [ \"$s\" = DONE ] && break; sleep 5; done'", bg), false);
  assert.equal(hidesOutput("until [ \"$(ssh h 'cat (a) b' | tail -1)\" = DONE ]; do sleep 5; done", bg), false);
  assert.equal(hidesOutput("out=$(python3 train.py | tail -40); echo \"$out\"", bg), true);
  assert.equal(hidesOutput("for f in *; do python3 train.py $f | tail -4; done", bg), true);
  assert.equal(hidesOutput("make 2>&1 | tail -f", bg), false);
  assert.equal(hidesOutput("make 2>&1 | grep -v warn", bg), false);
  assert.equal(hidesOutput("echo 'make | tail -4' >> notes", bg), false);
});

test("Windows waits: ping -n, timeout /t and Start-Sleep count as sleep", () => {
  const rule = (c, background = false) => sleepDecision(c, { background })?.rule;
  assert.equal(rule("ssh win 'start setup.exe & ping -n 90 127.0.0.1 >nul & type C:\\x\\log.txt'"), "fixed-sleep");
  assert.equal(rule("ssh win 'timeout /t 60 & dir'", true), "background-sleep");
  assert.equal(rule("ssh win 'powershell -c \"Start-Sleep -Seconds 45; type a.log\"'"), "fixed-sleep");
  for (const c of ["ping -n 3 127.0.0.1", "ping -n 20 example.com", "timeout 60 ls"]) assert.equal(rule(c), undefined, c);
});
