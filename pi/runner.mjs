import { execFileSync, spawn } from "node:child_process";
import { constants } from "node:os";
import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { explained, normalize, parseEstimate } from "../lib/advice.js";
import { locate } from "../lib/probe.js";
import { inspect } from "./inspect.mjs";
import { forgiveHead } from "./pipes.mjs";
import { TEXT } from "./text.mjs";

export const DEFAULT = 60;
export const MAX = 86400;

// From here on a command must first work on a small sample: what the model expects it to take. A timeout is a margin, not an expectation.
const SAMPLE_FROM = 600;

const fail = (message, code=2) => ({ code, message: "[guard] " + message });

/** Terminal codes and invisible characters stay out of the conversation; with `hideSecrets` also anything that looks like a password or key. */
export function redact(text, locale="zh", hideSecrets=false) {
  const {hiddenHeader, hidden, hiddenAuth} = TEXT[locale];
  const plain = text.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?)/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, "");
  return !hideSecrets ? plain : plain.replace(/(?:authorization|cookie|set-cookie)\s*:[^\n]*/gi, hiddenHeader)
    .replace(/((?:token|password|passwd|secret|api[_-]?key|access[_-]?key|credential|private[_-]?key)["']?\s*(?:[:=]\s*|\s+))[^\n]*/gi, "$1"+hidden)
    .replace(/\b(?:bearer|basic)\s+\S+/gi, hiddenAuth)
    .replace(/(\b[a-z][a-z0-9+.-]{0,20}:\/\/)[^/\s@]+@/gi, "$1"+hidden+"@")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|eyJ)[\w.-]{6,}/g, hidden);
}

const valid = v => typeof v === "string" && v.trim() && !v.includes("\0") && Buffer.byteLength(v) <= 120000;
const keyOf = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

// Without a line end, output is held back up to this many characters.
const LINE_MAX = 1000000;
/** Longer lines are data: shown, but not searched for errors and counters. */
export const LINE_LONG = 8192;

// Never forward raw chunks. Keep pending lines separate for stdout/stderr.
function lineSink(emit, clean, hideSecrets) {
  const decoder = new StringDecoder("utf8");
  let pending = [], size = 0, privateKey = false, batch = "";
  const flush = () => { if (batch) emit(batch); batch = ""; };
  function line(text, end) {
    if (hideSecrets && /-----BEGIN .*PRIVATE KEY-----/.test(text)) privateKey = true;
    if (!privateKey) {
      const shown = clean(text)+end;
      // Long lines and those that look like the guard's own are judged by themselves (advised.mjs).
      const alone = shown.length > LINE_LONG || shown.startsWith("[guard]");
      if (alone || batch.length+shown.length > LINE_LONG) flush();
      batch += shown;
      if (alone) flush();
    }
    else if (/-----END .*PRIVATE KEY-----/.test(text)) privateKey = false;
  }
  function consume(str) {
    const lines = str.split("\n"), rest = lines.pop();
    if (lines.length) { lines[0] = pending.join("")+lines[0]; pending = []; size = 0; }
    for (const text of lines) line(text,"\n");
    if (rest) { pending.push(rest); size += rest.length; }
    if (size > LINE_MAX) { line(pending.join(""),""); pending = []; size = 0; }
    flush();
  }
  return {
    write: data => consume(decoder.write(data)),
    end() { consume(decoder.end()); if (size) line(pending.join(""),"\n"); flush(); }
  };
}

/** Seconds of processor time a process group has used. Undefined when that cannot be told: no ps, or one that does not know these options (busybox). */
export function groupCpu(pgid, ps=locate("ps",["/bin/ps"])) {
  try {
    const rows = execFileSync(ps,["-axo","pgid=,time="],{encoding:"utf8",timeout:2000,stdio:["ignore","pipe","ignore"]}).split("\n").map(l => /^\s*(\d+)\s+(\d[\d:.-]*)\s*$/.exec(l)).filter(Boolean);
    return rows.length ? rows.filter(([,g]) => Number(g) === pgid).reduce((sum,[,,t]) => sum+t.split(/[:-]/).reduce((a,x) => a*60+Number(x),0),0) : undefined;
  } catch { return undefined; }
}

function processRun({cwd, command, seconds, signal, emit, started, syntax, extendible, active, idleMs, locale, clean, hideSecrets, shell}) {
  const t = TEXT[locale], cancelled = () => fail(t.cancelled,130);
  if (signal?.aborted) return Promise.resolve(cancelled());
  const bash = shell();
  if (!bash) return Promise.resolve(fail(t.bashMissing,125));
  const env = { ...process.env };
  for (const k of Object.keys(env))
    if (/^(BASH_ENV|ENV|SHELLOPTS|BASHOPTS|BASH_FUNC_.*|BASH_XTRACEFD|CDPATH)$/.test(k)) delete env[k];
  return new Promise(resolve => {
    const args = ["--noprofile","--norc","-o","pipefail"];
    if (syntax) args.push("-n");
    args.push("-c",syntax ? command : forgiveHead(command));
    const child = spawn(bash, args, {cwd, env, detached:true, stdio:["ignore","pipe","pipe"]});
    if (!syntax) started?.(child.pid);
    let stopped, spawnError, deadline, grace, closed = false, done = false, status;
    let syntaxError = "", noted = false, last = Date.now(), due = last + seconds*1000;
    const sinks = [lineSink(emit,clean,hideSecrets), lineSink(emit,clean,hideSecrets)];
    for (const [idx, stream] of [child.stdout,child.stderr].entries()) {
      stream.on("data", data => {
        last = Date.now();
        if (syntax) {
          if (syntaxError.length < 1024) syntaxError += data.toString().slice(0,1024);
        } else if (!stopped) sinks[idx].write(data);
      });
      stream.on("error", () => stop(fail(t.readFailed,125)));
    }
    function kill(sig) {
      if (child.pid) {
        try { process.kill(-child.pid, sig); }
        catch { try { child.kill(sig); } catch {} }
      }
    }
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(deadline); clearTimeout(grace); clearInterval(idle);
      signal?.removeEventListener("abort", abort);
      active.delete(extend);
      if (!syntax) sinks.forEach(s => s.end());
      // Otherwise "no output for 15s" is the last word, as if it were still running.
      if (noted && !stopped && status?.code === 0) emit("[guard] "+t.finished(0)+"\n");
      resolve(stopped || status || fail(t.noExit,125));
    }
    function stop(reason) {
      if (done || stopped) return;
      stopped = reason;
      kill("SIGTERM");
      // Even if Bash exits first, a grandchild may ignore TERM.
      grace = setTimeout(() => {
        kill("SIGKILL");
        if (!closed) { child.stdout.destroy(); child.stderr.destroy(); }
        finish();
      }, 350);
    }
    const abort = () => stop(cancelled());
    const arm = () => {
      clearTimeout(deadline);
      deadline = setTimeout(() => stop(fail(t.timedOut,124)), Math.max(0,due-Date.now()));
    };
    function extend(sec) {
      if (done || stopped || !Number.isInteger(sec) || sec<1 || sec>MAX || due+sec*1000-Date.now()>MAX*1000) return false;
      due += sec*1000; arm();
      return true;
    }
    if (extendible) active.add(extend);
    const idle = syntax ? undefined : setInterval(() => {
      if (!stopped && Date.now()-last >= idleMs) {
        noted = true;
        emit(t.silent(Math.floor((Date.now()-last)/1000),Math.ceil((due-Date.now())/1000),extendible));
      }
    }, idleMs);
    signal?.addEventListener("abort",abort,{once:true});
    arm();
    child.once("error", () => { spawnError = true; });
    child.once("close", (code,sig) => {
      closed = true;
      if (done) return;
      if (stopped) {
        try { if (child.pid) process.kill(-child.pid,0); else finish(); }
        catch { finish(); }
        return;
      }
      if (spawnError) status = fail(t.noBash,125);
      else if (sig) status = fail(t.signal(sig), 128+(constants.signals[sig] ?? 0));
      else if (syntax && (code !== 0 || /here-document.*delimited by end-of-file/i.test(syntaxError))) {
        const line = syntaxError.match(/line (\d+)/)?.[1];
        status = fail(t.syntax(line));
      } else if (code !== 0) status = fail(t.finished(code ?? 125)+(code > 128 && code <= 160 ? t.maybeSignal(code-128) : ""),code ?? 125);
      else status = {code:0};
      finish();
    });
  });
}

export function createGuard({idleMs=15000, locale=() => "zh", hideSecrets=false, shell=() => locate("bash",["/bin/bash"])}={}) {
  const failures = new Map(), asked = new Set(), active = new Set(), inflight = new Set();
  return {
    extend(seconds) {
      return active.size === 1 && [...active][0](seconds);
    },
    async run(params, {cwd, ctx, signal, output, changedSince, deadline, started}) {
      const language = locale(), t = TEXT[language], cancelled = () => fail(t.cancelled,130);
      const emit = output, clean = text => redact(text,language,hideSecrets);
      let lastKey;
      try {
        const {command, timeout=DEFAULT} = params;
        let {sample} = params;
        if (signal?.aborted) return cancelled();
        if (!valid(command) || (sample !== undefined && !valid(sample)))
          return fail(t.needCommand);
        if (!Number.isInteger(timeout) || timeout<1 || timeout>MAX) return fail(t.badTimeout);
        const long = parseEstimate(command)?.seconds >= SAMPLE_FROM;
        // Sent back for a sample once at most, whatever is then changed in its comments or limits.
        const scope = ctx.sessionManager?.getSessionId?.(), ask = keyOf(scope,cwd,normalize(command.replace(/^\s*#.*$/gm,"")));
        const before = asked.has(ask), refuse = text => { asked.add(ask); if (asked.size>300) asked.delete(asked.values().next().value); return fail(text); };
        const same = sample && sample.trim() === command.trim();
        // Nobody asked for a sample here, so a pointless one is dropped instead of refused.
        if (same && (before || !long && !inspect(cwd,command,t,clean).batch)) sample = undefined;
        else if (same) return refuse(t.sameSample);
        const opts = {cwd,signal,active,idleMs,emit,started,locale:language,clean,hideSecrets,shell};
        const phases = sample ? [sample,command] : [command];
        const plans = [];
        for (const cmd of phases) {
          const test = await processRun({...opts,command:cmd,seconds:3,syntax:true});
          if (test.code) return test;
          const plan = inspect(cwd,cmd,t,clean);
          if (plan.error) return fail(plan.error);
          if (!sample && !before && (long || plan.batch) && !explained(command))
            return refuse(t.needSample);
          const key = keyOf(scope,cwd,cmd.trim());
          if (inflight.has(key)) return fail(t.twice,125);
          if (Date.now()-(failures.get(key) ?? 0) < 120000 && !changedSince?.(failures.get(key)/1000))
            return fail(t.failedBefore,125);
          plans.push({cmd,key});
        }
        for (const {cmd,key} of plans) {
          const sampling = !!sample && cmd === sample;
          if (signal?.aborted) return cancelled();
          // Recheck after the sample in case it created a link or changed a file.
          const plan = inspect(cwd,cmd,t,clean);
          if (plan.error) return fail(plan.error);
          if (inflight.has(key)) return fail(t.twiceNow,125);
          inflight.add(key); lastKey = key;
          if (sampling) emit(t.sampling);
          const result = await processRun({...opts,command:cmd,seconds:sampling?Math.min(30,timeout):deadline ?? timeout,
            extendible:!!sample && !sampling});
          inflight.delete(key); lastKey = undefined;
          if (result.code) {
            failures.set(key, Date.now());
            if (failures.size>128) failures.delete(failures.keys().next().value);
            if (sampling) result.message += t.sampleBad;
            return result;
          }
          failures.delete(key);
          if (sampling) emit(t.sampleOk);
        }
        return {code:0};
      } catch {
        return fail(t.broken,125);
      } finally {
        if (lastKey) inflight.delete(lastKey);
      }
    }
  };
}
