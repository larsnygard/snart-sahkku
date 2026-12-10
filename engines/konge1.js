/* KONGE.1 — klassisk søkjemotor for sáhkku (S-UCI 1.0, spec: docs/SAHKKU-UCI.md).
 *
 * Ingen nevralt nett, ingen lærte vekter. To delar:
 *
 *  1. VURDERING av ei stilling, bygd på FLOKK-reglane (js/cpu.js) — men som
 *     poeng for STILLINGA, ikkje for trekket: material, aktive soldatar (opp
 *     til 6), dronninga ikkje ute med fleire enn 3 soldatar, inga stabling,
 *     samla flokk, kongen heime og trygg, og kva som står i slag.
 *
 *  2. SØK (expectimax) over TUREN, ikkje over enkelttrekk:
 *       alle trekkfølgjer i min tur  →  for kvar sluttstilling: snitt over
 *       dei 20 kastklassane til motstandaren (64 kast, rekkjefylgja er
 *       likegyldig)  →  han vel den turen som er best for han  →  vurdering.
 *     Dei TOP_K beste sluttstillingane etter 1-ply går vidare til 2-ply.
 *
 * Same fil er òg appmotoren: i nettlesaren legg ho seg som NN.exported
 * (chooseMove/chooseAction) med SS/CPU frå appen; i Node er ho ein S-UCI-
 * motor som les reglane frå ../js/. Ingen tilfeldige tal: terningane kjem frå
 * GUI-en, og søket er deterministisk.
 */
(function (global) {
  'use strict';
  // Node: reglane og FLOKK-hjelparane frå ../js/ (i appen er dei alt lasta).
  // Worker (stillingsvurdering, js/evalworker.js): reglane ligg ved sida av workaren.
  if (!global.SS && typeof importScripts === 'function') {
    importScripts('engine.js', 'fen.js', 'cpu.js');
  }
  if (!global.SS && typeof require === 'function' && typeof __dirname !== 'undefined') {
    var path = require('path');
    global.SS = require(path.join(__dirname, '..', 'js', 'engine.js'));
    require(path.join(__dirname, '..', 'js', 'fen.js'));
    global.CPU = require(path.join(__dirname, '..', 'js', 'cpu.js'));
  }
  var SS = global.SS, CPU = global.CPU;

  var OPTS = {
    topK: 8,          // sluttstillingar som får 2-ply (motstandarens kast + svar)
    reply: true,      // false = berre 1-ply (sluttstillinga etter min tur)
    maxEnds: 600,     // tak på ulike sluttstillingar per tur
    W: null           // vekter (sjå WDEF)
  };
  var WDEF = {
    win: 100000,
    soldier: 100,         // soldat i live (heime eller ute)
    active: 40,           // aktiv soldat, opp til 6 (regel 2)
    activeCap: 6,
    lastSoldiers: 250,    // ekstra vekt på dei siste soldatane (alle borte = tap)
    queenOutMany: 180,    // dronninga ute med > 3 soldatar i live (regel 1)
    queenThreat: 2500,    // dronninga i slagfeltet til fienden (tap om ho vert teken)
    stack: 60,            // per ekstra soldat på same felt (regel 3)
    cohesion: 6,          // per steg til næraste aktive kamerat, maks 10 (regel 4)
    progress: 1,          // per steg framover for aktive soldatar
    king: 150,            // eiga konge
    kingRow: 60,          // per rad frå heimrekkja (regel 6)
    kingThreat: 220,      // kongen i slagfeltet til fienden
    soldierThreat: 70,    // aktiv soldat i slagfeltet til fienden
    toMoveThreat: 0.45    // trugsmål mot sida som skal kaste no tel mindre (ho rømer)
  };
  function W() { return OPTS.W || WDEF; }
  // Overstyr vekter (tools/konge-tune.js, S-UCI «Weights»): ukjende nøklar
  // vert ignorerte, manglande står på standard.
  function setWeights(o) {
    var w = {};
    for (var k in WDEF) w[k] = (o && typeof o[k] === 'number' && isFinite(o[k])) ? o[k] : WDEF[k];
    OPTS.W = w;
    return w;
  }

  // ---------- rask kopi (serialize/deserialize misser nesseby og t0) ----------
  function clone(st) {
    var ps = new Array(st.pieces.length);
    for (var i = 0; i < st.pieces.length; i++) {
      var p = st.pieces[i];
      ps[i] = { id: p.id, t: p.t, o: p.o, seq: p.seq, at: p.at, t0: p.t0,
                released: p.released, captured: p.captured };
    }
    return {
      v: st.v, pieces: ps, turn: st.turn, phase: st.phase,
      dice: st.dice ? st.dice.slice() : [], used: st.used ? st.used.slice() : [],
      diceBy: st.diceBy, log: [], winner: st.winner, winReason: st.winReason,
      lastMove: null, kings: st.kings, kills: st.kills ? st.kills.slice() : [0, 0],
      moves: st.moves, queenMode: st.queenMode, nesseby: st.nesseby
    };
  }
  function posKey(st) {
    var s = st.turn + st.phase + (st.dice || []).join('') + (st.used || []).join('') + '|';
    for (var i = 0; i < st.pieces.length; i++) {
      var p = st.pieces[i];
      s += p.captured ? 'x' : (p.o == null ? 'n' : p.o) + (p.released ? 'r' : 'h') + p.at + ',';
    }
    return s;
  }

  // ---------- vurdering frå `me` si side ----------
  // {base, threat}: threat er straffa for brikker i slagfeltet til fienden
  function sideTerms(st, o, thr, w) {
    var s = 0, t = 0, i, p, alive = 0, act = [], q = null, stackMap = {};
    for (i = 0; i < st.pieces.length; i++) {
      p = st.pieces[i];
      if (p.captured || p.o !== o) continue;
      if (p.t === 's') {
        alive++;
        if (p.released) {
          act.push(p);
          var sq = SS.soldierAt(o, p.at);
          stackMap[sq] = (stackMap[sq] || 0) + 1;
          s += p.at * w.progress;
          if (thr[sq]) t -= w.soldierThreat;
        }
      } else if (p.t === 'q') q = p;
    }
    s += alive * w.soldier + w.lastSoldiers * (1 - Math.min(alive, 4) / 4);
    s += Math.min(act.length, w.activeCap) * w.active;
    for (var k in stackMap) if (stackMap[k] > 1) s -= (stackMap[k] - 1) * w.stack;
    for (i = 0; i < act.length; i++) {
      var near = 10;
      for (var j = 0; j < act.length; j++) {
        if (i === j) continue;
        var d = Math.abs(act[i].at - act[j].at);
        if (d < near) near = d;
      }
      if (act.length > 1) s -= near * w.cohesion;
    }
    if (q && q.released) {
      if (alive > 3) s -= w.queenOutMany;
      if (thr[q.at]) t -= w.queenThreat;
    }
    var kg = SS.king(st);
    if (kg && kg.o === o && !kg.captured) {
      var hr = o === 0 ? 0 : 2;
      s += w.king - Math.abs(SS.pt(kg.at).row - hr) * w.kingRow;
      if (thr[kg.at]) t -= w.kingThreat;
    }
    return { base: s, threat: t };
  }
  function evaluate(st, me) {
    var w = W();
    if (st.winner != null) return st.winner === me ? w.win : -w.win;
    var foe = 1 - me;
    // threatZone(st, x) = felta fienden til x kan lande på
    var thrMe = CPU.flokk.threatZone(st, me), thrFoe = CPU.flokk.threatZone(st, foe);
    var a = sideTerms(st, me, thrMe, w), b = sideTerms(st, foe, thrFoe, w);
    // Den som skal kaste no kan rømme frå trugsmåla sine: dei tel mindre.
    var mt = st.turn === me ? w.toMoveThreat : 1, ft = st.turn === foe ? w.toMoveThreat : 1;
    return (a.base + a.threat * mt) - (b.base + b.threat * ft);
  }

  // ---------- tur-oppramsing ----------
  // Alle ulike sluttstillingar `side` kan nå i resten av turen. first = det
  // fyrste trekket som leier dit (null når turen alt er slutt / berre pass).
  function turnEnds(st, side) {
    var out = [], seen = {};
    function rec(s, first) {
      if (out.length >= OPTS.maxEnds) return;
      if (s.winner != null || s.phase !== 'move' || s.turn !== side) {
        var k = posKey(s);
        if (!seen[k]) { seen[k] = 1; out.push({ st: s, first: first, key: k }); }
        return;
      }
      var lm = SS.legalMoves(s, side);
      if (!lm.length) {
        var g = clone(s);
        SS.passRemaining(g);
        rec(g, first);
        return;
      }
      for (var i = 0; i < lm.length; i++) {
        var c = clone(s);
        SS.applyMove(c, lm[i]);
        SS.settle(c);
        rec(c, first || lm[i]);
      }
    }
    rec(st, null);
    return out;
  }

  // 20 kastklassar med vekt (4 fjes på 3 terningar = 64 like sannsynlege kast)
  var ROLLS = (function () {
    var m = {}, D = SS ? SS.DICE : ['X', 'II', 'III', '_'];
    for (var a = 0; a < 4; a++) for (var b = 0; b < 4; b++) for (var c = 0; c < 4; c++) {
      var f = [D[a], D[b], D[c]], key = f.slice().sort().join(',');
      if (!m[key]) m[key] = { faces: f, w: 0 };
      m[key].w += 1 / 64;
    }
    return Object.keys(m).map(function (k) { return m[k]; });
  })();

  // Vurderingar innanfor eitt trekkval: same sluttstilling kjem att under
  // fleire kast og fleire av mine kandidatar. Tømt av pick() kvar gong.
  var MEMO = new Map();
  function evalMemo(e, me) {
    var v = MEMO.get(e.key);
    if (v === undefined) { v = evaluate(e.st, me); MEMO.set(e.key, v); }
    return v;
  }

  // Forventa verdi for `me` når motstandaren kastar og spelar sin beste tur.
  function replyValue(endSt, me) {
    var w = W();
    if (endSt.winner != null) return endSt.winner === me ? w.win : -w.win;
    if (endSt.turn === me) return evaluate(endSt, me);
    var opp = endSt.turn, sum = 0;
    for (var i = 0; i < ROLLS.length; i++) {
      var g = clone(endSt);
      g.dice = ROLLS[i].faces.slice();
      g.used = g.dice.map(function (d) { return d === '_'; });
      g.diceBy = opp;
      g.phase = 'move';
      SS.settle(g);
      var ends = turnEnds(g, opp), worst = Infinity;
      for (var j = 0; j < ends.length; j++) {
        var v = evalMemo(ends[j], me);
        if (v < worst) worst = v;
        if (worst <= -w.win) break;
      }
      sum += ROLLS[i].w * (worst === Infinity ? evaluate(g, me) : worst);
    }
    return sum;
  }

  // Vel trekk: {mv, value, ends, searched}
  function pick(st) {
    var me = st.turn;
    MEMO.clear();
    var ends = turnEnds(st, me).filter(function (e) { return e.first; });
    if (!ends.length) return null;
    for (var i = 0; i < ends.length; i++) ends[i].v1 = evaluate(ends[i].st, me);
    ends.sort(function (a, b) { return b.v1 - a.v1; });
    var best = ends[0], bestV = ends[0].v1, k = 0;
    if (OPTS.reply) {
      bestV = -Infinity;
      k = Math.min(OPTS.topK, ends.length);
      for (var j = 0; j < k; j++) {
        ends[j].v2 = replyValue(ends[j].st, me);
        if (ends[j].v2 > bestV) { bestV = ends[j].v2; best = ends[j]; }
      }
    }
    return { mv: best.first, value: bestV, ends: ends.length, searched: k };
  }

  // ---------- appgrensesnitt (same form som NN-motorane) ----------
  var exported = {
    pick: pick, evaluate: evaluate, turnEnds: turnEnds, opts: OPTS, weights: WDEF,
    setWeights: setWeights,
    chooseMove: function (st) { var r = pick(st); return r ? r.mv : null; },
    chooseAction: function (st) {
      var r = pick(st);
      if (r) return { kind: 'move', mv: r.mv };
      return SS.canRerollX(st) ? { kind: 'reroll' } : { kind: 'pass' };
    },
    // Stillingsverdi i [-1, 1] frå sida som skal trekke (som NN-motorane sin
    // scoreFen). Med terningar: søket; utan: vurderinga åleine.
    scoreFen: function (fen) {
      var s = SS.fromFEN(fen), me = s.turn, v;
      var r = (s.phase === 'move' && s.dice && s.dice.length) ? pick(s) : null;
      v = r ? r.value : evaluate(s, me);
      return Math.tanh(v / 800);
    },
    materialSum: function (st) { return evaluate(st, st.turn) / 1000; },
    loadWeights: function () {},        // ingen vekter: alt er kode
    setLookahead: function () {}
  };
  var KONGE = { exported: exported, name: 'KONGE.1' };
  global.KONGE = KONGE;

  var isNodeMain = typeof module !== 'undefined' && typeof require === 'function' &&
                   require.main === module;
  if (!isNodeMain) {
    // Nettlesaren og stillingsvurderinga sin worker: engines.js/evalworker.js
    // les global NN etter at skriptet er lasta.
    if (typeof window !== 'undefined' || typeof importScripts === 'function') global.NN = KONGE;
    if (typeof module !== 'undefined' && module.exports) module.exports = KONGE;
    return;
  }

  // ======================= S-UCI (Node) =======================
  // Same protokollhandsaming som engines/sahkku-ref.js.
  var readline = require('readline');
  var DEC = { X: 'X', '2': 'II', '3': 'III', '_': '_' };
  var START_FEN = 'g-g-g-g-g-g-g-g-g-g-g-g-g-g-g/.-.-.-d-.-.-.-N-.-.-.-q-.-.-./m-m-m-m-m-m-m-m-m-m-m-m-m-m-m w roll - 000 H2 0:0 0 *';
  var optNesseby = false, dbg = false;

  function encode(st, mv) {
    var p = SS.piece(st, mv.pid);
    if (p.t === 's') {
      return SS.name(SS.soldierAt(p.o, p.at)) + '-' +
             SS.name(SS.soldierAt(p.o, p.at + (mv.kind === 'rel' ? 1 : mv.v)));
    }
    if (mv.to !== undefined && mv.to !== null) return SS.name(p.at) + '-' + SS.name(mv.to);
    var r = SS.pathFor(st, p, mv.dir, mv.v);
    if (!r.legal || !r.path.length) return null;
    return SS.name(p.at) + '-' + SS.name(r.path[r.path.length - 1]);
  }
  function poolStrings(st) {
    var seen = {}, outp = [];
    SS.legalMoves(st, st.turn).forEach(function (mv) {
      var s = encode(st, mv);
      if (s && !seen[s]) { seen[s] = 1; outp.push(s); }
    });
    return outp;
  }
  function decode(st, str) {
    var lms = SS.legalMoves(st, st.turn);
    for (var i = 0; i < lms.length; i++) if (encode(st, lms[i]) === str) return lms[i];
    return null;
  }
  function setDice(st, words, i) {
    var faces = [words[i], words[i + 1], words[i + 2]].map(function (f) {
      if (!DEC[f]) throw new Error('ulovleg terning «' + f + '»');
      return DEC[f];
    });
    st.dice = faces;
    st.used = faces.map(function (d) { return d === '_'; });
    st.diceBy = st.turn;
    st.phase = 'move';
    SS.logPly(st).roll.push(faces.slice());
  }
  function applyToken(st, tok, words, i) {
    if (tok === 'roll') { setDice(st, words, i + 1); return 4; }
    if (tok === 'pass') { SS.passRemaining(st); SS.settle(st); return 1; }
    if (tok === 'reroll') return 1;
    if (tok === 'resign') { st.winner = 1 - st.turn; st.winReason = 'overgivelse'; st.phase = 'over'; return 1; }
    if (/^[A-O][123]-[A-O][123]$/.test(tok)) {
      var mv = decode(st, tok);
      if (!mv) throw new Error('ulovleg trekk «' + tok + '»');
      SS.applyMove(st, mv);
      SS.settle(st);
      return 1;
    }
    throw new Error('ukjend token «' + tok + '»');
  }
  function parsePosition(words) {
    var i = 1, st;
    if (words[i] === 'startpos') { st = SS.fromFEN(START_FEN); i++; }
    else if (words[i] === 'fen') {
      var rest = words.slice(i + 1), mIx = rest.indexOf('moves');
      st = SS.fromFEN(mIx >= 0 ? rest.slice(0, mIx).join(' ') : rest.join(' '));
      i = mIx >= 0 ? i + 1 + mIx + 1 : words.length;
    } else throw new Error('position: startpos|fen');
    st.nesseby = optNesseby === true;
    if (words[i] === 'moves') i++;
    while (i < words.length) i += applyToken(st, words[i], words, i);
    return st;
  }

  var st = SS.fromFEN(START_FEN);
  function out(s) { process.stdout.write(s + '\n'); }
  function doGo() {
    if (st.winner != null || st.phase === 'over') { out('bestmove none'); return; }
    if (st.phase !== 'move' || !st.dice.length) { out('error go utan terningar (send diceroll)'); out('bestmove none'); return; }
    poolStrings(st).forEach(function (s) { out('info movepool ' + s); });
    if (SS.activeRank(st) == null) { out('bestmove pass'); return; }
    if (!SS.legalMoves(st, st.turn).length) { out('bestmove ' + (SS.canRerollX(st) ? 'reroll' : 'pass')); return; }
    var t0 = Date.now(), r = pick(st);
    var s = r && r.mv ? encode(st, r.mv) : null;
    if (!s) { out('bestmove pass'); return; }
    out('info string konge ends=' + r.ends + ' searched=' + r.searched +
        ' value=' + Math.round(r.value) + ' ms=' + (Date.now() - t0));
    out('bestmove ' + s);
  }

  var rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', function (line) {
    var words = line.trim().split(/\s+/);
    if (!words[0]) return;
    var cmd = words[0];
    try {
      if (cmd === 'uci') {
        out('id name KONGE.1');
        out('id author SnartSahkku (FLOKK-vurdering + expectimax over turen)');
        out('option name Nesseby type check default false');
        out('option name Reply type check default true');
        out('option name TopK type spin default ' + OPTS.topK + ' min 1 max 64');
        out('option name Weights type string default -');
        out('uciok');
      } else if (cmd === 'isready') {
        out('readyok');
      } else if (cmd === 'ucinewgame') {
        st = SS.fromFEN(START_FEN);
        st.nesseby = optNesseby === true;
      } else if (cmd === 'setoption') {
        var nIx = words.indexOf('name'), vIx = words.indexOf('value');
        var nm = nIx >= 0 ? words[nIx + 1] : '', val = vIx >= 0 ? String(words[vIx + 1] || '').toLowerCase() : '';
        var on = (val === 'true' || val === '1' || val === 'on' || val === 'yes');
        if (nm === 'Nesseby') { optNesseby = on; if (st) st.nesseby = on; }
        else if (nm === 'Reply') OPTS.reply = on;
        else if (nm === 'TopK') { var k = parseInt(val, 10); if (k >= 1 && k <= 64) OPTS.topK = k; }
        else if (nm === 'Weights' && vIx >= 0) {
          // «k=v,k=v» eller ein sti til ei JSON-fil (tools/konge-tune.js)
          var raw = words.slice(vIx + 1).join(' '), o = {};
          if (/^[^=]*\.json$/.test(raw)) o = JSON.parse(require('fs').readFileSync(raw, 'utf8'));
          else raw.split(',').forEach(function (kv) {
            var a = kv.split('='); if (a.length === 2) o[a[0].trim()] = parseFloat(a[1]);
          });
          setWeights(o.weights || o);
        }
      } else if (cmd === 'position') {
        st = parsePosition(words);
      } else if (cmd === 'diceroll') {
        if (words.length < 4) { out('error diceroll treng 3 terningar'); return; }
        setDice(st, words, 1);
      } else if (cmd === 'go' || cmd === 'getmove') {
        doGo();
      } else if (cmd === 'movelist') {
        poolStrings(st).forEach(function (s) { out('info movepool ' + s); });
        out('movepool done');
      } else if (cmd === 'stop') {
        // søket er synkront: ingenting å avbryte
      } else if (cmd === 'debug') {
        dbg = words[1] === 'on';
      } else if (cmd === 'save' || cmd === 'load') {
        out('error unsupported');
      } else if (cmd === 'quit') {
        rl.close();
        process.exit(0);
      } else {
        out('error ukjend kommando «' + cmd + '»');
      }
    } catch (e) {
      out('error ' + e.message);
    }
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
