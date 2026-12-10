// engines.js — motorregister: fleire S-UCI-motorar i same app.
//
// Kva motorar som finst ligg i engines/engines.json, so nye modellar kan
// leggjast til utan å røre koden:
//   { "engines": [
//       { "id": "classic", "name": "Klassisk CPU", "type": "classic" },
//       { "id": "ail0.1",  "name": "AIL0.1", "type": "nn",
//         "script": "engines/ail0.1.js", "weights": "engines/ail0.1.weights.json" } ] }
//
// Kvar NN-motor er ein eigen modul: den fyrste lastinga les scriptet, tek vare
// på modulhandtaket (global NN vert overskrive av neste motor) og lastar
// vektene sine. Sidan kvar modul held CFG/T for seg sjølv, kan fleire leve
// samtidig.
//
// API:  ENG.list()          -> Promise<[{id,name,type,…}]>
//       ENG.load(id)        -> Promise<bool>     (idempotent, lazy)
//       ENG.ready(id)       -> bool
//       ENG.move(id, st)    -> {pid,dir,v,kind} | null
//       ENG.name(id)        -> visingsnamn
(function (global) {
  'use strict';
  var T = function (key, vars) { return global.I18N ? global.I18N.t(key, vars) : key; };
  var MANIFEST = 'engines/engines.json';
  var list = null;                 // [{id,name,type,…}] — ALLE, òg pensjonerte
  var defaultId = null;            // manifestets «default» (nyaste motor)
  var mods = {};                   // id -> {mod, ready, err}

  // Pensjonerte motorar (engines.json: "retired": true) skal ikkje visast i
  // appen, men dei må framleis kunne slåast opp med namn (arkivparti som vart
  // spela mot AIL0.3 skal heite AIL0.3, ikkje «ail0.3»). Difor held list() på
  // heile manifestet medan listPublic() er det veljaren får.
  // Lokal samanlikning: legg til ?engines=all i adressa.
  var showRetired = false;
  try {
    showRetired = /(?:^|[?&])engines=all(?:&|$)/.test((global.location && global.location.search) || '');
  } catch (e) { /* inga location */ }

  // Promise, som list() — kallarane gjer .then(...) på resultatet.
  function listPublic() {
    return fetchList().then(function () {
      return showRetired ? list : list.filter(function (e) { return !e.retired; });
    });
  }

  function fallback() {
    return [{ id: 'classic', name: 'Klassisk CPU', type: 'classic' }];
  }

  function fetchList() {
    if (list) return Promise.resolve(list);
    return fetch(MANIFEST, { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (j) {
        var e = (j && j.engines) || [];
        list = e.length ? e : fallback();
        defaultId = (j && j["default"]) || null;
        if (defaultId && !list.some(function (x) { return x.id === defaultId; })) defaultId = null;
        return list;
      })
      .catch(function () { list = fallback(); return list; });
  }

  // Motorar som er eit eige skript: «nn» (nevralt nett + vekter) og «search»
  // (klassisk søkjemotor, t.d. KONGE.1 — same grensesnitt, inga vektfil).
  function isScript(e) { return !!e && (e.type === 'nn' || e.type === 'search'); }

  function byId(id) {
    var hit = (list || []).filter(function (e) { return e.id === id; })[0];
    return hit || null;
  }

  // Fjernmotor: REMOTE held sambandet; «lasting» er berre eit handtrykk.
  function addRemote(info) {
    var entry = { id: 'remote', name: 'Fjernmotor — ' + ((info && info.name) || '?'),
                  type: 'remote', url: global.REMOTE ? global.REMOTE.url() : '' };
    list = (list || []).filter(function (e) { return e.id !== 'remote'; }).concat([entry]);
    mods.remote = { ready: true, err: null, mod: null };
    return entry;
  }

  function load(id) {
    var e = byId(id);
    if (e && e.type === 'remote') {
      return Promise.resolve(!!(global.REMOTE && global.REMOTE.connected));
    }
    if (!isScript(e)) return Promise.resolve(false);
    if (mods[id] && mods[id].ready) return Promise.resolve(true);
    if (mods[id] && mods[id].pending) return mods[id].pending;

    var entry = mods[id] = { ready: false, err: null, mod: null };
    entry.pending = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = e.script;
      s.async = true;
      s.onload = function () {
        try {
          var mod = global.NN;                       // scriptet sett global NN
          if (!mod || !mod.exported) throw new Error('NN.exported manglar i ' + e.script);
          entry.mod = mod;
          var wts = !e.weights ? Promise.resolve(null)
            : fetch(e.weights, { cache: 'force-cache' })
              .then(function (r) {
                if (!r.ok) throw new Error('vekter: HTTP ' + r.status);
                return r.json();
              });
          return wts
            .then(function (w) {
              if (w) mod.exported.loadWeights(w);
              if (e.lookahead != null) mod.exported.setLookahead(e.lookahead);
              entry.ready = true;
              resolve(true);
            });
        } catch (err) { reject(err); }
      };
      s.onerror = function () { reject(new Error(T('engines.notFound') + e.script)); };
      document.head.appendChild(s);
    }).catch(function (err) {
      entry.err = err;
      entry.pending = null;
      throw err;
    });
    return entry.pending;
  }

  function ready(id) {
    var e = byId(id);
    if (e && e.type === 'remote') return !!(global.REMOTE && global.REMOTE.connected);
    return !!(mods[id] && mods[id].ready);
  }

  // Asynkrone variantar: lokale motorar svarar straks, fjernmotorar over HTTP.
  // CPU-løkka i main.js brukar desse, so ho ikkje må blokkere på eit nett.
  function actionAsync(id, st) {
    var e = byId(id);
    if (e && e.type === 'remote') return global.REMOTE.action(st);
    return Promise.resolve(action(id, st));
  }

  function moveAsync(id, st) {
    var e = byId(id);
    if (e && e.type === 'remote') return global.REMOTE.move(st);
    var mv = move(id, st);
    return mv ? Promise.resolve(mv) : Promise.resolve(null);
  }

  function move(id, st) {
    var m = mods[id];
    if (!m || !m.ready || !m.mod) return null;
    try {
      var mv = m.mod.exported.chooseMove(st);
      return (mv && mv.pid !== undefined) ? mv : null;
    } catch (e) {
      if (global.console) console.warn('engine ' + id + ': ' + T('engines.moveFailed'), e);
      return null;
    }
  }

  // NN-motoren si eiga avgjerd òg for omkast/pass (ikkje berre trekk)
  function action(id, st) {
    var m = mods[id];
    if (!m || !m.ready || !m.mod) return null;
    try {
      if (typeof m.mod.exported.chooseAction !== 'function') return null;
      return m.mod.exported.chooseAction(st);
    } catch (e) { return null; }
  }

  function name(id) {
    var e = byId(id);
    return e ? e.name : id;
  }

  // Stillingsvurdering (S-UCI scorefen): net + materiale, frå sida som skal
  // trekke si side. null når motoren ikkje er ein NN-motor som kan svare.
  function evalFen(id, fen, depth, nodes) {
    var m = mods[id];
    if (!m || !m.ready || !m.mod || !m.mod.exported ||
        typeof m.mod.exported.scoreFen !== 'function') return null;
    try { return m.mod.exported.scoreFen(fen, depth || 0, nodes || 1500); }
    catch (e) { return null; }
  }

  function materialSum(id, st) {
    var m = mods[id];
    if (!m || !m.ready || !m.mod || !m.mod.exported ||
        typeof m.mod.exported.materialSum !== 'function') return null;
    try { return m.mod.exported.materialSum(st); }
    catch (e) { return null; }
  }

  function type(id) {
    var e = byId(id);
    return e ? (e.type || 'classic') : 'classic';
  }
  // Stillingsvurdering utan å blokkere UI: kvar motor får sin eigen Worker
  // (js/evalworker.js) som lastar scriptet + vektene og svarar på score-førespurnader.
  var workers = {};   // id -> {w, ready, seq, pending}
  function evalAsync(id, fen, depth, nodes) {
    var e = byId(id);
    if (!isScript(e)) return Promise.reject(new Error('ikkje ein NN-/søkjemotor'));
    var slot = workers[id];
    if (!slot) {
      var w = new Worker('js/evalworker.js');
      slot = workers[id] = { w: w, seq: 0, pending: {} };
      slot.ready = new Promise(function (resolve, reject) {
        var settled = false;
        w.addEventListener('message', function (ev) {
          var m = ev.data || {};
          if (m.type === 'ready') { settled = true; resolve(true); return; }
          if (m.type === 'score') {
            var cb = slot.pending[m.id];
            if (cb) { delete slot.pending[m.id]; cb.resolve(m.value); }
            return;
          }
          if (m.type === 'error') {
            var p = m.id != null ? slot.pending[m.id] : null;
            if (p) { delete slot.pending[m.id]; p.reject(new Error(m.error)); }
            else if (!settled) { settled = true; reject(new Error(m.error)); }
            return;
          }
        });
        w.addEventListener('error', function (ev) {
          if (!settled) { settled = true; reject(new Error(ev.message || 'worker-feil')); }
        });
        w.postMessage({ type: 'load', script: new URL(e.script, document.baseURI).href,
                        weights: e.weights ? new URL(e.weights, document.baseURI).href : null,
                        lookahead: e.lookahead });
      });
    }
    return slot.ready.then(function () {
      return new Promise(function (resolve, reject) {
        var n = ++slot.seq;
        slot.pending[n] = { resolve: resolve, reject: reject };
        slot.w.postMessage({ type: 'score', id: n, fen: fen, depth: depth || 0,
                             nodes: nodes || 1500 });
      });
    });
  }

  global.ENG = {
    listPublic: listPublic,
    list: fetchList, byId: byId, load: load, ready: ready, move: move, action: action,
    moveAsync: moveAsync, actionAsync: actionAsync, addRemote: addRemote,
    isRemote: function (id) { var e = byId(id); return !!(e && e.type === 'remote'); },
    isScript: function (id) { return isScript(byId(id)); },
    // standardmotor frå manifestet (til dømes den nyaste modellen), elles null
    defaultId: function () { return defaultId; },
    name: name, type: type, error: function (id) { return mods[id] && mods[id].err; },
    evalFen: evalFen, materialSum: materialSum, evalAsync: evalAsync
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
