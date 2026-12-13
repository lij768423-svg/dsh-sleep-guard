# dsh-sleep-guard

English | [中文](README.md)

A DeepSeek Harness (DSH) plugin that reduces idle tool time. Version 0.1.1 stops denying `job_output`. When a running job has no new output or progress, the plugin can end the turn cleanly and let DSH wake the agent on completion. This avoids repeated retries after a policy error.

**Check automatic wake-ups before upgrading.** The default `autoYield: true` assumes the DSH 0.2.2-rc.5 defaults for `tool-jobs`, with `completionDelivery: wakeup` and no `maxConsecutiveWakes` limit. If you use `quiet`, cap consecutive wake-ups or have no automatic wake-ups, set [`autoYield: false`](#configuration) to keep native DSH waits and reads. Otherwise a finished job may need manual input to resume the session.

## Why

DSH models, local ones especially, spend a large share of tool time waiting. Aggregated over 271 sessions on one machine:

- A local Qwen4-35B-A3B spent **55% of its tool time waiting**. 66% of that was `job_output wait:true`: of 85 such calls, 67 waited on a job the model had put in the background one step earlier.
- It is not just small models: cloud DeepSeek-Flash waited 21% of the time.
- A rule in AGENTS.md alone did nothing (21.3% → 21.4%); the model swapped `sleep` for `job_output wait`, and kept calling tools even while its own reasoning said "end the turn now".
- DSH already wakes an idle agent when its background job settles: 64 of 64 times within 0.01 s. The model just does not know it can rely on that.

In a small sample with an earlier version (about 1.5 h of tool time), the waiting share fell from 18% to 2% and from 55% to about 3% on two machines. The slowest of 39 automatic wake-ups took 5 ms. Manual review found no false positives in 13 denials.

## Install

```bash
dsh plugin --profile web add github:lij768423-svg/dsh-sleep-guard
```

Use `desktop` instead of `web` for the desktop app. `dsh plugin add` adds it to the profile's bundles. Restart `dsh web` (or quit and reopen the desktop app), then check that it loaded:

```bash
tail -n 1 ~/.dsh/sleep-guard.ndjson   # or $DSH_HOME/sleep-guard.ndjson
# {"event":"loaded","version":"0.1.1",...}
```

## Rules

`job-wait` and `busy-poll` can end the turn only when `job_output` is the sole tool call in a step and the top-level session owns a job in the `running` or `stopping` state. If there is no new output, progress or status change, the `tools/execute` hook returns the actual job status and calls `exec.concludeTurn()`. The job keeps running and its output remains available for the next read.

| Rule | Trigger | Action |
|---|---|---|
| `job-wait` | `job_output` with `wait: true` | Return status and end the turn |
| `busy-poll` | Another nonblocking read of the same job within 30 s of a successful read in the same turn | Return status and end the turn |
| `fixed-sleep` | A `sleep` (or Python `time.sleep`) of ≥ 5 s outside a loop | Deny and suggest background execution or a bounded condition loop |
| `slow-poll` | A foreground loop sleeping ≥ 10 s per round | Deny and suggest `run_in_background: true` |
| `agent-wait` | `wait_agent` with no active subagent, running job or pending input | Deny and suggest continuing work or replying directly |

Shell tools are recognised by name: anything ending in `bash` or `shell`, including remote shells from MCP servers.

## What DSH handles directly

- `job_output` when there is new output, progress or pending input, the job has finished, ownership is unclear, the step contains multiple calls, or a required interface is unavailable.
- `wait_agent` with pending input, a running background job, or a descendant that is working or has a running job. An unreadable agent tree also lets the call through.
- Commands with `run_in_background: true`.
- Short waits under 5 s, such as `sleep 2` after starting a server.
- Condition loops sleeping under 10 s per round, such as `timeout 90 bash -c 'until COND; do sleep 1; done'`.
- Heredocs only written to a file, and `sleep` that is just text (`grep 'sleep 60'`, `echo "sleep 60"`).
- Sleeps in background processes (`(sleep 30; kill $PID) &`, `nohup ... &`).
- Subagent calls, plus `job_output` and `wait_agent` during active goal rounds. Ending a turn would finish the delegation or start the next goal round immediately.
- Calls nested inside `run_code`.

## Configuration

Add an override row to the profile's `cordis.patch.yml` (e.g. `~/.dsh/profiles/web/cordis.patch.yml`); every field is optional:

```yaml
- id: sleep-guard
  config:
    autoYield: true     # Requires unlimited automatic wake-ups. Set false for native job_output.
    fixedSleepMaxSec: 5
    loopSleepMaxSec: 10
    pollWindowSec: 30
    locale: auto        # zh / en / auto (follows LC_ALL, LC_MESSAGES, LANG, then the system)
    audit: true
    # auditPath: /some/where/sleep-guard.ndjson
    rules:
      job-wait: true
      busy-poll: true
      agent-wait: true
```

Uninstall with `dsh plugin --profile web remove dsh-sleep-guard`.

## Audit log

`~/.dsh/sleep-guard.ndjson` (or under `$DSH_HOME`), mode 600. The log records metadata such as the event, rule, tool name, job id, session id and call id, **never the command text**.

- `loaded` records the plugin version.
- `yielded` means `job_output` returned status and requested the end of the turn.
- `blocked` records a denied command or idle `wait_agent` call.
- `allowed` records why `wait_agent` went through. A reason of `no-agents-service` means this DSH build does not expose the agent registry and `agent-wait` is inactive.

## Suggested AGENTS.md rule

```markdown
- After starting a job with `run_in_background`, do independent work first. If none remains and automatic wake-ups are enabled, briefly report progress and end your turn until the completion notice arrives. Use `job_output` with `wait: true` only when genuinely blocked. Avoid repeated reads and `sleep` polling. Collect relevant results before giving a final answer.
- To wait for a condition inside one command, use a bounded loop: `timeout 90 bash -c 'until curl -fsS -m 2 <health-url> >/dev/null; do sleep 1; done' || <print recent logs>`.
```

## Compatibility

Tested on DSH 0.2.2-rc.5 (macOS) only. The plugin relies on DSH internals including `tools/pre-execute`, `tools/execute`, `exec.concludeTurn()` and the `jobs`, `goals`, `agents` and `subagents` services. After upgrading DSH, check the audit log and verify that a short background job resumes the session on completion.

By default, `npm test` uses a simulated context. To run the optional integration test, point it at your installed DSH package.

```bash
DSH_RUNTIME_DIR=/path/to/@deepseek-ai/dsh node --test test/runtime.test.mjs
```

## Known limits

- Only `sleep`/`time.sleep` and the tools above. `ping -c 60`, `read -t` or `tail -f` without a timeout still get through: this is a guard rail, not a sandbox.
- Python code that really runs a `time.sleep(≥5)` outside a loop is denied.
- The root causes are in DSH itself (the background-job prompt, the `wait_agent` description, and the persistent bash hanging for 300 s on non-ASCII commands when `LANG` is unset). They have been reported upstream; once fixed, most of this plugin becomes unnecessary.

## License

MIT
