// With pipefail `ps aux | head -5` fails with 141: head has enough, closes the pipe, and SIGPIPE ends the command in front.
// Behind each pipeline with head this adds a check that forgives just that; every other failure keeps its exit code.
// Whatever is not understood stays as it was written.

// Exit code as pipefail has it, except that 141 in front of the last command counts as 0. On the first line, so that line numbers stay.
const CHECK = '__guard_pipe(){ local c r=0; while [ $# -gt 0 ]; do c=$1; shift; if [ "$c" = 141 ] && [ $# -gt 0 ]; then c=0; fi; if [ "$c" != 0 ]; then r=$c; fi; done; return $r; }; ';
const CALL = ' || __guard_pipe "${PIPESTATUS[@]}"';
const HEAD = /^(?:\w+=\S*\s+)*(?:command\s+)?(?:\/usr\/bin\/)?head(?=\s|$)/, COMPOUND = /^(?:while|until|for|if|case|select|function|\{|\[\[|!)(?=\s|$)/;
const NEGATED = /^(?:(?:if|elif|while|until|then|else|do|time|\{)\s+)*!(?=\s|$)/;

export function forgiveHead(command) {
  if (!/\|&?\s*[^|]*\bhead\b/.test(command) || /PIPESTATUS|__guard_pipe/.test(command)) return command;
  const at = [], s = command;
  let stop = false; // from here on nothing is changed

  const single = i => { const e = s.indexOf("'",i+1); return e < 0 ? s.length : e; };
  /** Index of the closing quote; `$(…)` inside is a command of its own. */
  function double(i) {
    for (i++; i < s.length && s[i] !== '"'; i++) {
      if (s[i] === "\\") i++;
      else if (s[i] === "`") i = tick(i);
      else if (s.startsWith("$((",i)) i = arithmetic(i+1);
      else if (s.startsWith("$(",i)) i = list(i+2);
      else if (s.startsWith("${",i)) i = brace(i+1);
    }
    return i;
  }
  const tick = i => { for (i++; i < s.length && s[i] !== "`"; i++) if (s[i] === "\\") i++; return i; };
  const arithmetic = i => { const e = s.indexOf("))",i); return e < 0 ? s.length : e+1; };
  function brace(i) {
    for (i++; i < s.length && s[i] !== "}"; i++) {
      if (s[i] === "\\") i++;
      else if (s[i] === "'") i = single(i);
      else if (s[i] === '"') i = double(i);
      else if (s.startsWith("${",i)) i = brace(i+1);
    }
    return i;
  }

  /** Reads commands from `i` to the closing parenthesis or the end; returns its index. */
  function list(i) {
    let stages = [], unchecked = false, and = false, from = i, end = i; // `end`: behind the last character that belongs to the command
    const stage = () => s.slice(from,end).trim();
    const finish = () => {
      stages.push(stage());
      if (!stop && stages.length > 1 && stages.slice(1).some(x => HEAD.test(x)) && !stages.slice(1).some(x => COMPOUND.test(x)) && !NEGATED.test(stages[0]) && !(and && unchecked)) at.push(end);
      else if (stages.length > 1) unchecked = true; // `a | b && c | head`: a check at the end could not tell which of the two failed
      stages = [];
    };
    for (; i < s.length && !stop; i++) {
      const c = s[i], blank = !stage();
      if (/\s/.test(c) && c !== "\n") continue;
      if (c === "#" && (i === 0 || /[\s;&|(]/.test(s[i-1]))) { const e = s.indexOf("\n",i); i = (e < 0 ? s.length : e)-1; continue; }
      if (c === ")") { finish(); return i; }
      if (c === "\n" && blank && stages.length) continue; // goes on after a | at the end of a line
      if (c === ";" || c === "\n" || (c === "&" && !/[<>]/.test(s[i-1]) && s[i+1] !== ">") || s.startsWith("||",i)) {
        finish();
        and = s.startsWith("&&",i);
        if (and || s.startsWith("||",i)) i++;
        else unchecked = false;
        from = end = i+1;
      } else if (c === "|" && s[i-1] !== ">") {
        stages.push(stage());
        if (s[i+1] === "&") i++;
        from = end = i+1;
      } else {
        if (c === "\\") i++;
        else if (c === "'") { if (s[i-1] === "$") { for (i++; i < s.length && s[i] !== "'"; i++) if (s[i] === "\\") i++; } else i = single(i); }
        else if (c === '"') i = double(i);
        else if (c === "`") i = tick(i);
        else if (s.startsWith("${",i)) i = brace(i+1);
        else if (s.startsWith("$((",i)) i = arithmetic(i+1);
        else if (s.startsWith("((",i)) i = arithmetic(i);
        else if (s.startsWith("[[",i) && blank) { const e = s.indexOf("]]",i); i = e < 0 ? s.length : e+1; }
        else if (s.startsWith("<<<",i)) i += 2;
        // Texts for a command, patterns.
        else if (s.startsWith("<<",i) || (blank && /^case\s/.test(s.slice(i,i+5))) || /^[?*+@!]\($/.test(s.slice(i,i+2))) stop = true;
        else if (c === "(") i = list(i+1);
        if (!stop) end = Math.min(i+1,s.length);
      }
    }
    if (!stop) finish();
    return i;
  }
  list(0);
  if (!at.length) return command;
  let out = "", last = 0;
  for (const p of at.sort((a,b) => a-b)) { out += s.slice(last,p)+CALL; last = p; }
  return CHECK+out+s.slice(last);
}
