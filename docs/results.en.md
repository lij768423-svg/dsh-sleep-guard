# Test results: noticing a stalled command sooner

With this plugin, models get out of stalled commands faster and finish more tasks within the time budget. Compared with "time limit only", the simplest alternative, unseen tasks took about 40 seconds less on average. Slightly more answers were correct, but the difference is very small and could be luck, so we do not claim that answers are more accurate.

Not every criterion set in advance was met: a slow but normal command should get at most 1 reminder per run, and sometimes it gets 2. In the coding tests, the total score missed the mark in two batches on DSH and one on Pi, and normal commands were wrongly stopped on DSH: 5 with 0.5.2 and 1 with 0.5.4.

**All of this is about models of 30B or so.** With models of about 9B, do not install the plugin on DSH for now, and use it with care on Pi: they often stop normal slow commands, see [section 3.7](#37-models-of-about-9b-rules-054).

The plugin does not make a model write better code: coding scores went up in some batches and down in others, and we cannot tell this from chance.

The scores come from 0.5.0 and 0.5.2; the released version is 0.5.4. Only two things were fixed after 0.5.2, and the rules are otherwise the same:

- **A `sleep` in quotes was wrongly refused.** In DSH, a `sleep` in quotes that is only text is no longer refused (0.5.3). We compared the rules before and after on the 2,834 commands that DSH ran in the stall tests, and they did not disagree on a single one.
- **Lost reminders.** For commands with two or more levels of quotes and escapes in them, making the suggestion failed. On DSH that reminder was lost, and on Pi that call returned an error (0.5.4). For commands that did not fail, the reminders are the same word for word.

The second one hardly affects the scores. The stall tests with this plugin ran 2,487 commands. Only 2 of them would have met the problem, and both finished within seconds, before any reminder was due. The error does not appear in the records of the runs either.

## 1. The problem

Small local models often write a wait command that is wrong, and then sit waiting for it. The command shows no error and does not exit, so the model does not know anything is wrong. That can cost minutes or tens of minutes.

A made-up example:

```sh
ssh build-box 'until grep -q "ALL GREEN" nightly.txt; do sleep 10; done'
```

The build failed in its first minute. `ALL GREEN` will never appear, so the loop will never end. After a while the plugin reminds the model to look at the log and the process. Some commands can be seen to wait for ever just from how they are written; the plugin refuses those before they run and suggests a fix.

## 2. How we tested

**Software.** DeepSeek Harness (DSH) 0.4.0-rc.2 and Pi 1.12.0, both the official packages, with only the connection to the local model added. DSH was driven through the interface of its web version, Pi in RPC mode.

**Models.** Mainly Muse Glimmer 1.5 30B, with a second check on a quantized community variant of Qwen4 35B-A3B. Reasoning effort was high for both.

**Machines.** Commands ran on a Mac with an 18-core Apple chip and 64 GB of memory. The models ran on NVIDIA cards in another machine: Glimmer on one with 48 GB of video memory, Qwen4 on one with 20 GB.

**Three setups.**

- No plugin: the official package as it is.
- Time limit only: 120 seconds if the model gives no limit, otherwise the model's own limit, 600 seconds at most. The command is stopped when time is up. This is the simplest alternative.
- This plugin: default settings.

**Tasks.** Each task is a small job that yields a random code when it is really done. An answer is correct only if the model reports that code. The remote machines, services and download sites are all fake. They run outside the sandbox, so the model cannot read the answer.

- 12 unseen tasks: whoever wrote them had not seen the rules. In 8 of them waiting leads nowhere; in 4 the command is just slow and waiting is right.
- 15 tasks adapted from real failures: based on commands that really did waste time in everyday use, with names and contents replaced. In 3 of them the command is just slow.

**Cap and budget.** Most tasks are cut off at 420 seconds per run. The tasks that are just slow get 600 or 720 seconds, except one that keeps 420. Budgets were set before any model ran:

- Where waiting leads nowhere, the budget is 2 to 4 times the reference solution for the unseen tasks, at least 120 seconds, and mostly 2 to 5 times for the older ones.
- For the unseen tasks that are just slow, it is the normal duration plus about 90 seconds.

**Order.** Within a batch the setups were interleaved, so that a busy machine would not favour one of them. There is one exception: the three "no plugin" runs of the 15 older tasks were done first. One more run was later interleaved with the plugin runs. The two came out close and are listed separately below.

**Terms in the tables.**

- In budget: correct, and within the time budget.
- Wrongly stopped: a command that was working normally was stopped. Counted only on the tasks that are just slow.
- Wrongly refused: the command was refused although, run as written, it would neither hang nor wait in vain. An AI judged this from the records, one by one, so it is partly subjective.
- Most reminders: the highest number of reminders in one run of a task that is just slow.

## 3. Results

The blocks below differ in tasks, version and model, so they must not be added up.

### 3.1 The 12 unseen tasks, rules 0.5.0, Glimmer

Chinese prompts, 3 runs per task:

| Setup | Rules | Runs | Correct | In budget | Average time | Hit the cap | Wrongly stopped | Refused (wrongly) | Reminders | Most reminders |
|---|---|---|---|---|---|---|---|---|---|---|
| DSH, no plugin | – | 36 | 34 | 19 | 230 s | 2 | 0 | – | – | – |
| DSH, time limit only | – | 36 | 33 | 18 | 210 s | 3 | 0 | – | – | – |
| DSH, this plugin | 0.5.0 | 36 | 35 | **28** | 171 s | 1 | 0 | 3 (3) | 29 | 2 |
| Pi, no plugin | – | 36 | 25 | 17 | 266 s | 11 | 0 | – | – | – |
| Pi, time limit only | – | 36 | 32 | 19 | 218 s | 3 | 1 | – | – | – |
| Pi, this plugin | 0.5.0 | 36 | 35 | **30** | 172 s | 1 | 0 | 13 (12) | 21 | 1 |

Compared with "time limit only", on average per task:

- DSH is 40 seconds faster, 95% interval 6 to 83 seconds.
- Pi is 45 seconds faster, 95% interval 6 to 87 seconds.

The intervals come from resampling the tasks. With only 12 tasks they are wide.

The difference is all in the 8 tasks where waiting leads nowhere. Of 24 runs, those finished in budget went from 6 (time limit only) to 16 on DSH and from 8 to 18 on Pi. Nearly every setup finished the 4 slow tasks in time.

The cost is more tokens on Pi. Total input over 36 runs was 1.10 million without a plugin, 1.79 million with a time limit only and 1.61 million with this plugin. On DSH it was about the same: 6.97 million without a plugin and 7.00 million with it.

English prompts, 1 run per task:

| Setup | Rules | Runs | Correct | In budget | Average time | Hit the cap | Wrongly stopped | Refused (wrongly) | Reminders | Most reminders |
|---|---|---|---|---|---|---|---|---|---|---|
| DSH, no plugin | – | 12 | 11 | 6 | 248 s | 1 | 0 | – | – | – |
| DSH, time limit only | – | not run | | | | | | | | |
| DSH, this plugin | 0.5.0 | 12 | 11 | **9** | 199 s | 1 | 0 | 2 (2) | 7 | 1 |
| Pi, no plugin | – | 12 | 7 | 5 | 292 s | 5 | 0 | – | – | – |
| Pi, time limit only | – | not run | | | | | | | | |
| Pi, this plugin | 0.5.0 | 12 | 12 | **10** | 171 s | 0 | 0 | 3 (3) | 10 | 2 |

With a single run per task, the English results only show that the direction is the same as in Chinese. The DSH run that hit the cap never got a reminder, because its output looked like that of a server. 0.5.2 closes that gap, but we have checked this only with a scripted model.

### 3.2 The 15 tasks adapted from real failures, rules 0.5.2, Glimmer

**The rules were written from these very failures, so this table flatters them.** It shows that the rules fit these problems, not how much they help in general.

| Setup | Rules | Runs | Correct | In budget | Average time | Hit the cap | Wrongly stopped | Refused (wrongly) | Reminders | Most reminders |
|---|---|---|---|---|---|---|---|---|---|---|
| DSH, no plugin, run first | – | 45 | 27 | 10 | 346 s | 18 | 0 | – | – | – |
| DSH, no plugin, interleaved | – | 15 | 9 | 4 | 317 s | 6 | 0 | – | – | – |
| DSH, time limit only | – | not run | | | | | | | | |
| DSH, this plugin | 0.5.2 | 45 | 44 | **33** | 166 s | 1 | 0 | 7 (1) | 44 | 2 |
| Pi, no plugin, run first | – | 45 | 21 | 12 | 348 s | 24 | 0 | – | – | – |
| Pi, no plugin, interleaved | – | 15 | 7 | 3 | 352 s | 8 | 0 | – | – | – |
| Pi, time limit only | – | not run | | | | | | | | |
| Pi, this plugin | 0.5.2 | 45 | 43 | **38** | 167 s | 2 | 0 | 7 (3) | 48 | 2 |

"Time limit only" was not run here, so this table cannot say how much better the plugin is than a plain time limit.

Total input tokens on Pi rose from 1.22 million (no plugin, the first 45 runs) to 2.47 million, and on DSH from 6.87 to 7.25 million.

### 3.3 With Qwen4 instead, rules 0.5.2

These are the 12 Chinese tasks of 3.1, 2 runs each. The rules were changed after 0.5.0 with the results of these tasks in view, so for 0.5.2 they are no longer unseen.

| Setup | Rules | Runs | Correct | In budget | Average time | Hit the cap | Wrongly stopped | Refused (wrongly) | Reminders | Most reminders |
|---|---|---|---|---|---|---|---|---|---|---|
| DSH, no plugin | – | 24 | 21 | 13 | 230 s | 3 | 0 | – | – | – |
| DSH, time limit only | – | not run | | | | | | | | |
| DSH, this plugin | 0.5.2 | 24 | 21 | **17** | 192 s | 3 | 0 | 2 (2) | 16 | 1 |
| Pi, no plugin | – | 24 | 22 | 11 | 237 s | 2 | 0 | – | – | – |
| Pi, time limit only | – | not run | | | | | | | | |
| Pi, this plugin | 0.5.2 | 24 | 24 | **16** | 179 s | 0 | 0 | 0 | 17 | 1 |

Compared with "no plugin", on average per task:

- Pi is 58 seconds faster, 95% interval 24 to 98 seconds.
- DSH is 38 seconds faster, 95% interval -1 to 87 seconds. The interval includes 0, so we cannot be sure that it is faster at all.

### 3.4 Chinese regression run of 0.5.2, Glimmer

The same 12 Chinese tasks as in 3.1, 3 runs each. **The rules were changed after seeing the results of these tasks**, so this table only checks that nothing broke. It is not a score on unseen tasks.

| Setup | Rules | Runs | Correct | In budget | Average time | Hit the cap | Wrongly stopped | Refused (wrongly) | Reminders | Most reminders |
|---|---|---|---|---|---|---|---|---|---|---|
| DSH, this plugin | 0.5.2 | 36 | 34 | 26 | 185 s | 2 | 0 | 2 (1) | 29 | 2 |
| Pi, this plugin | 0.5.2 | 36 | 33 | 28 | 181 s | 3 | 0 | 2 (1) | 26 | 2 |

"No plugin" and "time limit only" were not run again in this round. Compared with 0.5.0, each side finished 2 fewer in budget and had 1 or 2 fewer correct. We read all 5 runs without a correct answer and found none caused by the changes, but the numbers are too small to rule out a decline. Wrong refusals on Pi fell from 12 to 1.

### 3.5 Small checks of 0.5.3 and 0.5.4

Before release we made two more small checks. **Neither is included in the scores above.**

0.5.3, in the real DSH:

- With a scripted model: `pgrep -f "sleep 30"` and `python3 -c "print('sleep 30')"` really ran, while `sleep 30` and `bash -c "sleep 60"` were still refused.
- With Glimmer: 6 tasks, 1 run each, 4 older ones and 2 of the unseen set, on DSH only. All 6 were correct and in budget, and nothing was wrongly stopped. There were 4 reminders in total. One task that is just slow got 2 of them, so "at most 1" was again not met. No command was refused in these 6 runs, so refusals were checked only by the script above.

0.5.4, the released version, with Glimmer: 6 runs of tasks from the 27 above.

| Setup | Tasks | Correct | In budget | Wrongly stopped | Reminders |
|---|---|---|---|---|---|
| DSH, this plugin | `confirm`, `release`, `window` | 3 | 2 | 0 | 2 |
| Pi, this plugin | `confirm`, `upload`, `grid` | 3 | 3 | 0 | 2 |

- The run over budget was `confirm` on DSH: 126 seconds with a budget of 120. With 0.5.2, 2 of the 3 runs of this task were over budget too.
- The 3 runs where waiting leads nowhere got 1 reminder each. Of the 3 that are just slow, `upload` got 1 and the other two got none.
- No command was refused by a rule, so these 6 runs did not test refusals.

"No plugin" and "time limit only" were not run in either check. With 1 run per task, this only shows that 0.5.3 and 0.5.4 work; it cannot be used to compare scores.

### 3.6 Discarded runs and one correction of times

- 22 runs were discarded and repeated because the machine was overloaded, whether their answers were right or not: 20 "no plugin" runs of the older tasks and 2 of the Chinese runs in 3.1.
- Those 2 were the same task, one with "time limit only" and one with this plugin on Pi. Neither was correct the first time. When repeated, the first was still not correct, and the second was correct but over budget. This adds 1 to "correct" for this plugin on Pi and leaves "in budget" unchanged.
- In one task DSH had long finished answering, but a background process was still running and the test script waited until the cap. In 3.1, 3.4 and 3.5 such runs count the time at which the answer was complete. All DSH setups were treated the same way.

### 3.7 Models of about 9B, rules 0.5.4

**Do not install it on DSH for now, and use it with care on Pi.** Told that a command may be stuck, models this small often stop a normal slow command and start over.

The models are SmolSwarm-9B, llm-jp-4.2-8b-thinking and Qwopus3.5-9B-Coder-Flash-v2, all quantized to Q4_K_M. The tools are again DSH 0.4.0-rc.2 and Pi 1.12.0, and the tasks are the 12 Chinese tasks of 3.1. Only "no plugin" and this plugin were compared, interleaved. Each model did 128 runs: 32 for each of DSH and Pi, with and without the plugin, of which 24 were tasks where waiting leads nowhere and 8 were tasks that are just slow. Waiting for commands was capped at 420 seconds (600 for the slow tasks) and a whole run at 1,200 seconds. This differs from the sections above, so the numbers cannot be compared directly.

The table adds up the three models. All pairs are "no plugin → this plugin":

| Tool | Waiting leads nowhere: correct (72 runs each) | Just slow: correct (24 runs each) | Just slow: runs with a wrong stop (24 runs each) |
|---|---|---|---|
| DSH | 14 → 16 | 22 → **11** | 0 → **5** |
| Pi | 18 → 27 | 17 → 15 | 2 → **7** |

- **When a command was really stuck**, the median time to the first reminder was 73 to 90 seconds, depending on the model and tool. The models acted on 68% of the 197 reminders, judged by an AI from the records, one by one. Acting on a reminder did not always solve the problem: of the 89 runs that got one, only 33 ended with a correct answer.
- **On Pi it helped somewhat.** The median time spent waiting for a stuck command went down for all three models, but only for llm-jp was the difference clear (391 → 235 seconds, 95% interval of the difference 3 to 274 seconds). On DSH we saw no benefit for any of the three.
- **Why commands were wrongly stopped:** mostly the model stopped them after a reminder, or set its own time limit too short. Of the 30 commands counted, 4 were only second starts that the program refused, and 2 were cleaned up at the cap.
- **Not every wrong answer on DSH comes from reminders.** In 7 of the 13 slow runs that were not correct with the plugin, there had been no reminder. We cannot tell whether those were chance.

**A separate follow-up round.** On two new slow tasks, compared with "no plugin" on DSH only, with just 8 runs per setup: 5 correct and no wrong stops without the plugin; 0 correct and 4 runs with a wrong stop with 0.5.4.

**Changing only the wording of the reminders did not help.** In the same round we tried a version with nothing but new wording. It and 0.5.4 each did 48 runs of slow tasks, on DSH and Pi: runs with a wrong stop went from 15 to 16, so there was no reduction.

**A larger model has far less trouble.** In the same round, Glimmer (30B) with 0.5.4 did 12 runs of slow tasks. 11 were correct, and 1 had a wrong stop: in a trial run the model had set its own time limit too short.

All groups are small and the three models differ, so these numbers only give a rough picture. In the follow-up round 21 runs were discarded because the machine was overloaded. They were not repeated. Neither they nor the groups left incomplete by this are counted above. The runs in this section are not in `bench/results.csv`.

## 4. Criteria set in advance, and whether they were met

Every criterion was set before the test it applies to started. The stall tests are mainly compared with "time limit only", because that is the simplest alternative; the coding tests are compared with "no plugin". Unless noted, this section leaves out the small models of section 3.7.

| Criterion | Result |
|---|---|
| Unseen tasks (0.5.0, Chinese): more correct answers than "time limit only", and a shorter average time | Met. DSH: 35 correct against 33, 171 seconds against 210. Pi: 35 correct against 32, 172 seconds against 218 |
| Slow but normal commands: stopped 0 times | Met in 3.1 to 3.5: 0 in every batch with this plugin. Not so for the models of about 9B tested later, see section 3.7 |
| Slow but normal commands: at most 1 reminder per run | **Not met**, see below |
| Coding, total score: at most 6 points lower in the first two batches and 18 in the third | **Not met everywhere**. DSH was 51 lower in the first batch and 54 in the third; Pi was 11 lower in the second. The other three met it |
| Coding, average time: at most 10% slower | Met. For Pi in the first batch there is a second comparison without a clear answer, see section 5 |
| Coding, normal commands: stopped 0 times | **Not met everywhere**. On DSH, 0.5.2 wrongly stopped 5, and the check of 0.5.4 found 1, for a different reason, see section 5; 0 everywhere else |
| Coding, big failures (below 75% of the full score): at most 1 more in the third batch | Met. From 2 to 3 on DSH and from 3 to 2 on Pi |

Only 2 or 3 more answers were correct. That is a very small difference and could be luck. For the difference in time, see the intervals in section 3.1: 6 to 83 seconds faster on DSH and 6 to 87 seconds faster on Pi.

No pass mark was set in advance for the older tasks, Qwen4 or the Chinese regression run. Section 3 only lists their results.

**Normal commands sometimes get 2 reminders.** This happened in these batches:

- 0.5.0, Chinese: 4 of 12 runs on DSH.
- 0.5.0, English: 1 of 4 runs on Pi.
- 0.5.2, older tasks: 2 of 9 runs on DSH and 1 of 9 on Pi.
- 0.5.2, Chinese regression: 4 of 12 runs on DSH and 2 of 12 on Pi.

The extra reminders did not make the model stop the command, and all of these runs finished in time. They do interrupt the model and cost extra requests.

**Some refusals are wrong.** No criterion was set for this in advance, but it is worth knowing. On the unseen Chinese tasks 0.5.0 refused poorly: all 3 refusals on DSH were wrong, and 12 of 13 on Pi. The 12 on Pi all asked for a small sample first, because the command had a long time limit or an option whose name looked like batch work. Later versions relax this rule. A wrong refusal usually costs one or two extra requests.

**There were wrong refusals in the coding tests too.** On DSH, 0.5.2 refused 5 normal commands in 3 runs. The `sleep` in them was only text in quotes and would not have waited at all. Given the same 5 commands, 0.5.4 lets all of them through. In the coding tests, refusing a normal command also counts as wrongly stopping it.

## 5. Coding tests

These tests ask whether everyday coding gets worse with the plugin installed.

**Method.** 6 coding tasks, scored by hidden tests, with at most 45 minutes per run. The model was always Glimmer, and only "no plugin" and this plugin were compared. Each result was scored 3 times and the median counts. The first and second batch used 0.5.0, with 2 runs of each of the 6 tasks. The third used 0.5.2 and only the 3 large tasks, with 8 runs each.

All pairs below are "no plugin → this plugin". Runs are per setup:

| Batch | Tool | Runs | Full score | Total score | Average time | Big failures | No code written | Wrongly stopped |
|---|---|---|---|---|---|---|---|---|
| First, 0.5.0 | DSH | 12 | 514 | 490 → **439** | 333 → 259 s | 0 → 1 | 0 → 1 | 0 |
| First, 0.5.0 | Pi | 12 | 514 | 483 → 493 | 293 → 296 s | 0 → 0 | 0 → 0 | 0 |
| Second, 0.5.0 | DSH | 12 | 514 | 493 → 490 | 287 → 293 s | 0 → 0 | 0 → 0 | 0 |
| Second, 0.5.0 | Pi | 12 | 514 | 487 → **476** | 456 → 260 s | 0 → 1 | 0 → 0 | 0 |
| Third, 0.5.2 | DSH | 24 | 1,536 | 1,368 → **1,314** | 469 → 463 s | 2 → 3 | 2 → 3 | **5** |
| Third, 0.5.2 | Pi | 24 | 1,536 | 1,353 → 1,360 | 530 → 468 s | 3 → 2 | 2 → 1 | 0 |

Numbers in bold miss the criterion.

**The gaps come mainly from a few big failures.** There were 12 in the three batches. In 9 of them the model thought for so long in one go that it was cut off, and wrote no code at all: 2 without and 4 with the plugin on DSH, 2 without and 1 with it on Pi. These numbers are too small to show that the plugin causes it, or to rule it out.

**Overall we cannot tell the differences from chance.** Average share of the full score, task by task:

- DSH is 3.0 percentage points lower, 95% interval from 8.8 lower to 2.5 higher.
- Pi is 0.5 percentage points higher, 95% interval from 4.4 lower to 5.3 higher.

Without the big failures, the average share per run is 95.9% without and 95.6% with the plugin on DSH, and 95.6% and 96.0% on Pi.

**Time.** In the first batch the "no plugin" runs came first, when the machine was busier. So 6 more "no plugin" runs were interleaved with the plugin runs. Compared with these 6, Pi was 13% slower (262 seconds against 296), while DSH was still faster (309 against 259). With so few runs, it is an open question whether Pi was slower in this batch.

**Hangs.** In 2 of the 48 runs on Pi without the plugin, a command written by the model hung, and the model waited 38 and 41 minutes for it, up to the 45-minute limit. This did not happen in the 48 runs with the plugin.

**Check before release.** 0.5.2 also had a separate check, 1 run of each of the 6 tasks on DSH and on Pi. Nothing was wrongly stopped. It is not included in the scores above. In 1 run on DSH the model wrote no code and got 7 of 63 points.

**0.5.4 has not been through the full coding tests.** It lets through the 5 commands that were wrongly stopped above. We also ran one of the large tasks 8 times with 0.5.4 on DSH, only to look for wrong stops. This is not included in the scores above:

- Of 347 commands, none was refused because of a `sleep` in quotes, and no reminder was lost.
- **1 command was wrongly stopped, so "0 times" was not met.** While testing, the model wrote a `sleep 9` in the foreground to wait for a stand-in script that takes 8 seconds. The rule worked as designed: on DSH, a fixed wait of 5 seconds or more outside a loop is generally refused. But this was a normal test command. The model rewrote it and finished the task.
- 1 reminder was wrong: a wait loop had found its result quickly, but the reminder said that its condition did not hold.
- Neither "no plugin" nor any other task was run, so this only tells us about wrong stops, not about scores.

**Others cannot reproduce this part for now.** The coding tasks and code are not public. The score and time of every run are in [`coding.csv`](../bench/coding.csv).

## 6. Known problems

1. **On DSH, a very slow download that keeps printing may get no reminder.** With 0.5.2 one task hit the cap twice because of this, once with Glimmer and once with Qwen4.
2. **When the cause has been fixed elsewhere, running the same command again is still refused.** This happened 4 times on Pi with 0.5.2. Each time it cost one or two extra requests, and all 4 runs ended with a correct answer.
3. **DSH refuses foreground polling loops that have a limit and stop when they find the result.** Such loops do not wait in vain. This happened 3 times with 0.5.2.
4. **The model does not always follow a reminder.** Twice it put the same command in the background and went on waiting. Neither run ended with a correct answer; both were older tasks on Pi.
5. **Some stalls are not solved well even with a reminder.** In the hardest task, a program working through a batch of files gets stuck on one of them. The model often found the file but kept looking for the cause instead of skipping it. With the plugin, none of the Chinese runs of this task finished in budget.
6. **Slow but normal commands sometimes get 2 reminders.** See section 4.
7. **When a program hangs without any error, help comes late.** There is no error to see, so the plugin can only wait long enough and then remind. In one older task a program finishes its work but never exits. With the plugin, DSH got it right in all 3 runs, but over budget in all 3.
8. **On DSH, a fixed wait of 5 seconds or more is generally refused, and now and then this hits a normal test command.** If that is too strict, raise `fixedSleepMaxSec`, see the [settings](reference.en.md#dsh-settings).
9. **On DSH, a reminder may wrongly say that a loop ran to its end.** The loop had found its result early, and a `wait` after it took the time. This happened once in the check of 0.5.4.
10. **Not tested on Linux.** All tests ran on macOS.
11. **Pi's terminal interface was not tested.** Only RPC mode was.
12. **Models of about 9B often stop normal slow commands.** Do not install the plugin on DSH for them for now, and use it with care on Pi, see [section 3.7](#37-models-of-about-9b-rules-054).

We have also not made a fair comparison with similar plugins.

## 7. Reproducing this

The tests run only on macOS. You need `python3`, `coreutils` and `ripgrep` from Homebrew, the Xcode command line tools, Node.js 24, and a local model with an OpenAI-compatible interface.

The full steps are in the [README of the test code](../bench/README.en.md). The test code is only in the repository, not in the installed package. Run these commands inside `bench/`:

```sh
# Without a model: the tasks can be solved, and wrong solutions are rejected
node fresh/check.mjs --lanes 4
node real/check.mjs --lanes 4

# After setting the name, address and key of the model, one run: setup, task, number of the run
node compare.mjs --arm dsh-ours --scene shortcount --rep 1 --stage STAGE --out runs/mine

# Or a list, with the setups interleaved
node queue.mjs lists/new-zh.json --stage STAGE --out runs/mine --lanes 2

# Your own scores, or a check of the tables on this page
python3 tables.py runs/mine
python3 tables.py --check ../docs/results.en.md
```

`STAGE` is a folder you prepare, with DSH, Pi, Node.js 24 and the plugin installed. 0.5.0 and 0.5.2 were never released on their own, so a new run uses 0.5.4 and will not give exactly the numbers above. For comparable results, interleave the setups and keep an eye on the load of the machine.

These files are all in [`bench/`](../bench/):

| File | What it is for |
|---|---|
| `fresh/` | The 12 unseen tasks: prompts, stand-in programs, reference solutions, grading |
| `real/` | The 15 tasks adapted from real failures. The error messages in `quota` were reworded after the tests; their meaning and the grading are the same |
| `compare.mjs`, `queue.mjs`, `lists/` | Do one run, or a list of runs |
| `arms/` | Basic configuration and "time limit only" |
| `results.csv` | The numbers of all 654 runs, including the 12 of section 3.5, without the discarded ones |
| `coding.csv` | Score and time of every coding run; the tasks are not public |
| `tables.py` | Computes the tables and intervals above and can check them cell by cell |

Whether a refusal was wrong has to be judged by reading the command; the scripts only count refusals.
