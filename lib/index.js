import { appendFileSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { installJobYield } from "./job-yield.js";
import { installWatch, WATCH_DEFAULTS } from "./watch.js";
import { ADVICE_DEFAULTS, GUIDE, RULES, LOOK, SLEEP_WIN, afterRun, attempt, followText, createHistory, isEdit, longEstimate, longText, precheck, ranOutText, refusalText, review, windowsText } from "./advice.js";
import { createLanguage, resolveLocale } from "./language.js";
import { probe } from "./probe.js";
import { onlyText } from "./quoted.js";

// dsh-sleep-guard: stop a DeepSeek Harness agent from parking its turn on a wait.
//
// Agents (local models especially) burn a large share of tool time in guessed
// `sleep N` calls, slow foreground poll loops, and `job_output` with
// `wait: true` right after starting the same job in the background. DSH
// already wakes an idle agent the moment one of its background jobs settles,
// so the right move is to end the turn and let that notice resume it. This
// plugin concludes a waiting step with a live status instead of a retryable error.
//
// Rules (top-level agents only; delegated children and active goal rounds may
// still block, because ending their turn would finish the delegation or start
// the next goal round at once):
//   fixed-sleep  foreground shell `sleep N` (or time.sleep) outside a loop, N >= fixedSleepMaxSec
//   slow-poll    foreground shell loop whose sleep N >= loopSleepMaxSec
//   job-wait     yield on job_output wait:true with no new output
//   busy-poll    yield on another unchanged read within pollWindowSec
//   agent-wait   deny wait_agent only when there is nothing to wait for
//   background-sleep  background shell `sleep N` outside a loop, N >= backgroundSleepMaxSec
//   hidden-output     long command piped into `tail`; denied once per session
//   wide-search, rerun, trial  see advice.js; for subagents too, a refusal does not end their turn
//   inner-syntax, self-match, trial-args, wait-path (off)  see advice.js; the same command again goes through
//   long-run, follow, nested (off)  see advice.js; a line appended to the result
//   loop-again   see advice.js; refused once, a look at the file or the process clears it
//   early-error, slow-progress, overtime, loop-check, stalled  see watch.js; these only tell the agent

export const name = "sleep-guard";
export const inject = ["jobs"];
export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

export const DEFAULTS = Object.freeze({
  fixedSleepMaxSec: 5,
  shortSleepSec: 10, // a single pause up to this long, followed by a look, is fine
  loopSleepMaxSec: 10,
  backgroundSleepMaxSec: 30,
  windowsSleepMaxSec: 30,
  hiddenOutputMinSec: 120,
  pollWindowSec: 30,
  lookSec: 20, // longest job_output wait while there is unread output
  ...WATCH_DEFAULTS,
  ...ADVICE_DEFAULTS,
  guide: true, // tell the agent in the system prompt to state how long a command will take
  autoYield: true, // Requires tool-jobs with unbounded wakeup delivery.
  rules: Object.freeze({ "fixed-sleep": true, "slow-poll": true, "job-wait": true, "busy-poll": true, "agent-wait": true,
    "background-sleep": true, "hidden-output": true, "early-error": true, "slow-progress": true, stalled: true, ...RULES }),
  audit: true,
  auditPath: undefined,
  locale: "auto",
});

const SHELL_TOOL = /(?:^|_)(?:bash|shell)$/i;
const SLEEP_CMD = /(?<![\w.$/-])g?sleep\s+(\d+(?:\.\d+)?|\.\d+)([smhd]?)(?![\w.])/g;
const SLEEP_CALL = /\b(?:time|asyncio)\.sleep\(\s*(\d+(?:\.\d+)?)\s*\)/g;
const UNIT = { "": 1, s: 1, m: 60, h: 3600, d: 86400 };
// A lone `&` (not &&, >&, &>, |&, <&) puts the rest of the pipeline in the background.
const BG_OPERATOR = /(?<![>&|<])&(?![&>])/;
const HEREDOC = /<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/;
const WRITES_FILE = /\bcat\b[^\n|;&]*>|\btee\b/;
// Commands whose quoted arguments are text, not something that will run.
const TEXT_COMMANDS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "echo", "printf", "sed", "awk", "jq", "git", "cat", "head", "tail", "wc", "find"]);

function commandText(args) {
  if (!args || typeof args !== "object") return "";
  return ["command", "cmd", "commands"]
    .flatMap((key) => (Array.isArray(args[key]) ? args[key] : [args[key]]))
    .filter((value) => typeof value === "string")
    .join("\n");
}

/** Blank out heredoc bodies that are only written to a file (`cat > f <<EOF`), keeping offsets. */
export function stripWrittenHeredocs(command) {
  const lines = command.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const match = HEREDOC.exec(lines[i]);
    if (!match || !WRITES_FILE.test(lines[i])) continue;
    const delimiter = match[2];
    let j = i + 1;
    for (; j < lines.length && lines[j].replace(/^\t+/, "").trimEnd() !== delimiter; j++) {
      lines[j] = " ".repeat(lines[j].length);
    }
    i = j;
  }
  return lines.join("\n");
}

const count = (re, text) => (text.match(re) ?? []).length;

/** Whether `index` sits inside a quoted argument of a text-only command on the same line. */
function inTextArgument(text, index) {
  const lineStart = text.lastIndexOf("\n", index - 1) + 1;
  let quote = "";
  let openedAt = -1;
  for (let i = lineStart; i < index; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote && (quote === "'" || text[i - 1] !== "\\")) quote = "";
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      openedAt = i;
    }
  }
  if (!quote) return false;
  const head = text.slice(lineStart, openedAt);
  const segment = head.split(/\|\||&&|[;|(`\n]|\$\(/).pop() ?? "";
  const word = segment.trim().split(/\s+/)[0]?.replace(/^.*\//, "") ?? "";
  return TEXT_COMMANDS.has(word);
}

/** Every sleep in a shell command, with whether it sits in a loop or runs in the background. */
export function findSleeps(command) {
  const text = stripWrittenHeredocs(command);
  const found = [];
  const scan = (re, toSeconds, loopTest, windows = false) => {
    for (const m of text.matchAll(re)) {
      if (inTextArgument(text, m.index) || onlyText(text, m.index, re === SLEEP_CALL)) continue;
      const before = text.slice(0, m.index);
      const lineEnd = text.indexOf("\n", m.index);
      const rest = text.slice(m.index + m[0].length, lineEnd < 0 ? undefined : lineEnd);
      found.push({ seconds: toSeconds(m), inLoop: loopTest(before), backgrounded: !windows && BG_OPERATOR.test(rest), snippet: m[0], windows, after: text.slice(m.index + m[0].length) });
    }
  };
  scan(SLEEP_CMD, (m) => Number(m[1]) * UNIT[m[2]], (before) => count(/\bdo\b/g, before) > count(/\bdone\b/g, before));
  scan(SLEEP_CALL, (m) => Number(m[1]), (before) => /\b(?:while|for)\b/.test(before));
  scan(SLEEP_WIN, (m) => Number(m[1] ?? m[2] ?? m[3]), (before) => /\bfor\b|\bwhile\b|\bgoto\b/i.test(before), true); // there a lone & only separates commands
  return found;
}

/** Whether the first thing done after a pause is to look at something. */
function looksNext(after) {
  if (!/^\s*(?:;|&&|\n)/.test(after)) return false;
  for (const part of after.split(/&&|\|\||[;|\n]/)) {
    const words = part.replace(/^\s*\w+="?\$\(/, "").trim().split(/\s+/).filter((w) => !/^(?:\w+=\S*|if|!|\{|\(|sudo|timeout|-\S+|\d+[smh]?)$/.test(w)), name = words[0]?.replace(/^['"(]+|['")]+$/g, "").replace(/^.*\//, "");
    if (!name || /^(?:#.*|echo|printf|date|cd|true)$/.test(name)) continue;
    return LOOK.test(name) || /^(?:ssh|scp|journalctl|netstat|nvidia-smi|find|file|du|df|screencapture)$/.test(name)
      || words.slice(1, 4).some((w) => /^(?:get|list|status|show|print|inspect|logs?|screenshot)(?:-|$)/.test(w));
  }
  return false;
}

/** The rule a foreground shell command breaks, if any. */
export function sleepDecision(command, { background = false } = {}, cfg = DEFAULTS) {
  if (!command) return undefined;
  let worst;
  const all = findSleeps(command);
  for (const s of all) {
    // Short waits on Windows are mostly for a window to open; half a minute or more is a guess.
    if (s.backgrounded || (s.windows && s.seconds < cfg.windowsSleepMaxSec)) continue;
    // One short pause to let something start, then a look at it. Only repeated waiting costs much.
    if (!background && !s.inLoop && s.seconds <= cfg.shortSleepSec && all.length === 1 && looksNext(s.after)) continue;
    // Loops and scripts that pace themselves are fine in the background.
    const rule = background
      ? (!s.inLoop && !s.snippet.includes("(") && s.seconds >= cfg.backgroundSleepMaxSec ? "background-sleep" : undefined)
      : s.inLoop
      ? (s.seconds >= cfg.loopSleepMaxSec ? "slow-poll" : undefined)
      : (s.seconds >= cfg.fixedSleepMaxSec ? "fixed-sleep" : undefined);
    if (rule && (!worst || s.seconds > worst.seconds)) worst = { rule, seconds: s.seconds, ...(s.windows ? { windows: true } : {}) };
  }
  return worst;
}

/** Whether text ends inside a `$(…)` in a loop: a line taken to decide something, not the output of the command. */
function loopCondition(before) {
  if (count(/\b(?:while|until|for)\b/g, before) <= count(/\bdone\b/g, before)) return false;
  let depth = 0;
  for (let i = before.length - 1; i >= 0; i--) {
    if (before[i] === ")") depth++;
    else if (before[i] === "(" && depth-- === 0) { if (before[i - 1] === "$") return true; depth = 0; }
  }
  return false;
}

/** A long command whose output, errors included, stays invisible until it ends because of `| tail`.
 * The tool's own timeoutMs says little: models set it high for short commands too. */
export function hidesOutput(command, { background = false } = {}, cfg = DEFAULTS) {
  const text = stripWrittenHeredocs(command);
  const piped = [...text.matchAll(/\|&?\s*tail\b([^|;&\n]*)/g)]
    .some((m) => !/\s-\w*[fF]|\s--follow/.test(m[1]) && !inTextArgument(text, m.index) && !loopCondition(text.slice(0, m.index)));
  if (!piped) return false;
  const limits = [...text.matchAll(/\btimeout\s+(?:-\S+\s+)*(\d+(?:\.\d+)?)([smhd]?)\b/g)].map((m) => Number(m[1]) * UNIT[m[2]]);
  return background || Math.max(0, ...limits) >= cfg.hiddenOutputMinSec;
}

const fmt = (s) => (Number.isInteger(s) ? `${s}` : s.toFixed(1));

export { resolveLocale };

const TEXT = {
  zh: {
    end: "没有别的独立工作时，用一句话告诉用户在跑什么、预计多久、跑完接着做什么，然后结束本轮；DSH 会在后台任务结束时自动叫醒你（结束本轮等通知不算最终答复，不用先收齐 job）。",
    "fixed-sleep": (d, c, end) => `[sleep-guard 已拦截，命令没有执行] 命令里有固定时长的 sleep ${fmt(d.seconds)} 秒。不要猜一个时长去等：要等后台任务，用 run_in_background: true 起任务，${end}要等某个条件（服务起来、文件出现、日志出现标记），写成按条件退出、有上限的循环：timeout 90 bash -c 'until 条件; do sleep 1; done'。只想看进度，就直接查一次，不要先 sleep。`,
    "slow-poll": (d, c, end) => `[sleep-guard 已拦截，命令没有执行] 前台轮询循环每次 sleep ${fmt(d.seconds)} 秒，会把整轮卡住。把这条等待命令原样加上 run_in_background: true 放到后台（循环可以保留），${end}或者把间隔降到 ${c.loopSleepMaxSec} 秒以下并用 timeout 设上限。`,
    "background-sleep": (d) => `[sleep-guard 已拦截，命令没有执行] 后台命令里有固定的 sleep ${fmt(d.seconds)} 秒。要等的程序可能几秒就出错退出，固定等待会白等到底。能直接跑的，把那个程序本身用 run_in_background: true 启动，它一结束你就会收到通知。它在远端或已经脱离终端时，改成成功、出错、进程退出都会停的循环，再放到后台：timeout ${Math.ceil(d.seconds)} bash -c 'until grep -qE "完成标记|Traceback|[Ee]rror" 日志 || ! pgrep -f "[程]序名" >/dev/null; do sleep 3; done'; tail -n 50 日志。`,
    windows: (d) => `[sleep-guard 已拦截，命令没有执行] ${windowsText(d.seconds, true)}`,
    "hidden-output": () => "[sleep-guard 已拦截，命令没有执行，本会话只拦这一次] 这是长命令，但输出接了 `| tail`，结束前一个字都看不到，中途报错也发现不了，退出码也会变成 tail 的。去掉 `| tail` 再跑一次：输出太长时 DSH 会自己只留末尾，并把全文存成文件。Python 加 -u 可以让输出及时出来。确实不需要看中途输出，就原样再提交一次。",
    "agent-wait": () => "[sleep-guard 已拦截] 你没有在干活的子 agent，也没有在跑的后台任务，wait_agent 等不到任何东西，只会干等到超时。还有事就接着做；没有的话直接回复用户，不要再调用任何工具。",
  },
  en: {
    end: "If there is no other independent work, tell the user in one sentence what is running, roughly how long it takes and what you will do next, then end your turn. DSH wakes you automatically when the background job finishes (ending the turn to wait for that notice is not a final answer, and you do not need to collect jobs first). ",
    "fixed-sleep": (d, c, end) => `[sleep-guard blocked this; the command did not run] It contains a fixed sleep of ${fmt(d.seconds)}s. Do not guess a duration and wait: to wait for a background job, start it with run_in_background: true. ${end}To wait for a condition (a service up, a file present, a marker in a log), use a bounded loop that exits on the condition: timeout 90 bash -c 'until CONDITION; do sleep 1; done'. To check progress, just check once, without sleeping first.`,
    "slow-poll": (d, c, end) => `[sleep-guard blocked this; the command did not run] This foreground poll loop sleeps ${fmt(d.seconds)}s per round and holds the whole turn. Re-run the same command with run_in_background: true (the loop can stay). ${end}Or keep the interval under ${c.loopSleepMaxSec}s and bound it with timeout.`,
    "background-sleep": (d) => `[sleep-guard blocked this; the command did not run] This background command contains a fixed sleep of ${fmt(d.seconds)}s. The program you are waiting for may fail within seconds, and a fixed sleep would still run to the end. If you can, start that program itself with run_in_background: true; you are notified as soon as it ends. If it is remote or detached, use a background loop that stops on success, on an error and when the process is gone: timeout ${Math.ceil(d.seconds)} bash -c 'until grep -qE "DONE_MARKER|Traceback|[Ee]rror" LOG || ! pgrep -f "[P]ROGRAM" >/dev/null; do sleep 3; done'; tail -n 50 LOG.`,
    windows: (d) => `[sleep-guard blocked this; the command did not run] ${windowsText(d.seconds, false)}`,
    "hidden-output": () => "[sleep-guard blocked this; the command did not run; this is blocked only once per session] This is a long command piped into `| tail`, so nothing is visible until it ends, errors along the way go unnoticed, and the exit code is tail's. Run it again without `| tail`: DSH keeps only the end of long output and saves the full text to a file. For Python, -u makes output appear promptly. If you really do not need the output along the way, submit the same command again.",
    "agent-wait": () => "[sleep-guard blocked this] No subagent of yours is working and no background job is running, so wait_agent has nothing to wait for and would only time out. Continue if there is work left; otherwise reply to the user directly and call no more tools.",
  },
};

/** The model-facing explanation for a denied call. */
export function reason(decision, cfg = DEFAULTS, locale = "en", failed) {
  const text = TEXT[locale] ?? TEXT.en;
  if (/^(?:wide-search|rerun|loop-again|trial|trial-args|inner-syntax|wait-path|self-match)$/.test(decision.rule)) return refusalText(decision, locale === "zh" ? "zh" : "en", failed);
  if (decision.windows) return text.windows(decision);
  const build = text[decision.rule];
  return build ? build(decision, cfg, text.end) : `[sleep-guard] ${decision.rule}`;
}

export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...(config ?? {}), rules: { ...DEFAULTS.rules, ...(config?.rules ?? {}) } };
  const language = createLanguage(cfg.locale), localeOf = language.of;
  const auditPath = cfg.audit === false ? undefined
    : cfg.auditPath ?? join(process.env.DSH_HOME || join(homedir(), ".dsh"), "sleep-guard.ndjson");
  if (!language.fixed) {
    // The inbox event comes before the system prompt of the first turn is put together, the message itself after it.
    ctx.on("session/event", (session, event) => {
      const messages = event.type === "user/message" ? [event.data] : event.type === "agent/inbox/spliced" ? event.data?.inserted ?? [] : [];
      for (const m of messages) {
        const kind = m?.source?.kind, person = kind === "user" || kind === "user-question-reply";
        if (!person && kind !== "agent-message") continue;
        const text = typeof m.content === "string" ? m.content : (m.content ?? []).map((c) => (c.type === "text" ? c.text : "")).join("\n");
        language.heard(session.id, text, !person);
      }
    });
  }
  const isRunning = (job) => job.status === "running" || job.status === "stopping";
  const on = (rule) => cfg.rules[rule] !== false;

  const record = (event) => {
    if (!auditPath) return;
    try {
      appendFileSync(auditPath, `${JSON.stringify({ time: new Date().toISOString(), ...event })}\n`, { mode: 0o600 });
    } catch {}
  };

  /** Making suggestions failed: the text goes out without them, the error into the log. */
  const failedFor = (agent) => (error) => {
    const message = String(error?.message ?? error);
    record({ event: "advice-failed", error: message, session: agent?.id });
    ctx.logger?.warn?.(`sleep-guard: advice failed: ${message}`);
  };

  const goalActive = (agent) => {
    try {
      const goal = agent && ctx.get?.("goals")?.get?.(agent);
      return goal?.phase === "active" && goal?.activation === "armed";
    } catch {
      return false;
    }
  };

  /**
   * Why a wait_agent call may go ahead: a subagent under `agent` is working (a
   * turn in progress or a running background job), or the tree cannot be read.
   * Anything it cannot rule out counts as working, so an unclear tree never blocks.
   */
  const busySubagent = (agent) => {
    const agents = ctx.get?.("agents");
    if (!agent || typeof agents?.list !== "function") return "no-agents-service";
    const subagents = ctx.get?.("subagents");
    const descends = (other) => {
      try { if (subagents?.rootOf?.(other) === agent) return true; } catch {}
      const seen = new Set();
      let header = other.session?.header;
      while (header?.parentSession !== undefined && !seen.has(header.parentSession)) {
        if (header.parentSession === agent.id) return true;
        seen.add(header.parentSession);
        const parent = agents.get?.(header.parentSession);
        if (!parent) return true;
        header = parent.session?.header;
      }
      return false;
    };
    for (const other of agents.list()) {
      if (!other || other === agent || other.id === agent.id) continue;
      const header = other.session?.header;
      if (header?.origin !== "subagent" && header?.parentSession === undefined) continue;
      if (!descends(other)) continue;
      if (other.status === "running") return "subagent-running";
      if (ctx.jobs.list(other.id).some(isRunning)) return "subagent-job-running";
    }
    return undefined;
  };

  const deny = (exec, decision) => {
    record({ event: "blocked", rule: decision.rule, tool: exec.name, seconds: decision.seconds, job: decision.job,
      session: exec.agent?.session?.header?.id, callId: exec.callId });
    return { kind: "deny", reason: reason(decision, cfg, localeOf(exec.agent?.id), failedFor(exec.agent)) };
  };

  // Needs the job event stream (DSH 0.3). Without it everything else still works.
  const watching = ["early-error", "slow-progress", "stalled", "overtime", "rerun", "trial", "trial-args", "long-run", "loop-check", "loop-again"].some(on)
    && typeof ctx.jobs?.events?.subscribe === "function" && typeof ctx.jobs.readAt === "function" && typeof ctx.effect === "function";
  const histories = new Map(); // agent id -> what it has run
  const historyOf = (id) => {
    if (!histories.has(id)) {
      histories.set(id, createHistory(cfg));
      if (histories.size > 200) histories.delete(histories.keys().next().value);
    }
    return histories.get(id);
  };
  const watch = watching ? installWatch(ctx, { cfg, on, localeOf, record, historyOf, failedFor }) : undefined;
  if (cfg.guide && on("overtime") && typeof ctx.inject === "function") {
    ctx.inject(["systemPrompt"], ({ systemPrompt }) => {
      systemPrompt.section({ name: "sleep-guard:estimate", order: systemPrompt.getSectionOrder("TOOL_BASH"), 
        text: language.fixed ? GUIDE[language.fixed] : ({ session } = {}) => GUIDE[language.first(session?.id)] });
    });
  }

  if (cfg.autoYield && (on("job-wait") || on("busy-poll"))) {
    installJobYield(ctx, { cfg, goalActive, on, localeOf, record, watch });
  }
  const hinted = new WeakSet();

  const check = async (exec) => {
    if (exec.parent !== undefined) return undefined;
    return waitRules(exec) ?? await commandRules(exec);
  };

  // Local commands only: the other shells are small remote boxes, and their runs are not watched.
  const commandRules = async (exec) => {
    if (exec.name !== "bash" || !exec.agent) return undefined;
    const args = exec.arguments ?? {}, cwd = exec.agent.session?.header?.cwd;
    const where = { on, home: homedir(), cwd: typeof args.workdir === "string" ? resolve(cwd ?? "/", args.workdir) : cwd }, history = historyOf(exec.agent.id);
    return review(commandText(args), { ...where, history: watching ? history : undefined, mac: process.platform === "darwin" }, cfg)
      ?? await precheck(commandText(args), { ...where, history, probe });
  };

  const waitRules = (exec) => {
    if ((exec.agent?.session?.header?.delegationDepth ?? 0) > 0) return undefined;
    const args = exec.arguments ?? {};

    if (SHELL_TOOL.test(exec.name ?? "")) {
      const background = args.run_in_background === true || args.background === true;
      const decision = sleepDecision(commandText(args), { background }, cfg);
      if (decision && on(decision.rule)) return decision;
      const session = exec.agent?.session;
      if (on("hidden-output") && session && !hinted.has(session)
          && hidesOutput(commandText(args), { background }, cfg)) {
        hinted.add(session);
        return { rule: "hidden-output" };
      }
      return undefined;
    }

    if (exec.name === "wait_agent" && on("agent-wait")) {
      // Allowed waits are logged too, so the audit shows whether the live process can see its agents.
      const why = goalActive(exec.agent) ? "goal-active"
        : exec.agent?.inbox?.nextStep?.length ? "pending-input"
        : busySubagent(exec.agent) ?? (ctx.jobs.list(exec.agent.id).some(isRunning) ? "job-running" : undefined);
      if (why) {
        record({ event: "allowed", tool: exec.name, why, session: exec.agent?.session?.header?.id, callId: exec.callId });
        return undefined;
      }
      return { rule: "agent-wait" };
    }
    return undefined;
  };

  ctx.on("tools/post-execute", async (exec, result, next) => {
    const decision = await next();
    if (exec.agent && !result?.isError && decision?.kind === "accept" && isEdit(exec.name, exec.arguments)) historyOf(exec.agent.id).edited();
    if (exec.name !== "bash" || !exec.agent || exec.parent !== undefined || decision?.kind !== "accept" || decision.value !== undefined) return decision;
    try {
      const content = decision.content ?? result.content ?? [], text = content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
      if (/^(?:Error: )?\[(?:sleep-guard|command check|命令检查)[^\]]*(?:blocked|已拦截)/.test(text)) return decision;
      const command = commandText(exec.arguments), history = historyOf(exec.agent.id), locale = localeOf(exec.agent.id), failed = failedFor(exec.agent), added = [];
      const say = (rule, line) => { if (line) { added.push({ type: "text", text: line }); record({ event: "advised", rule, session: exec.agent.session?.header?.id, callId: exec.callId }); } };
      const ranOut = on("loop-again") ? history.ranOut(command) : undefined;
      if (ranOut) say("loop-again", ranOutText(ranOut, locale, failed));
      if (on("nested")) say("nested", attempt(() => afterRun(command, text, history, locale), failed));
      if (on("follow")) say("follow", attempt(() => followText(command, text, locale === "zh" ? "用 bash 的 run_in_background 跑" : "Use bash with run_in_background to run", locale), failed));
      const estimate = on("long-run") && history.running(command) ? longEstimate(command, history, cfg) : undefined;
      if (estimate) say("long-run", longText({ command, estimate, ...(locale === "zh" ? { stop: "用 job_kill 停掉", keep: "然后结束本轮，跑完 DSH 会通知你。" } : { stop: "stop it with job_kill", keep: "end your turn. DSH notifies you when it ends." }) }, history, locale));
      return added.length ? { ...decision, content: [...content, ...added] } : decision;
    } catch (error) {
      ctx.logger?.warn?.(`sleep-guard: advice failed: ${error?.message ?? error}`);
      return decision;
    }
  });
  ctx.on("tools/pre-execute", async (exec, next) => {
    let decision;
    try {
      decision = await check(exec);
    } catch (error) {
      ctx.logger?.warn?.(`sleep-guard: check failed, allowing the call: ${error?.message ?? error}`);
    }
    return decision ? deny(exec, decision) : next();
  });
  record({ event: "loaded", version: VERSION, pid: process.pid, locale: language.fixed ?? "auto", autoYield: cfg.autoYield, watching });
}
