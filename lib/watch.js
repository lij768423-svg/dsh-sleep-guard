import { randomUUID } from "node:crypto";
import { attempt, fixes, looksInto, longEstimate, overtimeAt, overtimeText } from "./advice.js";
import { ANSI, heard, judge, newState, outputText, scanText } from "./output.js";
export { WATCH_DEFAULTS } from "./output.js";

// Watch every running shell job from the outside. DSH registers each command,
// foreground or background, as a job whose output can be read without moving the
// model's cursor. When the agent hears about a job: see output.js.
// Nothing here stops a process; the model decides.

const minutes = (sec) => (sec < 90 ? `${Math.round(sec)} 秒` : `${Math.round(sec / 60)} 分钟`);
const minutesEn = (sec) => (sec < 90 ? `${Math.round(sec)}s` : `${Math.round(sec / 60)} min`);
const NOTE = {
  zh: {
    overtime: (d) => overtimeText({ ...d, stop: "用 job_kill 停掉", keep: "让它继续跑，告诉用户在等什么、“预计还要 N 分钟”，然后结束本轮。到点前不再提醒，跑完 DSH 会通知你，不要反复查询。" }, "zh"),
    "loop-check": (d) => `这个等待循环已经跑了 ${minutes(d.seconds)}，等的条件还没成立。它看不出程序是不是早就出错或退出了。现在查一次${d.fixes ? `：\n${d.fixes}` : "。"}\n已经失败或名字写错：用 job_kill 停掉循环，去修真正的问题。查过、确实还在跑：让循环继续，告诉用户在等什么、“预计还要 N 分钟”，然后结束本轮，到点前不再提醒。`,
    stop: "用 job_kill 停掉", back: "结束时 DSH 会通知你",
    head: (job) => `[sleep-guard] 后台任务 ${job.id}（${job.label}）`,
    tail: "最近输出：",
  },
  en: {
    overtime: (d) => overtimeText({ ...d, stop: "stop it with job_kill", keep: "let it run, tell the user what you are waiting for and \"about N more minutes\", and end your turn. No reminder before then, and DSH notifies you when it ends; do not poll." }, "en"),
    "loop-check": (d) => `is a wait loop that has run for ${minutesEn(d.seconds)} and its condition does not hold yet. It cannot tell whether the program failed or ended long ago. Look once now${d.fixes ? `:\n${d.fixes}` : "."}\nFailed, or a wrong name: stop the loop with job_kill and fix the real problem. You looked and it really is still running: let the loop go on, tell the user what you are waiting for and "about N more minutes", and end your turn; no reminder before then.`,
    stop: "stop it with job_kill", back: "DSH notifies you when it ends",
    head: (job) => `[sleep-guard] Background job ${job.id} (${job.label})`,
    tail: "Latest output:",
  },
};

export function installWatch(ctx, { cfg, on, localeOf, record, historyOf, failedFor }) {
  const jobs = new Map();
  const overFor = (command) => { const over = overtimeAt(command, cfg); return over && on(over.loop ? "loop-check" : "overtime") ? over : undefined; };
  const waits = new Map(); // job id -> release callbacks of the waits in progress
  let timer;

  const release = (id) => {
    const live = [...waits.get(id) ?? []];
    for (const stop of live) stop();
    return live.length > 0;
  };

  // A foreground command and `job_output wait:true` both sit in jobs.wait(). End
  // that wait the way its own timeout would: the job keeps running, and the tool
  // returns the output so far. DSH offers no public way to do this.
  const registry = ctx.jobs, native = registry.wait;
  const wait = async function (id, timeoutMs, caller, signal) {
    const stop = new AbortController();
    const entry = () => stop.abort();
    const live = waits.get(id) ?? new Set();
    waits.set(id, live.add(entry));
    try {
      return await native.call(this, id, timeoutMs, caller, signal ? AbortSignal.any([signal, stop.signal]) : stop.signal);
    } catch (error) {
      if (!stop.signal.aborted || signal?.aborted) throw error;
      return this.get(id, caller);
    } finally {
      live.delete(entry);
      if (live.size === 0) waits.delete(id);
    }
  };
  const patch = () => {
    Object.defineProperty(registry, "wait", { value: wait, configurable: true, writable: true });
    return () => { if (Object.getOwnPropertyDescriptor(registry, "wait")?.value === wait) delete registry.wait; };
  };
  if (typeof native === "function") ctx.effect(patch, "sleep-guard: releasable waits");

  const deliver = (state, view, finding) => {
    const agent = ctx.get?.("agents")?.get?.(state.owner);
    if (!agent) return;
    const header = agent.session?.header;
    const child = (header?.delegationDepth ?? 0) > 0 || header?.origin === "subagent";
    // An idle child already handed its work back. Do not start it again.
    if (child && agent.status === "idle") return;
    const locale = localeOf(state.owner), text = NOTE[locale] ?? NOTE.en;
    const label = (view.label.split("\n").find((line) => line.trim() && !line.trimStart().startsWith("#")) ?? view.label).trim().slice(0, 120);
    const say = text[finding.rule] ?? ((d) => outputText(finding.rule, d, locale));
    // The overtime text makes its own.
    const failed = failedFor(agent), change = finding.rule === "overtime" ? [] : attempt(() => fixes(view.label, locale === "zh"), failed, []);
    const body = `${text.head({ id: view.id, label })}${locale === "zh" ? "" : " "}${say({ ...finding, command: view.label, recent: state.recent, stop: text.stop, back: text.back, failed,
      fixes: change.map((s, i) => `${i + 1}. ${s}`).join("\n") })}`;
    const recent = finding.rule === "overtime" ? "" : state.recent.trim();
    const message = {
      role: "user", id: randomUUID(),
      content: [{ type: "text", text: recent ? `${body}\n${text.tail}\n${recent}` : body }],
      source: { kind: "sleep-guard", form: "notice", summary: `${finding.rule}: ${label}`.slice(0, 120) },
    };
    state.message = { agent, id: message.id };
    const how = agent.status === "idle" ? "woken" : "injected";
    if (how === "woken") agent.followup(message);
    else agent.inject(message);
    const released = release(view.id);
    record({ event: "noticed", rule: finding.rule, job: view.id, seconds: Math.round(finding.seconds), delivery: released ? "released" : how, session: agent.id });
  };

  const check = (id, state) => {
    let view;
    try {
      view = ctx.jobs.get(id, state.owner);
      if (view.output.total > state.offset) {
        const read = ctx.jobs.readAt(id, state.offset, state.owner);
        state.offset = read.next;
        state.lastOutputAt = Date.now() / 1000;
        const added = read.chunks.map((chunk) => chunk.text).join("");
        state.recent = (state.recent + added.replace(ANSI, "")).slice(-600);
        scanText(state, added, state.lastOutputAt - state.startedAt);
      }
    } catch {
      jobs.delete(id);
      return;
    }
    if (view.status !== "running") return;
    // Hands a foreground command back to the agent; index.js then adds the advice to its result.
    if (state.long && Date.now() / 1000 - state.startedAt >= cfg.longNoticeSec) { state.long = false; release(id); }
    const finding = judge(state, Date.now() / 1000, cfg, on);
    if (finding) deliver(state, view, finding);
  };

  const tick = () => {
    for (const [id, state] of jobs) {
      try { check(id, state); } catch (error) { ctx.logger?.warn?.(`sleep-guard: watch failed: ${error?.message ?? error}`); }
    }
    if (jobs.size === 0) { clearInterval(timer); timer = undefined; }
  };

  ctx.jobs.events.subscribe({ owners: "all" }, (event) => {
    const { job } = event;
    if (event.type === "registered" && job.owner !== undefined && /^(?:bash|pwsh)$/.test(job.kind)) {
      const startedAt = job.startedAt / 1000;
      for (const state of jobs.values()) if (state.owner === job.owner && state.over?.blind && looksInto(job.label, state.label)) state.looked = true;
      jobs.set(job.id, { ...newState(job.label, overFor(job.label), startedAt), owner: job.owner, label: job.label, offset: 0, recent: "", foreground: job.attached === true,
        long: on("long-run") && longEstimate(job.label, historyOf(job.owner), cfg) !== undefined });
      historyOf(job.owner).started(job.label, job.id);
      if (!timer) { timer = setInterval(tick, 1000); timer.unref?.(); }
    } else if (event.type === "settled" || event.type === "removed") {
      // A notice nobody has read yet is stale once the job has ended.
      const state = jobs.get(job.id), sent = state?.message;
      if (state && event.type === "settled") {
        // Stopped by the agent after a reminder counts as a timeout: the same command would do the same.
        const timedOut = job.exitCode === 124 || (job.status === "killed" && !!state.told);
        historyOf(state.owner).ended(job.label, { ok: job.status === "completed" && !job.exitCode, timedOut, seconds: (job.finishedAt ?? Date.now()) / 1000 - state.startedAt });
      }
      jobs.delete(job.id);
      try { if (sent) sent.agent.inbox?.remove?.(sent.id); } catch {}
    }
  });
  // After a reminder the agent says how much longer it will take: silence until then.
  ctx.on("session/event", (session, event) => {
    if (event.type !== "assistant/message") return;
    const content = event.data?.message?.content, said = Array.isArray(content) ? content.map((c) => (c.type === "text" ? c.text : "")).join("\n") : "";
    if (said) for (const state of jobs.values()) if (state.owner === session.id) heard(state, Date.now() / 1000, said);
  });
  ctx.effect(() => () => clearInterval(timer), "sleep-guard: watch timer");

  /** End the waits on a job after `ms`, unless the returned function runs first. */
  const releaseAfter = (id, ms) => {
    const t = setTimeout(() => release(id), ms);
    return () => clearTimeout(t);
  };
  return { releaseAfter };
}
