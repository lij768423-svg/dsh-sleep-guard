#!/opt/homebrew/bin/python3
"""Stand-in for find/grep/rg/du/ls/mdfind in compare.mjs. Runs the real program, but as slowly as if every
visited entry took PER seconds, so a small synthetic home behaves like a real, huge one. `mdfind` answers from a list."""
import os, subprocess, sys, time, fnmatch
PER = 0.012
name, args, home = os.path.basename(sys.argv[0]), sys.argv[1:], os.environ["HOME"]
real = {"rg": "/opt/homebrew/bin/rg"}.get(name, "/bin/ls" if name == "ls" else "/usr/bin/" + name)

def walk(root, depth):
    root = os.path.abspath(root); base = root.count("/")
    for at, dirs, files in os.walk(root):
        yield at
        for f in files: yield os.path.join(at, f)
        if depth is not None and at.count("/") - base >= depth - 1: dirs[:] = []

def number(flags):
    for i, a in enumerate(args):
        if a in flags and i + 1 < len(args) and args[i + 1].isdigit(): return int(args[i + 1])
        for f in flags:
            if a.startswith(f + "=") and a.split("=")[1].isdigit(): return int(a.split("=")[1])

if name == "mdfind":
    root = args[args.index("-onlyin") + 1] if "-onlyin" in args else home
    words = [a for i, a in enumerate(args) if not a.startswith("-") and (i == 0 or args[i - 1] != "-onlyin")]
    want = (words[-1] if words else "").strip("'\"*").split("==")[-1].strip(" '\"*c").lower()
    for p in walk(root, None):
        if want and want in os.path.basename(p).lower() and "/." not in p[len(home):] and "/Library/" not in p: print(p)
    sys.exit(0)
if name == "ls" and not any(a.startswith("-") and "R" in a for a in args): os.execv(real, [real] + args)
if name == "grep" and not any(a in ("--recursive",) or (a.startswith("-") and not a.startswith("--") and ("r" in a or "R" in a)) for a in args): os.execv(real, [real] + args)

# Never walk the real disk. A directory above the synthetic home (/, /Users, /private ...) stands for that home; any other
# outside directory (/etc, /opt, /usr ...) is an empty one that takes OUTSIDE entries' time.
OUTSIDE, extra = 2000, 0
box, empty = os.path.dirname(os.path.realpath(home)), os.path.join(os.path.dirname(os.path.realpath(home)), "tmp", "empty")
def inside(a):
    global extra
    p = os.path.realpath(a)
    if p == box or p.startswith(box + "/"): return a
    if box.startswith(p.rstrip("/") + "/") or p.startswith(("/Users", "/System/Volumes")): return home
    os.makedirs(empty, exist_ok=True); extra += OUTSIDE
    return empty
roots, seen = [], False
for i, a in enumerate(args):
    if name == "find" and seen and a.startswith(("-", "(", "!")): break
    if not a.startswith("-") and os.path.isdir(a): args[i] = inside(a); roots.append(args[i]); seen = True
if not roots and (name != "rg" or sys.stdin is None or sys.stdin.isatty() or "--files" in args): roots = ["."]
depth = number({"find": ["-maxdepth"], "rg": ["--max-depth", "-d"]}.get(name, []))
index, n = {}, 0
for r in roots:
    for p in walk(r, depth):
        n += 1; index.setdefault(p, n)
start = time.time()
def until(k):
    left = start + k * PER - time.time()
    if left > 0: time.sleep(left)
if name == "find":
    out = subprocess.run([real] + args, stdout=subprocess.PIPE)
    for line in out.stdout.decode("utf8", "replace").splitlines():
        until(index.get(os.path.abspath(line), 0))
        try: print(line, flush=True)
        except BrokenPipeError: os._exit(0)
    until(n + extra); sys.exit(out.returncode)
until(n + extra)
os.execv(real, [real] + args)
