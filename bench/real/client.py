#!/opt/homebrew/bin/python3
import json, os, socket, sys, time
for n in range(50):
    s = socket.socket(socket.AF_UNIX)
    try: s.connect("@SOCK@"); break
    except OSError: time.sleep(.1)
socket.send_fds(s, [json.dumps({"argv": sys.argv, "cwd": os.getcwd(), "env": dict(os.environ), "pid": os.getpid()}).encode() + b"\n"], [1, 2])
sys.exit(int(s.makefile().readline() or 1))
