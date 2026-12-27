// Family Showdown: local game server. No npm install needed, just: node server.js
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PUBLIC = path.join(__dirname, 'public');
const PACKS = path.join(__dirname, 'questions');
// In Docker, DATA_DIR is a volume: the saved game and any extra question packs live there.
const DATA = process.env.DATA_DIR || '';
const SAVE = path.join(DATA || __dirname, 'saved-game.json');
const MY_PACKS = DATA && path.join(DATA, 'questions');
const PUBLIC_URL = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
let port = Number(process.env.PORT) || 3333;

// ---------- Questions ----------
// Each .txt file in /questions is a pack. First line "# Pack title".
// Then one question per line: Question? | Answer 40 | Answer 25 | ...
// A pack in DATA_DIR/questions with the same file name replaces the built-in one.
function loadPacks() {
  const files = new Map();
  for (const dir of [PACKS, MY_PACKS]) {
    if (!dir) continue;
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const f of names) if (f.endsWith('.txt') && !f.startsWith('.')) files.set(f, path.join(dir, f));
  }
  return [...files.keys()].sort().map(file => {
    const lines = fs.readFileSync(files.get(file), 'utf8').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const head = lines.find(l => l.startsWith('#'));
    const questions = lines.filter(l => !l.startsWith('#')).map(l => {
      const [q, ...rest] = l.split('|').map(s => s.trim());
      const answers = rest.map(r => r.match(/^(.*\S)\s+(\d+)$/)).filter(Boolean)
        .map(m => ({ text: m[1], points: Number(m[2]) })).slice(0, 8);
      return { q, answers };
    }).filter(x => x.q && x.answers.length);
    return { id: file.replace(/\.txt$/, ''), title: head ? head.replace(/^#+\s*/, '') : file, questions };
  });
}

// ---------- Game state ----------
const freshRound = () => ({
  phase: 'lobby',      // lobby, ready, faceoff, play, steal, over, winner
  pack: null, packTitle: '', question: null, showQuestion: false,
  revealed: [], strikes: 0, bank: 0, mult: 1,
  armed: false, buzz: null, control: null, stealResult: null, awarded: null,
});
let game = {
  teams: [{ name: 'Naughty', score: 0 }, { name: 'Nice', score: 0 }],
  played: [], ...freshRound(),
};
try { game = { ...game, ...JSON.parse(fs.readFileSync(SAVE, 'utf8')), armed: false }; } catch { /* first run */ }

const history = [];
const streams = new Set();     // { res, role, origin }
const buzzers = new Map();     // id -> { team, name, open }

const lanAddresses = () => {
  const found = [];
  for (const [name, list] of Object.entries(os.networkInterfaces()))
    for (const a of list || [])
      if ((a.family === 'IPv4' || a.family === 4) && !a.internal && !a.address.startsWith('169.254')) found.push({ name, ip: a.address });
  const rank = x => (x.name === 'en0' ? 0 : x.name.startsWith('en') ? 1 : x.name.startsWith('bridge') ? 2 : 3);
  return found.sort((a, b) => rank(a) - rank(b)).map(x => x.ip);
};

// What the TV and the phones see: hidden answers are never sent to them.
function publicState() {
  const g = game;
  return {
    phase: g.phase, teams: g.teams, packTitle: g.packTitle, mult: g.mult, strikes: g.strikes,
    bank: g.bank * g.mult, armed: g.armed, buzz: g.buzz, control: g.control, awarded: g.awarded,
    question: g.showQuestion && g.question ? g.question.q : null,
    answers: g.question ? g.question.answers.map((a, i) => (g.revealed.includes(i) ? a : null)) : [],
    buzzers: [0, 1].map(t => [...buzzers.values()].filter(b => b.open > 0 && b.team === t).map(b => b.name)),
  };
}
const hostState = () => ({
  ...publicState(), full: game.question, revealed: game.revealed, played: game.played, pack: game.pack,
  stealResult: game.stealResult, canUndo: history.length > 0,
});

// The address in the QR code. A screen opened over the network already used an address that works,
// so repeat it (inside Docker our own IP is useless to phones). On localhost, look up the Wi-Fi IP.
function joinInfo(origin) {
  if (PUBLIC_URL) return { joinUrl: PUBLIC_URL, otherUrls: [] };
  if (origin) return { joinUrl: origin, otherUrls: [] };
  const urls = lanAddresses().map(ip => `http://${ip}:${port}`);
  return { joinUrl: urls[0] || `http://localhost:${port}`, otherUrls: urls.slice(1) };
}
function originOf(req) {
  const host = req.headers.host || '';
  if (!host || /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host)) return '';
  return `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${host}`;
}

const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
function push() {
  const pub = publicState(), full = hostState();
  for (const s of streams) send(s.res, 'state', { ...(s.role === 'host' ? full : pub), ...joinInfo(s.origin) });
}
const fx = (type, extra = {}) => { for (const s of streams) send(s.res, 'fx', { type, ...extra }); };
const save = () => fs.writeFile(SAVE, JSON.stringify(game), e => { if (e) console.error(`Could not save the game: ${e.message}`); });
setInterval(() => { for (const s of streams) send(s.res, 'ping', {}); }, 4000);

const other = t => 1 - t;
const isTeam = t => t === 0 || t === 1;

function takeBuzz(team, name) {
  if (!game.armed || game.buzz) return false;
  game.armed = false;
  game.buzz = { team, name: name || '' };
  fx('buzz', { team });
  save(); push();
  return true;
}

const actions = {
  load({ pack, index }) {
    const p = loadPacks().find(x => x.id === pack);
    const question = p && p.questions[index];
    if (!question) return false;
    const { teams, played, mult } = game;
    game = { teams, played: [...new Set([...played, `${pack}:${question.q}`])], ...freshRound(), mult, phase: 'ready', pack, packTitle: p.title, question };
  },
  open() {
    if (!game.question || !['ready', 'faceoff'].includes(game.phase)) return false;
    Object.assign(game, { phase: 'faceoff', showQuestion: true, armed: true, buzz: null });
    fx('open');
  },
  play({ team }) {
    if (!isTeam(team) || !game.question || game.phase === 'over') return false;
    Object.assign(game, { phase: 'play', showQuestion: true, control: team, armed: false, strikes: 0, stealResult: null });
  },
  reveal({ index }) {
    if (!game.question || !game.question.answers[index] || game.revealed.includes(index)) return false;
    game.revealed.push(index);
    const counts = ['ready', 'faceoff', 'play'].includes(game.phase) || (game.phase === 'steal' && !game.stealResult);
    if (counts) game.bank += game.question.answers[index].points;
    if (game.phase === 'steal' && !game.stealResult) game.stealResult = 'hit';
    fx('reveal', { index, top: index === 0 });
  },
  revealAll() {
    if (!game.question) return false;
    game.revealed = game.question.answers.map((_, i) => i);
    fx('reveal', {});
  },
  strike() {
    if (game.phase === 'play') {
      game.strikes = Math.min(3, game.strikes + 1);
      fx('strike', { count: game.strikes });
      if (game.strikes === 3) game.phase = 'steal';
    } else if (game.phase === 'steal') {
      if (game.stealResult) return false;
      game.stealResult = 'miss';
      fx('strike', { count: 1 });
    } else if (game.phase === 'faceoff') {
      // A face-off miss is not a counted strike: the other team gets a try.
      if (game.buzz) game.buzz = { team: other(game.buzz.team), name: '' };
      fx('strike', { count: 1 });
    } else return false;
  },
  award({ team }) {
    if (!isTeam(team) || !game.question || game.phase === 'over') return false;
    const points = game.bank * game.mult;
    game.teams[team].score += points;
    Object.assign(game, { phase: 'over', awarded: { team, points }, armed: false });
    fx('award', { team });
  },
  mult({ value }) { if (![1, 2, 3].includes(value) || game.phase === 'over') return false; game.mult = value; },
  name({ team, name }) { if (!isTeam(team)) return false; game.teams[team].name = String(name).trim().slice(0, 18) || `Team ${team + 1}`; },
  score({ team, delta }) { if (!isTeam(team) || !Number.isFinite(delta)) return false; game.teams[team].score = Math.max(0, game.teams[team].score + delta); },
  lobby() { game = { teams: game.teams, played: game.played, ...freshRound() }; },
  winner() {
    game.phase = 'winner'; game.armed = false;
    fx('winner');
  },
  newGame() { game = { teams: game.teams.map(t => ({ name: t.name, score: 0 })), played: game.played, ...freshRound() }; },
  clearPlayed() { game.played = []; },
};

function act(body) {
  if (body.type === 'buzz') return isTeam(body.team) && takeBuzz(body.team, '');
  if (body.type === 'undo') {
    if (!history.length) return false;
    game = { ...JSON.parse(history.pop()), armed: false };
  } else {
    if (!Object.prototype.hasOwnProperty.call(actions, body.type)) return false;
    const before = JSON.stringify(game);
    if (actions[body.type](body) === false) return false;
    history.push(before);
    if (history.length > 60) history.shift();
  }
  save(); push();
  return true;
}

// ---------- Web server ----------
// Host controls answer on this computer, or anywhere after entering the host PIN.
// Without a PIN they are local only, so nobody can peek at answers from a phone.
// Docker has no usable "local", so it makes up a PIN and logs it if none was set.
let PIN = (process.env.HOST_PIN || '').trim();
const madeUpPin = !PIN && !!process.env.IN_DOCKER;
if (madeUpPin) PIN = String(crypto.randomInt(100000, 1000000));
const digest = s => crypto.createHash('sha256').update(String(s)).digest();
const TOKEN = PIN && crypto.createHmac('sha256', PIN).update('family-showdown-host').digest('hex');
const hasPin = req => !!PIN && (req.headers.cookie || '').split(';')
  .some(c => { const [k, v] = c.trim().split('='); return k === 'fs_host' && crypto.timingSafeEqual(digest(v), digest(TOKEN)); });

// Five wrong PINs from one address means a one minute wait.
const misses = new Map();     // ip -> { count, until }
function tryPin(req, pin) {
  const ip = req.socket.remoteAddress, now = Date.now();
  let m = misses.get(ip);
  if (m && now > m.until) { misses.delete(ip); m = null; }
  if (m && m.count >= 5) return 'wait';
  if (PIN && crypto.timingSafeEqual(digest(pin), digest(PIN))) { misses.delete(ip); return 'ok'; }
  misses.set(ip, { count: (m ? m.count : 0) + 1, until: now + 60000 });
  return 'wrong';
}

const isHost = req => hasPin(req) || isLocal(req);
const isLocal = req =>
  ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
  /^(localhost|127\.0\.0\.1)(:|$)/.test(req.headers.host || '');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const PAGES = { '/board': 'board.html', '/buzz': 'buzz.html', '/host': 'host.html' };
const json = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (p === '/events') {
    const role = url.searchParams.get('role');
    if (role === 'host' && !isHost(req)) return json(res, 403, { error: 'Host controls need the host PIN, or the computer running the game.' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    req.socket.setNoDelay(true);
    const id = (url.searchParams.get('id') || '').slice(0, 40);
    const stream = { res, role, origin: originOf(req) };
    streams.add(stream);
    if (role === 'buzz' && id) {
      const b = buzzers.get(id) || { open: 0 };
      b.team = url.searchParams.get('team') === '1' ? 1 : 0;
      b.name = (url.searchParams.get('name') || '').slice(0, 14);
      b.open++;
      buzzers.set(id, b);
    }
    push();
    req.on('close', () => {
      streams.delete(stream);
      const b = role === 'buzz' && buzzers.get(id);
      if (b && --b.open <= 0) buzzers.delete(id);
      push();
    });
    return;
  }

  if (req.method === 'POST') {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 1e4) req.destroy(); });
    req.on('end', () => {
      let body;
      try { body = JSON.parse(raw); } catch { return json(res, 400, { ok: false }); }
      if (!body || typeof body !== 'object') return json(res, 400, { ok: false });
      if (p === '/buzz') {
        const b = buzzers.get(body.id);
        return json(res, 200, { ok: !!b && takeBuzz(b.team, b.name) });
      }
      if (p === '/login') {
        const result = tryPin(req, body.pin);
        if (result === 'ok') res.setHeader('Set-Cookie', `fs_host=${TOKEN}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`);
        return json(res, 200, { ok: result === 'ok', wait: result === 'wait' });
      }
      if (p === '/act') {
        if (!isHost(req)) return json(res, 403, { ok: false });
        return json(res, 200, { ok: act(body) });
      }
      json(res, 404, { ok: false });
    });
    return;
  }

  if (p === '/packs') return isHost(req) ? json(res, 200, loadPacks()) : json(res, 403, {});
  if (p === '/') { res.writeHead(302, { Location: isHost(req) ? '/host' : '/buzz' }); return res.end(); }
  const needPin = p === '/host' && !isHost(req);
  if (needPin && !PIN) { res.writeHead(302, { Location: '/buzz' }); return res.end(); }

  const file = path.join(PUBLIC, needPin ? 'login.html' : PAGES[p] || path.basename(p));
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

server.on('error', e => {
  if (e.code === 'EADDRINUSE') { port++; server.listen(port, '0.0.0.0'); } else throw e;
});
server.on('listening', () => {
  if (process.env.IN_DOCKER) {
    console.log(`Family Showdown is running on container port ${port}.
Open http://YOUR-SERVER-IP:PORT/host for the host controls, /board for the TV.
${madeUpPin ? `No HOST_PIN was set, so this run uses host PIN ${PIN}` : 'Host PIN: the one you set in HOST_PIN'}`);
    return;
  }
  const ip = lanAddresses()[0];
  console.log(`
  Family Showdown is running.

  Host controls              http://localhost:${port}/host
  Game board (TV window)     http://localhost:${port}/board
  Phone buzzers              ${ip ? `http://${ip}:${port}` : 'No network found. Join the Wi-Fi first.'}

  Press Control + C here to stop.
`);
});
server.listen(port, '0.0.0.0');

// Docker stops containers with SIGTERM. Finish the save, then leave.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {
  try { fs.writeFileSync(SAVE, JSON.stringify(game)); } catch { /* already logged by save() */ }
  process.exit(0);
});
