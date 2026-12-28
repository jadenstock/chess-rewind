// Teaching rules: verified reasons for a mistake, and plain wording for them. No engine calls here.
import {Chess} from './vendor/chess.js';
export const V={p:1,n:3,b:3,r:5,q:9,k:0}, NAME={p:'pawn',n:'knight',b:'bishop',r:'rook',q:'queen',k:'king'};
export const mv=u=>({from:u.slice(0,2),to:u.slice(2,4),promotion:u[4]});
const other=c=>c==='w'?'b':'w';
export const bal=(c,me)=>c.board().flat().reduce((s,p)=>s+(p?(p.color===me?1:-1)*V[p.type]:0),0);
// Static exchange by legal recaptures on one square, so pins and checks count.
export function see(c,sq){const t=c.get(sq),me=c.turn();if(!t||t.color===me)return 0;
 const from=c.attackers(sq,me);if(!from.length)return 0;
 from.sort((a,b)=>(V[c.get(a).type]||99)-(V[c.get(b).type]||99));      // cheapest first, king last
 for(const f of from){const promo=c.get(f).type==='p'&&/[18]/.test(sq[1]);
  try{c.move({from:f,to:sq,promotion:promo?'q':undefined})}catch{continue}   // pinned or otherwise illegal
  const g=V[t.type]+(promo?8:0)-see(c,sq);c.undo();return Math.max(0,g)}
 return 0;}
export function flip(fen){const f=fen.split(' ');f[1]=other(f[1]);f[3]='-';try{const c=new Chess(f.join(' '));return c.isAttacked(c.findPiece({type:'k',color:other(f[1])})[0],f[1])?null:c}catch{return null}}
export const pieces=(c,col)=>c.board().flat().filter(p=>p&&p.color===col);
// Play a line; report balance change at the last quiet point (no winning capture pending, not in check).
export function settle(fen,pv,me){const c=new Chess(fen),b0=bal(c,me);let d=0,quiet=null,san=[];
 for(const [i,u] of pv.slice(0,12).entries()){let m;try{m=c.move(mv(u))}catch{break}san.push(m.san);
  const pend=c.inCheck()||pieces(c,other(c.turn())).some(p=>see(c,p.square)>0);
  if(!pend||c.isCheckmate()){d=bal(c,me)-b0;quiet=i}}
 return{delta:quiet===null?bal(c,me)-b0:d,settled:quiet!==null,san}}
export function sanOf(fen,pv,n=6){const c=new Chess(fen),o=[];for(const u of pv.slice(0,n)){try{o.push(c.move(mv(u)).san)}catch{break}}return o}

/* fen: before; a: attempted uci; reply line: engine pv after a (starts with opponent's reply), mate from opponent's view; good: {move,pv} full line starting with the good move */
const MATE=3;   // longer mates are engine facts, not lessons
export function detect(fen,a,line,good){
 const P=new Chess(fen),me=P.turn(),op=other(me),A=new Chess(fen),am=A.move(mv(a)),R=line.pv[0],naive=[];
 const RB=new Chess(A.fen()),rm=RB.move(mv(R)),before=flip(fen);
 const base=q=>before?see(before,q):null;                         // what was already capturable before I moved
 const la=settle(fen,[a,...line.pv],me),lg=settle(fen,good.pv,me),drop=lg.delta-la.delta;
 // 1. mate
 if(line.mate>0&&line.mate<=MATE)naive.push({type:'mate',n:line.mate});
 // 2. my pieces that can be won right away
 for(const p of pieces(A,me)){if(p.type==='k')continue;const s=see(A,p.square);if(s<=0)continue;
  if(p.square===am.to){if(s>(am.captured?V[am.captured]:0))naive.push({type:'moved-into-capture',sq:p.square,piece:p.type,see:s});continue}
  const b=base(p.square);
  const guarded=P.attackers(p.square,me).includes(am.from), still=A.attackers(p.square,me).includes(am.to);
  if(guarded&&!still&&b!==null&&s>b)naive.push({type:'removed-defender',sq:p.square,piece:p.type,mover:am.piece,from:am.from,see:s});
  else if(b!==null&&b>0)naive.push({type:'left-attacked',sq:p.square,piece:p.type,see:s});
  else if(b!==null)naive.push({type:'opened-line',mover:am.piece,from:am.from,clear:A.attackers(p.square,op).some(q=>q!==am.to&&!P.attackers(p.square,op).includes(q)),sq:p.square,piece:p.type,see:s});}
 // 3. fork by the reply: the piece that moved hits two things it can profitably take
 const hits=pieces(RB,me).filter(p=>RB.attackers(p.square,op).includes(rm.to)).filter(p=>{if(p.type==='k')return true;const f=flip(RB.fen());return f?see(f,p.square)>0:V[p.type]>V[rm.piece]});
 if(hits.length>=2)naive.push({type:'fork',by:rm.piece,sq:rm.to,targets:hits.map(h=>({sq:h.square,piece:h.type}))});
 // 3b. discovered attack: the reply steps off a line, and the piece behind it now hits something of mine
 for(const p of pieces(RB,me)){if(p.type==='k')continue;
  for(const s of RB.attackers(p.square,op)){if(s===rm.to||!'brq'.includes(RB.get(s).type)||A.attackers(p.square,op).includes(s))continue;
   naive.push({type:'discovered',by:rm.piece,sq:p.square,piece:p.type,from:s,slider:RB.get(s).type})}}
 // 4. opportunity: the good move wins something that the attempt leaves behind
 if(good.mate>0&&good.mate<=MATE)naive.push({type:'missed-mate',n:good.mate});
 const gc=new Chess(fen).move(mv(good.move));
 if(gc.captured&&see(P,gc.to)>0)naive.push({type:'missed-capture',sq:gc.to,piece:gc.captured,see:see(P,gc.to)});

 // Gates: the reply must carry out the idea, the settled line must cost material, and the good move must avoid it.
 const G=new Chess(fen);G.move(mv(good.move));
 const ok=[],no=[];
 for(const f of naive){const why=[];
  if(f.type==='mate'){if(good.mate<0)why.push('good move is mated too')}
  else if(['moved-into-capture','left-attacked','removed-defender','opened-line'].includes(f.type)){
   if(rm.to!==f.sq||!rm.captured)why.push('best reply does something else');
   if(line.mate>0&&line.mate<=MATE)why.push('mate matters more');
   if(la.delta>-1)why.push('line does not lose material');
   if(drop<1)why.push('good move ends no better in material');
   if(f.type!=='moved-into-capture'){const q=G.get(f.sq);if(q&&q.color===me&&see(G,f.sq)>0)why.push('good move leaves it hanging too')}
  }else if(f.type==='fork'){
   if(line.mate>0&&line.mate<=MATE)why.push('mate matters more');
   const cap=line.pv.slice(1).findIndex((u,i)=>i%2===1&&u.slice(0,2)===f.sq&&f.targets.some(t=>t.sq===u.slice(2,4)));
   if(cap>=0&&line.pv.slice(1,cap+1).some((u,i)=>i%2===0&&u.slice(2,4)===f.sq))why.push('forking piece is traded off first');
   if(cap<0)why.push('forking piece never takes a target');
   if(la.delta>-1||drop<1)why.push('no net material cost');
   const g=new Chess(G.fen());let can=null;try{can=g.move(mv(R))}catch{}
   if(can&&see(g,f.sq)<=0&&f.targets.every(t=>g.get(t.sq)?.color===me))why.push('fork still possible after good move');
  }else if(f.type==='discovered'){
   if(line.mate>0&&line.mate<=MATE)why.push('mate matters more');
   const hit=line.pv.slice(0,6).findIndex((u,i)=>i>0&&i%2===0&&u.slice(0,2)===f.from&&u.slice(2,4)===f.sq);
   if(hit<0||line.pv.slice(1,hit).some(u=>u.slice(0,2)===f.sq||u.slice(2,4)===f.from))why.push('uncovered piece never takes the target');
   if(la.delta>-1||drop<1)why.push('no net material cost');
  }else if(f.type==='missed-mate'){if(line.mate<0)why.push('attempt mates too')}
  else if(f.type==='missed-capture'){
   if(good.mate>0&&good.mate<=MATE)why.push('mate matters more');
   if(lg.delta<1)why.push('capture does not keep material');
   if(drop<1)why.push('attempt wins as much');
   if(f.see<=drop/2)why.push('too small to explain the difference');}
  (why.length?no:ok).push(why.length?{...f,why}:f)}
 const order=['mate','moved-into-capture','discovered','fork','removed-defender','opened-line','left-attacked','missed-mate','missed-capture'];
 // Lead with the finding that costs most; the fixed order only breaks ties.
 const worth=f=>f.type==='mate'?100:f.type==='missed-mate'?8.5:f.type==='fork'?f.targets.map(t=>t.piece==='k'?99:V[t.piece]).sort((x,y)=>x-y).at(-2):f.type==='discovered'?V[f.piece]:f.see??0;
 const by=l=>[...l].sort((x,y)=>worth(y)-worth(x)||order.indexOf(x.type)-order.indexOf(y.type));
 return{naive:by(naive),label:by(ok)[0]??null,rejected:no,delta:la.delta,goodDelta:lg.delta,drop,reply:rm.san,replyCaptures:!!rm.captured,attempt:am.san,good:gc.san,line:la.san.slice(0,8),goodLine:lg.san.slice(0,7)}}

/* ---------- Wording ---------- */
const list = a => a.length < 3 ? a.join(' and ') : a.slice(0, -1).join(', ') + ' and ' + a.at(-1);
export const missed = f => !!f?.type.startsWith('missed');          // these name the solution, so keep them until it is solved
export function find(fen, move, line, good) {
  try { return line?.pv.length && good.pv.length ? detect(fen, move, line, good) : null; } catch { return null; }
}
/* A question that points at the idea without answering it. */
export function question(d, fen, move) {
  const f = d?.label, p = NAME[new Chess(fen).get(move.slice(0, 2)).type];
  switch (f?.type) {
    case 'mate': return 'How safe is the king now?';
    case 'moved-into-capture': return `Is the ${p} safe on ${f.sq}?`;
    case 'removed-defender': return `The ${p} left ${f.from}. What was it guarding there?`;
    case 'opened-line': return `The ${p} left ${f.from}. What was it blocking?`;
    case 'left-attacked': return 'Was one of the pieces already in danger before this move?';
    case 'fork': return 'Can one move attack two things at once?';
    case 'discovered': return 'Which of your pieces would attack something if the piece in front of it moved?';
    default: return 'What does this move allow?';
  }
}
/* {what, remember}: only for a verified finding. */
export function lesson(d) {
  const f = d?.label; if (!f) return null;
  switch (f.type) {
    case 'mate': return { what: f.n === 1 ? `${d.reply} is checkmate.` : `${d.reply} forces checkmate in ${f.n}.`, remember: 'Before you move, look at every check your opponent could give.' };
    case 'moved-into-capture': return { what: `The ${NAME[f.piece]} can be taken on ${f.sq}, and you don’t get enough back for it.`, remember: 'Before you move, ask what can capture on that square.' };
    case 'removed-defender': return { what: `Your ${NAME[f.mover]} on ${f.from} was guarding the ${NAME[f.piece]} on ${f.sq}. Once it left, ${d.reply} was possible.`, remember: 'Before you move a piece, ask what it was guarding.' };
    case 'opened-line': return { what: `Your ${NAME[f.mover]} on ${f.from} was blocking an attack on the ${NAME[f.piece]} on ${f.sq}.`, remember: 'Before you move a piece, look at what is lined up behind it.' };
    case 'left-attacked': return { what: `Your ${NAME[f.piece]} on ${f.sq} was already in danger, and this move didn’t fix that.`, remember: 'Start each turn by asking what your opponent is threatening.' };
    case 'fork': return { what: `The ${NAME[f.by]} on ${f.sq} attacks ${list(f.targets.map(t => `the ${NAME[t.piece]} on ${t.sq}`))} at once.`, remember: 'Look for squares where one enemy piece could hit two of yours.' };
    case 'discovered': return { what: `When the ${NAME[f.by]} moves away, the ${NAME[f.slider]} on ${f.from} attacks your ${NAME[f.piece]} on ${f.sq}.`, remember: 'Notice enemy pieces lined up with yours, even when something is in between.' };
    case 'missed-capture': return { what: `The ${NAME[f.piece]} on ${f.sq} could be won with ${d.good}.`, remember: 'Check every capture before you settle on a move.' };
    case 'missed-mate': return { what: f.n === 1 ? `${d.good} is checkmate.` : `${d.good} forces checkmate in ${f.n}.`, remember: 'Check every check before you settle on a move.' };
  }
}
/* Plain facts about a line when there is no verified reason. */
export function outcome(fen, pv, me, mate) {
  if (mate > 0) return `Your opponent has a forced checkmate in ${mate}.`;
  const s = settle(fen, pv.slice(0, 8), me);
  if (s.settled && s.delta <= -1) return `By the end of this line you are ${-s.delta} point${s.delta === -1 ? '' : 's'} of material worse off. (Pawn 1, knight or bishop 3, rook 5, queen 9.)`;
  return s.settled ? 'You haven’t lost material by the end of this line, but Stockfish still thinks you had something much better.'
    : 'The fight isn’t over where this line stops. Play it on and watch what changes.';
}
/* First hint: the kind of idea to look for. Each one is checked on the board, never guessed. */
export function theme(fen, best) {
  const c = new Chess(fen), me = c.turn(), to = best.pv[0].slice(2, 4), g = new Chess(fen), m = g.move(mv(best.pv[0]));
  if (best.mate > 0 && best.mate <= MATE) return 'There is a forced checkmate here. Look at your checks.';
  if (m.captured && see(c, to) >= 2) return 'Something of your opponent’s can be won. Look at your captures.';
  const threat = flip(fen);
  if (threat && pieces(c, me).some(p => p.type !== 'k' && see(threat, p.square) >= 2 && !(g.get(p.square)?.color === me && see(g, p.square) > 0))) return 'One of your pieces is in danger. Which one?';
  if (g.isCheck()) return 'Look at your checks.';
  return null;
}
