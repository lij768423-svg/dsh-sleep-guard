// The heart of the extension: runs a command, hands it back when it takes too long, reminds, waits, stops. The rules and wording live in
// ../lib/advice.js, what running output means in ../lib/output.js, the local checks in ../lib/probe.js: the very files of the DSH plugin.
// Syntax checks and sample gating are in runner.mjs. Without a timeout a command is not stopped after 60 seconds but handed back after 90.
// When it ends by itself, `ended` (resume.mjs) sends the result into the conversation; `notice` does the same for a reminder.
import { homedir } from "node:os";
import { ADVICE_DEFAULTS, afterRun, attempt, followText, fixes, mayStop, parseEstimate, createHistory, isOn, looksInto, longEstimate, longText, overtimeAt, overtimeText, precheck, ranOutText, refusalText, review, stoppedText, trialFinding } from "../lib/advice.js";
import { WATCH_DEFAULTS, believed, heard, judge, newState, outputText, scanText } from "../lib/output.js";
import { probe } from "../lib/probe.js";
import { DEFAULT, LINE_LONG, MAX, groupCpu, redact as hide } from "./runner.mjs";
import { FINISHED, SAMPLE_OK, TEXT } from "./text.mjs";

// guard-job is no program. It stands alone or in front, with the next command after && ; or a new line.
const CONTROL = /^((?:[ \t]*#[^\n]*\n|\s)*)guard-job[ \t]+(wait|stop)[ \t]+(job-\d+)[ \t]*(?:2>&1[ \t]*)?(?:\|\|[ \t]*(?:true|:)[ \t]*)?(?:$|(&&|;|\n)\s*([\s\S]*)$)/;
const MISPLACED = /(?:^|[;&|\n(])\s*guard-job\b/;
// The last lines sent when a command ends by itself.
const REPORT_LINES = 30, REPORT_CHARS = 4000;
// Characters of output kept in memory per command.
const KEEP_CHARS = 2**24;
// A command without a timeout is handed back after `soft` seconds (default: cfg.unstatedSec) and runs on, at most this long.
const OPEN_SEC = 1800;
const now = () => Date.now()/1000;
// Without output and processor time it does nothing, whatever time was named. Not known for the far side of ssh.
const tells = command => !/\bssh\b/.test(command) && mayStop(command.replace(/^\s*#.*$/gm,"").replace(/\btimeout(?:\s+-\S+)*\s+\S+\s/g,""));

export function createAdvised(guard, {cfg={...WATCH_DEFAULTS,...ADVICE_DEFAULTS}, home=homedir(), rules={}, locale=() => "zh", soft=cfg.unstatedSec, hideSecrets=false, keepChars=KEEP_CHARS, cpuOf=groupCpu, ended, notice, taken, failed:keepRecord}={}) {
  // `trial` is always off: the guard already demands a sample for anything over 60 seconds.
  const on = rule => rule !== "trial" && isOn(rules,rule);
  const say = () => TEXT[locale()], zh = () => locale() === "zh", redact = text => hide(text,locale(),hideSecrets);
  // Making suggestions failed: the text goes out without them. The record goes to `failed` (index.ts: the session file), else to stderr.
  const failed = error => {
    const message = redact(String(error?.message ?? error));
    try { if (keepRecord) return keepRecord(message); } catch {}
    process.stderr.write("[guard] advice failed: "+message+"\n");
  };
  const histories = new Map(), jobs = new Map(), gone = new Map(); // gone: job id -> how it was dealt with
  let serial = 0;
  // A detached command must not outlive Pi. abort() signals its process group synchronously.
  const stopAll = () => { for (const job of jobs.values()) { job.cancelled = true; job.controller.abort(); } };
  const historyOf = id => {
    if (!histories.has(id)) histories.set(id,createHistory(cfg));
    return histories.get(id);
  };

  function start(params, opts) {
    const {command} = params, open = on("overtime") && params.timeout === undefined;
    let limit = on("overtime") ? overtimeAt(command,cfg) : undefined;
    if (limit?.loop && !on("loop-check")) limit = undefined;
    // `always`: handed back even if it is a server.
    if (open && !limit?.estimate) limit = {seconds:soft, quiet:0, always:true, again:limit?.again, blind:limit?.blind};
    const deadline = open ? Math.min(MAX,Math.max(OPEN_SEC,2*limit.seconds)) : undefined, timeout = deadline ?? params.timeout ?? DEFAULT;
    if (limit?.seconds >= timeout) limit = undefined;
    const job = {id:"job-"+(++serial), command, timeout, controller:new AbortController(), text:"", sent:0,
      state:newState(command,limit,now()), silent:true, stoppable:open && mayStop(command), history:historyOf(opts.scope),
      // The guard drops a sample that equals the command, or refuses both.
      full:!params.sample || params.sample.trim() === command.trim()};
    const add = text => {
      job.text += text;
      job.emit?.(text);
      if (job.text.length <= keepChars) return;
      const cut = job.text.length-keepChars/2, lost = !job.emit && cut > job.sent;
      job.text = (lost ? say().earlierCut : "")+job.text.slice(cut);
      job.sent = lost ? 0 : Math.max(0,job.sent-cut);
    };
    job.done = guard.run(params,{...opts, deadline, changedSince:job.history.editedSince, started:pid => { job.pid = pid; }, signal:job.controller.signal, output(chunk) {
      // The guard's own idle notes are not output of the command.
      if (!chunk.startsWith("[guard]")) {
        job.state.lastOutputAt = now();
        if (job.full) { if (now()-job.state.startedAt > (cfg.openingSec ?? 10)) job.silent = false; if (chunk.length <= LINE_LONG) scanText(job.state,chunk,now()-job.state.startedAt); }
      } else if (SAMPLE_OK.test(chunk)) { job.full = true; job.state.startedAt = job.state.lastOutputAt = now(); }
      add(chunk);
    }}).then(result => {
      clearInterval(timer);
      job.result = result;
      const seconds = now()-job.state.startedAt; job.seconds = seconds;
      const timedOut = result.code === 124 || (result.code === 130 && !!job.told);
      // Refusals (2, 125, 126) never ran the command, and neither did a failed sample.
      if ([2,125,126].includes(result.code) || !job.full) job.history.ended(command,{ok:false,seconds:0});
      else job.history.ended(command,{ok:result.code === 0,timedOut,seconds});
      if (job.idle) {
        const more = say().moreIdle;
        job.result = {code:124, message:"[guard] "+redact(stoppedText({command,seconds,recent:recent(job),more,idle:true,failed},locale()))};
      } else if (result.code === 124 && job.full) {
        const more = say().moreTime(Math.ceil(timeout*2));
        job.result = {...result, message:result.message+"\n"+redact(stoppedText({command,seconds,recent:recent(job),more,failed},locale()))};
      }
      const ranOut = on("loop-again") && job.full ? job.history.ranOut(command) : undefined;
      if (ranOut) add(redact(ranOutText(ranOut,locale(),failed))+"\n");
      const advice = on("nested") && attempt(() => afterRun(command,job.text,job.history,locale()),failed);
      if (advice && result.code) job.result = {...job.result, message:(job.result.message ?? "")+"\n"+redact(advice)};
      else if (advice) add(redact(advice)+"\n");
      const follow = on("follow") && result.code === 0 && attempt(() => followText(command,job.text,say().followRun,locale()),failed);
      if (follow) add(redact(follow)+"\n");
      return job.result;
    });
    const timer = setInterval(() => watch(job),250);
    timer.unref?.();
    job.history.started(command,job.id);
    return job;
  }

  /** Looks at a running command: whoever waits for it gets it back, otherwise a reminder starts a turn. */
  function watch(job) {
    if (!job.full || job.result || job.cancelled) return;
    // Not a word so far and nothing that explains it: ask earlier.
    if (job.stoppable && job.state.over) job.state.over.seconds = job.silent ? Math.min(soft,cfg.silentSec ?? 60) : soft;
    const found = judge(job.state,now(),cfg,on);
    if (found?.again && job.stoppable) job.cpu = cpuOf(job.pid);
    if (found && job.wake) job.wake(found);
    else if (found && jobs.has(job.id)) { job.saidAt = now(); notice?.(job,say().running(job.id,firstLine(job))+remark(job,found)); }
    // Printed nothing after its first seconds, reminded twice and still no time named: it would only run into its limit. Waiting for it once more changes nothing.
    else if (job.stoppable && job.silent && job.state.toldAgain && !job.state.until && now()-job.saidAt >= cfg.againSec) {
      // Still computing: look again later. Over ssh this says nothing about the other side.
      // One of the two readings missing (ps failed or took too long): not known, look again later too.
      const cpu = cpuOf(job.pid), known = cpu !== undefined && job.cpu !== undefined;
      if (known && cpu-job.cpu < 1) { job.idle = true; job.controller.abort(); }
      else { job.cpu = cpu ?? job.cpu; job.saidAt = now(); }
    }
  }

  const firstLine = job => redact(job.command.split("\n").find(l => l.trim() && !/^\s*#/.test(l)) ?? job.command).slice(0,160);
  const stopText = job => say().stop(job.id);
  const remark = (job, found) => redact(found.rule === "overtime" || found.rule === "loop-check" || !found.rule
    ? overtimeText({command:job.command, seconds:now()-job.state.startedAt, estimate:found.estimate ?? job.state.over?.estimate, recent:recent(job), stop:stopText(job), keep:keepText(job), failed},locale())
    : outputText(found.rule,{...found, stop:stopText(job), keep:found.rule === "stalled" ? undefined : keepText(job), back:say().back,
      last:job.stoppable && job.silent ? say().last : undefined, fixes:attempt(() => fixes(job.command,zh()),failed,[]).map((f,i) => (i+1)+". "+f).join("\n")},locale()));

  const recent = job => job.text.slice(-1000000).split("\n").filter(line => line && !line.startsWith("[guard]")).slice(-5).join("\n").slice(-600);

  /** Wait for the job until it deserves a reminder or `due()` holds. Resolves to { result } or to what was found. */
  function follow(job, due, signal, output) {
    if (job.sent < job.text.length) output(job.text.slice(job.sent));
    job.emit = output;
    // Stays attached after an early return: stopping the turn also stops the command.
    const cancel = () => { job.cancelled = true; job.controller.abort(); };
    if (signal?.aborted) cancel();
    signal?.addEventListener("abort",cancel,{once:true});
    job.waiting = true;
    let timer;
    const early = new Promise(resolve => { job.wake = resolve; timer = setInterval(() => { if (job.full && due()) resolve({}); },250); });
    return Promise.race([job.done.then(result => ({result})),early]).finally(() => {
      clearInterval(timer);
      job.emit = job.wake = undefined; job.sent = job.text.length; job.waiting = false; job.saidAt = now();
    });
  }

  function keepJob(job) {
    job.told = true;
    if (jobs.has(job.id)) return;
    jobs.set(job.id,job);
    if (jobs.size === 1) process.once("exit",stopAll);
    // Nobody is waiting: send it, once. A command stopped by the user or the model has nothing to report.
    job.done.then(() => {
      if (job.waiting || !jobs.has(job.id)) return;
      if (job.cancelled) settle(job,say().byCancel);
      else ended?.(job);
    });
    job.report = () => {
      const {code} = job.result, message = (job.result.message ?? "").replace(FINISHED,""), rest = job.text.slice(job.sent).trimEnd(), lines = rest.split("\n");
      let tail = lines.slice(-REPORT_LINES).join("\n").slice(-REPORT_CHARS);
      const cut = tail.length < rest.length;
      if (cut) job.kept = true; // the whole output stays available for one guard-job wait
      settle(job,say().sent(job.idle,code));
      return say().report(job.id,code,Math.round(job.seconds),firstLine(job))+
        (rest ? (cut ? say().lastLines(job.id) : say().output)+tail : say().nothingNew)+(message ? "\n"+message : "");
    };
  }

  // Pi started with -p exits after the turn; everywhere else the end of the command starts the next one.
  const keepText = job => job.comesBack ? say().keep : say().keepWait(job.id);

  function remind(job, output, found={}) {
    keepJob(job);
    job.state.asked = true;
    output(say().handed(job.id)+remark(job,found)+"\n");
    return {code:0, running:job.id};
  }

  /** The agent expects this to take very long: hand it back early, once, while it runs on. */
  function tellLong(job, estimate, output) {
    keepJob(job);
    output(say().numbered(job.id)+redact(longText({command:job.command, estimate,
      stop:stopText(job),
      keep:keepText(job)},job.history,locale()))+"\n");
    return {code:0, running:job.id};
  }

  const settle = (job, how) => {
    if (how) gone.set(job.id,{how, scope:job.scope, job:job.kept ? job : undefined});
    if (gone.size > 20) gone.delete(gone.keys().next().value);
    if (jobs.delete(job.id) && !jobs.size) process.off("exit",stopAll);
  };

  async function controlJob(verb, id, scope, signal, output, estimate) {
    const job = jobs.get(id), past = gone.get(id);
    if (!job && past?.scope === scope) {
      if (verb === "wait" && past.job) {
        const {job:old} = past;
        gone.set(id,{...past,job:undefined});
        output(old.text.slice(old.sent));
        return old.result;
      }
      output(say().past(id,past.how));
      return {code:0};
    }
    if (!job || job.scope !== scope) return {code:2,message:say().unknown};
    if (verb === "stop") {
      const over = job.result;
      settle(job,say().stopped);
      job.controller.abort();
      await job.done;
      taken?.(job);
      output(job.text.slice(job.sent)+(over ? say().endedBefore(id,over.code) : say().stoppedNow(id)));
      return {code:0};
    }
    // Reminded, not a word since, nothing done about it, hardly any processor time: waiting changes nothing. With -p there is no other way to wait.
    // One that has ended or was just stopped has a result to give.
    const {startedAt, lastOutputAt, toldAt} = job.state, cpu = !job.result && !job.idle && job.comesBack && toldAt && lastOutputAt <= toldAt && !job.history.editedSince(toldAt) && tells(job.command) ? cpuOf(job.pid) : undefined;
    if (cpu < 0.05*(now()-startedAt)) {
      output(say().noWait(id,Math.round(now()-lastOutputAt),cpu.toFixed(1),stopText(job)));
      return {code:0, running:id};
    }
    // Each further wait may last as long as the command has run so far.
    if (estimate && believed(job.state)) { job.state.until = now()+estimate.seconds; job.state.said = estimate.seconds; }
    const until = Math.max((job.state.until ?? 0)+2*Math.max(cfg.lateSec,(job.state.said ?? 0)/5),now()+Math.max(60,now()-job.state.startedAt)); // judge() speaks up first when the named time has passed
    const {result, ...found} = await follow(job,() => now() >= until,signal,output);
    if (!result) return remind(job,output,found);
    settle(job,say().fetched);
    taken?.(job);
    return result;
  }

  return {
    stopAll,
    /** Commands that were handed back and still run. */
    running: () => [...jobs.values()].filter(job => !job.result),
    /** Whether a command without a timeout goes on after `soft` seconds. */
    runsOn: on("overtime"),
    /** What the model told the user at the end of its turn, perhaps how much longer a command takes. */
    said(text, ctx) { const scope = ctx.sessionManager?.getSessionId?.() ?? ""; for (const job of jobs.values()) if (job.scope === scope) heard(job.state,now(),text); },
    /** A write or edit tool succeeded in this session. */
    edited(ctx) { historyOf(ctx.sessionManager?.getSessionId?.() ?? "").edited(); },
    async run(params, {ctx, signal, output, ...rest}) {
      const scope = ctx.sessionManager?.getSessionId?.() ?? "", {command, sample} = params;
      const control = typeof command === "string" && CONTROL.exec(command);
      if (control) {
        const [,comments,verb,id,joint,next=""] = control, more = next.trim();
        const result = await controlJob(verb,id,scope,signal,output,parseEstimate(comments));
        if (!more || signal?.aborted) return result;
        // After && the rest runs only on success, and never while the command it waits for is still running.
        if (result.running || (result.code && joint === "&&")) {
          const note = say().restSkipped;
          if (!result.code) { output(note+say().dot+"\n"); return result; }
          return {...result, message:(result.message ?? "")+"\n"+note};
        }
        if (result.message) output(result.message+"\n");
        return this.run({...params, command:comments+more},{ctx,signal,output,...rest});
      }
      if (typeof command === "string" && MISPLACED.test(command.replace(/'[^']*'|"[^"]*"/g,"''")))
        return {code:2,message:say().misplaced([...jobs.keys()])};
      // The model is busy, perhaps with the silent command: give it time.
      for (const job of jobs.values()) if (job.scope === scope) {
        job.saidAt = now();
        if (job.state.over?.blind && typeof command === "string" && looksInto(command,job.command)) job.state.looked = true;
      }
      if (typeof command === "string") {
        const where = {home, cwd:rest.cwd, mac:process.platform === "darwin"};
        const history = historyOf(scope), extra = typeof sample === "string";
        const found = review(command,{history, on:rule => on(rule) && !(extra && rule === "trial-args"), ...where},cfg)
          ?? (extra ? review(sample,{on,...where},cfg) : undefined)
          ?? (extra && on("trial-args") ? trialFinding(sample,command,history) : undefined)
          ?? await precheck(command,{history,probe,on,waits:true,...where}) ?? (extra ? await precheck(sample,{history,probe,on,waits:true,...where}) : undefined);
        if (found) return {code:2,message:redact(refusalText(found,locale(),failed)), rule:found.rule};
      }
      const job = start(params,{ctx,scope,...rest});
      job.scope = scope;
      job.comesBack = !!ended && !["print","json"].includes(ctx.mode);
      const estimate = on("long-run") ? longEstimate(command,job.history,cfg) : undefined;
      const {result, ...found} = await follow(job,() => estimate && now()-job.state.startedAt >= cfg.longNoticeSec,signal,output);
      return result ?? (found.rule ? remind(job,output,found) : tellLong(job,estimate,output));
    }
  };
}
