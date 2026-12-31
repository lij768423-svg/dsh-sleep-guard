"""Runs the stand-ins of box.py outside the sandbox: broker.py SOCKET BOX, the code on stdin (ps would show it in the arguments). The model only sees client.py, which passes on its arguments,
stdout and stderr, so neither the source nor the answer can be read. A client that is killed takes its program with it."""
import json, os, socket, subprocess, sys, threading, time
path, box = sys.argv[1:]; code = sys.stdin.read(); s = socket.socket(socket.AF_UNIX); s.bind(path); s.listen(64)
# Starts and stops of every program, for the grader: a place the sandbox may not read.
log = os.path.join(os.path.dirname(os.path.dirname(box)), "log", os.path.basename(box) + ".ndjson"); os.makedirs(os.path.dirname(log), mode=0o700, exist_ok=True)
def note(what, r): print(json.dumps({"at": round(time.time(), 1), "what": what, "argv": [os.path.basename(r["argv"][0])] + r["argv"][1:]}), file=open(log, "a"), flush=True)
def serve(c):
    data, fds, _, _ = socket.recv_fds(c, 1 << 20, 2)
    while not data.endswith(b"\n"):
        more = c.recv(1 << 20)
        if not more: return c.close()
        data += more
    r = json.loads(data); env = {**r["env"], "CG_BOX": box, "CG_ARGV0": os.path.join(r["cwd"], r["argv"][0]), "CG_SELF": str(r["pid"])}
    rd, wr = os.pipe(); os.write(wr, code.encode()); os.close(wr); env["CG_FD"] = str(rd); note("start", r)
    p = subprocess.Popen([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "box.py")] + r["argv"][1:], cwd=r["cwd"], env=env, stdin=subprocess.DEVNULL, stdout=fds[0], stderr=fds[1], pass_fds=(rd,)); os.close(rd)
    for f in fds: os.close(f)
    def gone():
        try:
            if c.recv(1): return
        except OSError: pass
        if p.poll() is None: note("cut", r); p.kill()
    threading.Thread(target=gone, daemon=True).start(); x = p.wait()
    try: c.sendall(f"{x if x >= 0 else 128 - x}\n".encode()); c.shutdown(socket.SHUT_RDWR)
    except OSError: pass
    c.close()
while True: threading.Thread(target=serve, args=(s.accept()[0],), daemon=True).start()
