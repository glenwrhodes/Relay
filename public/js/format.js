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

export const NICK_RULE = 'Use 1–16 letters, digits, _ or -.';
export const ROOM_RULE = 'Use 1–24 lowercase letters, digits or -.';

/** 'Spaces and "!" aren't allowed.' for the characters in `text` that `ok` rejects. */
function disallowedSentence(text, ok) {
  const bad = [...new Set([...text].filter((ch) => !ok.test(ch)))];
  if (!bad.length) return null;
  const names = bad.slice(0, 4).map((ch) => (/\s/.test(ch) ? 'Spaces' : `"${ch}"`));
  const unique = [...new Set(names)];
  const list = unique.length === 1 ? unique[0] : `${unique.slice(0, -1).join(', ')} and ${unique.at(-1)}`;
  const plural = unique.length > 1 || unique[0] === 'Spaces';
  return `${list[0].toUpperCase()}${list.slice(1)} ${plural ? "aren't" : "isn't"} allowed.`;
}

/** What is wrong with a nickname typed in the connect dialog, or null if it's fine. */
export function nickProblem(raw) {
  const nick = String(raw ?? '').trim();
  if (!nick) return `Type a nickname. ${NICK_RULE}`;
  const bad = disallowedSentence(nick, /[A-Za-z0-9_-]/);
  if (bad) return `${bad} ${NICK_RULE}`;
  if ([...nick].length > 16) return `That's too long. ${NICK_RULE}`;
  return null;
}

/** Room name typed by the user ("#Games " → "games"); the problem is null if it's fine. */
export function checkRoom(raw) {
  const name = String(raw ?? '').trim().replace(/^#/, '').toLowerCase();
  if (!name) return { name, problem: `Type a room name. ${ROOM_RULE}` };
  const bad = disallowedSentence(name, /[a-z0-9-]/);
  if (bad) return { name, problem: `${bad} ${ROOM_RULE}` };
  if ([...name].length > 24) return { name, problem: `That's too long. ${ROOM_RULE}` };
  return { name, problem: null };
}
