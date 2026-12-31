const SHELL_TOOL = /(?:^|_)(?:bash|shell|pwsh)$/i;

// DSH turns a pre-execute denial into an error followed by another model
// step. A successful, concluding result instead hands control to tool-jobs.
// Never call jobs.read or jobs.wait here: either can steal the completion.
function statusResult(job, locale) {
  const { id, kind, label, status, startedAt } = job;
  const detail = job.progress ?? job.detail;
  const text = locale === "zh"
    ? "任务仍在运行，本轮暂停。DSH 会在任务结束时通知你。"
    : "Job still running. This turn is paused until DSH delivers the completion notice.";
  // The native pipeline validates value against job_output's public schema
  // and renders its own content. Do not expose the registry's private fields.
  return {
    isError: false, content: [],
    value: { text, job: { id, kind, label, status, startedAt, ...(detail === undefined ? {} : { detail }) } },
  };
}

function validRead(args) {
  return typeof args?.job_id === "string" && args.job_id.length > 0
    && (args.wait === undefined || typeof args.wait === "boolean")
    && (args.timeout_ms === undefined || (Number.isFinite(args.timeout_ms) && args.timeout_ms > 0))
    && Object.keys(args).every((key) => ["job_id", "wait", "timeout_ms"].includes(key));
}

export function installJobYield(ctx, { cfg, goalActive, on, localeOf, record, watch }) {
  // A concluding tool ends the entire batch. Require positive evidence that
  // nothing else was requested. Do not retain message text or tool arguments.
  const states = new WeakMap();
  // How much of each running job's output the agent has already been given.
  const seen = new Map();
  const remember = (id, total) => {
    seen.delete(id);
    seen.set(id, total);
    if (seen.size > 500) seen.delete(seen.keys().next().value);
  };
  ctx.on("session/event", (session, event) => {
    if (event.type === "turn/start" || event.type === "turn/end") states.delete(session);
    if (event.type !== "assistant/message") return;
    const content = event.data?.message?.content;
    const calls = Array.isArray(content) ? content.filter((block) => block.type === "tool-call") : [];
    const solo = calls.length === 1 && calls[0].name === "job_output" ? calls[0].id : undefined;
    const state = states.get(session);
    if (state) state.solo = solo;
    else if (solo) states.set(session, { solo, reads: new Map() });
  });

  ctx.on("tools/execute", async (exec, next) => {
    if (SHELL_TOOL.test(exec.name ?? "")) {
      const result = await next();
      // A foreground command that moved to the background already returned its output so far.
      const id = result?.value?.kind === "promoted" ? result.value.jobId : undefined;
      try { if (id) remember(id, ctx.jobs.get(id, exec.agent?.id).output.total); } catch {}
      return result;
    }
    if (exec.name !== "job_output" || exec.parent !== undefined || exec.signal?.aborted) return next();
    const { agent, arguments: args } = exec;
    const session = agent?.session;
    const state = states.get(session);
    if (!state?.solo || state.solo !== exec.callId || typeof exec.concludeTurn !== "function"
        || !agent.id || agent.inbox?.nextStep?.length || !validRead(args)
        || (session.header?.delegationDepth ?? 0) > 0 || session.header?.origin === "subagent"
        || goalActive(agent)) return next();

    let job;
    try {
      job = ctx.jobs.get(args.job_id, agent.id);
    } catch {
      // Unknown/foreign job or incompatible API: preserve the native result.
      return next();
    }
    if (job?.owner !== agent.id || job.id !== args.job_id || job.status !== "running" // one being stopped ends in a moment, and may do so without a notice
        || !Number.isSafeInteger(job.output?.total) || !Number.isSafeInteger(job.startedAt)
        || typeof job.kind !== "string" || typeof job.label !== "string") return next();

    const last = state.reads.get(job.id);
    const unchanged = last
      ? last.total === job.output.total && last.progress === job.progress && last.status === job.status
      : job.output.total === (seen.get(job.id) ?? 0) && job.progress === undefined;
    // One short look at unread output per turn. After that, waiting means ending the turn.
    const looked = args.wait && state.looked?.has(job.id);
    const rule = args.wait ? "job-wait" : "busy-poll";
    const rapidRead = last && Date.now() - last.time < cfg.pollWindowSec * 1000;
    if (on(rule) && (unchanged || looked) && (args.wait || rapidRead)) {
      // No await between the live snapshot and conclusion. A racing completion
      // stays in the next-step inbox or wakes the idle owner, exactly once.
      const result = statusResult(job, localeOf(agent.id));
      exec.concludeTurn();
      record({ event: "yielded", rule, tool: exec.name, job: job.id, session: agent.id, callId: exec.callId });
      return result;
    }

    // Only a successful native peek counts. Save the pre-read offset so that
    // output produced during dispatch can never be mistaken for old output.
    const stopLook = args.wait && on(rule) && watch ? watch.releaseAfter(job.id, cfg.lookSec * 1000) : undefined;
    if (stopLook) (state.looked ??= new Set()).add(job.id);
    let result;
    try { result = await next(); } finally { stopLook?.(); }
    if (!result.isError && ["running", "stopping"].includes(result.value?.job?.status)) {
      try { remember(job.id, args.wait ? ctx.jobs.get(job.id, agent.id).output.total : job.output.total); } catch {}
    }
    if (!args.wait && !result.isError && on("busy-poll")) {
      state.reads.set(job.id, { time: Date.now(), total: job.output.total, progress: job.progress, status: job.status });
      if (state.reads.size > 500) state.reads.delete(state.reads.keys().next().value);
    }
    return result;
  });
}
