// Time limit only, Pi: 120 seconds if none is given, otherwise the one given, 600 at most. Pi stops the command itself. No advice.
export default function (pi) {
  pi.on('tool_call', (event) => {
    if (event.toolName !== 'bash') return;
    const t = event.input.timeout;
    event.input.timeout = typeof t === 'number' && t > 0 ? Math.min(t, 600) : 120;
  });
  pi.on('tool_result', (event) => {
    if (event.toolName !== 'bash' || !event.isError) return;
    let hit = false;
    const content = event.content.map((b) => b.type !== 'text' ? b : { ...b, text: b.text.replace(/Command timed out after (\d+(?:\.\d+)?) seconds[^\n]*\s*$/, (_, s) => { hit = true; return `命令超过 ${s} 秒，已停掉。`; }) });
    if (hit) return { content };
  });
}
