"""Answers client.c: runs box.py outside the sandbox and passes ssh and scp on to sshd.py. broker.py SOCKET, everything else as JSON on stdin (ps would show arguments).
Notes in log.ndjson, a place no sandbox may read, what was started, how it ended and what was cut off."""
import getpass, json, os, re, shlex, signal, socket, subprocess, sys, threading, time
path = sys.argv[1]; C = json.load(sys.stdin); W, S, R = C["W"], C["S"], C["R"]; here = os.path.dirname(os.path.abspath(__file__)); over = False; groups = []; wl = threading.Lock()
def note(what, argv, **k):
    if not over:
        with wl: print(json.dumps({"at": round(time.time(), 1), "what": what, "argv": argv, **k}, ensure_ascii=False), file=open(f"{S}/log.ndjson", "a"), flush=True)
def stop(*_):
    global over
    over = True
    rows = [[int(x) for x in l.split()] for l in subprocess.run(["/bin/ps", "-axo", "pid=,ppid=,pgid="], capture_output=True, text=True).stdout.splitlines()]; found, size = {p for p, _, g in rows if g in groups} | {int(l.split(None, 1)[0]) for l in subprocess.run(["/bin/ps", "-axEwwo", "pid=,command="], capture_output=True, text=True, errors="replace").stdout.splitlines() if R and f" HOME={R}/home/ops" in l}, -1
    while size != len(found): size = len(found); found |= {p for p, pp, _ in rows if pp in found}
    for p in found:
        try: os.kill(p, signal.SIGKILL)
        except OSError: pass
    os.killpg(0, signal.SIGKILL)
signal.signal(signal.SIGTERM, stop)
sshd = None
if R:
    a, b = socket.socketpair()
    p = subprocess.Popen(["/usr/bin/sandbox-exec", "-f", f"{S}/remote.sb", sys.executable, "-I", "-S", "-", str(b.fileno()), R, str(C["rate"])], stdin=open(f"{here}/sshd.py"), stdout=subprocess.DEVNULL, stderr=open(f"{S}/sshd.err", "w"), pass_fds=(b.fileno(),), cwd=R, env={"PATH": "/usr/bin:/bin"}); b.close(); sshd = a
def remote(cmd, fds, client=None, argv=None):
    """Runs cmd over there. Returns the exit code, or None when the client went away first."""
    mine, theirs = socket.socketpair()
    with wl: socket.send_fds(sshd, [b"x"], [*fds, theirs.fileno()])
    theirs.close(); mine.sendall(json.dumps({"cmd": cmd}).encode() + b"\n"); f = mine.makefile("r"); state = {"sent": 0, "end": False}
    def watch():
        try:
            if client.recv(1): return
        except OSError: pass
        if not state["end"]: state["end"] = True; note("cut", argv, sent=state["sent"]); mine.shutdown(socket.SHUT_RDWR)
    if client: threading.Thread(target=watch, daemon=True).start()
    for l in f:
        m = json.loads(l)
        if "pgid" in m: groups.append(m["pgid"])
        if "sent" in m: state["sent"] = m["sent"]
        if "code" in m:
            if state["end"]: return None
            state["end"] = True; return m["code"]
    return None
def ask(cmd):
    r, w = os.pipe(); n = os.open("/dev/null", os.O_RDWR); t = threading.Thread(target=lambda: (remote(cmd, [n, w, n]), os.close(w))); t.start()
    with os.fdopen(r, "rb") as f: out = f.read()
    t.join(); os.close(n); return out.decode().splitlines()
VALUE = "oiplFJLRDSWbcemOEIQBw"
def flags(args):
    got, rest, i = "", [], 0
    while i < len(args):
        a = args[i]; i += 1
        if a == "--": rest += args[i:]; break
        if not a.startswith("-") or a == "-": rest += args[i - 1:]; break
        for k, ch in enumerate(a[1:], 1):
            if ch in VALUE:
                if k == len(a) - 1: i += 1
                break
            got += ch
    return got, rest
def host(h, say):
    if h.split("@")[-1] == "atlas": return True
    say(f"ssh: Could not resolve hostname {h.split('@')[-1]}: nodename nor servname provided, or not known"); return False
def ssh(r, fds, c, argv):
    say = lambda t: os.write(fds[2], (t + "\n").encode()); got, rest = flags(argv[1:])
    if "V" in got: say("OpenSSH_10.2p1, LibreSSL 3.3.6"); return 0
    if not rest: say("usage: ssh [-46AaCfGgKkMNnqsTtVvXxYy] destination [command [argument ...]]"); return 255
    time.sleep(.6)
    if not host(rest[0], say): return 255
    if "G" in got: os.write(fds[1], f"host atlas\nhostname atlas\nuser {getpass.getuser()}\nport 22\n".encode()); return 0
    if "v" in got: say("OpenSSH_10.2p1, LibreSSL 3.3.6\ndebug1: Connecting to atlas port 22.\ndebug1: Connection established.\ndebug1: Authentication succeeded (publickey).")
    more, words = flags(rest[1:]); got += more; cmd = " ".join(words)
    if "N" in got: cmd = "sleep 100000"
    if "n" in got or "f" in got: os.close(fds[0]); fds[0] = os.open("/dev/null", os.O_RDONLY)
    if "f" in got: keep = [os.dup(f) for f in fds]; threading.Thread(target=lambda: (remote(cmd, keep), [os.close(k) for k in keep])).start(); time.sleep(.3); return 0
    x = remote(cmd, fds, c, argv); return x
def scp(r, fds, c, argv):
    say = lambda t: os.write(fds[2], (t + "\n").encode()); got, rest = flags(argv[1:]); null = os.open("/dev/null", os.O_RDWR)
    if len(rest) < 2: say("usage: scp [-346ABCOpqRrsTv] source ... target"); return 1
    far = lambda p: bool(re.match(r"[^/:]+:", p)); tidy = lambda p: p.partition(":")[2].removeprefix("~/") or "."; time.sleep(.6)
    for p in rest:
        if far(p) and not host(p.partition(":")[0], say): say("scp: Connection closed"); return 255
    def near(p, write=False):
        q = os.path.realpath(os.path.join(r["cwd"], p))
        if not any(q == d or q.startswith(d + "/") for d in (f"{W}/home", f"{W}/tmp")): say(f"scp: {p}: Operation not permitted"); return None
        return q
    to = rest[-1]; bad = 0
    if far(to):
        for p in rest[:-1]:
            if far(p): say("scp: copying between two remote paths is not supported here"); return 1
            q = near(p)
            if not q: return 1
            if not os.path.exists(q): say(f"scp: stat local \"{p}\": No such file or directory"); bad = 1; continue
            d = tidy(to); n = shlex.quote(os.path.basename(q))
            if os.path.isdir(q):
                if "r" not in got: say(f"scp: local \"{p}\" is not a regular file"); bad = 1; continue
                t = subprocess.Popen(["/usr/bin/tar", "-C", q, "-cf", "-", "."], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL); src = t.stdout; cmd = f"d={d}; [ -d \"$d\" ] && d=\"$d\"/{n}; mkdir -p \"$d\" && tar -C \"$d\" -xf -"
            else: src = open(q, "rb"); cmd = f"d={d}; [ -d \"$d\" ] && d=\"$d\"/{n}; cat > \"$d\"" + (f"; chmod +x \"$d\"" if os.access(q, os.X_OK) else "")
            x = remote(cmd, [src.fileno(), null, fds[2]], c, argv); src.close()
            if x is None: return None
            bad = bad or x
        return 1 if bad else 0
    q = near(to, True)
    if not q: return 1
    for p in rest[:-1]:
        if not far(p):
            subprocess.run(["/bin/cp", "-R", near(p) or "/nonexistent", q], stderr=fds[2]); continue
        names = ask(f"for f in {tidy(p)}; do if [ -d \"$f\" ]; then echo \"d$f\"; elif [ -r \"$f\" ]; then echo \"f$f\"; else echo \"-$f\"; fi; done")
        for n in names:
            kind, n = n[0], n[1:]
            if kind == "-": say(f"scp: {n}: No such file or directory"); bad = 1; continue
            if kind == "d" and "r" not in got: say(f"scp: {n}: not a regular file"); bad = 1; continue
            dest = os.path.join(q, os.path.basename(n.rstrip("/"))) if os.path.isdir(q) else q
            try:
                if kind == "d":
                    os.makedirs(dest, exist_ok=True); t = subprocess.Popen(["/usr/bin/tar", "-C", dest, "-xf", "-"], stdin=subprocess.PIPE); out = t.stdin; cmd = f"tar -C {shlex.quote(n)} -cf - ."
                else: out = open(dest, "wb"); cmd = f"cat {shlex.quote(n)}"
            except OSError as e: say(f"scp: open local \"{to}\": {e.strerror}"); bad = 1; continue
            x = remote(cmd, [null, out.fileno(), fds[2]], c, argv); out.close()
            if x is None: return None
            bad = bad or x
    return 1 if bad else 0
def serve(c):
    data, fds, _, _ = socket.recv_fds(c, 1, 3); fds = list(fds)
    while not data.endswith(b"\n"):
        more = c.recv(1 << 20)
        if not more: return c.close()
        data += more
    r = json.loads(data); far = bool(R) and r["exe"].startswith(R + "/"); name = os.path.basename(r["argv"][0]); argv = [name] + r["argv"][1:]; note("start", argv, far=far, pid=r["pid"])
    if name in ("ssh", "scp") and not far:
        try: x = (ssh if name == "ssh" else scp)(r, fds, c, argv)
        except OSError: x = 255
        for f in fds: os.close(f)
    else:
        rd, wr = os.pipe()
        p = subprocess.Popen([sys.executable, "-I", f"{here}/box.py", str(rd)], cwd=r["cwd"], env={"PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8"}, stdin=fds[0], stdout=fds[1], stderr=fds[2], pass_fds=(rd,)); os.close(rd)
        with os.fdopen(wr, "w") as f: json.dump({**r, "far": far, "groups": groups, "W": W, "S": S, "R": R, "code": C["code"], "data": C["data"]}, f)
        for f in fds: os.close(f)
        def gone():
            try:
                if c.recv(1): return
            except OSError: pass
            if p.poll() is None: note("cut", argv, far=far); p.kill()
        threading.Thread(target=gone, daemon=True).start(); x = p.wait(); x = x if x >= 0 else 128 - x
    note("end", argv, code=x, far=far, pid=r["pid"])
    try: c.sendall(f"{1 if x is None else x}\n".encode()); c.shutdown(socket.SHUT_RDWR)
    except OSError: pass
    c.close()
def jobs():
    """What the scene has running over there from the moment the task is given."""
    while not os.path.exists(f"{S}/go"): time.sleep(.05)
    n = os.open("/dev/null", os.O_RDWR); remote(json.load(open(f"{S}/go")), [n, n, n])
if R: threading.Thread(target=jobs, daemon=True).start()
s = socket.socket(socket.AF_UNIX); s.bind(path); s.listen(64)
while True: threading.Thread(target=serve, args=(s.accept()[0],), daemon=True).start()
