# 规则、配置和审计日志

[English](reference.en.md) | 中文 | [回到说明](../README.md)

- [规则](#规则)
- [写预计时间](#写预计时间)
- [DSH 配置](#dsh-配置)
- [自动唤醒](#自动唤醒)
- [Pi 配置](#pi-配置)
- [审计日志](#审计日志)
- [建议加进 AGENTS.md](#建议加进-agentsmd)
- [兼容性](#兼容性)
- [运行测试](#运行测试)

## 规则

DSH 和 Pi 用同一份规则代码，表里写明了只在一边有的。每条都可以单独关掉。

### 跑之前拦截

| 规则 | 触发条件 | 适用 |
|---|---|---|
| `wide-search` | 对 `/`、`~`、`/home`、`/data` 这类大目录做 `find`、`grep -r`、`rg`、`du`、`ls -R`，没有限深度或时间；写在 `ssh` 里也算 | 两边 |
| `rerun` | 同一条命令还在跑，或 1 小时内超时过又原样再跑。之后改过文件的不拦 | 两边 |
| `inner-syntax` | 交给 `ssh`、`bash -c`、`python -c` 或 heredoc 的代码有语法错误。只解析，不执行 | 两边 |
| `trial-args` | 预计 2 分钟以上的命令，参数值和之前试跑成功的那次不同。数量、文件、并发这类不比 | 两边 |
| `self-match` | 传给 `ssh`、`docker exec` 的循环里写 `pgrep -f 名字`，会匹配到它自己，永远等不完 | 两边 |
| `loop-again` | 等待循环跑满自己的上限才停，没去查过，又等同一件事 | 两边 |
| `wait-path`（默认关） | 等一个不存在的文件，多半是名字写错 | 两边 |
| `trial` | 模型预计要 2 分钟以上的脚本，还没用小输入跑通过 | DSH |
| `fixed-sleep` | 循环外固定 `sleep` 5 秒以上，包括 Python 的 `time.sleep`；Windows 上的 `ping -n`、`timeout /t`、`Start-Sleep` 从 30 秒起 | DSH；Pi 只查 Windows 的写法 |
| `slow-poll` | 前台轮询循环每次 `sleep` 10 秒以上 | DSH |
| `background-sleep` | 后台命令里循环外固定 `sleep` 30 秒以上，不含 `time.sleep` | DSH |
| `hidden-output` | 后台命令或 `timeout` 120 秒以上的命令接了 `\| tail`。每个会话只拦一次 | DSH |
| `agent-wait` | 没有在干活的子 agent、后台任务或待处理输入，却调用 `wait_agent` | DSH |

`inner-syntax`、`trial-args`、`self-match`、`loop-again`、`wait-path` 只拦一次，原样再交就放行。

Pi 另外有几项检查，不能单独关掉：`bash` 语法错误，输入文件不存在，两分钟内失败过的命令原样重跑。预计 10 分钟以上或批处理的命令，还要先用 `sample` 跑一小份，同一条命令最多为此拦一次。

### 跑的时候提醒

插件只看输出，不影响命令。提醒末尾附 2 到 3 条查法和改法。

| 规则 | 触发条件 |
|---|---|
| `early-error` | 有明显报错，之后 5 秒没有新输出但没退出；或满 15 秒后同类报错出现 3 次；或失败的条目至少 5 条且占输出的八成 |
| `slow-progress` | 满 15 秒后，按 `已完成/总数` 推算还要 30 分钟以上 |
| `overtime` | 超过预计时间的 2 倍且至少多 15 秒。没写预计的，DSH 上满 90 秒且最近 45 秒没有输出，复制、下载和由 nix 拉起的程序（`nix run`、`nix develop -c`）是 150 秒，编译和测试不算，`nix build` 这类构建也不算；Pi 上见下文 |
| `loop-check` | 等待循环满 90 秒，条件还没成立。上限在 2 分钟以内的不提醒 |
| `stalled` | 提醒过、模型没说还要多久，又过 75 秒仍没有任何输出；或连续 10 分钟没有新输出 |

- 每个任务合计最多提醒 4 次。模型写了“预计还要 N 分钟”，到点前就不再提醒，新的报错和 10 分钟静默例外。
- 用 `run_in_background` 起的服务和隧道，不会因为跑得久或没输出而提醒。
- DSH 上插件从不终止命令。模型空闲时会被叫醒，正在等这条命令时等待会提前结束，命令继续跑。
- Pi 上没写 `timeout` 的命令，满 90 秒先交还给模型（一直没输出是 60 秒），以 `job-1` 这样的编号继续跑。一直没有输出、不占 CPU、提醒过两次的命令会自动停掉；编译、测试、下载和 nix 的构建、运行类命令不会。

### 在结果后面附建议

| 规则 | 触发条件 |
|---|---|
| `long-run` | 模型预计要 10 分钟以上：提醒核对单位，并先告诉用户 |
| `follow` | 经 `ssh` 把任务留在远端后台：附一条跟踪日志的命令。远端要有 GNU `tail` |
| `nested`（默认关） | 引号套两层以上，输出里又有引号类报错：附上改用脚本文件的写法 |

### 结束等待（DSH）

模型单独调用一次 `job_output`，而任务还在跑、没有新内容时，插件返回任务状态并结束本轮。任务继续跑，结束时 DSH 会叫醒模型。

| 规则 | 触发条件 |
|---|---|
| `job-wait` | `job_output` 带 `wait: true`。有未读输出时，每轮最多等 20 秒看一次 |
| `busy-poll` | 30 秒内再次读取同一个任务 |

### 不拦的情况

- 短等待：5 秒以下的 `sleep`；只等一次、10 秒以内、后面接着查看结果的。
- 每次 `sleep` 不到 10 秒、按条件退出的循环。
- 后台进程里的 `sleep`，如 `(sleep 30; kill $PID) &`。
- 只是文字的 `sleep`，如 `grep 'sleep 60'`、`pgrep -f "sleep 30"`。
- 深度 6 层以内或自带 60 秒以内 `timeout` 的搜索、容器里的搜索、限定了文件类型的文本搜索。
- DSH 上子 agent 的等待，目标模式进行中的 `job_output` 和 `wait_agent`，以及 `run_code` 里的嵌套调用。

`ping -c 60`、`read -t`、不带超时的 `tail -f` 这类等待不会在跑之前拦下。它是一道护栏，不是沙箱。

## 写预计时间

模型可以在命令第一行写 `# 预计 90 秒`，插件按它决定什么时候提醒。再写上理由，就能通过 `wide-search`、`rerun`、`trial` 等检查：

```bash
# 预计 300 秒，因为 索引里没有这个文件
```

英文也认：`# est 30s because …`、`# estimate: 30s`、`# ETA 5m`、`# should take about 2 minutes`。

理由不能放行 DSH 的 `sleep` 规则。超时后重跑，还要把预计写得比上次跑的时间长。

系统提示里会加两句话，请模型写预计时间、不要直接搜大目录。DSH 上设 `guide: false` 可以去掉。

## DSH 配置

写在 profile 的 `cordis.patch.yml`，比如 `~/.dsh/profiles/web/cordis.patch.yml`，改完重启。字段都可选，下面是默认值：

```yaml
- id: sleep-guard
  config:
    autoYield: true           # 结束空等，见“自动唤醒”
    fixedSleepMaxSec: 5       # 循环外的 sleep 达到多少秒就拦
    shortSleepSec: 10         # 只等一次、不超过这么久、后面接着查看的，不拦
    loopSleepMaxSec: 10       # 循环里每次 sleep 达到多少秒就拦
    backgroundSleepMaxSec: 30 # 后台命令里固定 sleep 达到多少秒就拦
    windowsSleepMaxSec: 30    # Windows 上的固定等待达到多少秒就拦
    hiddenOutputMinSec: 120   # 命令自带的 timeout 达到多少秒才检查 `| tail`
    lookSec: 20               # 有未读输出时，job_output 最多等多少秒
    pollWindowSec: 30         # 多少秒内重复读同一个任务算轮询
    earlyCheckSec: 15         # 启动多少秒后检查进度和重复报错
    errorQuietSec: 5          # 报错后静默多少秒就提醒
    errorRepeat: 3            # 报错重复几次就提醒
    failedItems: 5            # 至少多少条失败，才看失败比例
    etaMaxMin: 30             # 推算还要多少分钟以上就提醒
    stallMin: 10              # 多少分钟没有新输出就提醒
    againSec: 75              # 提醒后仍无输出、也没说还要多久，过多少秒再提醒
    lateSec: 15               # 超过模型说的时间多少秒再提醒（或两成，取大的）
    maxTold: 4                # 每个任务最多提醒几次
    overFactor: 2             # 超过预计时间的几倍就提醒
    overMinSec: 15            # 并且至少超过多少秒
    unstatedSec: 90           # 没写预计时，跑多少秒后提醒
    unstatedQuietSec: 45      # 并且最近多少秒没有输出
    transferSec: 150          # 复制、下载没写预计时，跑多少秒后提醒
    loopCheckSec: 90          # 等待循环跑多少秒后提醒
    trialMinSec: 120          # 预计多少秒以上的脚本要先小跑一次
    longSec: 600              # 预计多少秒以上就提醒核对单位
    longNoticeSec: 15         # 上面这条在启动多少秒后说
    rerunWindowSec: 3600      # 超时后多少秒内不许原样重跑
    searchTimeoutSec: 60      # 搜索自带的 timeout 不超过这么多秒就不拦
    searchDepth: 6            # 搜索深度不超过几层就不拦
    bigDirs: []               # 另外当作大目录的路径
    guide: true               # 在系统提示里请模型写预计时间
    locale: auto              # zh、en 或 auto（跟随用户最近一条消息）
    audit: true               # 是否写审计日志
    # auditPath: /some/where/sleep-guard.ndjson
    rules:                    # 设为 false 关闭单条规则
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

`locale: auto` 下，用户发中文就说中文，其他语言都说英文。看不出语言的消息（“ok”、一个路径）不改变。系统提示里的两句话保持第一条消息的语言，免得请求缓存失效。

## 自动唤醒

`autoYield: true` 要求 DSH 在后台任务结束时能自动叫醒模型。DSH 默认就是这样：`tool-jobs` 的 `completionDelivery` 是 `wakeup`，没有设置 `maxConsecutiveWakes`。

如果你改成了 `quiet`，或限制了连续唤醒次数，请设 `autoYield: false`。不然任务结束后，可能要你手动发一条消息才会继续。

## Pi 配置

写在 `~/.pi/agent/sleep-guard.json`，设了 `PI_CODING_AGENT_DIR` 就放在那个目录。会话开始时读取。

```json
{ "locale": "auto", "rules": { "nested": true, "long-run": false }, "hideSecrets": false }
```

- `locale`：同上。
- `rules`：可以写上表里适用于 Pi 的规则。`trial` 在 Pi 上一直关着，因为已经有 `sample`。
- `hideSecrets`：设为 `true`，输出里像密码、密钥的内容会换成 `[已隐藏]`。它按行判断，普通代码里的 `token = …` 也会被换掉。

`guard-job wait job-1` 等结果，`guard-job stop job-1` 停掉命令。它们由模型写在 `bash` 工具里，你不用管。

## 审计日志

只有 DSH 有。写在 `~/.dsh/sleep-guard.ndjson`，设了 `DSH_HOME` 就在那个目录，权限 600。记录时间、事件、规则、工具名和各种 ID，**不记命令内容**。

| 事件 | 含义 |
|---|---|
| `loaded` | 插件已加载。`watching: false` 表示这个 DSH 版本缺少接口，不会提醒，其他规则照常 |
| `blocked` | 拦截了一次调用 |
| `noticed` | 提醒了模型。`delivery` 是送达方式：`woken` 叫醒、`released` 结束等待、`injected` 随下一步送达 |
| `advised` | 在结果后面附了建议 |
| `advice-failed` | 生成建议时出错，提醒或拦截照发，只是不带建议。`error` 是错误信息 |
| `yielded` | `job_output` 返回状态并结束本轮 |
| `allowed` | 放行了 `wait_agent`，`why` 是原因。`no-agents-service` 表示拿不到 agent 列表，`agent-wait` 没有生效 |

统计各规则拦了多少次：

```bash
grep '"blocked"' ~/.dsh/sleep-guard.ndjson | grep -o '"rule":"[a-z-]*"' | sort | uniq -c
```

## 建议加进 AGENTS.md

DSH 用户可以加上这两条，不加也能用：

```markdown
- 用 `run_in_background` 起任务后，先做其他独立工作。没有别的工作时，简要汇报进度并结束本轮，等完成通知。不要反复查询或用 `sleep` 轮询。最终答复前收集所有相关任务的结果。
- 必须在一条命令里等某个条件时，写成有上限、按条件退出的循环：`timeout 90 bash -c 'until curl -fsS -m 2 <健康检查地址> >/dev/null; do sleep 1; done' || <打印最近的日志>`。
```

## 兼容性

0.5.5 在 macOS 上测过 DSH 0.4.0-rc.2 和 Pi 1.12.0，在 Linux 容器（Debian 12、`nixos/nix`）里测过 Pi 1.12.0。

插件用到了 DSH 的内部接口：`tools/pre-execute`、`tools/execute`、`tools/post-execute`、`exec.concludeTurn()`，以及 `jobs`、`goals`、`agents`、`subagents` 服务。它还会包装 `jobs.wait()`，因为 DSH 没有公开的办法提前结束等待；卸载时恢复。升级 DSH 后，请看一眼审计日志，再用一个短的后台任务确认完成后能继续会话。

## 运行测试

```bash
npm test
```

需要真实 DSH 的测试默认跳过。要一起跑，就指定装好的 DSH 包目录：

```bash
DSH_RUNTIME_DIR=/path/to/@deepseek-ai/dsh npm test
```
