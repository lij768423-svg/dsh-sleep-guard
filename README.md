# 命令防卡（dsh-sleep-guard）

[English](README.en.md) | 中文

这个插件帮模型及时发现自己写错的命令。没有它，程序在等输入，模型会跟着一直等；参数写错要跑几个小时，它不知道；后台任务早就报错了，它还在 `sleep`。插件会在命令卡住时提醒它去查，并拦下明显白等的命令。

它不会让模型变聪明，代码写得好不好还是看模型自己。

支持 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness)和 [Pi](https://pi.dev)。

比如模型跑了 `python3 export.py --delay 50`，过了一阵，一个字都没输出。

- **没装**：模型接着等，直到命令超时，或者你去打断它。
- **装了**：模型会收到这样一条提醒，然后自己去查，写错了就停掉重跑：

  ```text
  已经跑了 2 分钟，还没结束。到现在没有任何输出。
  先看它占不占 CPU、写的文件变没变。可以这样查、这样改：
  1. 核对数字参数的单位和大小：--delay 50。用 grep -n "add_argument\|argv" export.py 看说明
  2. 看它在等什么：grep -n "sleep\|input(\|timeout\|while" export.py
  …
  ```

装上以后会有这些变化：

- **跑之前**：全盘搜索、超时后原样重跑、`ssh` 或 `bash -c` 里有语法错误的代码会被拦下，同时给出改法。在 DSH 上，`sleep 60` 这种固定时长的等待也会拦。
- **跑的时候**：输出里有报错、进度慢得离谱、超过预计时间，或者很久没有输出，就提醒模型。
- **跑完**：结果会叫醒模型，它不用守着，也不用反复查。这在 DSH 上本来就有，插件让模型用起来；在 Pi 上由插件补上。

在我们的测试里，装上以后更快脱困，按时做完的任务更多；写代码的得分没有看出变好，DSH 有两批、Pi 有一批低于我们事先定的线。做法和数字见[测试结果](docs/results.zh.md)。

## 安装

在 macOS 上测过 DSH 0.4.0-rc.2 和 Pi 1.12.0。Pi 1.12.0 还在 Linux 容器里测过：Debian 12 和官方的 `nixos/nix` 镜像。其他版本和系统没测过。

### DSH

```bash
dsh plugin --profile web add github:lij768423-svg/dsh-sleep-guard
```

- **确认生效**：重启 `dsh web`，再运行下面这条，能看到 `"event":"loaded"` 就是装好了。设过 `DSH_HOME` 的，文件在那个目录里。

  ```bash
  grep '"loaded"' ~/.dsh/sleep-guard.ndjson | tail -n 1
  ```

- **卸载**：运行下面这条，再重启 `dsh web`。

  ```bash
  dsh plugin --profile web remove dsh-sleep-guard
  ```

如果你关掉了后台任务的自动唤醒，或限制了次数，请先看[自动唤醒](docs/reference.zh.md#自动唤醒)。

### Pi

```bash
pi install git:github.com/lij768423-svg/dsh-sleep-guard
```

- **确认生效**：`pi list` 里能看到它。新开一个会话，让模型运行 `find / -name nginx.conf`，会看到“已拦截，命令没有执行”。
- **卸载**：运行下面这条，再新开会话。

  ```bash
  pi remove git:github.com/lij768423-svg/dsh-sleep-guard
  ```

它会替换 Pi 自带的 `bash` 工具，不要和别的替换 `bash` 的扩展一起用。更多说明见 [pi/README.zh.md](pi/README.zh.md)。

## 拦错了怎么办

它靠规则判断，会有误拦。

- **只放行这一次**：在命令第一行写上理由，例如 `# 预计 300 秒，因为 索引里没有这个文件`。这对全盘搜索、重跑这类检查有效，对 DSH 上的 `sleep` 拦截无效。
- **关掉一条规则**：先查规则名，再把它设成 `false`，改完重启 DSH，或新开 Pi 会话。DSH 上用 `grep '"blocked"' ~/.dsh/sleep-guard.ndjson | tail -n 1` 看最近一次拦截是哪条规则；Pi 上按现象查[规则表](docs/reference.zh.md#规则)。

DSH 写在 `~/.dsh/profiles/web/cordis.patch.yml`：

```yaml
- id: sleep-guard
  config:
    rules:
      fixed-sleep: false
```

Pi 写在 `~/.pi/agent/sleep-guard.json`：

```json
{ "rules": { "wide-search": false } }
```

欢迎把误拦的命令发到 [issue](https://github.com/lij768423-svg/dsh-sleep-guard/issues)，发之前请去掉私人内容。

## 已知限制

- **9B 左右的小模型，在 DSH 上先别装，在 Pi 上慎用。** 它们常把正常的慢命令当成卡住停掉，见[测试结果](docs/results.zh.md#37-9b-左右的小模型规则-054)。
- 正常但比较慢的命令，有时会提醒 2 次。
- 程序自己卡死又不报错时，救得比较慢，要等到时间规则触发。
- 在 DSH 上，很慢但一直有输出的下载可能不提醒。
- 在 DSH 上，固定等 5 秒及以上一般会拦，偶尔会拦到正常的测试命令。嫌严可以把 `fixedSleepMaxSec` 调大，见[配置说明](docs/reference.zh.md#dsh-配置)。
- `nix run`、`nix develop -c` 这类由 nix 拉起的程序，真卡住了在 Pi 上也不会自动停，只提醒。
- 它只能提醒，模型不一定照做。
- 写在自定义函数或脚本里的远程等待，可能漏拦。
- 在 Pi 上，Python 的输出接 `head`、`grep -q` 或 `sed 1q` 时，仍可能误报错误码。
- 在 Linux 上只用容器测过 Pi，没在完整的 NixOS 系统上测过；DSH 没在 Linux 上测过。
- Pi 的终端界面没测过。

## 更多

- [全部规则、配置和审计日志](docs/reference.zh.md)
- [测试结果](docs/results.zh.md)
- [更新记录](CHANGELOG.md)（英文）

## 友情链接

- [LINUX DO](https://linux.do/)：中文技术社区

## 许可

[MIT](LICENSE)
