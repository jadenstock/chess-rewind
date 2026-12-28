import { Chess } from './vendor/chess.js';

const $ = id => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const button = (text, fn, cls) => { const b = el('button', text, cls); b.type = 'button'; b.onclick = fn; return b; };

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
      const job = { fen, nodes, lines, done, exact: {}, any: {} };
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
      const src = Object.keys(j.exact).length ? j.exact : j.any;
      this.job = null; j.done(Object.keys(src).sort((a, b) => a - b).map(k => src[k])); this.pump(); return;
    }
    const s = line.match(/ score (cp|mate) (-?\d+)/), pv = line.match(/ pv (.+)$/);
    if (!s || !pv) return;
    const n = +s[2], k = +(line.match(/ multipv (\d+)/)?.[1] ?? 1);
    const r = { cp: s[1] === 'cp' ? n : (n > 0 ? 10000 - n : -10000 - n), mate: s[1] === 'mate' ? n : null, pv: pv[1].trim().split(/\s+/) };
    j.any[k] = r;
    if (!/(lower|upper)bound/.test(line)) j.exact[k] = r;   // bounds come with cut-off lines, so prefer exact scores
  }
}
const engine = new Engine();                                   // scores the player's answers
const scanners = Array.from({ length: (navigator.hardwareConcurrency || 2) >= 6 ? 2 : 1 }, () => new Engine());

/* ---------- Games: {id, url, moves[], color, rating, speed, time} ---------- */
class Shown extends Error {}
async function get(url, headers) {
  let r; try { r = await fetch(url, { headers }); } catch { throw new Shown('Could not reach the chess site. Check your connection and try again.'); }
  if (r.status === 404) throw new Shown('No player with that username. Check the spelling and the site.');
  if (r.status === 429) throw new Shown('The chess site is asking for a pause. Wait a minute, then try again.');
  if (!r.ok) throw new Shown(`The chess site returned an error (${r.status}). Try again later.`);
  return r;
}
async function* lichessGames(user) {
  let until = '';
  for (;;) {
    const r = await get(`https://lichess.org/api/games/user/${encodeURIComponent(user)}?max=100&perfType=bullet,blitz,rapid,classical${until}`, { Accept: 'application/x-ndjson' });
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader(); let buf = '', n = 0, last = 0;
    for (;;) {
      const { done, value } = await reader.read(); buf += done ? '\n' : value;
      const lines = buf.split('\n'); buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const g = JSON.parse(line); n++; last = g.createdAt;
        const color = g.players.white.user?.id === user.toLowerCase() ? 'white' : 'black', p = g.players[color];
        if (g.variant === 'standard' && g.moves) yield { id: g.id, url: ply => `https://lichess.org/${g.id}/${color}#${ply}`, moves: g.moves.split(' '), color, rating: p.rating, speed: g.speed, time: g.createdAt };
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
      if (g.rules !== 'chess' || !g.pgn) continue;
      const c = new Chess(); try { c.loadPgn(g.pgn); } catch { continue; }
      const color = g.white.username.toLowerCase() === user.toLowerCase() ? 'white' : 'black';
      n++; yield { id: g.url, url: () => g.url, moves: c.history(), color, rating: g[color].rating, speed: g.time_class, time: g.end_time * 1000 };
    }
    if (n >= 100) { n = 0; yield null; }
  }
}

/* ---------- Picking: recent games, and games from near the current rating, come up more ---------- */
const DAY = 864e5;
const relevance = (g, now) => .5 ** ((Date.now() - g.time) / DAY / 120) * .5 ** (Math.abs((g.rating || 0) - (now[g.speed] || 0)) / 100);
function sample(list, weight) {
  const w = list.map(weight), total = w.reduce((a, b) => a + b, 0); let r = Math.random() * total;
  let i = w.findIndex(x => (r -= x) <= 0); if (i < 0) i = list.length - 1;
  return list.splice(i, 1)[0];
}

/* ---------- A session scans games in the background and collects positions ---------- */
const QUICK = 15000, CHECK = 250000;                           // engine positions searched: first pass, then a check of likely blunders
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
          if (value.moves.length < 10) continue;
          this.now[value.speed] ??= value.rating; this.games.push(value); this.total++;
          if (this.games.length === 20) this.wake?.();
        }
      } catch (e) { this.ended = true; this.error = e instanceof Shown ? e : new Shown('Something went wrong while loading games. Try again.'); }
      finally { this.loading = null; this.wake?.(); }
    })();
  }
  async run() {
    this.load(); await new Promise(r => this.wake = r); this.wake = null;
    await Promise.all(scanners.map(e => this.work(e)));
    if (this.stopped) return;
    this.finished = true; this.deliver(); this.changed?.();
  }
  async work(engine) {
    while (!this.stopped) {
      if (this.pool.length >= 15) { await new Promise(r => this.resume.push(r)); continue; }   // enough ready: let the device rest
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
      const [here] = await engine.look(fens[i], QUICK); if (!here) { prev = null; continue; }
      const p = i - 1;
      if (prev && p % 2 === mine && winChance(prev.cp) >= 25 && prev.pv[0] !== ucis[p] && winChance(prev.cp) - winChance(-here.cp) >= 12) {
        const [a] = await engine.look(fens[p], CHECK), [b] = await engine.look(fens[i], CHECK);
        const loss = a && b ? winChance(a.cp) - winChance(-b.cp) : 0;
        if (loss >= 15 && a.pv[0] !== ucis[p] && !this.stopped) {
          this.found++; this.pool.push({ game: g, ply: p, fen: fens[p], last: ucis[p - 1], played: ucis[p], loss }); this.deliver(); this.changed?.();
        }
      }
      prev = here;
    }
  }
  /* Variety: avoid the last few games, waiting a few seconds for a position from another game if need be. */
  fresh() { return this.pool.filter(p => !this.recent.includes(p.game.id)); }
  deliver(settle) { if (this.waiting && (this.finished || this.fresh().length || (settle && this.pool.length))) { const w = this.waiting; this.waiting = null; w(this.pop()); } }
  pop() {
    const from = this.fresh().length ? this.fresh() : [...this.pool];
    const p = from.length ? sample(from, x => x.loss * relevance(x.game, this.now)) : null;
    if (p) { this.pool.splice(this.pool.indexOf(p), 1); this.recent = [p.game.id, ...this.recent].slice(0, 4); }
    this.rouse(); return p;
  }
  rouse() { for (const r of this.resume.splice(0)) r(); }
  next() { return new Promise(r => { this.waiting = r; this.deliver(); setTimeout(() => { if (this.waiting === r) this.deliver(true); }, 4000); }); }
}

/* ---------- Board and quiz ---------- */
const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
let session = null, cur = null, sel = null, state = 'idle', shown = null, marks = {}, answered = 0, points = 0, turn = 0;
const mark = (uci, cls) => uci ? { [uci.slice(0, 2)]: cls, [uci.slice(2, 4)]: cls } : {};
function draw() {
  const board = $('board'), focus = document.activeElement?.dataset?.sq, flip = cur.game.color === 'black';
  const targets = sel ? shown.moves({ square: sel, verbose: true }).map(m => m.to) : [];
  board.textContent = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const f = flip ? 7 - x : x, r = flip ? y : 7 - y, sq = 'abcdefgh'[f] + (r + 1), p = shown.get(sq);
    const b = el('button', null, ((f + r) % 2 ? 'l' : 'd') + (sq === sel ? ' sel' : marks[sq] ? ' ' + marks[sq] : '') + (targets.includes(sq) ? ' to' : ''));
    b.type = 'button'; b.dataset.sq = sq; b.setAttribute('aria-label', sq + (p ? ` ${p.color === 'w' ? 'white' : 'black'} ${NAMES[p.type]}` : ''));
    if (p) { const i = el('img'); i.src = `pieces/${p.color}${p.type.toUpperCase()}.svg`; i.alt = ''; b.append(i); }
    b.onclick = () => click(sq); board.append(b); if (sq === focus) b.focus();
  }
}
function click(sq) {
  if (state !== 'play') return;
  if (sel) {
    const ms = shown.moves({ square: sel, verbose: true }).filter(m => m.to === sq);
    if (ms.length) { sel = null; answer((ms.find(m => m.promotion === 'q') || ms[0]).lan); return; }
  }
  const p = shown.get(sq); sel = p && p.color === shown.turn() && sel !== sq ? sq : null; draw();
}
const score = loss => Math.max(0, Math.min(100, Math.round(103.1668 * Math.exp(-0.04354 * loss) - 3.1669)));
const verdict = l => l <= 1 ? ['Best move', 'g'] : l <= 5 ? ['Good move', 'g'] : l <= 10 ? ['Not quite', 'y'] : l <= 20 ? ['Mistake', 'r'] : ['Blunder', 'r'];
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
  const s = session, t = ++turn; state = 'wait'; sel = null;
  $('controls').replaceChildren(); if (!cur) $('play').hidden = true; else $('result').replaceChildren(el('p', 'Finding the next position…', 'muted'));
  const p = await s.next(); if (s !== session || t !== turn) return;
  if (!p) {
    cur = null; $('play').hidden = true; status(); return;
  }
  cur = p; shown = new Chess(p.fen); marks = mark(p.last, 'last'); state = 'play';
  p.lines = engine.look(p.fen, 600000, Math.min(4, shown.moves().length), true);   // start on the answer while they think
  $('play').hidden = false; $('turn').textContent = `${p.game.color === 'white' ? 'White' : 'Black'} to move. What do you play?`;
  $('meta').textContent = `Move ${shown.moveNumber()} · ${p.game.speed} game, ${new Date(p.game.time).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`;
  $('result').replaceChildren(); $('controls').replaceChildren(button('Show me', () => answer(null)), button('Skip', next)); draw(); status();
}
async function answer(uci) {
  const p = cur, t = turn; state = 'check';
  const play = u => { shown = new Chess(p.fen); shown.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); };
  if (uci) { play(uci); marks = mark(uci, 'last'); draw(); }
  $('controls').replaceChildren(); $('result').replaceChildren(el('p', 'Checking…', 'muted'));
  const moves = new Map((await p.lines).map(l => [l.pv[0], { wp: winChance(l.cp), pv: l.pv }]));
  for (const u of new Set([uci, p.played])) if (u && !moves.has(u)) {
    const c = new Chess(p.fen); c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    const [r] = await engine.look(c.fen(), 300000, 1, true); moves.set(u, { wp: winChance(-r.cp), pv: [u, ...r.pv] });
  }
  if (t !== turn || p !== cur) return;
  const ranked = [...moves].sort((a, b) => b[1].wp - a[1].wp), top = ranked[0][1].wp, loss = u => Math.max(0, top - moves.get(u).wp);
  const out = $('result'), best = ranked[0][0]; out.replaceChildren();
  if (uci) { const l = loss(uci), v = verdict(l); answered++; points += score(l); out.append(el('p', `${v[0]}: ${score(l)}/100`, 'verdict ' + v[1])); marks = mark(uci, l <= 5 ? 'good' : 'bad'); }
  else { out.append(el('p', `The best move is ${san(p.fen, best)}.`, 'verdict')); play(best); marks = mark(best, 'good'); }
  const list = ranked.slice(0, 3).map(r => r[0]); for (const u of [uci, p.played]) if (u && !list.includes(u)) list.push(u);
  list.forEach((u, i) => {
    const row = el('div', null, 'row'), who = u === uci && u === p.played ? ' (you, now and in the game)' : u === uci ? ' (you, now)' : u === p.played ? ' (you, in the game)' : '';
    row.append(el('span', (i < 3 ? `${i + 1}. ` : '') + san(p.fen, u) + who), el('span', `${score(loss(u))}/100`, verdict(loss(u))[1])); out.append(row);
  });
  const bestPv = moves.get(best).pv, n = sanLine(p.fen, bestPv, 7).length;
  out.append(el('p', 'Best line: ' + sanLine(p.fen, bestPv, 7).join(' ')));
  if (uci && loss(uci) > 5) out.append(el('p', 'After your move: ' + sanLine(p.fen, moves.get(uci).pv, 5).join(' ')));
  const a = el('a', `Open the game on ${session.site === 'lichess' ? 'Lichess' : 'Chess.com'}`); a.href = p.game.url(p.ply); a.target = '_blank'; a.rel = 'noopener'; out.append(a);
  let at = uci === best || !uci ? 1 : 0;
  const step = d => { at = Math.max(0, Math.min(n, at + d)); shown = new Chess(p.fen); for (const u of bestPv.slice(0, at)) shown.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); marks = at ? mark(bestPv[at - 1], 'good') : mark(p.last, 'last'); draw(); };
  const go = button('Next puzzle', next, 'primary'); $('controls').replaceChildren(go, button('◀ Best line', () => step(-1)), button('Best line ▶', () => step(1)));
  state = 'done'; draw(); go.focus({ preventScroll: true }); status();
}
function status(text, error) {
  const s = session, box = $('status'); box.className = error ? 'error' : '';
  if (text) { box.textContent = text; return; }
  if (!s) { box.textContent = ''; return; }
  if (!cur && s.error && !s.found) return status(s.error.message, true);
  if (!cur && s.finished) return status(!s.total ? 'No standard games found for this player.' : answered || s.found ? 'That is every position found in your games. Press Get puzzles to go again.' : 'No big mistakes found in these games.');
  if (!cur) return status(s.total ? `Looking for your blunders… ${s.scanned} game${s.scanned === 1 ? '' : 's'} checked` : 'Loading games…');
  box.textContent = (answered ? `${answered} played · average ${Math.round(points / answered)}/100 · ` : '') + `${s.found} position${s.found === 1 ? '' : 's'} found so far`;
}
$('form').onsubmit = e => {
  e.preventDefault(); const user = $('user').value.trim().replace(/^@/, ''), site = $('site').value; if (!user) return;
  try { localStorage.chessBlunders = JSON.stringify({ user, site }); } catch {}
  if (session) { session.stopped = true; session.rouse(); session.wake?.(); }
  const s = session = new Session(user, site); cur = null; answered = points = 0; $('intro').hidden = true;
  s.changed = () => { if (s === session) status(); };
  status('Loading games…'); engine.start().then(() => s.run()).catch(err => { if (s === session) { session = null; status(err.message || 'Something went wrong. Reload the page.', true); } });
  next();
};
try { const m = JSON.parse(localStorage.chessBlunders); $('user').value = m.user; $('site').value = m.site; $('form').requestSubmit(); } catch {}
