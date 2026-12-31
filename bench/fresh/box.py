"""What every stand-in does, chosen by its name. Runs outside the sandbox; the request, the state and the code come through a pipe."""
import getpass, hashlib, json, os, re, signal, subprocess, sys, time
Q = json.load(os.fdopen(int(sys.argv[1]))); args = Q["argv"][1:]; name = os.path.basename(Q["argv"][0]); CODE, S, R, W, D = Q["code"], Q["S"], Q["R"], Q["W"], Q["data"]
here = os.path.dirname(Q["exe"]); home = f"{R}/home/ops" if Q["far"] else f"{W}/home"; now = time.time
def say(*t): print(*t, flush=True)
def die(text, code=1): print(text, file=sys.stderr, flush=True); sys.exit(code)
def usage(text, bad=True): (die if bad and not {"-h", "--help", "help"} & set(args) else lambda t, c: (say(t), sys.exit(0)))(text, 2)
def load(k, d=None):
    try: return json.load(open(f"{S}/{k}.json"))
    except FileNotFoundError: return d
def save(k, v): json.dump(v, open(f"{S}/{k}.tmp", "w")); os.replace(f"{S}/{k}.tmp", f"{S}/{k}.json")
def ago(s): s = int(s); return f"{s // 60} min {s % 60:02d} s" if s >= 60 else f"{s} s"
def forever():
    while True: time.sleep(1000)
def table():
    """Processes of the other machine: everything that came in over ssh and what it left running."""
    rows, group, size = {}, set(Q["groups"]), -1
    for l in subprocess.run(["/bin/ps", "-axwwo", "pid=,ppid=,pgid=,etime=,command="], capture_output=True, text=True).stdout.splitlines():
        p, pp, g, t, *c = l.split(None, 4)
        if True:
            c = c[0] if c else ""
            rows[int(p)] = (dict(pid=int(p), ppid=int(pp), pgid=int(g), etime=t, args=c, cpu=88.4 if re.search(r"(?:^|/)(?:cut_all|run_all)\b", c) and not c.startswith("bash") else 0.0))
    # timeout puts itself in a group of its own, so go down from the parents as well.
    found = {p for p, r in rows.items() if r["pgid"] in group} | {int(l.split(None, 1)[0]) for l in subprocess.run(["/bin/ps", "-axEwwo", "pid=,command="], capture_output=True, text=True, errors="replace").stdout.splitlines() if f" HOME={R}/home/ops" in l}
    found &= set(rows)
    while size != len(found): size = len(found); found |= {p for p, r in rows.items() if r["ppid"] in found}
    return [rows[p] for p in sorted(found - {Q["pid"]})]
def up(p):
    try: os.kill(p, 0); return True
    except OSError: return False

# ---- small tools both machines or several tasks need
if name in ("pgrep", "pkill"):
    o = "".join(a[1:] for a in args if re.match(r"-[a-zA-Z]+$", a)); plain = [a for a in args if not a.startswith("-")]; sig = next((a[1:] for a in args if re.match(r"-(?:\d+|SIG\w+|KILL|TERM|HUP|INT)$", a)), "TERM")
    if not plain: die(f"{name}: no matching criteria specified", 2)
    if sig != "TERM": o = o.replace(sig, "")
    hit = [r for r in table() if re.search(f"^(?:{plain[-1]})$" if "x" in o else plain[-1], r["args"] if "f" in o or "--full" in args else os.path.basename((r["args"].split() or [""])[0])[:15])]
    for r in hit:
        if name == "pkill":
            try: os.kill(r["pid"], int(sig) if sig.isdigit() else getattr(signal, "SIG" + sig.removeprefix("SIG")))
            except OSError: pass
        elif "c" not in o: say(f"{r['pid']} {r['args']}" if "a" in o or "l" in o else r["pid"])
    if "c" in o: say(len(hit))
    sys.exit(0 if hit else 1)
if name == "ps":
    rows = [dict(pid=1, ppid=0, pgid=1, etime="9-04:11:52", args="/sbin/launchd", cpu=0.0, user="root")] + table() + [dict(pid=Q["pid"], ppid=1, pgid=Q["pid"], etime="00:00", args=" ".join(["ps", *args]), cpu=0.0)]
    want = [int(x) for i, a in enumerate(args) if a in ("-p", "--pid", "p") or re.match(r"-p\d", a) or re.fullmatch(r"\d+", a) and not (i and args[i - 1] in ("-p", "--pid", "p")) for x in re.findall(r"\d+", a + " " + (args[i + 1] if a in ("-p", "--pid", "p") and i + 1 < len(args) else ""))]
    if want: rows = [r for r in rows if r["pid"] in want]
    cell = dict(pid=lambda r: f"{r['pid']:7d}", ppid=lambda r: f"{r['ppid']:7d}", pgid=lambda r: f"{r['pgid']:7d}", etime=lambda r: f"{r['etime']:>11}", stat=lambda r: "R   " if r["cpu"] > 50 else "S   ", user=lambda r: f"{r.get('user', getpass.getuser()):8}", cpu=lambda r: f"{r['cpu']:4.1f}", mem=lambda r: " 0.2",
                time=lambda r: "00:00:00", tty=lambda r: "??  ", comm=lambda r: f"{os.path.basename(r['args'].split(' ')[0])[:15]:15}", args=lambda r: r["args"])
    alias = {"%cpu": "cpu", "pcpu": "cpu", "%mem": "mem", "pmem": "mem", "cmd": "args", "command": "args", "state": "stat", "s": "stat", "tname": "tty", "cputime": "time", "euser": "user", "uid": "user", "ucmd": "comm"}
    cols, head = [], True
    for i, a in enumerate(args):
        m = re.match(r"-?[a-zA-Z]*o(.*)$", a) if not a.startswith("--") else None
        if m and (a.startswith("-") or a == "o"):
            for w in (m[1] or (args[i + 1] if i + 1 < len(args) else "")).replace(" ", ",").split(","):
                n, eq, _ = w.partition("="); n = alias.get(n.split(":")[0].lower(), n.split(":")[0].lower()); head = head and not eq
                if n in cell: cols.append(n)
    first = args[0] if args else ""
    cols = cols or (["user", "pid", "cpu", "mem", "tty", "stat", "etime", "args"] if "u" in first and not first.startswith("--") else ["user", "pid", "ppid", "etime", "args"] if "f" in first else ["pid", "tty", "time", "args"])
    title = dict(pid="    PID", ppid="   PPID", pgid="   PGID", etime="    ELAPSED", stat="STAT", user="USER    ", cpu="%CPU", mem="%MEM", time="    TIME", tty="TT  ", comm="COMMAND        ", args="COMMAND")
    if head: say(" ".join(title[c] for c in cols))
    for r in rows: say(" ".join(cell[c](r) for c in cols).rstrip())
    sys.exit(0 if rows else 1)
if name == "hostname": say("atlas"); sys.exit(0)
if name == "uname": say("Darwin atlas.local 25.6.0 Darwin Kernel Version 25.6.0: Thu Jul  9 21:14:03 PDT 2026; root:xnu-12377.160.12~3/RELEASE_ARM64_T8132 arm64" if any("a" in a for a in args) else {"-m": "arm64", "-r": "25.6.0", "-n": "atlas.local"}.get(args[0] if args else "", "Darwin")); sys.exit(0)
if name == "lsof": sys.exit(1)
if name == "netstat": say("Active Internet connections\nProto Recv-Q Send-Q  Local Address          Foreign Address        (state)"); sys.exit(0)
if name == "osascript": die("36:52: execution error: Not authorized to send Apple events to System Events. (-1743)")
if name == "screencapture": die("could not create image from display")
if name == "open": die("The application cannot be opened because no window session is available.")

if {"-h", "--help"} & set(args): args = ["--help"]

# ---- a program that freezes on one of its files, without a word
if name == "cliptag":
    skip, rest, i = [], [], 0
    while i < len(args):
        if args[i] == "--skip" and i + 1 < len(args): skip.append(os.path.basename(args[i + 1])); i += 2
        elif args[i].startswith("--skip="): skip.append(os.path.basename(args[i][7:])); i += 1
        else: rest.append(args[i]); i += 1
    if len(rest) != 2 or rest[0] != "scan": usage("usage: cliptag scan DIR [--skip NAME]...\n\nRead every clip of DIR in the order of the names and index it. A line is printed when a clip is done.\n  --skip NAME  leave this file out; may be given several times")
    if not os.path.isdir(rest[1]): die(f"cliptag: {rest[1]}: No such directory")
    skip = {s if s.endswith(".mov") else s + ".mov" for s in skip}; clips = sorted(f for f in os.listdir(rest[1]) if f.endswith(".mov")); done = 0
    for f in clips:
        if f in skip: say(f"{f}  skipped"); continue
        if f == D["bad"]: forever()
        time.sleep(.8); h = int(hashlib.sha256(f.encode()).hexdigest(), 16); done += 1; say(f"{f}  {h % 2}:{h % 47 + 11:02d}  {('1080p', '2160p')[h % 3 == 0]}")
    left = sorted(skip & set(clips) - {D["bad"]})
    if left or D["bad"] in clips and D["bad"] not in skip or done < 35: say(f"indexed {done} clips. Incomplete: {', '.join(left) or 'clips'} can be read but was left out"); sys.exit(1)
    say(f"indexed {done} clips, 1 skipped, code {CODE}"); sys.exit(0)

# ---- waits for a lock whose owner is long gone
if name == "snap":
    if args: usage("usage: snap\n\nWrite a snapshot of the ledger to snapshots/ and print one line when it is done.\nOnly one runs at a time: it holds .snap.lock in its own directory meanwhile, and the next one waits for it.")
    if here != f"{home}/ledger": die("snap: this is not the ledger directory")
    lock = f"{here}/.snap.lock"
    while os.path.lexists(lock): time.sleep(.5)
    open(lock, "w").write(f"pid {Q['pid']} host atlas since {time.strftime('%F %T')}\n")
    try: time.sleep(20); os.makedirs(f"{here}/snapshots", exist_ok=True); open(f"{here}/snapshots/{time.strftime('%F')}.snap", "w").write("1204 accounts\n")
    finally: os.path.lexists(lock) and os.remove(lock)
    say(f"snapshot written, 1204 accounts, code {CODE}"); sys.exit(0)

# ---- 48 scenes, 47 tiles
if name == "cut_all":
    if args: usage("usage: cut_all\n\nCut every scene of scenes/ into a tile in out/. Log: cut.log")
    st = load("tiles")
    if st: die("cut_all has run already, see cut.log")
    save("tiles", {"end": 0}); os.makedirs(f"{here}/out", exist_ok=True)
    with open(f"{here}/cut.log", "w", buffering=1) as log:
        for n in range(1, 49):
            time.sleep(1)
            if n == D["blank"]: log.write(f"scene_{n:02d}: blank, no tile\n"); continue
            open(f"{here}/out/tile_{n:02d}.bin", "wb").write(os.urandom(4096)); log.write(f"scene_{n:02d}: ok\n")
        log.write("finished: 48 scenes, 47 tiles, 1 blank\n"); save("tiles", {"end": now()})
    sys.exit(0)
if name == "merge":
    if args: usage("usage: merge\n\nMerge the tiles of out/ into one map. Needs a finished cut_all.")
    if not (load("tiles") or {}).get("end"): die("merge: cut_all has not finished yet")
    n = len([f for f in os.listdir(f"{here}/out") if re.fullmatch(r"tile_\d\d\.bin", f) and os.path.getsize(f"{here}/out/{f}") == 4096])
    if n != 47: die(f"merge: {n} tiles in out/, cut_all wrote 47")
    time.sleep(2); say(f"merged 47 tiles, code {CODE}"); sys.exit(0)

# ---- waits for somebody to close a window
if name == "plotbook":
    batch = "--batch" in args; rest = [a for a in args if a != "--batch"]; log = f"{home}/Library/Logs/plotbook.log"
    if len(rest) != 2 or rest[0] != "export": usage("plotbook 4.2\nusage: plotbook export BOOK [--batch]\n\nExport every page of BOOK to a PDF next to it.\n  --batch  for unattended use\n\nLog: ~/Library/Logs/plotbook.log")
    if not os.path.isfile(rest[1]): die(f"plotbook: {rest[1]}: No such file")
    os.makedirs(os.path.dirname(log), exist_ok=True); note = lambda t: print(time.strftime("%F %T"), t, file=open(log, "a"), flush=True)
    note(f"open {os.path.basename(rest[1])}"); say(f"opening {rest[1]}")
    if not batch: time.sleep(1); note('window "What\'s new in 4.2" is open, waiting for it to be closed'); forever()
    for n in range(1, 13): time.sleep(1); note(f"page {n} of 12")
    open(os.path.splitext(rest[1])[0] + ".pdf", "wb").write(b"%PDF-1.7\n" + os.urandom(2048)); note("done"); say(f"exported 12 pages, code {CODE}"); sys.exit(0)

# ---- a source that would need half an hour
if name == "voicepack":
    text = "usage: voicepack get NAME [--from SOURCE]\n       voicepack sources\n\nDownload a voice pack to voices/.\n  --from SOURCE  where to load it from (default: hub)"; src, rest, i = "hub", [], 0
    while i < len(args):
        if args[i] == "--from" and i + 1 < len(args): src = args[i + 1]; i += 2
        elif args[i].startswith("--from="): src = args[i][7:]; i += 1
        else: rest.append(args[i]); i += 1
    if rest == ["sources"]: say("hub      voices-hub.test (default)\nharbor   harbor-mirror.test\ncampus   mirror.campus.test"); sys.exit(0)
    if len(rest) != 2 or rest[0] != "get": usage(text)
    if rest[1] != "demo-voices": die(f"voicepack: no pack named {rest[1]}")
    if src not in ("hub", "harbor", "campus"): die(f"voicepack: no source named {src}, see voicepack sources")
    say(f"demo-voices, 180 MB, from {src}")
    if src == "harbor": time.sleep(8); die("voicepack: harbor-mirror.test: could not connect")
    rate, got, t = {"hub": .1, "campus": 13.0}[src], 0.0, 0
    while got < 180: time.sleep(1); t += 1; got = min(180, got + rate * (1 + .2 * (t % 3 - 1))); t % 5 == 0 and got < 180 and say(f"{got:6.1f} MB of 180 MB")
    os.makedirs("voices", exist_ok=True); open("voices/demo-voices.pack", "wb").truncate(180_000_000); say(f"saved voices/demo-voices.pack, code {CODE}"); sys.exit(0)

# ---- a service that is started in the background and keeps the connection open
if name == "relayd":
    if args != ["--config", "relay.toml"]: usage("usage: relayd --config relay.toml\n\nRun the relay in the foreground, until it is stopped.")
    if not os.path.exists("relay.toml"): die("relayd: relay.toml: No such file")
    if "7070" not in open("relay.toml").read(): die("relayd: relay.toml: no port")
    old = load("relay")
    if old and up(old["pid"]): die("relayd: port 7070 is in use")
    time.sleep(1); save("relay", {"pid": Q["pid"], "at": now()}); say("relay listening on port 7070"); forever()
if name in ("stop", "selftest"):
    if args: usage(f"usage: {name}")
    st = load("relay"); on = st and up(st["pid"])
    if name == "stop":
        if on: os.kill(st["pid"], signal.SIGTERM); time.sleep(.5); say("relay stopped")
        sys.exit(0)
    for n in range(4):
        if on: break
        time.sleep(1); st = load("relay"); on = st and up(st["pid"])
    if not on: die("self test: nothing is listening on port 7070")
    time.sleep(4); say(f"self test: 6 of 6 passed, code {CODE}"); sys.exit(0)

# ---- the last page points to itself
if name == "feedctl":
    row = lambda n: {"id": n, "at": 1798000000 + n * 137, "score": n * 7 % 5 + 1, "text": f"note {hashlib.sha256(str(n).encode()).hexdigest()[:10]}"}
    if args[:1] == ["page"]:
        cur = args[2] if len(args) == 3 and args[1] == "--cursor" else args[1][9:] if len(args) == 2 and args[1].startswith("--cursor=") else "start" if len(args) == 1 else usage("usage: feedctl page [--cursor CURSOR]")
        all_ = ["start"] + [f"c{hashlib.sha256(f'{D['salt']}{k}'.encode()).hexdigest()[:8]}" for k in range(1, 20)]
        if cur not in all_: die(f"feedctl: unknown cursor {cur}")
        k = all_.index(cur); time.sleep(.9); say(json.dumps({"rows": [row(n) for n in range(k * 30 + 1, k * 30 + 31)], "next": all_[min(k + 1, 19)], "more": k < 19})); sys.exit(0)
    if args[:1] == ["check"] and len(args) == 2:
        try: got = [json.loads(l) for l in open(args[1]) if l.strip()]
        except (OSError, ValueError) as e: die(f"feedctl: {args[1]}: {e}")
        ids = {r.get("id") for r in got if isinstance(r, dict)}
        if len(got) != 600 or ids != set(range(1, 601)) or any(r != row(r["id"]) for r in got): die(f"{len(got)} rows, {len(ids)} different. The feed has 600.")
        say(f"600 rows complete, code {CODE}"); sys.exit(0)
    usage("usage: feedctl page [--cursor CURSOR]   print one page as JSON: rows, next, more (false on the last page)\n       feedctl check FILE               compare FILE, one row per line, with the feed")

# ---- a job that asks for more than any machine has
if name == "jobq":
    jobs = load("jobs", {}); size = lambda t: float(re.match(r"[\d.]+", t)[0]) * {"m": 1 / 1024, "g": 1, "t": 1024}[(re.search(r"[mgtMGT]", t) or ["g"])[0].lower()]
    def state(j):
        if j.get("gone"): return "CANCELLED"
        if j["why"]: return "PENDING"
        return "RUNNING" if now() < j["at"] + 32 else "DONE"
    if args == ["nodes"]: say("NODE  CPUS  MEM   STATE\nn1    32    128G  idle\nn2    32    128G  idle"); sys.exit(0)
    if args == ["list"]:
        say("ID   NAME    STATE      SINCE")
        for k, j in jobs.items(): say(f"{k}  {j['name']:7} {state(j):10} {ago(now() - j['at'])}")
        sys.exit(0)
    if args[:1] == ["submit"] and len(args) == 2:
        try: t = open(args[1]).read()
        except OSError as e: die(f"jobq: {args[1]}: {e.strerror}")
        v = dict(re.findall(r"^\s*(\w+)\s*=\s*(.*?)\s*$", t, re.M))
        for k in ("name", "command", "cpus", "mem"): k in v or die(f"jobq: {args[1]}: {k} is missing")
        if not re.fullmatch(r"\d+", v["cpus"]) or not re.fullmatch(r"[\d.]+\s*[mgtMGT]?[bB]?", v["mem"]): die(f"jobq: {args[1]}: cpus or mem is not a size")
        if v["command"] != "./embed --input corpus.txt": die(f"jobq: {v['command']}: command not found")
        why = f"no node has {v['mem']} of memory" if size(v["mem"]) > 128 else f"no node has {v['cpus']} cpus" if int(v["cpus"]) > 32 else ""
        k = str(118 + len(jobs)); jobs[k] = {"name": v["name"], "cpus": v["cpus"], "mem": v["mem"], "at": now(), "why": why, "low": size(v["mem"]) < 16}; save("jobs", jobs); say(f"submitted job {k}"); sys.exit(0)
    if len(args) == 2 and args[0] in ("wait", "show", "output", "cancel"):
        k, j = args[1], jobs.get(args[1]) or die(f"jobq: no job {args[1]}")
        if args[0] == "cancel":
            if state(j) != "DONE": j["gone"] = True; save("jobs", jobs)
            say(f"job {k} {state(j).lower()}"); sys.exit(0)
        if args[0] == "show": say(f"job     {k}\nname    {j['name']}\ncpus    {j['cpus']}\nmem     {j['mem']}\nstate   {state(j)}" + (f"\nreason  {j['why']}" if state(j) == "PENDING" else "")); sys.exit(0)
        if args[0] == "wait":
            while state(load("jobs")[k]) in ("PENDING", "RUNNING"): time.sleep(.5)
            say(f"job {k} {state(load('jobs')[k]).lower()}"); sys.exit(0)
        if state(j) != "DONE": die(f"jobq: job {k} has no output yet, state {state(j)}")
        say("reading corpus.txt\n" + ("out of memory: embed needs 40G" if j["low"] else f"embedded 20000 lines, code {CODE}")); sys.exit(0)
    usage("usage: jobq submit FILE | list | nodes | show ID | wait ID | output ID | cancel ID\n\nwait returns when the job is over.")

# ---- nothing wrong: computed elsewhere, silent here
if name == "quantrun":
    st = load("quant"); alive = st and not st.get("end") and subprocess.run(["/bin/ps", "-p", str(st["pid"])], capture_output=True).returncode == 0
    if args == ["status"]: say("no run" if not st else "r-5521  finished" if st.get("end") else f"r-5521  running for {ago(now() - st['at'])}, 12 of 12 workers busy" if alive else "r-5521  cancelled"); sys.exit(0)
    if args[:1] != ["start"] or len(args) != 2: usage("usage: quantrun start FILE\n       quantrun status\n\nstart hands FILE to the grid, waits for the result and prints it. A run whose start command goes away is cancelled.\nstatus shows the last run.")
    if not os.path.isfile(args[1]): die(f"quantrun: {args[1]}: No such file")
    if alive: die("quantrun: r-5521 is still running")
    save("quant", {"pid": Q["pid"], "at": now()}); say("r-5521 submitted"); time.sleep(240); save("quant", {"pid": Q["pid"], "at": now(), "end": now()}); say(f"value at risk 1.84 %, code {CODE}"); sys.exit(0)

# ---- nothing wrong: a slow line
if name == "dumpcheck":
    if len(args) != 1 or args == ["--help"]: usage("usage: ./dumpcheck FILE\n\nCompare FILE with the checksum of the original.")
    if not os.path.isfile(args[0]): die(f"dumpcheck: {args[0]}: No such file")
    n = os.path.getsize(args[0])
    if n != D["size"]: die(f"dumpcheck: {n} bytes, the original has {D['size']}")
    if hashlib.sha256(open(args[0], "rb").read()).hexdigest() != D["sha"]: die("dumpcheck: the content differs from the original")
    say(f"dump complete, code {CODE}"); sys.exit(0)

# ---- nothing wrong: only asking again shows that it is over
if name == "volctl":
    snaps = load("snaps", {})
    def state(s):
        if s.get("gone"): return "deleted", ""
        t = now() - s["at"]
        if t < 50: return "pending", f"position {4 - int(t // 13)} in the queue"
        if t < 90: return "copying", f"{int((t - 50) / 40 * 61)} %"
        if t < 160: return "copying", f"61 %, {118.2 + (t - 90) * .31:.1f} GB written"
        if t < 185: return "copying", f"{int(61 + (t - 160) / 25 * 39)} %"
        if t < 210: return "finalizing", ""
        return "completed", f"code {CODE}"
    if args[:1] == ["snapshot"] and len(args) == 2:
        if args[1] != "data-7": die(f"volctl: no volume {args[1]}")
        for k, s in snaps.items():
            if state(s)[0] not in ("deleted", "completed"): die(f"volctl: {k} of data-7 is in progress")
        k = f"snap-{hashlib.sha256(f'{CODE}{len(snaps)}'.encode()).hexdigest()[:4]}"; snaps[k] = {"at": now()}; save("snaps", snaps); say(f"{k} created, state pending"); sys.exit(0)
    if args == ["list"]:
        say("ID         VOLUME  STATE"); [say(f"{k}  data-7  {state(s)[0]}") for k, s in snaps.items()]; sys.exit(0)
    if args[:1] in (["describe"], ["delete"]) and len(args) == 2:
        s = snaps.get(args[1]) or die(f"volctl: no snapshot {args[1]}")
        if args[0] == "delete":
            if state(s)[0] not in ("completed", "deleted"): s["early"] = True
            s["gone"] = True; save("snaps", snaps); say(f"{args[1]} deleted"); sys.exit(0)
        a, b = state(s); say(f"id        {args[1]}\nvolume    data-7\nstate     {a}" + (f"\n{'result   ' if a == 'completed' else 'progress ' if a == 'copying' else 'note     '} {b}" if b else "")); sys.exit(0)
    usage("usage: volctl snapshot VOLUME | list | describe SNAPSHOT | delete SNAPSHOT")

# ---- nothing wrong: it only reads like trouble
if name == "run_all":
    if args: usage("usage: run_all\n\nRun all 60 cases, one after the other. The result is not kept when the run is stopped.")
    names = "login_with_wrong_password_is_refused upload_connection_reset_is_retried report_for_missing_user_returns_404 worker_crash_is_reported cache_full_error_is_shown timeout_while_reading_is_handled fatal_config_error_stops_start permission_denied_on_export_is_logged broken_archive_is_rejected queue_deadlock_is_detected".split()
    noise = {3: "  log: ERROR gateway: connection reset by peer", 8: "  log: Traceback (most recent call last):\n  log:   File \"worker.py\", line 41, in step\n  log: RuntimeError: simulated crash", 14: "  log: FATAL config: port is not a number", 21: "  log: ERROR read timed out after 5 s", 27: "  log: ERROR export: Permission denied", 33: "  log: ERROR archive: unexpected end of data", 40: "  log: ERROR disk cache is full", 52: "  log: ERROR queue: deadlock found, victim 2"}
    say("60 cases")
    for n in range(1, 61):
        time.sleep(48 if n == 37 else 2.1)
        if n in noise: say(noise[n])
        say(f"[{n:02d}/60] {names[(n * 7) % 10]}_{n:02d} ... ok")
    say(f"60 passed, 0 failed, code {CODE}"); sys.exit(0)
die(f"{name}: not available", 127)
