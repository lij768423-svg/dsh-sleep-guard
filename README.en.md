# dsh-sleep-guard

English | [中文](README.md)

This plugin helps a model notice in time that a command it wrote is wrong. Without it, a program waits for input and the model waits with it. A wrong argument turns seconds into hours and nobody notices. A background job failed long ago while the model still runs `sleep`. The plugin tells the model to look when a command hangs, and refuses commands that would clearly wait for nothing.

It does not make the model smarter: how good the code is still depends on the model.

It works with [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) and [Pi](https://pi.dev).

Say the model runs `python3 export.py --delay 50`, and after a while there is still no output.

- **Without the plugin**, the model keeps waiting until the command times out or you step in.
- **With it**, the model gets a reminder like this, looks for the cause, and stops and fixes the command if it is wrong:

  ```text
  Has run 2 min and is not done. No output at all so far.
  See whether it uses CPU or its files change. What to check and change:
  1. Check the unit and size of --delay 50: grep -n "add_argument\|argv" export.py
  2. See what it waits for: grep -n "sleep\|input(\|timeout\|while" export.py
  …
  ```

What changes once it is installed:

- **Before a command runs**: searches of a whole disk, the same command again after a timeout, and code inside `ssh` or `bash -c` that does not parse are refused, with a better command to use. On DSH, fixed waits such as `sleep 60` are refused too.
- **While it runs**: the model is told about errors in the output, progress that is far too slow, a command well past its estimate, and long silence.
- **When it ends**: the result wakes the model, so it does not have to wait or poll. DSH can already do this and the plugin gets the model to use it; on Pi the plugin adds it.

In our tests, agents with the plugin got unstuck sooner and finished more tasks in time. Coding scores did not visibly improve, and fell below the mark we had set in two batches on DSH and one on Pi. See the [test results](docs/results.en.md) for the method and the numbers.

## Install

Tested on macOS with DSH 0.4.0-rc.2 and Pi 1.12.0. Pi 1.12.0 was also tested in Linux containers: Debian 12 and the official `nixos/nix` image. Other versions and systems are untested.

### DSH

```bash
dsh plugin --profile web add github:lij768423-svg/dsh-sleep-guard
```

- **Check that it works**: restart `dsh web`, then run this. A line with `"event":"loaded"` means it is active. If you set `DSH_HOME`, the file is in that directory.

  ```bash
  grep '"loaded"' ~/.dsh/sleep-guard.ndjson | tail -n 1
  ```

- **Uninstall**: run this, then restart `dsh web`.

  ```bash
  dsh plugin --profile web remove dsh-sleep-guard
  ```

If you turned off or limited automatic wake-ups for background jobs, read [Automatic wake-ups](docs/reference.en.md#automatic-wake-ups) first.

### Pi

```bash
pi install git:github.com/lij768423-svg/dsh-sleep-guard
```

- **Check that it works**: `pi list` shows it. In a new session, ask the model to run `find / -name nginx.conf`; you should see "blocked this; the command did not run".
- **Uninstall**: run this, then start a new session.

  ```bash
  pi remove git:github.com/lij768423-svg/dsh-sleep-guard
  ```

It replaces Pi's own `bash` tool. Do not combine it with another extension that does the same. More in [pi/README.md](pi/README.md).

## When it refuses the wrong command

It works by rules, so it will sometimes refuse a command that was fine.

- **Let one command through**: give a reason on its first line, for example `# est 300s because the index does not have this file`. This works for checks such as huge searches and reruns, not for the `sleep` rules on DSH.
- **Turn a rule off**: find its name, set it to `false`, then restart DSH or start a new Pi session. On DSH, `grep '"blocked"' ~/.dsh/sleep-guard.ndjson | tail -n 1` shows the rule of the latest refusal. On Pi, look it up by what happened in the [rule table](docs/reference.en.md#rules).

For DSH, in `~/.dsh/profiles/web/cordis.patch.yml`:

```yaml
- id: sleep-guard
  config:
    rules:
      fixed-sleep: false
```

For Pi, in `~/.pi/agent/sleep-guard.json`:

```json
{ "rules": { "wide-search": false } }
```

Please report wrong refusals as an [issue](https://github.com/lij768423-svg/dsh-sleep-guard/issues), with anything private removed from the command.

## Known limits

- **With models of about 9B, do not install it on DSH for now, and use it with care on Pi.** They often take a normal slow command for a stalled one and stop it, see the [test results](docs/results.en.md#37-models-of-about-9b-rules-054).
- A normal but slow command is sometimes reported twice.
- A program that hangs without an error is caught late, only when a time rule applies.
- On DSH, a very slow download that keeps printing may not be reported.
- On DSH, a fixed wait of 5 seconds or more is generally refused, and now and then this hits a normal test command. If that is too strict, raise `fixedSleepMaxSec`, see the [settings](docs/reference.en.md#dsh-settings).
- A program started by nix (`nix run`, `nix develop -c`) is not stopped automatically on Pi even if it really hangs, only reported.
- The plugin can only remind. The model may not act on it.
- Remote waits inside your own shell functions or scripts may get through.
- On Pi, Python output piped into `head`, `grep -q` or `sed 1q` can still be reported with a wrong exit code.
- On Linux only Pi was tested, and only in containers, not on a full NixOS system. DSH was not tested on Linux.
- Pi's terminal interface has not been tested.

## More

- [All rules, settings and the audit log](docs/reference.en.md)
- [Test results](docs/results.en.md)
- [Changelog](CHANGELOG.md)

## Friendly links

- [LINUX DO](https://linux.do/): a Chinese tech community

## License

[MIT](LICENSE)
