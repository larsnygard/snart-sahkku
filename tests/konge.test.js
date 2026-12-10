/* SnartSáhkku — testar av KONGE.1 (engines/konge1.js)
 *  1. kopien hans (clone) tek vare på Nesseby-flagget, som serialize ikkje gjer
 *  2. han vel berre lovlege trekk og spelar heile parti mot FLOKK utan feil
 *  3. han slår FLOKK (nivå 3) i begge regelvariantane — søket skal vere
 *     sterkare enn regelspelaren han byggjer på (benk: 100–0 i begge)
 *  4. scoreFen gjev eit tal i [-1, 1] (stillingsvurderinga i appen)
 * Deterministisk: terningane kjem frå ein frø-styrt generator. */
'use strict';
const path = require('path');
global.SS = require(path.join(__dirname, '..', 'js', 'engine.js'));
require(path.join(__dirname, '..', 'js', 'fen.js'));
global.CPU = require(path.join(__dirname, '..', 'js', 'cpu.js'));
const SS = global.SS, CPU = global.CPU;
const K = require(path.join(__dirname, '..', 'engines', 'konge1.js')).exported;

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; }
  else { fail++; console.log('FAIL: ' + msg); }
}
function rng(seed) {
  return function () { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
}

// 1. Nesseby følgjer med inn i søket
{
  const st = SS.newGame({ first: 0, nesseby: true });
  st.phase = 'move'; st.dice = ['X', 'III', 'II']; st.used = [false, false, false];
  const ends = K.turnEnds(st, 0);
  ok(ends.length > 0 && ends.every(e => e.st.nesseby === true),
     'sluttstillingane i søket er framleis Nesseby');
}

// 2 + 3. heile parti mot FLOKK, begge sider, begge regelvariantar
function play(seed, kongeSide, nesseby) {
  const r = rng(seed);
  const st = SS.newGame({ first: seed % 2, nesseby });
  let illegal = 0;
  for (let ply = 0; ply < 600 && st.winner == null; ply++) {
    if (st.phase === 'roll') { SS.roll(st, r); st.phase = 'move'; }
    const lm = SS.legalMoves(st, st.turn);
    if (!lm.length) {
      if (SS.canRerollX(st)) { SS.rerollX(st, r); st.phase = 'move'; continue; }
      SS.passRemaining(st); continue;
    }
    const mv = st.turn === kongeSide ? K.chooseMove(st) : CPU.pick(st, 3);
    if (!mv || !lm.some(m => m.pid === mv.pid && m.kind === mv.kind && m.v === mv.v &&
                              m.dir === mv.dir && m.to === mv.to)) { illegal++; break; }
    SS.applyMove(st, mv); SS.settle(st);
  }
  return { winner: st.winner, illegal };
}
let wins = 0, games = 0, illegal = 0;
for (let s = 1; s <= 6; s++) {
  for (const nb of [false, true]) {
    const side = s % 2;
    const g = play(s, side, nb);
    games++; illegal += g.illegal;
    if (g.winner === side) wins++;
  }
}
ok(illegal === 0, 'KONGE.1 vel berre lovlege trekk (' + illegal + ' ulovlege)');
ok(wins >= games - 1, 'KONGE.1 slår FLOKK nivå 3: ' + wins + '/' + games);

// 4. stillingsvurdering
const v = K.scoreFen('g-g-g-g-g-g-g-g-g-g-g-g-g-g-g/.-.-.-d-.-.-.-N-.-.-.-q-.-.-./m-m-m-m-m-m-m-m-m-m-m-m-m-m-m w roll - 000 H2 0:0 0 *');
ok(Number.isFinite(v) && v >= -1 && v <= 1, 'scoreFen i [-1, 1] (' + v + ')');

console.log('konge: ' + pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);
