// ============================================================
//  Armazenamento local (IndexedDB) + envio da fila ao servidor
//  Usado pela página E pelo service worker (envio em segundo plano)
// ============================================================
var DB_NOME = 'insp-redutores', DB_VERSAO = 2, _dbPromise = null, _enviando = false, _enviandoVideo = false, _token = null;

function db() {
  if (!_dbPromise) _dbPromise = new Promise(function (res, rej) {
    var r = indexedDB.open(DB_NOME, DB_VERSAO);
    r.onupgradeneeded = function () {
      var d = r.result;
      if (!d.objectStoreNames.contains('regs')) d.createObjectStore('regs', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('eventos')) d.createObjectStore('eventos', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('fotos')) d.createObjectStore('fotos');
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
      if (!d.objectStoreNames.contains('comps')) d.createObjectStore('comps', { keyPath: 'id' });   // complementos (texto + fotos)
      if (!d.objectStoreNames.contains('videos')) d.createObjectStore('videos', { keyPath: 'id' }); // vídeos dos complementos (fila própria)
    };
    r.onsuccess = function () {
      var d = r.result;
      // versão nova do app precisa mudar o banco: solta a conexão em vez de travar a outra aba/serviço
      d.onversionchange = function () { d.close(); _dbPromise = null; };
      res(d);
    };
    r.onerror = function () { rej(r.error); };
  });
  return _dbPromise;
}
function _p(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
async function idbGet(st, k) { var d = await db(); return _p(d.transaction(st).objectStore(st).get(k)); }
async function idbAll(st) { var d = await db(); return _p(d.transaction(st).objectStore(st).getAll()); }
async function idbPut(st, v, k) { var d = await db(); var s = d.transaction(st, 'readwrite').objectStore(st); return _p(k === undefined ? s.put(v) : s.put(v, k)); }
async function idbDel(st, k) { var d = await db(); return _p(d.transaction(st, 'readwrite').objectStore(st).delete(k)); }
async function idbEntries(st) {
  var d = await db();
  return new Promise(function (res, rej) {
    var out = [], c = d.transaction(st).objectStore(st).openCursor();
    c.onsuccess = function () { var cur = c.result; if (cur) { out.push([cur.key, cur.value]); cur.continue(); } else res(out); };
    c.onerror = function () { rej(c.error); };
  });
}

async function blobB64(b) {
  var u8 = new Uint8Array(await b.arrayBuffer()), s = '', step = 0x8000;
  for (var i = 0; i < u8.length; i += step) s += String.fromCharCode.apply(null, u8.subarray(i, i + step));
  return btoa(s);
}

// Token deste celular (recebido ao autorizar com o PIN do gestor)
async function tokenAtual() {
  if (_token) return _token;
  try { _token = (await idbGet('kv', 'token')) || null; } catch (e) {}
  return _token;
}
function esquecerToken() { _token = null; }
function _erroServidor(j) {
  var e = new Error(j.erro || 'Erro no servidor'); e.codigo = j.codigo || ''; return e;
}
async function apiPost(corpo) {
  var tk = await tokenAtual();
  // Wi-Fi que cai no meio do envio pode deixar a conexão pendurada para sempre ("Enviando..." sem fim).
  // Com limite de tempo, a tentativa termina e a fila tenta de novo depois.
  var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  var limite = corpo && corpo.action === 'video' ? 900000 : 240000;
  var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, limite) : null;
  var r, j;
  try {
    r = await fetch(CONFIG.API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // evita preflight CORS
      body: JSON.stringify(Object.assign({ token: tk || '' }, corpo)),
      signal: ctrl ? ctrl.signal : undefined
    });
    if (!r.ok) throw new Error('Servidor respondeu ' + r.status);
    j = await r.json();
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('Tempo esgotado (' + Math.round(limite / 60000) + ' min) enviando. A conexão está lenta ou caiu.');
    throw e;
  } finally { if (timer) clearTimeout(timer); }
  if (!j.ok) throw _erroServidor(j);
  return j;
}
// Leituras também vão por POST: o token nunca aparece em endereço (logs de proxy/navegador)
async function apiGet(params) { return apiPost(params); }

// Envia tudo que está pendente, na ordem em que foi feito.
// O servidor ignora repetidos (mesmo id), então reenviar nunca duplica.
async function syncFila() {
  if (!CONFIG.API_URL || _enviando) return null;
  if (!(await tokenAtual())) return { enviados: 0, erro: 'Celular não autorizado', codigo: 'nao_autorizado' };
  _enviando = true;
  var enviados = 0, erro = null, codigo = '';
  try {
    var regs = (await idbAll('regs')).filter(function (r) { return r.sync === 'pend'; }).sort(function (a, b) { return a.ts - b.ts; });
    for (var i = 0; i < regs.length; i++) {
      var r = regs[i], blobs = (await idbGet('fotos', r.id)) || [], fotos = [];
      for (var j = 0; j < blobs.length; j++) fotos.push(await blobB64(blobs[j]));
      var dados = Object.assign({}, r); delete dados.sync; delete dados.fotoIds; delete dados.erroServidor; dados.fotos = fotos;
      try {
        var resp = await apiPost({ action: 'registro', reg: dados });
        r.sync = 'ok'; r.okEm = Date.now(); r.fotoIds = resp.fotoIds || [];
        await idbDel('fotos', r.id);
        enviados++;
      } catch (e1) {
        // recusado pelo servidor (dado inválido): não adianta reenviar; guarda o motivo e segue a fila
        if (e1 && e1.codigo === 'invalido') { r.sync = 'recusado'; r.erroServidor = e1.message; }
        else throw e1;
      }
      await idbPut('regs', r);
    }
    var evs = (await idbAll('eventos')).filter(function (e) { return e.sync === 'pend'; }).sort(function (a, b) { return a.ts - b.ts; });
    for (var k = 0; k < evs.length; k++) {
      var e = evs[k], d2 = Object.assign({}, e), pin = d2.pinGestor;
      delete d2.sync; delete d2.pinGestor; delete d2.erroServidor;
      try {
        await apiPost({ action: 'evento', ev: d2, pinGestor: pin || '' });
        e.sync = 'ok'; enviados++;
      } catch (e2) {
        if (e2 && e2.codigo === 'invalido') { e.sync = 'recusado'; e.erroServidor = e2.message; }
        else throw e2;
      }
      delete e.pinGestor;
      await idbPut('eventos', e);
    }
    // complementos: depois dos registros (o registro original precisa chegar antes)
    var cps = (await idbAll('comps')).filter(function (c) { return c.sync === 'pend'; }).sort(function (a, b) { return a.ts - b.ts; });
    for (var q = 0; q < cps.length; q++) {
      var c = cps[q], cb = (await idbGet('fotos', c.id)) || [], cf = [];
      for (var w = 0; w < cb.length; w++) cf.push(await blobB64(cb[w]));
      try {
        var rc = await apiPost({ action: 'complemento', comp: {
          id: c.id, registro_id: c.registro_id, mec: c.mec, via: c.via, texto: c.texto, fotos: cf, videos: c.nvideos || 0, ts: c.ts, disp: c.disp } });
        c.sync = 'ok'; c.okEm = Date.now(); c.fotoIds = rc.fotoIds || [];
        await idbDel('fotos', c.id);
        enviados++;
      } catch (e3) {
        if (e3 && e3.codigo === 'invalido') { c.sync = 'recusado'; c.erroServidor = e3.message; }
        else throw e3;
      }
      await idbPut('comps', c);
    }
  } catch (err) {
    erro = (err && err.message) || String(err);
    codigo = (err && err.codigo) || '';
  } finally {
    _enviando = false;
  }
  return { enviados: enviados, erro: erro, codigo: codigo };
}

// Vídeos: fila separada e por último. Vídeo grande ou Wi-Fi ruim nunca travam registros e complementos.
async function syncVideos() {
  if (!CONFIG.API_URL || _enviandoVideo) return null;
  if (!(await tokenAtual())) return null;
  _enviandoVideo = true;
  var enviados = 0, erro = null, codigo = '';
  try {
    var vs = (await idbAll('videos')).filter(function (v) { return v.sync === 'pend' && v.blob; }).sort(function (a, b) { return a.ts - b.ts; });
    for (var i = 0; i < vs.length; i++) {
      var v = vs[i];
      try {
        var r = await apiPost({ action: 'video', video: { id: v.id, complemento_id: v.complemento_id, n: v.n, b64: await blobB64(v.blob), disp: v.disp } });
        v.sync = 'ok'; v.okEm = Date.now(); v.arquivoId = r.arquivoId || ''; v.blob = null;
        enviados++;
      } catch (e1) {
        if (e1 && e1.codigo === 'aguardar') continue;               // complemento ainda não chegou: tenta na próxima
        if (e1 && e1.codigo === 'invalido') { v.sync = 'recusado'; v.erroServidor = e1.message; v.blob = null; }
        else throw e1;
      }
      await idbPut('videos', v);
    }
  } catch (err) {
    erro = (err && err.message) || String(err);
    codigo = (err && err.codigo) || '';
  } finally {
    _enviandoVideo = false;
  }
  return { enviados: enviados, erro: erro, codigo: codigo };
}
