# Changelog

## 0.1.1 (2026-12-12)

- Fixed repeated `job_output` denials. A lone wait or rapid repeat read of the main session's running job can now return the current status and end the turn without consuming output. DSH resumes the agent on completion. The audit event is `yielded`.
- Added `autoYield` (default `true`). Set it to `false` for native reads and waits if automatic wake-ups are disabled, `completionDelivery` is `quiet`, or `maxConsecutiveWakes` is set.
- Kept native handling for new output or progress, finished jobs, uncertain ownership, multi-call steps, subagents, active goals, nested calls and missing runtime interfaces. Allowed `wait_agent` with running jobs or pending input. Shell rules are unchanged.
- Added optional integration tests against an installed DSH runtime.

## 0.1.0 (2026-12-12)

First public release. Rules: `fixed-sleep`, `slow-poll`, `job-wait`, `busy-poll`, `agent-wait`; per-rule switches, thresholds, `zh`/`en` reasons, audit log under `$DSH_HOME`.
