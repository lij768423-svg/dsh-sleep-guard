# Pi 的命令防卡扩展

[English](README.md) | 中文

让 [Pi](https://pi.dev) 不再卡在命令上。它只替换 `bash` 工具：不管权限，不管文件读写，也不加别的工具。

## 安装

需要 Pi 1.12.0 和 bash。优先用 `/bin/bash`，没有才从 `PATH` 里找，所以 NixOS 也能用。在 macOS 和 Linux 容器（Debian 12、官方 `nixos/nix` 镜像）里测过，没在完整的 NixOS 系统上测过：

```bash
pi install git:github.com/lij768423-svg/dsh-sleep-guard    # 加 @<标签> 固定版本
pi install ./dsh-sleep-guard                                # 从本地目录装
pi -e ./dsh-sleep-guard                                     # 只试一次
pi remove git:github.com/lij768423-svg/dsh-sleep-guard
```

不要和别的替换 `bash` 的扩展一起用。

## 做什么

- **跑之前**：语法错误、输入文件不存在、全盘搜索、超时后原样重跑、`ssh`/`bash -c`/`python -c` 里的代码有语法错误、固定时长的等待（只拦 Windows 的写法），都会拦下并给出改法。第一行写 `# 预计 300 秒，因为 <理由>` 可以放行。
- **跑的时候**：没写 `timeout` 的命令，满 90 秒先交还给模型（一直没输出是 60 秒，有报错马上，写了预计按预计的两倍），命令以 `job-1` 继续跑。同时告诉模型可能的原因和查法。
- **`guard-job wait job-1`** 等结果，**`guard-job stop job-1`** 停掉，都写在同一个 `bash` 工具里。
- **跑完**：退出码和最后几行会自动送进对话并开始新一轮，模型不用等，也不用反复查。
- **再提醒**：输出里有报错，或过了模型自己说的时间（“预计还要 4 分钟”）。一直没有输出、不占 CPU、提醒过两次的命令会自动停掉；编译、测试、下载和 nix 的构建、运行类命令不会。
- **小样本**：预计 10 分钟以上或批处理的命令，要先用 `sample` 跑一小份。同一条命令最多拦一次。
- 输出上限和 Pi 自带的 `bash` 一样：最后 2000 行或 50 KB。超出时全文另存文件，并把路径告诉模型。
- 用户自己敲的 `!命令` 不管，照 Pi 原来的方式跑。

## 配置

`~/.pi/agent/sleep-guard.json`（设了 `PI_CODING_AGENT_DIR` 就在那里），会话开始时读：

```json
{ "locale": "auto", "rules": { "nested": true, "long-run": false }, "hideSecrets": false }
```

- `locale`：`auto` 跟随你最近一条消息的语言，中文说中文，其他都说英文；看不出语言的消息（“ok”、一个路径）不改变。写 `zh` 或 `en` 就固定。系统提示里的那句说明保持第一条消息的语言，免得请求缓存失效。
- `rules`：单独开关某条规则，名字见[主说明](../README.md)。`trial` 在这里一直关着，因为已经有小样本。
- `hideSecrets`（默认关）：写 `true`，输出里像密码、密钥的内容会换成 `[已隐藏]`。它按行判断，普通代码里的 `token = …` 也会被换掉。
