import { Chess } from './vendor/chess.js';

const $ = id => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const button = (text, fn, cls) => { const b = el('button', text, cls); b.type = 'button'; b.onclick = fn; return b; };

// Fixed categories only. Never pass user input, URLs, moves or game data.
function count(event) {
  if (location.origin !== 'https://jadenstock.github.io' || !location.pathname.startsWith('/chess-rewind/') ||
      navigator.globalPrivacyControl || navigator.doNotTrack === '1') return;
  try {
    const hit = new Image();
    hit.referrerPolicy = 'no-referrer';
    const params = new URLSearchParams({ p: event || '/chess-rewind/', rnd: Math.random().toString(36).slice(2, 9) });
    if (event) params.set('e', 'true');
    hit.src = 'https://chessrewind.goatcounter.com/count?' + params;
  } catch { /* Analytics must never interrupt play. */ }
}
count();

/* ---------- Advanced settings: [value, label], default marked by DEFAULTS ---------- */
const OPTIONS = {
  recent: ['Favor recent games', [[0, 'Off: any game equally'], [365, 'A little'], [120, 'Normal'], [30, 'Strongly']]],
  rating: ['Favor games near my current rating', [[0, 'Off'], [200, 'A little'], [100, 'Normal'], [50, 'Strongly']]],
  cost: ['Favor costly mistakes', [[0, 'Off'], [1, 'Normal'], [2, 'Strongly']]],
  least: ['Smallest mistake to include', [[10, '10% win chance lost'], [15, '15% win chance lost'], [20, '20% win chance lost'], [30, '30% win chance lost']]],
  strict: ['Move scoring', [[.6, 'Forgiving'], [1, 'Normal'], [1.6, 'Strict']]],
};
const SPEEDS = { bullet: 'Bullet', blitz: 'Blitz', rapid: 'Rapid', long: 'Classical and daily' };
const DEFAULTS = { phase: 'all', recent: 120, rating: 100, cost: 1, least: 15, strict: 1, speeds: Object.keys(SPEEDS) };
const settings = { ...DEFAULTS };
try {
  const saved = JSON.parse(localStorage.chessBlundersSettings);
  for (const k in OPTIONS) if (OPTIONS[k][1].some(o => o[0] === saved[k])) settings[k] = saved[k];
  // Phase applies only to this visit, including for browsers with an older saved filter.
  const sp = Object.keys(SPEEDS).filter(k => saved.speeds?.includes(k)); if (sp.length) settings.speeds = sp;
} catch {}
const speedGroup = s => s === 'classical' || s === 'daily' || s === 'correspondence' ? 'long' : s;

/* ---------- Engine: one Stockfish worker, urgent jobs first ---------- */
const winChance = cp => 100 / (1 + Math.exp(-0.00368208 * Math.max(-1000, Math.min(1000, cp))));
class Engine {
  constructor() { this.jobs = []; this.job = null; }
  start() {
    return this.ready ??= new Promise((resolve, reject) => {
      this.worker = new Worker('vendor/stockfish-19-lite-single.js');
      this.worker.onerror = () => reject(new Error('The chess engine could not start in this browser.'));
      this.worker.onmessage = e => {
        const line = typeof e.data === 'string' ? e.data : '';
        if (line === 'uciok') this.send('isready');
        else if (line === 'readyok') resolve();
        else this.read(line);
      };
      this.send('uci');
    });
  }
  send(s) { this.worker.postMessage(s); }
  /* Resolves to lines from the side to move's view: [{cp, mate, pv}] */
  look(fen, nodes, lines = 1, urgent = false) {
    const c = new Chess(fen);
    if (c.isCheckmate()) return Promise.resolve([{ cp: -10000, mate: 0, pv: [] }]);
    if (c.isStalemate() || c.isInsufficientMaterial()) return Promise.resolve([{ cp: 0, mate: null, pv: [] }]);
    return this.start().then(() => new Promise(done => {
      const job = { fen, nodes, lines, done, exact: {} };
      if (urgent) { const i = this.jobs.findIndex(j => !j.urgent); job.urgent = true; this.jobs.splice(i < 0 ? this.jobs.length : i, 0, job); }
      else this.jobs.push(job);
      this.pump();
    }));
  }
  pump() {
    if (this.job || !this.jobs.length) return;
    const j = this.job = this.jobs.shift();
    this.send('setoption name MultiPV value ' + j.lines);
    this.send('position fen ' + j.fen);
    this.send(`go nodes ${j.nodes} movetime ${j.urgent ? 4000 : 1500}`);
  }
  read(line) {
    const j = this.job; if (!j) return;
    if (line.startsWith('bestmove')) {
      const src = j.exact;
      this.job = null; j.done(Object.keys(src).sort((a, b) => a - b).map(k => src[k])); this.pump(); return;
    }
    const s = line.match(/ score (cp|mate) (-?\d+)/), pv = line.match(/ pv (.+)$/);
    if (!s || !pv) return;
    const n = +s[2], k = +(line.match(/ multipv (\d+)/)?.[1] ?? 1);
    const r = { cp: s[1] === 'cp' ? n : (n > 0 ? 10000 - n : -10000 - n), mate: s[1] === 'mate' ? n : null, pv: pv[1].trim().split(/\s+/) };
    if (!/(lower|upper)bound/.test(line)) j.exact[k] = r;   // bounds come with cut-off lines, so prefer exact scores
  }
}
const engine = new Engine();                                   // scores the player's answers
const scanners = Array.from({ length: (navigator.hardwareConcurrency || 2) >= 6 ? 2 : 1 }, () => new Engine());

/* ---------- Games: {id, url, moves[], color, rating, speed, time} ---------- */
class Shown extends Error {
  constructor(message, category = 'data') { super(message); this.category = category; }
}
async function get(url, headers) {
  let r; try { r = await fetch(url, { headers }); } catch { throw new Shown('Could not reach the chess site. Check your connection and try again.', 'network'); }
  if (r.status === 404) throw new Shown('No player with that username. Check the spelling and the site.', 'unknown-player');
  if (r.status === 429) throw new Shown('The chess site is asking for a pause. Wait a minute, then try again.', 'rate-limit');
  if (!r.ok) throw new Shown(`The chess site returned an error (${r.status}). Try again later.`, 'provider');
  return r;
}
async function* lichessGames(user) {
  let until = '';
  const perf = settings.speeds.map(k => k === 'long' ? 'classical,correspondence' : k).join();
  for (;;) {
    const r = await get(`https://lichess.org/api/games/user/${encodeURIComponent(user)}?max=100&perfType=${perf}${until}`, { Accept: 'application/x-ndjson' });
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader(); let buf = '', n = 0, last = 0;
    for (;;) {
      const { done, value } = await reader.read(); buf += done ? '\n' : value;
      const lines = buf.split('\n'); buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const g = JSON.parse(line); n++; last = g.createdAt;
        const color = g.players.white.user?.id === user.toLowerCase() ? 'white' : 'black', p = g.players[color];
        if (g.variant === 'standard' && g.moves) yield { id: g.id, url: ply => `https://lichess.org/${g.id}/${color}#${ply}`, moves: g.moves.split(' '), color, rating: p.rating, opponent: g.players[color === 'white' ? 'black' : 'white'].rating, speed: g.speed, time: g.createdAt };
      }
      if (done) break;
    }
    if (n < 100) return;
    until = '&until=' + (last - 1); yield null;               // null marks the end of a batch
  }
}
async function* chesscomGames(user) {
  const u = encodeURIComponent(user.toLowerCase());
  const months = (await (await get(`https://api.chess.com/pub/player/${u}/games/archives`)).json()).archives.reverse();
  let n = 0;
  for (const url of months) {
    if (!url.startsWith('https://api.chess.com/')) continue;
    for (const g of (await (await get(url)).json()).games.reverse()) {
      if (g.rules !== 'chess' || !g.pgn || !settings.speeds.includes(speedGroup(g.time_class))) continue;
      const c = new Chess(); try { c.loadPgn(g.pgn); } catch { continue; }
      const color = g.white.username.toLowerCase() === user.toLowerCase() ? 'white' : 'black';
      n++; yield { id: g.url, url: () => g.url, moves: c.history(), color, rating: g[color].rating, opponent: g[color === 'white' ? 'black' : 'white'].rating, speed: g.time_class, time: g.end_time * 1000 };
    }
    if (n >= 100) { n = 0; yield null; }
  }
}

/* ---------- Picking: recent games, and games from near the current rating, come up more ---------- */
const DAY = 864e5;
const relevance = (g, now) => (settings.recent ? .5 ** ((Date.now() - g.time) / DAY / settings.recent) : 1)
  * (settings.rating ? .5 ** (Math.abs((g.rating || 0) - (now[g.speed] || 0)) / settings.rating) : 1);
const wanted = () => settings.recent === 0 ? 1000 : settings.recent === 365 ? 500 : 100;   // how many games to draw from
function sample(list, weight) {
  const w = list.map(weight), total = w.reduce((a, b) => a + b, 0); let r = Math.random() * total;
  let i = w.findIndex(x => (r -= x) <= 0); if (i < 0) i = list.length - 1;
  return list.splice(i, 1)[0];
}

/* ---------- A session scans games in the background and collects positions ---------- */
const QUICK = 15000, CHECK = 250000;                           // engine positions searched: first pass, then a check of likely blunders
// Ignore move counters so a transposition counts as the same puzzle.
function fingerprint(fen) {
  let h = 2166136261;
  for (const ch of fen.split(' ').slice(0, 4).join(' ')) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h;
}
let seen = [];
try { seen = JSON.parse(localStorage.chessBlundersRecent).filter(Number.isInteger).slice(0, 40); } catch {}
function phaseOf(fen) {
  const pieces = fen.split(' ')[0].match(/[qrbn]/gi) || [];
  const material = pieces.reduce((sum, p) => sum + ({ q: 9, r: 5, b: 3, n: 3 })[p.toLowerCase()], 0);
  return material <= 26 ? 'Endgame' : Number(fen.split(' ')[5]) <= 10 ? 'Opening' : 'Middlegame';
}
class Session {
  constructor(user, site) {
    Object.assign(this, { user, site, games: [], pool: [], recent: [], resume: [], now: {}, scanned: 0, total: 0, found: 0, stopped: false, waiting: null, ended: false });
    this.source = (site === 'lichess' ? lichessGames : chesscomGames)(user);
  }
  async load() {                                             // read one batch; scanning can start before it finishes
    if (this.loading || this.ended) return this.loading;
    return this.loading = (async () => {
      try {
        for (;;) {
          const { done, value } = await this.source.next();
          if (this.stopped) return;
          if (done) { this.ended = true; break; }
          if (!value) break;
          if (!settings.speeds.includes(speedGroup(value.speed)) || value.moves.length < 10) continue;
          this.now[value.speed] ??= value.rating; this.games.push(value); this.total++;
          if (this.games.length === 20) this.wake?.();
        }
      } catch (e) {
        if (this.stopped) return;
        this.ended = true; this.error = e instanceof Shown ? e : new Shown('Something went wrong while loading games. Try again.');
        count(this.total && this.error.category === 'unknown-player' ? 'error-archive' : 'error-' + this.error.category);
      }
      finally { this.loading = null; this.wake?.(); }
    })();
  }
  async run() {
    this.load(); await new Promise(r => this.wake = r); this.wake = null;
    this.widen();
    await Promise.all(scanners.map(e => this.work(e)));
    if (this.stopped) return;
    this.finished = true; this.deliver(); this.changed?.();
  }
  async widen() { while (!this.stopped && !this.ended && this.total < wanted()) await this.load(); }
  eligible() { return this.pool.filter(p => p.loss >= settings.least); }
  async work(engine) {
    while (!this.stopped) {
      if (this.eligible().length >= 15) { await new Promise(r => this.resume.push(r)); continue; }   // enough ready: let the device rest
      if (!this.games.length) {
        if (this.loading) { await this.loading; continue; }
        if (this.ended) break;
        await this.load(); continue;
      }
      await this.scan(sample(this.games, g => relevance(g, this.now)), engine);
      this.scanned++; this.changed?.();
    }
  }
  async scan(g, engine) {
    const c = new Chess(), fens = [c.fen()], ucis = [];
    try { for (const san of g.moves) { const m = c.move(san); ucis.push(m.lan); fens.push(c.fen()); } } catch { return; }
    const mine = g.color === 'white' ? 0 : 1; let prev = null;
    for (let i = 0; i < fens.length && !this.stopped; i++) {
      const ply = i - (i % 2 === mine ? 0 : 1);
      if (ply < 0 || ply >= ucis.length || (settings.phase !== 'all' && phaseOf(fens[ply]) !== settings.phase)) {
        prev = null; continue;
      }
      const [here] = await engine.look(fens[i], QUICK); if (!here) { prev = null; continue; }
      const p = i - 1;
      if (prev && p % 2 === mine && winChance(prev.cp) >= 25 && prev.pv[0] !== ucis[p] && winChance(prev.cp) - winChance(-here.cp) >= settings.least - 3) {
        const [a] = await engine.look(fens[p], CHECK), [b] = await engine.look(fens[i], CHECK);
        const loss = a && b ? winChance(a.cp) - winChance(-b.cp) : 0;
        if (loss >= settings.least && a.pv[0] !== ucis[p] && !this.stopped) {
          this.found++; this.pool.push({ key: fingerprint(fens[p]), game: g, ply: p, fen: fens[p], last: ucis[p - 1], played: ucis[p], loss }); this.deliver(); this.changed?.();
        }
      }
      prev = here;
    }
  }
  /* Variety: avoid the last few games, waiting a few seconds for a position from another game if need be. */
  fresh() { return this.eligible().filter(p => !seen.includes(p.key) && !this.recent.includes(p.game.id)); }
  deliver() {
    if (!this.waiting) return;
    const pool = this.eligible();
    if (!this.finished && pool.length < 15 && !this.fresh().length &&
        !(this.settle && pool.some(p => !seen.includes(p.key)))) return;
    const w = this.waiting; this.waiting = null; w(this.pop());
  }
  pop() {
    let from = this.fresh();
    if (!from.length) from = this.eligible().filter(p => !seen.includes(p.key));
    if (!from.length) from = this.eligible().sort((a, b) => seen.indexOf(b.key) - seen.indexOf(a.key)).slice(0, 1);
    const p = from.length ? sample(from, x => x.loss ** settings.cost * relevance(x.game, this.now)) : null;
    if (p) {
      this.pool = this.pool.filter(x => x.key !== p.key);
      this.recent = [p.game.id, ...this.recent].slice(0, 4);
      seen = [p.key, ...seen.filter(k => k !== p.key)].slice(0, 40);
      try { localStorage.chessBlundersRecent = JSON.stringify(seen); } catch {}
    }
    this.rouse(); return p;
  }
  rouse() { for (const r of this.resume.splice(0)) r(); }
  next() {
    return new Promise(resolve => {
      this.waiting = resolve; this.settle = false; this.deliver();
      setTimeout(() => {
        if (this.waiting === resolve) { this.settle = true; this.deliver(); }
      }, 4000);
    });
  }
}

/* ---------- Board and quiz ---------- */
const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
let session = null, cur = null, sel = null, state = 'idle', shown = null, marks = {}, answered = 0, points = 0, turn = 0;
const mark = (uci, cls) => uci ? { [uci.slice(0, 2)]: cls, [uci.slice(2, 4)]: cls } : {};
const board = $('board'), ctx = $('arrows').getContext('2d');
let gesture, arrows = [];
function paint(preview) {
  ctx.clearRect(0, 0, 800, 800);
  ctx.fillStyle = 'rgba(232,113,12,.85)';
  for (const [a, b] of preview ? [...arrows, preview] : arrows) {
    if (a === b) continue;
    const dx = (b % 8 - a % 8) * 100, dy = (Math.floor(b / 8) - Math.floor(a / 8)) * 100;
    const d = Math.hypot(dx, dy);
    ctx.save(); ctx.translate(a % 8 * 100 + 50, Math.floor(a / 8) * 100 + 50);
    ctx.rotate(Math.atan2(dy, dx));
    ctx.beginPath(); ctx.moveTo(0, -9); ctx.lineTo(d - 38, -9); ctx.lineTo(d - 38, -26);
    ctx.lineTo(d, 0); ctx.lineTo(d - 38, 26); ctx.lineTo(d - 38, 9); ctx.lineTo(0, 9);
    ctx.fill(); ctx.restore();
  }
}
function resetGesture() {
  if (gesture?.piece) {
    gesture.piece.style.transform = '';
    gesture.start.classList.remove('dragging');
  }
  gesture?.target?.classList.remove('drop');
  gesture = null; paint();
}
function squareAt(e) {
  const r = board.getBoundingClientRect();
  const x = Math.floor(8 * (e.clientX - r.left) / r.width), y = Math.floor(8 * (e.clientY - r.top) / r.height);
  return x >= 0 && x < 8 && y >= 0 && y < 8 ? y * 8 + x : -1;
}
board.oncontextmenu = e => e.preventDefault();
board.onpointerdown = e => {
  if (gesture || !e.isPrimary || ![0, 2].includes(e.button)) return;
  const a = squareAt(e), start = board.children[a];
  if (!start) return;
  board.setPointerCapture(e.pointerId);
  gesture = { id: e.pointerId, a, start, right: e.button === 2, x: e.clientX, y: e.clientY,
    piece: start.matches('.movable') && start.querySelector('img') };
};
board.onpointermove = e => {
  const g = gesture; if (!g || g.id !== e.pointerId) return;
  const b = squareAt(e);
  if (g.right) return paint(b < 0 ? null : [g.a, b]);
  const dx = e.clientX - g.x, dy = e.clientY - g.y;
  if (g.piece && (g.dragging || Math.hypot(dx, dy) > 4)) {
    g.dragging = true;
    g.target?.classList.remove('drop');
    g.target = board.children[b];
    g.target?.classList.add('drop');
    g.start.classList.add('dragging');
    g.piece.style.transform = `translate(${dx}px,${dy}px)`;
  }
};
board.onlostpointercapture = e => { if (gesture?.id === e.pointerId) resetGesture(); };
board.onpointerup = e => {
  const g = gesture; if (!g || g.id !== e.pointerId) return;
  const b = squareAt(e); resetGesture();
  if (b < 0) return;
  if (g.right) {
    const i = arrows.findIndex(([from, to]) => from === g.a && to === b);
    if (i >= 0) arrows.splice(i, 1); else if (g.a !== b) {
      arrows.push([g.a, b]);
      if (cur && !cur.usedArrow) { cur.usedArrow = true; count('board-arrow'); }
    }
    paint(); return;
  }
  arrows = []; paint();
  if (g.a !== b) {
    if (!g.piece || state !== 'play') return;
    sel = g.start.dataset.sq;
  }
  click(board.children[b].dataset.sq, g.a !== b);
};
function draw() {
  arrows = []; resetGesture();
  const board = $('board'), focus = document.activeElement?.dataset?.sq, flip = cur.game.color === 'black';
  const targets = sel ? shown.moves({ square: sel, verbose: true }).map(m => m.to) : [];
  board.textContent = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const f = flip ? 7 - x : x, r = flip ? y : 7 - y, sq = 'abcdefgh'[f] + (r + 1), p = shown.get(sq);
    const b = el('button', null, ((f + r) % 2 ? 'l' : 'd') + (sq === sel ? ' sel' : marks[sq] ? ' ' + marks[sq] : '') + (targets.includes(sq) ? ' to' : ''));
    b.type = 'button'; b.dataset.sq = sq; b.setAttribute('aria-label', sq + (p ? ` ${p.color === 'w' ? 'white' : 'black'} ${NAMES[p.type]}` : ''));
    if (p) { const i = el('img'); i.src = `pieces/${p.color}${p.type.toUpperCase()}.svg`; i.alt = ''; b.append(i); }
    if (state === 'play' && p?.color === shown.turn()) b.classList.add('movable');
    if (x === 0) b.append(el('span', sq[1], 'rank'));
    if (y === 7) b.append(el('span', sq[0], 'file'));
    b.onclick = e => { if (!e.detail) click(sq); }; board.append(b); if (sq === focus) b.focus({ preventScroll: true });
  }
}
function click(sq, dragged = false) {
  if (state !== 'play') return;
  if (sel) {
    const ms = shown.moves({ square: sel, verbose: true }).filter(m => m.to === sq);
    if (ms.length) {
      count(dragged ? 'move-drag' : 'move-select');
      sel = null; answer((ms.find(m => m.promotion === 'q') || ms[0]).lan); return; }
  }
  const p = shown.get(sq); sel = p && p.color === shown.turn() && sel !== sq ? sq : null; draw();
}
const score = loss => Math.max(0, Math.min(100, Math.round(103.1668 * Math.exp(-0.04354 * loss * settings.strict) - 3.1669)));
const verdict = (l, x = l * settings.strict) => x <= 1 ? ['Best move', 'g'] : x <= 5 ? ['Good move', 'g'] : x <= 10 ? ['Not quite', 'y'] : x <= 20 ? ['Mistake', 'r'] : ['Blunder', 'r'];
function sanLine(fen, pv, n) {
  const c = new Chess(fen), out = [];
  for (const u of pv.slice(0, n)) {
    const no = c.moveNumber(), white = c.turn() === 'w';
    try { const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); out.push((white ? no + '. ' : out.length ? '' : no + '... ') + m.san); } catch { break; }
  }
  return out;
}
const san = (fen, u) => sanLine(fen, [u], 1)[0]?.replace(/^\d+\.+ /, '') ?? u;

async function next() {
  const s = session, t = ++turn; state = 'wait'; sel = null; clearLink();
  if (!s) {                                                  // came from a shared link
    cur = null; $('play').hidden = true;
    if ($('user').value.trim()) $('form').requestSubmit(); else { $('intro').hidden = false; status('Enter your username to get puzzles from your own games.'); $('user').focus(); }
    return;
  }
  $('controls').replaceChildren(); if (!cur) $('play').hidden = true; else $('result').replaceChildren(el('p', 'Finding the next position…', 'muted'));
  const p = await s.next(); if (s !== session || t !== turn) return;
  if (!p) {
    if (!s.error) count(s.found ? 'feed-exhausted' : s.total ? 'feed-no-matches' : 'feed-no-games');
    cur = null; $('play').hidden = true; status(); return;
  }
  if (!s.delivered) {
    const seconds = (performance.now() - s.started) / 1000;
    count(seconds < 5 ? 'ready-under-5s' : seconds < 15 ? 'ready-5-15s' : 'ready-15s-plus');
  }
  s.delivered++;
  if ([5, 10, 25].includes(s.delivered)) count('feed-reached-' + s.delivered);
  show(p);
}
function skip() { count('puzzle-skip'); next(); }
function nextPuzzle() { count('puzzle-next'); next(); }

function recordAttempt(p, uci) {
  const attempts = p.attempts;
  if (attempts.has(uci)) count('attempt-repeat');
  attempts.set(uci, (attempts.get(uci) || 0) + 1);
  const total = [...attempts.values()].reduce((a, b) => a + b, 0);
  const box = $('attempts');
  box.hidden = false;
  box.replaceChildren(el('strong', 'Attempts · ' + total));
  for (const [move, times] of attempts) {
    const original = move === p.played ? ' · played in game' : '';
    box.append(el('span', san(p.fen, move) + (times > 1 ? ' ×' + times : '') + original));
  }
}
function show(p) {
  cur = p; shown = new Chess(p.fen); marks = mark(p.last, 'last'); state = 'play';
  p.evaluations = null; p.missed = null;
  p.lines = engine.look(p.fen, 600000, Math.min(4, shown.moves().length), true).catch(() => []);
  $('play').hidden = false; $('turn').textContent = `${p.game.color === 'white' ? 'White' : 'Black'} to move. What do you play?`;
  $('meta').textContent = phaseOf(p.fen) + ' · Move ' + shown.moveNumber() + ' · ' + (p.shared ? 'Shared position' : p.game.speed);
  $('game-details').hidden = !!p.shared;
  $('game-date').textContent = '';
  $('ratings').textContent = '';
  if (!p.shared) {
    const label = session.site === 'lichess' ? 'Lichess · Started ' : 'Chess.com · Ended ';
    $('game-date').textContent = label + new Date(p.game.time).toLocaleDateString(undefined, { dateStyle: 'medium' });
    $('ratings').textContent = `Your rating: ${p.game.rating ?? 'unavailable'} · Opponent: ${p.game.opponent ?? 'unavailable'}`;
  }
  if (!p.attempts) {
    p.attempts = new Map();
    $('attempts').hidden = true;
    $('attempts').replaceChildren();
    count(p.shared ? (location.hash === $('intro').querySelector('a').hash ? 'puzzle-sample' : 'puzzle-shared') : 'puzzle-own');
  }
  $('result').replaceChildren(); playControls(p); draw(); status();
}
function playControls(p) {
  const hint = button('Hint', async () => {
    hint.disabled = true;
    const [line] = await p.lines;
    if (cur !== p || state !== 'play' || !hint.isConnected) return;
    if (!line?.pv.length) return analysisFailed();
    count('puzzle-hint');
    const sq = line.pv[0].slice(0, 2);
    sel = null; marks = { ...mark(p.last, 'last'), [sq]: 'hint' };
    $('result').append(el('p', `Try moving the ${NAMES[shown.get(sq).type]} on ${sq}.`));
    draw();
  });
  $('controls').replaceChildren(hint, button('Show me', () => answer(null)), button('Skip', skip), shareButton(p));
}
function analysisFailed() {
  count('error-analysis');
  state = 'done';
  $('result').replaceChildren(el('p', 'Could not analyze this position.'));
  $('controls').replaceChildren(button('Retry', () => show(cur)), button('Skip', skip));
}
/* A link holds only the position, the move played and the move before it: no username or game address. */
const linkFor = p => `${location.origin}${location.pathname}#p=${p.fen.replaceAll(' ', '_')}${p.played ? '&m=' + p.played : ''}${p.last ? '&l=' + p.last : ''}`;
function shareButton(p) {
  const b = button('Copy link', async () => {
    const link = linkFor(p);
    try { await navigator.clipboard.writeText(link); count('share-copied'); b.textContent = 'Link copied'; setTimeout(() => b.textContent = 'Copy link', 2000); }
    catch { count('share-manual'); const i = el('input'); i.readOnly = true; i.value = link; i.setAttribute('aria-label', 'Link to this position'); b.replaceWith(i); i.select(); }
  });
  return b;
}
const clearLink = () => { if (location.hash) history.replaceState(null, '', location.pathname + location.search); };
function openLink() {
  const q = new URLSearchParams(location.hash.slice(1)), at = q.get('p'); if (!at) return false;
  stop(); turn++; answered = points = 0; sel = null;
  try {
    const fen = at.replaceAll('_', ' '), c = new Chess(fen), legal = c.moves({ verbose: true }).map(m => m.lan);
    if (!legal.length || c.isInsufficientMaterial() || c.isAttacked(c.findPiece({ type: 'k', color: c.turn() === 'w' ? 'b' : 'w' })[0], c.turn())) throw 0;
    const m = q.get('m'), l = q.get('l');
    $('intro').hidden = true;
    show({ shared: true, fen: c.fen(), played: legal.includes(m) ? m : null, last: /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(l ?? '') ? l : null, game: { color: c.turn() === 'w' ? 'white' : 'black' } });
  } catch { count('error-link'); cur = null; $('play').hidden = true; $('intro').hidden = false; status('That link does not contain a position that can be played.', true); }
  return true;
}
function stop() { if (session) { session.stopped = true; session.rouse(); session.wake?.(); session = null; } }

async function answer(uci) {
  const p = cur, t = turn; state = 'check'; sel = null;
  const play = u => { shown = new Chess(p.fen); shown.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); };
  if (uci) { play(uci); marks = mark(uci, 'last'); draw(); }
  $('controls').replaceChildren(); $('result').replaceChildren(el('p', 'Checking…', 'muted'));
  const moves = p.evaluations ??= new Map((await p.lines).map(l => [l.pv[0], { wp: winChance(l.cp), pv: l.pv }]));
  if (t !== turn || p !== cur) return;
  if (!moves.size) return analysisFailed();
  for (const u of new Set([uci, p.played])) if (u && !moves.has(u)) {
    const c = new Chess(p.fen); c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    const [r] = await engine.look(c.fen(), 300000, 1, true);
    if (t !== turn || p !== cur) return;
    if (!r) return analysisFailed();
    moves.set(u, { wp: winChance(-r.cp), pv: [u, ...r.pv] });
  }
  if (t !== turn || p !== cur) return;
  const ranked = [...moves].sort((a, b) => b[1].wp - a[1].wp), top = ranked[0][1].wp, loss = u => Math.max(0, top - moves.get(u).wp);
  const out = $('result'), best = ranked[0][0]; out.replaceChildren();
  if (uci) {
    const l = loss(uci), v = verdict(l);
    recordAttempt(p, uci);
    const first = p.score == null;
    if (uci === p.played) count('attempt-original');
    if (first) { p.score = score(l); answered++; points += p.score; status(); }
    if (v[1] !== 'g') {
      count(first ? 'attempt-first-miss' : 'attempt-retry-miss');
      p.missed = uci;
      shown = new Chess(p.fen); marks = mark(p.last, 'last'); state = 'play';
      out.append(el('p', 'Not quite, try again', 'verdict y'));
      if (uci === p.played) out.append(el('p', p.shared ? 'That’s the move played in the original game.' : 'That’s the move you played in this game.'));
      playControls(p); draw(); return;
    }
    count(first ? 'solve-first' : 'solve-retry');
    out.append(el('p', `${v[0]} · ${score(l)}/100`, 'verdict g')); marks = mark(uci, 'good');
  }
  else { count(p.attempts.size ? 'reveal-after-try' : 'reveal-direct'); out.append(el('p', `The best move is ${san(p.fen, best)}.`, 'verdict')); play(best); marks = mark(best, 'good'); }
  const list = ranked.slice(0, 3).map(r => r[0]); for (const u of [uci, p.played]) if (u && !list.includes(u)) list.push(u);
  list.forEach((u, i) => {
    const row = el('div', null, 'row'), who = u === uci && u === p.played ? (p.shared ? ' (you, and in the game)' : ' (you, now and in the game)') : u === uci ? (p.shared ? ' (you)' : ' (you, now)') : u === p.played ? (p.shared ? ' (played in the game)' : ' (you, in the game)') : '';
    row.append(el('span', (i < 3 ? `${i + 1}. ` : '') + san(p.fen, u) + who), el('span', `${score(loss(u))}/100`, verdict(loss(u))[1])); out.append(row);
  });
  const bestPv = moves.get(best).pv, n = sanLine(p.fen, bestPv, 7).length;
  out.append(el('p', 'Best line: ' + sanLine(p.fen, bestPv, 7).join(' ')));
  if (p.missed) out.append(el('p', 'After your last miss · ' + sanLine(p.fen, moves.get(p.missed).pv, 5).join(' ')));
  if (!p.shared) { const a = el('a', `Open the game on ${session.site === 'lichess' ? 'Lichess' : 'Chess.com'}`); a.href = p.game.url(p.ply); a.onclick = () => count('review-game'); a.target = '_blank'; a.rel = 'noopener'; out.append(a); }
  let at = uci === best || !uci ? 1 : 0;
  const step = d => {
    if (!p.reviewed && at + d >= 0 && at + d <= n) { count('review-line'); p.reviewed = true; }
    at = Math.max(0, Math.min(n, at + d)); shown = new Chess(p.fen); for (const u of bestPv.slice(0, at)) shown.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); marks = at ? mark(bestPv[at - 1], 'good') : mark(p.last, 'last'); draw(); };
  const go = button('Next puzzle', nextPuzzle, 'primary'); $('controls').replaceChildren(go, button('◀ Best line', () => step(-1)), button('Best line ▶', () => step(1)), shareButton(p));
  state = 'done'; draw(); go.focus({ preventScroll: true }); status();
}
function status(text, error) {
  const s = session, box = $('status'); box.className = error ? 'error' : '';
  if (text) { box.textContent = text; return; }
  const summary = answered ? `${answered} played · first-try average ${Math.round(points / answered)}/100` : '';
  if (!s) { box.textContent = summary; return; }
  if (!cur && s.error && !s.found) return status(s.error.message, true);
  if (!cur && s.finished) return status(!s.total ? 'No standard games found for this player.' : s.found ? 'That is every position found in your games. Press Get puzzles to go again.' : 'No matching mistakes found. Try another phase or loosen the filters.');
  if (!cur) return status(s.total ? `Finding puzzles… ${s.scanned} game${s.scanned === 1 ? '' : 's'} checked` : 'Loading games…');
  box.textContent = (summary ? summary + ' · ' : '') + `${s.found} position${s.found === 1 ? '' : 's'} found so far`;
}
$('form').onsubmit = e => {
  e.preventDefault(); const user = $('user').value.trim().replace(/^@/, ''), site = $('site').value; if (!user) return;
  try { localStorage.chessBlunders = JSON.stringify({ user, site }); } catch {}
  startSession(user, site, autoStart ? 'auto' : 'manual');
};
function startSession(user, site, reason = 'filter') {
  count('start-' + reason + (site === 'lichess' ? '-lichess' : '-chesscom'));
  stop(); clearLink();
  const s = session = new Session(user, site); cur = null; answered = points = 0; $('intro').hidden = true;
  s.started = performance.now(); s.delivered = 0;
  s.changed = () => { if (s === session) status(); };
  status('Loading games…'); engine.start().then(() => s.run()).catch(err => { if (s === session) { count('error-engine'); session = null; status(err.message || 'Something went wrong. Reload the page.', true); } });
  next();
}
/* ---------- Settings panel ---------- */
function saveSettings(restart) {
  const { phase, ...persistent } = settings;
  try { localStorage.chessBlundersSettings = JSON.stringify(persistent); } catch {}
  if (!session) return;
  if (restart) startSession(session.user, session.site); else { session.widen(); session.rouse(); session.deliver(); }
}
$('phase').onchange = () => { settings.phase = $('phase').value;
  count(({ Opening: 'filter-opening', Middlegame: 'filter-middle', Endgame: 'filter-end' })[settings.phase] || 'filter-all'); saveSettings(true); };
function drawSettings() {
  $('phase').value = settings.phase;
  const box = $('options'); box.replaceChildren();
  for (const [k, [label, opts]] of Object.entries(OPTIONS)) {
    const l = el('label', label), i = el('select'); i.id = 'opt-' + k; l.htmlFor = i.id;
    for (const [v, t] of opts) i.append(new Option(t, v, false, v === settings[k]));
    i.onchange = () => { count('setting-' + k); settings[k] = +i.value; saveSettings(k === 'least' || k === 'recent'); };       // a new size limit means scanning again
    box.append(l, i);
  }
  const f = el('fieldset'); f.append(el('legend', 'Time controls'));
  for (const [k, t] of Object.entries(SPEEDS)) {
    const l = el('label'), i = el('input'); i.type = 'checkbox'; i.checked = settings.speeds.includes(k); i.value = k; l.append(i, ' ' + t); f.append(l);
    i.onchange = () => {
      const on = [...f.querySelectorAll('input:checked')].map(x => x.value);
      if (!on.length) { i.checked = true; return; }                                      // keep at least one
      count('setting-speed'); settings.speeds = on; saveSettings(true);
    };
  }
  box.append(f);
}
$('reset').onclick = () => { count('setting-reset'); Object.assign(settings, DEFAULTS); drawSettings(); saveSettings(true); };
drawSettings();

try { const m = JSON.parse(localStorage.chessBlunders); $('user').value = m.user; $('site').value = m.site; } catch {}
for (const id of ['settings', 'game-details', 'feedback']) {
  $(id).ontoggle = () => { if ($(id).open) count('open-' + id); };
}
let autoStart = true;
window.addEventListener('hashchange', openLink);
if (!openLink() && $('user').value) $('form').requestSubmit();
autoStart = false;

$('feedback-form').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget, send = form.querySelector('button'), note = $('feedback-status');
  if (send.disabled || form.elements.botcheck.checked) return;
  note.className = '';
  if (!$('message').value.trim()) {
    note.textContent = 'Please write a message first.';
    $('message').focus();
    return;
  }
  const body = new FormData(form);
  if (!body.get('email')) body.delete('email');
  send.disabled = true;
  count('feedback-submit');
  note.textContent = 'Sending…';
  try {
    const response = await fetch(form.action, {
      method: 'POST', headers: { Accept: 'application/json' }, body, referrerPolicy: 'no-referrer'
    });
    if (!response.ok || !(await response.json()).success) throw new Error();
    if ($('message').value === body.get('message') && $('reply').value === (body.get('email') || '')) form.reset();
    count('feedback-success');
    note.textContent = 'Thanks, your feedback was sent.';
  } catch {
    count('feedback-failure');
    note.className = 'error';
    note.textContent = 'Couldn’t send feedback. Your message is still here. Please try again.';
  } finally {
    send.disabled = false;
  }
};
