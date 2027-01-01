# Command guard for Pi

English | [中文](README.zh.md)

Keeps [Pi](https://pi.dev) from getting stuck on commands. It replaces the `bash` tool and does nothing else: no permissions, no file rules, no other tools.

## Install

Needs Pi 1.12.0 and bash: `/bin/bash`, or the one on `PATH` if that does not exist, as on NixOS. Tested on macOS and in Linux containers (Debian 12 and the official `nixos/nix` image), not on a full NixOS system:

```bash
pi install git:github.com/lij768423-svg/dsh-sleep-guard    # add @<tag> to pin a version
pi install ./dsh-sleep-guard                                # from a checkout
pi -e ./dsh-sleep-guard                                     # try it once
pi remove git:github.com/lij768423-svg/dsh-sleep-guard
```

Do not load it together with another extension that replaces `bash`.

## What it does

- **Before a command runs**: syntax errors, missing input files, searches over a whole disk, the same command again after a timeout, code inside `ssh`/`bash -c`/`python -c` that does not parse, and fixed waits (only as written for Windows) are refused with a better command. `# est 300s because <reason>` as the first line gets past the advice.
- **While it runs**: a command without `timeout` is handed back after 90 seconds (60 without any output, at once after an error, twice the estimate if there is one) and keeps running as `job-1`. The model gets the likely causes and what to check.
- **`guard-job wait job-1`** waits for it, **`guard-job stop job-1`** stops it. They are commands for the same `bash` tool.
- **When it ends**, its exit code and last lines are sent into the conversation and start a new turn. The model does not have to wait or poll.
- **Reminders** come again when the output shows an error, or when the time the model named ("about 4 more minutes") has passed. A command that never printed anything, uses no CPU and was reminded about twice is stopped; builds, tests, downloads and nix commands that build or run something are not.
- **Samples**: commands expected to take 10 minutes or more and batch jobs need a small `sample` first. The same command is sent back for it once at most.
- Output is limited as in Pi's own `bash`: the last 2,000 lines or 50 KB. All of it is then saved to a file, and the model gets the path.
- `!command` typed by the user is left to Pi.

## Settings

`~/.pi/agent/sleep-guard.json` (or in `PI_CODING_AGENT_DIR`), read when a session starts:

```json
{ "locale": "auto", "rules": { "nested": true, "long-run": false }, "hideSecrets": false }
```

- `locale`: `auto` speaks the language of your latest message, Chinese for Chinese and English for everything else. A message that does not say ("ok", a path) changes nothing. `zh` or `en` fixes it. The standing advice in the system prompt stays in the language of the first message, so that the request cache survives.
- `rules`: switches one rule on or off. The names are in the [main README](../README.en.md); `trial` is always off here, because of the samples.
- `hideSecrets` (off by default): `true` replaces output that looks like passwords or keys with `[hidden]`. It works by line and also hits ordinary code such as `token = …`.
