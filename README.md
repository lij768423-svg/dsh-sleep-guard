# dsh-sleep-guard

[English](README.en.md) | 中文

DeepSeek Harness（DSH）插件，用来让 agent 别再「干等」。它会拦下固定时长的 `sleep`、前台慢轮询、用 `job_output` 的 `wait: true` 阻塞，以及没开子 agent 时空等的 `wait_agent`，并告诉模型：汇报一句后结束本轮。后台任务一结束，DSH 会自动把它叫醒。

## 为什么需要它

DSH 的模型（本地模型尤其明显）有很大一部分工具时间花在等待上。下面是一台机器上 271 个会话的汇总：

- 本地 Qwen4-35B-A3B 的工具耗时里，**55% 在等**。其中 66% 是 `job_output wait:true`：一共 85 次，有 67 次等的是它上一步刚用 `run_in_background` 放到后台的任务，后台等于白开。
- 这不是小模型才有的问题：云端 DeepSeek-Flash 的等待占比也有 21%。
- 光在 AGENTS.md 里写规则没用：等待占比从 21.3% 变成 21.4%，模型只是把 `sleep` 换成了 `job_output wait`。哪怕它的推理里一直写着「该结束本轮了」，手上还是接着调工具。
- DSH 本来就会在后台任务结束时叫醒空闲的 agent：历史上 64 次全部在 0.01 秒内开了新一轮。模型只是不知道可以这么用。

装上这个插件以后（样本偏小，只有约 1.5 小时工具耗时）：两台机器上的等待占比分别从 18% 降到 2%、从 55% 降到约 3%。自动叫醒 39 次，最慢 5 毫秒。13 次拦截逐条人工看过，没有误拦。

## 安装

```bash
dsh plugin --profile web add github:lij768423-svg/dsh-sleep-guard
```

桌面版把 `web` 换成 `desktop`。`dsh plugin add` 会自动把它加进 profile 的 bundles 列表。装完重启一次 `dsh web`，或者退出（⌘Q）再重新打开桌面版，然后检查是否已加载：

```bash
tail -n 1 ~/.dsh/sleep-guard.ndjson   # 设了 DSH_HOME 就看 $DSH_HOME/sleep-guard.ndjson
# {"event":"loaded","version":"0.1.0",...}
```

## 拦什么

只拦主 agent 在前台执行的调用。被拦的调用不会执行，模型收到的工具结果就是拦截原因和正确做法。

| 规则 | 什么情况拦 | 让模型怎么做 |
|---|---|---|
| `fixed-sleep` | 循环外固定时长的 `sleep`（包括 Python 的 `time.sleep`），≥ 5 秒 | 等后台任务就放后台、结束本轮；等条件就写成 `timeout 90 bash -c 'until 条件; do sleep 1; done'` |
| `slow-poll` | 前台轮询循环，每次 sleep ≥ 10 秒 | 原样加上 `run_in_background: true` 放后台，然后结束本轮 |
| `job-wait` | 后台任务还在跑时，用 `job_output` 带 `wait: true` | 有别的事就先做，没有就汇报一句、结束本轮 |
| `busy-poll` | 30 秒内又去读同一个还在跑的后台任务 | 同上 |
| `agent-wait` | 调用 `wait_agent`，但没有子 agent 在干活 | 同上；什么都没在跑的话直接回复用户 |

shell 类工具按名字识别：名字以 `bash` 或 `shell` 结尾的都算，包括 MCP 提供的远程 shell。

## 不拦什么

- 带 `run_in_background: true` 的命令。
- 5 秒以下的短等，比如起服务后 `sleep 2` 再看日志。
- 每次 sleep 不到 10 秒、按条件退出的循环，比如上面那个 `until` 写法。
- 只是写进文件的 heredoc（`cat > run.sh <<EOF ... sleep 60 ... EOF`），以及 `grep 'sleep 60'`、`echo "sleep 60"` 这种只把 sleep 当文本的情况。
- 后台进程里的 sleep，比如 `(sleep 30; kill $PID) &`、`nohup ... &`。
- **子 agent 的调用，和目标模式进行中的调用。** 子 agent 一结束本轮就算交差；目标模式每结束一轮会马上开下一轮，不等后台任务。这两种情况下逼它结束本轮会出问题，所以放行。
- 有子 agent（或孙 agent）正在跑、或者它们有后台任务在跑时的 `wait_agent`。判断不出归属时也放行，宁可少拦。
- `run_code` 等工具里的嵌套调用。

## 配置

在 profile 的 `cordis.patch.yml`（比如 `~/.dsh/profiles/web/cordis.patch.yml`）里加一行覆盖，字段都可选：

```yaml
- id: sleep-guard
  config:
    fixedSleepMaxSec: 5     # 循环外的 sleep 达到多少秒就拦
    loopSleepMaxSec: 10     # 循环里每次 sleep 达到多少秒就拦
    pollWindowSec: 30       # 多少秒内重复读同一个运行中的任务算轮询
    locale: auto            # 拦截原因的语言：zh / en / auto（跟随系统语言）
    audit: true             # 是否写审计日志
    # auditPath: /some/where/sleep-guard.ndjson
    rules:                  # 单独关掉某条规则
      busy-poll: true
      agent-wait: true
```

`locale: auto` 会先看 `LC_ALL`、`LC_MESSAGES`、`LANG`，再看系统语言。用 launchd 等方式启动、拿不到语言设置的话，直接写 `locale: zh`。

不想要了就卸载：

```bash
dsh plugin --profile web remove dsh-sleep-guard
```

## 审计日志

默认写在 `~/.dsh/sleep-guard.ndjson`（设了 `DSH_HOME` 就写在那下面），权限 600。只记事件类型、规则、工具名、会话 ID 和调用 ID，**不记命令内容**。

- `loaded`：插件加载了，带版本号；
- `blocked`：拦了一次；
- `allowed`：放行了一次 `wait_agent`，带原因，比如 `subagent-running`。如果原因是 `no-agents-service`，说明插件在这个 DSH 版本里拿不到 agent 列表，`agent-wait` 规则实际上没在生效。

统计各规则拦了多少次：

```bash
grep '"blocked"' ~/.dsh/sleep-guard.ndjson | grep -o '"rule":"[a-z-]*"' | sort | uniq -c
```

## 建议同时加进 AGENTS.md

插件管的是「拦」，提示词管的是「教」，两个一起用效果最好：

```markdown
- 等后台任务：用 `run_in_background` 起任务后，有别的独立工作就接着做；没有就用一句话告诉用户在跑什么、预计多久、跑完接着做什么，然后结束本轮。DSH 会在任务结束时自动叫醒你。结束本轮等通知不算给出最终答复。不要用 `job_output` 的 `wait: true` 阻塞，也不要用 `sleep` 轮询。
- 必须在一条命令里等某个条件时，写成有上限、按条件退出的循环：`timeout 90 bash -c 'until curl -fsS -m 2 <健康检查地址> >/dev/null; do sleep 1; done' || <打印最近的日志>`。
```

## 兼容性

只在 DSH 0.2.2-rc.5（macOS）上测过。插件用到了 DSH 的几个内部接口：`tools/pre-execute` 钩子，以及 `jobs`、`goals`、`agents`、`subagents` 这几个服务。DSH 升级后，先看审计日志里有没有正常的 `loaded`、`blocked` 记录。

`npm test` 用的是模拟的 DSH 环境，只能验证插件自己的判断逻辑，验证不了和新版 DSH 的接口是否还对得上。

## 已知限制

- 只认 `sleep` / `time.sleep` 和上面几个工具。`ping -c 60`、`read -t`、不带超时的 `tail -f` 这类等待拦不住。它是一道护栏，不是沙箱。
- 不在循环里、真要执行的 Python 代码，如果里面有 `time.sleep(≥5)`，会被拦。
- 问题的根源在 DSH 本身：后台任务工具的提示词、`wait_agent` 的说明写法，以及持久 bash 在没有 `LANG` 时一遇到中文命令就卡满 300 秒。我们已经向上游提了 issue，上游修好以后，这个插件的大部分规则就可以不要了。

## 许可

MIT
