import { appendFileSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// dsh-sleep-guard: stop a DeepSeek Harness agent from parking its turn on a wait.
//
// Agents (local models especially) burn a large share of tool time in guessed
// `sleep N` calls, slow foreground poll loops, and `job_output` with
// `wait: true` right after starting the same job in the background. DSH
// already wakes an idle agent the moment one of its background jobs settles,
// so the right move is to end the turn and let that notice resume it. This
// plugin denies those waits in `tools/pre-execute` and tells the model so.
//
// Rules (top-level agents only; delegated children and active goal rounds may
// still block, because ending their turn would finish the delegation or start
// the next goal round at once):
//   fixed-sleep  foreground shell `sleep N` (or time.sleep) outside a loop, N >= fixedSleepMaxSec
//   slow-poll    foreground shell loop whose sleep N >= loopSleepMaxSec
//   job-wait     job_output wait:true on a job that is still running
//   busy-poll    job_output on a running job read again within pollWindowSec
//   agent-wait   wait_agent while no subagent is working: it can only return on a
//                job notice, i.e. job-wait under another name
// Denied calls never run; the model gets the reason as the tool result.

export const name = "sleep-guard";
export const inject = ["jobs"];
export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

export const DEFAULTS = Object.freeze({
  fixedSleepMaxSec: 5,
  loopSleepMaxSec: 10,
  pollWindowSec: 30,
  rules: Object.freeze({ "fixed-sleep": true, "slow-poll": true, "job-wait": true, "busy-poll": true, "agent-wait": true }),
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
  const scan = (re, toSeconds, loopTest) => {
    for (const m of text.matchAll(re)) {
      if (inTextArgument(text, m.index)) continue;
      const before = text.slice(0, m.index);
      const lineEnd = text.indexOf("\n", m.index);
      const rest = text.slice(m.index + m[0].length, lineEnd < 0 ? undefined : lineEnd);
      found.push({ seconds: toSeconds(m), inLoop: loopTest(before), backgrounded: BG_OPERATOR.test(rest), snippet: m[0] });
    }
  };
  scan(SLEEP_CMD, (m) => Number(m[1]) * UNIT[m[2]], (before) => count(/\bdo\b/g, before) > count(/\bdone\b/g, before));
  scan(SLEEP_CALL, (m) => Number(m[1]), (before) => /\b(?:while|for)\b/.test(before));
  return found;
}

/** The rule a foreground shell command breaks, if any. */
export function sleepDecision(command, { background = false } = {}, cfg = DEFAULTS) {
  if (background || !command) return undefined;
  let worst;
  for (const s of findSleeps(command)) {
    if (s.backgrounded) continue;
    const rule = s.inLoop
      ? (s.seconds >= cfg.loopSleepMaxSec ? "slow-poll" : undefined)
      : (s.seconds >= cfg.fixedSleepMaxSec ? "fixed-sleep" : undefined);
    if (rule && (!worst || s.seconds > worst.seconds)) worst = { rule, seconds: s.seconds };
  }
  return worst;
}

const fmt = (s) => (Number.isInteger(s) ? `${s}` : s.toFixed(1));

/** "zh" or "en" from the config, falling back to the process locale. */
export function resolveLocale(setting, env = process.env) {
  if (setting === "zh" || setting === "en") return setting;
  let tag = env.LC_ALL || env.LC_MESSAGES || env.LANG || "";
  if (!tag || /^(?:C|POSIX)(?:\.|$)/.test(tag)) {
    try { tag = Intl.DateTimeFormat().resolvedOptions().locale; } catch { tag = ""; }
  }
  return /^zh/i.test(tag) ? "zh" : "en";
}

const TEXT = {
  zh: {
    end: "没有别的独立工作时，用一句话告诉用户在跑什么、预计多久、跑完接着做什么，然后结束本轮；DSH 会在后台任务结束时自动叫醒你（结束本轮等通知不算最终答复，不用先收齐 job）。",
    "fixed-sleep": (d, c, end) => `[sleep-guard 已拦截，命令没有执行] 命令里有固定时长的 sleep ${fmt(d.seconds)} 秒。不要猜一个时长去等：要等后台任务，用 run_in_background: true 起任务，${end}要等某个条件（服务起来、文件出现、日志出现标记），写成按条件退出、有上限的循环：timeout 90 bash -c 'until 条件; do sleep 1; done'。只想看进度，就直接查一次，不要先 sleep。`,
    "slow-poll": (d, c, end) => `[sleep-guard 已拦截，命令没有执行] 前台轮询循环每次 sleep ${fmt(d.seconds)} 秒，会把整轮卡住。把这条等待命令原样加上 run_in_background: true 放到后台（循环可以保留），${end}或者把间隔降到 ${c.loopSleepMaxSec} 秒以下并用 timeout 设上限。`,
    "job-wait": (d, c, end) => `[sleep-guard 已拦截] 后台任务 ${d.job} 还在运行，不要用 job_output 的 wait: true 阻塞等它。有独立的工作就接着做；${end}想看当前输出，用 job_output 不带 wait。`,
    "busy-poll": (d, c, end) => `[sleep-guard 已拦截] ${fmt(d.seconds)} 秒前刚读过后台任务 ${d.job}，它还在运行，反复查询就是轮询。${end}`,
    "agent-wait": (d, c, end) => d.jobs > 0
      ? `[sleep-guard 已拦截] 你没有在干活的子 agent，wait_agent 在这里等到的只会是后台任务的完成通知，跟 job_output 的 wait: true 一样是在阻塞这一轮。${end}这一步只输出那句话，不要再调用任何工具。`
      : "[sleep-guard 已拦截] 你没有在干活的子 agent，也没有在跑的后台任务，wait_agent 等不到任何东西，只会干等到超时。还有事就接着做；没有的话直接回复用户，不要再调用任何工具。",
  },
  en: {
    end: "If there is no other independent work, tell the user in one sentence what is running, roughly how long it takes and what you will do next, then end your turn. DSH wakes you automatically when the background job finishes (ending the turn to wait for that notice is not a final answer, and you do not need to collect jobs first). ",
    "fixed-sleep": (d, c, end) => `[sleep-guard blocked this; the command did not run] It contains a fixed sleep of ${fmt(d.seconds)}s. Do not guess a duration and wait: to wait for a background job, start it with run_in_background: true. ${end}To wait for a condition (a service up, a file present, a marker in a log), use a bounded loop that exits on the condition: timeout 90 bash -c 'until CONDITION; do sleep 1; done'. To check progress, just check once, without sleeping first.`,
    "slow-poll": (d, c, end) => `[sleep-guard blocked this; the command did not run] This foreground poll loop sleeps ${fmt(d.seconds)}s per round and holds the whole turn. Re-run the same command with run_in_background: true (the loop can stay). ${end}Or keep the interval under ${c.loopSleepMaxSec}s and bound it with timeout.`,
    "job-wait": (d, c, end) => `[sleep-guard blocked this] Background job ${d.job} is still running. Do not block on it with job_output wait: true. If there is independent work, do it. ${end}To see its current output, call job_output without wait.`,
    "busy-poll": (d, c, end) => `[sleep-guard blocked this] You read background job ${d.job} ${fmt(d.seconds)}s ago and it is still running; reading it again is polling. ${end}`,
    "agent-wait": (d, c, end) => d.jobs > 0
      ? `[sleep-guard blocked this] No subagent of yours is working, so wait_agent can only return on a background job's completion notice: it blocks the turn just like job_output wait: true. ${end}In this step output only that sentence and call no more tools.`
      : "[sleep-guard blocked this] No subagent of yours is working and no background job is running, so wait_agent has nothing to wait for and would only time out. Continue if there is work left; otherwise reply to the user directly and call no more tools.",
  },
};

/** The model-facing explanation for a denied call. */
export function reason(decision, cfg = DEFAULTS, locale = "en") {
  const text = TEXT[locale] ?? TEXT.en;
  const build = text[decision.rule];
  return build ? build(decision, cfg, text.end) : `[sleep-guard] ${decision.rule}`;
}

export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...(config ?? {}), rules: { ...DEFAULTS.rules, ...(config?.rules ?? {}) } };
  const locale = resolveLocale(cfg.locale);
  const auditPath = cfg.audit === false ? undefined
    : cfg.auditPath ?? join(process.env.DSH_HOME || join(homedir(), ".dsh"), "sleep-guard.ndjson");
  const lastReads = new Map();
  const isRunning = (job) => job.status === "running" || job.status === "stopping";
  const on = (rule) => cfg.rules[rule] !== false;

  const record = (event) => {
    if (!auditPath) return;
    try {
      appendFileSync(auditPath, `${JSON.stringify({ time: new Date().toISOString(), ...event })}\n`, { mode: 0o600 });
    } catch {}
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
      jobs: decision.jobs, session: exec.agent?.session?.header?.id, callId: exec.callId });
    return { kind: "deny", reason: reason(decision, cfg, locale) };
  };

  record({ event: "loaded", version: VERSION, pid: process.pid, locale });

  const check = (exec) => {
    if (exec.parent !== undefined) return undefined;
    if ((exec.agent?.session?.header?.delegationDepth ?? 0) > 0) return undefined;
    const args = exec.arguments ?? {};

    if (SHELL_TOOL.test(exec.name ?? "")) {
      const background = args.run_in_background === true || args.background === true;
      const decision = sleepDecision(commandText(args), { background }, cfg);
      return decision && on(decision.rule) ? decision : undefined;
    }

    if (exec.name === "job_output" && typeof args.job_id === "string") {
      const job = ctx.jobs.list(exec.agent?.id).find((j) => j.id === args.job_id);
      if (!job || !isRunning(job) || goalActive(exec.agent)) return undefined;
      if (args.wait === true) return on("job-wait") ? { rule: "job-wait", job: job.id } : undefined;
      const key = `${exec.agent?.id}:${job.id}`;
      const now = Date.now();
      const last = lastReads.get(key);
      if (on("busy-poll") && last !== undefined && now - last < cfg.pollWindowSec * 1000) {
        return { rule: "busy-poll", job: job.id, seconds: (now - last) / 1000 };
      }
      lastReads.set(key, now);
      if (lastReads.size > 500) lastReads.delete(lastReads.keys().next().value);
      return undefined;
    }

    if (exec.name === "wait_agent" && on("agent-wait")) {
      // Allowed waits are logged too, so the audit shows whether the live process can see its agents.
      const why = goalActive(exec.agent) ? "goal-active" : busySubagent(exec.agent);
      if (why) {
        record({ event: "allowed", tool: exec.name, why, session: exec.agent?.session?.header?.id, callId: exec.callId });
        return undefined;
      }
      return { rule: "agent-wait", jobs: ctx.jobs.list(exec.agent?.id).filter(isRunning).length };
    }
    return undefined;
  };

  ctx.on("tools/pre-execute", async (exec, next) => {
    let decision;
    try {
      decision = check(exec);
    } catch (error) {
      ctx.logger?.warn?.(`sleep-guard: check failed, allowing the call: ${error?.message ?? error}`);
    }
    return decision ? deny(exec, decision) : next();
  });
}
