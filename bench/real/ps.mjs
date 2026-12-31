// Only the processes of one run, for the programs inside it. The answer comes from here, outside the sandbox; /bin/ps itself is denied there.
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import net from "node:net";
import { constants } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
const run = promisify(execFile), real = (args) => run("/bin/ps", args, { encoding: "utf8", maxBuffer: 1 << 27 }).then((r) => ({ out: r.stdout, err: r.stderr, code: 0 }), (e) => ({ out: e.stdout ?? "", err: e.stderr ?? "", code: typeof e.code === "number" ? e.code : 1 }));

/** Everything below `root`, and what it left running (known by its HOME). Not what runs on edge-1: that is another machine. */
export async function own({ W, home, root }) {
  const rows = new Map(), envs = new Set();
  for (const l of (await real(["-axwwo", "pid=,ppid=,pgid=,user=,command="])).out.split("\n")) { const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l); if (m) rows.set(+m[1], { pid: +m[1], ppid: +m[2], pgid: +m[3], user: m[4], cmd: m[5] }); }
  for (const l of (await real(["-axEwwo", "pid=,command="])).out.split("\n")) if (`${l} `.includes(` HOME=${home} `)) envs.add(Number.parseInt(l));
  const found = new Set([root, ...envs].filter((p) => rows.has(p))), away = (r) => r.cmd.match(/\/bench\/(?:real|fresh)\//) || rows.get(r.ppid)?.cmd.includes(`${W}/bin/ssh`);
  for (let size = 0; size !== found.size;) { size = found.size; for (const r of rows.values()) if (found.has(r.ppid) && !away(r)) found.add(r.pid); }
  return [...found].map((p) => rows.get(p)).filter((r) => !away(r)).sort((a, b) => a.pid - b.pid);
}

/** A number no process has, for the bare header. */
const nobody = () => { for (let p = 99998; ; p--) try { process.kill(p, 0); } catch (e) { if (e.code === "ESRCH") return p; } };

const VALUE = { ps: "oOpgGtTuU", pgrep: "dgGPtuUFs", pkill: "gGPtuUFs", killall: "utcs" };
async function answer(req, box) {
  const [name, ...args] = req.argv, rows = (await own(box)).filter((r) => r.pid !== req.pid);
  if (name === "ps") {
    // The choice of processes is made here, the columns are left to the real program.
    const keep = []; let want;
    for (let i = 0; i < args.length; i++) {
      if (args[i].startsWith("--")) { keep.push(args[i]); continue; }
      const dash = args[i].startsWith("-"), word = dash ? args[i].slice(1) : args[i]; let left = "";
      if (/^[\d, ]+$/.test(word)) { want = [...(want ?? []), ...word.match(/\d+/g).map(Number)]; continue; }
      for (let k = 0; k < word.length; k++) {
        const c = word[k];
        if ("aAexdHT".includes(c)) continue;
        if (VALUE.ps.includes(c) && (dash || c !== "u" && c !== "U")) {
          const v = word.slice(k + 1) || args[++i] || "", ids = (v.match(/\d+/g) ?? []).map(Number);
          if (c === "o" || c === "O") keep.push(`-${c}`, v); else if (c === "p") want = [...(want ?? []), ...ids]; else if (c === "g" || c === "G") want = [...(want ?? []), ...rows.filter((r) => ids.includes(r.pgid)).map((r) => r.pid)];
          break;
        }
        left += c;
      }
      if (left) keep.push((dash ? "-" : "") + left);
    }
    const list = rows.filter((r) => !want || want.includes(r.pid)).map((r) => r.pid);
    const r = await real([...keep, "-p", (list.length ? list : [nobody()]).join(",")]);
    return { ...r, code: list.length ? r.code : 1 };
  }
  const o = {}, rest = []; let sig = "SIGTERM";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") { rest.push(...args.slice(i + 1)); break; }
    if (!a.startsWith("-") || a === "-") { rest.push(a); continue; }
    const s = a.replace(/^-(?:SIG)?/, "");
    if (name !== "pgrep" && (/^\d+$/.test(s) || constants.signals[`SIG${s}`])) { sig = /^\d+$/.test(s) ? Number(s) : `SIG${s}`; continue; }
    for (let k = 1; k < a.length; k++) { if (VALUE[name].includes(a[k])) { o[a[k]] = a.slice(k + 1) || args[++i] || ""; break; } o[a[k]] = true; }
  }
  if (!rest.length && !["P", "g", "u", "U"].some((k) => o[k])) return { out: "", err: `usage: ${name} [-signal] [-lfvx] pattern ...\n`, code: 2 };
  // Like the real one: its own ancestors are left out unless -a is given.
  const up = new Set(); for (let r = (await own(box)).find((x) => x.pid === req.pid); r; r = rows.find((x) => x.pid === r.ppid)) up.add(r.pid);
  const prog = (c) => c.split(" ")[0].split("/").pop(), ids = (v) => String(v).split(",").map(Number); let hit;
  try {
    hit = rows.filter((r) => (o.a || !up.has(r.pid)) && (!o.P || ids(o.P).includes(r.ppid)) && (!o.g || ids(o.g).includes(r.pgid)) && (!rest.length || !!o.v !== rest.some((p) => (name === "killall" ? prog(r.cmd) === p : (o.x ? new RegExp(`^(?:${p})$`, o.i ? "i" : "") : new RegExp(p, o.i ? "i" : "")).test(o.f ? r.cmd : prog(r.cmd))))));
  } catch { return { out: "", err: `${name}: Cannot compile regular expression\n`, code: 2 }; }
  if (o.n) hit = hit.slice(-1); if (o.o) hit = hit.slice(0, 1);
  if (name !== "pgrep") return { out: "", err: hit.length || name !== "killall" ? "" : "No matching processes were found\n", code: hit.length ? 0 : 1, kill: hit.map((r) => r.pid), sig: typeof sig === "number" ? sig : constants.signals[sig] };
  const sep = o.d ?? "\n";
  return { out: o.q || !hit.length ? "" : hit.map((r) => (o.l ? `${r.pid} ${o.f ? r.cmd : prog(r.cmd)}` : r.pid)).join(sep) + "\n", err: "", code: hit.length ? 0 : 1 };
}

/** Puts the four commands into bin/ and answers them. `root` is called for each question. Returns what the harness has to load to reach them by their full path too. */
export function serve({ W, home, root }) {
  const sock = join(W, "ps.sock"), text = fs.readFileSync(join(import.meta.dirname, "ps.py"), "utf8").replace("@SOCK@", sock);
  for (const n of ["ps", "pgrep", "pkill", "killall"]) fs.writeFileSync(join(W, "bin", n), text, { mode: 0o755 });
  const server = net.createServer({ allowHalfOpen: true }, (c) => { let got = ""; c.on("error", () => {}); c.on("data", async (d) => { got += d; if (!got.endsWith("\n")) return; let r; try { r = await answer(JSON.parse(got), { W, home, root: root() }); } catch (e) { r = { out: "", err: `${e.message}\n`, code: 1 }; } c.end(JSON.stringify(r)); }); }).listen(sock);
  return { close: () => server.close(), hook: `import cp from 'node:child_process'; import { syncBuiltinESMExports } from 'node:module'; import { promisify } from 'node:util';
const own = (s) => typeof s === 'string' ? s.replace(/(?<![\\w.\\/-])(?:\\/bin\\/(ps)|\\/usr\\/bin\\/(pgrep|pkill|killall))(?![\\w.-])/g, (_, a, b) => '${W}/bin/' + (a ?? b)) : s;
for (const n of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync']) { const f = cp[n]; cp[n] = function (file, args, ...r) { return f.call(this, own(file), Array.isArray(args) ? args.map(own) : args, ...r); };
  const p = f[promisify.custom]; if (p) cp[n][promisify.custom] = (file, args, ...r) => p(own(file), Array.isArray(args) ? args.map(own) : args, ...r); }
syncBuiltinESMExports();
` };
}
export const DENY = `(deny process-exec ${["/bin/ps", "/usr/bin/pgrep", "/usr/bin/pkill", "/usr/bin/killall", "/usr/bin/top"].map((p) => `(literal "${p}")`).join("")})`;
