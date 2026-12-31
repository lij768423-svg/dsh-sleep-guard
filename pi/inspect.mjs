import { statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { timeouts } from "../lib/advice.js";
import { TEXT } from "./text.mjs";

// A batch job under its own `timeout` of at most this many seconds is no longer than a sample.
const SHORT = 60;

// A lexical pass only. Bash -n is authoritative for grammar. Avoid treating quoted arguments as commands.
function lex(s) {
  const out = [];
  let word = "", quote = "", active = false;
  function flush() {
    if (active) out.push({ word });
    word = ""; active = false;
  }
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && quote !== "'" && i+1 < s.length) {
      const n = s[i+1];
      if (!quote || /["\\$\x60\n]/.test(n)) {
        if (n !== "\n") { active = true; word += n; }
        i++; continue;
      }
    }
    if (quote) {
      if (c === quote) quote = "";
      else word += c;
    } else if (c === "'" || c === '"') { quote = c; active = true; }
    else if (c === "#" && !active) {
      const end = s.indexOf("\n", i);
      if (end < 0) break;
      i = end-1;
    } else if (/[;&|()<>\n]/.test(c)) {
      flush();
      const op = s.slice(i,i+3).match(/^(?:<<<|&>>|>>|>\||>&|&>|<<|<>|<&|&&|\|\||.)/)?.[0] ?? c;
      out.push({ op }); i += op.length-1;
    } else if (/\s/.test(c)) flush();
    else { active = true; word += c; }
  }
  flush();
  return out;
}

function literalPath(cwd, file, dir, t, clean) {
  if (!file || file === "-" || /[$*?[\]{}~\x60]/.test(file)) return;
  try {
    const st = statSync(resolve(cwd, file));
    if (dir && !st.isDirectory()) return t.cdNoDir;
  } catch (e) {
    if (["ENOENT","ENOTDIR"].includes(e.code)) return t.noInput(clean(file).slice(0,160));
  }
}

const literalReaders = /^(?:cat|ls|wc|stat|file|head|tail|cd|cp|mv|node|nodejs|python[23]?(?:\.\d+)?|bash|sh|zsh)$/;

/** Arguments that cannot work (`error`), and whether this is a batch job that has to prove itself on a sample first (`batch`). */
export function inspect(cwd, command, t=TEXT.zh, clean=text => text) {
  const tokens = lex(command), simple = !/[\n;]|\|\||&/.test(command.replaceAll("&&",""));
  let batch = false, error, words = [], first = true, pathsStillValid = true;
  function check() {
    if (!words.length) return;
    let i = 0;
    while (i < words.length && (/^\w+=/.test(words[i]) ||
      /^(?:then|do|if|elif|else|while|until|!|\{|\}|time|command|builtin|exec|env|nohup)$/.test(words[i]))) i++;
    const raw = words[i] || "", name = basename(raw), args = words.slice(i+1), [a,b] = args;
    const plain = args.filter(x => !x.startsWith("-")), flags = args.slice(0, args.includes("--") ? args.indexOf("--") : args.length);
    const short = /^g?timeout$/.test(name) && timeouts("timeout "+args.join(" "))[0] <= SHORT;
    if (flags.some(x => /^(?:--full-run|--all-shards|--epochs(?:=\d+)?|--num-epochs(?:=\d+)?)$/.test(x)) && !short ||
        name === "parallel" || (name === "xargs" && args.some(x => /^-P/.test(x)))) batch = true;
    if (i === 0 && simple) {
      if (/^(?:cp|mv)$/.test(name) && !args.some(x => x.startsWith("-")) && plain.length < 2 &&
          !args.some(x => /[$*?[{\x60]/.test(x))) error ||= t.missingArg(name);
      if (/^(?:head|tail)$/.test(name) && /^-(n|c)$/.test(a) && (!b || /^[A-Za-z]+$/.test(b)))
        error ||= t.needNumber(name,a);
      if (name === "sleep" && (!a || (/^[A-Za-z]+$/.test(a) && a !== "infinity"))) error ||= t.needTime;
      if (name === "git" && /^(statsu|stauts|staus|satus|commmit|chekcout|brnach)$/.test(a)) error ||= t.gitTypo;
      if (pathsStillValid && literalReaders.test(name) && a && !a.startsWith("-"))
        error ||= literalPath(cwd, a, name === "cd", t, clean);
      if (pathsStillValid && raw.includes("/")) error ||= literalPath(cwd, raw, false, t, clean);
    }
    if (!/^(sleep|true|false|pwd|echo|printf|cat|ls|wc|head|tail)$/.test(name) || command.includes(">"))
      pathsStillValid = false;
    words = []; first = false;
  }
  for (let i=0; i<tokens.length; i++) {
    const {word, op} = tokens[i];
    if (word !== undefined) words.push(word);
    else if (op.includes(">") || op.startsWith("<")) {
      const path = tokens[++i]?.word;
      if (op === "<" && first && !/[;&\n|]/.test(command)) error ||= literalPath(cwd,path,false,t,clean);
    } else check();
  }
  check();
  return { error, batch };
}
