// End-to-end check in two headless browsers: login, presence, typing, messages,
// room switching, history paging and reconnect. Saves screenshots to a temp folder.
//   npm run check:browser
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { seed } from './seed.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-check-'));
const DB_FILE = path.join(OUT, 'relay.db');

let server = null;
let serverPort = null;
let browser = null;
let step = 0;
const ok = (msg) => console.log(`  ✓ ${String(++step).padStart(2)}. ${msg}`);

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function startServer(port) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(port), RELAY_DB: DB_FILE },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    const timer = setTimeout(() => reject(new Error(`server did not start:\n${out}`)), 10000);
    child.stdout.on('data', (d) => {
      out += d;
      if (out.includes('Relay is running')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.stderr.on('data', (d) => (out += d));
    child.once('exit', (code) => reject(new Error(`server exited (${code}):\n${out}`)));
  });
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) return resolve();
    child.removeAllListeners('exit');
    child.once('exit', () => resolve());
    child.kill();
  });
}

function portIsFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

/** Playwright's own Chromium if present, otherwise the newest one already on this machine. */
function chromiumPath() {
  if (process.env.RELAY_CHROMIUM) return process.env.RELAY_CHROMIUM;
  const own = chromium.executablePath();
  if (fs.existsSync(own)) return undefined;
  const base = path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright');
  const candidates = fs.existsSync(base)
    ? fs
        .readdirSync(base)
        .filter((d) => /^chromium_headless_shell-\d+$/.test(d))
        .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
        .map((d) => path.join(base, d, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'))
        .filter((p) => fs.existsSync(p))
    : [];
  if (!candidates.length) throw new Error('No Chromium found. Run: npx playwright install chromium');
  return candidates[0];
}

const logText = (page) => page.locator('#log').innerText();
const waitLog = (page, text, timeout = 5000) =>
  page.locator('#log .line', { hasText: text }).first().waitFor({ timeout });
const typingText = (page) => page.locator('#typing').innerText();
const users = (page) => page.locator('#user-list li').allInnerTexts();

async function expectTyping(page, expected, timeout = 4000) {
  await page.waitForFunction((t) => document.getElementById('typing').textContent === t, expected, { timeout });
}

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

async function main() {
  // Seed a throwaway database.
  const db = openDb(DB_FILE);
  seed(db);
  db.close();

  const port = await freePort();
  serverPort = port;
  const base = `http://127.0.0.1:${port}`;
  server = await startServer(port);
  console.log(`Server on ${base}, database ${DB_FILE}`);

  browser = await chromium.launch({ headless: true, executablePath: chromiumPath() });
  const errors = [];
  let expectOutage = false;
  const watch = (page, who) => {
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      if (expectOutage && /WebSocket|ERR_CONNECTION_REFUSED/.test(m.text())) return;
      errors.push(`${who}: ${m.text()}`);
    });
  };

  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const kate = await ctxA.newPage();
  const tom = await ctxB.newPage();
  watch(kate, 'kate');
  watch(tom, 'tom');

  // 1. kate arrives with a remembered nickname and sees the seeded history.
  await kate.goto(`${base}/?nick=kate`);
  await waitLog(kate, 'Now talking in #lobby');
  const lobbyLog = await logText(kate);
  assert(lobbyLog.includes("there's a kettle in the kitchen on 2"), 'seeded lobby history shown');
  assert(lobbyLog.includes('beginning of #lobby'), 'top-of-history marker shown');
  assert((await kate.locator('#log .line.day').count()) >= 1, 'day separator shown');
  assert((await kate.locator('#login-overlay').isHidden()), 'no login dialog with remembered nick');
  await kate.screenshot({ path: path.join(OUT, '01-kate-lobby-history-1280.png') });
  ok('kate auto-connects, lands in #lobby and sees seeded history with day separators');

  // 2. tom uses the connect dialog; a taken nickname is refused first.
  await tom.goto(base);
  await tom.locator('#login-nick').waitFor();
  await tom.screenshot({ path: path.join(OUT, '02-connect-dialog-1280.png') });
  await tom.fill('#login-nick', 'Kate');
  await tom.click('#login-connect');
  await tom.locator('#login-error', { hasText: 'already in use' }).waitFor();
  assert((await tom.textContent('#conn-text')) === 'Waiting for a nickname', 'status bar explains the wait');
  ok('connect dialog refuses a nickname already in use (case-insensitive)');

  // An invalid name submitted with Enter replaces the old error with the rule.
  const loginError = () => tom.textContent('#login-error');
  await tom.fill('#login-nick', 'bad name!');
  await tom.press('#login-nick', 'Enter');
  await tom.waitForFunction(() => document.getElementById('login-error').textContent.includes('allowed'));
  const badNameError = await loginError();
  assert(
    badNameError === `Spaces and "!" aren't allowed. Use 1–16 letters, digits, _ or -.`,
    `rule shown for "bad name!" (got ${JSON.stringify(badNameError)})`
  );
  assert(!(await tom.locator('#login-overlay').isHidden()), 'dialog stays open');
  await tom.screenshot({ path: path.join(OUT, '02b-connect-dialog-bad-name-1280.png') });
  await tom.press('#login-nick', 'Backspace');
  assert((await loginError()) === '', 'error clears as soon as the name is edited');
  await tom.fill('#login-nick', '');
  await tom.press('#login-nick', 'Enter');
  assert((await loginError()).startsWith('Type a nickname. Use 1–16'), 'empty name explains the rule');
  ok('an invalid nickname shows the rule in place of the stale error, and edits clear it');

  await tom.fill('#login-nick', 'tom');
  await tom.click('#login-connect');
  await waitLog(tom, 'Now talking in #lobby');
  ok('tom connects through the dialog');

  // 3. Presence.
  await waitLog(kate, 'tom has joined #lobby');
  await kate.waitForFunction(() => document.getElementById('user-list').children.length === 2);
  assert(JSON.stringify(await users(kate)) === JSON.stringify(['kate', 'tom']), 'kate sees both users');
  assert(JSON.stringify(await users(tom)) === JSON.stringify(['kate', 'tom']), 'tom sees both users');
  await kate.locator('#room-list li[data-room="lobby"] .count', { hasText: '2' }).waitFor();
  ok('presence: join line, user lists and room count update in both windows');

  // 4. Typing indicator.
  await tom.click('#input');
  await tom.keyboard.type('did anyone fix the coffee machine', { delay: 45 });
  await expectTyping(kate, 'tom is typing…');
  assert((await typingText(tom)) === '', 'tom does not see himself typing');
  await kate.screenshot({ path: path.join(OUT, '03-kate-sees-tom-typing-1280.png') });
  ok('kate sees "tom is typing…" while tom types; tom does not see himself');

  // 5. Sending clears the indicator and delivers to both.
  await tom.keyboard.press('Enter');
  await waitLog(kate, 'did anyone fix the coffee machine');
  await waitLog(tom, 'did anyone fix the coffee machine');
  await expectTyping(kate, '');
  assert((await tom.inputValue('#input')) === '', 'input cleared after send');
  ok('message delivered to both windows and the typing indicator clears on send');

  await kate.click('#input');
  await kate.keyboard.type('not yet, the kettle is still winning', { delay: 30 });
  await expectTyping(tom, 'kate is typing…');
  await kate.keyboard.press('Enter');
  await waitLog(tom, 'the kettle is still winning');
  ok('reply goes the other way too');

  // 6. Clearing the input stops typing at once; idle typing expires.
  await tom.keyboard.type('hmm', { delay: 40 });
  await expectTyping(kate, 'tom is typing…');
  await tom.fill('#input', '');
  await tom.dispatchEvent('#input', 'input');
  await expectTyping(kate, '', 1500);
  ok('clearing the input removes the typing indicator straight away');

  await tom.keyboard.type('ok so', { delay: 40 });
  await expectTyping(kate, 'tom is typing…');
  const t0 = Date.now();
  await expectTyping(kate, '', 9000);
  const idle = Date.now() - t0;
  assert(idle > 2500, `typing did not vanish too early (${idle}ms)`);
  ok(`an idle typist's indicator expires on its own (${(idle / 1000).toFixed(1)}s after the last keystroke)`);
  await tom.fill('#input', '');

  // 7. Switch rooms: one room at a time.
  await kate.click('#room-list li[data-room="retro"]');
  await waitLog(kate, 'Now talking in #retro');
  assert((await logText(kate)).includes('labelled "summer"'), 'retro history shown');
  assert(!(await logText(kate)).includes('coffee machine'), 'lobby lines cleared from the log');
  await waitLog(tom, 'kate has left #lobby');
  await tom.waitForFunction(() => document.getElementById('user-list').children.length === 1);
  await tom.locator('#room-list li[data-room="retro"] .count', { hasText: '1' }).waitFor();
  assert((await kate.locator('#room-list li.active').innerText()).includes('#retro'), 'active room highlighted');
  assert((await kate.title()).includes('#retro'), 'window title shows room');
  ok('kate switches to #retro: her log swaps, tom sees her leave, counts update');

  // 8. Messages stay in their room.
  await tom.fill('#input', 'just me in here now');
  await tom.keyboard.press('Enter');
  await waitLog(tom, 'just me in here now');
  await kate.waitForTimeout(400);
  assert(!(await logText(kate)).includes('just me in here now'), 'no cross-room leak');
  ok('messages in #lobby do not reach #retro');

  // 9. Create a room with /join.
  await tom.fill('#input', '/join #book-club');
  await tom.keyboard.press('Enter');
  await waitLog(tom, 'Now talking in #book-club');
  await kate.locator('#room-list li[data-room="book-club"]').waitFor();
  ok('/join #book-club creates a room and it appears in kate\'s room list');

  // Join Room dialog: an invalid name explains the rule; editing clears it.
  await kate.click('#btn-join');
  await kate.fill('#join-name', 'board games');
  await kate.press('#join-name', 'Enter');
  const joinError = await kate.textContent('#join-error');
  assert(
    joinError === "Spaces aren't allowed. Use 1–24 lowercase letters, digits or -.",
    `room rule shown (got ${JSON.stringify(joinError)})`
  );
  await kate.press('#join-name', 'Backspace');
  assert((await kate.textContent('#join-error')) === '', 'room error clears on edit');
  await kate.keyboard.press('Escape');
  assert(await kate.locator('#join-overlay').isHidden(), 'join dialog closes with Escape');
  assert((await logText(kate)).includes('Now talking in #retro'), 'still in #retro');
  ok('Join Room dialog explains a bad room name and clears the error on edit');

  // 10. History paging in a long room.
  const db2 = openDb(DB_FILE);
  const start = Date.now() - 40 * 60 * 1000;
  for (let i = 1; i <= 70; i++) db2.addMessage('random', 'lena', `note ${i}`, start + i * 20000);
  db2.close();
  await tom.click('#room-list li[data-room="random"]');
  await waitLog(tom, 'Now talking in #random');
  assert((await logText(tom)).includes('scroll up for older messages'), 'shows there is more');
  assert(!(await logText(tom)).includes('note 20\n'), 'older notes not loaded yet');
  await tom.locator('#log').evaluate((el) => (el.scrollTop = 0));
  await waitLog(tom, 'beginning of #random');
  const randomLog = await logText(tom);
  assert(randomLog.includes('anyone watched anything good lately?'), 'oldest seeded message loaded');
  const notes = randomLog.match(/note \d+/g);
  assert(notes.length === 70 && new Set(notes).size === 70, `all 70 notes once each (got ${notes.length})`);
  ok('scrolling to the top pages in older history with no gaps or repeats');

  // 11. Reconnect after a server restart, catching up on missed messages.
  await tom.click('#room-list li[data-room="lobby"]');
  await waitLog(tom, 'Now talking in #lobby');
  expectOutage = true;
  await stopServer(server);
  await kate.locator('#conn-text', { hasText: 'retrying' }).waitFor({ timeout: 5000 });
  await waitLog(kate, 'Disconnected from server.');
  assert(await kate.isDisabled('#input'), 'input disabled while offline');
  await kate.screenshot({ path: path.join(OUT, '04-kate-disconnected-1280.png') });
  const db3 = openDb(DB_FILE);
  db3.addMessage('retro', 'jordan', 'you still there?', Date.now());
  db3.close();
  server = await startServer(port);
  await waitLog(kate, 'Reconnected. 1 new message', 15000);
  await waitLog(tom, 'Reconnected', 15000);
  expectOutage = false;
  assert((await logText(kate)).includes('you still there?'), 'missed message shown');
  await kate.locator('#conn-text', { hasText: 'Connected' }).waitFor();
  assert(!(await kate.isDisabled('#input')), 'input enabled again');
  ok('after a server restart both windows reconnect by themselves and kate gets the missed message');

  // 12. Plain text only.
  await tom.fill('#input', '<b>bold?</b> <img src=x onerror=alert(1)>');
  await tom.keyboard.press('Enter');
  await waitLog(tom, '<b>bold?</b>');
  assert((await tom.locator('#log b, #log img').count()) === 0, 'no HTML injected');
  ok('message text is shown as plain text, never HTML');

  // 13. Screenshots for the look: conversation at 1920x1080, About box.
  await kate.click('#room-list li[data-room="lobby"]');
  await waitLog(kate, 'Now talking in #lobby');
  await kate.setViewportSize({ width: 1920, height: 1080 });
  await tom.click('#input');
  await tom.keyboard.type('anyway, lunch at 12?', { delay: 30 });
  await expectTyping(kate, 'tom is typing…');
  await kate.screenshot({ path: path.join(OUT, '05-kate-lobby-1920.png') });
  await tom.keyboard.press('Enter');
  await kate.click('#btn-about');
  await kate.locator('#about-overlay').waitFor();
  assert((await kate.locator('#about-overlay').innerText()).includes('© 2026 Tiny Moosh Games Inc.'), 'copyright in About');
  await kate.screenshot({ path: path.join(OUT, '06-about-1920.png') });
  await kate.keyboard.press('Escape');
  assert(await kate.locator('#about-overlay').isHidden(), 'Escape closes the dialog');
  await tom.screenshot({ path: path.join(OUT, '07-tom-lobby-1280.png') });
  ok('screenshots saved; About box shows the copyright and closes with Escape');

  assert(errors.length === 0, `no page errors, got:\n${errors.join('\n')}`);
  ok('no JavaScript errors in either window');
}

let failed = false;
try {
  await main();
  console.log(`\nAll browser checks passed. Screenshots: ${OUT}`);
} catch (err) {
  failed = true;
  console.error(`\n✗ Browser check failed after step ${step}:\n${err.stack || err}`);
  console.error(`Screenshots so far: ${OUT}`);
} finally {
  await browser?.close().catch(() => {});
  await stopServer(server);
  if (serverPort) {
    const free = await portIsFree(serverPort);
    console.log(free ? `Server stopped; port ${serverPort} is free.` : `WARNING: port ${serverPort} is still in use.`);
    if (!free) failed = true;
  }
}
process.exit(failed ? 1 : 0);
