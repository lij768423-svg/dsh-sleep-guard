# dsh-sleep-guard

[English](README.en.md) | 中文

DeepSeek Harness（DSH）插件，减少 agent 在工具里空等的时间。0.1.1 不再拒绝 `job_output`。后台任务还在运行且没有新输出或进展时，插件可以正常结束本轮，让 DSH 在任务完成时唤醒 agent，避免模型收到拦截错误后反复重试。

**升级前请检查自动唤醒设置。** 默认的 `autoYield: true` 适用于 DSH 0.2.2-rc.5 的默认配置，即 `tool-jobs` 使用 `completionDelivery: wakeup` 且未设置 `maxConsecutiveWakes`。如果选择了 `quiet`、限制了连续唤醒次数，或环境不支持自动唤醒，请在[插件配置](#配置)中设置 `autoYield: false`，让 DSH 原生处理等待和读取，否则任务完成后可能需要手动继续会话。

## 为什么需要它

DSH 的模型（本地模型尤其明显）有很大一部分工具时间花在等待上。下面是一台机器上 271 个会话的汇总：

- 本地 Qwen4-35B-A3B 的工具耗时里，**55% 在等**。其中 66% 是 `job_output wait:true`：一共 85 次，有 67 次等的是它上一步刚用 `run_in_background` 放到后台的任务，后台等于白开。
- 这不是小模型才有的问题：云端 DeepSeek-Flash 的等待占比也有 21%。
- 光在 AGENTS.md 里写规则没用：等待占比从 21.3% 变成 21.4%，模型只是把 `sleep` 换成了 `job_output wait`。哪怕它的推理里一直写着「该结束本轮了」，手上还是接着调工具。
- DSH 本来就会在后台任务结束时叫醒空闲的 agent：历史上 64 次全部在 0.01 秒内开了新一轮。模型只是不知道可以这么用。

早期版本的样本约有 1.5 小时工具耗时。两台机器上的等待占比分别从 18% 降到 2%、从 55% 降到约 3%。自动叫醒 39 次，最慢 5 毫秒。13 次拦截逐条人工看过，没有误拦。

## 安装

```bash
dsh plugin --profile web add github:lij768423-svg/dsh-sleep-guard
```

桌面版把 `web` 换成 `desktop`。`dsh plugin add` 会自动把它加进 profile 的 bundles 列表。装完重启一次 `dsh web`，或者退出（⌘Q）再重新打开桌面版，然后检查是否已加载：

```bash
tail -n 1 ~/.dsh/sleep-guard.ndjson   # 设了 DSH_HOME 就看 $DSH_HOME/sleep-guard.ndjson
# {"event":"loaded","version":"0.1.1",...}
```

## 规则

`job-wait` 和 `busy-poll` 只在主会话这一步单独调用一次 `job_output` 时生效。任务必须属于该会话，状态为 `running` 或 `stopping`，且没有新输出、进度或状态变化。插件通过 `tools/execute` 返回真实任务状态并调用 `exec.concludeTurn()`，保留输出供后续读取。任务继续在后台运行。

| 规则 | 触发条件 | 处理方式 |
|---|---|---|
| `job-wait` | `job_output` 带 `wait: true` | 返回状态，结束本轮 |
| `busy-poll` | 同一轮中，成功读取后 30 秒内再次非阻塞读取同一任务 | 返回状态，结束本轮 |
| `fixed-sleep` | 循环外固定时长的 `sleep`（包括 Python 的 `time.sleep`）≥ 5 秒 | 拦截，建议放到后台或使用有上限的条件循环 |
| `slow-poll` | 前台轮询循环每次 sleep ≥ 10 秒 | 拦截，建议加上 `run_in_background: true` |
| `agent-wait` | 调用 `wait_agent` 时没有活跃子 agent、后台任务或待处理输入 | 拦截，提示继续工作或回复用户 |

shell 类工具按名字识别：名字以 `bash` 或 `shell` 结尾的都算，包括 MCP 提供的远程 shell。

## 哪些调用交给 DSH 原生处理

- 有新输出、进展或待处理输入，任务已结束、任务归属不明、同一步调用多个工具，或缺少所需接口时的 `job_output`。
- 有待处理输入、本会话有后台任务、子 agent（含后代）正在工作或有后台任务时的 `wait_agent`。判断不出子 agent 归属时也放行。
- 带 `run_in_background: true` 的命令。
- 5 秒以下的短等，比如起服务后 `sleep 2` 再看日志。
- 每次 sleep 不到 10 秒、按条件退出的循环，比如 `timeout 90 bash -c 'until 条件; do sleep 1; done'`。
- 只是写进文件的 heredoc（`cat > run.sh <<EOF ... sleep 60 ... EOF`），以及 `grep 'sleep 60'`、`echo "sleep 60"` 这种只把 sleep 当文本的情况。
- 后台进程里的 sleep，比如 `(sleep 30; kill $PID) &`、`nohup ... &`。
- 子 agent 的调用，以及目标模式进行中的 `job_output` 和 `wait_agent`。子 agent 结束本轮就算交差，目标模式则会马上开下一轮。
- `run_code` 等工具里的嵌套调用。

## 配置

在 profile 的 `cordis.patch.yml`（比如 `~/.dsh/profiles/web/cordis.patch.yml`）里加一行覆盖，字段都可选：

```yaml
- id: sleep-guard
  config:
    autoYield: true         # 仅适用于没有次数限制的自动唤醒。设为 false 使用原生 job_output
    fixedSleepMaxSec: 5     # 循环外的 sleep 达到多少秒就拦
    loopSleepMaxSec: 10     # 循环里每次 sleep 达到多少秒就拦
    pollWindowSec: 30       # 多少秒内重复读同一个运行中的任务算轮询
    locale: auto            # 拦截原因的语言：zh / en / auto（跟随系统语言）
    audit: true             # 是否写审计日志
    # auditPath: /some/where/sleep-guard.ndjson
    rules:                  # 将单项设为 false 可关闭该规则
      job-wait: true
      busy-poll: true
      agent-wait: true
```

`locale: auto` 会先看 `LC_ALL`、`LC_MESSAGES`、`LANG`，再看系统语言。用 launchd 等方式启动、拿不到语言设置的话，直接写 `locale: zh`。

不想要了就卸载：

```bash
dsh plugin --profile web remove dsh-sleep-guard
```

## 审计日志

默认写在 `~/.dsh/sleep-guard.ndjson`（设了 `DSH_HOME` 就写在那下面），权限 600。记录事件类型、规则、工具名、任务 ID、会话 ID 和调用 ID 等信息，**不记命令内容**。

- `loaded` 记录加载的插件版本。
- `yielded` 表示 `job_output` 返回状态并请求结束本轮。
- `blocked` 表示拦截了命令或空等的 `wait_agent`。
- `allowed` 记录放行 `wait_agent` 的原因，比如 `subagent-running`。如果原因是 `no-agents-service`，说明插件在这个 DSH 版本里拿不到 agent 列表，`agent-wait` 规则实际上没在生效。

统计各规则拦了多少次：

```bash
grep '"blocked"' ~/.dsh/sleep-guard.ndjson | grep -o '"rule":"[a-z-]*"' | sort | uniq -c
```

## 建议同时加进 AGENTS.md

```markdown
- 用 `run_in_background` 起任务后，先做其他独立工作。没有别的工作且已启用自动唤醒时，简要汇报进度并结束本轮，等完成通知。确实需要等待时可用 `job_output` 的 `wait: true`。不要反复查询或用 `sleep` 轮询。最终答复前收集所有相关任务结果。
- 必须在一条命令里等某个条件时，写成有上限、按条件退出的循环：`timeout 90 bash -c 'until curl -fsS -m 2 <健康检查地址> >/dev/null; do sleep 1; done' || <打印最近的日志>`。
```

## 兼容性

只在 DSH 0.2.2-rc.5（macOS）上测过。插件依赖 `tools/pre-execute`、`tools/execute`、`exec.concludeTurn()` 和 `jobs`、`goals`、`agents`、`subagents` 等内部接口。升级 DSH 后请检查审计日志，并用一个短后台任务验证完成通知能接续会话。

默认的 `npm test` 使用模拟环境。可另外指定已安装的 DSH 包目录运行集成测试。

```bash
DSH_RUNTIME_DIR=/path/to/@deepseek-ai/dsh node --test test/runtime.test.mjs
```

## 已知限制

- 只认 `sleep` / `time.sleep` 和上面几个工具。`ping -c 60`、`read -t`、不带超时的 `tail -f` 这类等待拦不住。它是一道护栏，不是沙箱。
- 不在循环里、真要执行的 Python 代码，如果里面有 `time.sleep(≥5)`，会被拦。
- 问题的根源在 DSH 本身：后台任务工具的提示词、`wait_agent` 的说明写法，以及持久 bash 在没有 `LANG` 时一遇到中文命令就卡满 300 秒。我们已经向上游提了 issue，上游修好以后，这个插件的大部分规则就可以不要了。

## 许可

MIT
