import { createBashToolDefinition, DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { GUIDE, isEdit } from "../lib/advice.js";
import { createLanguage } from "../lib/language.js";
import { createAdvised } from "./advised.mjs";
import { readConfig } from "./config.mjs";
import { createResume } from "./resume.mjs";
import { createGuard } from "./runner.mjs";
import { TEXT } from "./text.mjs";

export default function sleepGuard(pi: ExtensionAPI) {
  const config = readConfig(getAgentDir()), language = createLanguage(config.locale), locale = () => language.of("");
  const guard = createGuard({locale,hideSecrets:config.hideSecrets});
  const resume = createResume(pi,{locale,jobs:() => advised.running(),said:(text:string,ctx:any) => advised.said(text,ctx)});
  const advised = createAdvised(guard,{locale,rules:config.rules,hideSecrets:config.hideSecrets,ended:resume.ended,notice:resume.notice,taken:resume.taken,
    // Kept in the session file, not shown to the model.
    failed:(error:string) => pi.appendEntry("guard-error",{error})});
  for (const [name,handler] of Object.entries(resume.on)) pi.on(name as any, handler as any);
  // A replaced or reloaded session cannot take the results any more.
  pi.on("session_shutdown", () => advised.stopAll());

  // The tool's standing advice is in the language of the first message; what it says later follows the latest one.
  let guide: string | undefined;
  const register = () => {
    if (guide === language.first("")) return;
    guide = language.first("");
    pi.registerTool({
      name: "bash", label: "Bash",
      description: "Run Bash with pipefail and preflight. "+(advised.runsOn ? "Without a timeout, a command still running after 90s (60s without any output) is handed back to you and keeps running; its result comes back by itself." : "Default deadline 60s.")+
        " Most commands need no sample. Only batch jobs and commands of 10 minutes or more require a separate safe sample or dry-run, which must exit 0 first."+
        ` Output beyond the last ${DEFAULT_MAX_LINES} lines or ${formatSize(DEFAULT_MAX_BYTES)} is cut; all of it is then saved to a file named in the result.`,
      promptSnippet: "Run checked Bash commands",
      promptGuidelines: [
        "Avoid credentials in commands and output. Use direct read, write and edit tools when possible. Respect guard denials.",
        GUIDE[guide]
      ],
      executionMode: "sequential",
      parameters: Type.Object({
        command: Type.String(),
        timeout: Type.Optional(Type.Integer({ minimum:1, maximum:86400, description:"Stop the command after this many seconds. Leave out unless it must be stopped" })),
        sample: Type.Optional(Type.String({ description:"Only for batch jobs or 10 minutes and more: a small representative command, at most 30 seconds" }))
      }),
      async execute(id, params, signal, update, ctx) {
        let result: any, silent = true;
        resume.use(ctx);
        // Pi's own bash tool shows the output, cuts it at its limit and saves all of it to a file; only the running is ours.
        const pis = createBashToolDefinition(ctx.cwd, {exposeSessionEnvironment:false, operations:{
          async exec(_command, _cwd, {onData}) {
            result = await advised.run(params, {cwd:ctx.cwd,ctx,signal,output(chunk:string) { silent = false; onData(Buffer.from(chunk)); }});
            return {exitCode:0};
          }
        }});
        const {content, details} = await pis.execute(id, {command:params.command}, signal, update, ctx) as any;
        const text = silent ? "" : content[0].text;
        if (result.code) throw new Error(text + (details?.truncation ? "\n" : "") + result.message);
        return {content:[{type:"text", text:text || "(exit 0)"}], details:{...details, ...(result.running ? {running:result.running} : {exitCode:0})}};
      }
    });
  };
  register();
  const heard = (text: unknown) => { if (typeof text === "string" && !text.startsWith("[guard]")) { language.heard("",text); register(); } };
  // A resumed session: go on in its language.
  pi.on("session_start", (_event, ctx) => {
    for (const entry of ctx.sessionManager.getBranch() as any[]) {
      if (entry.type !== "message" || entry.message?.role !== "user") continue;
      const {content} = entry.message;
      heard(typeof content === "string" ? content : content?.map((c:any) => c.type === "text" ? c.text : "").join("\n"));
    }
  });
  pi.on("input", event => { if (event.source !== "extension") heard(event.text); });

  // A file changed after a failure: the same command again is no longer the same run.
  pi.on("tool_result", (event, ctx) => { if (!event.isError && isEdit(event.toolName,event.input)) advised.edited(ctx); });

  pi.registerCommand("guard-extend", {
    description:TEXT[locale()].extendHelp,
    handler: async (args, ctx) => {
      const ok = guard.extend(Number(args.trim() || 300));
      ctx.ui.notify(ok ? TEXT[locale()].extended : TEXT[locale()].notExtended,ok?"info":"warning");
    }
  });
}
