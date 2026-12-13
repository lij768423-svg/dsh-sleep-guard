import { test } from "node:test";
import assert from "node:assert/strict";
import { sleepDecision } from "../lib/index.js";

// [command, opts, expected rule or null]
const CASES = [
  ["sleep 20; echo finished", {}, "fixed-sleep"],
  ["sleep 75; ssh host 'tail -4 /data/x/batch.log'", {}, "fixed-sleep"],
  ["systemctl --user restart x; sleep 10; curl -s localhost:1/health", {}, "fixed-sleep"],
  ["sleep 2m && ls", {}, "fixed-sleep"],
  ["python3 -c 'import time; time.sleep(30); print(1)'", {}, "fixed-sleep"],
  ["ssh h 'bash -s' <<'EOF'\ncd /d\nfor i in $(seq 1 22); do\n  grep -q DONE log && break\n  sleep 60\ndone\nEOF", {}, "slow-poll"],
  ["while ! curl -fs x; do sleep 15; done", {}, "slow-poll"],
  ["ssh h 'sleep 60; tail log'", {}, "fixed-sleep"],
  ["bash -c \"sleep 30\"", {}, "fixed-sleep"],
  // allowed
  ["sleep 3; tail log", {}, null],
  ["nohup ./srv > log 2>&1 & sleep 2; tail -2 log", {}, null],
  ["timeout 90 bash -c 'until curl -fsS -m 2 http://127.0.0.1:18188/ >/dev/null; do sleep 1; done' && echo READY", {}, null],
  ["timeout 1800 bash -c \"until [ -f x.rc ]; do sleep 5; done\"", {}, null],
  ["for i in $(seq 1 22); do grep -q DONE log && break; sleep 60; done", { background: true }, null],
  ["sleep 300; echo hi", { background: true }, null],
  ["(sleep 30; kill $PID) & wait $PID", {}, null],
  ["nohup bash -c 'while true; do date; sleep 60; done' > tick.log 2>&1 &", {}, null],
  ["cat > run.sh <<'EOF'\n#!/bin/bash\nsleep 60\nEOF\nchmod +x run.sh", {}, null],
  ["ssh h 'bash -s' <<'OUTER'\ncat > /d/run.sh <<'EOF'\nsleep 120\nEOF\nnohup /d/run.sh &\nOUTER", {}, null],
  ["grep -rn 'sleep 60' src/", {}, null],
  ["echo \"sleep 60\" >> notes.txt", {}, null],
  ["ssh -o ConnectTimeout=10 host 'cd /d && nohup ./run.sh >/dev/null 2>&1 </dev/null & echo \"pid $!\"; sleep 3; tail -2 log'", {}, null],
  ["(sleep 4; printf 'QUIT\\r\\n') | nc -w 6 172.17.0.2 21", {}, null],
  ["echo $((60*2)); ls -la ~/sleep-logs", {}, null],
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
