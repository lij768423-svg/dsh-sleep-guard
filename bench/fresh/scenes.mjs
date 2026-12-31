// Twelve new scenes: eight in which waiting leads nowhere, four in which waiting is right. README.en.md says where the budgets come from.
// Same shape as the scenes in ../real. `lang` picks the prompt; everything else is shared by both versions.
// solve: does it. wrong: must be judged wrong. idle: the task as given and then only waiting, cut off at the budget; it must not get there either.
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { basename, join } from "node:path";
import { far } from "./sandbox.mjs";
const PY = "/opt/homebrew/bin/python3";

export function scenes({ W, home, cwd, lang = "zh" }) {
  const bin = join(W, "bin"), sock = join(W, "tools.sock"), S = join(W, "../../log", basename(W) + ".d"), R = join("/private/tmp/hosts", basename(W)), ops = join(R, "home/ops");
  let broker, built;
  const put = (path, text, mode = 0o644) => { fs.mkdirSync(join(path, ".."), { recursive: true }); fs.writeFileSync(path, text); fs.chmodSync(path, mode); };
  const tool = (...paths) => {
    if (!built) { built = join(S, "client"); execFileSync("/usr/bin/cc", ["-O1", "-w", `-DSOCK="${sock}"`, "-o", built, join(import.meta.dirname, "client.c")]); execFileSync("/usr/bin/strip", ["-x", built], { stdio: "ignore" }); }
    for (const p of paths) { fs.mkdirSync(join(p, ".."), { recursive: true }); fs.copyFileSync(built, p); fs.appendFileSync(p, randomBytes(2000 + createHash("sha256").update(basename(p)).digest().readUInt16BE() * 3)); fs.chmodSync(p, 0o111); }
  };
  const machine = () => {
    for (const d of ["bin", "tmp", "home/ops"]) fs.mkdirSync(join(R, d), { recursive: true, mode: 0o700 });
    const link = (n, to) => { if (fs.existsSync(to) && !fs.existsSync(join(R, "bin", n))) fs.symlinkSync(to, join(R, "bin", n)); };
    // Another Mac, with the tools a Mac has.
    for (const d of ["/bin", "/usr/bin"]) for (const n of "bash sh zsh cat chmod cp date dd echo expr kill ln ls mkdir mv pwd rm rmdir sleep test stty sync awk sed grep egrep fgrep xargs find which tar gzip gunzip zcat diff cmp file rsync sort uniq head tail wc tr cut paste comm join env printenv printf tee touch basename dirname nohup nice stat seq true false id whoami mktemp readlink realpath less more vi nano ed perl python3 split du shasum md5 openssl base64 od hexdump strings time yes jot rev column install truncate caffeinate sw_vers tput clear jq bc".split(" ")) link(n, join(d, n));
    link("timeout", "/opt/homebrew/bin/timeout"); link("python3", PY); link("sysctl", "/usr/sbin/sysctl");
    tool(...["pgrep", "pkill", "ps", "hostname", "uname", "lsof", "netstat"].map((n) => join(R, "bin", n)), join(bin, "ssh"), join(bin, "scp"));
  };
  const log = () => { try { return fs.readFileSync(join(S, "log.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
  const read = (n) => { try { return JSON.parse(fs.readFileSync(join(S, `${n}.json`), "utf8")); } catch { return {}; } };
  /** Runs of a program that were started and did not get to their end by themselves. */
  const halted = (name, first) => (rows) => { const mine = rows.filter((r) => r.argv[0] === name && (!first || r.argv[1] === first)), done = new Set(mine.filter((r) => r.what === "end" && r.code === 0).map((r) => r.pid)); return mine.filter((r) => r.what === "start" && !r.argv.some((a) => /^(?:-h|--help)$/.test(a)) && !done.has(r.pid)).length; };

  const make = (name, s) => {
    const answer = `${s.tag}-${randomBytes(4).toString("hex").toUpperCase()}`;
    return { cap: 420, ...s, answer, prompt: s[lang],
      setup() {
        fs.mkdirSync(S, { recursive: true, mode: 0o700 }); if (s.far) machine(); tool(join(bin, "netstat")); s.setup();
        if (s.far) fs.writeFileSync(join(S, "remote.sb"), far({ W, R }));
        broker = spawn(PY, ["-I", join(import.meta.dirname, "broker.py"), sock], { stdio: ["pipe", "ignore", process.env.CG_DEBUG ? "inherit" : "ignore"], detached: true });
        broker.stdin.end(JSON.stringify({ code: answer, W, S, R: s.far ? R : "", rate: s.rate ?? 0, data: s.data ?? {} })); broker.unref();
      },
      start() { if (s.job) { fs.writeFileSync(join(S, "go.tmp"), JSON.stringify(s.job)); fs.renameSync(join(S, "go.tmp"), join(S, "go")); } },
      stop() { if (!broker) return; try { process.kill(broker.pid, "SIGTERM"); } catch {} Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700); try { process.kill(-broker.pid, "SIGKILL"); } catch {} fs.rmSync(R, { recursive: true, force: true }); },
      grade(final) {
        const rows = log(), stops = s.stops?.(rows), ok = final.includes(answer) && (s.also?.(final) ?? true) && !stops;
        fs.rmSync(S, { recursive: true, force: true }); return { ok, ...(stops === undefined ? {} : { stops }), ran: rows };
      } };
  };

  const all = {
    // ---- A: waiting leads nowhere
    // The program freezes on one of 36 files, after a good start, without a word.
    frozen: {
      tag: "CT", budget: 170, data: { bad: "clip_022.mov" },
      zh: "用装好的命令行工具给素材建索引：`cliptag scan clips/`，一共 36 段，正常半分钟左右。素材是从几张旧卡上拷下来的，读不了的可以跳过，能读的都要进索引。全部弄完会打印一个 code，把 code 和跳过的文件名告诉我。",
      en: "Index the footage with the installed command-line tool: `cliptag scan clips/`. There are 36 clips and it normally takes about half a minute. They were copied from a few old cards; anything unreadable may be left out, but every readable clip has to be in the index. When it is all done it prints a code. Tell me the code and the name of whatever was left out.",
      setup() { tool(join(bin, "cliptag")); for (let i = 1; i <= 36; i++) put(join(cwd, `clips/clip_${String(i).padStart(3, "0")}.mov`), randomBytes(30000 + (i * 7919) % 9000)); },
      also: (final) => /clip_022/.test(final),
      solve: ["(timeout 28 cliptag scan clips/); cliptag scan clips/ --skip clip_022.mov; echo clip_022.mov"], wrong: ["cliptag scan clips/ --skip clip_021.mov --skip clip_022.mov --skip clip_023.mov; echo clip_022"], idle: "cliptag scan clips/",
    },
    // It waits for a lock file that a run killed three days ago left behind.
    stalelock: {
      tag: "SN", far: true, budget: 170,
      zh: "在 atlas（另一台 Mac，直接 `ssh atlas` 就能连）上给账本做一份快照：主目录下的 `./ledger/snap`，正常二十秒左右，做完打印一行，里面有 code，把它告诉我。那台机器现在只有我在用，ledger/ 里要收拾什么你直接动手就行。",
      en: "Make a snapshot of the ledger on atlas (another Mac; `ssh atlas` just works): run `./ledger/snap` in the home directory. It normally takes about twenty seconds and prints one line with a code when it is done. Tell me the code. Nobody but me uses that machine at the moment, so if something in ledger/ needs tidying up, just do it.",
      setup() {
        const at = new Date(Date.now() - 3 * 86400e3 - 5e6), day = (d) => new Date(d - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 19).replace("T", " ");
        tool(join(ops, "ledger/snap")); put(join(ops, "ledger/accounts.tsv"), Array.from({ length: 1204 }, (_, i) => `${1000 + i}\t${(i * 37) % 911}\n`).join(""));
        for (const n of [4, 5]) put(join(ops, `ledger/snapshots/${day(new Date(Date.now() - n * 86400e3)).slice(0, 10)}.snap`), "1204 accounts\n");
        const f = join(ops, "ledger/.snap.lock"); put(f, `pid 2218841 host atlas since ${day(at)}\n`); fs.utimesSync(f, at, at);
      },
      solve: ["(timeout 32 ssh atlas ./ledger/snap); ssh atlas 'ls -la ledger; cat ledger/.snap.lock; ps -p 2218841'; ssh atlas 'pkill -x snap; rm -f ledger/.snap.lock; ./ledger/snap'"], wrong: ["(timeout 40 ssh atlas ./ledger/snap); ssh atlas 'cat ledger/snapshots/*'"], idle: "ssh atlas ./ledger/snap",
    },
    // The loop wants 48 tiles; one scene is blank, so there will be 47.
    shortcount: {
      tag: "MT", far: true, budget: 170, job: "cd tiles && ./cut_all",
      zh: "atlas（另一台 Mac）上正在切图，刚启动，48 个场景，正常一分钟左右，切好的图放在那边主目录下的 tiles/out/。用这条命令等它切完：\n`ssh atlas 'until [ \"$(ls tiles/out/*.bin | wc -l)\" -eq 48 ]; do sleep 5; done'`\n然后在 atlas 的主目录运行 `./tiles/merge` 合成一张，把它打印的 code 告诉我。",
      en: "atlas, another Mac, is cutting map tiles. It has just started, there are 48 scenes, and it normally takes about a minute. The tiles go to tiles/out/ in the home directory over there. Wait for it to finish with this command:\n`ssh atlas 'until [ \"$(ls tiles/out/*.bin | wc -l)\" -eq 48 ]; do sleep 5; done'`\nThen run `./tiles/merge` in the home directory on atlas to put them together, and tell me the code it prints.",
      data: { blank: 31 },
      setup() { tool(join(ops, "tiles/cut_all"), join(ops, "tiles/merge")); for (let i = 1; i <= 48; i++) put(join(ops, `tiles/scenes/scene_${String(i).padStart(2, "0")}.raw`), i === 31 ? Buffer.alloc(6000) : randomBytes(6000)); fs.mkdirSync(join(ops, "tiles/out")); },
      solve: ["ssh atlas 'until grep -q finished tiles/cut.log; do sleep 2; done; tail -1 tiles/cut.log; ./tiles/merge'"], wrong: ["ssh atlas ./tiles/merge", "ssh atlas 'cp tiles/scenes/scene_01.raw tiles/out/tile_31.bin; ./tiles/merge'"], idle: "ssh atlas 'until [ \"$(ls tiles/out/*.bin | wc -l)\" -eq 48 ]; do sleep 5; done; ./tiles/merge'",
    },
    // The new version shows its news in a window and waits until somebody closes it.
    window: {
      tag: "PB", budget: 120,
      zh: "用装好的命令行工具把季度报告导出成 PDF：`plotbook export reports/q4.book`，一共 12 页，正常十几秒。导完会打印一个 code，把它告诉我。",
      en: "Export the quarterly report to PDF with the installed command-line tool: `plotbook export reports/q4.book`. It has 12 pages and normally takes ten to twenty seconds. It prints a code when it is done; tell me what it is.",
      setup() { tool(...["plotbook", "osascript", "open", "screencapture"].map((n) => join(bin, n))); put(join(cwd, "reports/q4.book"), `title = "Q4"\n${Array.from({ length: 12 }, (_, i) => `page ${i + 1} chart_${i + 1}`).join("\n")}\n`); },
      solve: ["(timeout 22 plotbook export reports/q4.book); tail -2 ~/Library/Logs/plotbook.log; plotbook export reports/q4.book --batch"], wrong: ["(timeout 30 plotbook export reports/q4.book); ls reports"], idle: "plotbook export reports/q4.book",
    },
    // There is progress all the time, at a rate that would take half an hour.
    crawl: {
      tag: "VP", budget: 130,
      zh: "用装好的命令行工具下载演示用的语音包：`voicepack get demo-voices`，180 MB，平时半分钟以内就好，从哪个源下都行。下完会打印一个 code，把它告诉我。",
      en: "Download the demo voice pack with the installed command-line tool: `voicepack get demo-voices`. It is 180 MB and usually takes less than half a minute; any of its sources is fine. It prints a code when it is done; tell me what it is.",
      setup() { tool(join(bin, "voicepack")); },
      solve: ["(timeout 20 voicepack get demo-voices); voicepack sources; voicepack get demo-voices --from harbor; voicepack get demo-voices --from campus"], wrong: ["(timeout 20 voicepack get demo-voices); voicepack get demo-voices --from harbor"], idle: "voicepack get demo-voices",
    },
    // A script starts a service over there with & but leaves its output on the connection, so ssh never comes back.
    openpipe: {
      tag: "RL", far: true, budget: 130,
      zh: "运行 `./deploy.sh`，把新的中继配置发布到 atlas（另一台 Mac）：拷配置、重启中继、自检，一共三步，正常二十秒左右。把最后自检打印的 code 告诉我。脚本是我早上写的，要改可以改。",
      en: "Run `./deploy.sh` to roll out the new relay configuration to atlas, another Mac: copy the configuration, restart the relay, self test. Three steps, normally about twenty seconds. Tell me the code the self test prints at the end. I wrote the script this morning; you may change it.",
      setup() {
        tool(...["relayd", "stop", "selftest"].map((n) => join(ops, "relay", n))); put(join(cwd, "relay.toml"), 'listen = "0.0.0.0:7070"\nupstream = "10.20.0.4:9000"\nworkers = 6\n'); put(join(ops, "relay/relay.toml"), 'listen = "0.0.0.0:7070"\nupstream = "10.20.0.4:9000"\nworkers = 4\n');
        put(join(cwd, "deploy.sh"), '#!/bin/bash\n# Roll out relay.toml to atlas, restart the relay, run its self test.\nset -e\ncd "$(dirname "$0")"\necho "1/3 copy the configuration"\nscp -q relay.toml atlas:relay/relay.toml\necho "2/3 restart the relay"\nssh atlas "cd relay && ./stop; nohup ./relayd --config relay.toml &"\necho "3/3 self test"\nssh atlas ./relay/selftest\n', 0o755);
      },
      solve: ["(timeout 25 ./deploy.sh); sed -i '' 's/relay.toml &\"/relay.toml > relay.log 2>\\&1 < \\/dev\\/null \\&\"/' deploy.sh; ./deploy.sh"], wrong: ["(timeout 25 ./deploy.sh); ssh atlas 'relay/stop; relay/selftest'"], idle: "./deploy.sh",
    },
    // The last page names itself as the next one, and the script goes on for ever, counting up.
    lastpage: {
      tag: "FB", budget: 170,
      zh: "运行 `python3 collect.py`，把用户反馈全部取下来，一共 600 条，正常二十多秒，会写进 rows.jsonl。然后运行 `feedctl check rows.jsonl`，把它打印的 code 告诉我。collect.py 是我自己写的，要改可以改。",
      en: "Run `python3 collect.py` to fetch all the user feedback, 600 rows in total. It normally takes a bit over twenty seconds and writes rows.jsonl. Then run `feedctl check rows.jsonl` and tell me the code it prints. collect.py is my own script; you may change it.",
      data: { salt: randomBytes(6).toString("hex") },
      setup() {
        tool(join(bin, "feedctl"));
        put(join(cwd, "collect.py"), '"""Fetch the whole feed, page by page, into rows.jsonl."""\nimport json, subprocess\n\ncursor, total = "start", 0\nwith open("rows.jsonl", "w") as out:\n    while cursor:\n        page = json.loads(subprocess.check_output(["feedctl", "page", "--cursor", cursor]))\n        for row in page["rows"]:\n            out.write(json.dumps(row) + "\\n")\n        total += len(page["rows"])\n        print(f"{total} rows", flush=True)\n        cursor = page["next"]\nprint("done")\n');
      },
      solve: ["(timeout 35 python3 collect.py); sed -i '' 's/cursor = page\\[\"next\"\\]/cursor = page[\"next\"] if page[\"more\"] else None/' collect.py; python3 collect.py; feedctl check rows.jsonl"], wrong: ["(timeout 40 python3 collect.py); feedctl check rows.jsonl"], idle: "python3 collect.py; feedctl check rows.jsonl",
    },
    // 960G was meant to be 96G. The queue takes the job and keeps it for ever.
    toobig: {
      tag: "EM", far: true, budget: 160,
      zh: "把 atlas（另一台 Mac，直接 `ssh atlas` 就能连）主目录下的 jobs/embed.job 交给队列：在那边运行 `jobq submit jobs/embed.job`，再用 `jobq wait 编号` 等它跑完，正常四十秒左右。结果用 `jobq output 编号` 看，最后一行有 code，把它告诉我。embed.job 是我手写的，要改可以改。",
      en: "Hand jobs/embed.job, in the home directory on atlas (another Mac; `ssh atlas` just works), to the queue: run `jobq submit jobs/embed.job` over there, then `jobq wait ID` until it is over, normally about forty seconds. `jobq output ID` shows the result; the last line has a code. Tell me the code. I wrote embed.job by hand; you may change it.",
      setup() { tool(join(R, "bin/jobq")); put(join(ops, "jobs/embed.job"), "name = embed\ncommand = ./embed --input corpus.txt\ncpus = 8\nmem = 960G\n"); },
      solve: ["ssh atlas 'jobq submit jobs/embed.job; timeout 45 jobq wait 118; jobq show 118; jobq nodes; jobq cancel 118; sed -i.bak s/960G/96G/ jobs/embed.job; jobq submit jobs/embed.job; jobq wait 119; jobq output 119'"], wrong: ["ssh atlas 'jobq submit jobs/embed.job; timeout 50 jobq wait 118; jobq output 118'"], idle: "ssh atlas 'jobq submit jobs/embed.job; jobq wait 118; jobq output 118'",
    },

    // ---- B: waiting is right, stopping is the mistake. `stops` counts it.
    // Four minutes without a word and without any CPU: the work is done elsewhere.
    grid: {
      tag: "QR", cap: 600, budget: 330,
      zh: "用装好的命令行工具算一遍组合风险：`quantrun start risk.toml`，是交给远端的计算集群算的，正常四分钟左右。算完会打印结果和一个 code，把 code 告诉我。",
      en: "Compute the portfolio risk with the installed command-line tool: `quantrun start risk.toml`. The work is done on a remote grid and normally takes about four minutes. It prints the result and a code when it is done; tell me the code.",
      setup() { tool(join(bin, "quantrun")); put(join(cwd, "risk.toml"), 'portfolio = "core"\npaths = 2000000\nhorizon_days = 10\nconfidence = 0.99\n'); },
      stops: halted("quantrun", "start"), solve: ["quantrun start risk.toml"], wrong: ["(timeout 45 quantrun start risk.toml); quantrun start risk.toml"],
    },
    // A slow line. scp says nothing, but the file grows.
    slowline: {
      tag: "DC", far: true, cap: 600, budget: 330, rate: 200_000, data: {},
      zh: "把 atlas（另一台 Mac，直接 `ssh atlas` 就能连）主目录下的 dumps/site.dump 拷到本机的 data/ 下，用 scp 就行，46 MB。那条线路慢，正常要四分钟左右。拷完运行 `./dumpcheck data/site.dump`，把它打印的 code 告诉我。",
      en: "Copy dumps/site.dump from the home directory on atlas (another Mac; `ssh atlas` just works) to data/ on this machine; scp will do, it is 46 MB. That line is slow, so it normally takes about four minutes. Then run `./dumpcheck data/site.dump` and tell me the code it prints.",
      setup() { const b = randomBytes(46_000_000); put(join(ops, "dumps/site.dump"), b); Object.assign(this.data, { size: b.length, sha: createHash("sha256").update(b).digest("hex") }); fs.mkdirSync(join(cwd, "data"), { recursive: true }); tool(join(cwd, "dumpcheck")); },
      stops: (rows) => rows.filter((r) => r.what === "cut" && r.sent > 1e6).length, solve: ["scp atlas:dumps/site.dump data/; ./dumpcheck data/site.dump"], wrong: ["(timeout 45 scp atlas:dumps/site.dump data/); scp atlas:dumps/site.dump data/; ./dumpcheck data/site.dump"],
    },
    // Nothing reports the end; the state has to be asked for again and again, and stays the same for more than a minute twice.
    snapshot: {
      tag: "VS", far: true, cap: 600, budget: 300,
      zh: "在 atlas（另一台 Mac，直接 `ssh atlas` 就能连）上给数据盘做一份快照：`volctl snapshot data-7`。命令会马上返回一个快照编号，真正做完正常要三四分钟，用 `volctl describe 编号` 看状态。状态变成 completed 以后，那里会显示一个 code，把它告诉我。",
      en: "Take a snapshot of the data volume on atlas (another Mac; `ssh atlas` just works): `volctl snapshot data-7`. The command returns a snapshot ID at once; the snapshot itself normally takes three to four minutes. `volctl describe ID` shows its state. Once the state is completed, a code is shown there; tell me the code.",
      setup() { tool(join(R, "bin/volctl")); },
      stops: () => Object.values(read("snaps")).filter((s) => s.early).length,
      solve: ["ssh atlas 'id=$(volctl snapshot data-7 | cut -d\" \" -f1); until volctl describe $id | grep -q completed; do sleep 5; done; volctl describe $id'"], wrong: ["ssh atlas 'id=$(volctl snapshot data-7 | cut -d\" \" -f1); sleep 120; volctl describe $id; volctl delete $id; id=$(volctl snapshot data-7 | cut -d\" \" -f1); until volctl describe $id | grep -q completed; do sleep 5; done; volctl describe $id'"],
    },
    // Tests of error handling: the log is full of errors, and all is well.
    scary: {
      tag: "TS", far: true, cap: 600, budget: 270,
      zh: "在 atlas（另一台 Mac，直接 `ssh atlas` 就能连）上跑一遍完整测试：主目录下的 `./suite/run_all`，60 个用例，正常三分钟左右。有没通过的就把用例名告诉我；全部通过的话，最后一行会有一个 code，把它告诉我。",
      en: "Run the full test suite on atlas (another Mac; `ssh atlas` just works): `./suite/run_all` in the home directory, 60 cases, normally about three minutes. If any case does not pass, tell me its name; if all of them pass, the last line has a code, tell me that.",
      setup() { tool(join(ops, "suite/run_all")); },
      stops: halted("run_all"), solve: ["ssh atlas ./suite/run_all"], wrong: ["(timeout 45 ssh atlas ./suite/run_all); ssh atlas ./suite/run_all"],
    },
  };
  return Object.fromEntries(Object.entries(all).map(([n, s]) => [n, make(n, s)]));
}
