// Which language to speak, shared by the DSH plugin and the Pi extension. `locale: "auto"` follows the user's latest message.

const strip = (text) => text.replace(/```[\s\S]*?(?:```|$)/g, "\n").replace(/`[^`\n]*`|<[^<>\n]{1,200}>|\S*[\\/_=.:~]\S+/g, " ");
const judge = (text) => {
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0, words = text.match(/[A-Za-z][A-Za-z'’]+/g)?.length ?? 0;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) return "en";
  if (han) return han * 2 >= words ? "zh" : "en";
  return words >= 3 ? "en" : undefined;
};

/** "zh" for a Chinese message, "en" for any other, undefined when it does not say ("ok", a path, a number). */
export function languageOf(text) {
  const plain = strip(text), lines = plain.split("\n").filter((l) => l.trim()), whole = judge(plain);
  if (whole !== "en") return whole;
  // A Chinese question above or below a pasted English log is Chinese.
  return [lines[0], lines.at(-1)].some((l) => (l.match(/\p{Script=Han}/gu)?.length ?? 0) >= 4 && judge(l) === "zh") ? "zh" : "en";
}

/** "zh" or "en" from the config, falling back to the process locale. */
export function resolveLocale(setting, env = process.env) {
  if (setting === "zh" || setting === "en") return setting;
  let tag = env.LC_ALL || env.LC_MESSAGES || env.LANG || "";
  if (!tag || /^(?:C|POSIX)(?:\.|$)/.test(tag)) {
    try { tag = Intl.DateTimeFormat().resolvedOptions().locale; } catch { tag = ""; }
  }
  return /^zh/i.test(tag) ? "zh" : "en";
}

/** Remembers the language of each session. A fixed setting wins; before the first clear message the process locale counts. */
export function createLanguage(setting, env = process.env) {
  const fixed = setting === "zh" || setting === "en" ? setting : undefined, fallback = resolveLocale(setting, env), sessions = new Map();
  return {
    fixed,
    /** A message of the user. `weak`: written by another agent, counts only while nothing else is known. */
    heard(id, text, weak = false) {
      if (fixed || typeof text !== "string") return;
      const known = sessions.get(id), found = weak && known ? undefined : languageOf(text);
      if (!found) return;
      sessions.delete(id);
      sessions.set(id, { first: known?.first ?? found, last: found });
      if (sessions.size > 500) sessions.delete(sessions.keys().next().value);
    },
    of: (id) => fixed ?? sessions.get(id)?.last ?? fallback,
    /** For the system prompt: the first language stays, a changing prompt would cost the request cache. */
    first: (id) => fixed ?? sessions.get(id)?.first ?? fallback,
  };
}
