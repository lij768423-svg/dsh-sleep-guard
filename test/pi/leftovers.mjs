// Imported by the tests of the Pi extension: no command they start outlives them, however they end.
// A small helper process knows the process groups that still run. When the test process is gone, for whatever reason, its input
// closes and it kills them. Signals end the test the normal way, so that its temporary directory goes too.
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const { spawn } = cp, HELPER = 'l=" "; while read -r a p; do case $a in +) l="$l$p ";; -) l="${l/ $p / }";; esac; done; for p in $l; do kill -9 -- -$p 2>/dev/null; done';
let helper;
cp.spawn = (...args) => {
  const child = spawn(...args);
  if (!args[2]?.detached || !child.pid) return child;
  if (!helper) {
    helper = spawn("/bin/bash", ["--noprofile", "--norc", "-c", HELPER], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
    helper.stdin.on("error", () => {});
    helper.unref(); helper.stdin.unref();
  }
  const { pid } = child;
  helper.stdin.write(`+ ${pid}\n`);
  // Forgotten only once the whole group is gone: its number may then belong to someone else.
  child.once("close", () => { try { process.kill(-pid, 0); } catch { helper.stdin.write(`- ${pid}\n`); } });
  return child;
};
syncBuiltinESMExports();
for (const [signal, code] of [["SIGTERM", 143], ["SIGINT", 130], ["SIGHUP", 129]]) process.once(signal, () => process.exit(code));
