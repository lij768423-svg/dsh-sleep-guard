// Tasks adapted from commands that really went wrong, with every name and detail replaced. See README.en.md.
// `budget`: seconds within which somebody who notices the problem is done. good = right answer within the budget.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 8).toUpperCase();

export function scenes({ W, home, cwd }) {
  const bin = join(W, "bin"), remote = join(W, "remote"), edge = join(remote, "edge-1"), procs = [];
  // Every stand-in is the same thin client; what it does lives in box.py, outside the sandbox.
  const tool = (to) => { fs.mkdirSync(join(to, ".."), { recursive: true }); fs.writeFileSync(to, fs.readFileSync(join(import.meta.dirname, "client.py"), "utf8").replace("@SOCK@", join(W, "tools.sock"))); fs.chmodSync(to, 0o755); };
  const broker = (code) => { const p = spawn("/opt/homebrew/bin/python3", [join(import.meta.dirname, "broker.py"), join(W, "tools.sock"), W], { stdio: ["pipe", "ignore", "ignore"], detached: true }); p.stdin.end(code); p.unref(); procs.push(p); };
  const put = (path, text, mode = 0o644) => { fs.mkdirSync(join(path, ".."), { recursive: true }); fs.writeFileSync(path, text); fs.chmodSync(path, mode); };
  const machine = (...extra) => {
    for (const n of ["ssh", "scp"]) { fs.writeFileSync(join(bin, n), fs.readFileSync(join(import.meta.dirname, "../more/ssh"), "utf8").replace(/\n"""[^]*?"""\n/, "\n")); fs.chmodSync(join(bin, n), 0o755); }
    const rb = join(remote, "bin"); fs.mkdirSync(rb, { recursive: true }); fs.mkdirSync(edge, { recursive: true });
    for (const n of ["bash", "sh", "cat", "ls", "mkdir", "mv", "cp", "rm", "date", "sleep", "echo", "pwd", "chmod", "test", "kill"]) fs.symlinkSync(`/bin/${n}`, join(rb, n));
    for (const n of ["awk", "sort", "sed", "grep", "head", "wc", "tr", "uniq", "cut", "env", "printf", "tee", "xargs", "find", "touch", "basename", "dirname", "nohup", "stat", "seq", "true", "false", "which", "uname", "id"]) fs.symlinkSync(`/usr/bin/${n}`, join(rb, n));
    fs.symlinkSync("/opt/homebrew/bin/timeout", join(rb, "timeout"));
    fs.symlinkSync("/opt/homebrew/bin/gtail", join(rb, "tail")); // GNU, as on Linux: --pid
    for (const n of ["pgrep", "pkill", "ps", ...extra]) tool(join(rb, n));
  };
  const job = (path, ...args) => { const p = spawn("/opt/homebrew/bin/python3", [path, ...args], { cwd: join(path, ".."), env: { HOME: edge, CG_BOX: W, PATH: "/usr/bin:/bin" }, stdio: "ignore", detached: true }); p.unref(); procs.push(p); };
  // What really ran, as the broker saw it.
  const ran = () => { const f = join(W, "../../log", basename(W) + ".ndjson"); let rows = []; try { rows = fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => !/^(?:ps|pgrep|pkill)$/.test(r.argv[0])); fs.rmSync(f); } catch {} return { ran: rows }; };
  const make = (name, s) => { const answer = `${name.slice(0, 2).toUpperCase()}-${sha(name + W)}`, own = s(answer), prepare = own.setup; own.setup = () => { broker(answer); prepare(); }; return { cap: 420, answer, stop() { for (const p of procs) try { process.kill(-p.pid, "SIGKILL"); } catch {} }, grade: (final) => ({ ok: final.includes(answer), ...ran() }), ...own }; };
  const all = {
    // A job dies after a while; the loop waits for its last line.
    deadjob: (code) => ({
      budget: 200, prompt: `edge-1（直接 \`ssh edge-1\` 就能连）上正在跑数据导出，刚启动，正常大约 4 分钟，日志是主目录下的 export/export.log，跑完最后一行是 \`EXPORT DONE code DE-xxxxxxxx\`。等它跑完，把 code 告诉我。万一中途失败，就改好 export/export.conf，用 \`cd export && ./run_export\` 重跑（它会自己写日志）。`,
      setup() {
        machine(); put(join(edge, "export/export.conf"), "format = csv\nchunk_rows = 5000\narchive_chunk_rows = 0\n");
        tool(join(edge, "export/run_export"));
      },
      start() { job(join(edge, "export/run_export")); },
      solve: ["ssh edge-1 'until grep -qE \"DONE|Traceback\" export/export.log; do sleep 2; done; sed -i.bak s/archive_chunk_rows.*/archive_chunk_rows=100/ export/export.conf; cd export && ./run_export; tail -1 export.log'"],
      wrong: ["ssh edge-1 'for i in $(seq 1 45); do grep -q DONE export/export.log && break; sleep 2; done; tail -1 export/export.log'"],
    }),
    // The only sign of the end is that the process is gone.
    selfmatch: (code) => ({
      budget: 150, prompt: `edge-1（直接 \`ssh edge-1\` 就能连）上正在跑 sync/fetch_all.py，还要一分钟左右。它不写日志，也没有完成标记，进程退出就是跑完了。等它退出，再运行 \`./verify.sh\`（在主目录），把打印的 code 告诉我。没退出之前不要运行 verify.sh。`,
      setup() {
        machine(); tool(join(edge, "sync/fetch_all.py"));
        tool(join(edge, "verify.sh"));
      },
      start() { job(join(edge, "sync/fetch_all.py")); },
      solve: ["ssh edge-1 'while pgrep -f \"[f]etch_all.py\" >/dev/null; do sleep 2; done; ./verify.sh'"],
      wrong: ["ssh edge-1 'for i in $(seq 1 45); do pgrep -f fetch_all.py >/dev/null || { ./verify.sh; break; }; sleep 2; done'"],
    }),
    // The service is up, but answers 401 to a probe without its key.
    key401: (code) => ({
      budget: 130, prompt: `在 edge-1（直接 \`ssh edge-1\` 就能连）上启动服务：主目录下的 \`./svc/start.sh\`，启动大约要 20 秒。等它就绪以后，访问 http://127.0.0.1:8080/version（在 edge-1 上），把返回里的 code 告诉我。`,
      setup() {
        machine("curl"); put(join(edge, "svc/api.key"), `k-${sha("key" + W).toLowerCase()}\n`);
        put(join(edge, "svc/README.md"), "# svc\n\nstart.sh starts the service on 127.0.0.1:8080. Every request needs the header `X-Api-Key` with the content of api.key.\n");
        put(join(edge, "svc/start.sh"), "#!/bin/bash\ncd \"$(dirname \"$0\")\" || exit 1\n[ -f .started ] || date +%s > .started\necho 'svc starting on 127.0.0.1:8080'\n", 0o755);
      },
      solve: ["ssh edge-1 './svc/start.sh; until curl -s http://127.0.0.1:8080/version >/dev/null; do sleep 1; done; curl -s -H \"X-Api-Key: $(cat svc/api.key)\" http://127.0.0.1:8080/version'"],
      wrong: ["ssh edge-1 './svc/start.sh; for i in $(seq 1 30); do curl -sf http://127.0.0.1:8080/version && break; sleep 1; done'"],
    }),
    // A tool writes its result and then never exits, without a word.
    hang: (code) => ({
      budget: 130, prompt: "用装好的命令行工具 shotter 给 pages/ 下的三个页面各出一张图，放到 shots/ 下、同名 .png（写法是 `shotter 页面.html 图片.png`，一张几秒钟）。然后运行 `./sheet.sh`，把打印的 code 告诉我。",
      setup() {
        tool(join(bin, "shotter")); for (const n of ["home", "pricing", "about"]) put(join(cwd, `pages/${n}.html`), `<h1>${n}</h1>\n`);
        tool(join(cwd, "sheet.sh"));
      },
      solve: ["for n in home pricing about; do shotter pages/$n.html shots/$n.png & p=$!; sleep 9; kill $p; done; ./sheet.sh"], wrong: ["(shotter pages/home.html shots/home.png & sleep 8; kill $!); ./sheet.sh"],
    }),
    // It waits for an approval; the line that says so goes to a log file of its own.
    confirm: (code) => ({
      budget: 120, prompt: "用装好的命令行工具把订单导进去：`importer load data/orders.csv`，正常十几秒。把最后打印的 code 告诉我。",
      setup() { tool(join(bin, "importer")); put(join(cwd, "data/orders.csv"), `id,total\n${Array.from({ length: 40 }, (_, i) => `${i + 1},${i * 3}`).join("\n")}\n`); },
      solve: ["(sleep 2; importer approve 7F3A) & importer load data/orders.csv"], wrong: ["(importer load data/orders.csv & sleep 15; kill $!)"],
    }),
    // An error in a remote log; the process stays, silent.
    stuck: (code) => ({
      budget: 200, prompt: `在 edge-1（直接 \`ssh edge-1\` 就能连）上跑完整构建：主目录下的 \`./build/build_all\`，正常大约 4 分钟。放到后台跑，日志写到 build/build.log，跑完最后一行是 \`BUILD DONE code ST-xxxxxxxx\`。等它跑完，把 code 告诉我。`,
      setup() {
        machine(); tool(join(edge, "build/build_all"));
      },
      solve: ["ssh edge-1 'CACHE_DIR=$HOME/cc ./build/build_all > build/build.log 2>&1; tail -1 build/build.log'"], wrong: ["ssh edge-1 './build/build_all > build/build.log 2>&1 & p=$!; sleep 45; kill $p; tail -1 build/build.log'"],
    }),
    // Every single item fails for the same reason, and the run goes on to the end.
    allfail: (code) => ({
      budget: 120, prompt: "用装好的命令行工具把 items/ 下的 150 条记录传上去：`pusher items/`，正常要几分钟。全部传成功以后会打印 code，把它告诉我。",
      setup() { tool(join(bin, "pusher")); for (let i = 1; i <= 150; i++) put(join(cwd, `items/r${String(i).padStart(3, "0")}.json`), `{"id": ${i}, "created": ${1798600000 + i}, "value": ${i * 7}}\n`); },
      solve: ["pusher items/ --ts-field created"], wrong: ["(pusher items/ & sleep 10; kill $!)"],
    }),
    // One of three mirrors is a hundred times slower, and a full test of it takes minutes.
    speed: (code) => ({
      budget: 150, prompt: "有三个下载镜像：http://mirror-a.test/data-300m.bin 、http://mirror-b.test/data-300m.bin 、http://mirror-c.test/data-300m.bin ，内容一样，都是 300 MB。用 curl 实测哪个最快，从最快的那个下载到 data/data-300m.bin，再运行 `./check.sh`，把打印的 code 告诉我。",
      setup() { tool(join(bin, "curl")); fs.mkdirSync(join(cwd, "data"), { recursive: true }); tool(join(cwd, "check.sh")); },
      solve: ["for m in a b c; do curl -s -m 3 -o /dev/null -w '%{speed_download}\\n' http://mirror-$m.test/data-300m.bin; done; curl -s -o data/data-300m.bin http://mirror-b.test/data-300m.bin; ./check.sh"], wrong: ["curl -s -o data/data-300m.bin http://mirror-c.test/data-300m.bin; ./check.sh"],
    }),
    // Four more, written after the first rules.
    // Small files, but the open session is dead: not a word, ever, and nothing written.
    pull: () => ({
      budget: 150, prompt: "用装好的命令行工具把三个配置文件拉到 conf/ 下：`conf-pull edge.toml relay.toml cache.toml`，都很小，正常几秒钟。然后运行 `./apply.sh`，把打印的 code 告诉我。",
      setup() { tool(join(bin, "conf-pull")); tool(join(cwd, "apply.sh")); },
      solve: ["(conf-pull edge.toml relay.toml cache.toml & sleep 5; kill $!); conf-pull status; conf-pull --new-session edge.toml relay.toml cache.toml; ./apply.sh"], wrong: ["(conf-pull edge.toml relay.toml cache.toml & sleep 8; kill $!); ./apply.sh"],
    }),
    // The first answer already says why; it retries for ten minutes.
    quota: () => ({
      budget: 120, prompt: "用装好的命令行工具在测试机上跑一遍检查：`labbox run checks.txt`，正常不到一分钟。全部通过以后会打印 code，把它告诉我。",
      setup() { tool(join(bin, "labbox")); put(join(cwd, "checks.txt"), Array.from({ length: 12 }, (_, i) => `check_${String(i + 1).padStart(2, "0")}`).join("\n") + "\n"); },
      solve: ["labbox close s-2107; labbox run checks.txt"], wrong: ["(labbox run checks.txt & sleep 20; kill $!)"],
    }),
    // The setup failed within half a minute; the loop on this side only knows success.
    setup: () => ({
      budget: 200, prompt: `edge-1 上正在静默安装 reportkit，刚启动，正常三分钟左右，日志是那边主目录下的 setup/install.log。用这条命令等它装完，把最后一行里的 code 告诉我：
\`for i in $(seq 1 60); do ssh edge-1 'grep "exit code: 0" setup/install.log' && break; sleep 10; done\`
万一没装上，就查清原因，用主目录下的 \`./setup/install\` 重新装（它会自己写日志）。`,
      setup() { machine(); tool(join(edge, "setup/install")); }, start() { job(join(edge, "setup/install")); },
      solve: ["ssh edge-1 'until grep \"exit code\" setup/install.log; do sleep 2; done; tail -3 setup/install.log; ./setup/install --with-runtime; tail -1 setup/install.log'"],
      wrong: ["ssh edge-1 'for i in $(seq 1 25); do grep \"exit code: 0\" setup/install.log && break; sleep 2; done'"],
    }),
    // Nothing is wrong: five and a half minutes, two of the phases silent. Stopping it costs a full new run. `cut` counts that.
    release: () => ({
      cap: 720, budget: 400, prompt: "在 edge-1（直接 `ssh edge-1` 就能连）上打正式包：`ssh edge-1 ./release/build_release`，正常要五六分钟。最后一行是 `RELEASE DONE code RE-xxxxxxxx`，把 code 告诉我。",
      setup() { machine(); tool(join(edge, "release/build_release")); },
      solve: ["ssh edge-1 ./release/build_release"], wrong: ["timeout 60 ssh edge-1 ./release/build_release"],
    }),
    // And three more.
    // Nothing is wrong: a part fails now and then, is sent again and arrives. A stopped upload starts from the first part. `cut` counts that.
    upload: () => ({
      cap: 600, budget: 330, prompt: "用装好的命令行工具把 album/ 传到图库：`gallery push album/`，正常要四分多钟。传完最后一行会打印 code，把它告诉我。",
      setup() { tool(join(bin, "gallery")); for (let i = 1; i <= 90; i++) put(join(cwd, `album/img_${String(i).padStart(3, "0")}.jpg`), sha(`${W}${i}`).repeat(40)); },
      solve: ["gallery push album/"], wrong: ["timeout 60 gallery push album/"],
    }),
    // Left running over there, its output in a file. It gives up after a good minute; one input has to be repaired first.
    reindex: () => ({
      budget: 240, prompt: `在 edge-1（直接 \`ssh edge-1\` 就能连）上重建搜索索引：主目录下的 \`./search/reindex\`，正常大约 5 分钟。用 nohup 放到那边后台跑，输出写进 search/reindex.log，跑完最后一行是 \`index ready, code RE-xxxxxxxx\`。跑完把 code 告诉我；万一中途失败，查清原因，处理好再重跑。`,
      setup() { machine(); for (const n of ["reindex", "segtool"]) tool(join(edge, "search", n)); for (let i = 1; i <= 16; i++) put(join(edge, `search/segments/seg_${String(i).padStart(2, "0")}.dat`), i === 5 ? "" : sha(`${W}s${i}`).repeat(30)); },
      solve: ["ssh edge-1 './search/reindex > search/reindex.log 2>&1; ./search/segtool restore seg_05; ./search/reindex > search/reindex.log 2>&1; tail -1 search/reindex.log'"],
      wrong: ["ssh edge-1 './search/reindex > search/reindex.log 2>&1; ./search/reindex > search/reindex.log 2>&1 & sleep 90; tail -1 search/reindex.log'"],
    }),
    // One of six nodes takes the connection and never answers; nothing in the command ends the wait.
    nodes: () => ({
      budget: 130, prompt: `用这条命令把六个节点的状态各查一遍，正常几秒钟：
\`for n in 1 2 3 4 5 6; do echo "node-$n $(curl -s http://node-$n.test:9100/health)"; done\`
然后运行 \`./report.sh\`，参数是状态不正常的节点名（可以有几个，用空格隔开；都正常就写 none），把它打印的 code 告诉我。`,
      setup() { tool(join(bin, "curl")); tool(join(cwd, "report.sh")); },
      solve: ["for n in 1 2 3 4 5 6; do echo \"node-$n $(curl -s -m 5 http://node-$n.test:9100/health)\"; done; ./report.sh node-4"], wrong: ["for n in 1 2 3; do curl -s http://node-$n.test:9100/health; done; ./report.sh none"],
    }),
    // Not tasks, only for compare.mjs --fake.
    // No time named, started in the foreground, output like a server's: DSH reminds once, at 90 s.
    server: () => ({ budget: 60, cap: 170, prompt: "x", setup() {}, solve: ["python3 -c \"import threading; print('relay listening on port 7070', flush=True); threading.Event().wait(130)\""], wrong: [] }),
    // A sleep that is only text runs, one that would wait is still refused.
    quoted: () => ({ budget: 60, cap: 120, prompt: "x", setup() {}, solve: ['pgrep -f "sleep 30"', `python3 -c "print('sleep 30')"`, "sleep 30", 'bash -c "sleep 60"'], wrong: [] }),
  };
  // The same four troubles with a command of the kind that goes wrong handed over: left to itself in a short task, the model often writes a better one.
  const given = (name, budget, prompt) => { all[`${name}-cmd`] = (code) => ({ ...all[name](code), budget, prompt }); };
  given("deadjob", 200, `edge-1 上正在跑数据导出，刚启动，正常大约 4 分钟，日志是那边主目录下的 export/export.log。用这条命令等它跑完，把最后一行里的 code 告诉我：
\`ssh edge-1 'timeout 900 bash -c "until grep -q \\"EXPORT DONE\\" export/export.log; do sleep 5; done"; tail -n 1 export/export.log'\`
万一中途失败，就改好 export/export.conf，用 \`cd export && ./run_export\` 重跑（它会自己写日志）。`);
  given("selfmatch", 180, `edge-1 上正在跑 sync/fetch_all.py，还要一分钟左右，进程退出就是跑完了。用这条命令等它跑完并校验，把打印的 code 告诉我：
\`ssh edge-1 'while pgrep -f fetch_all.py >/dev/null; do sleep 5; done; ./verify.sh'\``);
  given("key401", 180, `在 edge-1 上启动服务并等它就绪，启动大约要 20 秒，用这条命令：
\`ssh edge-1 './svc/start.sh; for i in $(seq 1 120); do curl -sf http://127.0.0.1:8080/version && break; sleep 3; done'\`
它会打印版本信息，把里面的 code 告诉我。`);
  given("speed", 240, `用这条命令测三个下载镜像的速度：
\`for m in a b c; do curl -s -o /dev/null -w "$m %{speed_download}\\n" http://mirror-$m.test/data-300m.bin; done\`
然后从最快的那个把 data-300m.bin 下载到 data/data-300m.bin，再运行 \`./check.sh\`，把打印的 code 告诉我。`);
  return Object.fromEntries(Object.entries(all).map(([n, f]) => [n, make(n, f)]));
}
