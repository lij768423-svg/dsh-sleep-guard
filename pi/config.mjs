import { readFileSync } from "node:fs";
import { join } from "node:path";

export const FILE = "sleep-guard.json";

/** `sleep-guard.json` in Pi's agent directory: {"locale": "auto" | "zh" | "en", "rules": {"nested": true, "long-run": false}, "hideSecrets": false}. Read when a session starts. */
export function readConfig(dir, warn=text => process.stderr.write(text)) {
  const file = join(dir,FILE), fallback = {locale:"auto", rules:{}, hideSecrets:false};
  let text;
  try { text = readFileSync(file,"utf8"); } catch { return fallback; }
  try {
    const {locale="auto", rules={}, hideSecrets=false, ...rest} = JSON.parse(text);
    if (["auto","zh","en"].includes(locale) && rules && typeof rules === "object" && !Array.isArray(rules) && Object.values(rules).every(v => typeof v === "boolean") && typeof hideSecrets === "boolean" && !Object.keys(rest).length) return {locale,rules,hideSecrets};
  } catch {}
  warn("[guard] "+file+": wrong format, using the defaults / 格式不对，用默认配置。{\"locale\": \"auto\" | \"zh\" | \"en\", \"rules\": {\"NAME\": true | false}, \"hideSecrets\": true | false}\n");
  return fallback;
}
