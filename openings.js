// Opening report: finds the first slip in each game's opening, then groups games by opening. No page code here.
import { Chess } from './vendor/chess.js';
export const MOVES = 12;                                       // how far into each game the report looks
const QUICK = 15000, MIDDLE = 60000, CHECK = 250000;           // engine positions searched: first pass, a check of likely slips, then close calls

/* Lichess names look like "Caro-Kann Defense: Advance Variation"; Chess.com gives a link ending "Caro-Kann-Defense-Advance-Variation-3...Bf5". */
export function family(name) {
  return name?.split(/[:,]/)[0].trim() || 'Other openings';
}
export function nameFromLink(url) {
  const t = url?.split('/openings/')[1]?.replace(/-?\d+\..*$/, '').replace(/-/g, ' ').replace('Caro Kann', 'Caro-Kann');
  return t?.match(/^.*?\b(Defense|Gambit|Game|Opening|Attack|System)\b/)?.[0] ?? t;
}
/* Finds the player's first opening move that gives up at least `least` points of winning chance. */
export async function firstSlip(g, engine, cache, winChance, least, stopped) {
  const c = new Chess(), mine = g.color === 'white' ? 0 : 1, seen = [];
  const look = (fen, nodes) => {
    const k = nodes + fen.split(' ').slice(0, 4).join(' ');
    if (!cache.has(k)) cache.set(k, engine.look(fen, nodes).then(r => r[0]));
    return cache.get(k);
  };
  let last = null, slip = null;
  for (let ply = 0; ply < Math.min(g.moves.length, MOVES * 2) && !stopped(); ply++) {
    const fen = c.fen(); let m;
    try { m = c.move(g.moves[ply]); } catch { return null; }
    if (ply % 2 === mine) {
      seen.push(fen);
      const cost = async nodes => {
        const a = await look(fen, nodes); if (!a || a.pv[0] === m.lan) return 0;
        const b = await look(c.fen(), nodes); return b ? winChance(a.cp) - winChance(-b.cp) : 0;
      };
      if (await cost(QUICK) >= least - 2) {
        let loss = await cost(MIDDLE);
        if (loss > least - 4 && loss < least + 6) loss = await cost(CHECK);
        if (loss >= least) { slip = { ply, fen, last, played: m.lan, san: m.san, loss }; break; }
      }
    }
    last = m.lan;
  }
  return { game: g, slip, seen, length: Math.ceil(Math.min(g.moves.length, MOVES * 2) / 2) };
}
const key = fen => fen.split(' ').slice(0, 4).join(' ');
/* One entry per color and opening, most played first. */
export function group(results) {
  const by = new Map();
  for (const r of results) {
    const id = r.game.color + '|' + family(r.game.opening);
    if (!by.has(id)) by.set(id, { color: r.game.color, name: family(r.game.opening), games: [] });
    by.get(id).games.push(r);
  }
  return [...by.values()].map(o => {
    const n = o.games.length, spots = new Map();
    for (const r of o.games) if (r.slip) {
      const k = key(r.slip.fen); if (!spots.has(k)) spots.set(k, { ...r.slip, game: r.game, slips: [] });
      spots.get(k).slips.push(r.slip);
    }
    for (const [k, s] of spots) { s.reached = o.games.filter(r => r.seen.some(f => key(f) === k)).length; s.cost = s.slips.reduce((a, x) => a + x.loss, 0); }
    // The typical game: half the games slip by this move. A game without a slip counts as later than any slip.
    const at = o.games.map(r => r.slip ? Math.floor(r.slip.ply / 2) + 1 : Infinity).sort((a, b) => a - b);
    return { ...o, score: o.games.reduce((a, r) => a + r.game.result, 0) / n, typical: at[Math.floor((n - 1) / 2)],
      clean: o.games.filter(r => !r.slip).length, spots: [...spots.values()].sort((a, b) => b.cost - a.cost) };
  }).sort((a, b) => b.games.length - a.games.length);
}
