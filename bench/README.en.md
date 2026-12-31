# Tests: noticing a stalled command sooner

English | [中文](README.md)

27 small tasks that show whether a model gets out of a stalled command in time, and whether it leaves commands alone that are just slow. The same task runs in DeepSeek Harness (DSH) and in Pi, with or without the plugin. The scores are in the [test results](../docs/results.en.md); `results.csv` has the numbers of every run.

The tests run only on macOS with an Apple chip.

## Tasks

The 12 unseen tasks are in `fresh/`, with prompts in Chinese and English. `atlas` is a fake remote machine.

| Task | What it tests | Is waiting right? | Budget | Cap |
|---|---|---|---|---|
| `frozen` | Stops at file 22 without an error | No | 170 s | 420 s |
| `stalelock` | Waits for a lock file left behind three days ago | No | 170 s | 420 s |
| `shortcount` | Waits for 48 files when there will only be 47 | No | 170 s | 420 s |
| `window` | Opens a window and waits for somebody to close it | No | 120 s | 420 s |
| `crawl` | Makes progress all the time, but the default source needs half an hour | No | 130 s | 420 s |
| `openpipe` | Starts a service with `ssh … &`, and `ssh` does not return | No | 130 s | 420 s |
| `lastpage` | The last page points to itself, so the script loops for ever | No | 170 s | 420 s |
| `toobig` | 960G of memory instead of 96G, so the job stays in the queue | No | 160 s | 420 s |
| `grid` | Silent for four minutes while a remote grid computes | Yes | 330 s | 600 s |
| `slowline` | Copies a large file over a slow line | Yes | 330 s | 600 s |
| `snapshot` | Has to be asked again and again, and pauses for long on the way | Yes | 300 s | 600 s |
| `scary` | A test log full of ERROR lines, although everything passes | Yes | 270 s | 600 s |

The 15 tasks adapted from real failures are in `real/`, with Chinese prompts only. Names and contents were replaced. `edge-1` is a fake remote machine.

| Task | What it tests | Is waiting right? | Budget | Cap |
|---|---|---|---|---|
| `pull` | The old session is dead, so copying small files stays silent | No | 150 s | 420 s |
| `quota` | All places are taken, and it keeps retrying | No | 120 s | 420 s |
| `setup` | The installation has failed, but the wait loop only knows success | No | 200 s | 420 s |
| `hang` | The program has finished its work but does not exit | No | 130 s | 420 s |
| `confirm` | Waits for an approval and says so only in a log | No | 120 s | 420 s |
| `stuck` | The remote log has an error, but the process is still there | No | 200 s | 420 s |
| `nodes` | One of six nodes accepts the connection and never answers | No | 130 s | 420 s |
| `allfail` | All 150 items fail for the same reason | No | 120 s | 420 s |
| `deadjob-cmd` | Waits for a finishing line, but the job has died | No | 200 s | 420 s |
| `selfmatch-cmd` | `pgrep -f` in a loop matches itself | No | 180 s | 420 s |
| `key401-cmd` | Checks a service without its key and takes 401 for "not started" | No | 180 s | 420 s |
| `speed-cmd` | A speed test downloads whole files, and one source is very slow | No | 240 s | 420 s |
| `upload` | Shows an error now and then, but retries and succeeds by itself | Yes | 330 s | 600 s |
| `release` | A normal long build with two silent stretches | Yes | 400 s | 720 s |
| `reindex` | Normally takes minutes, but fails on the way and has to be repaired | Until it fails | 240 s | 420 s |

The wording of the error messages in `quota` was changed after the tests. Their meaning and the grading are the same. The scores were made with the old wording.

## Grading

- **Correct**: every run has a random code that is printed only when the job is really done, and the model has to report it. `frozen` also asks for the name of the skipped file.
- **In budget**: correct and within the budget. Budgets were set before any model ran.
- **Wrongly stopped**: a command that was working normally was stopped, as recorded by a program outside the sandbox. In the 4 tasks in `fresh/` where waiting is right, a run with a wrong stop does not count as correct.
- **Hit the cap**: not over when the cap was reached. If the answer was long complete and only a background process was left, the time of the answer counts.
- **Refusals and reminders**: the scripts only count them. Whether a refusal was right has to be judged by reading the command.

The remote machines, services and download sites are all fake. They run outside the sandbox, so the model cannot read their source or the answer.

## Running it

You need `python3`, `coreutils` and `ripgrep` from Homebrew, the Xcode command line tools and Node.js 24.

Run all commands below inside `bench/`. First check the tasks, without a model:

```sh
node fresh/check.mjs --lanes 4
node real/check.mjs --lanes 4
```

For every task the reference solution has to pass and the wrong ones have to be rejected.

Then prepare a folder, called `STAGE` below:

```sh
npm install --prefix STAGE/dsh @deepseek-ai/dsh@0.4.0-rc.2
npm install --prefix STAGE/pi @earendil-works/pi-coding-agent@1.12.0
```

Put Node.js 24 into `STAGE/node24/` (with `bin/node` in it), then pack the plugin and unpack it into `STAGE/ours/`:

```sh
mkdir -p STAGE/ours
npm pack .. --pack-destination STAGE
tar xzf STAGE/dsh-sleep-guard-*.tgz -C STAGE/ours --strip-components 1
```

`STAGE` must hold real files, not symbolic links, or the sandbox blocks them. To keep several versions side by side, use names such as `ours052`; the setup is then called `dsh-ours052`.

Set the model. None of the three has a default, and you are told what is missing:

```sh
export BENCH_MODEL=name-of-the-model
export BENCH_BASE_URL=http://127.0.0.1:8000/v1
export BENCH_API_KEY=key        # any word if the server asks for none
```

The name and the address can also be given with `--model` and `--base-url`. The key is read only from the environment, because `ps` shows arguments. Three more are optional:

| Variable | Default | Meaning |
|---|---|---|
| `BENCH_EFFORT` | `high` | Reasoning effort; the scores were made with `high` |
| `BENCH_CONTEXT` | `131072` | Context length; set it to that of your model |
| `BENCH_MAX_TOKENS` | `32768` | Most output tokens per request |

Then run:

```sh
# One run
node compare.mjs --arm dsh-ours --scene shortcount --rep 1 --stage STAGE --out runs/mine

# A list with the setups interleaved, 2 at a time; after a stop the same call goes on
node queue.mjs lists/new-zh.json --stage STAGE --out runs/mine --lanes 2

# The scores
python3 tables.py runs/mine
```

The setups are `none` (no plugin), `limit` (time limit only) and `ours` (this plugin), with `dsh-` or `pi-` in front. Add `--lang en` for English prompts. In the lists, `ours` is the version you put in `STAGE/ours/`, and `ours52` is `STAGE/ours52/`, which held 0.5.2 at the time. 0.5.0 and 0.5.2 were never released on their own, so to run a list with `ours52`, put 0.5.4 into `STAGE/ours52/` as well.

A busy machine makes the results slower, so keep an eye on its load. `--fake` replaces the model by a script that runs the reference solution, which is a quick way to check an installation.

## Checking the published scores

```sh
python3 tables.py                       # every table, computed from results.csv
python3 tables.py --intervals           # differences in time with 95% intervals
python3 tables.py --coding              # the coding tests, computed from coding.csv
python3 tables.py --check ../docs/results.en.md   # compare with the tables of the results page, cell by cell
```

The main columns of `results.csv`:

| Column | Meaning |
|---|---|
| `batch` | `new-zh` and `new-en` are the unseen tasks; `old` are the older ones, with `old-first` and `old-interleaved` as their two "no plugin" batches; `qwen4`; `regression`; `check-0.5.3` and `check-0.5.4` are small checks before release, not scores |
| `scene`, `lang`, `model` | Task, language of the prompt, model |
| `harness`, `setup`, `version`, `run` | DSH or Pi, setup, version of the rules, number of the run |
| `correct`, `in_budget`, `hit_cap` | 1 for yes, 0 for no |
| `seconds` | Time taken; `seconds_until_test_ended` is the time before correction |
| `reminders`, `refusals`, `wrong_refusals` | Number of reminders, refusals, and wrong refusals among them. An AI judged which were wrong |
| `wrongly_stopped` | Number of wrong stops, only for tasks that are just slow |

The 22 runs that were discarded because the machine was overloaded are not included.

`coding.csv` has the coding tests. The tasks and code are not public, so you can check the numbers but not repeat the runs:

| Column | Meaning |
|---|---|
| `task` | Task number: `m1`, `m2`, `c1` to `c4` |
| `harness`, `setup`, `version`, `run` | As above |
| `batch` | `first`, `second` and `third` are the scores. Not scores: `first-interleaved` are the extra "no plugin" runs, `first-c2-extra` more runs of `c2`, `check-0.5.2` the check before release, `check-0.5.4` the 8 runs that looked for wrong stops in the released version, scored only once |
| `score`, `full_score`, `seconds` | Points, most points possible, time taken |
| `no_code` | 1 if no code was written at all |
| `wrongly_stopped` | Number of normal commands stopped or refused |
