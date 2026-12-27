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
  phase: 'lobby',      // lobby, ready, faceoff, play, steal, over, fast, winner
  pack: null, packTitle: '', question: null, showQuestion: false,
  revealed: [], strikes: 0, bank: 0, mult: 1,
  armed: false, buzz: null, face: [null, null], faceWin: null, control: null, stealResult: null, awarded: null, fast: null,
});
let game = {
  teams: [{ name: 'Naughty', score: 0 }, { name: 'Nice', score: 0 }],
  played: [], auto: true, rounds: 4, round: 0, roundDone: false, nextPack: null, fastFrom: 'pack', ...freshRound(),
};
// What survives from one question to the next.
const keep = () => {
  const { teams, played, auto, rounds, round, roundDone, nextPack, fastFrom } = game;
  return { teams, played, auto, rounds, round, roundDone, nextPack, fastFrom };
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

// ---------- Fast Money ----------
// Two players, the same five questions. Stages for each player: ready, run (clock going), stop, show
// (host reveals one at a time), then "between" after player 1 or "done" after player 2.
// Player 1's answers are hidden from "between" until "recap", which shows them again before player 2's.
const FAST_SECONDS = [25, 30];
const FAST_TARGET = 200;
// shown[p] counts reveal steps: odd = answer just shown, even = its points are shown too.
const fastTotal = f => f.picks.reduce((sum, list, p) =>
  sum + list.reduce((n, a, i) => n + (a && f.shown[p] >= i * 2 + 2 ? a.points : 0), 0), 0);
function publicFast() {
  const f = game.fast;
  if (!f) return null;
  // Player 1's answers are covered up while player 2 is playing.
  const covered = f.player === 1 && ['ready', 'run', 'stop'].includes(f.stage);
  return {
    team: f.team, player: f.player, stage: f.stage, covered, target: FAST_TARGET, total: fastTotal(f),
    seconds: FAST_SECONDS[f.player], msLeft: f.stage === 'run' ? Math.max(0, f.endsAt - Date.now()) : null,
    rows: f.qs.map((q, i) => ({
      q: !covered && f.shown[0] > i * 2 ? q.q : null,
      cells: [0, 1].map(p => (covered || f.shown[p] <= i * 2 ? null
        : { text: f.picks[p][i] ? f.picks[p][i].text : 'No answer', points: f.shown[p] >= i * 2 + 2 ? (f.picks[p][i] ? f.picks[p][i].points : 0) : null })),
    })),
  };
}
const playedKey = (pack, q) => `${pack}:${q.q}`;
const unplayed = p => p.questions.filter(q => !game.played.includes(playedKey(p.id, q)));
const shuffle = list => list.map(x => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
// Five questions. fastFrom is 'kids' or 'adults' (a mix of every pack whose title starts that way) or 'pack'.
const FROM = ['kids', 'adults', 'pack'];
const CROWDS = { kids: /^kids/i, adults: /^(grown|adult)/i };
// For 'pack', use the current pack. If it runs short, top up from packs for the same crowd
// (same first character in the file name), and only then repeat questions already played.
function pickFast() {
  const packs = loadPacks(), now = game.nextPack || game.pack || (packs[0] && packs[0].id) || '';
  const crowd = CROWDS[game.fastFrom];
  const own = packs.filter(p => (crowd ? crowd.test(p.title) : p.id === now));
  const kin = crowd ? [] : packs.filter(p => p.id !== now && p.id[0] === now[0]);
  const tagged = (list, fresh) => shuffle(list.flatMap(p => (fresh ? unplayed(p) : p.questions).map(q => ({ ...q, pack: p.id }))));
  const picked = new Map();
  for (const q of [...tagged(own, true), ...tagged(kin, true), ...tagged(own), ...tagged(kin), ...tagged(packs)])
    if (picked.size < 5 && !picked.has(q.q)) picked.set(q.q, q);
  return [...picked.values()];
}

// ---------- Automatic steps ----------
// After every action, plan() says what should happen by itself and when.
let held = true;               // Wait button, undo, or a restart: nothing moves until the host does something
let timer = null, planned = null;
function plan() {
  const g = game, f = g.fast;
  if (g.phase === 'fast' && f) {
    if (f.stage === 'run') return { ms: Math.max(0, f.endsAt - Date.now()), body: { type: 'fastStop', timeUp: true }, silent: true };
    if (f.stage === 'show' && f.shown[f.player] % 2) return { ms: 1300, body: { type: 'fastShow', points: true }, silent: true };
  }
  if (!g.auto || held) return null;
  const allUp = g.question && g.revealed.length === g.question.answers.length;
  if (g.phase === 'faceoff' && g.faceWin !== null) return { ms: 5000, body: { type: 'play', team: g.faceWin }, label: `${g.teams[g.faceWin].name} starts playing` };
  if (g.phase === 'play' && allUp) return { ms: 2500, body: { type: 'award', team: g.control }, label: 'Giving the points' };
  if (g.phase === 'steal' && g.stealResult) return { ms: 2500, body: { type: 'award', team: g.stealResult === 'hit' ? other(g.control) : g.control }, label: 'Giving the points' };
  if (g.phase === 'over' && !allUp) return { ms: 1000, body: { type: 'reveal', index: g.question.answers.findIndex((_, i) => !g.revealed.includes(i)) }, silent: true };
  if (g.phase === 'over' && g.round >= g.rounds) return { ms: 8000, body: { type: 'fastStart' }, label: 'Fast Money' };
  if (g.phase === 'over') {
    const p = loadPacks().find(x => x.id === (g.nextPack || g.pack));
    return p && unplayed(p).length ? { ms: 7000, body: { type: 'next' }, label: `Round ${g.round + 1}` } : null;
  }
  if (g.phase === 'fast' && f.stage === 'done') return { ms: 9000, body: { type: 'winner' }, label: 'Winner screen' };
  return null;
}
function schedule() {
  clearTimeout(timer);
  planned = plan();
  if (!planned) return;
  planned.at = Date.now() + planned.ms;
  const { body, silent } = planned;
  timer = setTimeout(() => { planned = null; act(body, silent); }, planned.ms);
}

// What the TV and the phones see: hidden answers are never sent to them.
function publicState() {
  const g = game;
  return {
    phase: g.phase, teams: g.teams, packTitle: g.packTitle, mult: g.mult, strikes: g.strikes,
    bank: g.bank * g.mult, armed: g.armed, buzz: g.buzz, control: g.control, awarded: g.awarded,
    faceWin: g.faceWin, faceSecond: g.face.some(x => x !== null),
    round: g.round, rounds: g.rounds, auto: g.auto, fast: publicFast(),
    question: g.showQuestion && g.question ? g.question.q : null,
    answers: g.question ? g.question.answers.map((a, i) => (g.revealed.includes(i) ? a : null)) : [],
    buzzers: [0, 1].map(t => [...buzzers.values()].filter(b => b.open > 0 && b.team === t).map(b => b.name)),
  };
}
// The speaker's phone gets the questions early, but never an answer that is not on the TV yet.
function speakerState() {
  const g = game, f = g.fast;
  return {
    ...publicState(),
    ask: g.question ? g.question.q : null,
    fastAsk: f && {
      qs: f.qs.map(q => q.q), done: f.picks[f.player].map(Boolean),
      // While revealing: the question whose answer is next. Otherwise the first one still open.
      at: ['stop', 'recap', 'show'].includes(f.stage) ? Math.min(4, Math.floor(f.shown[f.player] / 2)) : f.picks[f.player].indexOf(null),
    },
  };
}
const hostState = () => ({
  ...publicState(), full: game.question, revealed: game.revealed, played: game.played, pack: game.pack,
  stealResult: game.stealResult, canUndo: history.length > 0, nextPack: game.nextPack, held, fastFrom: game.fastFrom,
  speakers: [...streams].filter(x => x.role === 'speaker').length,
  autoStep: planned && planned.label ? { label: planned.label, ms: Math.max(0, planned.at - Date.now()) } : null,
  fastFull: game.fast && { qs: game.fast.qs, picks: game.fast.picks, shown: game.fast.shown },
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
  const pub = publicState(), full = hostState(), ask = speakerState();
  for (const s of streams) {
    const join = joinInfo(s.origin);
    if (s.role === 'host') send(s.res, 'state', { ...full, ...join, speakerUrl: `${join.joinUrl}/speaker?key=${SPEAKER_KEY}` });
    else send(s.res, 'state', { ...(s.role === 'speaker' ? ask : pub), ...join });
  }
}
const fx = (type, extra = {}) => { for (const s of streams) send(s.res, 'fx', { type, ...extra }); };
const save = () => fs.writeFile(SAVE, JSON.stringify(game), e => { if (e) console.error(`Could not save the game: ${e.message}`); });
setInterval(() => { for (const s of streams) send(s.res, 'ping', {}); }, 4000);

const other = t => 1 - t;
const isTeam = t => t === 0 || t === 1;

// Face-off rules. face[team] is the answer that team gave: null = not yet, -1 = not on the board, else its place.
// The top answer wins at once. Otherwise the other team gets one try, and the higher answer wins.
// If both miss, it goes back and forth until somebody is on the board.
function faceAnswer(place) {
  if (!game.buzz || game.faceWin !== null) return;
  const team = game.buzz.team, rival = other(team), theirs = game.face[rival];
  game.face[team] = place;
  if (place === 0) game.faceWin = team;
  else if (theirs !== null && (place >= 0 || theirs >= 0)) game.faceWin = place >= 0 && (theirs < 0 || place < theirs) ? team : rival;
  else if (theirs !== null) game.face = [null, null];
  game.buzz = { team: game.faceWin === null ? rival : game.faceWin, name: '' };
}
// If the host carries on before the round has started by itself, start it now so the answer counts.
const startRound = () => { if (game.phase === 'faceoff' && game.faceWin !== null) actions.play({ team: game.faceWin }); };

function takeBuzz(team, name) {
  if (!game.armed || game.buzz) return false;
  game.armed = false;
  game.buzz = { team, name: name || '' };
  fx('buzz', { team });
  save(); push();
  return true;
}

// A Fast Money action that only works in the given stages.
function inFast(stages, run) {
  return body => (game.phase === 'fast' && game.fast && stages.includes(game.fast.stage) ? run(game.fast, body) : false);
}

const actions = {
  load({ pack, index }) {
    const p = loadPacks().find(x => x.id === pack);
    const question = p && p.questions[index];
    if (!question) return false;
    const base = keep(), { mult } = game;
    // Swapping the question before anyone won it is still the same round.
    if (!base.round || base.roundDone) base.round++;
    const left = base.rounds - base.round;
    game = {
      ...base, roundDone: false, nextPack: pack, played: [...new Set([...base.played, playedKey(pack, question)])], ...freshRound(),
      mult: !base.auto ? mult : left <= 0 ? 3 : left === 1 ? 2 : 1,
      phase: 'ready', pack, packTitle: p.title, question,
    };
  },
  next({ pack }) {
    const p = loadPacks().find(x => x.id === (pack || game.nextPack || game.pack));
    const q = p && shuffle(unplayed(p))[0];
    return q ? actions.load({ pack: p.id, index: p.questions.indexOf(q) }) : false;
  },
  pack({ pack }) { if (!loadPacks().some(p => p.id === pack)) return false; game.nextPack = pack; },
  settings({ auto, rounds, fastFrom }) {
    if (FROM.includes(fastFrom)) game.fastFrom = fastFrom;
    if (typeof auto === 'boolean') game.auto = auto;
    if ([3, 4, 5, 6].includes(rounds)) game.rounds = rounds;
  },
  hold() {},
  open() {
    if (!game.question || !['ready', 'faceoff'].includes(game.phase)) return false;
    Object.assign(game, { phase: 'faceoff', showQuestion: true, armed: true, buzz: null, face: [null, null], faceWin: null });
    fx('open');
  },
  play({ team }) {
    if (!isTeam(team) || !game.question || game.phase === 'over') return false;
    Object.assign(game, { phase: 'play', showQuestion: true, control: team, armed: false, strikes: 0, stealResult: null });
  },
  reveal({ index }) {
    if (!game.question || !game.question.answers[index] || game.revealed.includes(index)) return false;
    startRound();
    game.revealed.push(index);
    if (game.phase === 'faceoff') faceAnswer(index);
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
    startRound();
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
      faceAnswer(-1);
      fx('strike', { count: 1 });
    } else return false;
  },
  award({ team }) {
    if (!isTeam(team) || !game.question || game.phase === 'over') return false;
    const points = game.bank * game.mult;
    game.teams[team].score += points;
    Object.assign(game, { phase: 'over', awarded: { team, points }, armed: false, roundDone: true });
    fx('award', { team });
  },
  mult({ value }) { if (![1, 2, 3].includes(value) || game.phase === 'over') return false; game.mult = value; },
  name({ team, name }) { if (!isTeam(team)) return false; game.teams[team].name = String(name).trim().slice(0, 18) || `Team ${team + 1}`; },
  score({ team, delta }) { if (!isTeam(team) || !Number.isFinite(delta)) return false; game.teams[team].score = Math.max(0, game.teams[team].score + delta); },
  lobby() { game = { ...keep(), ...freshRound() }; },
  winner() {
    game.phase = 'winner'; game.armed = false;
    fx('winner');
  },
  newGame() { game = { ...keep(), round: 0, roundDone: false, teams: game.teams.map(t => ({ name: t.name, score: 0 })), ...freshRound() }; },

  // Also used to swap in five new questions before the clock starts.
  fastStart(body) {
    if (game.fast && !(game.fast.stage === 'ready' && game.fast.player === 0) && game.phase === 'fast') return false;
    const was = game.fastFrom;
    if (FROM.includes(body.from)) game.fastFrom = body.from;
    const qs = pickFast();
    if (qs.length < 5) { game.fastFrom = was; return false; }
    const [a, b] = game.teams, team = isTeam(body.team) ? body.team : game.phase === 'fast' ? game.fast.team : b.score > a.score ? 1 : 0;
    game = {
      ...keep(), ...freshRound(), phase: 'fast', played: [...new Set([...game.played, ...qs.map(q => playedKey(q.pack, q))])],
      fast: { qs, team, player: 0, stage: 'ready', endsAt: 0, picks: [Array(5).fill(null), Array(5).fill(null)], shown: [0, 0] },
    };
    fx('open');
  },
  fastTeam: inFast(['ready'], (f, { team }) => { if (!isTeam(team) || f.player) return false; f.team = team; }),
  fastGo: inFast(['ready'], f => { f.stage = 'run'; f.endsAt = Date.now() + FAST_SECONDS[f.player] * 1000; fx('open'); }),
  fastStop: inFast(['run'], (f, { timeUp }) => { f.stage = 'stop'; if (timeUp) fx('timeUp'); }),
  // index = which survey answer they said, or text for one that is not in the survey (0 points), or neither to clear.
  fastPick: inFast(['run', 'stop'], (f, { i, index, text }) => {
    const q = f.qs[i];
    if (!q) return false;
    const said = String(text || '').trim().slice(0, 30);
    if (said) index = q.answers.findIndex(a => a.text.toLowerCase() === said.toLowerCase());
    const hit = Number.isInteger(index) ? q.answers[index] : null;
    const pick = hit ? { text: hit.text, points: hit.points } : said ? { text: said, points: 0 } : null;
    const first = f.player === 1 && f.picks[0][i];
    if (pick && first && first.text.toLowerCase() === pick.text.toLowerCase()) { fx('duplicate'); return false; }
    f.picks[f.player][i] = pick;
  }),
  fastRecap: inFast(['stop'], f => { if (!f.player) return false; f.stage = 'recap'; fx('fastAnswer'); }),
  fastShow: inFast(['stop', 'recap', 'show'], (f, { points }) => {
    const p = f.player;
    if (p && f.stage === 'stop') return false;       // player 1's answers come back first
    if (f.shown[p] % 2 && !points) return false;     // its points are already on the way
    f.stage = 'show';
    const n = ++f.shown[p];
    if (n % 2) return fx('fastAnswer');
    const pick = f.picks[p][n / 2 - 1];
    fx('fastPoints', { zero: !pick || !pick.points });
    if (n < 10) return;
    f.stage = p ? 'done' : 'between';
    if (p) fx('fastDone', { win: fastTotal(f) >= FAST_TARGET });
  }),
  fastNext: inFast(['between'], f => { f.player = 1; f.stage = 'ready'; }),
  clearPlayed() { game.played = []; },
};

const NO_UNDO = ['pack', 'settings', 'hold'];                     // not steps in the game
const KEEP_HOLD = [...NO_UNDO, 'name', 'score', 'mult'];          // fixing something does not restart the game

// silent: an automatic step that Undo should skip over.
function act(body, silent = false) {
  if (body.type === 'buzz') return isTeam(body.team) && takeBuzz(body.team, '');
  if (body.type === 'undo') {
    if (!history.length) return false;
    const { auto, rounds, nextPack, fastFrom } = game;
    game = { ...JSON.parse(history.pop()), armed: false, auto, rounds, nextPack, fastFrom };
    held = true;
  } else {
    if (!Object.prototype.hasOwnProperty.call(actions, body.type)) return false;
    const before = JSON.stringify(game);
    if (actions[body.type](body) === false) return false;
    if (!silent && !NO_UNDO.includes(body.type)) {
      history.push(before);
      if (history.length > 60) history.shift();
    }
    if (body.type === 'hold') held = !!body.on;
    else if (!KEEP_HOLD.includes(body.type)) held = false;
  }
  schedule();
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

// The speaker page needs the secret link from the host page, so players can't read questions early.
// Kept in a file so the link still works after a restart.
const KEY_FILE = path.join(DATA || __dirname, 'speaker-key.txt');
let SPEAKER_KEY = '';
try { SPEAKER_KEY = fs.readFileSync(KEY_FILE, 'utf8').trim(); } catch { /* first run */ }
if (!/^[a-f0-9]{16}$/.test(SPEAKER_KEY)) {
  SPEAKER_KEY = crypto.randomBytes(8).toString('hex');
  try { fs.writeFileSync(KEY_FILE, SPEAKER_KEY); } catch (e) { console.error(`Could not save the speaker link: ${e.message}`); }
}
const isSpeaker = url => crypto.timingSafeEqual(digest(url.searchParams.get('key')), digest(SPEAKER_KEY));

const isHost = req => hasPin(req) || isLocal(req);
const isLocal = req =>
  ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
  /^(localhost|127\.0\.0\.1)(:|$)/.test(req.headers.host || '');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const PAGES = { '/board': 'board.html', '/buzz': 'buzz.html', '/host': 'host.html', '/speaker': 'speaker.html' };
const json = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (p === '/events') {
    const role = url.searchParams.get('role');
    if (role === 'host' && !isHost(req)) return json(res, 403, { error: 'Host controls need the host PIN, or the computer running the game.' });
    if (role === 'speaker' && !isSpeaker(url)) return json(res, 403, { error: 'Use the speaker link from the host page.' });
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
  if (p === '/speaker' && !isSpeaker(url)) { res.writeHead(302, { Location: '/buzz' }); return res.end(); }
  const needPin = p === '/host' && !isHost(req);
  if (needPin && !PIN) { res.writeHead(302, { Location: '/buzz' }); return res.end(); }

  const file = path.join(PUBLIC, needPin ? 'login.html' : PAGES[p] || path.basename(p));
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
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
schedule();     // a Fast Money clock may have been running when the server stopped

// Docker stops containers with SIGTERM. Finish the save, then leave.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {
  try { fs.writeFileSync(SAVE, JSON.stringify(game)); } catch { /* already logged by save() */ }
  process.exit(0);
});
