// Offline, inside a temporary directory.
import "./leftovers.mjs";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { ADVICE_DEFAULTS } from "../../lib/advice.js";
import { WATCH_DEFAULTS } from "../../lib/output.js";
import { breakFixes, NESTED } from "../broken-fixes.mjs";
import { createAdvised } from "../../pi/advised.mjs";
import { createGuard, groupCpu } from "../../pi/runner.mjs";
import { locate } from "../../lib/probe.js";

const cwd = realpathSync(mkdtempSync(join(tmpdir(),"pi-advice-")));
process.on("exit",() => rmSync(cwd,{recursive:true,force:true}));
function world(cfg={}, rules={}, soft=60, hooks={}) {
  const advised = createAdvised(createGuard(),{rules, soft, ...hooks, cfg:{...WATCH_DEFAULTS,...ADVICE_DEFAULTS,overMinSec:0.3,...cfg}});
  const run = async (command, extra={}, signal, session="s") => {
    let text = "";
    const result = await advised.run({command,...extra},{cwd,ctx:{mode:hooks.mode ?? "print",sessionManager:{getSessionId:() => session}},
      signal,output:chunk => { text += chunk; }});
    return {...result,text};
  };
  run.edited = () => advised.edited({sessionManager:{getSessionId:() => "s"}});
  run.said = text => advised.said(text,{sessionManager:{getSessionId:() => "s"}});
  run.running = () => advised.running().map(j => j.id);
  return run;
}

// Everything here that would never end gives up by itself in the end.
const HANG = "python3 -c 'import signal; signal.alarm(40); signal.pause()'", BUSY = "while ((SECONDS<30)); do :; done";

test("code inside code is parsed before the run, in the sample too; the same command again goes through", async () => {
  const run = world(), broken = `bash -c 'touch ran; if true; then echo a'`;
  const r = await run(broken);
  assert.equal(r.code,2);
  assert.equal(r.rule,"inner-syntax");
  assert.match(r.message,/bash job\.sh/);
  assert.ok(!existsSync(join(cwd,"ran")));
  assert.equal((await run("echo full",{sample:"python3 -c 'print(1'"})).rule,"inner-syntax");
  assert.notEqual((await run(broken)).rule,"inner-syntax");
  assert.equal((await run("python3 -c 'print(1)'")).text,"1\n");
});

test("waiting for a file that is not there is refused once and names the real one", async () => {
  const run = world({},{"wait-path":true}), wait = "timeout 5 bash -c 'until grep -q ok train_v2.log; do sleep 0.2; done'; echo end";
  writeFileSync(join(cwd,"train-v2.log"),"ok\n");
  const r = await run(wait,{sample:"true"});
  assert.equal(r.rule,"wait-path");
  assert.match(r.message,/train-v2\.log/);
  writeFileSync(join(cwd,"train_v2.log"),"ok\n");
  assert.equal((await run(wait,{sample:"true"})).text.includes("end\n"),true);
});

test("a nested command that lost its quotes gets the script form with its output", async () => {
  const run = world({},{nested:true}), nested = `X='('; bash -c "bash -c \\"echo $X\\""`;
  const r = await run(nested);
  assert.notEqual(r.code,0);
  assert.match(r.message,/套了 2 层[\s\S]*job\.sh/);
  assert.match((await run(nested+"; true")).text,/套了 2 层/);
});

test("a task left in the background over ssh comes with a command that follows its log", async () => {
  const bin = join(cwd,"fakebin"); mkdirSync(bin,{recursive:true});
  writeFileSync(join(bin,"ssh"),'#!/usr/bin/env bash\necho 4711\n',{mode:0o755});
  const r = await world()(`PATH=${bin}:$PATH ssh box 'nohup ./job.sh > /srv/a.log 2>&1 & echo $!'`);
  assert.match(r.text,/直接跑这条[\s\S]*ssh -o ServerAliveInterval=15 box 'tail -n \+1 -F \/srv\/a\.log --pid=4711'/);
});

test("nothing printed at all: asked earlier; the end is said after idle notes", async () => {
  const cfg = {silentSec:0.3}, quiet = world(cfg,{},15), loud = world(cfg,{},1.5);
  const at = async (run,c) => { const t = Date.now(); assert.ok((await run(c)).running); await run("guard-job stop job-1"); return Date.now()-t; };
  const [a,b] = await Promise.all([at(quiet,HANG),at(loud,"sleep 20")]);
  assert.ok(a < 12000 && b >= 1500,`${a} ${b}`);
  let text = ""; const guard = createGuard({idleMs:80}), opts = {cwd,ctx:{},fullAccess:true,output:x => { text += x; }};
  assert.equal((await guard.run({command:"sleep 0.3; printf CODE-1"},opts)).code,0);
  assert.match(text,/无输出[\s\S]*\nCODE-1\n\[guard\] 命令已结束，退出码 0\n$/);
  text = ""; await guard.run({command:"printf x"},opts); assert.equal(text,"x\n");
});

test("all of the output comes through: long lines, many lines, no line end; what looks like a password only goes with hideSecrets", async () => {
  const get = async (command, hideSecrets) => { let text = ""; const r = await createGuard({hideSecrets}).run({command},{cwd,ctx:{},output:x => { text += x; }}); assert.equal(r.code,0); return text; };
  assert.equal(await get("python3 -c \"print('x'*9000)\""),"x".repeat(9000)+"\n");
  assert.equal(await get("seq 5000"),Array.from({length:5000},(_,i) => i+1+"\n").join(""));
  assert.equal(await get("head -c 2500000 /dev/zero | tr '\\0' y"),"y".repeat(2500000)+"\n");
  const code = "const token = readToken();\npassword: str = ''\nAuthorization: Bearer abcdefgh\n-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\nhttps://u:p@h/x\n";
  writeFileSync(join(cwd,"code.txt"),code);
  assert.equal(await get("cat code.txt"),code);
  assert.equal(await get("cat code.txt",true),"const token = [已隐藏]\npassword: [已隐藏]\n[已隐藏请求头]\nhttps://[已隐藏]@h/x\n");
});

test("memory for a command nobody waits for is limited, and that is said; what was shown before does not count", async () => {
  const run = world({},{},0.5,{keepChars:20000});
  const all = await run("seq 9000"); assert.match(all.text,/^1\n2\n[\s\S]*\n9000\n$/); assert.doesNotMatch(all.text,/没有保留/);
  assert.ok((await run("echo begin; sleep 1; seq 9000")).running);
  while (run.running().length) await delay(50);
  const {text} = await run("guard-job wait job-2");
  assert.match(text,/^\[guard\] 等待期间的输出太多，更早的没有保留\n[\s\S]*\n9000\n$/); assert.ok(text.length <= 21000);
});

// Processor time as a computing command would show it, however little a busy computer leaves for it.
const working = () => { const since = Date.now(); return () => (Date.now()-since)/1000; };

test("processor time of a process group: next to nothing for a waiting command, more and more for a computing one", async () => {
  for (const [command, enough] of [[HANG,false],[BUSY,true]]) {
    const stop = new AbortController(); let pid;
    const done = createGuard().run({command},{cwd,ctx:{},signal:stop.signal,output() {},started:p => { pid = p; }});
    try {
      let cpu; const until = Date.now()+(enough ? 25000 : 2000);
      do { await delay(200); cpu = pid && groupCpu(pid) || cpu; } while (Date.now() < until && !(enough && cpu > 0.5));
      assert.ok(enough ? cpu > 0.5 : (cpu ?? 0) < 0.5,`${command} ${cpu}`);
    } finally { stop.abort(); await done; }
  }
});

test("processor time that cannot be read is no reason to stop; stopped only after two readings; wait then gives that result", async () => {
  const cfg = {againSec:0.4,lateSec:0.2}, readings = [undefined,5,undefined,5]; let calls = 0;
  const a = world(cfg,{},0.3,{mode:"rpc",ended() {},notice() {},cpuOf:() => readings[calls++]}), b = world(cfg,{},0.3,{mode:"rpc",ended() {},notice() {},cpuOf() {}});
  assert.ok((await a(HANG)).running); assert.ok((await b(HANG)).running);
  try {
    for (const end = Date.now()+20000; a.running().length && Date.now() < end;) await delay(50);
    assert.deepEqual(a.running(),[]); assert.equal(calls,4);
    assert.deepEqual(b.running(),["job-1"]);
    const r = await a("guard-job wait job-1");
    assert.equal(r.code,124); assert.doesNotMatch(r.text+r.message,/没有再等/);
  } finally { await b("guard-job stop job-1"); }
});

test("a line or two at the start is no sign of life: stopped as well, unless it computes; a loop needs a look first", async () => {
  const cfg = {againSec:0.5,lateSec:0.2,openingSec:0.8}, make = (c,hooks) => { const log = [], run = world({...cfg,...c},{},0.3,{...hooks,mode:"rpc",ended:job => log.push(job.report()),notice:(job,text) => log.push(text)}); return {log,run}; };
  const a = make(), b = make(), c = make({againSec:1.6},{cpuOf:working()}), d = make({loopCheckSec:0.3});
  const loop = "while test ! -f never && ((SECONDS<40)); do sleep 0.2; done";
  await Promise.all([a.run("echo hi; "+HANG),b.run("python3 -c 'import select,signal; signal.alarm(40); select.select([],[],[],1.2); print(1,flush=True); signal.pause()'"),c.run(BUSY),d.run(loop)]);
  try {
  d.run.said("预计还要 1 分钟。"); // it has not looked: does not count
  await delay(4600);
  assert.match(a.log.at(-1),/退出码 124[\s\S]*最后几行输出：\nhi/);
  for (const x of [b,c,d]) { assert.deepEqual(x.run.running(),["job-1"]); assert.ok(x.log.length >= 1); }
  } finally { for (const x of [a,b,c,d]) await x.run("guard-job stop job-1"); }
});

test("a search of a huge directory is refused with a replacement, in the sample too", async () => {
  const run = world();
  const r = await run("find ~ -name settings.toml");
  assert.equal(r.code,2);
  assert.match(r.message,/mdfind -name 'settings\.toml'|systemctl cat/);
  assert.equal((await run("echo full",{sample:"grep -r x /"})).code,2);
  assert.equal((await run("find . -name settings.toml")).code,0);
});

test("past the estimate the call returns early, the command goes on, wait gives the result once", async () => {
  const run = world();
  const r = await run("# 预计 0.3 秒\necho begin; sleep 1.5; echo end");
  assert.equal(r.code,0);
  assert.equal(r.running,"job-1");
  assert.match(r.text,/begin[\s\S]*还在跑，编号 job-1[\s\S]*最后几行输出：\nbegin[\s\S]*guard-job stop job-1/);
  // The same command is not started twice.
  assert.match((await run("# 预计 0.3 秒\necho begin; sleep 1.5; echo end")).message,/还在后台跑（job-1/);
  assert.equal((await run("guard-job wait job-1",{},undefined,"other")).code,2);
  const done = await run("guard-job wait job-1");
  assert.equal(done.code,0);
  assert.equal(done.text,"end\n");
  assert.match((await run("guard-job wait job-1")).text,/已经结束，结果已经取过/);
  assert.equal((await run("guard-job wait job-9")).code,2);
});

test("without a timeout a command is handed back, runs on and gives its result once", async () => {
  const run = world({},{},0.5), command = "echo begin; sleep 1.5; echo end >> runs; cat runs";
  const r = await run(command);
  assert.equal(r.code,0);
  assert.equal(r.running,"job-1");
  assert.match(r.text,/begin[\s\S]*还在跑，编号 job-1[\s\S]*只是慢：再调用 bash，command 写 guard-job wait job-1/);
  assert.equal((await run("guard-job wait job-1")).text,"end\n");
  assert.equal((await run("sleep 1.2; echo same",{sample:"sleep 1.2; echo same"})).running,"job-2");
  // With a timeout it is stopped as before, and a stated estimate moves the reminder.
  assert.equal((await run("sleep 3",{timeout:1})).code,124);
  assert.equal((await run("# 预计 2 秒\nsleep 1; echo ok")).text,"ok\n");
  assert.equal((await run("sleep 1; echo ok",{timeout:30})).text,"ok\n");
});

test("a sample is asked for from ten minutes on and for batch jobs, unless there is a reason", async () => {
  const run = world();
  for (const [c,extra] of [["echo a",{timeout:600}],["for i in 1 2; do echo $i; done",{}],["# 预计 90 秒\necho b",{timeout:1300}],["# 预计 20 分钟，因为 只能整个跑\necho c",{timeout:2400}]]) assert.equal((await run(c,extra)).code,0,c);
  for (const [c,extra] of [["# 预计 10 分钟\necho d",{}],["# 预计 20 分钟：24 批\necho e",{}],["echo f | xargs -P 2 echo",{}]]) assert.match((await run(c,extra)).message,/需要 sample/,c);
});

test("stop ends the process, and the same command then needs a reason and more time", async () => {
  const run = world(), command = "# 预计 0.3 秒\nsleep 1.2; touch late";
  assert.ok((await run(command)).running);
  assert.equal((await run("guard-job stop job-1")).code,0);
  assert.match((await run(command)).message,/原样重跑/);
  assert.match((await run("# 预计 9 秒\nsleep 1.2; touch late")).message,/原样重跑/);
  await delay(900);
  assert.ok(!existsSync(join(cwd,"late")));
  assert.equal((await run("# 预计 9 秒，因为 它本来就慢\nsleep 1.2; touch late")).code,0);
  assert.ok(existsSync(join(cwd,"late")));
});

test("aborting the turn also stops a command that was already handed back", async () => {
  const run = world(), turn = new AbortController();
  assert.ok((await run("# 预计 0.3 秒\nsleep 1.2; touch aborted",{},turn.signal)).running);
  turn.abort();
  await delay(1000);
  assert.ok(!existsSync(join(cwd,"aborted")));
});

test("a limit says how long it ran, shows the last lines and what to change", async () => {
  const run = world();
  const r = await run("echo part; sleep 5",{timeout:1});
  assert.equal(r.code,124);
  assert.match(r.message,/跑了 1 秒到时限[\s\S]*最后几行输出：\npart[\s\S]*1\. [\s\S]*预计 2 秒，因为/);
  assert.match((await run("echo  part; sleep 5",{timeout:1})).message,/原样重跑/);
});

test("a sample with another value than the full command is sent back once", async () => {
  writeFileSync(join(cwd,"job.sh"),"echo $PAUSE_MS\n");
  const run = world(), command = "# 预计 90 秒\nPAUSE_MS=2000 bash job.sh", sample = "PAUSE_MS=2 bash job.sh --limit 1";
  const r = await run(command,{sample});
  assert.equal(r.rule,"trial-args");
  assert.match(r.message,/PAUSE_MS：试跑 2，正式 2000（正好差 1000 倍/);
  assert.equal((await run(command,{sample})).code,0);
  assert.equal((await world({}, {"trial-args":false})(command,{sample})).code,0);
});

test("ten minutes or more: handed back early once with a word on units, and it runs on", async () => {
  const run = world({longNoticeSec:0.3}), command = "# 预计 20 分钟\nsleep 1; echo end";
  const r = await run(command,{sample:"true"});
  assert.equal(r.running,"job-1");
  assert.match(r.text,/预计要跑 20 分钟[\s\S]*先告诉用户预计多久[\s\S]*guard-job wait job-1/);
  assert.equal((await run("guard-job wait job-1")).text,"end\n");
  assert.equal((await run(command,{sample:"true"})).running,undefined);
  assert.equal((await world({longNoticeSec:0.3},{"long-run":false})(command,{sample:"true"})).running,undefined);
});

test("nested advice is off by default", async () => {
  assert.doesNotMatch((await world()(`X='('; bash -c "bash -c \\"echo $X\\""`)).message,/套了/);
});

test("after a timeout or failure the same command may run again once a file was changed", async () => {
  const run = world(), file = join(cwd,"fixme.sh"), c = "bash fixme.sh";
  writeFileSync(file,"sleep 5\n");
  assert.equal((await run(c,{timeout:1})).code,124);
  assert.match((await run(c)).message,/原样重跑/);
  assert.equal((await run("echo 'echo fixed' > fixme.sh")).code,0);
  assert.equal((await run(c)).text,"fixed\n");
  writeFileSync(file,"exit 3\n");
  assert.equal((await run(c)).code,3);
  assert.match((await run(c)).message,/未重试/);
  writeFileSync(file,"echo again\n");
  run.edited();
  assert.equal((await run(c)).text,"again\n");
});

test("quick commands, plain failures and the sample rule are as before", async () => {
  const run = world();
  assert.equal((await run("echo ok")).text,"ok\n");
  assert.equal((await run("false")).code,1);
  assert.match((await run("# 预计 600 秒\necho x")).message,/sample/);
  assert.equal((await run("echo x; sleep 0.6",{timeout:600,sample:"echo s"})).code,0);
});

test("a sample that ran out of time does not count as a run of the full command", async () => {
  const run = world();
  assert.equal((await run("echo full",{timeout:1,sample:"sleep 3"})).code,124);
  assert.equal((await run("echo full",{timeout:1,sample:"true"})).code,0);
});

test("a handed-back command that ends by itself is reported once, with exit code and last lines", async () => {
  const ended = [], run = world({},{},0.3,{mode:"rpc",ended:job => ended.push(job)});
  const r = await run("echo begin; sleep 0.8; seq 1 50; exit 3");
  assert.match(r.text,/结束本轮。到点前不再提醒；命令一结束，结果会自动送来/);
  assert.deepEqual(run.running(),["job-1"]);
  await delay(900);
  assert.equal(ended.length,1);
  assert.deepEqual(run.running(),[]);
  const text = ended[0].report();
  assert.match(text,/^job-1 结束了，退出码 3，用时 1 秒。命令：echo begin/);
  assert.match(text,/最后几行输出（完整的用 guard-job wait job-1 取）：\n21\n[\s\S]*\n50/);
  assert.doesNotMatch(text,/\n20\n|begin\n/);
  // The whole output once more on request, then only a word that it was sent.
  const all = await run("guard-job wait job-1");
  assert.equal(all.code,3);
  assert.match(all.text,/^1\n2\n/);
  assert.match((await run("guard-job wait job-1")).text,/结果已经送进对话/);
});

test("still silent: reminded once more, then stopped with the reason; not when a time was named or the command says it is long", async () => {
  const world2 = () => { const log = [], run = world({againSec:0.4,lateSec:0.2},{},0.3,{mode:"rpc",ended:job => log.push(job.report()),notice:(job,text) => log.push(text)}); return {log,run}; };
  const a = world2(), b = world2(), c = world2(), d = world2();
  await Promise.all([a.run(HANG),b.run(HANG),c.run("# 预计 0.2 秒\n"+HANG),d.run("timeout 30 "+HANG)]);
  b.run.said("进程在动，预计还要 1 分钟。");
  await delay(2000);
  assert.equal(a.log.length,2);
  assert.match(a.log[0],/^job-1 还在跑[\s\S]*多半卡死[\s\S]*guard-job stop job-1[\s\S]*自动停掉/);
  assert.match(a.log[1],/退出码 124[\s\S]*提醒两次后仍没人处理[\s\S]*# 预计 N 秒，因为/);
  assert.match((await a.run(HANG)).message,/原样重跑/);
  assert.deepEqual(b.log,[]);
  for (const x of [c,d]) { assert.equal(x.log.length,1); assert.doesNotMatch(x.log[0],/自动停掉/); }
  for (const x of [b,c,d]) { assert.deepEqual(x.run.running(),["job-1"]); await x.run("guard-job stop job-1"); }
});

test("guard-job wait does not wait for a command that shows no sign of work, whatever time was named", async () => {
  const wait = async (command, mode="rpc", said="", before, {againSec=60, cpuOf=() => 0}={}) => {
    const run = world({againSec},{},0.3,{mode,ended() {},notice() {},cpuOf}), r = await run(command);
    try {
      assert.ok(r.running,command); assert.equal(/guard-job wait/.test(r.text),mode === "print",command);
      if (mode === "rpc") assert.match(r.text,/不要反复查询/);
      await delay(1000);
      if (before) await run(before);
      return (await run(said+"guard-job wait job-1")).text;
    } finally { await run("guard-job stop job-1"); }
  };
  const [idle, others] = await Promise.all([
    Promise.all([wait(HANG),wait(HANG,"rpc","","cat /dev/null; ls"),wait(HANG,"rpc","# 预计 60 秒\n"),wait("# 预计 0.2 秒\n"+HANG),wait("timeout 30 "+HANG)]),
    // It computes, runs elsewhere, is slow by nature, loops, there is no other way to wait, or the model has just answered what it waited for.
    Promise.all([wait(HANG,"rpc","",undefined,{againSec:1.5,cpuOf:working()}),...[[HANG+" # ssh box"],["sleep 30"],["while test ! -f never && ((SECONDS<40)); do sleep 0.2; done"],[HANG,"print"],[HANG,"rpc","","echo yes > answer.txt"]]
      .map(([command,mode="rpc",said="",before]) => wait(command,mode,said,before,{againSec:1.5}))])]);
  for (const text of idle) assert.match(text,/没有再等 job-1：已经 \d+ 秒没有输出[\s\S]*CPU 一共只用了 0\.\d 秒[\s\S]*guard-job stop job-1/);
  for (const text of others) assert.doesNotMatch(text,/没有再等/);
});

test("errors in the output hand the command back at once, or start a turn", async () => {
  const cfg = {errorQuietSec:0.2,earlyCheckSec:0.3}, log = [], run = world(cfg,{},0.6,{mode:"rpc",notice:(job,text) => log.push(text)});
  const r = await run("for i in 1 2 3 4 5 6; do echo item $i FAILED: no field; done; "+HANG,{timeout:20});
  assert.match(r.text,/编号 job-1。已经运行[\s\S]*报错：item 1 FAILED[\s\S]*guard-job stop job-1/);
  await run("guard-job stop job-1");
  await run("sleep 1.2; echo 'fatal: disk is full'; "+HANG);
  await delay(1600);
  assert.match(log[0],/^job-2 还在跑[\s\S]*报错：fatal: disk is full/);
  await run("guard-job stop job-2");
  assert.equal((await world(cfg,{"early-error":false})("echo 'fatal: x'; sleep 0.8")).code,0);
});

test("no report for a command that was waited for, stopped or cancelled", async () => {
  const ended = [], run = world({},{},0.3,{mode:"rpc",ended:job => ended.push(job.id)}), turn = new AbortController();
  await run("sleep 0.8; echo a");
  assert.equal((await run("guard-job wait job-1")).text,"a\n");
  await run("sleep 5; echo b");
  assert.match((await run("guard-job stop job-2")).text,/已停掉/);
  await run("sleep 5; echo c",{},turn.signal);
  turn.abort();
  await delay(300);
  assert.deepEqual(ended,[]);
  assert.match((await run("guard-job wait job-3")).text,/已随取消停掉/);
});

test("guard-job in front of other commands works, elsewhere there is a hint", async () => {
  const run = world({},{},0.3);
  await run("sleep 30");
  const r = await run("# 先停掉\nguard-job stop job-1 && echo next");
  assert.match(r.text,/job-1 已停掉[\s\S]*\nnext\n$/);
  const b = (await run("sleep 0.7; echo part; exit 4")).running, w = await run("guard-job wait "+b+" && echo never");
  assert.equal(w.code,4);
  assert.match(w.message,/后面的命令没有执行/);
  const c1 = (await run("sleep 0.7; echo one")).running;
  assert.equal((await run("guard-job wait "+c1+"; echo two")).text,"one\ntwo\n");
  const last = (await run("sleep 31")).running;
  for (const c of ["echo a; guard-job stop "+last,"guard-job stop "+last+" | tail -5","guard-job list","guard-job wait "+last+" > out.txt"]) {
    const x = await run(c);
    assert.equal(x.code,2,c);
    assert.match(x.message,/只有 guard-job wait job-1（等结果）和 guard-job stop job-1/);
    assert.ok(x.message.endsWith("正在跑的："+last));
  }
  assert.equal((await run("echo 'a; guard-job stop job-4'")).text,"a; guard-job stop job-4\n");
  assert.match((await run("guard-job stop "+last+" 2>&1 || true")).text,/已停掉/);
});

test("rules from real cases: self-match, a wait loop run to its limit, fixed waits on Windows", async () => {
  const run = world();
  const self = `ssh box 'while pgrep -f train.py >/dev/null; do sleep 5; done'`;
  const r = await run(self);
  assert.equal(r.rule,"self-match");
  assert.match(r.message,/\[t\]rain\.py/);
  assert.equal((await run("ssh win 'start a.exe & ping -n 90 127.0.0.1 >nul & type o.txt'")).rule,"fixed-sleep");
  assert.equal((await world({},{"self-match":false,"inner-syntax":false})("true || "+self)).code,0);
  const loop = "timeout 21 bash -c 'until grep -q done never.log; do sleep 1; done'";
  writeFileSync(join(cwd,"never.log"),"running\n");
  const first = await run(loop,{timeout:40});
  assert.equal(first.code,124);
  assert.match(first.text+first.message,/跑满 21 秒的上限才停[\s\S]*never\.log/);
  assert.equal((await run("timeout 60 bash -c 'until grep -q done never.log; do sleep 2; done'",{timeout:70})).rule,"loop-again");
});

test("a wait loop is handed back after loopCheckSec, with a time limit too", async () => {
  const loop = "until test -e never.flag; do sleep 0.2; done", cfg = {loopCheckSec:0.4};
  const r = await world(cfg)(loop,{timeout:30});
  assert.ok(r.running);
  assert.match(r.text,/never\.flag/);
  assert.equal((await world(cfg,{"loop-check":false})(loop,{timeout:1})).code,124);
});

test("escaped quotes over several layers: handed back with the reminder, then ends as usual", async () => {
  for (const [locale,want] of [["zh",/还没结束[\s\S]*引号套了多层[\s\S]*job\.sh/],["en",/is not done[\s\S]*Quotes over several layers[\s\S]*job\.sh/]]) {
    const run = world({},{},0.5,{locale:() => locale}), r = await run(NESTED);
    assert.equal(r.code,0);
    assert.equal(r.running,"job-1");
    assert.match(r.text,want);
    const end = await run("guard-job wait job-1");
    assert.equal(end.code,0);
    assert.equal(end.running,undefined);
  }
});

test("suggestions that fail: every text goes out without them, no call fails, and the error is on record", async t => {
  const failed = [], notices = [], run = world({againSec:0.5},{},0.5,{mode:"tui", ended(){}, notice:(job,text) => notices.push(text), failed:message => failed.push(message)});
  breakFixes(t);
  // Handed back, reminded again while nobody waits, stopped by its limit, refused as the same command again.
  const r = await run(HANG);
  assert.equal(r.code,0);
  assert.equal(r.running,"job-1");
  assert.match(r.text,/还没结束[\s\S]*先看它占不占 CPU、写的文件变没变。\n都没动/);
  assert.deepEqual(failed,["broken on purpose"]);
  for (let i = 0; i < 40 && !notices.length; i++) await delay(100);
  assert.match(notices[0],/还是没有任何输出/);
  await run("guard-job stop job-1");
  const limit = "python3 -c 'import signal; signal.alarm(30); signal.pause()'", late = await run(limit,{timeout:1});
  assert.equal(late.code,124);
  assert.match(late.message,/不要原样重跑。\n确定只是慢/);
  const again = await run(limit,{timeout:1});
  assert.equal(again.rule,"rerun");
  assert.match(again.message,/原样重跑还会一样。\n/);
  assert.equal(failed.length,4);
  assert.doesNotMatch([r.text,...notices,late.message,again.message].join("\n"),/可以这样查|先查、先改|undefined/);
});

test("a record that cannot be written goes to stderr, and the call still succeeds", async t => {
  const lines = [], native = process.stderr.write;
  breakFixes(t);
  process.stderr.write = text => { lines.push(String(text)); return true; };
  t.after(() => { process.stderr.write = native; });
  for (const hooks of [{},{failed() { throw new Error("session replaced"); }}]) assert.equal((await world({},{},0.5,hooks)("sleep 1.5")).running,"job-1");
  assert.deepEqual(lines.filter(l => l.startsWith("[guard]")),Array(2).fill("[guard] advice failed: broken on purpose\n"));
});

test("nix: idle client, no output, the work in a process of another group: never stopped, waited for to the end; the same under an ordinary name is stopped", async () => {
  const bin = join(cwd,"nixbin"); mkdirSync(bin,{recursive:true});
  // The client starts a builder in a session of its own and sleeps until that is done, as nix does with its daemon.
  const client = `#!${process.execPath}
const {spawn} = require("node:child_process"), {existsSync} = require("node:fs"), done = process.argv[1]+"."+process.pid;
spawn("bash",["-c",'while ((SECONDS<7)); do :; done; echo ok > "$0"',done],{detached:true,stdio:"ignore"}).unref();
const t = setInterval(() => { if (existsSync(done)) { clearInterval(t); console.log("/nix/store/built"); } },200);\n`;
  for (const name of ["nix","render"]) writeFileSync(join(bin,name),client,{mode:0o755});
  const make = () => { const log = [], run = world({againSec:0.5,lateSec:0.2},{},0.3,{mode:"rpc",ended:job => log.push(job.report()),notice:(job,text) => log.push(text)}); return {log,run}; };
  const a = make(), b = make(), c = make(), path = `PATH=${bin}:$PATH `;
  const first = await Promise.all([a.run(path+"nix build .#x"),b.run(path+"nix run .#x"),c.run(path+"render page.html")]);
  try {
    for (const r of first) assert.ok(r.running);
    assert.match(first[0].text,/nixbld/); assert.match(first[2].text,/先看它占不占 CPU/);
    const waits = [a,b].map(x => x.run("guard-job wait job-1"));
    for (const end = Date.now()+6000; c.run.running().length && Date.now() < end;) await delay(50);
    assert.deepEqual(c.run.running(),[]); assert.match(c.log.at(-1),/退出码 124/);
    for (const x of [a,b]) assert.deepEqual(x.run.running(),["job-1"]);
    for (const r of await Promise.all(waits)) { assert.equal(r.code,0); assert.match(r.text,/\/nix\/store\/built/); assert.doesNotMatch(r.text,/没有再等|没有在干活/); }
  } finally { for (const x of [a,b,c]) await x.run("guard-job stop job-1"); }
});

test("bash and ps: the usual path first, then PATH; without bash a clear error", async () => {
  const dir = join(cwd,"path"), other = join(dir,"other"), script = (name,text,mode=0o755) => { const p = join(dir,name); writeFileSync(p,text,{mode}); return p; };
  mkdirSync(join(other,"tool"),{recursive:true});
  const tool = script("tool","#!/bin/sh\n"), usual = script("usual","#!/bin/sh\n"), before = process.env.PATH;
  script("plain","text",0o644);
  try {
    process.env.PATH = [".","",other,dir].join(":"); // not relative to wherever a command runs; a directory of that name is no program
    assert.equal(locate("tool",[usual]),usual);
    assert.equal(locate("tool",["/nonexistent/tool"]),tool);
    assert.equal(locate("plain",[]),undefined);
    assert.equal(locate("nothing",["/nonexistent/nothing"]),undefined);
  } finally { process.env.PATH = before; }
  if (existsSync("/bin/bash")) assert.equal(locate("bash",["/bin/bash"]),"/bin/bash"); // on macOS never the one of Homebrew
  const run = async (options) => { let text = ""; const r = await createGuard(options).run({command:"echo hi"},{cwd,ctx:{},output:x => { text += x; }}); return {...r,text}; };
  assert.equal((await run({shell:() => locate("bash",[])})).text,"hi\n");
  for (const [locale,re] of [["zh",/找不到 bash[\s\S]*PATH/],["en",/bash was not found[\s\S]*PATH/]]) { const r = await run({shell() {},locale:() => locale}); assert.equal(r.code,125); assert.match(r.message,re); }
});

test("a ps that is missing or does not know the options means the processor time is not known, and nothing is stopped for it", async () => {
  const ps = (name,body) => { const p = join(cwd,name); writeFileSync(p,"#!/bin/sh\n"+body+"\n",{mode:0o755}); return p; };
  assert.equal(groupCpu(7,ps("ps-good","printf '    7 00:01:05\\n    7   0:02.50\\n   70 00:09:00\\n'")),67.5);
  assert.equal(groupCpu(8,join(cwd,"ps-good")),0); // the list is good and the group gone: whoever still holds the output is elsewhere
  const bad = [ps("ps-refuses","echo \"ps: invalid option -- 'a'\" >&2; exit 1"),ps("ps-ignores","printf 'PID   USER     TIME  COMMAND\\n    7 root      0:00 sh\\n'"),ps("ps-empty","exit 0"),"/nonexistent/ps",undefined];
  for (const p of bad) assert.equal(groupCpu(7,p ?? null),undefined,String(p));
  const run = world({againSec:0.4,lateSec:0.2},{},0.3,{mode:"rpc",ended() {},notice() {},cpuOf:pid => groupCpu(pid,bad[1])});
  assert.ok((await run(HANG)).running);
  try { await delay(3000); assert.deepEqual(run.running(),["job-1"]); assert.doesNotMatch((await Promise.race([run("guard-job wait job-1"),delay(500,{text:""})])).text,/没有再等/); } finally { await run("guard-job stop job-1"); }
});
