// What the output of a running command says about it. Shared by the DSH plugin (watch.js) and
// the Pi extension (pi/advised.mjs), which import this same file. It imports nothing.
// The agent hears about a command early (errors, far too slow, far past its time), and then only when
// there is a new error, the time it named itself has passed, or it named none and there is still no output.

export const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
// Lines that nearly always mean the command itself is wrong or broken. Log
// levels such as Chromium's `ERROR:file.cc` are left out on purpose.
const ERROR_LINE = new RegExp([
  "Traceback \\(most recent call last\\)", "^\\s*(?:\\w+\\.)*\\w*(?:Error|Exception): ", "unrecognized arguments?",
  "command not found", "Cannot find module", "No such file or directory", "Permission denied", "^\\s*usage: ",
  "Connection refused", "ECONNREFUSED", "invalid (?:option|choice|argument)", "(?:unknown|unrecognized) option",
  "^(?:fatal|panic|error)(?:\\[\\w+\\])?: ", "^\\s*(?:ERROR|FATAL): ", "npm ERR!", "Segmentation fault", "[Aa]ddress already in use", "CUDA out of memory",
].join("|"));
// One failed item is news for later; nearly every item failing means the whole run is wrong.
const FAILED_ITEM = /\b(?:FAIL(?:ED|URE)?|failed)\b(?![:= ]+0\b)|失败/;
// An error quoted in the middle of a line, as poll loops print it. Reported only when it keeps coming back.
const QUOTED_ERROR = /\b(?:ERROR|FATAL|Error|fatal|error): +[^\s:]/;
// A program that tries again and again: news once the same line has come three times, whatever it prints in between.
const RETRY = /\bretry(?:ing)?\b(?!-after)|\breconnect|重试|重连|too many (?:open|requests|connections|sessions)|rate.?limit/i;
const REPEATS = 3;
// Servers and tunnels are supposed to sit there quietly.
const SERVICE_OUTPUT = /listening (?:on|at)\b|serving http|running (?:on|at) https?:|\blocal:\s+https?:|application startup complete/i;
const SERVICE_COMMAND = /\bssh\b[^\n;|&]*\s-(?!o)\w*N|\btail\s+(?![^\n]*--pid)(?:-\w+\s+)*-\w*[fF]|\bcaffeinate\b|http\.server\b/;
const COUNTER = /(?<![\d/.:-])(\d{1,9})\s*\/\s*(\d{2,9})(?![\d/.:-])/g;

export const WATCH_DEFAULTS = Object.freeze({
  errorQuietSec: 5, // an error followed by this much silence is reported
  errorRepeat: 3, // so is one that keeps coming back, once earlyCheckSec has passed
  failedItems: 5, // so are this many failed items, when they are at least four fifths of all lines
  earlyCheckSec: 15,
  etaMaxMin: 30, // report a progress counter that needs longer than this
  stallMin: 10,
  againSec: 75, // reminded, no time named, still no output: say it once more
  lateSec: 15, // this far past the time the agent named, or a fifth of it: it rounds
  maxTold: 4, // reminders for one command, all kinds together
});

/** Seconds left at `age` according to `n/total` counters: [{ n, total, at }], ages in seconds.
 * Measured up to now, so a first batch printed at once does not look fast. */
export function etaSeconds(samples, age) {
  const last = samples.at(-1);
  if (!last || last.n <= 0 || last.n >= last.total) return undefined;
  const first = samples.find((s) => s.total === last.total && s.n < last.n && last.at - s.at >= 5);
  const rate = first ? (last.n - first.n) / (age - first.at) : last.n / age;
  return (last.total - last.n) / rate;
}

/** The same error on another item or at another time. */
const errorKey = (line) => line.trim().slice(0, 300).replace(/\d+/g, "0");

export function scanText(state, text, age) {
  const lines = (state.carry + text).replace(ANSI, "").split(/\r?\n|\r/);
  state.carry = lines.at(-1).slice(-2000);
  // The unfinished last line is checked too, but only counted once it ends.
  for (const [i, line] of lines.entries()) {
    const whole = i < lines.length - 1;
    if (state.errorKey && errorKey(line) === state.errorKey) continue; // reported before
    if (/^g?tail: (?:cannot open|can't open) /.test(line)) continue; // follows a log that is not there yet
    if (ERROR_LINE.test(line)) {
      state.errorLine ??= line.trim().slice(0, 300);
      if (whole) state.errors += 1;
    }
    if (whole && line.trim()) {
      state.lines = (state.lines ?? 0) + 1;
      if (FAILED_ITEM.test(line)) { state.failed = (state.failed ?? 0) + 1; state.failedLine ??= line.trim().slice(0, 300); }
    }
    if (whole && !ERROR_LINE.test(line) && QUOTED_ERROR.test(line)) { state.quoted = (state.quoted ?? 0) + 1; state.quotedLine ??= line.trim().slice(0, 300); }
    if (whole && !state.toldSame && (RETRY.test(line) || FAILED_ITEM.test(line))) {
      // Failed items differ by their number, attempts do not.
      const key = RETRY.test(line) ? errorKey(line) : line.trim().slice(0, 300), n = (state.same?.get(key) ?? 0) + 1;
      if ((state.same ??= new Map()).size < 500 || n > 1) state.same.set(key, n);
      if (n >= REPEATS) state.sameLine ??= line.trim().slice(0, 300);
    }
    if (SERVICE_OUTPUT.test(line)) state.service = true;
    for (const m of line.matchAll(COUNTER)) {
      const n = Number(m[1]), total = Number(m[2]);
      if (n > total) continue;
      state.counters.push({ n, total, at: age });
      if (state.counters.length > 40) state.counters.splice(1, 1);
    }
  }
}

/** What is known about a command that has just started. `over`: see overtimeAt. A harness may add `foreground`: the agent waited for it. */
export const newState = (command, over, startedAt) => ({ startedAt, lastOutputAt: startedAt, carry: "", errors: 0, counters: [], service: SERVICE_COMMAND.test(command), over });

// "预计还要 5 分钟", "about 5 more minutes": how much longer the agent expects a command to take.
const SAID = /(?:预计|估计|还要|还需|再等|再过|\b(?:expect\w*|another|about|roughly))[^\d\n。；;]{0,12}(\d+(?:\.\d+)?)(?:\s*(?:[-–~～至到]|to)\s*(\d+(?:\.\d+)?))?\s*(?:more\s+)?(秒|分|小时|s(?:ec\w*)?\b|m(?:in\w*)?\b|h(?:(?:ou)?rs?)?\b)/gi;
// The same in other English words: "4 more minutes", "5 minutes left", "should take around 90 seconds", "ETA 4 min".
const EN_UNIT = "(s(?:ec\\w*)?\\b|m(?:in\\w*)?\\b|h(?:(?:ou)?rs?)?\\b)", EN_TIME = `(\\d+(?:\\.\\d+)?)(?:\\s*(?:[-–~]|to)\\s*(\\d+(?:\\.\\d+)?))?\\s*`;
const SAID_EN = [
  new RegExp(`\\b(?:(?:should|will|may|might|could)\\s+(?:still\\s+)?(?:take|need|run|finish|be done|complete)|expect(?:ed|s)?|(?:still\\s+)?needs?|takes|eta|estimated?|around|approx(?:imately)?)\\b[^\\d\\n;]{0,16}${EN_TIME}(?:more\\s+)?${EN_UNIT}`, "gi"),
  new RegExp(`${EN_TIME}(?:more|additional|extra)\\s+${EN_UNIT}`, "gi"),
  new RegExp(`${EN_TIME}${EN_UNIT}\\s*(?:left|remaining|longer|more|to go)\\b`, "gi"),
];
// "has been running for about 5 minutes" is the past, not what is left.
const PAST_EN = /\b(?:been|ran|has run|have run|was|after|already|so far|elapsed)\b[^\d\n.;,]{0,40}$/i;
export function saidSeconds(text) {
  const all = [SAID, ...SAID_EN].flatMap((re) => [...text.matchAll(re)])
    .filter((m) => !/^[a-z]/i.test(m[0]) || /\bmore\b/i.test(m[0]) || !PAST_EN.test(text.slice(Math.max(0, m.index - 60), m.index)))
    .map((m) => Number(m[2] ?? m[1]) * (/^(?:分|m)/i.test(m[3]) ? 60 : /^(?:小|h)/i.test(m[3]) ? 3600 : 1));
  return all.length ? Math.max(...all) : undefined;
}

/** A wait loop that does not look for errors: what the agent says about the time counts once it has looked itself (`state.looked`). */
export const believed = (state) => !state.over?.blind || !!state.looked;

/** What the agent said after a reminder. A time in it buys silence until then: it has looked and found nothing wrong. */
export function heard(state, now, text) {
  const seconds = state.asked && believed(state) ? saidSeconds(text) : undefined;
  if (!seconds) return;
  state.asked = false;
  state.until = now + seconds;
  state.said = seconds;
}

/** What, if anything, is worth telling the agent about a running job; the state remembers that it was told. Times in seconds. */
export function judge(state, now, cfg, on = () => true) {
  const found = (state.told ?? 0) < cfg.maxTold ? look(state, now, cfg, on) : undefined;
  if (!found) return undefined;
  state.told = (state.told ?? 0) + 1;
  state.asked = true;
  if (found.rule === "stalled") state.toldStall = true;
  else if (found.half) state.toldHalf = true; // the time it named still holds
  else { state.toldEarly = true; state.toldAt = now; state.until = undefined; }
  if (found.again) state.toldAgain = true;
  if (found.rule === "early-error") state.errorKey = errorKey(found.line);
  if (found.line && found.line === state.sameLine) state.toldSame = true;
  // Only what comes after this is news.
  state.sameLine = state.errorLine = state.quotedLine = state.failedLine = undefined;
  state.errors = state.quoted = state.failed = state.lines = 0;
  return found;
}

function look(state, now, cfg, on) {
  const age = now - state.startedAt, quiet = now - state.lastOutputAt, settled = age >= cfg.earlyCheckSec;
  if (on("early-error")) {
    const line = state.errorLine && (quiet >= cfg.errorQuietSec || (state.errors >= cfg.errorRepeat && settled)) ? state.errorLine
      : settled && state.quoted >= cfg.errorRepeat ? state.quotedLine
      : settled && state.sameLine ? state.sameLine
      : settled && state.failed >= cfg.failedItems && state.failed >= state.lines * 0.8 ? state.failedLine : undefined;
    if (line) return { rule: "early-error", line, seconds: age };
  }
  // Started in the foreground, it was meant to end: until it has been told once, a server is treated like any other command.
  const over = state.over, service = state.service && !(state.foreground && !state.told);
  if (!state.toldEarly) {
    const eta = settled && on("slow-progress") ? etaSeconds(state.counters, age) : undefined;
    if (eta >= cfg.etaMaxMin * 60) return { rule: "slow-progress", eta, seconds: age };
    // A named time holds for a server too, or for what only looks like one in its output.
    if (over && (over.always || over.estimate || !service) && age >= over.seconds && quiet >= over.quiet) return { rule: over.loop ? "loop-check" : "overtime", estimate: over.estimate, seconds: age };
  }
  if (service) return undefined;
  if (state.toldAt && !state.toldAgain && !believed(state) && now - state.toldAt >= cfg.againSec) return { rule: "loop-check", seconds: age, again: true };
  // A wait loop that does not look for errors runs on when the job has long failed: one more look halfway to the time named.
  if (over?.blind && state.until && !state.toldHalf && now - state.toldAt >= Math.max(over.seconds, state.said / 2) && state.until - now >= 30) return { rule: "loop-check", seconds: age, half: true };
  if (state.until && over && now >= state.until + Math.max(cfg.lateSec, state.said / 5)) return { rule: "overtime", estimate: state.until - state.startedAt, seconds: age };
  if (state.toldStall || !on("stalled")) return undefined;
  // It was told, said nothing about the time, and there is still no output. A wait loop is silent by nature and has had its look.
  if (over?.again && state.toldAt && !state.until && state.lastOutputAt <= state.toldAt && now - state.toldAt >= cfg.againSec) return { rule: "stalled", seconds: quiet, again: true };
  if (quiet >= cfg.stallMin * 60) return { rule: "stalled", seconds: quiet };
  return undefined;
}

const minutes = (sec) => (sec < 90 ? `${Math.round(sec)} 秒` : `${Math.round(sec / 60)} 分钟`);
const minutesEn = (sec) => (sec < 90 ? `${Math.round(sec)}s` : `${Math.round(sec / 60)} min`);
/** The message for early-error, slow-progress and stalled. `stop`, `keep` and `back` are the harness's own words. */
export const outputText = (rule, d, locale = "zh") => (NOTE[locale] ?? NOTE.en)[rule](d);
const see = (d, heading) => (d.fixes ? `${heading}\n${d.fixes}` : ""); // nothing to suggest: no heading either
const NOTE = {
  zh: {
    "early-error": (d) => `已经运行 ${minutes(d.seconds)}，还没退出，但输出里有报错：${d.line}\n先判断是不是命令写错了或已经卡住。确实错了就${d.stop}，改好再跑；报错不影响结果就${d.keep ?? "让它继续，写明“预计还要 N 分钟”，不要反复查询。"}${see(d, "可以这样查、这样改：")}`,
    "slow-progress": (d) => `已经运行 ${minutes(d.seconds)}。按现在的进度，还要大约 ${minutes(d.eta)}。\n先核对参数（批大小、延时、数据范围）是不是写错了。写错了就${d.stop}，改好再跑；本来就要这么久，就${d.keep ?? "告诉用户“预计还要 N 分钟”，然后结束本轮。"}${see(d, "可以这样查、这样改：")}`,
    "stalled": (d) => d.again ? `提醒过后还是没有任何输出，已经 ${minutes(d.seconds)}没有动静，多半卡死了。\n先看一眼 CPU、日志和它写的文件。都没动就马上${d.stop}，查清原因再跑，别等到时限。确实在动，就写明“预计还要 N 分钟”再结束本轮${d.last ?? ""}。${see(d, "可以这样查、这样改：")}`
      : `已经连续 ${minutes(d.seconds)}没有新输出。\n检查一次它是不是还在正常干活（进程、CPU、日志或结果文件），然后用一句话告诉用户：在等什么、可能卡在哪里。只是正常的静默就让它继续跑，${d.back}。${see(d, "可以这样查、这样改：")}`,
  },
  en: {
    "early-error": (d) => `has run for ${minutesEn(d.seconds)} without exiting, but its output contains an error: ${d.line}\nDecide whether the command is wrong or stuck. If so, ${d.stop}, fix it and run it again. If the error is harmless, ${d.keep ?? "let it continue, say \"about N more minutes\", and do not poll."}${see(d, " What to check and change:")}`,
    "slow-progress": (d) => `has run for ${minutesEn(d.seconds)}. At this rate it needs about ${minutesEn(d.eta)} more.\nCheck the arguments first (batch size, delay, data range). If they are wrong, ${d.stop}, fix them and run it again. If it really takes this long, ${d.keep ?? "tell the user \"about N more minutes\" and end your turn."}${see(d, " What to check and change:")}`,
    "stalled": (d) => d.again ? `has still printed nothing since the reminder, ${minutesEn(d.seconds)} of silence: most likely it hangs.\nLook once at its CPU, log and files. If nothing moves, ${d.stop} now and find the cause before the next run; do not wait for its limit. If something does, name the time left ("about N more minutes") and end your turn${d.last ?? ""}.${see(d, " What to check and change:")}`
      : `has produced no new output for ${minutesEn(d.seconds)}.\nCheck once whether it is still working (process, CPU, log or result files), then tell the user in one sentence what you are waiting for and where it may be stuck. If silence is normal here, let it run. ${d.back}.${see(d, " What to check and change:")}`,
  },
};
