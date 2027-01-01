# Rules, settings and the audit log

English | [中文](reference.zh.md) | [Back to the README](../README.en.md)

- [Rules](#rules)
- [Estimates](#estimates)
- [DSH settings](#dsh-settings)
- [Automatic wake-ups](#automatic-wake-ups)
- [Pi settings](#pi-settings)
- [Audit log](#audit-log)
- [Suggested AGENTS.md rules](#suggested-agentsmd-rules)
- [Compatibility](#compatibility)
- [Running the tests](#running-the-tests)

## Rules

DSH and Pi run the same rule code. The table says which rules exist on one side only. Each rule can be turned off by itself.

### Refused before the command runs

| Rule | Trigger | Where |
|---|---|---|
| `wide-search` | `find`, `grep -r`, `rg`, `du` or `ls -R` over a huge directory (`/`, `~`, `/home`, `/data` ...) with no depth or time limit, also inside `ssh` | Both |
| `rerun` | The same command while it still runs, or unchanged within an hour of a timeout. Passes once a file was changed | Both |
| `inner-syntax` | Code given to `ssh`, `bash -c`, `python -c` or a heredoc has a syntax error. It is only parsed, never run | Both |
| `trial-args` | A command expected to take 2 minutes or more has another option value than the small run that worked. Amounts, files and worker counts are not compared | Both |
| `self-match` | `pgrep -f NAME` in a loop given to `ssh` or `docker exec` matches itself, so the loop never ends | Both |
| `loop-again` | A wait loop ran to its own limit, and the next one waits for the same thing with no look in between | Both |
| `wait-path` (off by default) | Waiting for a file that does not exist, mostly a wrong name | Both |
| `trial` | A script the model expects to take 2 minutes or more, before any small run has worked | DSH |
| `fixed-sleep` | A fixed `sleep` of 5 seconds or more outside a loop, Python's `time.sleep` included; on Windows `ping -n`, `timeout /t` and `Start-Sleep` from 30 seconds | DSH; on Pi only the Windows forms |
| `slow-poll` | A foreground loop that sleeps 10 seconds or more per round | DSH |
| `background-sleep` | A fixed `sleep` of 30 seconds or more outside a loop in a background command, `time.sleep` excluded | DSH |
| `hidden-output` | A background command, or one with a `timeout` of 120 seconds or more, piped into `\| tail`. Refused once per session | DSH |
| `agent-wait` | `wait_agent` with no working subagent, background job or pending input | DSH |

`inner-syntax`, `trial-args`, `self-match`, `loop-again` and `wait-path` refuse a command once. The same command again goes through.

Pi has a few more checks that cannot be turned off one by one: `bash` syntax errors, missing input files, and the same command again within two minutes of a failure. Commands expected to take 10 minutes or more and batch jobs also need a small `sample` first; the same command is sent back for that once at most.

### Reminders while it runs

The plugin only reads the output. Each reminder ends with two or three things to check or change.

| Rule | Trigger |
|---|---|
| `early-error` | A clear error, then 5 seconds without output or an exit; or the same error 3 times after 15 seconds; or at least 5 failed items that make up four fifths of the output |
| `slow-progress` | After 15 seconds, a `done/total` counter needs 30 more minutes or more |
| `overtime` | Twice the estimate and at least 15 seconds past it. Without an estimate, on DSH after 90 seconds if the last 45 were silent, 150 for copies, downloads and programs started by nix (`nix run`, `nix develop -c`), never for builds and tests, `nix build` and the like included; for Pi see below |
| `loop-check` | A wait loop has run for 90 seconds and its condition does not hold. Loops limited to about two minutes are left alone |
| `stalled` | Still no output 75 seconds after a reminder to which the model named no time; or 10 minutes without new output |

- At most 4 reminders per job. When the model answers "about N more minutes", nothing is said before then, except for a new error or ten silent minutes.
- Servers and tunnels started with `run_in_background` are not reported for running long or being silent.
- On DSH the plugin never stops a command. An idle model is woken; a wait for that command ends early while the command goes on.
- On Pi a command without `timeout` is handed back after 90 seconds (60 without any output) and goes on as `job-1` and so on. One that never prints anything, uses no CPU and was reminded about twice is stopped; builds, tests, downloads and nix commands that build or run something are not.

### Advice added to a result

| Rule | Trigger |
|---|---|
| `long-run` | The model expects 10 minutes or more: check the units and tell the user first |
| `follow` | A task was left in the background over `ssh`: adds a command that follows its log. Needs GNU `tail` over there |
| `nested` (off by default) | Two or more layers of quotes and a quoting error in the output: shows the script-file form |

### Ending idle waits (DSH)

When the model calls `job_output` alone and the job is still running with nothing new, the plugin returns the job's status and ends the turn. The job goes on, and DSH wakes the model when it ends.

| Rule | Trigger |
|---|---|
| `job-wait` | `job_output` with `wait: true`. With unread output, one look of at most 20 seconds per turn |
| `busy-poll` | The same job read again within 30 seconds |

### What is left alone

- Short waits: a `sleep` under 5 seconds, or a single one of up to 10 seconds followed by a look at the result.
- Loops that end on a condition and sleep less than 10 seconds per round.
- A `sleep` in a background process, such as `(sleep 30; kill $PID) &`.
- A `sleep` that is only text, such as `grep 'sleep 60'` or `pgrep -f "sleep 30"`.
- Searches limited to 6 levels or by their own `timeout` of up to 60 seconds, searches in containers, and text searches limited to a file type.
- On DSH, waits of subagents, `job_output` and `wait_agent` during an active goal, and calls nested in `run_code`.

Waits such as `ping -c 60`, `read -t` or `tail -f` without a limit are not refused. This is a guard rail, not a sandbox.

## Estimates

The model can put `# est 90s` on the first line of a command, and the plugin times its reminders by it. With a reason, the command also passes checks such as `wide-search`, `rerun` and `trial`:

```bash
# est 300s because the index does not have this file
```

`# estimate: 30s`, `# ETA 5m`, `# should take about 2 minutes` and the Chinese form `# 预计 30 秒，因为 …` are read as well.

A reason does not get past the `sleep` rules on DSH. After a timeout the estimate must also be longer than the last run.

Two sentences in the system prompt ask the model for estimates and tell it not to search huge directories. On DSH, `guide: false` removes them.

## DSH settings

In the profile's `cordis.patch.yml`, for example `~/.dsh/profiles/web/cordis.patch.yml`. Restart DSH after a change. Every field is optional; these are the defaults:

```yaml
- id: sleep-guard
  config:
    autoYield: true           # end idle waits, see "Automatic wake-ups"
    fixedSleepMaxSec: 5       # refuse a sleep outside a loop from this many seconds
    shortSleepSec: 10         # a single pause up to this long, followed by a look, passes
    loopSleepMaxSec: 10       # refuse a loop that sleeps this long per round
    backgroundSleepMaxSec: 30 # refuse a fixed sleep in a background command from here
    windowsSleepMaxSec: 30    # refuse a fixed wait on Windows from here
    hiddenOutputMinSec: 120   # check `| tail` when the command's own timeout is at least this
    lookSec: 20               # longest job_output wait while there is unread output
    pollWindowSec: 30         # reading the same job again within this time is polling
    earlyCheckSec: 15         # check progress and repeated errors after this long
    errorQuietSec: 5          # report an error after this much silence
    errorRepeat: 3            # or once it has come back this often
    failedItems: 5            # look at the share of failed items from this many on
    etaMaxMin: 30             # report progress that needs more minutes than this
    stallMin: 10              # report this many minutes without new output
    againSec: 75              # remind again if still silent and no time was named
    lateSec: 15               # remind this far past the time named (or a fifth of it, if more)
    maxTold: 4                # most reminders for one job
    overFactor: 2             # remind at this many times the estimate
    overMinSec: 15            # and at least this far past it
    unstatedSec: 90           # without an estimate: remind after this long
    unstatedQuietSec: 45      # if there was no output for this long
    transferSec: 150          # the same for copies and downloads
    loopCheckSec: 90          # remind about a wait loop after this long
    trialMinSec: 120          # scripts expected to take this long need a small run first
    longSec: 600              # ask to check units from this estimate on
    longNoticeSec: 15         # and do so this long after the start
    rerunWindowSec: 3600      # no unchanged rerun within this time after a timeout
    searchTimeoutSec: 60      # a search with its own timeout up to this passes
    searchDepth: 6            # so does one limited to this depth
    bigDirs: []               # more directories to treat as huge
    guide: true               # ask for estimates in the system prompt
    locale: auto              # zh, en or auto (the language of your latest message)
    audit: true               # write the audit log
    # auditPath: /some/where/sleep-guard.ndjson
    rules:                    # set a rule to false to turn it off
      fixed-sleep: true
      slow-poll: true
      background-sleep: true
      hidden-output: true
      agent-wait: true
      job-wait: true
      busy-poll: true
      wide-search: true
      rerun: true
      inner-syntax: true
      trial: true
      trial-args: true
      self-match: true
      loop-again: true
      wait-path: false
      early-error: true
      slow-progress: true
      overtime: true
      loop-check: true
      stalled: true
      long-run: true
      follow: true
      nested: false
```

With `locale: auto`, messages are in Chinese after a Chinese message and in English after any other. A message that does not say ("ok", a path) changes nothing. The two sentences in the system prompt stay in the language of the first message, so that the request cache survives.

## Automatic wake-ups

`autoYield: true` needs DSH to wake the model when a background job ends. That is the default: `tool-jobs` has `completionDelivery: wakeup` and no `maxConsecutiveWakes`.

If you changed it to `quiet` or limited consecutive wake-ups, set `autoYield: false`. Otherwise you may have to send a message by hand before the session goes on.

## Pi settings

In `~/.pi/agent/sleep-guard.json`, or in `PI_CODING_AGENT_DIR` if you set it. Read when a session starts.

```json
{ "locale": "auto", "rules": { "nested": true, "long-run": false }, "hideSecrets": false }
```

- `locale`: as above.
- `rules`: any rule from the tables that applies to Pi. `trial` is always off there, because of `sample`.
- `hideSecrets`: `true` replaces output that looks like passwords or keys with `[hidden]`. It works by line and also hits ordinary code such as `token = …`.

`guard-job wait job-1` waits for a result and `guard-job stop job-1` stops a command. The model writes them in the `bash` tool; you do not need them.

## Audit log

DSH only. `~/.dsh/sleep-guard.ndjson`, or under `DSH_HOME`, mode 600. It records the time, event, rule, tool name and various IDs, **never the command text**.

| Event | Meaning |
|---|---|
| `loaded` | The plugin is active. `watching: false` means this DSH version lacks an interface: no reminders, the other rules still work |
| `blocked` | A call was refused |
| `noticed` | The model was reminded. `delivery` is `woken`, `released` (a wait ended) or `injected` (sent with the next step) |
| `advised` | Advice was added to a result |
| `advice-failed` | Making suggestions failed; the reminder or refusal went out without them. `error` is the message |
| `yielded` | `job_output` returned the status and ended the turn |
| `allowed` | `wait_agent` went through; `why` says why. `no-agents-service` means the agent list is not available and `agent-wait` is inactive |

Refusals per rule:

```bash
grep '"blocked"' ~/.dsh/sleep-guard.ndjson | grep -o '"rule":"[a-z-]*"' | sort | uniq -c
```

## Suggested AGENTS.md rules

Optional, for DSH:

```markdown
- After starting a job with `run_in_background`, do independent work first. If none remains, briefly report progress and end your turn until the completion notice arrives. Do not read repeatedly or poll with `sleep`. Collect all relevant results before the final answer.
- To wait for a condition inside one command, use a bounded loop: `timeout 90 bash -c 'until curl -fsS -m 2 <health-url> >/dev/null; do sleep 1; done' || <print recent logs>`.
```

## Compatibility

0.5.5 was tested on macOS with DSH 0.4.0-rc.2 and Pi 1.12.0, and in Linux containers (Debian 12, `nixos/nix`) with Pi 1.12.0.

The plugin uses DSH internals: `tools/pre-execute`, `tools/execute`, `tools/post-execute`, `exec.concludeTurn()` and the `jobs`, `goals`, `agents` and `subagents` services. It also wraps `jobs.wait()`, because DSH has no public way to end a wait early, and restores it when unloaded. After a DSH upgrade, look at the audit log and check with a short background job that its end resumes the session.

## Running the tests

```bash
npm test
```

Tests that need a real DSH are skipped by default. To include them, name the directory of the installed DSH package:

```bash
DSH_RUNTIME_DIR=/path/to/@deepseek-ai/dsh npm test
```
