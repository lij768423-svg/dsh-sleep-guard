import "./leftovers.mjs";
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

// Starts one command that ignores SIGTERM, with a child of its own, and then ends in the given way.
const CHILD = `
await import(process.argv[1]);
const { createGuard } = await import(process.argv[2]);
createGuard().run({ command: "trap '' TERM; sleep 40 & echo ready; sleep 40" }, { cwd: "/", ctx: {}, started: (p) => { pid = p; }, output: () => {
  console.log(pid);
  if (process.argv[3] === "exit") setTimeout(() => process.exit(0), 50);
  if (process.argv[3] === "throw") setTimeout(() => { throw new Error("on purpose"); }, 50);
} });
let pid;`;
const alive = (pid) => { try { process.kill(-pid, 0); return true; } catch { return false; } };

test("a test that ends, fails or is killed leaves no command behind", async () => {
  for (const how of ["exit", "throw", "SIGTERM", "SIGKILL"]) {
    const child = spawn(process.execPath, ["--input-type=module", "-e", CHILD, new URL("./leftovers.mjs", import.meta.url).href, new URL("../../pi/runner.mjs", import.meta.url).href, how], { stdio: ["ignore", "pipe", "ignore"] });
    const closed = new Promise((r) => child.once("exit", r));
    const pid = await new Promise((r, no) => { child.stdout.once("data", (d) => r(Number(d))); child.once("exit", () => no(new Error("ended too early"))); });
    assert.ok(pid > 1, how);
    if (how.startsWith("SIG")) { assert.ok(alive(pid), how); child.kill(how); }
    await closed;
    for (const end = Date.now() + 15000; alive(pid) && Date.now() < end;) await delay(50);
    assert.ok(!alive(pid), how);
  }
});
