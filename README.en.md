# dsh-sleep-guard

English | [中文](README.md)

A DeepSeek Harness (DSH) plugin that stops agents from idling inside a tool call. It denies fixed `sleep`s, slow foreground poll loops, `job_output` with `wait: true`, and `wait_agent` calls made while no subagent is working, and tells the model to say one sentence and end its turn instead. DSH wakes the agent automatically the moment its background job finishes.

## Why

DSH models, local ones especially, spend a large share of tool time waiting. Aggregated over 271 sessions on one machine:

- A local Qwen4-35B-A3B spent **55% of its tool time waiting**. 66% of that was `job_output wait:true`: of 85 such calls, 67 waited on a job the model had put in the background one step earlier.
- It is not just small models: cloud DeepSeek-Flash waited 21% of the time.
- A rule in AGENTS.md alone did nothing (21.3% → 21.4%); the model swapped `sleep` for `job_output wait`, and kept calling tools even while its own reasoning said "end the turn now".
- DSH already wakes an idle agent when its background job settles: 64 of 64 times within 0.01 s. The model just does not know it can rely on that.

With the plugin installed (a small sample, about 1.5 h of tool time), the waiting share fell from 18% to 2% and from 55% to about 3% on two machines; 39 automatic wake-ups, the slowest in 5 ms; 13 denials reviewed by hand, no false positives.

## Install

```bash
dsh plugin --profile web add github:lij768423-svg/dsh-sleep-guard
```

Use `desktop` instead of `web` for the desktop app. `dsh plugin add` adds it to the profile's bundles. Restart `dsh web` (or quit and reopen the desktop app), then check that it loaded:

```bash
tail -n 1 ~/.dsh/sleep-guard.ndjson   # or $DSH_HOME/sleep-guard.ndjson
# {"event":"loaded","version":"0.1.0",...}
```

## What it denies

Top-level agents' foreground calls only. A denied call never runs; the model gets the reason and the right move as the tool result.

| Rule | Denied when | Model is told to |
|---|---|---|
| `fixed-sleep` | a `sleep` (or Python `time.sleep`) of ≥ 5 s outside a loop | background the job and end the turn, or wait on a condition with `timeout 90 bash -c 'until COND; do sleep 1; done'` |
| `slow-poll` | a foreground poll loop sleeping ≥ 10 s per round | re-run it with `run_in_background: true` and end the turn |
| `job-wait` | `job_output` with `wait: true` on a job still running | do other work, or say one sentence and end the turn |
| `busy-poll` | reading the same running job again within 30 s | same |
| `agent-wait` | `wait_agent` while no subagent is working | same; reply directly if nothing is running at all |

Shell tools are recognised by name: anything ending in `bash` or `shell`, including remote shells from MCP servers.

## What it lets through

- Commands with `run_in_background: true`.
- Short waits under 5 s, such as `sleep 2` after starting a server.
- Condition loops sleeping under 10 s per round, like the `until` pattern above.
- Heredocs only written to a file, and `sleep` that is just text (`grep 'sleep 60'`, `echo "sleep 60"`).
- Sleeps in background processes (`(sleep 30; kill $PID) &`, `nohup ... &`).
- **Subagents and active goal rounds**: ending their turn would end the delegation or start the next goal round immediately.
- `wait_agent` while a subagent (or grandchild) is running or has a running job, or whenever the tree cannot be read.
- Calls nested inside `run_code`.

## Configuration

Add an override row to the profile's `cordis.patch.yml` (e.g. `~/.dsh/profiles/web/cordis.patch.yml`); every field is optional:

```yaml
- id: sleep-guard
  config:
    fixedSleepMaxSec: 5
    loopSleepMaxSec: 10
    pollWindowSec: 30
    locale: auto        # zh / en / auto (follows LC_ALL, LC_MESSAGES, LANG, then the system)
    audit: true
    # auditPath: /some/where/sleep-guard.ndjson
    rules:
      busy-poll: true
      agent-wait: true
```

Uninstall with `dsh plugin --profile web remove dsh-sleep-guard`.

## Audit log

`~/.dsh/sleep-guard.ndjson` (or under `$DSH_HOME`), mode 600. It records event, rule, tool name, session id and call id, **never the command text**: `loaded` (with version), `blocked`, and `allowed` for `wait_agent` with the reason. `allowed` with `no-agents-service` means this DSH build does not expose the agent registry and `agent-wait` is not in effect.

## Suggested AGENTS.md rule

```markdown
- After starting a job with `run_in_background`, do other independent work, or tell the user in one sentence what is running, how long it should take and what comes next, then end your turn. DSH wakes you when the job finishes; ending the turn to wait is not a final answer. Do not block with `job_output` `wait: true` and do not poll with `sleep`.
- To wait for a condition inside one command, use a bounded loop: `timeout 90 bash -c 'until curl -fsS -m 2 <health-url> >/dev/null; do sleep 1; done' || <print recent logs>`.
```

## Compatibility

Tested on DSH 0.2.2-rc.5 (macOS) only. It relies on DSH internals: the `tools/pre-execute` hook and the `jobs`, `goals`, `agents` and `subagents` services. After upgrading DSH, check the audit log for `loaded` and `blocked` rows; `npm test` uses a fake context and cannot catch interface changes.

## Known limits

- Only `sleep`/`time.sleep` and the tools above. `ping -c 60`, `read -t` or `tail -f` without a timeout still get through: this is a guard rail, not a sandbox.
- Python code that really runs a `time.sleep(≥5)` outside a loop is denied.
- The root causes are in DSH itself (the background-job prompt, the `wait_agent` description, and the persistent bash hanging for 300 s on non-ASCII commands when `LANG` is unset). They have been reported upstream; once fixed, most of this plugin becomes unnecessary.

## License

MIT
