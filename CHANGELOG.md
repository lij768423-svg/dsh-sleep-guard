# Changelog

## 0.5.5

- **Pi on NixOS and other systems without `/bin/bash` or `/bin/ps`**: both are now looked up on `PATH` if the usual path does not exist; before, no command ran at all without `/bin/bash`. Where the usual path exists, as on macOS, nothing changes. Without any bash the error says so.
- Pi: if `ps` is missing or does not know the options (busybox), the processor time counts as unknown, and no command is stopped because of it.
- **nix**: building and fetching with `nix build`, `nix-build`, `nixos-rebuild switch`, `darwin-rebuild`, `home-manager switch`, `nix flake check`, `nix-env -i`, `nix profile install`, `nix-store -r`, and `nix develop`, `nix shell` or `nix-shell` without a command, now counts as a build: on DSH no reminder after 90 seconds, on Pi never stopped automatically and never called "not working".
- A program that nix runs (`nix run`, `nix develop -c`, `nix shell -c`, `nix-shell --run`) may hang like any other, but the process of nix is also idle while its daemon prepares the environment. So on DSH it is reported once, after 150 seconds, and on Pi it is never stopped automatically. If the program is itself a build (`nix develop -c make`), it counts as one.
- Reminders for nix say how to look at the builders of `nix-daemon` and to use `-L`, instead of asking whether the command uses CPU.
- `make` without arguments and `bazel build` count as builds too.
- Tested with DSH 0.4.0-rc.2 and Pi 1.12.0 on macOS, and with Pi 1.12.0 in Linux containers: Debian 12 and the official `nixos/nix` image (Nix 2.36.1). Not tested on a full NixOS system; DSH not tested on Linux.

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
