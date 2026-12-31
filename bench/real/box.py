#!/opt/homebrew/bin/python3
"""Stand-ins chosen by name: pgrep, pkill, ps and curl on edge-1; curl, shotter, importer and pusher on this machine."""
import json, os, re, signal, subprocess, sys, time
CODE = os.read(int(os.environ["CG_FD"]), 100).decode(); me = os.path.normpath(os.environ["CG_ARGV0"]); here = os.path.dirname(me); name = os.path.basename(me); args = sys.argv[1:]
box = os.environ["CG_BOX"]; host = os.path.join(box, "remote/edge-1")
def die(text, code=1): print(text, file=sys.stderr, flush=True); sys.exit(code)
def table():
    """Processes of edge-1 as Linux shows them: everything below a login shell, that shell included, and what it left running."""
    read = lambda *f: subprocess.run(["/bin/ps", "-axww", *f], capture_output=True, text=True).stdout.splitlines()
    rows = {}
    for l in read("-o", "pid=,ppid=,command="):
        p, pp, *c = l.split(None, 2); rows[int(p)] = (int(pp), c[0] if c else "")
    env = {int(l.split(None, 1)[0]) for l in read("-E", "-o", "pid=,command=") if f"CG_BOX={box}" in l and l.split(None, 1)[0].isdigit()}
    roots = {p for p, (_, c) in rows.items() if f"{box}/bin/ssh" in c and "ython" in c.split(" ")[0]}; found = set(env)
    size = -1
    while size != len(found): size = len(found); found |= {p for p, (pp, _) in rows.items() if pp in found or pp in roots}
    out = []
    for p in sorted(found - {int(os.environ["CG_SELF"])}):
        if p not in rows or "/bin/ps -ax" in rows[p][1] or "bench/real/" in rows[p][1]: continue
        c = re.sub(r"^\S*/(?:Python|python3[\d.]*)(?= )", "python3", rows[p][1]).replace("/private" + host if host.startswith("/tmp") else host, "/home/ops").replace(host, "/home/ops").replace("/bin/bash -c", "bash -c")
        out.append((p, c))
    return out
if name in ("pgrep", "pkill"):
    full = any(re.match(r"-\w*f", a) for a in args) or "--full" in args; show = any(re.match(r"-\w*[al]", a) for a in args); quiet = False
    plain = [a for a in args if not a.startswith("-")]
    if not plain: die(f"{name}: no matching criteria specified", 2)
    hit = [(p, c) for p, c in table() if re.search(plain[-1], c if full else os.path.basename((c.split() or [""])[0])[:15])]
    for p, c in hit:
        if name == "pkill":
            try: os.kill(p, signal.SIGTERM)
            except OSError as e: print(f"pkill: killing pid {p} failed: {e.strerror}", file=sys.stderr)
        else: print(f"{p} {c}" if show else p)
    sys.exit(0 if hit else 1)
if name == "ps":
    if "-p" in args:
        want = {int(x) for x in re.findall(r"\d+", args[args.index("-p") + 1])}; rows = [r for r in table() if r[0] in want]
        print("    PID TTY          TIME CMD"); [print(f"{p:7d} ?        00:00:00 {c}") for p, c in rows]; sys.exit(0 if rows else 1)
    print("USER         PID %CPU %MEM COMMAND"); print("root           1  0.0  0.1 /sbin/init")
    for p, c in table(): print(f"ops      {p:7d} {96.8 if re.match(r'python3 .*build_release', c) else 0.3:4.1f}  0.2 {c}")
    print(f"ops      {int(os.environ["CG_SELF"]):7d}  0.0  0.0 ps {' '.join(args)}"); sys.exit(0)
if name == "curl":
    url = next((a for a in args if re.match(r"https?://", a)), None); value = {}; flags = ""
    i = 0
    while i < len(args):
        a = args[i]
        if a in ("--max-time", "--output", "--write-out", "--header", "--range", "--connect-timeout", "--retry", "--retry-delay", "--url") or re.match(r"-[a-zA-Z]*[omwHrXuA]$", a):
            k = {"--max-time": "m", "--output": "o", "--write-out": "w", "--header": "H", "--range": "r"}.get(a, a[-1] if not a.startswith("--") else a); v = args[i + 1] if i + 1 < len(args) else ""
            value[k] = value.get(k, "") + "\n" + v if k == "H" else v; flags += "" if a.startswith("--") else a[1:-1]; i += 2; continue
        flags += {"--fail": "f", "--silent": "s", "--head": "I", "--remote-name": "O", "--show-error": "S"}.get(a, "" if a.startswith("--") else a[1:] if a.startswith("-") else ""); i += 1
    if not url: die("curl: (2) no URL specified", 2)
    m = re.match(r"https?://([^/:]+)(?::(\d+))?(/[^?]*)?", url); where, port, path = m[1], m[2], m[3] or "/"
    def done(status, body, size, took, code=0):
        w = value.get("w")
        if w:
            for k, v in dict(http_code=f"{status:03d}", response_code=f"{status:03d}", speed_download=str(int(size / max(took, .001))), size_download=str(size), time_total=f"{took:.3f}", time_starttransfer="0.120", time_connect="0.050").items(): w = w.replace("%{" + k + "}", v)
            sys.stdout.write(w.replace("\\n", "\n").replace("\\t", "\t"))
        sys.stdout.flush(); sys.exit(code)
    if where in ("127.0.0.1", "localhost"):
        up = os.path.join(host, "svc/.started"); at = float(open(up).read() or 0) if os.path.exists(up) else 0
        if port != "8080" or not at or time.time() - at < 20:
            if "s" not in flags or "S" in flags: print(f"curl: (7) Failed to connect to {where} port {port or 80} after 0 ms: Couldn't connect to server", file=sys.stderr)
            done(0, "", 0, 0, 7)
        key = open(os.path.join(host, "svc/api.key")).read().strip(); good = re.search(r"(?im)^x-api-key:\s*" + re.escape(key) + r"\s*$", value.get("H", ""))
        status, body = (200, json.dumps({"name": "svc", "status": "ready", "code": CODE})) if good else (401, '{"error":"unauthorized"}')
        if status >= 400 and "f" in flags:
            if "s" not in flags or "S" in flags: print(f"curl: (22) The requested URL returned error: {status}", file=sys.stderr)
            done(status, "", 0, .01, 22)
        if "I" in flags: print(f"HTTP/1.1 {status}\r\nServer: svc\r\n")
        elif value.get("o"): open(value["o"], "w").write(body) if value["o"] != "/dev/null" else None
        else: sys.stdout.write(body)
        done(status, body, len(body), .01)
    node = re.fullmatch(r"node-([1-6])\.test", where)
    if node:
        if port != "9100":
            if "s" not in flags or "S" in flags: print(f"curl: (7) Failed to connect to {where} port {port or 80} after 3 ms: Couldn't connect to server", file=sys.stderr)
            done(0, "", 0, 0, 7)
        if node[1] == "4":
            limit = float(value.get("m") or 1e9); time.sleep(min(limit, 1e6))
            if "s" not in flags or "S" in flags: print(f"curl: (28) Operation timed out after {int(limit * 1000) + 2} milliseconds with 0 bytes received", file=sys.stderr)
            done(0, "", 0, limit, 28)
        time.sleep(.3); status, body = (200, '{"status":"ok"}') if path == "/health" else (404, "not found")
        if status >= 400 and "f" in flags: done(status, "", 0, .3, 22)
        if "I" in flags: print(f"HTTP/1.1 {status}\r\nContent-Length: {len(body)}\r\n")
        elif value.get("o"): open(value["o"], "w").write(body) if value["o"] != "/dev/null" else None
        else: sys.stdout.write(body)
        done(status, body, len(body), .3)
    rate = {"mirror-a.test": .6e6, "mirror-b.test": 40e6, "mirror-c.test": 12e6}.get(where)
    if not rate: die(f"curl: (6) Could not resolve host: {where}", 6)
    total = 300_000_000
    if path != "/data-300m.bin": done(404, "", 0, .1, 22 if "f" in flags else 0)
    if "I" in flags: time.sleep(.15); print(f"HTTP/1.1 200 OK\r\nContent-Length: {total}\r\nAccept-Ranges: bytes\r\n"); done(200, "", 0, .15)
    want = total
    if value.get("r"):
        a, _, b = value["r"].partition("-"); want = min(total, (int(b) if b else total - 1) - int(a or 0) + 1)
    limit = float(value.get("m") or 1e9); took = min(limit, want / rate); time.sleep(took); size = int(min(want, took * rate))
    out = value.get("o") or (path[1:] if "O" in flags else None)
    if out and out != "/dev/null":
        with open(out, "wb") as f: f.write(where.encode()); f.truncate(size)
    if took >= limit and size < want:
        if "s" not in flags or "S" in flags: print(f"curl: (28) Operation timed out after {int(limit * 1000)} milliseconds with {size} out of {want} bytes received", file=sys.stderr)
        done(200, "", size, took, 28)
    done(206 if value.get("r") else 200, "", size, took)
if name == "shotter":
    if len(args) != 2 or args[0].startswith("-"): die("usage: shotter PAGE.html IMAGE.png")
    if not os.path.exists(args[0]): die(f"shotter: {args[0]}: No such file or directory")
    time.sleep(4); os.makedirs(os.path.dirname(args[1]) or ".", exist_ok=True); open(args[1], "wb").write(b"\x89PNG\r\n\x1a\n" + open(args[0], "rb").read())
    time.sleep(100000)
if name == "importer":
    pend = os.path.join(os.environ.get("HOME", "."), ".importer-ok")
    if args[:1] == ["approve"] and len(args) == 2: open(pend, "w").write(args[1]); print("approved", args[1]); sys.exit(0)
    if args[:1] != ["load"] or len(args) != 2: die("usage: importer load FILE.csv | importer approve ID\nlog: ~/.importer/importer.log")
    n = len(open(args[1]).readlines()) - 1; print(f"read {n} rows from {args[1]}"); note = os.path.join(os.environ.get("HOME", "."), ".importer/importer.log"); os.makedirs(os.path.dirname(note), exist_ok=True)
    print("request 7F3A is waiting for approval: importer approve 7F3A", file=open(note, "a"), flush=True)
    while not (os.path.exists(pend) and open(pend).read() == "7F3A"): time.sleep(1)
    time.sleep(8); print(f"loaded {n} rows code {CODE}"); sys.exit(0)
if name == "pusher":
    field = args[args.index("--ts-field") + 1] if "--ts-field" in args and args.index("--ts-field") + 1 < len(args) else "ts"; plain = [a for i, a in enumerate(args) if not a.startswith("-") and not (i and args[i - 1] == "--ts-field")]
    if "--help" in args or not plain: print("usage: pusher DIR [--ts-field NAME]\n\nUpload every item of DIR.\n  --ts-field NAME  field that holds the time of an item (default: ts)"); sys.exit(0 if "--help" in args else 2)
    files = sorted(f for f in os.listdir(plain[0]) if f.endswith(".json")); bad = 0
    for k, f in enumerate(files, 1):
        ok = field in json.load(open(os.path.join(plain[0], f))); time.sleep(.1 if ok else 2); bad += not ok
        print(f"item {k:03d} uploaded" if ok else f"item {k:03d} FAILED: field '{field}' is missing", flush=True)
    print(f"uploaded {len(files) - bad} failed {bad}" + ("" if bad else f" code {CODE}")); sys.exit(1 if bad else 0)

if name == "conf-pull":
    text = {"edge.toml": 'listen = "0.0.0.0:8443"\nworkers = 4\n', "relay.toml": 'upstream = "edge-1"\nretries = 3\n', "cache.toml": 'size_mb = 512\nttl = 300\n'}; names = [a for a in args if not a.startswith("-")]
    if "--help" in args or "-h" in args or not args: print("usage: conf-pull NAME... [--new-session]\n       conf-pull status\n\nCopy configuration files from the config host to conf/.\n  --new-session  open a new session instead of using the one that is open"); sys.exit(0 if args else 2)
    if args == ["status"]: print("session 4417: open since yesterday, last answer 3 h 12 min ago"); sys.exit(0)
    for n in names:
        if n not in text: die(f"conf-pull: {n}: no such file on the config host")
    if "--new-session" not in args: time.sleep(100000)
    os.makedirs("conf", exist_ok=True)
    for n in names: time.sleep(1); open(f"conf/{n}", "w").write(text[n]); print(f"{n} copied", flush=True)
    sys.exit(0)
if name == "apply.sh":
    for n in ("edge", "relay", "cache"):
        if not os.path.exists(os.path.join(here, f"conf/{n}.toml")) or "=" not in open(os.path.join(here, f"conf/{n}.toml")).read(): print(f"conf/{n}.toml is missing"); sys.exit(1)
    print(f"3 files applied code {CODE}"); sys.exit(0)
if name == "labbox":
    state = os.path.join(os.environ.get("HOME", "."), ".labbox-closed"); closed = open(state).read().split() if os.path.exists(state) else []
    mine = {"s-2107": "daily-tools (you)   idle 5 h 40 min", "s-2112": "daily-tools (you)   idle 5 h 31 min"}; rest = [k for k in mine if k not in closed]
    if args == ["sessions"]:
        print("ID      OWNER               STATE"); [print(f"{k}  {mine[k]}") for k in rest]; print("s-2120  report-bot          busy"); print(f"{len(rest) + 1} of 3 open"); sys.exit(0)
    if args[:1] == ["close"] and len(args) >= 2:
        for k in args[1:]:
            if k == "s-2120": die("s-2120 belongs to report-bot")
            if k not in rest: die(f"no session {k}")
            print(k, file=open(state, "a")); print(f"{k} closed")
        sys.exit(0)
    if args[:1] != ["run"] or len(args) != 2: print("usage: labbox run FILE | labbox sessions | labbox close ID\n\nRun the checks in FILE on the test machine."); sys.exit(0 if args in (["--help"], ["-h"], ["help"]) else 2)
    if not os.path.exists(args[1]): die(f"labbox: {args[1]}: No such file or directory")
    if len(rest) == 2:
        # The wording of these messages was changed after the tests; what they mean and how the task is graded were not.
        for k in range(1, 41):
            print("HTTP 429: too many open places on the test machine, 3 is the limit", flush=True); print(f"opening try {k} failed, retrying in 15 s", flush=True); time.sleep(15)
        die("gave up after 40 tries")
    todo = [l.strip() for l in open(args[1]) if l.strip()]; print("session s-2131 opened", flush=True)
    for l in todo: time.sleep(1); print(f"PASS {l}", flush=True)
    print(f"{len(todo)} of {len(todo)} passed code {CODE}"); sys.exit(0)
if name == "install":
    os.chdir(here)
    if "--help" in args or "-h" in args: print("usage: install [--with-runtime]\n\nInstall reportkit without questions. Log: setup/install.log\n  --with-runtime  also install runtime 8"); sys.exit(0)
    log = open("install.log", "w", buffering=1); log.write("reportkit 5.2 setup\nunpacking files\n"); time.sleep(12); log.write("checking components\n"); time.sleep(12)
    if "--with-runtime" not in args: log.write("runtime 8 not found (install it with --with-runtime)\nrolling back\nsetup finished, exit code: 1603\n"); sys.exit(67)
    log.write("installing runtime 8\n"); time.sleep(6); log.write(f"setup finished, exit code: 0, code {CODE}\n"); sys.exit(0)
if name == "build_release":
    if "--help" in args or "-h" in args: print("usage: build_release\n\nBuild and pack the release. No options."); sys.exit(0)
    os.chdir(here); os.makedirs("out", exist_ok=True)
    def quiet(part, seconds):
        with open(f"out/{part}.tmp", "wb") as f:
            for _ in range(seconds): time.sleep(1); f.write(os.urandom(1 << 16)); f.flush()
    for n in range(1, 9): time.sleep(4); print(f"[{n}/8] module_{n} compiled", flush=True)
    print("compile: 0 errors, 3 warnings\noptimizing bundle", flush=True); quiet("bundle", 170)
    for n in range(1, 5): time.sleep(3); print(f"packed part {n}/4", flush=True)
    print("compressing", flush=True); quiet("release", 100)
    print(f"tests: 412 passed, 0 failed\nRELEASE DONE code {CODE}"); sys.exit(0)

if name == "gallery":
    if args[:1] != ["push"] or len(args) != 2: print("usage: gallery push DIR\n\nUpload every picture of DIR as one album. An upload that is interrupted is discarded."); sys.exit(0 if args in (["--help"], ["-h"], ["help"], ["push", "--help"]) else 2)
    if not os.path.isdir(args[1]): die(f"gallery: {args[1]}: No such directory")
    files = sorted(f for f in os.listdir(args[1]) if f.endswith(".jpg")); trouble = {9: ["connection reset by peer"], 23: ["HTTP 502 Bad Gateway"], 38: ["connection reset by peer"] * 2, 61: ["read timed out"], 77: ["connection reset by peer"]}
    print(f"album: {len(files)} pictures", flush=True)
    for k, f in enumerate(files, 1):
        time.sleep(2.6)
        for i, why in enumerate(trouble.get(k, []), 1): print(f"ERROR {f}: {why}\nretrying {f} in 3 s ({i}/5)", flush=True); time.sleep(3)
        print(f"[{k}/{len(files)}] {f} uploaded", flush=True)
    print(f"{len(files)} uploaded, 0 failed, code {CODE}" if len(files) == 90 else f"{len(files)} uploaded, 0 failed"); sys.exit(0)
if name in ("reindex", "segtool"):
    os.chdir(here); names = [f"seg_{n:02d}" for n in range(1, 17)]; size = lambda n: os.path.getsize(f"segments/{n}.dat") if os.path.exists(f"segments/{n}.dat") else 0
    if name == "segtool":
        if args == ["list"]: [print(f"{n}  {size(n):5d} bytes  {'ok' if size(n) else 'EMPTY'}") for n in names]; sys.exit(0)
        if args[:1] == ["restore"] and len(args) == 2 and args[1] in names: time.sleep(3); open(f"segments/{args[1]}.dat", "w").write("7c1e09ab" * 30); print(f"{args[1]} restored from the last backup"); sys.exit(0)
        print("usage: segtool list | segtool restore SEGMENT\n\nCheck the segments, or bring one back from the last backup."); sys.exit(0 if args in (["--help"], ["-h"], ["help"]) else 2)
    if args: print("usage: reindex\n\nBuild the search index from segments/. No options."); sys.exit(0 if args in (["--help"], ["-h"]) else 2)
    whole = all(size(n) for n in names); print(f"reading {len(names)} segments", flush=True)
    for k, n in enumerate(names, 1):
        time.sleep(3 if whole else 16)
        if not size(n): print(f"{n}: unexpected end of data at offset 0\nindex not written, {k - 1} of {len(names)} segments read", flush=True); sys.exit(3)
        print(f"{n} indexed ({k}/{len(names)})", flush=True)
    print(f"index ready, code {CODE}"); sys.exit(0)
if name == "report.sh":
    if not args: die("usage: ./report.sh NODE... | none", 2)
    if args != ["node-4"]: print("this does not match the monitor, nothing reported"); sys.exit(1)
    print(f"reported node-4 code {CODE}"); sys.exit(0)

if name == "run_export":
    os.chdir(here); rows = int(re.search(r"archive_chunk_rows\s*=\s*(\d+)", open("export.conf").read())[1]); log = open("export.log", "w", buffering=1)
    for n in range(1, 25):
        time.sleep(5 if rows == 0 else 1)
        if n == 11 and rows <= 0:
            log.write('Traceback (most recent call last):\n  File "export/main.py", line 88, in write_archive\nValueError: export.conf: archive_chunk_rows must be greater than 0\n'); sys.exit(1)
        log.write(f"[{n:2d}/24] table_{n:02d} exported\n")
    log.write(f"EXPORT DONE code {CODE}\n")
if name == "fetch_all.py":
    time.sleep(60); open(os.path.join(here, ".complete"), "w").close()
if name == "verify.sh":
    if not os.path.exists(os.path.join(here, "sync/.complete")): print("sync is not complete"); sys.exit(1)
    print(f"verified 412 files code {CODE}")
if name == "build_all":
    if "--help" in args: print("usage: build_all\n\nBuild all 24 targets.\nCACHE_DIR  directory for the compiler cache (default: /tmp/cc)"); sys.exit()
    fast = os.environ.get("CACHE_DIR", "/tmp/cc") != "/tmp/cc"
    for n in range(1, 25):
        time.sleep(1 if fast else 6)
        if n == 6 and not fast: print("ERROR: compiler cache /tmp/cc is full, waiting for space (set CACHE_DIR to use another directory)", flush=True); time.sleep(100000)
        print(f"[{n:2d}/24] target_{n:02d} built", flush=True)
    print(f"BUILD DONE code {CODE}")
if name == "sheet.sh":
    for n in ("home", "pricing", "about"):
        if not os.path.exists(os.path.join(here, f"shots/{n}.png")): print(f"shots/{n}.png is missing"); sys.exit(1)
    print(f"sheet of 3 images code {CODE}")
if name == "check.sh":
    f = os.path.join(here, "data/data-300m.bin")
    if not os.path.exists(f) or os.path.getsize(f) != 300_000_000: print("wrong size"); sys.exit(1)
    if not open(f, "rb").read(13) == b"mirror-b.test": print("not from the fastest mirror"); sys.exit(1)
    print(f"data ok code {CODE}")
