// Display helpers shared by the browser client and the tests. No DOM access here.

/** "alice is typing…", "alice and bob are typing…", "Several people are typing…" */
export function typingLine(nicks) {
  if (!nicks || nicks.length === 0) return '';
  if (nicks.length === 1) return `${nicks[0]} is typing…`;
  if (nicks.length === 2) return `${nicks[0]} and ${nicks[1]} are typing…`;
  return 'Several people are typing…';
}

// Classic IRC-client colours that stay readable on a white background.
export const NICK_COLORS = ['#00007f', '#009300', '#7f0000', '#9c009c', '#c86400', '#008080', '#0000fc', '#b5006b', '#4f6f00', '#5a3c8c'];

/** The same nickname always gets the same colour (case-insensitive). */
export function nickColor(nick) {
  let h = 0;
  for (const ch of nick.toLowerCase()) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return NICK_COLORS[h % NICK_COLORS.length];
}

const pad = (n) => String(n).padStart(2, '0');

/** "[14:02]" in local time. */
export function timeStamp(ts) {
  const d = new Date(ts);
  return `[${pad(d.getHours())}:${pad(d.getMinutes())}]`;
}

/** Local calendar day key, used to insert "--- Saturday, November 28 ---" separators. */
export function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dayLabel(ts) {
  return new Date(ts).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

/** Text typed into the input: either a slash command or a plain message. */
export function parseInput(raw) {
  const text = raw.trim();
  if (!text) return { kind: 'empty' };
  if (text.startsWith('//')) return { kind: 'say', text: text.slice(1) };
  if (!text.startsWith('/')) return { kind: 'say', text };
  const [cmd, ...rest] = text.slice(1).split(/\s+/);
  const arg = rest.join(' ');
  switch (cmd.toLowerCase()) {
    case 'join':
    case 'j':
      return arg ? { kind: 'join', room: arg } : { kind: 'error', text: 'Usage: /join #room' };
    case 'help':
      return { kind: 'help' };
    default:
      return { kind: 'error', text: `Unknown command: /${cmd}. Type /help for commands.` };
  }
}
