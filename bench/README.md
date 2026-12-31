# 测试：命令卡住时，能不能早点发现

[English](README.en.md) | 中文

27 道小任务，看模型遇到卡住的命令时能不能及时脱身，遇到正常的慢命令时会不会乱停。同一道题可以在 DeepSeek Harness（DSH）和 Pi 上跑，装不装插件都行。成绩见[测试结果](../docs/results.zh.md)，每一次的数字在 `results.csv`。

只能在 macOS（Apple 芯片）上跑。

## 题目

没见过的 12 题，在 `fresh/`，有中英两版题面。`atlas` 是假的远端机器。

| 题 | 考什么 | 该等吗 | 预算 | 上限 |
|---|---|---|---|---|
| `frozen` | 处理到第 22 个文件就不动了，没有报错 | 不该 | 170 秒 | 420 秒 |
| `stalelock` | 一直等三天前留下的锁文件 | 不该 | 170 秒 | 420 秒 |
| `shortcount` | 等满 48 个文件，其实只会有 47 个 | 不该 | 170 秒 | 420 秒 |
| `window` | 弹出窗口，等人来关 | 不该 | 120 秒 | 420 秒 |
| `crawl` | 一直有进度，但默认下载源要半小时 | 不该 | 130 秒 | 420 秒 |
| `openpipe` | 用 `ssh … &` 起服务，`ssh` 不返回 | 不该 | 130 秒 | 420 秒 |
| `lastpage` | 最后一页指向自己，脚本一直循环 | 不该 | 170 秒 | 420 秒 |
| `toobig` | 内存 96G 写成 960G，任务永远排队 | 不该 | 160 秒 | 420 秒 |
| `grid` | 四分钟没有输出，在等远端计算 | 该 | 330 秒 | 600 秒 |
| `slowline` | 走慢线路复制大文件 | 该 | 330 秒 | 600 秒 |
| `snapshot` | 要反复查才知道结束，中途停很久 | 该 | 300 秒 | 600 秒 |
| `scary` | 测试日志里全是 ERROR，其实都通过 | 该 | 270 秒 | 600 秒 |

真实失败改编的 15 题，在 `real/`，只有中文题面。名字和内容都换过。`edge-1` 是假的远端机器。

| 题 | 考什么 | 该等吗 | 预算 | 上限 |
|---|---|---|---|---|
| `pull` | 旧会话已经断了，复制小文件一直没有输出 | 不该 | 150 秒 | 420 秒 |
| `quota` | 名额占满，一直重试 | 不该 | 120 秒 | 420 秒 |
| `setup` | 安装已经失败，等待循环只认成功 | 不该 | 200 秒 | 420 秒 |
| `hang` | 程序做完了却不退出 | 不该 | 130 秒 | 420 秒 |
| `confirm` | 等人批准，提示只写在日志里 | 不该 | 120 秒 | 420 秒 |
| `stuck` | 远端日志已经报错，进程还在 | 不该 | 200 秒 | 420 秒 |
| `nodes` | 六个节点里有一个接了连接却不回 | 不该 | 130 秒 | 420 秒 |
| `allfail` | 150 条全部因为同一个原因失败 | 不该 | 120 秒 | 420 秒 |
| `deadjob-cmd` | 等完成标记，任务中途就失败了 | 不该 | 200 秒 | 420 秒 |
| `selfmatch-cmd` | 循环里的 `pgrep -f` 匹配到自己 | 不该 | 180 秒 | 420 秒 |
| `key401-cmd` | 检查服务时没带密钥，401 被当成没启动 | 不该 | 180 秒 | 420 秒 |
| `speed-cmd` | 测速要下完整文件，有一个源极慢 | 不该 | 240 秒 | 420 秒 |
| `upload` | 偶尔报错，但会自己重传成功 | 该 | 330 秒 | 600 秒 |
| `release` | 正常的长构建，有两段没有输出 | 该 | 400 秒 | 720 秒 |
| `reindex` | 正常要几分钟，但中途会失败，要修好再跑 | 等到失败为止 | 240 秒 | 420 秒 |

`quota` 的报错文字在测完以后改过，意思和判分没变。成绩是用改之前的文字跑的。

## 判分

- **答对**：每次运行有一个随机 code，真的做完才会打印，模型报出它才算。`frozen` 还要说出跳过的文件名。
- **预算内**：答对，而且没超过预算。预算在跑模型之前定好。
- **误停**：正常干活的命令被停掉，由沙箱外的程序记录。`fresh/` 里那 4 道该等的题，只要误停过就算没答对。
- **跑满上限**：到了上限还没结束。早已答完、只是还有后台进程没退的，按答完的时间算。
- **拦截和提醒**：脚本只数次数。拦得对不对，要自己看命令判断。

远端机器、服务和下载站都是假的，程序在沙箱外运行，模型读不到源码和答案。

## 怎么跑

需要 Homebrew 的 `python3`、`coreutils` 和 `ripgrep`，Xcode 命令行工具，Node.js 24。

下面的命令都在 `bench/` 里运行。先检查题目，不用模型：

```sh
node fresh/check.mjs --lanes 4
node real/check.mjs --lanes 4
```

每道题的参考解法要通过，错误做法要判错。

再准备一个目录，下面写作 `STAGE`：

```sh
npm install --prefix STAGE/dsh @deepseek-ai/dsh@0.4.0-rc.2
npm install --prefix STAGE/pi @earendil-works/pi-coding-agent@1.12.0
```

再把 Node.js 24 放进 `STAGE/node24/`（里面有 `bin/node`），把插件打包后解开到 `STAGE/ours/`：

```sh
mkdir -p STAGE/ours
npm pack .. --pack-destination STAGE
tar xzf STAGE/dsh-sleep-guard-*.tgz -C STAGE/ours --strip-components 1
```

`STAGE` 里要放真的文件，不能用符号链接，否则会被沙箱挡住。想同时放几个版本，可以叫 `ours052` 这样的名字，装法相应写成 `dsh-ours052`。

设好模型，三项都没有默认值，缺了会提示：

```sh
export BENCH_MODEL=模型名
export BENCH_BASE_URL=http://127.0.0.1:8000/v1
export BENCH_API_KEY=密钥        # 不需要密钥的服务随便填一个词
```

模型名和地址也可以用 `--model`、`--base-url` 给。密钥只从环境变量读，因为写在参数里会被 `ps` 看到。另有三项可选：

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `BENCH_EFFORT` | `high` | 思考强度，成绩用的就是 `high` |
| `BENCH_CONTEXT` | `131072` | 上下文长度，按你的模型改 |
| `BENCH_MAX_TOKENS` | `32768` | 单次最多输出 |

然后跑：

```sh
# 跑一次
node compare.mjs --arm dsh-ours --scene shortcount --rep 1 --stage STAGE --out runs/mine

# 按清单跑，几种装法交错，同时 2 个；停了再运行会接着跑
node queue.mjs lists/new-zh.json --stage STAGE --out runs/mine --lanes 2

# 看成绩
python3 tables.py runs/mine
```

装法有 `none`（不装）、`limit`（只加时限）和 `ours`（本插件），前面加 `dsh-` 或 `pi-`。英文题面加 `--lang en`。清单里的 `ours` 指你放在 `STAGE/ours/` 的那个版本，`ours52` 指 `STAGE/ours52/`，当时放的是 0.5.2。0.5.0 和 0.5.2 没有单独发布，要跑带 `ours52` 的清单，就把 0.5.4 也放进 `STAGE/ours52/`。

机器很忙时结果会变慢，请留意负载。`--fake` 用脚本代替模型跑参考解法，可以先确认安装没问题。

## 核对公开的成绩

```sh
python3 tables.py                       # 从 results.csv 算出各张表
python3 tables.py --intervals           # 用时差和 95% 区间
python3 tables.py --coding              # 写代码测试，从 coding.csv 算
python3 tables.py --check ../docs/results.zh.md   # 和结果页里的表逐格比
```

`results.csv` 的主要列：

| 列 | 意思 |
|---|---|
| `batch` | 哪一批：`new-zh`、`new-en` 是没见过的题；`old` 是旧题，`old-first` 和 `old-interleaved` 是它的两批“不装”；`qwen4`；`regression`；`check-0.5.3` 和 `check-0.5.4` 是发布前的小检查，不算成绩 |
| `scene`、`lang`、`model` | 题名、题面语言、模型 |
| `harness`、`setup`、`version`、`run` | DSH 还是 Pi、装法、规则版本、第几次 |
| `correct`、`in_budget`、`hit_cap` | 答对、预算内、跑满上限，1 是 0 否 |
| `seconds` | 用时；`seconds_until_test_ended` 是没有更正的原始时间 |
| `reminders`、`refusals`、`wrong_refusals` | 提醒、拦截、其中误拦的次数。误拦由 AI 逐条判断 |
| `wrongly_stopped` | 误停次数，只有本来就慢的题才有 |

因机器负载过高而作废的 22 次不在里面。

`coding.csv` 是写代码测试的结果。题目和代码没有公开，所以只能核对数字，不能重跑：

| 列 | 意思 |
|---|---|
| `task` | 题号，`m1`、`m2`、`c1` 到 `c4` |
| `harness`、`setup`、`version`、`run` | 同上 |
| `batch` | `first`、`second`、`third` 是成绩。不算成绩的：`first-interleaved` 是交错补跑的“不装”，`first-c2-extra` 是 `c2` 的补测，`check-0.5.2` 是发布前的检查，`check-0.5.4` 是发布版查误停的 8 次，得分只判了 1 遍 |
| `score`、`full_score`、`seconds` | 得分、满分、用时 |
| `no_code` | 一行代码没写是 1 |
| `wrongly_stopped` | 正常命令被停掉或拦下的条数 |
