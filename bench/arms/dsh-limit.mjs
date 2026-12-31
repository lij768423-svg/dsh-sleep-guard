// Time limit only, DSH. The limit itself is set by the configuration; this only makes the line about it read like the one in Pi. No advice.
export const name = 'bench-limit';
export const inject = ['tools'];
export const say = (s) => `命令超过 ${s} 秒，已停掉。`;
export function apply(ctx) {
  ctx.on('tools/post-execute', async function (exec, result, next) {
    const d = await next();
    if (d.kind !== 'accept' || d.value !== undefined) return d;
    const from = d.content ?? result.content; let hit = false;
    const content = from.map((b) => b.type !== 'text' ? b : { ...b, text: b.text.replace(/\[timed out after (\d+)ms\](?:\n\[killed by signal: \w+\])?\s*$/, (_, ms) => { hit = true; return say(ms / 1000); }) });
    return hit ? { ...d, content } : d;
  });
}
