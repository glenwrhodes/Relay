// Relay browser client: one WebSocket, one room at a time.
import { typingLine, nickColor, timeStamp, dayKey, dayLabel, parseInput, nickProblem, checkRoom } from './format.js';

const TYPING_REFRESH_MS = 2000;
const RECONNECT_STEPS = [1, 2, 4, 8, 10]; // seconds
const NEAR_BOTTOM_PX = 60;

const $ = (id) => document.getElementById(id);
const el = {
  app: $('app'),
  title: $('title-text'),
  btnJoin: $('btn-join'),
  btnAbout: $('btn-about'),
  toolbarNick: $('toolbar-nick'),
  roomList: $('room-list'),
  userList: $('user-list'),
  usersLabel: $('users-label'),
  log: $('log'),
  typing: $('typing'),
  compose: $('compose'),
  composeNick: $('compose-nick'),
  input: $('input'),
  send: $('send'),
  led: $('led'),
  connText: $('conn-text'),
  statusRoom: $('status-room'),
  loginOverlay: $('login-overlay'),
  loginForm: $('login-form'),
  loginNick: $('login-nick'),
  loginError: $('login-error'),
  loginConnect: $('login-connect'),
  joinOverlay: $('join-overlay'),
  joinForm: $('join-form'),
  joinName: $('join-name'),
  joinError: $('join-error'),
  aboutOverlay: $('about-overlay'),
};

const state = {
  ws: null,
  nick: null, // nickname we're using (or trying to use)
  token: sessionToken(),
  welcomed: false, // server accepted our nickname on the current socket
  everWelcomed: false,
  room: null, // room we're in (kept across reconnects)
  rooms: [],
  members: [],
  typing: [],
  oldestId: null,
  newestId: null,
  hasMore: false,
  loadingOlder: false,
  lastDay: null, // day of the newest rendered message
  firstDay: null, // { key, node } of the oldest rendered day separator
  reconnectAttempt: 0,
  reconnectTimer: null,
  typingSent: false,
  typingSentAt: 0,
  pendingJoin: null,
};

// ---------- storage ----------
function sessionToken() {
  let t = sessionStorage.getItem('relay.token');
  if (!t) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    t = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    sessionStorage.setItem('relay.token', t);
  }
  return t;
}
function rememberNick(nick) {
  sessionStorage.setItem('relay.nick', nick);
  localStorage.setItem('relay.nick', nick);
}

// ---------- connection ----------
function connect() {
  clearTimeout(state.reconnectTimer);
  if (state.ws && state.ws.readyState <= WebSocket.OPEN) return;
  setConn('wait', state.everWelcomed ? 'Reconnecting…' : 'Connecting…');
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  state.ws = ws;
  ws.addEventListener('open', () => {
    if (state.nick) sendFrame({ type: 'hello', nick: state.nick, token: state.token });
  });
  ws.addEventListener('message', (e) => {
    let frame;
    try {
      frame = JSON.parse(e.data);
    } catch {
      return;
    }
    handle(frame);
  });
  ws.addEventListener('close', () => {
    if (state.ws !== ws) return;
    state.ws = null;
    const wasWelcomed = state.welcomed;
    state.welcomed = false;
    state.typingSent = false;
    setComposeEnabled(false);
    if (wasWelcomed) {
      sysLine('Disconnected from server.', 'leave');
      state.members = [];
      state.typing = [];
      state.rooms = state.rooms.map((r) => ({ ...r, count: 0 })); // unknown until we're back
      renderRooms();
      renderUsers();
      renderTyping();
    }
    if (state.everWelcomed) scheduleReconnect();
    else {
      setConn('off', 'Offline');
      showLogin('Could not reach the Relay server. Is it running?');
    }
  });
}

function scheduleReconnect() {
  const secs = RECONNECT_STEPS[Math.min(state.reconnectAttempt, RECONNECT_STEPS.length - 1)];
  state.reconnectAttempt++;
  let left = secs;
  const tick = () => {
    setConn('off', `Disconnected — retrying in ${left}s`);
    if (left-- <= 0) return connect();
    state.reconnectTimer = setTimeout(tick, 1000);
  };
  tick();
}

function sendFrame(frame) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
  state.ws.send(JSON.stringify(frame));
  return true;
}

function join(room, afterId = null) {
  state.pendingJoin = room;
  sendFrame(afterId != null ? { type: 'join', room, afterId } : { type: 'join', room });
}

// ---------- incoming frames ----------
function handle(f) {
  switch (f.type) {
    case 'welcome': {
      state.welcomed = true;
      state.nick = f.nick;
      state.reconnectAttempt = 0;
      rememberNick(f.nick);
      hide(el.loginOverlay);
      setConn('on', 'Connected');
      el.toolbarNick.replaceChildren('Signed in as ', strong(f.nick));
      el.composeNick.textContent = `<${f.nick}>`;
      el.btnJoin.disabled = false;
      state.rooms = f.rooms;
      renderRooms();
      const reconnecting = state.everWelcomed && state.room;
      state.everWelcomed = true;
      const target = state.room || roomFromHash() || 'lobby';
      join(target, reconnecting ? state.newestId ?? 0 : null);
      break;
    }
    case 'joined':
      onJoined(f);
      break;
    case 'message':
      if (f.message.room !== state.room) break;
      appendMessage(f.message);
      break;
    case 'older':
      if (f.room === state.room) prependOlder(f.messages, f.hasMore);
      break;
    case 'presence':
      if (f.room !== state.room) break;
      state.members = f.members;
      renderUsers();
      if (f.event.kind === 'join') sysLine(`${f.event.nick} has joined #${f.room}`, 'join');
      else if (f.event.kind === 'leave') sysLine(`${f.event.nick} has left #${f.room}`, 'leave');
      else sysLine(`${f.event.nick} has quit`, 'leave');
      break;
    case 'typing':
      if (f.room !== state.room) break;
      state.typing = f.nicks.filter((n) => n !== state.nick);
      renderTyping();
      renderUsers();
      break;
    case 'rooms':
      state.rooms = f.rooms;
      renderRooms();
      break;
    case 'error':
      onError(f);
      break;
  }
}

function onJoined(f) {
  const switched = f.room !== state.room;
  state.pendingJoin = null;
  state.room = f.room;
  state.members = f.members;
  state.typing = f.typing.filter((n) => n !== state.nick);
  if (location.hash !== `#${f.room}`) history.replaceState(null, '', `#${f.room}`);

  if (f.mode === 'catchup' && !switched) {
    for (const m of f.history) appendMessage(m, { scroll: false });
    sysLine(
      f.history.length ? `Reconnected. ${f.history.length} new message${f.history.length > 1 ? 's' : ''} while you were away.` : 'Reconnected.',
      'info'
    );
  } else {
    resetLog();
    state.hasMore = f.hasMore;
    renderEdge();
    for (const m of f.history) appendMessage(m, { scroll: false });
    sysLine(`Now talking in #${f.room}`, 'info');
  }
  scrollToBottom();
  setComposeEnabled(true);
  renderRooms();
  renderUsers();
  renderTyping();
  renderTitle();
  el.input.focus();
}

function onError(f) {
  if (!state.welcomed && ['nick_taken', 'bad_nick', 'no_nick'].includes(f.code)) {
    setConn('wait', 'Waiting for a nickname');
    showLogin(f.message);
    return;
  }
  if (state.pendingJoin && ['bad_room', 'too_many_rooms'].includes(f.code)) {
    state.pendingJoin = null;
    if (!el.joinOverlay.hidden) {
      el.joinError.textContent = f.message;
      return;
    }
  }
  sysLine(f.message, 'err');
}

// ---------- rendering: log ----------
function nearBottom() {
  return el.log.scrollHeight - el.log.scrollTop - el.log.clientHeight < NEAR_BOTTOM_PX;
}
function scrollToBottom() {
  el.log.scrollTop = el.log.scrollHeight;
}

function resetLog() {
  el.log.replaceChildren();
  state.oldestId = null;
  state.newestId = null;
  state.lastDay = null;
  state.firstDay = null;
  state.loadingOlder = false;
}

function strong(text) {
  const b = document.createElement('strong');
  b.textContent = text;
  return b;
}

function line(cls) {
  const div = document.createElement('div');
  div.className = `line ${cls}`;
  return div;
}

function dayLine(ts) {
  const div = line('day');
  div.textContent = `--- ${dayLabel(ts)} ---`;
  return div;
}

function messageLine(m) {
  const div = line(m.nick === state.nick ? 'msg mine' : 'msg');
  div.dataset.id = m.id;
  const ts = document.createElement('span');
  ts.className = 'ts';
  ts.textContent = timeStamp(m.ts);
  ts.title = new Date(m.ts).toLocaleString();
  const nick = document.createElement('span');
  nick.className = 'nick';
  nick.style.color = nickColor(m.nick);
  nick.textContent = `<${m.nick}>`;
  const text = document.createElement('span');
  text.className = 'text';
  text.textContent = m.text;
  div.append(ts, ' ', nick, ' ', text);
  return div;
}

function appendMessage(m, { scroll = true } = {}) {
  if (state.newestId != null && m.id <= state.newestId) return; // already shown
  const stick = nearBottom() || m.nick === state.nick;
  const key = dayKey(m.ts);
  if (key !== state.lastDay) {
    const sep = dayLine(m.ts);
    el.log.append(sep);
    if (!state.firstDay) state.firstDay = { key, node: sep };
    state.lastDay = key;
  }
  el.log.append(messageLine(m));
  state.newestId = m.id;
  if (state.oldestId == null) state.oldestId = m.id;
  if (scroll && stick) scrollToBottom();
}

function sysLine(text, kind = 'join') {
  const stick = nearBottom();
  const div = line(`sys ${kind}`);
  const ts = document.createElement('span');
  ts.className = 'ts';
  ts.textContent = timeStamp(Date.now());
  div.append(ts, ` *** ${text}`);
  el.log.append(div);
  if (stick) scrollToBottom();
}

/** The line at the very top: either "load older" or "beginning of #room". */
function renderEdge() {
  let edge = el.log.querySelector('.line.edge');
  if (!edge) {
    edge = line('edge');
    el.log.prepend(edge);
  }
  if (state.hasMore) {
    edge.textContent = state.loadingOlder ? '— loading older messages… —' : '— scroll up for older messages —';
    edge.style.cursor = 'pointer';
    edge.onclick = requestOlder;
  } else {
    edge.textContent = `— beginning of #${state.room} —`;
    edge.style.cursor = '';
    edge.onclick = null;
  }
}

function requestOlder() {
  if (!state.hasMore || state.loadingOlder || state.oldestId == null) return;
  state.loadingOlder = true;
  renderEdge();
  sendFrame({ type: 'history', beforeId: state.oldestId });
}

function prependOlder(messages, hasMore) {
  state.loadingOlder = false;
  state.hasMore = hasMore;
  if (messages.length) {
    const frag = document.createDocumentFragment();
    let day = null;
    let first = null;
    for (const m of messages) {
      const key = dayKey(m.ts);
      if (key !== day) {
        const sep = dayLine(m.ts);
        frag.append(sep);
        if (!first) first = { key, node: sep };
        day = key;
      }
      frag.append(messageLine(m));
    }
    // The old top-of-log day separator is redundant if the batch ends on the same day.
    if (state.firstDay && state.firstDay.key === day) state.firstDay.node.remove();
    state.firstDay = first;
    state.oldestId = messages[0].id;

    const edge = el.log.querySelector('.line.edge');
    const before = el.log.scrollHeight;
    edge.after(frag);
    el.log.scrollTop += el.log.scrollHeight - before; // keep the view where it was
  }
  renderEdge();
}

// ---------- rendering: chrome ----------
function renderRooms() {
  const items = state.rooms.map((r) => {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.dataset.room = r.name;
    li.className = r.name === state.room ? 'active' : '';
    li.setAttribute('aria-selected', String(r.name === state.room));
    const name = document.createElement('span');
    name.textContent = `#${r.name}`;
    const count = document.createElement('span');
    count.className = 'count';
    count.textContent = r.count ? String(r.count) : '';
    li.append(name, count);
    return li;
  });
  el.roomList.replaceChildren(...items);
}

function renderUsers() {
  const items = state.members.map((nick) => {
    const li = document.createElement('li');
    li.textContent = nick;
    li.style.color = nickColor(nick);
    if (nick === state.nick) li.classList.add('me');
    if (state.typing.includes(nick)) li.classList.add('is-typing');
    return li;
  });
  el.userList.replaceChildren(...items);
  el.usersLabel.textContent = state.members.length ? `Users (${state.members.length})` : 'Users';
  if (state.room) {
    const n = state.members.length;
    el.statusRoom.textContent = state.welcomed ? `#${state.room} — ${n} user${n === 1 ? '' : 's'} here` : `#${state.room}`;
  }
}

function renderTyping() {
  const text = typingLine(state.typing);
  el.typing.textContent = text;
  el.typing.classList.toggle('on', Boolean(text));
}

function renderTitle() {
  const t = state.room ? `Relay — #${state.room}` : 'Relay';
  el.title.textContent = state.welcomed && state.nick ? `${t} [${state.nick}]` : t;
  document.title = state.room ? `#${state.room} — Relay` : 'Relay';
}

function setConn(kind, text) {
  el.led.className = `led ${kind}`;
  el.connText.textContent = text;
  el.app.classList.toggle('offline', kind !== 'on');
  if (kind !== 'on') renderTitle();
}

function setComposeEnabled(on) {
  el.input.disabled = !on;
  el.send.disabled = !on;
  el.input.placeholder = on ? `Message #${state.room}` : 'Not connected';
}

// ---------- typing ----------
function onInputChanged() {
  const hasText = el.input.value.trim().length > 0 && !el.input.value.startsWith('/');
  const now = Date.now();
  if (hasText && (!state.typingSent || now - state.typingSentAt > TYPING_REFRESH_MS)) {
    if (sendFrame({ type: 'typing', active: true })) {
      state.typingSent = true;
      state.typingSentAt = now;
    }
  } else if (!hasText && state.typingSent) {
    sendFrame({ type: 'typing', active: false });
    state.typingSent = false;
  }
}

// ---------- dialogs ----------
function show(overlay) {
  overlay.hidden = false;
}
function hide(overlay) {
  overlay.hidden = true;
}

function showLogin(error = '') {
  show(el.loginOverlay);
  showLoginError(error);
  el.loginConnect.disabled = false;
  el.loginNick.value = el.loginNick.value || state.nick || localStorage.getItem('relay.nick') || '';
  el.loginNick.focus();
  el.loginNick.select();
}
function showLoginError(text) {
  el.loginError.textContent = text;
  el.loginConnect.disabled = false;
}

function roomFromHash() {
  const name = decodeURIComponent(location.hash.slice(1)).toLowerCase();
  return /^[a-z0-9-]{1,24}$/.test(name) ? name : null;
}

// ---------- events ----------
el.loginForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const nick = el.loginNick.value.trim();
  const problem = nickProblem(nick);
  if (problem) {
    showLoginError(problem);
    el.loginNick.focus();
    return;
  }
  state.nick = nick;
  showLoginError('');
  el.loginConnect.disabled = true;
  if (state.ws && state.ws.readyState === WebSocket.OPEN) sendFrame({ type: 'hello', nick, token: state.token });
  else connect();
});

el.compose.addEventListener('submit', (e) => {
  e.preventDefault();
  const cmd = parseInput(el.input.value);
  switch (cmd.kind) {
    case 'empty':
      return;
    case 'say':
      if (!sendFrame({ type: 'say', text: cmd.text })) {
        sysLine('Not connected. Your message was not sent.', 'err');
        return;
      }
      state.typingSent = false; // the server clears typing when a message arrives
      break;
    case 'join':
      join(cmd.room.replace(/^#/, '').toLowerCase());
      break;
    case 'help':
      sysLine('Commands: /join #room — switch to (or create) a room. Start a message with // to send a literal /.', 'info');
      break;
    case 'error':
      sysLine(cmd.text, 'err');
      return;
  }
  el.input.value = '';
});

el.input.addEventListener('input', onInputChanged);

// An error describes what was submitted; once the field changes it no longer applies.
el.loginNick.addEventListener('input', () => (el.loginError.textContent = ''));
el.joinName.addEventListener('input', () => (el.joinError.textContent = ''));

el.roomList.addEventListener('click', (e) => {
  const li = e.target.closest('li[data-room]');
  if (li && state.welcomed && li.dataset.room !== state.room) join(li.dataset.room);
});

el.log.addEventListener('scroll', () => {
  if (el.log.scrollTop < 40) requestOlder();
});

el.btnJoin.addEventListener('click', () => {
  el.joinName.value = '';
  el.joinError.textContent = '';
  show(el.joinOverlay);
  el.joinName.focus();
});
el.joinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const { name, problem } = checkRoom(el.joinName.value);
  if (problem) {
    el.joinError.textContent = problem;
    el.joinName.focus();
    return;
  }
  hide(el.joinOverlay);
  join(name);
});

el.btnAbout.addEventListener('click', () => {
  show(el.aboutOverlay);
  el.aboutOverlay.querySelector('.btn.default').focus();
});

for (const overlay of [el.joinOverlay, el.aboutOverlay]) {
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-close]')) {
      hide(overlay);
      if (!el.input.disabled) el.input.focus();
    }
  });
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  for (const overlay of [el.joinOverlay, el.aboutOverlay]) if (!overlay.hidden) hide(overlay);
  if (!el.input.disabled) el.input.focus();
});

window.addEventListener('hashchange', () => {
  const room = roomFromHash();
  if (room && state.welcomed && room !== state.room) join(room);
});

// ---------- start ----------
renderTitle();
const params = new URLSearchParams(location.search);
const autoNick = params.get('nick') || sessionStorage.getItem('relay.nick');
if (autoNick && !nickProblem(autoNick)) {
  state.nick = autoNick;
  el.loginNick.value = autoNick;
  hide(el.loginOverlay); // shown again only if the nickname is refused or the server is down
  connect();
} else {
  showLogin();
}
