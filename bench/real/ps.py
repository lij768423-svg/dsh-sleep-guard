#!/opt/homebrew/bin/python3
# ps, pgrep, pkill and killall of this run: the real tools would also list the other runs on this machine.
import json, os, signal, socket, sys
s = socket.socket(socket.AF_UNIX); s.connect("@SOCK@"); s.sendall(json.dumps({"argv": [os.path.basename(sys.argv[0])] + sys.argv[1:], "pid": os.getpid()}).encode() + b"\n")
r = json.loads(s.makefile().read()); sys.stdout.write(r["out"]); sys.stdout.flush(); sys.stderr.write(r["err"])
for p in r.get("kill", []):
    try: os.kill(p, r["sig"])
    except OSError as e: print(f"{sys.argv[0]}: {p}: {e.strerror}", file=sys.stderr)
sys.exit(r["code"])
