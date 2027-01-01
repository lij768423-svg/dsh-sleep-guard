// Facts for the command advice that need this machine: a parse-only syntax check and a look at
// the file system. Shared by the DSH plugin and the Pi extension. Nothing given to
// it is ever executed: shells run with -n, Python only compiles.
import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const PY = `import sys, json, warnings
warnings.simplefilter("ignore")
try:
    compile(sys.stdin.buffer.read(), "code", "exec", dont_inherit=True)
except SyntaxError as e:
    print(json.dumps({"line": e.lineno or 0, "message": e.msg, "version": sys.version_info[:2]}))
except Exception:
    pass
`;
const first = (paths) => paths.find((p) => existsSync(p));
/** A program by its usual paths, and only if none of them exists by PATH: NixOS has neither /bin/bash nor /bin/ps. Undefined when there is none. */
export const locate = (name, usual) => first(usual) ?? (process.env.PATH ?? "").split(":").filter((dir) => isAbsolute(dir)).map((dir) => join(dir, name)).find((p) => {
  try { accessSync(p, constants.X_OK); return statSync(p).isFile(); } catch { return false; }
});
// The newest one: code for a newer version must not look wrong. Apple's python3 is a stub without the command line tools.
const python = () => first(["/opt/homebrew/bin/python3", "/usr/local/bin/python3"])
  ?? (process.platform !== "darwin" ? "python3" : first(["/Library/Developer/CommandLineTools/usr/bin/python3"]));
const bash = () => locate("bash", ["/opt/homebrew/bin/bash", "/usr/local/bin/bash", "/bin/bash", "/usr/bin/bash"]);

function run(file, args, input, ms) {
  return new Promise((resolve) => {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: "C", PYTHONIOENCODING: "utf-8" };
    let child, out = "";
    try { child = spawn(file, args, { env, stdio: ["pipe", "pipe", "pipe"], timeout: ms, killSignal: "SIGKILL" }); } catch { return resolve(undefined); }
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { if (out.length < 4000) out += d; });
    child.on("error", () => resolve(undefined));
    child.stdin.on("error", () => {});
    child.on("close", (code, signal) => resolve(signal ? undefined : { code, out }));
    child.stdin.end(input);
  });
}

/** { line, message } when `code` cannot be parsed as `lang`; undefined when it can, or when that is not certain. */
export async function syntax(lang, code, ms = 3000) {
  if (code.length > 200000 || code.includes("\0")) return undefined;
  if (lang === "python") {
    const file = python(), r = file && await run(file, ["-I", "-c", PY], code, ms);
    let bad;
    try { bad = r?.out.trim() ? JSON.parse(r.out) : undefined; } catch {}
    if (!bad || ((bad.version[0] < 3 || bad.version[1] < 12) && /\b[rRbB]?[fF][rR]?['"]|^\s*(?:match|type)\s/m.test(code))) return undefined;
    return { line: bad.line, message: bad.message };
  }
  const file = lang === "zsh" ? locate("zsh", ["/bin/zsh", "/usr/bin/zsh"]) : bash();
  if (!file || /\bextglob\b/.test(code)) return undefined;
  const r = await run(file, lang === "zsh" ? ["-f", "-n"] : ["--noprofile", "--norc", "-n"], code, ms);
  if (!r || r.code === 0) return undefined;
  // macOS ships bash 3.2, which cannot read some newer syntax.
  if (file === "/bin/bash" && process.platform === "darwin" && /\$\([^)]*\bcase\b|\|&|&>>|;;?&|\bcoproc\b|\$\([^)]*<</.test(code)) return undefined;
  const m = /line (\d+): ([^\n]*)/.exec(r.out) ?? /:(\d+): ([^\n]*)/.exec(r.out);
  return m ? { line: Number(m[1]), message: m[2].replace(/^syntax error[:,]?\s*(?=\S)/, "").replace("unexpected token ", "unexpected ").slice(0, 160) } : undefined;
}

/** Names in a directory, or undefined when it cannot be read. */
export function list(dir) {
  try { return readdirSync(dir).slice(0, 5000); } catch { return undefined; }
}

export const probe = Object.freeze({ syntax, exists: existsSync, list });
