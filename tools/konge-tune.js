#!/usr/bin/env node
/* konge-tune — SPSA-innstilling av vurderingsvektene til KONGE (engines/konge1.js).
 *
 * KONGE har ikkje noko nett å trene; styrken ligg i ~14 vekter (soldier,
 * queenThreat, cohesion …). SPSA (Spall 1992, same metode som vert brukt til å
 * stille inn klassiske sjakkmotorar) finn betre vekter ved å la to variantar
 * spele mot kvarandre:
 *
 *   θ+ = θ + c·Δ,  θ− = θ − c·Δ   (Δ = tilfeldig ±1 per vekt)
 *   r  = poeng(θ+) − poeng(θ−)    over B parvise parti
 *   θ ← θ + a · r/(2c) · Δ
 *
 * Kvart par er to parti med SAME terningfrø og bytte sider, so terningflaks
 * jamnar seg ut. Vektene vert stilte i relativ skala (kvar vekt / startverdien),
 * so ein perturbasjon er ±c prosent uansett om vekta er 6 eller 2500.
 *
 *   node tools/konge-tune.js --hours 9                 # still inn (held fram om state finst)
 *   node tools/konge-tune.js --verify 400              # nye vekter mot KONGE.1, 400 parti
 *   node tools/konge-tune.js --emit konge2 --name KONGE.2   # lag engines/konge2.js
 *
 * Opsjonar: --workers N (standard: kjernar − 1), --pairs B (parvise parti per
 * runde, standard: = arbeidarar), --out DIR (standard runs/konge-tune),
 * --nesseby-frac F (del parti i Nesseby, standard 0.5), --seed S.
 * Avbrot (Ctrl-C) er trygt: tilstanden vert skriven etter kvar runde.
 */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const ROOT = path.join(__dirname, '..');

// ---------------------------------------------------------------- arbeidar
if (!isMainThread) {
  global.SS = require(path.join(ROOT, 'js', 'engine.js'));
  require(path.join(ROOT, 'js', 'fen.js'));
  global.CPU = require(path.join(ROOT, 'js', 'cpu.js'));
  const K = require(path.join(ROOT, 'engines', workerData.engine)).exported;
  const SS = global.SS;
  function rng(seed) {
    let s = seed >>> 0 || 1;
    return function () { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  }
  // eitt parti: w[0] spelar side 0, w[1] side 1; 1 / 0 / 0.5 for side 0
  function game(w, seed, nesseby) {
    const r = rng(seed);
    const st = SS.newGame({ first: seed % 2, nesseby });
    for (let ply = 0; ply < 700 && st.winner == null; ply++) {
      if (st.phase === 'roll') { SS.roll(st, r); st.phase = 'move'; }
      const lm = SS.legalMoves(st, st.turn);
      if (!lm.length) {
        if (SS.canRerollX(st)) { SS.rerollX(st, r); st.phase = 'move'; continue; }
        SS.passRemaining(st); continue;
      }
      K.opts.W = w[st.turn];
      const mv = K.chooseMove(st) || lm[0];
      SS.applyMove(st, mv); SS.settle(st);
    }
    return st.winner == null ? 0.5 : (st.winner === 0 ? 1 : 0);
  }
  parentPort.on('message', (job) => {
    // par: A spelar side 0 i fyrste parti, side 1 i andre — same frø
    const g1 = game([job.a, job.b], job.seed, job.nesseby);
    const g2 = game([job.b, job.a], job.seed, job.nesseby);
    parentPort.postMessage({ id: job.id, scoreA: g1 + (1 - g2) });   // 0..2
  });
  return;
}

// ---------------------------------------------------------------- hovudtråd
function args() {
  const a = process.argv.slice(2), o = {};
  for (let i = 0; i < a.length; i++) {
    if (!a[i].startsWith('--')) continue;
    const k = a[i].slice(2), v = a[i + 1] && !a[i + 1].startsWith('--') ? a[++i] : true;
    o[k] = v;
  }
  return o;
}
const A = args();
const OUT = path.resolve(A.out || path.join(ROOT, 'runs', 'konge-tune'));
const STATE = path.join(OUT, 'state.json');
const ENGINE = A.engine || 'konge1.js';
const NB_FRAC = A['nesseby-frac'] != null ? parseFloat(A['nesseby-frac']) : 0.5;
const WORKERS = parseInt(A.workers || Math.max(1, os.cpus().length - 1), 10);
const PAIRS = parseInt(A.pairs || WORKERS, 10);

global.SS = require(path.join(ROOT, 'js', 'engine.js'));
require(path.join(ROOT, 'js', 'fen.js'));
global.CPU = require(path.join(ROOT, 'js', 'cpu.js'));
const KONGE = require(path.join(ROOT, 'engines', ENGINE)).exported;
const W0 = Object.assign({}, KONGE.weights);
// Faste: sigerverdi og heiltalsgrensa. Resten vert stilte.
const FIXED = { win: 1, activeCap: 1 };
const KEYS = Object.keys(W0).filter((k) => !FIXED[k]);
const BOUNDS = { toMoveThreat: [0.05, 1] };

function toWeights(x) {                    // x = relativ skala (1 = startverdi)
  const w = Object.assign({}, W0);
  KEYS.forEach((k, i) => {
    let v = x[i] * W0[k];
    const b = BOUNDS[k] || [0, Infinity];
    w[k] = Math.min(b[1], Math.max(b[0], v));
  });
  return w;
}
function fromWeights(w) { return KEYS.map((k) => (W0[k] ? w[k] / W0[k] : 1)); }

function say(s) { process.stdout.write(s + '\n'); }
function loadState() {
  if (fs.existsSync(STATE)) return JSON.parse(fs.readFileSync(STATE, 'utf8'));
  return { k: 0, x: KEYS.map(() => 1), games: 0, seed: parseInt(A.seed || 1, 10) };
}
function saveState(s) {
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = STATE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 1));
  fs.renameSync(tmp, STATE);
  fs.writeFileSync(path.join(OUT, 'weights.json'),
    JSON.stringify({ engine: ENGINE, iteration: s.k, games: s.games, weights: toWeights(s.x) }, null, 1) + '\n');
}

// arbeidarpool: køyr ei liste med jobbar, returner svara i same rekkjefylgje
function makePool(n) {
  const ws = [], idle = [], queue = [], pending = new Map();
  let seq = 0;
  for (let i = 0; i < n; i++) {
    const w = new Worker(__filename, { workerData: { engine: ENGINE } });
    w.on('message', (m) => {
      const p = pending.get(m.id); pending.delete(m.id);
      p.resolve(m);
      const next = queue.shift();
      if (next) { pending.set(next.job.id, next); w.postMessage(next.job); } else idle.push(w);
    });
    w.on('error', (e) => { say('worker error: ' + e.stack); process.exit(1); });
    ws.push(w); idle.push(w);
  }
  function run(job) {
    return new Promise((resolve) => {
      job.id = ++seq;
      const item = { job, resolve };
      const w = idle.pop();
      if (w) { pending.set(job.id, item); w.postMessage(job); } else queue.push(item);
    });
  }
  return { run, close: () => ws.forEach((w) => w.terminate()) };
}

let nextSeed = 1;
function jobsFor(a, b, pairs, rnd) {
  const out = [];
  for (let i = 0; i < pairs; i++) {
    out.push({ a, b, seed: (nextSeed++ * 2654435761) >>> 0, nesseby: rnd() < NB_FRAC });
  }
  return out;
}
function lcg(seed) {
  let s = seed >>> 0 || 1;
  return function () { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

async function tune() {
  const hours = parseFloat(A.hours || 1);
  const deadline = Date.now() + hours * 3600e3;
  const st = loadState();
  nextSeed = st.seed;
  const rnd = lcg(st.seed * 7919 + st.k);
  const pool = makePool(WORKERS);
  // SPSA-konstantar (relativ skala): ±c_k per vekt, steg a_k
  const c0 = parseFloat(A.c || 0.15), a0 = parseFloat(A.a || 1.0), BIGA = 50;
  say(`konge-tune: ${KEYS.length} weights, ${WORKERS} workers, ${PAIRS} pairs/iteration, ` +
      `${hours} h, resume from iteration ${st.k} (${st.games} games) -> ${OUT}`);
  let stop = false;
  process.on('SIGINT', () => { if (stop) process.exit(130); stop = true; say('stopping after this iteration (Ctrl-C again to quit now)'); });
  const t0 = Date.now();
  while (!stop && Date.now() < deadline) {
    const k = st.k + 1;
    const ck = c0 / Math.pow(k, 0.101), ak = a0 / Math.pow(k + BIGA, 0.602);
    const delta = KEYS.map(() => (rnd() < 0.5 ? -1 : 1));
    const xp = st.x.map((v, i) => v + ck * delta[i]);
    const xm = st.x.map((v, i) => Math.max(0, v - ck * delta[i]));
    const res = await Promise.all(jobsFor(toWeights(xp), toWeights(xm), PAIRS, rnd).map(pool.run));
    const score = res.reduce((s, m) => s + m.scoreA, 0) / (2 * PAIRS);   // 0..1 for θ+
    const r = 2 * score - 1;                                             // −1..1
    st.x = st.x.map((v, i) => {
      const nv = v + ak * r / (2 * ck) * delta[i];
      return Math.min(5, Math.max(0, nv));          // aldri over 5× eller under 0
    });
    st.k = k; st.games += 2 * PAIRS; st.seed = nextSeed;
    saveState(st);
    fs.appendFileSync(path.join(OUT, 'log.jsonl'),
      JSON.stringify({ k, score: +score.toFixed(4), ck: +ck.toFixed(4), ak: +ak.toFixed(4),
                       x: st.x.map((v) => +v.toFixed(4)) }) + '\n');
    if (k % 10 === 0 || k === 1) {
      const rate = (st.games / Math.max(1, (Date.now() - t0) / 1000)).toFixed(1);
      const moved = KEYS.map((key, i) => [key, st.x[i]]).sort((p, q) => Math.abs(q[1] - 1) - Math.abs(p[1] - 1))
        .slice(0, 4).map(([key, v]) => `${key}×${v.toFixed(2)}`).join(' ');
      say(`it ${k}  games ${st.games}  ${rate} games/s  θ+ score ${(100 * score).toFixed(1)} %  biggest moves: ${moved}`);
    }
  }
  pool.close();
  say(`done: iteration ${st.k}, ${st.games} games -> ${path.join(OUT, 'weights.json')}`);
  say('next: node tools/konge-tune.js --verify 400');
}

async function verify() {
  const n = parseInt(A.verify, 10) || 400;
  const st = loadState();
  const tuned = toWeights(st.x);
  const pool = makePool(WORKERS);
  nextSeed = 1000003;
  const rnd = lcg(424242);
  const pairs = Math.ceil(n / 2);
  say(`verify: tuned (iteration ${st.k}) vs ${ENGINE} defaults, ${2 * pairs} games, ${WORKERS} workers`);
  const res = await Promise.all(jobsFor(tuned, Object.assign({}, W0), pairs, rnd).map(pool.run));
  pool.close();
  const pts = res.map((m) => m.scoreA / 2);
  const mean = pts.reduce((s, v) => s + v, 0) / pts.length;
  const sd = Math.sqrt(pts.reduce((s, v) => s + (v - mean) * (v - mean), 0) / Math.max(1, pts.length - 1));
  const se = sd / Math.sqrt(pts.length);
  const elo = (p) => (p <= 0 || p >= 1 ? NaN : -400 * Math.log10(1 / p - 1));
  say(`tuned score: ${(100 * mean).toFixed(1)} % ± ${(196 * se).toFixed(1)} (95 %)  ≈ ${elo(mean).toFixed(0)} Elo`);
  fs.writeFileSync(path.join(OUT, 'verify.txt'),
    `iteration ${st.k}, ${2 * pairs} games: ${(100 * mean).toFixed(1)} % ± ${(196 * se).toFixed(1)} (95 %)\n`);
}

function emit() {
  const id = A.emit, name = A.name || id.toUpperCase();
  const st = loadState();
  const w = toWeights(st.x);
  let src = fs.readFileSync(path.join(ROOT, 'engines', ENGINE), 'utf8');
  const body = '  var WDEF = {\n' + Object.keys(w).map((k) => `    ${k}: ${+w[k].toPrecision(4)}`).join(',\n') +
               `\n  };   // ${name}: SPSA (tools/konge-tune.js), iterasjon ${st.k}, ${st.games} parti`;
  const re = /  var WDEF = \{[\s\S]*?\n  \};/;
  if (!re.test(src)) throw new Error('fann ikkje WDEF-blokka i ' + ENGINE);
  src = src.replace(re, body).replace(/KONGE\.1/g, name);
  const outp = path.join(ROOT, 'engines', id + '.js');
  fs.writeFileSync(outp, src);
  say(`wrote ${outp} (${name}, iteration ${st.k})`);
}

(A.emit ? Promise.resolve(emit()) : A.verify ? verify() : tune())
  .catch((e) => { console.error(e); process.exit(1); });
