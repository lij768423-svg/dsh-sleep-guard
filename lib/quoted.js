// Is a `sleep 30` inside quotes something that will run, or text that is searched for, printed or replaced?
// `pgrep -f "sleep 30"` waits for nothing, `bash -c "sleep 30"` does. In doubt it is text: a wait that gets through still has its
// time limit, a harmless command that is refused has nothing.

const SHELLS = /^(?:ba|z|da|k|a)?sh$/, CODE = /^(?:python[\d.]*|node|nodejs|deno|bun|perl|ruby|php|osascript)$/;
const base = (word) => word.replace(/^.*\//, "");
const wordsOf = (text) => text.replace(/\\\n/g, " ").match(/(?:[^\s"'\\]|\\[\s\S]|"(?:[^"\\]|\\[\s\S])*"|'[^']*')+/g) ?? [];
const LEAD = /^(?:do|then|else|if|elif|while|until|!|\{|time|exec|command|nohup|setsid|\w+=.*)$/s;
const WRAP = /^(?:g?timeout|nice|ionice|stdbuf|caffeinate|xargs|sshpass|tailscale|env|sudo|doas)$/;
const SSH_VALUE = /^-[bcDEeFIiJLlmOopQRSWw]$/;

/** What runs the text that comes next: "shell", the name of an interpreter, or undefined. `doc`: it comes on standard input. */
function runner(words, doc = false) {
  let at = 0;
  for (; at < words.length; at++) {
    const wrap = base(words[at]);
    if (!WRAP.test(wrap)) { if (LEAD.test(words[at])) continue; break; }
    // Its options and limits: `timeout -k 5 90`, `sudo -u me`, `sshpass -p …`.
    while (/^-|^\d+(?:\.\d+)?[smhd]?$/.test(words[at + 1] ?? "")) { at++; if (/^(?:sudo|doas|sshpass|env)$/.test(wrap) && /^-[ugpf]$/.test(words[at])) at++; }
  }
  const first = base(words[at] ?? "");
  if (first === "ssh") {
    for (at++; at < words.length && words[at].startsWith("-"); at++) if (SSH_VALUE.test(words[at])) at++;
    const rest = words.slice(at + 1);
    return at < words.length && !rest.length ? "shell" : runner(rest, doc);
  }
  if (/^(?:eval|watch|parallel|powershell(?:\.exe)?|pwsh|cmd(?:\.exe)?)$/i.test(first)) return "shell";
  if (/^(?:su|runuser|script)$/.test(first) && /^-\w*c$/.test(words.at(-1))) return "shell";
  // Also behind timeout, docker exec, xargs and the like.
  const i = words.findLastIndex((w, n) => n >= at && (SHELLS.test(base(w)) || CODE.test(base(w)) || /^(?:powershell(?:\.exe)?|cmd(?:\.exe)?)$/i.test(base(w))));
  if (i < 0) return undefined;
  const name = base(words[i]), options = words.slice(i + 1);
  if (/^(?:powershell|cmd)/i.test(name)) return "shell";
  if (doc) return options.every((w) => /^-/.test(w)) ? (SHELLS.test(name) ? "shell" : name) : undefined;
  if (!options.length || !/^-/.test(options.at(-1))) return undefined;
  return SHELLS.test(name) ? (/^-\w*c$/.test(options.at(-1)) ? "shell" : undefined) : /^(?:-\w*[cepr]|--eval|--print)$/.test(options.at(-1)) ? name : undefined;
}

/** The text of a quoted argument, read by whatever its command hands it to. */
function argument(segment, text, call, after) {
  let words = wordsOf(segment);
  const doc = words.at(-1) === "<<<";
  if (doc) words = words.slice(0, -1);
  const by = runner(words, doc);
  // ssh box bash -c "'…'": the outer quotes are gone when the other side reads it.
  if (by === "shell" && /\bssh\s/.test(segment)) text = text.replace(/^['"]/, "");
  return by === "shell" ? shell(text, call, after) : by ? code(by, text, call, after) : false;
}

// 'a'"'"'b': several quoted parts are one argument.
const joined = (text) => text.replace(/'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\([\s\S])/g, (_, one, two, char) => one ?? (two === undefined ? char : unescape(two)));
const unescape = (text) => text.replace(/\\(["\\$`])/g, "$1");

/** Whether what follows the shell text `s` would run. `s` ends right in front of the sleep. */
function shell(s, call, after) {
  const answer = read(0, false);
  return typeof answer === "boolean" ? answer : true;

  /** Reads commands from `i`; returns the answer, or the index of the parenthesis that closes them. */
  function read(i, nested) {
    let from = i, word = i, docs = [];
    const quoted = (open, text) => /^['"]/.test(s.slice(word, open))
      ? argument(s.slice(from, word), joined(s.slice(word, open)) + text, call, after) : argument(s.slice(from, open), text, call, after);
    for (; i < s.length; i++) {
      const c = s[i];
      if (c === "\\") i++;
      else if (c === "'") {
        const ansi = s[i - 1] === "$", open = i;
        for (i++; i < s.length && s[i] !== "'"; i++) if (ansi && s[i] === "\\") i++;
        if (i >= s.length) return quoted(open, s.slice(open + 1));
      } else if (c === '"') {
        const open = i, got = double(i);
        if (typeof got === "boolean") return got;
        if (got >= s.length) return quoted(open, unescape(s.slice(open + 1)));
        i = got;
      } else if (c === "`") {
        const end = s.indexOf("`", i + 1);
        if (end < 0) return shell(s.slice(i + 1), call, after);
        i = end;
      } else if (c === "#" && (i === 0 || /[\s;&|(]/.test(s[i - 1]))) {
        const end = s.indexOf("\n", i);
        if (end < 0) return true; // a comment: not a matter of quotes
        i = end - 1;
      } else if (s.startsWith("<<<", i)) i += 2;
      else if (s.startsWith("<<", i)) {
        const m = /^<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/.exec(s.slice(i, i + 80));
        if (m) { docs.push({ end: m[2], words: wordsOf(s.slice(from, i)) }); i += m[0].length - 1; }
      } else if (c === "\n" && docs.length) {
        for (const doc of docs) {
          const rest = s.slice(i + 1), end = new RegExp(`^\\t*${doc.end}[ \\t]*$`, "m").exec(rest);
          if (!end || i + 1 + end.index + end[0].length >= s.length) {
            const by = runner(doc.words, true);
            return by && by !== "shell" ? code(by, rest, call, after) : shell(rest, call, after);
          }
          i += 1 + end.index + end[0].length;
        }
        docs = [];
        from = word = i + 1;
      } else if (c === "(") {
        const end = read(i + 1, true);
        if (typeof end === "boolean") return end;
        i = end;
        from = word = i + 1;
      } else if (c === ")" && nested) return i;
      else if (/[;|\n)]/.test(c) || (c === "&" && !/[<>]/.test(s[i - 1] ?? "") && s[i + 1] !== ">")) from = word = i + 1;
      else if (/\s/.test(c)) word = i + 1;
    }
    return nested ? true : i;
  }

  /** Index of the closing quote, `s.length` if there is none, or the answer if the text ends inside a `$(…)`. */
  function double(i) {
    for (i++; i < s.length && s[i] !== '"'; i++) {
      if (s[i] === "\\") i++;
      else if (s[i] === "`") {
        const end = s.indexOf("`", i + 1);
        if (end < 0) return shell(s.slice(i + 1), call, after);
        i = end;
      } else if (s.startsWith("$(", i)) {
        const end = read(i + 2, true);
        if (typeof end === "boolean") return end;
        i = end;
      }
    }
    return Math.min(i, s.length);
  }
}

// Functions that start a program. `run`, `call` and `exec` mean many things: only next to the module they come from.
const START = "(?:\\bos\\.(?:system|popen)|\\bsubprocess\\.\\w+|\\bPopen|\\bcheck_(?:call|output)|\\bget(?:status)?output|\\bcreate_subprocess_\\w+|\\bexec(?:File)?Sync|\\bspawn(?:Sync)?|\\bexecFile|\\bsystem|\\bshell_exec|\\bpassthru)";
const starts = (text) => (/\bsubprocess\b/.test(text) ? `(?:${START}|\\b(?:run|call))` : /\bchild_process\b/.test(text) ? `(?:${START}|\\bexec)` : START);

/** The same for code of an interpreter. `call`: the sleep is a call such as time.sleep(60), not a shell command. */
function code(lang, s, call, after) {
  const hash = /^(?:python|perl|ruby|php)/.test(lang);
  let open = -1, quote = "";
  for (let i = 0; i < s.length; i++) {
    if (quote) {
      if (s[i] === "\\") i++;
      else if (s.startsWith(quote, i)) { i += quote.length - 1; quote = ""; }
    } else if (/["'`]/.test(s[i])) {
      quote = s.startsWith(s[i].repeat(3), i) ? s[i].repeat(3) : s[i];
      open = i;
      i += quote.length - 1;
    } else if ((hash && s[i] === "#") || (!hash && s.startsWith("//", i))) {
      const end = s.indexOf("\n", i);
      if (end < 0) return false;
      i = end;
    }
  }
  if (!quote) return call || /^(?:perl|ruby|php)$/.test(lang);
  const before = s.slice(0, open).replace(/\b[rbfu]{1,2}$/i, ""), text = s.slice(open + quote.length), start = starts(s + after);
  const given = new RegExp(`${start}\\s*\\(([^()]*)$`).exec(before)?.[1];
  if (given !== undefined) {
    const option = /(['"])-\w*[ce]\1\s*,\s*$/.test(given); // ["bash", "-c", "…"]
    if (option) return /python|node|perl|ruby/.test(given) ? code(/python|node|perl|ruby/.exec(given)[0], text, call, after) : shell(text, call, after);
    return /^\s*(?:args\s*=\s*)?\[?\s*$/.test(given) && shell(text, call, after);
  }
  const name = /(?:^|[\s;,(])(\w+)\s*=\s*$/.exec(before)?.[1];
  if (name && new RegExp(`${start}\\s*\\(\\s*\\[?\\s*${name}\\b`).test(after)) return shell(text, call, after);
  if (/^(?:perl|ruby|php)$/.test(lang) && (quote === "`" || /\b(?:system|exec)\s*$/.test(before))) return shell(text, call, after);
  return lang === "osascript" && /\bdo shell script\s*$/.test(before) && shell(text, call, after);
}

/** Whether the sleep at `index` is only text inside quotes. `call`: see code(). */
export const onlyText = (command, index, call = false) => !shell(command.slice(0, index), call, command.slice(index));
