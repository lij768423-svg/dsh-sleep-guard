// Command advice shared by the DSH plugin (lib/index.js) and the Pi extension
// (pi/index.ts), which import this same file. It imports nothing and knows
// neither harness: the adapters pass in facts and deliver the text.
//
//   wide-search  find/grep -r/rg/du/ls -R over a huge directory with no limit
//   rerun        the same command again while it runs, or after it timed out and no file was changed since
//   trial        a long script run in full before any small run has worked
//   trial-args   the small run that worked used another value for an option than the full one
//   long-run     (advice) the agent itself expects ten minutes or more
//   overtime     (reminder) far past the stated estimate, or long and silent
//   inner-syntax code handed to ssh, bash -c, python -c or a heredoc does not parse
//   nested       (advice) two or more layers of quotes and a quoting error in the output
//   wait-path    a loop or tail -f waits for a file that is not there
//   self-match   a loop on another machine asks `pgrep -f NAME`, and its own shell carries NAME: it never sees the program end
//   loop-check   (reminder) a wait loop still runs after 90 seconds: look once at what it waits for
//   loop-again   a wait loop ran to its own limit, and the next one waits for the same thing without a look in between
//
// inner-syntax and wait-path get their facts from probe.js and let the same command through the second time.
// One way past every refusal: a first line `# 预计 N 秒，因为 <理由>` or `# est Ns because <reason>`.

export const ADVICE_DEFAULTS = Object.freeze({
  trialMinSec: 120, // stated estimate from which a small run must come first
  overFactor: 2, // remind at estimate * overFactor, and at least overMinSec past it
  overMinSec: 15,
  unstatedSec: 90, // no estimate: remind after this long ...
  transferSec: 150, // the same for a copy or a download
  unstatedQuietSec: 45, // ... if there was no output for this long
  searchTimeoutSec: 60, // a search under its own `timeout` this short is left alone
  searchDepth: 6,
  rerunWindowSec: 3600,
  bigDirs: Object.freeze([]), // more directories to treat as huge
  longSec: 600, // stated estimate from which the agent is asked to check units and tell the user ...
  longNoticeSec: 15, // ... this long after the start
  loopCheckSec: 90, // a wait loop still running after this long is worth one look
});

/** The rules and whether they are on by default. nested and wait-path never helped in the
 * comparison runs so far, so they wait for evidence. */
export const RULES = Object.freeze({ "wide-search": true, rerun: true, "inner-syntax": true, "trial-args": true, "long-run": true, overtime: true, trial: true,
  "self-match": true, "loop-check": true, "loop-again": true, follow: true,
  nested: false, "wait-path": false });
/** Whether a rule is on, given the switches a user set. */
export const isOn = (rules, rule) => rules?.[rule] ?? RULES[rule] ?? true;

const UNIT = { "": 1, s: 1, m: 60, h: 3600, d: 86400 };
const ESTIMATE = /(?:^|[ \t])#[ \t]*(?:预计|估计|est(?:imate)?d?|expect(?:ed)?)(?:[ \t:：~]|需要?|还?要|耗时|用时|时间|最多|最长|不到|大?约|about|at most|up to)*(?:\d+(?:\.\d+)?[ \t]*[-–~～到至][ \t]*)?(\d+(?:\.\d+)?)[ \t]*(秒钟?|分钟?|个?小时|s(?:ec\w*)?|m(?:in\w*)?|h(?:ours?|r)?)?(?![\w\d])([^\n]*)/im;
// Other ways to write it in English, with a unit: "# estimated time: 30s", "# est. ~2 min", "# ETA 5m", "# should take about 40 seconds".
const ESTIMATE_EN = /(?:^|[ \t])#[ \t]*(?:(?:est(?:imate)?d?|expect(?:ed|s)?|approx(?:imate)?)\b|eta\b|(?:this[ \t]+)?(?:(?:should|will|may|might|can)[ \t]+(?:take|run|need|finish)|takes|needs)\b)(?:[ \t:~≈=.<]|\b(?:it|this|command|run|running|build|total|wall|time|runtime|duration|to|take|finish|complete|be|is|of|in|for|less|under|within|no|more|than|at|most|up|a|maximum|max|about|around|approx|approximately|roughly|some)\b)*(?:\d+(?:\.\d+)?[ \t]*(?:s(?:ec\w*)?|m(?:in\w*)?|h(?:ours?|rs?)?)?[ \t]*(?:[-–~]|\bto\b)[ \t]*)?(\d+(?:\.\d+)?)[ \t-]*(s(?:ec\w*)?|m(?:in\w*)?|h(?:ours?|rs?)?)(?![\w\d])([^\n]*)/im;
const estimateIn = (command) => ESTIMATE.exec(command) ?? ESTIMATE_EN.exec(command);
const withoutEstimate = (command) => command.replace(new RegExp(ESTIMATE.source, "gim"), "").replace(new RegExp(ESTIMATE_EN.source, "gim"), "");

/** `# 预计 90 秒，因为 …` anywhere in the command: { seconds, reason }. */
export function parseEstimate(command) {
  const m = estimateIn(command);
  if (!m) return undefined;
  const unit = (m[2] ?? "").toLowerCase();
  const seconds = Number(m[1]) * (/^(?:分|m)/.test(unit) ? 60 : /^(?:个?小|h)/.test(unit) ? 3600 : 1);
  const reason = m[3].replace(/^[\s,，。.;；:：、(（-]*(?:因为|理由是?|because|reason)?[\s:：]*/i, "").trim();
  return seconds > 0 ? { seconds, reason: reason.length >= 2 ? reason : "" } : undefined;
}

/** What makes two commands "the same": comments with estimates, `timeout N` values and spacing do not count. */
export function normalize(command) {
  return withoutEstimate(command).replace(/\btimeout\s+(?:-[ks]\s+\S+\s+|-\S+\s+)*\d+(?:\.\d+)?[smhd]?\s+/g, "").replace(/\s+/g, " ").trim();
}

/** The limits `timeout N` in a command, in seconds. */
export const timeouts = (text) => [...text.matchAll(/\btimeout\s+(?:-[ks]\s+\S+\s+|-\S+\s+)*(\d+(?:\.\d+)?)([smhd]?)(?=\s)/g)].map((m) => Number(m[1]) * UNIT[m[2]]);

// ---- huge searches -------------------------------------------------------

const SEARCH = /(?<![\w.$/-])(?:\/(?:usr\/|opt\/homebrew\/)?bin\/)?(find|bfs|e?grep|ggrep|rg|du|ls|fd)(?=\s)/g;
// What may stand between the start of a command and the program itself.
const LEAD = /(?:^|[;&|(`\n{'"!]|\$\(|\b(?:do|then|else))\s*(?:(?:\w+=(?:'[^']*'|"[^"]*"|[^\s'"]*)|sudo(?:\s+-[ugU]\s+\w+|\s+-\w+)*|nice(?:\s+-n\s*\d+)?|ionice(?:\s+-\w+\s*\d*)*|time|exec|command|env|nohup|stdbuf\s+\S+|timeout(?:\s+-\S+)*\s+[\d.]+[smhd]?)\s+)*$/;
const VALUE_FLAGS = {
  grep: /^(?:-[efmABCdD]|--(?:regexp|file|max-count|include|exclude|exclude-dir|context|after-context|before-context))$/,
  rg: /^(?:-[efgtTmABCMjdrE]|--(?:glob|iglob|type|type-not|max-count|max-depth|max-columns|threads|regexp|file|replace|context|after-context|before-context|sort|max-filesize))$/,
  du: /^(?:-[dIBt]|--(?:max-depth|exclude|block-size|threshold))$/,
  fd: /^(?:-[detEcxXj]|--(?:max-depth|type|extension|exclude))$/,
  ls: /^$/,
};

// ls -R stops once head has what it asked for; head -n -5 reads everything. find and grep may never fill it.
const TO_HEAD = /^(?:[^|;&\n>]|\d?>&\d|2>>?\s*(?=[^\s|;&>]))*\|&?\s*head(?=[\s'")]|$)(?!\s+(?:-\w+\s+)*(?:-[nc]\s*|--(?:lines|bytes)[= ])-)/;

const SHELL = /(?:^|[\s/;&|('"])(?:ssh|bash|sh|zsh|dash|eval|su|kubectl|docker|podman|watch|script)\s/;

/** Blank out heredoc bodies that no shell runs (files, Python …), keeping offsets. */
export function shellText(command) {
  const lines = command.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /<<-?\s*\\?(['"]*)([A-Za-z_]\w*)/.exec(lines[i]);
    if (!m) continue;
    const run = SHELL.test(` ${lines[i].slice(0, m.index)} `) && !/\b(?:python[\d.]*|node|perl|ruby|psql|sqlite3|mysql)\b[^;&|]*$|\bcat\b[^;&|]*$|\btee\b/.test(lines[i].slice(0, m.index)) && !/^[^\n]*?\bcat\s*>/.test(lines[i]);
    let j = i + 1;
    for (; j < lines.length && lines[j].trim().replace(/['"\\]+$/, "") !== m[2]; j++) if (!run) lines[j] = " ".repeat(lines[j].length);
    i = run ? i : j;
  }
  return lines.join("\n");
}

/** The quote around `index` ("" for none), or undefined when that text would not run:
 * it is in a comment, or in a quoted argument of a program that is no shell. */
function enclosing(text, index) {
  let quote = "", opened = -1;
  for (let i = 0; i < index; i++) {
    const c = text[i];
    if (c === "\\" && quote !== "'") { i++; continue; }
    if (quote) { if (c === quote) quote = ""; continue; }
    if (c === "'" || c === '"') { quote = c; opened = i; }
    else if (c === "#" && (i === 0 || /\s/.test(text[i - 1]))) {
      const end = text.indexOf("\n", i);
      if (end < 0 || end >= index) return undefined;
      i = end;
    }
  }
  if (!quote) return "";
  const segment = text.slice(0, opened).split(/\|\||&&|[;|\n]/).pop();
  return SHELL.test(` ${segment}`) ? quote : undefined;
}

/** Words of one simple command starting at `from`, inside the quote `outer`. `clean` is false when nested escapes make them unsure. */
function words(text, from, outer) {
  const out = [];
  let word = "", quote = "", depth = 0, open = false, clean = true;
  const push = () => { if (open) out.push(word); word = ""; open = false; };
  for (let i = from; i < text.length; i++) {
    let n = 0;
    while (text[i + n] === "\\") n++;
    const c = text[i + n];
    i += n;
    if (c === undefined) break;
    if (c === "'" || c === '"') {
      if (c === outer && n === 0) break; // the surrounding `ssh '…'` ends here
      if (quote) {
        if (c === quote && n === depth) quote = "";
        else word += c;
      } else if (n === 0 || outer) { quote = c; depth = n; open = true; }
      else { word += c; open = true; }
      if (n > 1) clean = false;
    } else if (quote) word += c;
    else if (n > 0) { if (c !== "\n") { word += c; open = true; } }
    else if (/[;|&\n)`<]/.test(c)) {
      if (c === "&" && text[i - 1] === ">") { word += c; continue; }
      break;
    } else if (/\s/.test(c)) push();
    else { word += c; open = true; }
  }
  if (quote) clean = false;
  push();
  const args = out.filter((w, i, all) => !/^\d*>/.test(w) && !/^\d*>>?$/.test(all[i - 1] ?? ""));
  return { args, clean };
}

const HUGE = /^(?:\/|~|\/(?:Users|home|data|mnt|media|Volumes|usr|var|opt|srv|System|Library|private|private\/var|nix)|~\/Library|\/(?:Users|home|mnt|media|Volumes)\/[^/]+)$/;
// Fine to list, but full of session logs, models or dependencies: grep -r reads all of it
// (30 to 600 seconds in the history). rg skips most of it and was fast, so it is not included.
const HEAVY = /^(?:~\/\.(?:codex|claude|grok|hermes|gemini)(?:\/(?:sessions|projects|archived_sessions)(?:\/\d+)*)?|\/data\/(?:compose|projects|comfyui|comfyui\/models))$/;

function bigDirectory(path, { cwd, home, remote, bigDirs, content, typed }) {
  if (!path) return undefined;
  let p = path.replace(/^\$\{?HOME\}?/, "~").replace(/\/+\*{1,2}$/, "").replace(/(.)\/+$/, "$1") || "/";
  if (p === "." || p === "./" || p === "$PWD") p = cwd ?? (remote ? "~" : ".");
  p = p.replace(/(.)\/+$/, "$1");
  if (home && p === home) p = "~";
  if (bigDirs.includes(p) || (home && bigDirs.includes(p.replace(/^~/, home)))) return p;
  if (home && p.startsWith(`${home}/.`)) p = `~${p.slice(home.length)}`;
  // A text search limited to one kind of file took 0 to 12 seconds in most of the history: not worth a refusal.
  if (typed && (content ? HEAVY.test(p) : p === "~" || /^\/(?:Users|home)\/[^/]+$/.test(p))) return undefined;
  return HUGE.test(p) || (content && HEAVY.test(p)) ? p : undefined;
}

/** The first unlimited search of a huge directory in a command, if any. */
export function wideSearch(command, { cwd, home, mac = false, bigDirs = [] } = {}, cfg = ADVICE_DEFAULTS) {
  command = shellText(command);
  for (const m of command.matchAll(SEARCH)) {
    const before = command.slice(0, m.index);
    if (!LEAD.test(before.slice(-300)) || /\b(?:docker|podman|kubectl)\s[^;&|]*\bexec\b/.test(before)) continue; // containers are small
    const outer = enclosing(command, m.index);
    if (outer === undefined) continue;
    const tool = m[1].replace(/^(?:e|g)grep$/, "grep"), { args, clean } = words(command, m.index + m[0].length, outer);
    const has = (re) => args.some((a) => re.test(a));
    let roots = [], pattern, depth, typed = false;
    if (tool === "find" || tool === "bfs") {
      for (const a of args) { if (/^[-(!]/.test(a)) { if (/^-[HLPEXdsx]+$/.test(a)) continue; break; } roots.push(a); }
      const at = args.findIndex((a) => /^-i?(?:name|path|wholename)$/.test(a));
      if (at >= 0) pattern = args[at + 1];
      const d = args.indexOf("-maxdepth");
      if (d >= 0) depth = Number(args[d + 1]);
    } else {
      if (tool === "ls" && (!has(/^-[a-zA-Z]*R|^--recursive$/) || TO_HEAD.test(command.slice(m.index + m[0].length)))) continue;
      if (tool === "grep" && !has(/^-[a-zA-Z]*[rR]|^--(?:dereference-)?recursive$/)) continue;
      const plain = [];
      let patternGiven = false;
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (VALUE_FLAGS[tool].test(a)) {
          if (/^(?:-e|--regexp)$/.test(a)) { patternGiven = true; pattern ??= args[i + 1]; }
          if (/^(?:-d|--max-depth)$/.test(a) && tool !== "du" && tool !== "grep") depth = Number(args[i + 1]);
          i++;
        } else if (/^--(?:max-)?depth=\d+$/.test(a) && tool !== "du") depth = Number(a.split("=")[1]);
        else if (a === "--files" || a === "--type-list") patternGiven = true;
        else if (!a.startsWith("-")) plain.push(a);
      }
      if (!patternGiven && /^(?:grep|rg|fd)$/.test(tool)) pattern = plain.shift();
      typed = tool === "grep" ? has(/^--include(?:=|$)/) : tool === "rg" && !has(/^--files$/) && (has(/^(?:-t\w*|--type(?:=.*)?|-g[^!]+|--i?glob=[^!].*)$/) && !has(/^-g$/) || args.some((a, i) => /^(?:-g|--i?glob)$/.test(a) && /^[^!]/.test(args[i + 1] ?? "")));
      roots = plain;
      if (roots.length === 0 && /\|\s*(?:\S+\s+)*$/.test(before) && tool !== "du" && tool !== "ls") continue; // reads the pipe
    }
    if (Number.isFinite(depth) && depth <= cfg.searchDepth) continue;
    if (timeouts(before).some((t) => t <= cfg.searchTimeoutSec)) continue;
    const remote = /\bssh\s/.test(before) && outer !== "" || /\bssh\b[^\n]*<</.test(before);
    const cd = [...before.matchAll(/(?:^|[;&|(\n'"])\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|'"]+))/g)].at(-1);
    const at = cd ? cd[1] ?? cd[2] ?? cd[3] : remote ? undefined : cwd;
    // The login directory of another machine: often small, and nobody knows.
    if (/^(?:ls|grep|rg)$/.test(tool) && remote && (at === undefined || at === "~") && roots.every((r) => /^\.\/?$/.test(r))) continue;
    if (roots.length === 0) {
      if (/^(?:grep|rg|fd)$/.test(tool) && (!clean || !pattern || at === undefined)) continue;
      roots = ["."];
    }
    const root = roots.map((r) => bigDirectory(r, { cwd: at, home, remote, content: tool === "grep", typed, bigDirs: [...cfg.bigDirs, ...bigDirs] })).find(Boolean);
    if (root) return { rule: "wide-search", tool, root, part: command.slice(m.index).split("\n")[0].slice(0, 100), pattern: /[$`]|^$/.test(pattern ?? "$") ? undefined : pattern.slice(0, 80), mac: mac && !remote };
  }
  return undefined;
}

// ---- kinds of command ----------------------------------------------------

const LOOP = /\b(?:until|while)\b[\s\S]*?\bdo\b[\s\S]*?\bsleep\b/;
const LONG = /\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|ci|add|run\s+build|test|t)\b|\bpip3?\s+install|\buv\s+(?:sync|pip|add)|\bbrew\s+(?:install|upgrade)|\bapt(?:-get)?\s|\bdocker\s+(?:compose\s+)?(?:build|pull|push|up)\b|(?<![\w-])(?:make|cmake|ninja|cargo|xcodebuild|gradlew?|mvn|tsc|pytest|vitest|jest|nmap|ffuf|nuclei|sqlmap|rsync|scp|wget|aria2c|ffmpeg|tar)\s|\bgo\s+(?:build|test)|\bgit\s+(?:clone|fetch|pull|push)|\bnode\s+--test|\bhf\s+download|huggingface-cli|\bcurl\b[^|;\n]*\s-(?:[a-zA-Z]*[oO])\b/;

const BUILD = /\b(?:npm|pnpm|yarn|bun)\s|\bpip3?\s+install|\buv\s|\bbrew\s|\bapt(?:-get)?\s|\bdocker\s+(?:compose\s+)?(?:build|pull|push|up)\b|(?<![\w-])(?:make|cmake|ninja|cargo|xcodebuild|gradlew?|mvn|tsc|pytest|vitest|jest|nmap|ffuf|nuclei|sqlmap|ffmpeg)\s|\bgo\s+(?:build|test)|\bnode\s+--test|\bgit\s+clone/;

export function kindOf(command) {
  if (LOOP.test(command)) return "loop";
  if (nixWork(command)) return "long"; // before the search: `nix-shell --run 'find …'` gets its packages first
  if (wideSearchLike(command)) return "search";
  if (LONG.test(command) || builds(command)) return "long";
  if (/(?:^|[\s/'"])(?:python[\d.]*|node|ruby|bash|sh|zsh)\s+(?:-\S+\s+)*[^\s-][^\s'"]*\.\w+|(?:^|[\s'"])\.{0,2}\/\S+\.(?:py|sh|mjs|js)\b/.test(command)) return "script";
  if (/\bcurl\b/.test(command)) return "http";
  if (/\bssh\b/.test(command)) return "ssh";
  return "other";
}
/** Whether a command builds or tests something: long by nature, and often silent. */
const isBuild = (command) => BUILD.test(command) || builds(command) || nixWork(command)?.type === "build";
const wideSearchLike = (c) => /(?:^|[;&|(\n'"]|\bsudo\s)\s*(?:find|bfs|rg|du|e?grep\s+-\w*[rR])\s/.test(c);

/** Every program a command starts here or over ssh, as [name, arguments, its simple command]. */
const started = (command) => [command, ...innerCode(command).filter((x) => x.lang !== "python").map((x) => x.code)].flatMap((text) => (parseShell(text)?.commands ?? []).flatMap((c) => {
  const found = program(c.words);
  return found ? [[found[0], c.words.slice(found[1] + 1).map((w) => w.text), c]] : [];
}));

// BUILD wants something after the name, and `make` alone is the usual way to call it.
const builds = (command) => /\b(?:make|bazel)\b/.test(command) && started(command).some(([name, args]) => name === "make" || (name === "bazel" && args.find((a) => !/^-/.test(a)) === "build"));

const NIX = /\bnix(?:-(?:build|shell|env|store))?\b|\b(?:nixos|darwin)-rebuild\b|\bhome-manager\b/;
// Finds the subcommand behind options and their values (`nix --option cores 4 build`).
const NIX_VERB = /^(?:build|bundle|config|copy|daemon|derivation|develop|edit|env|eval|flake|fmt|formatter|hash|help|help-stores|key|log|nar|path-info|print-dev-env|profile|realisation|registry|repl|run|search|shell|store|upgrade-nix|version|why-depends)$/;
// These only evaluate or print something.
const NIX_SHORT = /^(?:--help|--version|--dry-run|--no-build)$/;
/** The nix work in a command, or undefined: { type, name }. Type "build": nix only builds or fetches, in processes of its daemon, and its own
 * process stays idle. Type "run": after that, in the same process, a program of the user's that may hang like any other. `name`: the part before the options.
 * Commands that only evaluate or print (`nix eval`, `nix --version`) are left out. */
export function nixWork(command) {
  if (!NIX.test(command)) return undefined;
  const all = started(command).map(([name, args, c]) => nixCall(name, args, c)).filter(Boolean);
  return all.find((x) => x.type === "build") ?? all[0];
}
function nixCall(name, args, c) {
  const end = args.findIndex((a) => /^(?:-c|--command|--run|--)$/.test(a)), own = end < 0 ? args : args.slice(0, end), has = (re) => own.some((a) => re.test(a));
  if (has(NIX_SHORT)) return undefined;
  const build = (name) => ({ type: "build", name });
  // What runs inside may be a build as well.
  const inside = (name, code) => ({ type: code && isBuild(code) ? "build" : "run", name });
  const then = () => args.slice(end + 1).map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : q(a))).join(" ");
  if (name === "nix-build") return build(name);
  if (name === "nix-shell") return end >= 0 ? inside(name, args[end + 1]) : c.doc || c.piped || c.reads ? inside(name) : build(name);
  if (name === "nix-env") return has(/^(?:-[iu]\w*|--install|--upgrade|--set)$/) ? build(name) : undefined;
  if (name === "nix-store") return has(/^(?:-r|--realise)$/) ? build(name) : undefined;
  if (/^(?:nixos|darwin)-rebuild$/.test(name)) return has(/^(?:switch|boot|test|build|build-vm|build-vm-with-bootloader|build-image|dry-activate|check)$/) ? build(name) : undefined;
  if (name === "home-manager") return has(/^(?:switch|build)$/) ? build(name) : undefined;
  if (name !== "nix") return undefined;
  const at = own.findIndex((a) => NIX_VERB.test(a)), verb = own[at], next = own.slice(at + 1).find((a) => !/^-/.test(a));
  if (/^(?:build|bundle|print-dev-env)$/.test(verb)) return build(`nix ${verb}`);
  if ((verb === "flake" && next === "check") || (verb === "profile" && /^(?:add|install|upgrade)$/.test(next))) return build(`nix ${verb} ${next}`);
  if (/^(?:run|fmt)$/.test(verb)) return inside(`nix ${verb}`);
  // Without a command they start a shell, which ends at once: nobody types into it.
  if (/^(?:develop|shell)$/.test(verb) || (verb === "env" && next === "shell")) {
    const name = `nix ${verb}${verb === "env" ? " shell" : ""}`;
    return end >= 0 && args[end] !== "--" ? inside(name, then()) : c.doc || c.piped || c.reads ? inside(name) : build(name);
  }
  return undefined;
}

/** Script files a command runs; a small run of the same script counts as its trial. */
const scripts = (command) => new Set([...command.matchAll(/([\w.-]+\.(?:py|sh|mjs|cjs|js|ts|rb|pl))\b/g)].map((m) => m[1]));

// What a loop does when it only looks at something. A loop with other work in it is not waiting.
export const LOOK = /^(?:test|\[|\[\[|[ef]?grep|rg|cat|tail|head|ls|stat|curl|wget|nc|pgrep|ps|kill|docker|podman|kubectl|systemctl|ss|lsof|wc|jq|awk|sed|cut|tr)$/;
const IDLE = /^(?:sleep|cd|seq|echo|printf|date|break|exit|return|true|false|:|continue|set|let)$/;
// Anything that lets the loop end when the awaited work fails or dies.
const FAILS = /pgrep|\bkill -0|\bps\b|err|trace|fail|exited|is-active|\brc\b|State|\/proc\/|docker\s+(?:ps|inspect)|\.(?:rc|exit|status)\b|exit[_ ]?code|died|dead|abort|exception|panic|fatal|失败|错误|出错/i;

// Of these, the ones that notice an error while the process is still there.
const ERRORS = /err|trace|fail|exception|panic|fatal|失败|错误|出错/i;

/** The loop in which a command only waits: { cap, fails, files, key }, or undefined. `cap` is the longest it can take by its own
 * limits (undefined: none), `fails` whether it also ends when the work fails, `errors` whether it reads that from the output, `key` what it waits for, without counts and pauses. */
export function waitLoop(command) {
  if (!/\bsleep\b/.test(command) || !/\b(?:until|while|for)\b/.test(command)) return undefined;
  for (const text of [command, ...innerCode(command).filter((x) => x.lang !== "python").map((x) => x.code)]) {
    const all = parseShell(text)?.commands ?? [], loops = new Set(all.filter((c) => c.words[0]?.text === "sleep").flatMap((c) => c.loops.slice(-1)));
    for (const loop of loops) {
      const inside = all.filter((c) => c.loops.includes(loop) && c.words.length && !(c.head && loop.type === "for" && c.loops.at(-1) === loop)), names = inside.map((c) => base(program(c.words)?.[0] ?? ""));
      // A look at another machine: ssh with nothing but looks inside.
      const far = (c) => { const got = handsOver(c), code = got?.how.type === "ssh" && got.lang === "sh" && parseShell(got.code)?.commands; return !!code && code.every((x) => !x.words.length || /^(?:cd|true)$/.test(x.words[0].text) || [LOOK, IDLE].some((re) => re.test(base(program(x.words)?.[0] ?? "true")))); };
      inside.forEach((c, i) => { if (names[i] === "ssh" && far(c)) names[i] = "cat"; });
      const looks = inside.filter((_, i) => LOOK.test(names[i]));
      if (!looks.length || names.some((n) => n && !LOOK.test(n) && !IDLE.test(n))) continue;
      // `for` and `while true` wait only when something can end them early.
      if (!inside.some((c) => c.head && c.loops.at(-1) === loop) && !inside.some((c) => /^(?:break|exit|return)$/.test(c.words[0].text))) continue;
      const pause = Number(/^(\d+(?:\.\d+)?)/.exec(inside.find((c) => c.words[0].text === "sleep")?.words[1]?.text ?? "")?.[1]) || 0;
      const head = text.slice(loop.at, loop.at + 200), rounds = loop.type === "for" ? Number(/\bseq\s+(?:1\s+)?(\d+)\s*[)`]/.exec(head)?.[1] ?? /\{1\.\.(\d+)\}/.exec(head)?.[1]) || 0 : 0;
      const limits = [...timeouts(command), ...(rounds && pause ? [rounds * pause] : [])], said = looks.map((c) => c.words.map((w) => w.text).join(" "));
      return { cap: limits.length ? Math.min(...limits) : undefined, fails: FAILS.test(said.join("\n")), errors: ERRORS.test(said.join("\n")), said: said[0].slice(0, 160), run: looks[0].words.map(shown).join(" "),
        files: waitedFiles(command).map((f) => f.path), key: said.map((t) => t.replace(/\s+/g, " ")).sort().join("\n") };
    }
  }
  return undefined;
}

/** Seconds after which a running command deserves a reminder. `quiet`: only when there is no recent output. */
export function overtimeAt(command, cfg = ADVICE_DEFAULTS) {
  const est = parseEstimate(command), wait = waitLoop(command);
  // A look costs seconds, a loop on a dead job the whole limit. A stated estimate counts only if the loop also looks for errors:
  // a process can hang for ever with the error already in its log.
  if (wait && !(est && wait.errors) && !(wait.cap <= cfg.loopCheckSec + 30)) return { seconds: cfg.loopCheckSec, quiet: 0, loop: true, blind: !wait.errors, ...(est ? { estimate: est.seconds } : {}) };
  // `again` says "most likely it hangs" if there is still no output. A silent nix is normal: the next look is the one after ten minutes.
  if (est) return { seconds: Math.max(est.seconds * cfg.overFactor, est.seconds + cfg.overMinSec), quiet: 0, estimate: est.seconds, ...(nixWork(command) ? {} : { again: true }) };
  const kind = kindOf(command);
  // Builds, tests and downloads are long by nature, and a loop with its own limit ends by itself.
  if (kind === "long" && isBuild(command) || (kind === "loop" && timeouts(command).length > 0)) return undefined;
  // Copies and downloads: mostly a small file next to the real work, and a big one can be asked about once. The same for a program that nix fetches and runs.
  if (kind === "long") return { seconds: cfg.transferSec, quiet: cfg.unstatedQuietSec };
  return { seconds: cfg.unstatedSec, quiet: cfg.unstatedQuietSec, again: true };
}

// Silent on purpose, long by nature, or meant to stay.
const PATIENT = /\bsleep\b|\b(?:nohup|setsid|disown)\b|(?<![&>|<])&(?![&>\d])|\|\s*(?:sort|wc|jq|uniq)\b|>>?\s*(?!\/dev\/null|&)["'\w./~$-]|(?<![\w-])(?:tail|cp|mv|rm|dd|zip|unzip|gzip|zstd|rclone|curl|docker|git|shasum|sha256sum)\s|build|install|test|download|upload|sync|copy|backup|compile|serve|daemon|tunnel|proxy|watch|wait|listen|(?<!\/)\b(?:start|dev|up)\b/i;
/** Whether a command that never said how long it takes may be stopped for never printing anything. */
export const mayStop = (command) => !parseEstimate(command) && !timeouts(command).length && !waitLoop(command) && !/^(?:long|loop)$/.test(kindOf(command)) && !PATIENT.test(command);

// ---- history of one session ---------------------------------------------

/** What one session has run. `check` answers before a command starts; the adapters report how each one ended. */
export function createHistory(cfg = ADVICE_DEFAULTS, clock = () => Date.now() / 1000) {
  const seen = new Map(); // normalized command -> last run
  const trials = new Map(); // script -> whether its last run worked
  const asked = new Map(); // normalized command -> refusals for `trial`
  let editedAt = -1; // when a file was last written, by a tool or a command
  const smalls = new Map(); // program -> its last quick successful runs
  let capped = []; // wait loops that ran to their own limit, until somebody looks
  const once = new Map(), hints = new Set(), texts = []; // for precheck: refused before, said before, recent commands
  const put = (map, key, value, max = 300) => { map.delete(key); map.set(key, value); if (map.size > max) map.delete(map.keys().next().value); };
  return {
    ask(key) { put(once, key, true); },
    askedBefore: (key) => once.has(key),
    hint(rule) { hints.add(rule); },
    hinted: (rule) => hints.has(rule),
    note(command) { texts.push(command.slice(0, 8000)); if (texts.length > 80) texts.shift(); },
    recent: () => texts.join("\n"),
    started(command, job) { if (capped.length && !waitLoop(command)) capped = capped.filter((c) => !looksAt(command, c)); put(seen, normalize(command), { at: clock(), state: "running", job, estimate: parseEstimate(command)?.seconds }); },
    /** `timedOut`: stopped by a limit, or stopped by the agent after a reminder. */
    ended(command, { ok, timedOut = false, seconds }) {
      const key = normalize(command), last = seen.get(key);
      put(seen, key, { ...last, at: clock(), state: timedOut ? "timeout" : "done", seconds });
      if (ok && !timedOut && editsFiles(command)) editedAt = clock();
      const wait = seconds >= 20 ? waitLoop(command) : undefined;
      if (wait?.cap && seconds >= wait.cap * 0.93) capped = [...capped.slice(-4), { ...wait, seconds, at: clock(), command }];
      for (const s of scripts(command)) put(trials, s, ok && !timedOut);
      if (ok && !timedOut) for (const p of programs(command)) put(smalls, p.name, [...(smalls.get(p.name) ?? []).slice(-7), { ...p, seconds }]);
    },
    /** A write or edit tool changed a file. */
    edited() { editedAt = clock(); },
    editedSince: (at) => editedAt >= at,
    /** The wait loop `command` that has just run to its own limit, once. */
    ranOut(command) { const c = capped.at(-1); if (!c || c.told || c.command !== command) return undefined; c.told = true; return c; },
    running: (command) => seen.get(normalize(command))?.state === "running",
    /** Refuse different values for one command at most twice, and each pair of values once. */
    askArgs(command, diff) {
      const key = `args ${normalize(command)}`, now = JSON.stringify(diff), before = once.get(key) ?? [];
      if (before.length >= 2 || before.includes(now)) return undefined;
      put(once, key, [...before, now]);
      return { rule: "trial-args", diff };
    },
    check(command, on = () => true) {
      const key = normalize(command), last = seen.get(key), est = parseEstimate(command);
      if (last?.state === "running" && last.job) return { rule: "rerun", running: true, job: last.job, seconds: clock() - last.at };
      if (last?.state === "timeout" && editedAt < last.at && clock() - last.at < cfg.rerunWindowSec) {
        const need = Math.ceil(Math.max(last.seconds ?? 0, last.estimate ?? 0));
        if (!(est?.reason && est.seconds > need)) return { rule: "rerun", seconds: last.seconds, need, command: key };
      }
      if (capped.length && on("loop-again") && !est?.reason) {
        const wait = waitLoop(command), before = wait && capped.find((c) => clock() - c.at < cfg.rerunWindowSec && (c.key === wait.key || c.files.some((f) => wait.files.includes(f))));
        if (before) { capped = capped.filter((c) => c !== before); return { rule: "loop-again", seconds: before.seconds, said: wait.said, files: wait.files, command }; }
      }
      // Only a stated estimate counts. In 16 days of history, loops, xargs -P and long `timeout`
      // values were nearly always short commands.
      if (est?.seconds >= cfg.trialMinSec && !est.reason && kindOf(command) === "script" && (asked.get(key) ?? 0) < 2) {
        const names = [...scripts(command)];
        if (names.length && !names.some((s) => trials.get(s))) {
          put(asked, key, (asked.get(key) ?? 0) + 1);
          return { rule: "trial", script: names[0], failed: names.some((s) => trials.get(s) === false), seconds: est.seconds };
        }
      }
      if (on("trial-args") && est?.seconds >= cfg.trialMinSec && !explained(command)) {
        for (const p of programs(command)) {
          const small = (smalls.get(p.name) ?? []).filter((s) => s.seconds < est.seconds / 4);
          const diffs = small.map((s) => compare(s, p));
          // One small run with these very values is enough.
          const diff = diffs.length && diffs.every((d) => d.length) ? this.askArgs(command, diffs.at(-1)) : undefined;
          if (diff) return diff;
        }
      }
      return undefined;
    },
  };
}

/** `pgrep -f NAME` (or `ps | grep NAME`) in a loop handed to a remote or container shell as an argument. That shell's own
 * command line holds NAME, so there is always a match. macOS leaves out the ancestors of pgrep, and a script on stdin has no such line. */
export function selfMatch(command) {
  if (!/pgrep|\bps\b/.test(command) || !/\b(?:until|while|for)\b/.test(command)) return undefined;
  for (const item of innerCode(command)) {
    if (item.lang === "python" || item.heredoc || !item.chain.some((h) => h.type === "ssh" || h.type === "container")) continue;
    const all = parseShell(item.code)?.commands ?? [];
    for (const [i, c] of all.entries()) {
      if (!c.loops.length) continue;
      const [name, at] = program(c.words) ?? [], words = c.words.slice((at ?? 0) + 1), full = words.some((w) => /^-\w*f\w*$|^--full$/.test(w.text));
      const ps = name === "grep" && c.piped && base(program(all[i - 1]?.words ?? [])?.[0] ?? "") === "ps" && !/\bgrep\s+-\w*v/.test(item.code);
      if (!(name === "pgrep" && full) && !ps) continue;
      const pattern = words.filter((w) => !/^-/.test(w.text)).at(-1);
      if (!pattern?.sure || pattern.text.length < 3) continue;
      let hit; try { hit = new RegExp(pattern.text).test(item.code); } catch { continue; }
      if (hit) return { rule: "self-match", pattern: pattern.text.slice(0, 80), tool: name, fixed: pattern.text.replace(/[A-Za-z0-9]/, "[$&]").slice(0, 82) };
    }
  }
  return undefined;
}

// Windows has no sleep: `ping -n 90 127.0.0.1` takes 89 seconds, `timeout /t 90` 90.
export const SLEEP_WIN = /\bping\s+(?:-w\s+\d+\s+)?-n\s+(\d+)\s+(?:-w\s+\d+\s+)?(?:127\.0\.0\.1|localhost)\b|\btimeout(?:\.exe)?\s+\/t\s+(\d+)|\bStart-Sleep\s+(?:-s(?:econds)?\s+)?(\d+(?:\.\d+)?)\b/gi;

/** A fixed wait of half a minute or more on a Windows machine, outside a loop. DSH checks this with its other sleep rules. */
export function windowsWait(command) {
  const text = shellText(command);
  for (const m of text.matchAll(SLEEP_WIN)) {
    const seconds = Number(m[1] ?? m[2] ?? m[3]);
    if (seconds >= 30 && enclosing(text, m.index) !== undefined && !/\b(?:for|while|goto)\b/i.test(text.slice(0, m.index))) return { rule: "fixed-sleep", seconds };
  }
  return undefined;
}
export const windowsText = (seconds, zh) => (zh ? `命令里固定等 ${seconds} 秒（Windows 上的 ping -n、timeout /t 或 Start-Sleep）。程序可能几秒就结束或报错，固定等待会白等到底。能等到程序结束的，直接等它：start /wait 程序 参数。只能另外启动的（计划任务、图形安装），改成查到结果就停的循环：powershell -Command "for($i=0;$i -lt ${Math.ceil(seconds / 3)};$i++){ if(Test-Path 结果文件){break}; Start-Sleep 3 }; Get-Content 结果文件 -Tail 30"。`
  : `It waits a fixed ${seconds}s (ping -n, timeout /t or Start-Sleep on Windows). The program may end or fail within seconds. Wait for the program itself where you can: start /wait PROGRAM ARGS. If it has to be started separately (scheduled task, GUI installer), loop until the result is there: powershell -Command "for($i=0;$i -lt ${Math.ceil(seconds / 3)};$i++){ if(Test-Path RESULT){break}; Start-Sleep 3 }; Get-Content RESULT -Tail 30".`);

/** Whether a command looks at what a loop was waiting for: its file, its program, or the processes. */
const looksAt = (command, { files, said }) => files.some((f) => command.includes(base(f))) || /\b(?:pgrep|ps|docker\s+(?:ps|logs|inspect)|systemctl|journalctl|nvidia-smi|tail|ls)\b/.test(command) || said.split(" ").some((w) => w.length > 5 && command.includes(w));

/** Whether a command looks, on the same machine, at what the wait loop `loop` waits for. */
export function looksInto(command, loop) {
  const wait = waitLoop(loop);
  return !!wait && !waitLoop(command) && (!/\bssh\s/.test(loop) || /\bssh\s/.test(command)) && looksAt(command, wait);
}

/** Every pre-run rule in order. `on(rule)` says whether a rule is enabled. */
export function review(command, { history, on = () => true, ...where } = {}, cfg = ADVICE_DEFAULTS) {
  const stated = parseEstimate(command)?.reason;
  const wide = on("wide-search") && !stated ? wideSearch(command, where, cfg) : undefined;
  if (wide) return wide;
  const found = history?.check(command, on);
  return found && on(found.rule) ? found : undefined;
}

// ---- code inside code ----------------------------------------------------

// Words that only start another command. The value says which of their flags take a value.
const WRAPPERS = { sudo: /^-[ugUhpCDRT]$/, env: /^-[uSC]$/, timeout: /^-[ks]$/, nohup: /^$/, time: /^$/, exec: /^-a$/, command: /^$/, nice: /^-n$/, ionice: /^-[cnp]$/, stdbuf: /^-[ioe]$/, setsid: /^$/, caffeinate: /^-[tw]$/, sshpass: /^-[pfeP]$/, xargs: /^-[aEIJLnPRSsd]$/, builtin: /^$/ };
const CONTAINER = /^(?:docker|podman|kubectl|nerdctl|nsenter|chroot)$/;
const SHELLS = /^(?:ba|z|da|a)?sh$/, PYTHON = /^python(?:3(?:\.\d+)?)?$/;
const SSH_VALUE = /^-[a-zA-Z]*[BbcDEeFIiJLlmOoPpQRSWw]$/;
const base = (s) => s.replace(/^.*\//, "");
const KEYWORDS = /^(?:do|then|else|elif|if|while|until|for|select|done|fi|esac|\{|\}|!|time)$/;

/** Simple commands of a shell text: words with quotes removed, heredoc bodies, and the loops around them.
 * `sure` is false for anything the shell would still expand. Returns undefined when the text does not add up. */
export function parseShell(text) {
  const out = [], docs = [], loops = [], assigned = new Map();
  let i = 0;
  const begin = () => ({ words: [], loops: [...loops], writes: [], at: i });

  /** `$x`, `${x}`, `$(…)`, `…` at i: moves past it and returns its text. */
  const expansion = () => {
    const from = i;
    if (text[i] === "`") {
      for (i++; i < text.length && text[i] !== "`"; i++) if (text[i] === "\\") i++;
      if (i >= text.length) throw 0;
      i++;
    } else if (text.startsWith("$((", i)) {
      let depth = 0;
      for (i++; i < text.length; i++) { if (text[i] === "(") depth++; else if (text[i] === ")" && --depth === 0) break; }
      if (i >= text.length) throw 0;
      i++;
    } else if (text[i + 1] === "(") { i += 2; list(")"); i++; }
    else if (text[i + 1] === "{") {
      let depth = 0;
      for (i++; i < text.length; i++) {
        if (text[i] === "\\") i++;
        else if (text[i] === "{") depth++;
        else if (text[i] === "}" && --depth === 0) break;
      }
      if (i >= text.length) throw 0;
      i++;
    } else i += /^\$(?:\w+|[$?!#@*-])?/.exec(text.slice(i, i + 200))[0].length;
    return text.slice(from, i);
  };

  const word = () => {
    const w = { text: "", sure: true, quoted: false, at: i };
    while (i < text.length && !/[\s;|&()<>]/.test(text[i])) {
      const c = text[i];
      if (c === "\\") { if (text[i + 1] !== "\n") w.text += text[i + 1] ?? ""; i += 2; w.quoted = true; }
      else if (c === "'") {
        const end = text.indexOf("'", i + 1);
        if (end < 0) throw 0;
        w.text += text.slice(i + 1, end); w.quoted = true; i = end + 1;
      } else if (c === "$" && text[i + 1] === "'") {
        for (i += 2; i < text.length && text[i] !== "'"; i++) { if (text[i] === "\\") { w.sure = false; i++; } w.text += text[i]; }
        w.quoted = true; i++;
      } else if (c === '"' || (c === "$" && text[i + 1] === '"')) {
        i += c === "$" ? 2 : 1; w.quoted = true;
        while (i < text.length && text[i] !== '"') {
          if (text[i] === "\\") {
            const n = text[i + 1];
            if (n === "\n") ; else w.text += /[$`"\\]/.test(n ?? "") ? n : `\\${n ?? ""}`;
            i += 2;
          } else if (text[i] === "`" || (text[i] === "$" && /[\w({$?!#@*-]/.test(text[i + 1] ?? ""))) { w.text += expansion(); w.sure = false; }
          else w.text += text[i++];
        }
        if (i >= text.length) throw 0;
        i++;
      } else if (c === "`" || (c === "$" && /[\w({$?!#@*-]/.test(text[i + 1] ?? ""))) { w.text += expansion(); w.sure = false; }
      else { w.text += c; i++; }
    }
    return w;
  };

  const bodies = () => { // at the start of a line: read the heredocs announced on the one before
    for (const d of docs.splice(0)) {
      const lines = [];
      for (let closed = false; !closed;) {
        if (i >= text.length) { d.open = true; break; }
        let end = text.indexOf("\n", i);
        if (end < 0) end = text.length;
        const line = d.tabs ? text.slice(i, end).replace(/^\t+/, "") : text.slice(i, end);
        i = Math.min(end + 1, text.length);
        if (line === d.end) closed = true; else lines.push(line);
      }
      d.body = lines.join("\n");
      if (!d.quoted) {
        d.sure = !/(?<!\\)(?:\\\\)*(?:`|\$[\w({$?!#@*-])/.test(d.body);
        d.body = d.body.replace(/\\([$`\\])/g, "$1").replace(/\\\n/g, "");
      }
    }
  };

  function list(closer) {
    let cmd = begin();
    const push = () => {
      if (cmd.words.length || cmd.doc) out.push(cmd);
      else if (cmd.writes.length) out.push(cmd);
      for (const w of cmd.words) { const m = /^(\w+)=([\s\S]*)$/.exec(w.text); if (!m) break; if (w.sure) assigned.set(m[1], m[2]); else assigned.delete(m[1]); }
      cmd = begin();
    };
    for (;;) {
      while (i < text.length && (/[ \t\r]/.test(text[i]) || text.startsWith("\\\n", i))) i += text[i] === "\\" ? 2 : 1;
      if (i >= text.length) { push(); if (closer) throw 0; return; }
      const c = text[i];
      if (c === "#") { while (i < text.length && text[i] !== "\n") i++; continue; }
      if (c === "\n") { push(); i++; bodies(); cmd = begin(); continue; }
      if (c === closer) { push(); return; }
      if (c === "(") {
        if (!cmd.words.length && text[i + 1] === "(") { const end = text.indexOf("))", i); if (end < 0) throw 0; i = end + 2; continue; }
        if (cmd.words.length === 1 && text[i + 1] === ")") { cmd = begin(); i += 2; continue; } // name() {
        if (/=$/.test(cmd.words.at(-1)?.text ?? "")) { let d = 0; for (; i < text.length; i++) { if (text[i] === "(") d++; else if (text[i] === ")" && --d === 0) break; } i++; cmd.words.at(-1).sure = false; continue; }
        if (cmd.words[0]?.text === "for") { const end = text.indexOf("))", i); if (end < 0) throw 0; i = end + 2; continue; }
        push(); i++; list(")"); i++; cmd = begin(); continue;
      }
      if (c === ")") { cmd = begin(); i++; continue; } // a case pattern
      if (c === "|" || c === ";" || c === "&") {
        if (c === "&" && text[i + 1] === ">") { i += 2; while (text[i] === ">" || /[ \t]/.test(text[i] ?? "")) i++; cmd.writes.push(Object.assign(word(), { append: text.slice(i - 9, i).includes(">>") })); continue; }
        const piped = c === "|" && text[i + 1] !== "|";
        if (piped) cmd.pipes = true;
        if (c === "&" && text[i + 1] !== "&") cmd.background = true;
        push(); i++; while (/[|&;]/.test(text[i] ?? "")) i++;
        if (piped) cmd.piped = true;
        continue;
      }
      if (c === "<" || c === ">") {
        const op = /^(?:<<<|<<-?|<&|<>|<\(|>\(|>>|>&|>\||<|>)/.exec(text.slice(i, i + 3))[0];
        i += op.length;
        if (op.endsWith("(")) { list(")"); i++; cmd.words.push({ text: "/dev/fd/9", sure: false }); continue; }
        while (/[ \t]/.test(text[i] ?? "")) i++;
        const w = word();
        if (op === "<<" || op === "<<-") { cmd.doc = { end: w.text, quoted: w.quoted, tabs: op === "<<-", sure: true, body: "" }; docs.push(cmd.doc); }
        else if (op.startsWith(">") && !(op === ">&" && /^[\d-]$/.test(w.text))) cmd.writes.push(Object.assign(w, { append: op === ">>" }));
        else if (op === "<") cmd.reads = w;
        continue;
      }
      const w = word();
      if (i === w.at) throw 0;
      if (/^\d+$/.test(w.text) && /[<>]/.test(text[i] ?? "")) continue; // 2>
      if (!cmd.words.length && !w.quoted && KEYWORDS.test(w.text)) {
        if (/^(?:while|until|for|select)$/.test(w.text)) { loops.push({ type: w.text, head: true, at: w.at }); cmd = begin(); if (/^(?:for|select)$/.test(w.text)) cmd.words.push(w); }
        else if (w.text === "do") { if (loops.length) loops.at(-1).head = false; cmd = begin(); }
        else if (w.text === "done") { loops.pop(); cmd = begin(); }
        else if (w.text === "!") cmd.negated = !cmd.negated;
        cmd.head = loops.at(-1)?.head;
        continue;
      }
      if (!cmd.words.length) { cmd.head = loops.at(-1)?.head; cmd.loops = [...loops]; cmd.at = w.at; }
      w.end = i;
      cmd.words.push(w);
    }
  }
  try { list(); } catch { return undefined; }
  if (docs.length) return undefined;
  return { commands: out.sort((a, b) => a.at - b.at), assigned };
}

/** Skip `sudo`, `timeout 9`, `A=b` … and return [program, index], or undefined. */
function program(words) {
  let i = 0;
  for (; i < words.length;) {
    const w = words[i].text, name = base(w), flags = WRAPPERS[name];
    if (/^\w+=/.test(w)) { i++; continue; }
    if (!flags) return [name, i];
    for (i++; i < words.length && /^-/.test(words[i].text); i++) if (flags.test(words[i].text)) i++;
    if (name === "timeout") i++;
  }
  return undefined;
}

// A Windows machine behind ssh: cmd.exe and PowerShell follow other rules, nothing to check there.
const WINDOWS = /\b(?:powershell|pwsh)(?:\.exe)?\b|\bcmd(?:\.exe)?\s+\/|\bfindstr\b|\bif\s+(?:not\s+)?exist\b|\b[A-Za-z]:\\|\bfor\s+(?:\/\w\s+)*%|%\w+%|>\s*nul\b/i;

/** The code one simple command hands to another interpreter: { lang, code, sure, how, via }. */
function handsOver(cmd) {
  const { words } = cmd, found = program(words);
  if (!found) return undefined;
  let [name, i] = found;
  const doc = cmd.doc && !cmd.doc.open ? cmd.doc : undefined;
  if (name === "ssh") {
    for (i++; i < words.length && /^-/.test(words[i].text); i++) if (SSH_VALUE.test(words[i].text)) i++;
    const host = words[i], rest = words.slice(i + 1);
    if (!host) return undefined;
    const how = { type: "ssh", prefix: words.slice(0, i + 1), host: host.text };
    if (WINDOWS.test(rest.map((w) => w.text).join(" "))) return undefined;
    if (rest.length) return { lang: "sh", code: rest.map((w) => w.text).join(" "), sure: rest.every((w) => w.sure), quoted: rest.some((w) => w.quoted), how, doc };
    return doc && { lang: "sh", code: doc.body, sure: doc.sure, how, heredoc: true };
  }
  let start = i;
  if (CONTAINER.test(name)) {
    const j = words.findIndex((w, k) => k > i && (SHELLS.test(base(w.text)) || PYTHON.test(base(w.text))));
    if (j < 0 || /^(?:build|compose$)/.test(words[i + 1]?.text) && !words.some((w) => /^(?:exec|run)$/.test(w.text))) return undefined;
    i = j; name = base(words[j].text);
  }
  const lang = SHELLS.test(name) ? (name === "zsh" ? "zsh" : "sh") : PYTHON.test(name) ? "python" : undefined;
  if (!lang) return undefined;
  const how = { type: start === i ? name : "container", prefix: words.slice(0, i + 1), name };
  for (i++; i < words.length; i++) {
    const w = words[i].text;
    if (lang === "python" ? /^-[bBdEiIOPqsSuvx]*c$/.test(w) : /^-[a-zA-Z]*c[a-zA-Z]*$/.test(w)) {
      while (lang !== "python" && /^[-+]/.test(words[i + 1]?.text ?? "")) i += /^[-+]\w*[oO]$/.test(words[i + 1].text) ? 2 : 1;
      const code = words[i + 1];
      return code && { lang, code: code.text, sure: code.sure, quoted: code.quoted, how };
    }
    if (lang === "python" ? /^-[mWX]$/.test(w) : /^[-+]\w*[oO]$/.test(w)) { if (w === "-m") return undefined; i++; continue; }
    if (w === "-" || (lang !== "python" && /^-\w*s\w*$/.test(w))) break;
    if (!/^[-+]/.test(w)) return undefined; // a script file
  }
  return doc && { lang, code: doc.body, sure: doc.sure, how, heredoc: true };
}

/** Every piece of code inside a command, outermost first, with how deep it sits. */
export function innerCode(command) {
  const out = [];
  const walk = (text, depth, chain, sure, outerDoc) => {
    const parsed = depth < 6 ? parseShell(text) : undefined;
    if (!parsed) return;
    const { commands } = parsed;
    for (const cmd of commands) {
      if (outerDoc && commands.length === 1 && !cmd.doc) cmd.doc = outerDoc; // ssh host 'python3 -' <<EOF
      const got = handsOver(cmd);
      if (!got) continue;
      const item = { ...got, sure: sure && got.sure, depth: depth + 1, alone: commands.length === 1 && !cmd.writes.length, chain: [...chain, got.how], source: text };
      item.alone &&= chain.length === 0 || out.at(-1)?.alone !== false;
      item.remote = item.chain.some((h) => h.type === "ssh");
      out.push(item);
      if (got.lang !== "python") walk(got.code, depth + 1, item.chain, item.sure, got.doc);
    }
  };
  walk(command, 0, [], true);
  return out;
}

/** Tools that change files, by name and arguments. */
export const isEdit = (tool, args) => /(?:^|_)(?:write|edit|multi_edit|apply_patch|str_replace_editor|write_file|edit_file|file_write)$/i.test(tool ?? "") && !/todo|memory|memo/i.test(tool) && args?.command !== "view";

// Programs and verbs that change something: `systemctl restart x`, `tool close ID`.
const ACTS = /^(?:p?kill|killall|rm|mv|cp|ln|mkdir|touch|chmod|chown|unzip|patch)$/;
const LOOK_ONLY = /^(?:grep|rg|cat|tail|head|ls|stat|awk|sed|find|jq|cut|tr|wc|python[\d.]*|node|ssh|curl|wget)$/;
const VERBS = /^(?:close|stop|start|restart|reload|kill|delete|remove|rm|reset|clear|clean|prune|create|add|set|enable|disable|install|uninstall|upgrade|update|apply|approve|unlock|release|login|logout|up|down)$/;

/** Whether a command, as far as one can tell, changes something other than a log. */
export function editsFiles(command) {
  const code = innerCode(command);
  if (code.some((x) => x.lang === "python" && /\bopen\([^\n]*,\s*(?:mode\s*=\s*)?['"][wax]b?\+?['"]|\.write_(?:text|bytes)\(/.test(x.code))) return true;
  return [command, ...code.filter((x) => x.lang !== "python").map((x) => x.code)].some((text) => (parseShell(text)?.commands ?? []).some((c) => {
    if (c.writes.some((w) => w.text && !/^\/dev\/|\.(?:log|out|err)$|^&/.test(w.text))) return true;
    const found = program(c.words);
    if (!found) return false;
    const args = c.words.slice(found[1] + 1).map((w) => w.text);
    if (/^(?:g?sed|perl|ruby)$/.test(found[0])) return args.some((a) => (found[0].endsWith("sed") ? /^(?:-[nErsz]*i|--in-place)/ : /^-\w*i/).test(a));
    return (ACTS.test(found[0]) && !(found[0] === "kill" && args[0] === "-0")) || (!IDLE.test(found[0]) && !LOOK_ONLY.test(found[0]) && args.filter((a) => !/^-/.test(a)).slice(0, 2).some((a) => VERBS.test(a)) && !args.some((a) => /^(?:-h|--help|help)$/.test(a))) || (found[0] === "tee" && args.some((a) => !/^-|\.(?:log|out|err)$|^\/dev\//.test(a))) || (found[0] === "git" && args[0] === "apply");
  }));
}

// ---- the small run and the full one ---------------------------------------

// Options that say how much to do, on what, or where to put it: a small run is meant to differ in these.
const SCALE = new Set(("limit max min num number n count counts total epoch epochs step steps iter iters iterations round rounds batch batches size sample samples row rows line lines item items record records " +
  "first last head tail top page pages start stop end from to offset skip begin since until before after range frame frames duration length len shard shards chunk chunks part parts subset fraction split " +
  "worker workers job jobs thread threads parallel concurrency procs processes timeout deadline retries repeat repeats times runs depth maxdepth " +
  "file files path paths dir directory folder in input inputs out output outputs outfile src source dest target dst log logs logfile data dataset url urls query q prompt text message config id ids name names tag tags title label key user host port seed device gpu gpus cuda prefix suffix include exclude filter only cwd workdir date day " +
  "c t l m j k o p N P").split(" "));
const SCALE_VALUE = /^(?:quick|fast|small|tiny|mini|smoke|test|dev|debug|sample|dry|dry-?run|full|all|large|big|prod|production|true|false|yes|no|on|off|none|null)$/i;
const nameParts = (name) => name.replace(/^-+/, "").replace(/([a-z\d])([A-Z])/g, "$1-$2").split(/[-_.]+/);
const isScale = (name) => (/^-\w$/.test(name) ? SCALE.has(name.slice(1)) : nameParts(name).some((p) => p && SCALE.has(p.toLowerCase())));
const QUANTITY = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?([a-zA-Z%]{0,3})$/;
const INTERPRETER = /^(?:python[\d.]*|node|deno|bun|bash|sh|zsh|ruby|perl|Rscript|php|npx|uv|uvx|poetry|pipenv|tsx|ts-node|java)$/;
// Their options come from the data or the network rather than from a job somebody tries out first.
const NO_JOB = /^(?:echo|printf|grep|egrep|rg|sed|awk|cat|head|tail|ls|cd|find|cut|sort|uniq|wc|tr|test|\[|\[\[|sleep|export|set|curl|wget|git|ps|kill|pgrep|pkill|mkdir|rm|cp|mv|touch|chmod|ssh|scp|docker|jq|date|stat|du|df)$/;

/** The options of every program in a command: [{ name, options: Map name -> Set of values }]. */
export function programs(command) {
  const out = [];
  for (const text of [command, ...innerCode(command).filter((x) => x.lang !== "python").map((x) => x.code)]) {
    for (const { words } of parseShell(text)?.commands ?? []) {
      const found = program(words);
      if (!found || NO_JOB.test(found[0])) continue;
      let [name, i] = found;
      const options = new Map(), add = (key, w) => {
        const v = w.text;
        if (!w.sure || v.length > 60 || isScale(key) || SCALE_VALUE.test(v) || !v || /[/\\\s]|\.[a-zA-Z]\w{0,5}$|^@/.test(v)) return;
        options.set(key, (options.get(key) ?? new Set()).add(v));
      };
      for (const w of words.slice(0, i)) { const m = /^(\w+)=([\s\S]*)$/.exec(w.text); if (m) add(m[1], { ...w, text: m[2] }); }
      i++;
      if (INTERPRETER.test(name)) {
        for (; i < words.length && (/^-/.test(words[i].text) || /^(?:run|exec|python[\d.]*)$/.test(words[i].text)); i++) if (/^-(?:c|e)$/.test(words[i].text)) { i = words.length; break; } else if (words[i].text === "-m") { i++; break; }
        if (i >= words.length) continue;
        name = base(words[i++].text);
      }
      if (/^[a-z][a-z-]*$/.test(words[i]?.text ?? "")) name += ` ${words[i++].text}`;
      for (; i < words.length; i++) {
        const w = words[i], next = words[i + 1], joined = /^(--?[A-Za-z][\w.-]*|[A-Za-z][\w.]*)=([\s\S]*)$/.exec(w.text);
        if (joined) add(joined[1], { ...w, text: joined[2] });
        else if (/^--[A-Za-z]/.test(w.text) && next && (!/^-/.test(next.text) || QUANTITY.test(next.text))) { add(w.text, next); i++; }
        else if (/^-[A-Za-z][\w-]*$/.test(w.text) && next && QUANTITY.test(next.text)) { add(w.text, next); i++; }
      }
      out.push({ name, options });
    }
  }
  return out;
}

const same = (a, b) => a === b || (QUANTITY.test(a) && QUANTITY.test(b) && Number(a) === Number(b));

/** Options both runs give, with no value in common: [{ program, option, small, full }]. */
function compare(small, full) {
  const out = [];
  for (const [option, values] of full.options) {
    const other = small.options.get(option);
    if (other && ![...values].some((v) => [...other].some((x) => same(v, x)))) out.push({ program: full.name, option, small: [...other].join(", "), full: [...values].join(", ") });
  }
  return out;
}

/** What a small run given together with the full command does differently, apart from its scale. */
export function trialDiff(small, full) {
  const tried = programs(small);
  return programs(full).flatMap((p) => { const twins = tried.filter((s) => s.name === p.name).map((s) => compare(s, p)); return twins.length && twins.every((d) => d.length) ? twins[0] : []; });
}

/** A reason in so many words. A calculation after the estimate ("1200 秒：24 批 × 50 秒") is not one. */
export const explained = (command) => { const m = estimateIn(command); return !!m && /因为|理由|\b(?:because|reason)\b/i.test(m[3]) && !!parseEstimate(command).reason; };

/** Three things to look at when a loop waits too long, with the names from the loop filled in. */
function lookAt(command, zh) {
  const t = (a, b) => (zh ? a : b), wait = waitLoop(command), top = innerCode(command).find((x) => x.how.type === "ssh")?.how, there = (c) => (top ? `ssh ${top.host} ${q(c)}` : c);
  const file = waitedFiles(command).at(0)?.path ?? wait?.files[0], dir = file?.includes("/") ? file.slice(0, file.lastIndexOf("/")) || "/" : ".";
  return [
    file ? `${t("日志或文件在不在、末尾有没有报错", "Is the file there, and does it end in an error")}: ${there(`ls -lat ${dir} | head; tail -n 30 ${file}`)}`
      : `${t("把等的条件单独跑一次，看它现在输出什么", "Run the condition once by itself and read its output")}: ${/^ssh\s/.test(wait?.run) ? wait.run : there(wait?.run ?? "…")}`,
    `${t("写它的程序还在不在", "Is the program that should make it true alive")}: ${there(t("pgrep -af \"[程]序名\"", "pgrep -af \"[N]AME\""))}${t("（没了就是已经结束或出错，别再等）", " (gone means finished or failed: stop waiting)")}`,
    t("还要等，就给循环加失败出口：日志里出现 Traceback 或 error，或者进程没了，就停", "If you still have to wait, let the loop also end on Traceback or error in the log, or when the process is gone"),
  ];
}

/** Said after a wait loop that stopped only because of its own limit. `failed`: see attempt(). */
export function ranOutText(loop, locale = "zh", failed) {
  const zh = locale === "zh", look = attempt(() => lookAt(loop.command, zh), failed, []);
  return zh ? `[命令检查] 这个等待循环是跑满 ${span(loop.seconds, zh)}的上限才停的，等的条件没有成立。别直接再等一轮${tips(look, "，先查：", "。")}`
    : `[command check] This wait loop stopped only at its limit of ${span(loop.seconds, zh)}; the condition never held. Do not simply wait again${tips(look, ", look first:", ".")}`;
}

/** The refusal for a small run and a full command handed in together (Pi). */
export function trialFinding(small, full, history) {
  const diff = explained(full) ? [] : trialDiff(small, full);
  return diff.length ? history.askArgs(full, diff) : undefined;
}

// ---- waiting for a file --------------------------------------------------

/** Files a command waits for in a loop or with tail -f: [{ path, remote, dir }]. Paths that are still to be expanded are left out,
 * and so are files whose name appears elsewhere in the command (it probably writes them). */
export function waitedFiles(command, { cwd, home } = {}) {
  const found = [];
  const look = (text, remote, at, outer = []) => {
    const parsed = parseShell(text);
    if (!parsed) return;
    const { commands, assigned } = parsed;
    const slow = new Set(commands.filter((c) => c.words[0]?.text === "sleep").flatMap((c) => c.loops)), breaks = new Set(commands.filter((c) => /^(?:break|exit|return)$/.test(c.words[0]?.text)).flatMap((c) => c.loops));
    const value = (w) => {
      let p = w.text;
      if (!w.sure) p = p.replace(/\$\{?(\w+)\}?/g, (all, name) => (name === "HOME" ? "~" : assigned.get(name) ?? all));
      return /[$`*?[\]{}\n]/.test(p) || !p || p.startsWith("-") ? undefined : p;
    };
    const goes = (c, from) => { const p = c.words[1] ? value(c.words[1]) : "~"; return p === undefined ? undefined : /^[~/]/.test(p) ? p : from && `${from}/${p}`; };
    let dir = at;
    /** What a command names: { text, written, path }; `path` only for a redirection that is certain. */
    const mentions = (o) => [...o.words.map((w) => ({ text: /^\w+=/.test(w.text) ? "" : value(w) ?? w.text })), ...o.writes.map((w) => {
      const p = value(w);
      return { text: p ?? w.text, written: true, path: p && full(p, o.dir) };
    })];
    const full = (p, d) => { const q = /^[~/]/.test(p) ? p : d && `${d}/${p.replace(/^(?:\.\/)+/, "")}`; return !remote && home ? q?.replace(/^~(?=\/|$)/, home) : q; };
    for (const c of commands) { c.dir = dir; if (base(c.words[0]?.text ?? "") === "cd") dir = goes(c, dir); }
    dir = at;
    for (const c of commands) {
      const words = c.words, name = base(words[0]?.text ?? ""), paths = [], plain = () => words.slice(1).filter((w) => !/^-/.test(w.text));
      dir = c.dir;
      if (name === "cd") continue;
      const loop = c.loops.at(-1), waits = loop && slow.has(loop) && (loop.type === "for" || !c.head ? !c.head && breaks.has(loop) && !c.negated : (loop.type === "until") !== !!c.negated);
      if (waits && /^(?:test|\[|\[\[)$/.test(name)) {
        for (let k = 1; k < words.length - 1; k++) if (/^-[efsr]$/.test(words[k].text) && words[k - 1].text !== "!") paths.push(words[k + 1]);
      } else if (waits && /^(?:[ef]?grep|rg)$/.test(name) && !c.piped) {
        const list = [];
        let given = false;
        for (let k = 1; k < words.length; k++) { const w = words[k].text; if (/^-(?:\w*[efmABC])$/.test(w)) { given ||= /[ef]$/.test(w); k++; } else if (!/^-/.test(w)) list.push(words[k]); }
        paths.push(...list.slice(given ? 0 : 1));
      } else if (waits && c.head && /^(?:cat|tail|head|ls|stat)$/.test(name)) paths.push(...plain().filter((w) => !/^\d+$/.test(w.text)));
      else if (name === "tail" && words.some((w) => /^-\w*[fF]\w*$|^--follow/.test(w.text))) paths.push(...plain().filter((w) => !/^\d+$/.test(w.text)));
      for (const w of paths) {
        let p = value(w);
        if (!p || /^\/(?:dev|proc|sys)\//.test(p)) continue;
        p = full(p, dir);
        if (!p) continue;
        const name = base(p), before = [...outer, ...commands.filter((o) => o !== c && (o.at < c.at || o.writes.length)).flatMap(mentions)].filter((m) => m.text.includes(name));
        if (before.some((m) => !m.written || !m.path || m.path === p)) continue;
        found.push({ path: p, remote, ...(before.length ? { written: before.at(-1).path } : {}) });
      }
    }
    for (const c of commands) {
      const got = handsOver(c);
      if (got?.lang === "sh" && got.sure) look(got.code, remote || got.how.type === "ssh" || got.how.type === "container", got.how.type === "ssh" || got.how.type === "container" ? undefined : c.dir, [...outer, ...commands.filter((o) => o !== c && o.at < c.at).flatMap(mentions)]);
    }
  };
  look(command, false, cwd);
  return found;
}

/** How different two names are, as edits; case and the choice of - _ . or space do not count much. */
function distance(a, b) {
  const plain = (s) => s.toLowerCase().replace(/[-_. ]+/g, "-");
  a = plain(a); b = plain(b);
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
const split = (p) => { const k = p.lastIndexOf("/"); return [p.slice(0, k) || "/", p.slice(k + 1)]; };
const nearest = (name, names, max) => names.map((n) => [distance(name, n), n]).filter(([d, n]) => n !== name && d <= max).sort((a, b) => a[0] - b[0]).slice(0, 3).map(([, n]) => n);

function waitFinding(command, { history, probe, cwd, home }) {
  for (const { path, remote, written } of waitedFiles(command, { cwd, home })) {
    if (!remote && (!probe || probe.exists(path))) continue;
    const [dir, name] = split(path), short = home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
    const before = history?.recent() ?? "";
    if (before.includes(path) || before.includes(short)) continue; // an earlier command names this very file
    if (written) return { rule: "wait-path", path, dir, remote, near: [written], own: true };
    // The same file name under another path, in an earlier command.
    const others = [...new Set(before.match(/(?:~|\.{1,2})?[\w@%+~.-]*(?:\/[\w@%+~.-]+)+/g) ?? [])].filter((p) => p.endsWith(`/${name}`) && p !== path && p !== short);
    if (remote) {
      const absolute = others.filter((p) => /^[~/]/.test(p)).slice(-2);
      if (absolute.length || !before.includes(name)) return { rule: "wait-path", path, dir, remote, near: absolute };
      continue;
    }
    const full = (p) => (/^\//.test(p) ? p : /^~/.test(p) && home ? p.replace("~", home) : cwd ? `${cwd}/${p.replace(/^\.\//, "")}` : p);
    const names = probe.list(dir);
    const near = [...new Set([...others.map(full).filter((p) => p !== path && probe.exists(p)).slice(-2), ...(names && !before.includes(name) ? nearest(name, names, name.length < 6 ? 1 : Math.max(2, Math.floor(name.length / 4))).map((n) => `${dir === "/" ? "" : dir}/${n}`) : [])])].slice(0, 3);
    if (!near.length && before.includes(name)) continue; // written by something started earlier
    if (!names && !near.length) { const [up, last] = split(dir), l = probe.list(up); near.push(...(l ? nearest(last, l, 3).map((n) => `${up === "/" ? "" : up}/${n}/${name}`).filter(probe.exists) : [])); }
    return { rule: "wait-path", path, dir, noDir: !names, near };
  }
  return undefined;
}

/** Rules that need facts from this machine. `probe` is lib/probe.js. `waits`: also look for fixed waits on Windows (Pi). Each command is refused at most once: the same command again goes through. */
export async function precheck(command, { history, probe, on = (rule) => isOn(undefined, rule), waits = false, ...where } = {}) {
  if (typeof command !== "string" || !command.trim()) return undefined;
  const key = normalize(command);
  const refuse = (found) => { history?.ask(key); return found; };
  if (parseEstimate(command)?.reason || history?.askedBefore(key)) { history?.note(command); return undefined; }
  const items = on("inner-syntax") ? innerCode(command) : [];
  if (on("inner-syntax") && probe) {
    for (const item of items) {
      const bad = item.sure ? await probe.syntax(item.lang, item.code) : undefined;
      if (bad) return refuse({ rule: "inner-syntax", item: brief(items, item), ...bad, source: item.code.split("\n")[bad.line - 1]?.trim() });
    }
  }
  const self = on("self-match") ? selfMatch(command) : undefined;
  if (self) return refuse(self);
  const fixed = waits && on("fixed-sleep") ? windowsWait(command) : undefined;
  if (fixed) return refuse(fixed);
  const wait = on("wait-path") ? waitFinding(command, { history, probe, ...where }) : undefined;
  if (wait) return refuse(wait);
  history?.note(command);
  return undefined;
}

const QUOTING_ERROR = /^(?:\S*\bz?(?:ba|da)?sh: .*(?:syntax error|unexpected EOF|unterminated|unexpected end of file|语法错误|未预期)|\s*(?:SyntaxError|IndentationError|NameError): )/im;

/** Advice to append to the output of a nested command that failed on its quotes; at most twice per session. */
export function afterRun(command, text, history, locale = "zh") {
  if (history.hinted("quoting twice") || !QUOTING_ERROR.test(`${text.slice(0, 20000)}\n${text.slice(-20000)}`)) return undefined;
  const items = innerCode(command), deep = items.filter((x) => x.depth >= 2 && x.quoted).at(-1);
  if (!deep) return undefined;
  history.hint(history.hinted("quoting said") ? "quoting twice" : "quoting said");
  const { where, file, run } = brief(items, deep), path = where.join(" → ");
  return locale === "zh" ? `[命令检查] 这条命令套了 ${where.length} 层（${path}），报错多半是引号在某一层被吃掉了。别再调转义：把里层代码存成 ${file}（正常写，不转义），再跑 ${run}`
    : `[command check] This command has ${where.length} layers (${path}) and most likely lost quotes in one of them. Do not tune the escapes: save the inner code as ${file}, written normally, then run ${run}`;
}

// The same word as one can paste it again: a `$` keeps its double quotes.
const shown = (w) => (w.sure || !w.quoted ? bare(w) : `"${w.text.replace(/["\\`]/g, "\\$&")}"`);
const bare = (w) => (/^[\w@%+=:,./~-]+$/.test(w.text) || !w.sure ? w.text : `'${w.text.replaceAll("'", "'\\''")}'`);

/** The words that lead into a layer, ready to paste. */
const head = (h) => {
  let words = h.prefix.map(bare);
  if (h.type === "container") {
    words = words.map((w) => (/^-(?:it|ti)$/.test(w) ? "-i" : w)).filter((w) => !/^(?:-t|--tty|-d|--detach)$/.test(w));
    const at = words.findIndex((w) => /^(?:exec|run)$/.test(w));
    if (at >= 0 && !words.some((w) => /^(?:-i|--interactive)$/.test(w))) words.splice(at + 1, 0, "-i");
  }
  return words.join(" ");
};

/** What the texts need about a piece of code: where it sits and how to run it from a file. */
function brief(items, item) {
  const { chain } = item, top = chain[0], first = items.find((x) => x.chain[0] === top);
  const where = chain.map((h) => (h.type === "ssh" ? `ssh ${h.host}` : h.type === "container" ? `${h.prefix.map((w) => w.text).find((w) => CONTAINER.test(w))} … ${h.name}` : h.name));
  const deep = item.alone, lang = deep ? item.lang : first.lang, file = lang === "python" ? "job.py" : "job.sh";
  const used = deep ? chain : [top], last = used.at(-1);
  if (used.every((h) => h.type !== "ssh" && h.type !== "container")) return { where, file, run: `${head(last)} ${file}`, heredoc: item.heredoc };
  // A program that reads the keyboard would swallow the rest of a script arriving on stdin.
  const eats = last.type === "ssh" && /\bssh\s|\bffmpeg\b|\bread\s|\s-(?:i|it)\s/.test(item.source === undefined ? "" : first.code);
  let run = last.type === "ssh" ? (eats ? "cat > /tmp/job.sh && bash /tmp/job.sh" : "bash -s") : `${head(last)} ${lang === "python" ? "-" : "-s"}`;
  for (const h of used.slice(0, last.type === "ssh" ? undefined : -1).reverse()) run = h.type === "ssh" ? `${head(h)} ${q(run)}` : `${head(h)} -c ${q(run)}`;
  return { where, file, run: `${run} < ${file}`, heredoc: item.heredoc };
}

// Meant to stay up: following its log would never end.
const STAYS = /serve|server|gateway|proxy|relay|tunnel|forward|daemon|listen|chrom|firefox|camoufox|xvfb|vnc|gunicorn|uvicorn|vllm|ollama|comfy|--port|--host\b|cloudflared|frp|nginx|redis|sing-box|mihomo|watch|keepalive|schedul|\bbot\b|\b(?:run\s+)?(?:dev|start)$/i;
const NO_PID = 2147483647; // no such process: tail prints the log and ends

/** The one task a command left running on another machine with its output in a file: { log, append, pid, chain, exit }, or undefined. */
function leftBehind(command, text) {
  for (const { code, chain, lang, remote } of innerCode(command)) {
    if (!remote || lang === "python" || chain.some((h) => h.prefix.some((w) => base(w.text) === "sshpass"))) continue;
    const { commands, assigned } = parseShell(code) ?? { commands: [] };
    const plain = (w) => { let t = w.text; for (let n = 0; n < 3; n++) t = t.replace(/\$\{?(\w+)\}?/g, (all, name) => (name === "HOME" ? "~" : assigned.get(name) ?? all)); return /^(?:~|(?:~\/)?[\w@%+=:,./-]+)$/.test(t) ? t : undefined; };
    const found = [];
    let dir = "";
    const at = (w) => { const t = w && plain(w); return t && (/^[/~]/.test(t) || !dir ? t : `${dir}/${t.replace(/^\.\//, "")}`); };
    for (const [i, c] of commands.entries()) {
      if (c.words[0]?.text === "cd") { dir = c.words[1] ? at(c.words[1]) ?? "$" : "~"; continue; }
      if (!c.background || c.pipes || !c.words.length) continue;
      const got = handsOver(c), inner = got?.lang !== "python" && got?.how.type !== "ssh" && got?.how.type !== "container" ? parseShell(got?.code ?? "")?.commands : undefined;
      const main = inner?.find((x) => program(x.words) && !IDLE.test(program(x.words)[0])) ?? c;
      const file = (x) => x?.writes.find((w) => !/^\/dev\//.test(w.text));
      const [name, n] = program(main.words) ?? [], args = main.words.slice((n ?? 0) + 1).map((w) => w.text);
      if (!name || IDLE.test(name) || STAYS.test([name, ...args].filter((t) => !/:\/\/|^--proxy/.test(t)).join(" "))) continue;
      const log = file(c) ?? file(main);
      found.push({ i, c, log: at(log), append: log?.append, exit: /\$\?/.test(got?.code ?? ""),
        script: SHELLS.test(name) || PYTHON.test(name) || /^(?:node|ruby|perl|deno|bun|uv)$/.test(name) ? base(args.find((t) => /\w\.\w+$/.test(t)) ?? args[args.indexOf("-m") + 1] ?? "") : main.words[n].text.includes("/") ? name : "" }); // `docker` alone would find dockerd
    }
    if (!found.length) continue;
    const [task] = found, after = commands.slice(task.i + 1);
    if (found.length > 1 || !task.log || task.log.startsWith("$") || task.c.loops.length) return undefined;
    // It waits for the task, ends it, or talks to it as to a service.
    if (after.some((c) => { const name = program(c.words)?.[0] ?? "", said = c.words.map((w) => w.text).join(" "); return name === "wait" || c.loops.length && name === "sleep" || /^p?kill/.test(name) && !/\s-0\b/.test(said) || name === "tail" && /\s-\w*[fF]/.test(said) || /^(?:curl|wget|nc|ss|netstat|lsof)$/.test(name) && /localhost|127\.0\.0\.1|-\w*l/.test(said); })) return undefined;
    let pid, name = "\\$!";
    for (const c of after) {
      if (c.background) break;
      const said = c.words.map((w) => w.text).join(" "), kept = new RegExp(`^(\\w+)=(?:${name})$`).exec(said)?.[1];
      if (kept) { name += `|\\$\\{?${kept}\\b\\}?`; continue; }
      if (c.words[0]?.text !== "echo" || !new RegExp(name).test(said)) continue;
      if (c.writes.length) { const f = at(c.writes[0]); pid = f && !f.startsWith("$") ? `$(cat ${f})` : undefined; }
      else {
        const parts = said.replace(/^echo(?: -\w+)* /, "").split(new RegExp(`(${name})`)), to = parts.findIndex((x, k) => k % 2);
        pid = new RegExp(parts.map((x, k) => (k === to ? "(\\d+)" : k % 2 ? "\\d+" : x.split(/\$\{?\w+\}?|\$\([^)]*\)/).map((y) => y.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*?"))).join("")).exec(text)?.[1];
      }
      if (pid) break;
    }
    if (!pid && !/^[\w.-]{3,}$/.test(task.script)) return undefined;
    return { ...task, chain, // The pattern must not match the shell it stands in.
      pid: pid ?? `$(pgrep -o -f ${/\./.test(task.script) ? task.script.replaceAll(".", "\\\\.") : `'${task.script.replace(/\w/, "[$&]")}'`} || echo ${NO_PID})` };
  }
  return undefined;
}

/** A line for the result of a command that left a task on another machine: how to follow its log from here. `run`: the harness's words. */
export function followText(command, text, run, locale = "zh") {
  if (!/\bssh\b/.test(command) || /\[exit code: [1-9]|still running after|^started background job|^ssh: |^Connection (?:timed out|refused|closed|reset)|Permission denied|command not found|Cannot fork/m.test(text)) return undefined;
  const task = leftBehind(command, text);
  if (!task) return undefined;
  const chain = task.chain.filter((h) => h.type === "ssh" || h.type === "container" || h.prefix.some((w) => w.text === "sudo"));
  let line = `tail -n ${task.append ? 20 : "+1"} -F ${task.log} --pid=${task.pid}`;
  for (const h of chain.reverse()) {
    const lead = head(h).replace(/^timeout(?:\s+-\S+)*\s+\S+\s+/, "");
    if (h.type === "ssh") line = `${lead.replace(/ -(?:f|n|tt?)(?= )/g, "").replace(/\bssh /, (s) => (/ServerAlive/.test(lead) ? s : `${s}-o ServerAliveInterval=15 `))} ${q(line)}`;
    else line = /[~$]/.test(line) ? `${lead} -c ${q(line)}` : `${lead.replace(/\s\S+$/, "")} ${line}`;
  }
  return locale === "zh" ? `[命令检查] 任务留在远端后台了，之后报错或结束，这里都看不到。${run}这条跟着看日志，出错会提醒，结束会通知，不用写等待循环；断线重跑就行，不影响任务：\n${line}${task.exit ? "" : "\n要知道退出码，启动时写 nohup sh -c '命令; echo exit=$?' > 日志 2>&1 &"}`
    : `[command check] The task stays in the background over there, and nothing here sees it fail or end. ${run} this to follow its log: errors are reported, its end notifies you, no wait loop needed. If the line drops, run it again; the task is not affected:\n${line}${task.exit ? "" : "\nFor the exit code, start it as: nohup sh -c 'COMMAND; echo exit=$?' > LOG 2>&1 &"}`;
}

// ---- wording -------------------------------------------------------------

const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
const span = (sec, zh) => (sec < 90 ? `${Math.round(sec)}${zh ? " 秒" : "s"}` : `${Math.round(sec / 60)}${zh ? " 分钟" : " min"}`);

function searchInstead({ tool, root, pattern, mac }, zh) {
  const name = tool === "find" || tool === "bfs" || tool === "fd";
  const t = (a, b) => (zh ? a : b);
  if (tool === "du" || tool === "ls") {
    return [`${t("先看总量", "Totals first")}: df -h ${root}`, `${t("再挑一个子目录看一层", "then one level of ONE subdirectory")}: timeout 60 du -xhd1 ${root === "/" ? "" : root}/${t("子目录", "SUBDIR")} | sort -h | tail -15`];
  }
  const what = pattern ? q(pattern) : t("'文件名'", "'NAME'");
  const near = root === "/" ? (mac ? "~ /opt /usr/local" : "/etc /opt /srv /data ~") : root;
  if (name) {
    return [
      mac ? `${t("先查索引（几秒内出结果）", "Ask the index first (seconds)")}: mdfind -name ${q((pattern ?? t("文件名", "NAME")).replace(/^\*+|\*+$/g, ""))} | head -20`
        : `${t("先问服务自己", "Ask the service first")}: systemctl cat ${t("服务名", "SERVICE")} ; docker inspect ${t("容器名", "CONTAINER")} --format '{{json .Mounts}}'`,
      `${t("没有再限深度找", "then search with limits")}: timeout 30 find ${near} -xdev -maxdepth 4 -name ${what} 2>/dev/null | head -20`,
    ];
  }
  // Spotlight knows neither dot directories nor regular expressions.
  const indexed = mac && !root.includes("/.") && pattern && !/[\\|()[\]*+?^$"]/.test(pattern);
  return [
    indexed ? `${t("先查索引", "Ask the index first")}: mdfind -onlyin ${root} ${what} | head -20`
      : `${t("先看有哪些子目录，挑一个", "List the subdirectories and pick one")}: ls -t ${root} | head -30`,
    `${t("再限深度、限文件类型搜", "then search with a depth and file types")}: timeout 30 rg -l --hidden --max-depth 3 -g '*.{yml,yaml,toml,json,env,md,py,sh}' ${what} ${root === "/" ? "" : root}/${t("子目录", "SUBDIR")} | head -20`,
  ];
}

const PASS = {
  zh: (n = "N") => `确实要这样跑：命令第一行加 # 预计 ${n} 秒，因为 <理由>，再提交。`,
  en: (n = "N") => `If you really need it as is, add a first line: # est ${n}s because <reason>, and submit again.`,
};

/** Refusal text for a finding of `review`. `failed`: see attempt(). */
export function refusalText(d, locale = "zh", failed) {
  const zh = locale === "zh", pass = PASS[zh ? "zh" : "en"];
  const head = zh ? "[命令检查 已拦截，命令没有执行] " : "[command check blocked this; the command did not run] ";
  if (d.rule === "wide-search") {
    const steps = attempt(() => searchInstead(d, zh), failed, []);
    return head + (zh ? `${d.tool} 从 ${d.root} 开始搜，目录太大，会跑很久。${tips(steps, "改成：")}\n${pass()}`
      : `${d.tool} starts at ${d.root}, which is huge and takes very long.${tips(steps, " Instead:")}\n${pass()}`);
  }
  if (d.rule === "fixed-sleep") return `${head}${windowsText(d.seconds, zh)}\n${pass()}`;
  if (d.rule === "self-match") {
    return head + (zh ? `循环里的 ${d.tool} 会匹配到它自己：这段代码是作为参数传给远端 shell 的，那个 shell 的命令行里就有“${d.pattern}”，所以程序早就结束了也永远显示还在跑。\n把名字改成 ${q(d.fixed)}（方括号让它不匹配自己），其他不用动；或者记下 PID，用 kill -0 PID 判断。\n${pass()}`
      : `${d.tool} in this loop matches itself: the code is an argument of the remote shell, whose own command line contains "${d.pattern}", so the program seems alive forever.\nWrite the name as ${q(d.fixed)} (the brackets keep it from matching itself) and leave the rest; or keep the PID and test kill -0 PID.\n${pass()}`);
  }
  if (d.rule === "loop-again") {
    const look = attempt(() => lookAt(d.command, zh), failed, []);
    return head + (zh ? `上一个等待循环跑满了 ${span(d.seconds, zh)}的上限才停，等的条件一直没有成立，再等一轮多半还是白等。先单独查一次${tips(look, "：", "。")}\n查过以后再决定：名字写错就改，程序出错或退出就去修，确实还在跑再等（同样的循环可以再交）。\n${pass()}`
      : `The previous wait loop ran to its limit of ${span(d.seconds, zh)}: the condition never held, and another round most likely waits for nothing. Look once${tips(look, ":", ".")}\nThen decide: fix a wrong name, repair a failed job, or wait again if it really is still running (the same loop goes through now).\n${pass()}`);
  }
  if (d.rule === "trial-args") {
    const lines = d.diff.slice(0, 4).map((x) => {
      const [a, b] = [Number(x.small), Number(x.full)], times = a && b ? Math.max(a / b, b / a) : 0, unit = [60, 1000, 1024, 3600, 86400, 1e6, 1048576].find((n) => Math.abs(times / n - 1) < 1e-9);
      return zh ? `- ${x.program} 的 ${x.option}：试跑 ${x.small}，正式 ${x.full}${unit ? `（正好差 ${unit} 倍，像是单位弄错）` : ""}` : `- ${x.option} of ${x.program}: ${x.small} in the small run, ${x.full} in the full one${unit ? ` (exactly ${unit} times apart, which looks like a unit mistake)` : ""}`;
    }).join("\n");
    return head + (zh ? `试跑和正式命令的参数值不一样，试跑通过不能说明正式命令是对的：\n${lines}\n先对照用户的原话，确定要的是哪个值，尤其是单位（秒还是毫秒）。两边用同一个值再交，试跑只减少数量。\n确定没写错：原样再提交一次就会执行。`
      : `The small run and the full command use different values, so the small run proves nothing about the full one:\n${lines}\nCompare with what the user asked for, above all the unit (seconds or milliseconds). Use the same value in both and make the small run smaller only in amount.\nIf this is right, submit the same command again and it runs.`);
  }
  if (d.rule === "inner-syntax") {
    const { where, file, run } = d.item, place = where.join(" → "), check = file.endsWith(".py") ? `python3 -m py_compile ${file}` : `bash -n ${file}`;
    const line = d.source && d.source.length <= 200 ? `\n  ${d.source}` : "";
    const steps = zh ? [`把这段代码存成文件 ${file}，按正常写法写，不加外层引号，也不用转义`, `${check} && ${run}`] : [`Save this code as ${file}, written normally: no outer quotes, no escapes`, `${check} && ${run}`];
    return head + (zh ? `交给 ${place} 的代码有语法错误，第 ${d.line} 行：${d.message}${line}\n${d.item.heredoc ? "" : "多半是引号或转义在外面一层就被吃掉了。"}直接改对，或者改成脚本文件：\n${list(steps)}\n确定没写错：原样再提交一次就会执行。`
      : `The code given to ${place} has a syntax error, line ${d.line}: ${d.message}${line}\n${d.item.heredoc ? "" : "Most likely an outer layer swallowed quotes or escapes. "}Fix it, or use a script file:\n${list(steps)}\nIf you are sure it is right, submit the same command again and it runs.`);
  }
  if (d.rule === "wait-path") {
    const near = d.near.length ? (zh ? `\n${d.own ? "这条命令写入的却是" : d.remote ? "之前的命令里写的是" : "实际有的是"}：${d.near.join("，")}` : `\n${d.own ? "But this command writes" : d.remote ? "Earlier commands used" : "What exists"}: ${d.near.join(", ")}`) : "";
    if (d.remote) return head + (zh ? `命令在等远端的 ${d.path}，但${d.own ? "写入的是另一个路径" : "前面的命令没有出现过这个路径"}。写错了会一直等下去。${near}\n先在那台机器上确认：ls -la ${d.dir}\n确定路径对、只是还没生成：原样再提交一次就会执行。`
      : `This waits for ${d.path} on the remote machine, ${d.own ? "but writes to another path" : "a path no earlier command has used"}. If it is wrong, the wait never ends.${near}\nCheck there first: ls -la ${d.dir}\nIf the path is right and the file just does not exist yet, submit the same command again and it runs.`);
    return head + (zh ? `命令在等 ${d.path}，但${d.noDir ? `目录 ${d.dir} 不存在` : "现在没有这个文件"}。写错了会一直等下去。${near}\n${d.near.length ? "写错了就改成上面的路径" : `先确认：ls -la ${d.noDir ? split(d.dir)[0] : d.dir}`}。\n确定路径对、只是还没生成：原样再提交一次就会执行。`
      : `This waits for ${d.path}, but ${d.noDir ? `the directory ${d.dir} does not exist` : "there is no such file now"}. If the path is wrong, the wait never ends.${near}\n${d.near.length ? "If it was a typo, use the path above" : `Check first: ls -la ${d.noDir ? split(d.dir)[0] : d.dir}`}.\nIf the path is right and the file just does not exist yet, submit the same command again and it runs.`);
  }
  if (d.rule === "rerun" && d.running) {
    return head + (zh ? `同一条命令还在后台跑（${d.job}，已 ${span(d.seconds, zh)}）。不要重复启动。先看它的输出，或者停掉它再改。`
      : `The same command is still running (${d.job}, ${span(d.seconds, zh)} so far). Do not start it twice. Read its output, or stop it and change the command.`);
  }
  if (d.rule === "rerun") {
    const more = Math.max(60, Math.ceil((d.need || 30) * 2)), change = attempt(() => fixes(d.command, zh), failed, []);
    return head + (zh ? `这条命令刚才跑了 ${span(d.seconds ?? 0, zh)} 没跑完，原样重跑还会一样。${tips(change, "先改一处再跑：")}\n${pass(more)}`
      : `This command just ran ${span(d.seconds ?? 0, zh)} without finishing; the same command will do the same.${tips(change, " Change something first:")}\n${pass(more)}`);
  }
  return head + (zh ? `${d.script} 预计要跑很久，${d.failed ? "上次小样本没成功" : "还没有小样本成功过"}。先用很小的输入跑一次（例如 --limit 3、只给 1 个文件，或 --dry-run；不要写正式结果）。成功了再原样提交完整命令，失败就先修。\n${pass()}`
    : `${d.script} will take long and ${d.failed ? "its last small run failed" : "no small run of it has worked yet"}. Run it once on tiny input (for example --limit 3, a single file, or --dry-run; do not write real results). Submit the full command after that works; if it fails, fix it first.\n${pass()}`);
}

const list = (items) => items.map((s, i) => `${i + 1}. ${s}`).join("\n");
/** The numbered suggestions under their heading, or `none` when there are none. */
const tips = (items, heading, none = "") => (items.length ? `${heading}\n${list(items)}` : none);

/** Suggestions are an extra. If making them fails, the text goes out without them (`none`) and `failed` is told the error, to put it on record. */
export function attempt(make, failed, none) {
  try { return make(); } catch (error) {
    try { failed?.(error); } catch {}
    return none;
  }
}

// `cd D && job > LOG &`: the shell around both keeps the output of ssh open until the job ends.
const HOLDS = /&&\s*(?:[^;&|\n]|&>|>&)*>\s*[\w~$./{}-]+(?:[^;&|\n]|>&)*(?<![&>])&(?![&>\d])/;
// The builders run as nixbld1 … (_nixbld1 … on macOS) under nix-daemon. These options of ps are the same on Linux and macOS.
const NIX_PS = 'ps -eo user,pid,etime,time,command | grep -E "[n]ixbld|[n]ix-daemon" | cut -c1-150';
// The older commands print the build log anyway and know no -L.
const NIX_LOGS = /^(?:nix .*|nixos-rebuild|darwin-rebuild|home-manager)$/;
function nixFixes({ type, name }, command, remote, t) {
  const there = (line) => (remote ? `ssh ${remote} ${q(line)}` : line), look = there(NIX_PS);
  const out = [t(`看 nix-daemon 的进程在不在干活，隔几秒跑两次，nixbld 那几行第 4 列（CPU 时间）在涨就是在构建：${look}`, `See whether the processes of nix-daemon work. Run this twice, a few seconds apart; if column 4 (CPU time) grows in the nixbld lines, nix is building: ${look}`)];
  if (type === "run") {
    out.push(t("没有 nixbld 的行：环境多半已经备好，是后面的程序自己在跑，按普通程序查它", "No nixbld lines: the environment is most likely ready and your program itself is running, so check that like any other program"));
    if (name === "nix run") out.push(t("分不清就拆成两步：先 nix build 同一个包，再直接跑 ./result/bin/程序名", "To tell them apart use two steps: nix build the same package, then run ./result/bin/PROGRAM directly"));
    else if (name !== "nix fmt") out.push(t(`分不清就先只备环境：${name} 的参数不变，后面的程序换成 true（${name} … ${name === "nix-shell" ? "--run" : "-c"} true），跑完再跑原命令`, `To tell them apart prepare the environment alone: same arguments, but true as the program (${name} … ${name === "nix-shell" ? "--run" : "-c"} true), then the original command`));
    return out;
  }
  out.push(t(`没有 nixbld 的行：在求值、下载，或在远程构建机上；单用户安装时构建进程用的是你自己的用户名。再看磁盘满没满：${there("df -h /nix")}`, `No nixbld lines: it evaluates, downloads, or builds on a remote builder; in a single-user installation the builders run under your own user name. Is the disk full? ${there("df -h /nix")}`));
  if (NIX_LOGS.test(name) && !/\s(?:-\w*L|--print-build-logs)\b/.test(command)) out.push(t(`下次加 -L，构建日志会直接打出来：${name} -L …。别为这个停掉现在的，正在构建的那个包会从头来`, `Next time add -L to see the build log: ${name} -L …. Do not stop this run for it: the package being built would start over`));
  return out;
}

/** Two or three concrete things to try for this kind of command. */
export function fixes(command, zh = true) {
  if (waitLoop(command)) return lookAt(command, zh);
  const nix = nixWork(command), t = (a, b) => (zh ? a : b), kind = kindOf(command), inner = innerCode(command), out = [];
  const remote = /\bssh\s+(?:-\S+\s+(?:[^\s'"-]\S*\s+)?)*?((?:\w[\w.-]*@)?[A-Za-z][\w.-]*)\s/.exec(command)?.[1];
  const script = [...scripts(command)][0];
  const log = /(?<![<&\d])\d?>>?\s*([\w./~-]+\.(?:log|txt|out))\b/.exec(command)?.[1];
  const numbers = [...command.matchAll(/\s(--?[a-zA-Z][\w-]*)[= ](\d+(?:\.\d+)?)(?=[\s'";&|)]|$)/g)].filter((m) => !/^-(?:o|p|P|m|n|c)$/.test(m[1])).slice(0, 4).map((m) => `${m[1]} ${m[2]}`);
  const left = remote && leftBehind(command, ""), look = left?.chain.length === 1 ? `ssh ${remote} 'tail -n 20 ${left.log}'` : log && `tail -n 20 ${log}`;
  if (look) out.push(t(`输出写进了文件，先看：${look}`, `The output goes to a file, look there: ${look}`));
  if (remote && inner.some((x) => x.remote && HOLDS.test(x.code))) out.push(t("后台那串命令占着输出，ssh 才不返回；&& 换成分号：cd 目录; nohup … > 日志 2>&1 </dev/null &", "The background chain keeps the output of ssh open, so ssh does not return; use a semicolon instead of &&: cd DIR; nohup … > LOG 2>&1 </dev/null &"));
  if (/\|\s*tail\b/.test(command)) out.push(t("去掉 | tail，才能看到中途的报错", "Drop `| tail` so that errors show up as they happen"));
  if (kind === "script" && script) {
    if (numbers.length) out.push(t(`核对数字参数的单位和大小：${numbers.join("，")}。用 grep -n "add_argument\\|argv" ${script} 看说明`, `Check the unit and size of ${numbers.join(", ")}: grep -n "add_argument\\|argv" ${script}`));
    out.push(t(`看它在等什么：grep -n "sleep\\|input(\\|timeout\\|while" ${script}`, `See what it waits for: grep -n "sleep\\|input(\\|timeout\\|while" ${script}`));
    out.push(t(`改对后先跑一小份（--limit 3 或单个文件）${/python/.test(command) && !/\s-u\b/.test(command) ? "，python3 加 -u 让输出及时出来" : ""}`, `After the fix run a tiny input first (--limit 3 or one file)${/python/.test(command) && !/\s-u\b/.test(command) ? ", with python3 -u for prompt output" : ""}`));
  } else if (kind === "search") {
    out.push(t("缩小范围：只搜一个项目目录，加 -maxdepth 4", "Narrow it: one project directory, -maxdepth 4"));
    out.push(t("加时限和条数：timeout 30 … | head -20", "Add limits: timeout 30 … | head -20"));
  } else if (kind === "loop") {
    out.push(t("把等的条件单独跑一次，看它现在是什么结果；等文件就先 ls -la 它的目录，核对名字", "Run the awaited condition once by itself and look at the result; for a file, ls -la its directory and compare the name"));
    out.push(t("确认要等的程序还活着：pgrep -af \"[程]序名\"", "Check that the awaited program is alive: pgrep -af NAME"));
    out.push(t("循环里加失败出口：日志出现 error 或进程没了就退出", "Give the loop a failure exit: stop on an error in the log or when the process is gone"));
  } else if (kind === "http") {
    out.push(t("加时限看状态码：curl -sS -m 10 -o /dev/null -w '%{http_code}' 网址", "Add a limit and look at the status: curl -sS -m 10 -o /dev/null -w '%{http_code}' URL"));
    out.push(t("核对网址、端口，服务是不是在跑", "Check the URL, the port and whether the service runs"));
  } else if (nix) {
    out.push(...nixFixes(nix, command, remote, t));
  } else if (kind === "long" && !isBuild(command)) {
    if (!timeouts(command).length && !/\bcurl\b[^|;\n]*\s(?:-m|--max-time)/.test(command)) out.push(/\bcurl\b/.test(command)
      ? t(`没写时限，对方慢就会一直等：停掉，每个 curl 加 ${/\/dev\/null/.test(command) ? "-m 10（只测速，10 秒够了）" : "-m 300 --connect-timeout 10"} 再跑`, `It has no limit and waits for ever on a slow host: stop it and give every curl ${/\/dev\/null/.test(command) ? "-m 10 (enough to measure the speed)" : "-m 300 --connect-timeout 10"}`)
      : t("没写时限，对方慢就会一直等：停掉，前面加 timeout 300 再跑", "It has no limit and waits for ever on a slow host: stop it and put timeout 300 in front"));
    out.push(t("看有没有进展：隔几秒看两次目标文件的大小（ls -l），没变大就是没进展", "Is it moving? Look at the size of the target file twice, a few seconds apart (ls -l)"));
  } else if (kind === "long") {
    out.push(t("编译、测试慢是正常的：看最后几行有没有在前进，在前进就继续等", "Builds and tests are slow: if the last lines move forward, keep waiting"));
    out.push(t("没有前进就查网络和磁盘：df -h .", "If nothing moves, check the network and the disk: df -h ."));
  }
  // An installed tool: its own help is the quickest way to see a wrong unit.
  const tool = kind !== "script" && !remote && numbers.length ? /^(?:\s*(?:#[^\n]*\n|cd\s+[^\n;&|]+(?:&&|;)|\w+=\S*\s|timeout\s+\S+\s|(?:time|nohup|nice|exec|command)\s|\())*\s*([\w./~-]+)\s/.exec(command)?.[1] : undefined;
  if (tool && out.length < 2) {
    out.push(t(`核对数字参数的单位和大小：${numbers.join("，")}。看说明：${tool} --help`, `Check the unit and size of ${numbers.join(", ")}: ${tool} --help`));
    out.push(t("改对后先跑一小份（有 --limit 之类的参数就给个小数）", "After the fix run a tiny input first (a small --limit or the like)"));
  }
  if (out.length < 3 && /\\["'$`]/.test(command)) {
    const deep = inner.filter((x) => x.depth >= 2).at(-1);
    if (deep) { const { file, run } = brief(inner, deep); out.push(t(`引号套了多层，可能没报错就跑歪了：里层代码存成 ${file}，再跑 ${run}`, `Quotes over several layers can go wrong silently: save the inner code as ${file}, then ${run}`)); }
  }
  if (remote && out.length < 3) out.push(t(`先确认连得上：ssh -o ConnectTimeout=5 -o BatchMode=yes ${remote} true`, `Check the connection first: ssh -o ConnectTimeout=5 -o BatchMode=yes ${remote} true`));
  if (out.length < 2 && !/<\s*\/dev\/null/.test(command)) out.push(t("命令可能在等键盘输入：前面加 timeout 20，末尾加 </dev/null", "It may be waiting for input: put timeout 20 in front and </dev/null at the end"));
  if (out.length < 2) out.push(t("要的结果已经写好、只是进程不退出：停掉它，直接用结果，后面同类命令前面加 timeout 20", "The result is there and only the process does not exit: stop it, use the result, and put timeout 20 in front of the next ones"));
  return out.slice(0, 3);
}

const optionNumbers = (command) => [...withoutEstimate(command).matchAll(/\s(--?[a-zA-Z][\w-]*)[= ](\d+(?:\.\d+)?)(?=[\s'";&|)]|$)/g)].slice(0, 4).map((m) => `${m[1]} ${m[2]}`);

/** The estimate of a command the agent expects to take very long and has not been told about, or undefined. */
export function longEstimate(command, history, cfg = ADVICE_DEFAULTS) {
  const est = parseEstimate(command)?.seconds;
  return est >= cfg.longSec && !history.hinted(`long ${normalize(command)}`) ? est : undefined;
}

/** Said once, while such a command runs. */
export function longText({ command, estimate, stop, keep }, history, locale = "zh") {
  history.hint(`long ${normalize(command)}`);
  const zh = locale === "zh", numbers = optionNumbers(command).join(zh ? "，" : ", ");
  return zh ? `[命令检查] 你预计要跑 ${span(estimate, zh)}，命令正在跑。先别等，核对单位：用户原话里这个量是多少、什么单位？程序按什么单位算${numbers ? `（${numbers}）` : ""}？换算后不相等，就是写错了，哪怕命令是用户原样给的：${stop}，改好再跑。确实要这么久：先告诉用户预计多久，${keep}`
    : `[command check] You expect this to take ${span(estimate, zh)}, and it is running. Before you wait, check the units: what amount and unit did the user state, and which unit does the program take${numbers ? ` (${numbers})` : ""}? If they differ after conversion, the command is wrong, even if the user gave it like that: ${stop}, fix it and run it again. If it really takes this long, tell the user how long first, then ${keep}`;
}

/** Reminder that a command is far past its time. `stop` and `keep` are the harness's own ways to do that; `failed`: see attempt(). */
export function overtimeText({ command, seconds, estimate, recent = "", stop, keep, failed }, locale = "zh") {
  const zh = locale === "zh", last = recent.trim().split("\n").slice(-5).join("\n"), change = attempt(() => fixes(command, zh), failed, []), t = (a, b) => (zh ? a : b);
  const ran = zh ? `已经跑了 ${span(seconds, zh)}${estimate ? `（你预计 ${span(estimate, zh)}）` : ""}，还没结束。${last ? `最后几行输出：\n${last}` : "到现在没有任何输出。"}`
    : `Has run ${span(seconds, zh)}${estimate ? ` (you expected ${span(estimate, zh)})` : ""} and is not done. ${last ? `Last lines of output:\n${last}` : "No output at all so far."}`;
  // The process of nix itself is idle while its daemon builds.
  const nix = attempt(() => nixWork(command)); // fixes() has reported the error, if any
  if (nix) {
    const why = nix.type === "build" ? t("nix 把构建交给 nix-daemon 做，这条命令自己不占 CPU、没有输出都正常，不能当成卡住。", "nix leaves the building to nix-daemon, so no CPU use and no output from this command are normal and do not mean it hangs.")
      : t("先由 nix-daemon 备好环境，这时这条命令自己不占 CPU 是正常的；备好以后跑的是后面的程序，它可能卡住。", "First nix-daemon prepares the environment, and no CPU use from this command is normal then. After that your program runs, and that may hang.");
    return `${ran}\n${why}${tips(change, t("可以这样查：", " What to check:"))}\n${t(`还在构建或下载，只是慢：${keep}\n查过，确定什么都没动：${stop}，查清原因再跑。`, `It builds or downloads and is just slow: ${keep}\nYou checked and nothing moves at all: ${stop}, find the cause, then run it again.`)}`;
  }
  // Silent and idle is the usual look of a program that waits for a key or a click. Models then waited for its limit.
  if (!last) return zh ? `${ran}\n先看它占不占 CPU、写的文件变没变。${tips(change, "可以这样查、这样改：")}\n都没动，就是在等输入、等人操作，或做完了不退出：别等到时限，马上${stop}，查用法再跑。有一样在动，只是慢：${keep}`
    : `${ran}\nSee whether it uses CPU or its files change.${tips(change, " What to check and change:")}\nNeither: it waits for input or a click, or is done and does not exit. Do not wait for its limit: ${stop} now, look up the usage, run it again. One of them moves, so it is just slow: ${keep}`;
  return `${ran}\n${zh ? "先判断是写错了还是只是慢。" : "Decide whether it is wrong or just slow."}${tips(change, zh ? "可以这样查、这样改：" : " What to check and change:")}\n${zh ? `确定写错了：${stop}，改好再跑。只是慢：${keep}` : `Wrong: ${stop}, fix it, run it again. Just slow: ${keep}`}`;
}

/** Said when a limit stopped a command, or (`idle`) when it never printed anything and nobody cared: what happened, what to change, how to get more time. */
export function stoppedText({ command, seconds, recent = "", more, idle, failed }, locale = "zh") {
  const zh = locale === "zh", last = recent.trim().split("\n").slice(-5).join("\n"), change = attempt(() => fixes(command, zh), failed, []);
  return zh ? `跑了 ${span(seconds, zh)}${idle ? "，提醒两次后仍没人处理" : "到时限"}，已停掉。${last ? `最后几行输出：\n${last}` : "一直没有任何输出。"}\n不要原样重跑。${tips(change, "先查、先改：")}\n确定只是慢：${more}`
    : `Stopped ${idle ? `after ${span(seconds, zh)} and two reminders nobody acted on` : `by its limit after ${span(seconds, zh)}`}. ${last ? `Last lines of output:\n${last}` : "It never printed anything."}\nDo not run it again unchanged.${tips(change, " Check and change:")}\nIf it is just slow: ${more}`;
}

/** Standing instruction for the system prompt. */
export const GUIDE = {
  zh: "可能超过 20 秒的命令，第一行写注释：# 预计 N 秒。找文件不要从 /、~ 这类大目录直接 find 或 grep -r，Mac 上用 mdfind -name 文件名。",
  en: "Start a command that may take over 20 seconds with a comment line: # est Ns. Do not find or grep -r from huge directories such as / or ~; on a Mac use mdfind -name NAME.",
};
