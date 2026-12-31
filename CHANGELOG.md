# Changelog

## 0.5.4

The first release since 0.1.1. It grew from a guard against idle waits into one against commands that hang.

- **Pi**: the same repository is now also an extension for Pi 1.12.0 (`pi/`), with the same rules.
- **Before a command runs**: refuses unlimited searches of huge directories, the same command again after a timeout, code inside `ssh`, `bash -c` or `python -c` that does not parse, and long scripts that never worked on a small input. Each refusal says what to do instead.
- **While it runs**: tells the agent about errors in the output, progress that would take far too long, a command past its estimate, wait loops whose condition does not hold, and long silence. On Pi, a command that never prints anything and uses no CPU is stopped after two reminders.
- **Estimates**: the agent is asked to state how long a slow command will take (`# est 90s`), and is left alone for the time it names.
- **Waiting on DSH**: fixed waits in background commands and on Windows machines are refused, and so are long commands piped into `tail`, once per session. A `sleep` in quotes that is only searched for, printed or replaced (`pgrep -f "sleep 30"`) is not a wait.
- **If making a suggestion fails**, the reminder or refusal still goes out, without it, and the error is put on record: in the audit log on DSH (`advice-failed`), in the session file on Pi (`guard-error`).
- **Language**: messages follow the language of the user's latest message, Chinese or English.
- Tested with DSH 0.4.0-rc.2 and Pi 1.12.0 on macOS.

## 0.1.1

- Fixed repeated `job_output` denials. A lone wait or rapid repeat read of the main session's running job can now return the current status and end the turn without consuming output. DSH resumes the agent on completion.
- Added `autoYield` (default `true`). Set it to `false` for native reads and waits if automatic wake-ups are disabled, `completionDelivery` is `quiet`, or `maxConsecutiveWakes` is set.

## 0.1.0 (2026-12-12)

First public release. Rules: `fixed-sleep`, `slow-poll`, `job-wait`, `busy-poll`, `agent-wait`; per-rule switches, thresholds, `zh`/`en` reasons, audit log under `$DSH_HOME`.
