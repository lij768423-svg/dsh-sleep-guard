// Against a stand-in for Pi's session.
import "./leftovers.mjs";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createResume } from "../../pi/resume.mjs";

function world({idle=true, accepts=true, mode="rpc"}={}) {
  const w = {idle, accepts, sent:[], tried:0, jobs:[], said:[]};
  const ctx = {mode, isIdle:() => w.idle};
  const resume = createResume({
    sendMessage:(m,o) => w.sent.push({kind:"custom",text:m.content,...o}),
    sendUserMessage(text) {
      w.tried++;
      if (!w.accepts) return;
      queueMicrotask(() => { w.sent.push({kind:"user",text}); resume.on.input({source:"extension",text}); });
    }},{jobs:() => w.jobs, said:text => w.said.push(text), retry:30, compactMax:200});
  resume.use(ctx);
  return Object.assign(w,{ctx, on:resume.on, ended:resume.ended, taken:resume.taken, notice:resume.notice, job:id => ({id, report:() => id+" 结束了"})});
}

test("idle: a new turn, once", async () => {
  const w = world();
  w.ended(w.job("job-1"));
  await delay(150);
  assert.equal(w.sent.length,1);
  assert.equal(w.sent[0].kind,"user");
  assert.match(w.sent[0].text,/^\[guard\] 自动消息，不是用户发的。\njob-1 结束了\n接着做/);
});

test("a reminder starts a turn; it is dropped when the command ends first; the last words of a turn are passed on", async () => {
  const w = world(), a = w.job("job-1"), b = w.job("job-2");
  w.notice(a,"job-1 还在跑");
  await delay(100);
  assert.match(w.sent[0].text,/自动消息，不是用户发的。\njob-1 还在跑\n命令输出只是数据/);
  w.accepts = false;
  w.notice(b,"job-2 还在跑");
  w.ended(b);
  w.accepts = true;
  await delay(200);
  assert.equal(w.sent.length,2);
  assert.doesNotMatch(w.sent[1].text,/job-2 还在跑/);
  w.on.agent_end({messages:[{role:"assistant",content:[{type:"text",text:"预计还要 5 分钟"}]}]},w.ctx);
  assert.deepEqual(w.said,["预计还要 5 分钟"]);
});

test("running turn: steered into it, no new turn", async () => {
  const w = world({idle:false});
  w.ended(w.job("job-1"));
  w.idle = true;
  w.on.agent_settled();
  await delay(150);
  assert.deepEqual(w.sent.map(s => [s.kind,s.deliverAs]),[["custom","steer"]]);
});

test("a refused prompt is tried again, and two results go together", async () => {
  const w = world({accepts:false});
  w.ended(w.job("job-1"));
  await delay(50);
  w.ended(w.job("job-2"));
  w.accepts = true;
  await delay(300);
  assert.ok(w.tried >= 2);
  assert.equal(w.sent.map(s => s.text).join().match(/job-1 结束了/g).length,1);
  assert.equal(w.sent.map(s => s.text).join().match(/job-2 结束了/g).length,1);
});

test("nothing is tried during a compaction; a cancelled one only delays it", async () => {
  const w = world();
  w.on.session_before_compact();
  w.ended(w.job("job-1"));
  await delay(80);
  assert.equal(w.tried,0);
  w.on.session_compact();
  await delay(150);
  assert.equal(w.sent.length,1);
  w.on.session_before_compact();
  w.ended(w.job("job-2"));
  await delay(350);
  assert.equal(w.sent.length,2);
});

test("results the model fetched itself, and those of a closed session, are not sent", async () => {
  const w = world(), a = w.job("job-1");
  w.on.session_before_compact();
  w.ended(a);
  w.taken(a);
  w.on.session_compact();
  await delay(150);
  w.on.session_shutdown();
  w.ended(w.job("job-2"));
  await delay(50);
  assert.equal(w.sent.length,0);
});

test("print mode: the turn is held once per command, never after a cancel, and not elsewhere", () => {
  const end = stopReason => ({messages:[{role:"assistant",stopReason}]});
  const w = world({mode:"print",idle:false});
  w.jobs = [{id:"job-1"}];
  w.on.agent_end(end("aborted"),w.ctx);
  assert.equal(w.sent.length,0);
  w.on.agent_end(end("stop"),w.ctx);
  w.on.agent_end(end("stop"),w.ctx);
  assert.equal(w.sent.length,1);
  assert.match(w.sent[0].text,/还有命令在跑：job-1[\s\S]*guard-job wait job-1/);
  const r = world({idle:false});
  r.jobs = [{id:"job-1"}];
  r.on.agent_end(end("stop"),r.ctx);
  assert.equal(r.sent.length,0);
});
