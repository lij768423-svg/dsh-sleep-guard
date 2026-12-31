"""The other machine: runs the commands that come in over ssh, all of them inside one sandbox of its own that holds nothing but its files.
Started by broker.py with this source on stdin. argv: control socket, root directory, bytes per second to this side (0: no limit)."""
import getpass, json, os, re, select, socket, subprocess, sys, threading, time
main, root, rate = socket.socket(fileno=int(sys.argv[1])), sys.argv[2], float(sys.argv[3]); home = f"{root}/home/ops"
env = {"HOME": home, "USER": getpass.getuser(), "LOGNAME": getpass.getuser(), "LANG": "en_US.UTF-8", "SHELL": "/bin/bash", "TMPDIR": f"{root}/tmp", "PATH": f"{root}/bin"}
lock, due, first = threading.Lock(), 0.0, 0.0
def pace(n):
    """One slow line for everything that comes back: fast and slow stretches, on average `rate`."""
    global due, first
    if not rate: return
    with lock:
        now = time.monotonic(); first = first or now; at = (now - first) % 40
        due = max(due, now - .5) + n / (rate * (1.4 if at < 12 else .35 if at < 20 else 1.3 if at < 34 else .35))
        if due > now: time.sleep(due - now)
def serve(fds, c):
    f = c.makefile("r"); r = json.loads(f.readline()); gone = threading.Event(); sent = [0]
    cmd = r["cmd"] and re.sub(r"(?<![\w/.-])/tmp(?=/|\b)", f"{root}/tmp", r["cmd"])
    p = subprocess.Popen(["/bin/bash", "-c", cmd] if cmd else ["/bin/bash", "-s"], cwd=home, env=env, stdin=fds[0], stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    os.close(fds[0]); c.sendall(json.dumps({"pgid": p.pid}).encode() + b"\n")
    threading.Thread(target=lambda: (f.read(1), gone.set()), daemon=True).start()
    def pump(src, to, slow):
        try:
            while not gone.is_set():
                if not select.select([src], [], [], .3)[0]: continue
                data = os.read(src.fileno(), 1 << 14)
                if not data: break
                if slow: pace(len(data)); sent[0] += len(data); c.sendall(json.dumps({"sent": sent[0]}).encode() + b"\n") if rate else None
                while data: data = data[os.write(to, data):]
        except OSError: pass
        # Nobody reads any more: what still writes over there gets a broken pipe, as with the real one.
        src.close(); os.close(to)
    # Like the real one it stays until nobody over there holds its output any more, a job left in the background included.
    ts = [threading.Thread(target=pump, args=a, daemon=True) for a in ((p.stdout, fds[1], True), (p.stderr, fds[2], False))]; [t.start() for t in ts]; x = p.wait(); [t.join() for t in ts]
    try: c.sendall(json.dumps({"code": x if x >= 0 else 128 - x}).encode() + b"\n"); c.shutdown(socket.SHUT_RDWR)
    except OSError: pass
while True:
    _, fds, _, _ = socket.recv_fds(main, 1, 4)
    if not fds: break
    threading.Thread(target=serve, args=(fds[:3], socket.socket(fileno=fds[3])), daemon=True).start()
