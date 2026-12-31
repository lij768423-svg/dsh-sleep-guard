// A command that was handed back ends later. Its exit code and last lines go into the conversation once:
// into the running turn if there is one, otherwise as the start of a new turn.
//
// Why two ways: sendMessage() with triggerTurn skips prompt(), so a program that drives Pi over RPC and tracks its prompts does not
// see such a turn. sendUserMessage() goes through prompt(), in the terminal as well.

import { TEXT } from "./text.mjs";

export function createResume(pi, {jobs, said, locale=() => "zh", retry=1000, retryMax=30_000, compactMax=120_000}={}) {
  let waiting = [], ctx, sent, timer, delay = retry, compacting = 0, closed = false, blocked = new Set();
  const again = ms => { clearTimeout(timer); timer = setTimeout(flush,ms); timer.unref?.(); };
  const texts = () => TEXT[locale()].head+"\n"+waiting.map(job => job.report()).join("\n\n")+(waiting.some(job => !job.job) ? TEXT[locale()].tail : TEXT[locale()].data);

  function flush() {
    if (closed || !waiting.length || !ctx || sent) return; // sent: its own timer tries again
    clearTimeout(timer);
    let idle;
    try { idle = ctx.isIdle(); } catch { return; } // the session was replaced
    if (!idle) {
      pi.sendMessage({customType:"guard-job", content:texts(), display:true, details:{jobs:waiting.map(j => j.id)}},{triggerTurn:true,deliverAs:"steer"});
      waiting = [];
      return;
    }
    // Pi refuses a prompt during a compaction. It ends with an event, or not at all when it is cancelled.
    if (Date.now() < compacting) return again(Math.min(retryMax,compacting-Date.now()));
    // Taken only once the input event comes back: a refusal in between is reported to nobody.
    sent = {text:texts(), jobs:[...waiting]};
    pi.sendUserMessage(sent.text,{deliverAs:"steer"});
    clearTimeout(timer);
    timer = setTimeout(() => { if (sent) { sent = undefined; delay = Math.min(retryMax,delay*2); flush(); } },delay);
    timer.unref?.();
  }

  return {
    /** The turn in which a command was handed back. Kept to ask whether Pi is idle. */
    use(context) { ctx = context; },
    /** A handed-back command has ended and nobody is waiting for it. */
    ended(job) { if (!closed) { waiting = waiting.filter(j => j.job !== job); waiting.push(job); flush(); } },
    /** The model asked for the result itself before it was sent. */
    taken(job) { waiting = waiting.filter(j => j !== job && j.job !== job); },
    /** A reminder about a command that still runs. */
    notice(job, text) { if (!closed) { waiting.push({id:job.id, job, report:() => text}); flush(); } },
    on: {
      input(event) {
        if (!sent || event.source !== "extension" || event.text !== sent.text) return;
        waiting = waiting.filter(job => !sent.jobs.includes(job));
        sent = undefined; delay = retry;
        clearTimeout(timer);
        if (waiting.length) again(retry);
      },
      agent_settled() { if (waiting.length) again(50); },
      session_before_compact() { compacting = Date.now()+compactMax; },
      session_compact() { compacting = 0; if (waiting.length) again(100); },
      /** With -p Pi exits after the turn and takes the command with it: hold the turn once per command. */
      agent_end(event, context) {
        const last = event.messages?.findLast?.(m => m.role === "assistant");
        if (Array.isArray(last?.content)) said?.(last.content.map(c => c.type === "text" ? c.text : "").join("\n"),context);
        if (context.mode !== "print" && context.mode !== "json") return;
        if (last?.stopReason === "aborted" || last?.stopReason === "error") return;
        const left = jobs().filter(job => !blocked.has(job.id));
        if (!left.length) return;
        for (const job of left) blocked.add(job.id);
        pi.sendMessage({customType:"guard-job", display:true, content:TEXT[locale()].head+TEXT[locale()].left(left.map(j => j.id))},{triggerTurn:true,deliverAs:"followUp"});
      },
      session_shutdown() { closed = true; clearTimeout(timer); waiting = []; },
    },
  };
}
