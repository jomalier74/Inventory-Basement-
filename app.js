/* Basement inventory — sections, numbered totes, photos, handwritten-list reading and search.
   Data lives on the phone (IndexedDB) and can sync between phones through Firebase (Settings). */
'use strict';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rid = (n = 16) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
const lsGet = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const app = $('#app');

/* ---------- local storage (IndexedDB) ---------- */
const idb = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('basement', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('photos'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = (store, mode, fn) => open().then((db) => new Promise((res, rej) => {
    const t = db.transaction(store, mode); const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req && req.result); t.onerror = () => rej(t.error);
  }));
  return {
    get: (st, k) => tx(st, 'readonly', (s) => s.get(k)),
    put: (st, k, v) => tx(st, 'readwrite', (s) => s.put(v, k)),
    del: (st, k) => tx(st, 'readwrite', (s) => s.delete(k)),
  };
})();

const S = { zones: {}, bins: {}, plan: {} };      // records: {id, u (updated ms), del?, ...}
let saveT = 0;
const saveLocal = () => { clearTimeout(saveT); saveT = setTimeout(() => idb.put('kv', 'state', S).catch(() => toast('Could not save on this phone — storage may be full.')), 300); };
const live = (col) => Object.values(S[col]).filter((r) => !r.del);

function put(col, id, fields, delay = 800) {
  const rec = { ...(S[col][id] || {}), ...fields, id, u: Date.now() };
  S[col][id] = rec; saveLocal(); Sync.push(col, rec, delay);
  return rec;
}
const remove = (col, id) => put(col, id, { del: true }, 0);

/* ---------- photos ---------- */
const mem = new Map();
async function shrink(file, max = 1280, q = 0.72) {
  try {
    const bm = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const s = Math.min(1, max / Math.max(bm.width, bm.height));
    const c = document.createElement('canvas'); c.width = Math.round(bm.width * s); c.height = Math.round(bm.height * s);
    c.getContext('2d').drawImage(bm, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', q);
  } catch {
    return new Promise((res, rej) => { const img = new Image(); const u = URL.createObjectURL(file); img.onload = () => { const s = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(u); res(c.toDataURL('image/jpeg', q)); }; img.onerror = rej; img.src = u; });
  }
}
async function addPhotos(files) {
  const ids = []; let i = 0;
  for (const f of files) {
    i++; toast(files.length > 1 ? `Saving photo ${i} of ${files.length}…` : 'Saving photo…', 60000);
    try { const d = await shrink(f); const id = 'p' + Date.now().toString(36) + rid(6); await idb.put('photos', id, d); mem.set(id, d); Sync.pushPhoto(id, d); ids.push(id); }
    catch { toast('One photo could not be read.'); }
  }
  if (ids.length) toast(ids.length === 1 ? 'Photo saved' : `${ids.length} photos saved`);
  return ids;
}
async function getPhoto(id) {
  if (mem.has(id)) return mem.get(id);
  let d = await idb.get('photos', id).catch(() => null);
  if (!d) d = await Sync.pullPhoto(id);
  if (d) { mem.set(id, d); if (mem.size > 120) mem.delete(mem.keys().next().value); }
  return d;
}
function hydrate(root = document) {
  root.querySelectorAll('img[data-pid]:not([src])').forEach((img) => getPhoto(img.dataset.pid).then((d) => { if (d) img.src = d; else img.alt = 'Photo not on this phone yet'; }));
}
function dropPhoto(id) { idb.del('photos', id).catch(() => {}); mem.delete(id); Sync.delPhoto(id); }

/* ---------- Firebase sync (optional, shared with family) ---------- */
const SYNC_KEY = 'basement.sync.v1', UP_KEY = 'basement.uploaded.v1';
const Sync = {
  on: false, ref: null, cfg: null, state: 'off', timers: new Map(),
  key() { return this.cfg ? 'BIN1.' + btoa(unescape(encodeURIComponent(JSON.stringify(this.cfg)))) : ''; },
  loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load Firebase — check the internet connection.')); document.head.appendChild(s); }); },
  async start(cfg) {
    this.state = 'connecting'; stats();
    const v = '10.12.2', b = 'https://www.gstatic.com/firebasejs/' + v + '/';
    if (!window.firebase) { await this.loadScript(b + 'firebase-app-compat.js'); await this.loadScript(b + 'firebase-auth-compat.js'); await this.loadScript(b + 'firebase-firestore-compat.js'); }
    const fapp = firebase.apps.length ? firebase.app() : firebase.initializeApp(cfg.c);
    const fs = firebase.firestore(fapp);
    try { await fs.enablePersistence({ synchronizeTabs: true }); } catch {}
    await firebase.auth(fapp).signInAnonymously();
    this.cfg = cfg; this.ref = fs.collection('families').doc(cfg.k); this.on = true; lsSet(SYNC_KEY, cfg);
    let first = { zones: true, bins: true, plan: true };
    for (const col of ['zones', 'bins', 'plan']) {
      this.ref.collection(col).onSnapshot({ includeMetadataChanges: false }, (snap) => {
        let changed = false;
        snap.docChanges().forEach((c) => {
          const d = c.doc.data(), cur = S[col][c.doc.id];
          if (!cur || (d.u || 0) > (cur.u || 0)) { S[col][c.doc.id] = { ...d, id: c.doc.id }; changed = true; }
        });
        if (first[col] && !snap.metadata.fromCache) { first[col] = false; this.upload(col, snap); }
        this.state = 'on'; if (changed) { saveLocal(); refresh(); } else stats();
      }, (e) => { this.state = 'error'; stats(); toast('Sync stopped: ' + (e.code === 'permission-denied' ? 'Firebase rules or Anonymous sign-in are not set up.' : e.message), 8000); });
    }
  },
  upload(col, snap) { // send anything this phone has that the shared copy is missing or older
    const remote = {}; snap.docs.forEach((d) => { remote[d.id] = d.data().u || 0; });
    Object.values(S[col]).forEach((r) => { if (!(r.id in remote) || (r.u || 0) > remote[r.id]) this.ref.collection(col).doc(r.id).set(r).catch(() => {}); });
    if (col === 'bins') this.uploadPhotos();
  },
  async uploadPhotos() {
    const done = new Set(lsGet(UP_KEY) || []);
    const ids = [...live('zones').flatMap((z) => z.photos || []), ...live('bins').flatMap((b) => Object.values(b.photos || {}).flat())];
    for (const id of ids) { if (done.has(id)) continue; const d = await idb.get('photos', id).catch(() => null); if (d) await this.pushPhoto(id, d); }
  },
  push(col, rec, delay) {
    if (!this.on) return;
    const k = col + '/' + rec.id; clearTimeout(this.timers.get(k));
    this.timers.set(k, setTimeout(() => { this.timers.delete(k); this.ref.collection(col).doc(rec.id).set(S[col][rec.id] || rec).catch((e) => toast('Sync: ' + e.message)); }, delay));
  },
  flush() { for (const [k, t] of this.timers) { clearTimeout(t); const [col, id] = k.split('/'); if (S[col][id]) this.ref.collection(col).doc(id).set(S[col][id]).catch(() => {}); } this.timers.clear(); },
  async pushPhoto(id, d) {
    if (!this.on) return;
    try { await this.ref.collection('photos').doc(id).set({ d, u: Date.now() }); const s = new Set(lsGet(UP_KEY) || []); s.add(id); lsSet(UP_KEY, [...s]); }
    catch (e) { toast('Photo sync: ' + e.message); }
  },
  async pullPhoto(id) {
    if (!this.on) return null;
    try { const s = await this.ref.collection('photos').doc(id).get(); const d = s.exists ? s.data().d : null; if (d) idb.put('photos', id, d).catch(() => {}); return d; } catch { return null; }
  },
  delPhoto(id) { if (this.on) this.ref.collection('photos').doc(id).delete().catch(() => {}); },
  stop() { lsSet(SYNC_KEY, null); location.reload(); },
};
document.addEventListener('visibilitychange', () => { if (document.hidden && Sync.on) Sync.flush(); });

function parseSetup(text) {
  text = String(text || '').trim();
  if (text.startsWith('BIN1.')) { try { const o = JSON.parse(decodeURIComponent(escape(atob(text.slice(5))))); if (o.c?.apiKey && o.k) return o; } catch {} return null; }
  const m = text.match(/\{[\s\S]*\}/); if (!m) return null;
  try {
    const json = m[0].replace(/\/\/.*$/gm, '').replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":').replace(/'/g, '"').replace(/,\s*}/g, '}');
    const c = JSON.parse(json); if (!c.apiKey || !c.projectId) return null;
    return { c, k: rid(20) };
  } catch { return null; }
}

/* ---------- reading photos: Claude (best) or on-phone text reader (free) ---------- */
const AI_KEY = 'basement.ai.v1';   // stays on this phone only, never synced
let AI = lsGet(AI_KEY) || { key: '', model: 'claude-sonnet-5-5' };
const hasClaude = () => !!(AI.key || '').trim();
const hasPhoneReader = () => !!(window.Android && Android.canRead && Android.canRead());
const NOTE_PROMPT = `These photos show a handwritten list of what is inside one storage tote. Transcribe it.
Return only JSON: {"name":"short title for the tote if the note has one, else empty","items":[{"n":"item name","q":"quantity if written, else empty"}],"notes":"any other text on the note that is not an item, else empty"}.
Fix obvious spelling, keep the writer's words, one entry per item, do not invent anything you cannot read. If several photos, combine them without duplicates.`;
const IN_PROMPT = `These photos show the inside of one storage tote. List the distinct things you can actually see in it.
Return only JSON: {"items":[{"n":"short plain name, e.g. Christmas lights, extension cord, kids winter boots","q":"count if clearly countable, else empty"}]}.
Skip the tote itself, packaging and anything you are unsure of. At most 40 items.`;
async function askClaude(prompt, dataUrls) {
  const content = [...dataUrls.map((d) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: d.split(',')[1] } })), { type: 'text', text: prompt }];
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': AI.key.trim(), 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: AI.model || 'claude-sonnet-5-5', max_tokens: 2000, messages: [{ role: 'user', content }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 401 ? 'The Claude API key was not accepted. Check it in Settings.' : (j.error?.message || 'Claude error ' + r.status));
  const text = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  const m = text.match(/\{[\s\S]*\}/); if (!m) throw new Error('Claude did not return a list.');
  return JSON.parse(m[0]);
}
const ocrWait = new Map();
window.__ocr = (id, text, err) => { const w = ocrWait.get(id); if (!w) return; ocrWait.delete(id); err ? w.rej(new Error(err)) : w.res(text); };
function phoneRead(dataUrl) {
  return new Promise((res, rej) => { const id = rid(8); ocrWait.set(id, { res, rej }); Android.readText(id, dataUrl.split(',')[1]); setTimeout(() => { if (ocrWait.has(id)) { ocrWait.delete(id); rej(new Error('Reading took too long.')); } }, 30000); });
}
function linesToItems(text) {
  const out = []; let name = '';
  String(text || '').split(/\n+/).forEach((raw, i) => {
    let l = raw.replace(/^[\s\-–—•*·>□☐✓✔]+/, '').replace(/^\d{1,2}[.)]\s+/, '').trim();
    if (l.length < 2) return;
    if (i === 0 && /:$/.test(l)) { name = l.replace(/:$/, ''); return; }
    let q = '', m;
    if ((m = l.match(/^(\d+)\s*[x×]?\s+(.+)$/i))) { q = m[1]; l = m[2]; }
    else if ((m = l.match(/^(.+?)\s*(?:[x×]\s*(\d+)|\((\d+)\)|[-–:]\s*(\d+))$/i))) { l = m[1]; q = m[2] || m[3] || m[4]; }
    out.push({ n: l.trim(), q });
  });
  return { name, items: out };
}

/* ---------- UI helpers ---------- */
function toast(m, ms = 3500) { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms); }
function ask(msg, ok = 'Delete') { return new Promise((r) => { $('#dlgMsg').textContent = msg; $('#dlgOk').textContent = ok; $('#dlg').hidden = false; $('#dlgOk').onclick = () => { $('#dlg').hidden = true; r(true); }; $('#dlgNo').onclick = () => { $('#dlg').hidden = true; r(false); }; }); }
const Z = (id) => (S.zones[id] && !S.zones[id].del ? S.zones[id] : null);
const B = (id) => (S.bins[id] && !S.bins[id].del ? S.bins[id] : null);
const zname = (id) => Z(id)?.name || (Z(id) ? 'Section ' + Z(id).letter : 'Not on a section');
const num = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });
const sortZ = () => live('zones').sort((a, b) => num(a.letter, b.letter));
const binsIn = (zid) => live('bins').filter((b) => (Z(b.zoneId) ? b.zoneId : '') === zid).sort((a, b) => num(a.code, b.code));
const nItems = (b) => (b.items || []).length;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const binThumb = (b) => (b.photos?.in || [])[0] || (b.photos?.out || [])[0] || (b.photos?.note || [])[0];
function nextLetter() { const used = new Set(live('zones').map((z) => z.letter)); for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') if (!used.has(c)) return c; let i = 27; while (used.has('Z' + i)) i++; return 'Z' + i; }
function nextCode(zid) { const pre = Z(zid)?.letter || 'T'; let mx = 0; for (const b of live('bins')) { const m = String(b.code || '').match(/^(.+)-(\d+)$/); if (m && m[1] === pre) mx = Math.max(mx, +m[2]); } return pre + '-' + String(mx + 1).padStart(2, '0'); }
function hl(text, toks) { text = String(text ?? ''); if (!toks.length) return esc(text); const re = new RegExp('(' + toks.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi'); return text.split(re).map((s, i) => (i % 2 ? '<mark>' + esc(s) + '</mark>' : esc(s))).join(''); }
const img = (pid, cls = 'thumb') => `<img class="${cls}" data-pid="${esc(pid)}" alt="">`;

/* ---------- routing (#home, #zone-ID, #bin-ID, #settings) ---------- */
let st = { view: 'home', id: null, q: '' }, fresh = new Set();
function route() {
  const h = location.hash.slice(1), m = h.match(/^(zone|bin|map)-(.+)$/);
  st.view = m ? m[1] : h === 'settings' || h === 'table' || h === 'map' ? h : 'home'; st.id = m ? m[2] : null; fresh = new Set(); render(); scrollTo(0, 0);
}
const go = (h) => { if (location.hash === '#' + h) route(); else location.hash = h; };
window.addEventListener('hashchange', route);
window.__back = () => {
  if (!$('#viewer').hidden) { $('#viewer').hidden = true; return 'closed'; }
  if (!$('#dlg').hidden) { $('#dlgNo').click(); return 'closed'; }
  if (!$('#sheet').hidden) { closeSheet(); return 'closed'; }
  if (st.view !== 'home') { if (history.length > 1) history.back(); else go('home'); return 'back'; }
  if (st.q) { st.q = ''; $('#q').value = ''; render(); return 'cleared'; }
  return 'exit';
};

function stats() {
  const bins = live('bins'), n = bins.reduce((s, b) => s + nItems(b), 0);
  const sync = Sync.state === 'on' ? '<span class="dot on"></span>Synced' : Sync.state === 'connecting' ? '<span class="dot"></span>Connecting…' : Sync.state === 'error' ? '<span class="dot"></span>Sync off' : '<span class="dot"></span>This phone only';
  $('#stats').innerHTML = `${plural(bins.length, 'tote')} · ${plural(live('zones').length, 'section')} · ${plural(n, 'item')} &nbsp;·&nbsp; ${sync}`;
}
function render() {
  const home = st.view === 'home';
  $('#hero').hidden = !home; $('#top').hidden = home;
  if (home) renderHome(); else if (st.view === 'zone') renderZone(); else if (st.view === 'bin') renderBin(); else if (st.view === 'table') renderTable(); else if (st.view === 'map') renderMap(); else renderSettings();
  hydrate();
}
function refresh() {
  if (st.view === 'home') { renderHome(); hydrate(); }
  else if (st.view === 'zone') zoneParts(); else if (st.view === 'bin') binParts(false); else if (st.view === 'table') tableRows(); else if (st.view === 'map') mapParts(); else stats();
}

/* ---------- home + search ---------- */
function binCard(b, toks = [], hits = '') {
  const t = binThumb(b);
  return `<button class="card" data-go="bin-${esc(b.id)}">${t ? img(t) : `<span class="badge">${esc(b.code)}</span>`}
  <span><h3>${t ? `<span class="badge sm">${hl(b.code, toks)}</span> ` : ''}${hl(b.name || 'Untitled tote', toks)}</h3>
  <p>${hl(whereText(b, false), toks)} · ${plural(nItems(b), 'item')}</p>${hits ? `<p class="hits">${hits}</p>` : ''}</span></button>`;
}
function zoneCard(z) {
  const bs = binsIn(z.id), n = bs.reduce((s, b) => s + nItems(b), 0), t = (z.photos || [])[0];
  return `<button class="card" data-go="zone-${esc(z.id)}">${t ? img(t) : `<span class="badge">${esc(z.letter)}</span>`}
  <span><h3>${t ? `<span class="badge sm">${esc(z.letter)}</span> ` : ''}${esc(z.name || 'Section ' + z.letter)}</h3><p>${plural(bs.length, 'tote')} · ${plural(n, 'item')}</p></span></button>`;
}
function renderHome() {
  stats();
  $('#bar').innerHTML = `<button class="sec" data-act="addZone">+ Section</button><button class="pri" data-act="addBin">+ Tote</button>`;
  const q = st.q.trim().toLowerCase();
  $('.bpbtn').hidden = !!q; $('.hbtns').hidden = !!q;
  if (!q) $('#bp').innerHTML = blueprintRack();
  if (q) {
    const toks = q.split(/\s+/).filter(Boolean), res = [];
    for (const b of live('bins')) {
      const items = b.items || [];
      const hay = [b.name, b.code, b.notes, zname(b.zoneId), ...items.map((i) => i.n)].join(' ').toLowerCase();
      if (!toks.every((t) => hay.includes(t))) continue;
      const hit = items.filter((i) => toks.some((t) => String(i.n).toLowerCase().includes(t)));
      res.push({ b, hit, score: hit.length * 2 + (toks.some((t) => String(b.name).toLowerCase().includes(t)) ? 1 : 0) });
    }
    res.sort((a, b) => b.score - a.score);
    const zr = live('zones').filter((z) => toks.every((t) => [z.name, z.desc, z.letter].join(' ').toLowerCase().includes(t)));
    app.innerHTML = `<h2 class="h2">Results <small>${plural(res.length, 'tote')}</small></h2>
    ${res.length ? `<div class="grid">${res.map((r) => `<div class="cw">` + binCard(r.b, toks, r.hit.slice(0, 6).map((i) => hl(i.n, toks) + (i.q ? ` ×${esc(i.q)}` : '')).join(', ') + (r.hit.length > 6 ? ` +${r.hit.length - 6} more` : '')) + `<button class="mapb" data-go="map-${esc(r.b.id)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>${esc(whereText(r.b))} — show on map</button></div>`).join('')}</div>`
      : `<div class="empty"><b>Nothing found for “${esc(st.q.trim())}”</b>Try a shorter word, like “light” instead of “Christmas lights”.</div>`}
    ${zr.length ? `<h2 class="h2">Sections</h2><div class="grid">${zr.map(zoneCard).join('')}</div>` : ''}`;
    return;
  }
  const zs = sortZ(), un = binsIn('');
  if (!zs.length && !un.length) {
    app.innerHTML = `<div class="empty" style="margin-top:8px"><b>Start with a section</b>A section is one shelf unit or area, like “Shelf A — north wall”. Add one, photograph it, then add the totes on it. Each tote gets a number like A-01 to write on its lid.</div>
    <p class="note">Sharing with family? Open Settings (gear, top right) to turn on sync.</p>`;
    return;
  }
  app.innerHTML = `<h2 class="h2">Sections <small>${zs.length}</small></h2><div class="grid">${zs.map(zoneCard).join('') || '<div class="empty">No sections yet.</div>'}</div>
  ${un.length ? `<h2 class="h2">Not on a section <small>${un.length}</small></h2><div class="grid">${un.map((b) => binCard(b)).join('')}</div>` : ''}`;
}

/* ---------- section ---------- */
const CAM_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>';
const GAL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>';
function photoStrip(ids, kind) {
  const cam = { note: 'Photo of list', in: 'Photo inside', out: 'Photo outside', zone: 'Take photo' }[kind] || 'Take photo';
  return `${(ids || []).length ? `<div class="strip">${ids.map((id) => `<img data-pid="${esc(id)}" data-photo="${esc(id)}" data-kind="${kind}" alt="">`).join('')}</div>` : '<p class="nophoto">No photos yet.</p>'}
  <div class="pbtns"><label class="pbtn cam">${CAM_SVG}${cam}<input type="file" accept="image/*" capture="environment" data-up="${kind}"></label><label class="pbtn">${GAL_SVG}From gallery<input type="file" accept="image/*" multiple data-up="${kind}"></label></div>`;
}
function renderZone() {
  const z = Z(st.id); if (!z) return go('home');
  $('#topTitle').textContent = 'Section ' + z.letter;
  $('#bar').innerHTML = `<button class="pri" data-act="addBinHere">+ Tote in this section</button>`;
  app.innerHTML = `<div class="idhead"><span class="badge">${esc(z.letter)}</span><label class="f" style="margin:0;flex:1"><span>Section name</span><input id="zname" value="${esc(z.name)}" placeholder="e.g. Shelf A — north wall"></label></div>
  <label class="f"><span>Where is it / notes</span><input id="zdesc" value="${esc(z.desc)}" placeholder="e.g. Left of the stairs, 5 shelves"></label>
  <div class="pg"><h3>Section photos <small id="zpc"></small></h3><div id="zph"></div></div>
  <div class="pg"><h3>Rack <small>tap + to put a tote in a spot</small></h3>
    <div class="two"><label class="f"><span>Shelves (top to bottom)</span><input id="zlevels" type="number" min="1" max="12" inputmode="numeric" value="${levelsOf(z)}"></label><label class="f"><span>Totes per shelf</span><input id="zslots" type="number" min="1" max="8" inputmode="numeric" value="${slotsOf(z)}"></label></div>
    <div class="row" style="margin-bottom:10px"><button class="ghost" data-act="moveMode" id="zmove">Move totes</button><button class="sec" data-go="map-${esc(z.id)}">Show on map</button></div>
    <div id="zrack"></div></div>
  <h2 class="h2">Totes here <small id="zcount"></small></h2><div class="tl" id="ztotes"></div>
  <p style="margin-top:28px"><button class="danger" data-act="delZone">Delete this section</button></p>`;
  zoneParts();
}
function zoneParts() {
  const z = Z(st.id); if (!z) return go('home');
  const bs = binsIn(z.id);
  $('#zcount').textContent = bs.length; $('#zpc').textContent = (z.photos || []).length;
  $('#ztotes').innerHTML = bs.map((b) => binCard(b)).join('') || '<div class="empty">No totes in this section yet.</div>';
  $('#zph').innerHTML = photoStrip(z.photos, 'zone');
  $('#zrack').innerHTML = rackHTML(z, null); const mv = $('#zmove'); if (mv) { mv.textContent = MAP.move ? 'Done moving' : 'Move totes'; mv.className = MAP.move ? 'pri' : 'ghost'; }
  for (const [k, f] of [['zname', 'name'], ['zdesc', 'desc']]) { const e = $('#' + k); if (e && document.activeElement !== e && e.value !== (z[f] || '')) e.value = z[f] || ''; }
  hydrate(app);
}

/* ---------- tote ---------- */
function renderBin() {
  const b = B(st.id); if (!b) return go('home');
  $('#bar').innerHTML = '';
  const readHint = hasClaude() ? '' : hasPhoneReader()
    ? '<p class="note">Reads printed and neat handwriting on the phone for free. For messy handwriting and the “inside photos” button, add a Claude API key in Settings.</p>'
    : '<p class="note">To read handwriting, add a Claude API key in Settings — or install the Android app, which reads neat writing for free.</p>';
  app.innerHTML = `<div class="idhead"><input class="code" id="bcode" value="${esc(b.code)}" aria-label="Tote number"><label class="f" style="margin:0;flex:1"><span>Tote name</span><input id="bname" value="${esc(b.name)}" placeholder="e.g. Christmas decorations"></label></div>
  <div class="pg where"><h3>Where it is</h3><p class="wherebig" id="bwhere"></p>
    <div class="two"><label class="f"><span>Shelf</span><select id="blevel"></select></label><label class="f"><span>Spot</span><select id="bslot"></select></label></div>
    <button class="sec" style="width:100%" data-go="map-${esc(b.id)}">Show on map</button></div>
  <label class="f"><span>Section</span><select id="bzone"><option value="">Not on a section</option>${sortZ().map((z) => `<option value="${esc(z.id)}">${esc(z.letter)} — ${esc(z.name || 'Section ' + z.letter)}</option>`).join('')}</select></label>
  <div class="pg"><h3>Handwritten list <small id="cnote"></small></h3><div id="pnote"></div>
    <button class="ai pri" data-act="readNote" ${hasClaude() || hasPhoneReader() ? '' : 'disabled'}>Read my list → fill in items</button>${readHint}</div>
  <div class="pg"><h3>Inside the tote <small id="cin"></small></h3><div id="pin"></div>
    <button class="ai sec" data-act="readInside" ${hasClaude() ? '' : 'hidden'}>Identify items from inside photos</button></div>
  <div class="pg"><h3>Items <small id="icount"></small></h3><div class="items" id="items"></div>
    <div class="addrow"><input id="newItem" placeholder="Add an item" enterkeyhint="done"><input id="newQty" placeholder="Qty" inputmode="numeric"><button class="pri" data-act="addItem">Add</button></div></div>
  <div class="pg"><h3>Outside / lid <small id="cout"></small></h3><div id="pout"></div></div>
  <label class="f"><span>Other notes</span><textarea id="bnotes" rows="3" placeholder="Anything else worth remembering"></textarea></label>
  <p style="margin-top:28px"><button class="danger" data-act="delBin">Delete this tote</button></p>`;
  binParts(true);
}
function itemsHTML(b) {
  return (b.items || []).map((it, i) => `<div class="item${fresh.has(String(it.n).toLowerCase()) ? ' new' : ''}" data-i="${i}"><input class="in" value="${esc(it.n)}" aria-label="Item name"><input class="iq" value="${esc(it.q)}" placeholder="Qty" inputmode="numeric" aria-label="Quantity"><button class="x" aria-label="Remove item">×</button></div>`).join('')
    || '<p class="note">No items yet. Photograph your handwritten list above, or add items one by one.</p>';
}
function binParts(force) {
  const b = B(st.id); if (!b) return go('home');
  const ph = b.photos || {};
  const it = $('#items'); if (it && (force || !it.contains(document.activeElement))) it.innerHTML = itemsHTML(b);
  $('#icount').textContent = nItems(b);
  for (const k of ['in', 'note', 'out']) { $('#p' + k).innerHTML = photoStrip(ph[k], k); $('#c' + k).textContent = (ph[k] || []).length; }
  for (const [k, f] of [['bcode', 'code'], ['bname', 'name'], ['bnotes', 'notes']]) { const e = $('#' + k); if (e && document.activeElement !== e && e.value !== (b[f] || '')) e.value = b[f] || ''; }
  const sel = $('#bzone'); if (sel && document.activeElement !== sel) sel.value = Z(b.zoneId) ? b.zoneId : '';
  const z = Z(b.zoneId), bl = $('#blevel'), bs = $('#bslot');
  $('#bwhere').textContent = whereText(b);
  if (bl && document.activeElement !== bl) { bl.innerHTML = z ? `<option value="0">Not on a shelf</option>` + Array.from({ length: levelsOf(z) }, (_, i) => `<option value="${i + 1}">${esc(levelName(z, i + 1).replace(/^\w/, (c) => c.toUpperCase()))}</option>`).join('') : '<option value="0">Pick a section first</option>'; bl.value = placed(b, z) ? b.level : 0; bl.disabled = !z; }
  if (bs && document.activeElement !== bs) { bs.innerHTML = z ? Array.from({ length: slotsOf(z) }, (_, i) => `<option value="${i + 1}">${esc(spotName(z, i + 1) || 'Only spot').replace(/^\w/, (c) => c.toUpperCase())}</option>`).join('') : '<option>—</option>'; bs.value = placed(b, z) ? b.slot : 1; bs.disabled = !z || !placed(b, z); }
  $('#topTitle').textContent = 'Tote ' + (b.code || '');
  hydrate(app);
}
function mergeItems(got, name, notes) {
  const b = B(st.id), items = [...(b.items || [])], have = new Set(items.map((i) => String(i.n).toLowerCase()));
  let added = 0; fresh = new Set();
  for (const i of got) { const n = String(i?.n ?? '').trim(); if (!n) continue; const k = n.toLowerCase(); if (have.has(k)) continue; have.add(k); items.push({ n, q: String(i?.q ?? '').trim() }); fresh.add(k); added++; }
  const f = { items };
  if (name && !b.name) f.name = String(name);
  if (notes && !String(b.notes || '').includes(notes)) f.notes = [b.notes, String(notes)].filter(Boolean).join('\n');
  put('bins', b.id, f, 0); binParts(true);
  toast(added ? `Added ${plural(added, 'item')} — new ones are outlined in yellow. Fix anything misread.` : 'No new items found in the photo.', 6000);
}
async function readPhotos(kind, btn) {
  const b = B(st.id); if (!b) return;
  const ids = (b.photos?.[kind] || []).slice(kind === 'note' ? -3 : -4);
  if (!ids.length) return toast(kind === 'note' ? 'Take a photo of your handwritten list first.' : 'Take a photo of the inside first.');
  const label = btn.textContent; btn.disabled = true; btn.textContent = 'Reading photos…';
  try {
    const imgs = (await Promise.all(ids.map(getPhoto))).filter(Boolean);
    if (!imgs.length) throw new Error('The photos are not on this phone yet — wait for sync.');
    if (hasClaude()) {
      const r = await askClaude(kind === 'note' ? NOTE_PROMPT : IN_PROMPT, imgs);
      mergeItems(r.items || [], kind === 'note' ? r.name : '', kind === 'note' ? r.notes : '');
    } else {
      let text = ''; for (const d of imgs) text += (await phoneRead(d)) + '\n';
      const r = linesToItems(text); mergeItems(r.items, r.name, '');
    }
  } catch (e) { toast(e.message || 'Could not read the photo — try a closer, brighter shot.', 7000); }
  finally { btn.disabled = false; btn.textContent = label; }
}

/* ---------- settings ---------- */
function renderSettings() {
  $('#topTitle').textContent = 'Settings'; $('#bar').innerHTML = '';
  const k = Sync.key();
  app.innerHTML = `<div class="pg"><h3>Share with family <small>${Sync.state === 'on' ? 'Synced' : Sync.on ? 'Connecting' : 'Off'}</small></h3>
  ${Sync.on ? `<p>This phone is synced. To add your wife's phone, install the app there, open Settings and paste this <b>sync key</b>:</p>
    <div class="key" id="synckey">${esc(k)}</div><div class="row" style="margin-top:10px"><button class="pri" data-act="copyKey">Copy sync key</button><button class="ghost" data-act="stopSync">Turn off sync on this phone</button></div>
    <p class="note">Anyone with this key can see and change the inventory. Only send it to family.</p>`
  : `<p>Sync lets you and your wife see the same totes, photos and search on both phones. It's free with a Google Firebase project.</p>
    <ul class="steps"><li><b>Already synced on another phone?</b> Copy the sync key there (Settings) and paste it below.</li>
    <li><b>First phone?</b> Paste your <b>firebaseConfig</b> from Firebase. The steps are in the app's README on GitHub. If you set up Firebase for your Today app, you can reuse that same project.</li></ul>
    <textarea id="syncIn" rows="5" placeholder="Paste firebaseConfig { ... }  or a sync key BIN1...."></textarea>
    <button class="pri ai" data-act="startSync">Connect</button>`}
  </div>
  <div class="pg"><h3>Excel file</h3>
    <p class="note" style="margin-top:6px">Make an Excel file (.xlsx) of every section, tote and item. Send it to another phone, open it in Excel or Google Sheets, or keep it as a backup. Opening a file adds what's in it to this phone and never erases anything. Photos aren't included; use sync for photos.</p>
    ${excelButtons()}
  </div>
  <div class="pg"><h3>Reading handwriting</h3>
    <p class="note" style="margin-top:6px">${hasPhoneReader() ? 'This Android app already reads neat writing for free, on the phone. ' : ''}A Claude API key reads messy handwriting much better and unlocks “Identify items from inside photos”. Get one at console.anthropic.com — each photo costs about a cent. The key stays on this phone only.</p>
    <label class="f"><span>Claude API key</span><input id="aikey" type="password" autocomplete="off" value="${esc(AI.key)}" placeholder="sk-ant-..."></label>
    <label class="f"><span>Model</span><select id="aimodel"><option value="claude-sonnet-5-5">Claude Sonnet 5.5 (best for handwriting)</option><option value="claude-haiku-5-5">Claude Haiku 5.5 (faster, lower cost)</option></select></label>
  </div>
  <div class="pg"><h3>About</h3><p class="note">Everything is saved on this phone. With sync on, a copy is kept in your Firebase project so other phones can see it.</p></div>`;
  $('#aimodel').value = AI.model || 'claude-sonnet-5-5';
}

/* ---------- actions ---------- */
function newZone() { const id = 'z' + rid(10); put('zones', id, { letter: nextLetter(), name: '', desc: '', photos: [], created: Date.now() }, 0); go('zone-' + id); }
function newBin(zid = '') { const id = 'b' + rid(10), code = nextCode(zid); put('bins', id, { code, name: '', zoneId: zid, items: [], notes: '', photos: { in: [], note: [], out: [] }, created: Date.now() }, 0); go('bin-' + id); toast(`Tote ${code} created — write that number on its lid.`, 5000); return id; }
function addItem() {
  const n = $('#newItem').value.trim(); if (!n) return;
  const b = B(st.id); put('bins', b.id, { items: [...(b.items || []), { n, q: $('#newQty').value.trim() }] }, 0);
  $('#newItem').value = ''; $('#newQty').value = ''; binParts(true); $('#newItem').focus();
}
$('#q').addEventListener('input', (e) => { st.q = e.target.value; renderHome(); hydrate(); });
$('#back').onclick = () => window.__back();
$('#openSettings').onclick = () => go('settings');

document.addEventListener('click', async (e) => {
  const row0 = e.target.closest('tr[data-bin]'); if (row0) return go('bin-' + row0.dataset.bin);
  const t = e.target.closest('button,[data-photo]'); if (!t) return;
  if (t.dataset.go) return go(t.dataset.go);
  if (t.dataset.photo) return openViewer(t.dataset.photo, t.dataset.kind, t.src);
  if (await mapClick(t, e)) return;
  const row = t.closest('.item');
  if (row && t.classList.contains('x')) { const b = B(st.id), items = [...(b.items || [])]; items.splice(+row.dataset.i, 1); put('bins', b.id, { items }, 0); return binParts(true); }
  switch (t.dataset.act) {
    case 'addZone': return newZone();
    case 'addBin': return newBin('');
    case 'addBinHere': return newBin(st.id);
    case 'addItem': return addItem();
    case 'readNote': return readPhotos('note', t);
    case 'readInside': return readPhotos('in', t);
    case 'delZone': {
      const z = Z(st.id), bs = binsIn(z.id);
      if (!(await ask(`Delete section ${z.letter}?${bs.length ? ` Its ${plural(bs.length, 'tote')} will be kept, just not on a section.` : ''}`))) return;
      bs.forEach((b) => put('bins', b.id, { zoneId: '' }, 0)); (z.photos || []).forEach(dropPhoto); remove('zones', z.id); return go('home');
    }
    case 'delBin': {
      const b = B(st.id); if (!(await ask(`Delete tote ${b.code} with its item list and photos?`))) return;
      Object.values(b.photos || {}).flat().forEach(dropPhoto); remove('bins', b.id); return go('home');
    }
    case 'startSync': {
      const o = parseSetup($('#syncIn').value);
      if (!o) return toast('That doesn\'t look like a firebaseConfig or a sync key.', 5000);
      t.disabled = true; t.textContent = 'Connecting…';
      try { await Sync.start(o); toast('Sync is on. Copy the sync key for your wife\'s phone.', 6000); renderSettings(); }
      catch (er) { toast(er.code === 'auth/operation-not-allowed' || er.code === 'auth/admin-restricted-operation' ? 'Turn on Anonymous sign-in in Firebase → Authentication.' : 'Could not connect: ' + er.message, 8000); t.disabled = false; t.textContent = 'Connect'; }
      return;
    }
    case 'copyKey': try { await navigator.clipboard.writeText(Sync.key()); toast('Sync key copied'); } catch { const r = document.createRange(); r.selectNodeContents($('#synckey')); getSelection().removeAllRanges(); getSelection().addRange(r); toast('Key selected — tap Copy'); } return;
    case 'sendXlsx': return exportXlsx('send');
    case 'saveXlsx': return exportXlsx('save');
    case 'sort': { const k = t.dataset.k; TB.dir = TB.sort === k ? -TB.dir : 1; TB.sort = k; return tableRows(); }
    case 'stopSync': if (await ask('Turn off sync on this phone? Your totes stay on this phone; other phones keep theirs.', 'Turn off')) Sync.stop(); return;
  }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.target.id === 'newItem' || e.target.id === 'newQty')) { e.preventDefault(); addItem(); } });
document.addEventListener('input', (e) => {
  const t = e.target, id = st.id;
  const map = { zname: ['zones', 'name'], zdesc: ['zones', 'desc'], bname: ['bins', 'name'], bcode: ['bins', 'code'], bnotes: ['bins', 'notes'] };
  if (map[t.id]) { const [c, f] = map[t.id]; put(c, id, { [f]: t.value }); if (t.id === 'bcode') $('#topTitle').textContent = 'Tote ' + t.value; return; }
  if (t.id === 'tq') { TB.q = t.value; return tableRows(); }
  if (mapInput(t)) return;
  if (t.id === 'zlevels' || t.id === 'zslots') { const v = parseInt(t.value); if (v >= 1) { put('zones', id, { [t.id === 'zlevels' ? 'levels' : 'slots']: Math.min(t.id === 'zlevels' ? 12 : 8, v) }, 300); const z = Z(id); $('#zrack').innerHTML = rackHTML(z, null); } return; }
  if (t.id === 'aikey') { AI.key = t.value.trim(); lsSet(AI_KEY, AI); return; }
  const row = t.closest('.item');
  if (row) { const b = B(id), items = (b.items || []).map((x) => ({ ...x })), i = +row.dataset.i; if (!items[i]) return; if (t.classList.contains('in')) items[i].n = t.value; else items[i].q = t.value; put('bins', id, { items }); }
});
document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.id === 'bzone') { put('bins', st.id, { zoneId: t.value, level: 0, slot: 0 }, 0); binParts(false); return; }
  if (t.id === 'blevel' || t.id === 'bslot') {
    const b = B(st.id), l = +$('#blevel').value, k = l ? +$('#bslot').value || 1 : 0;
    if (l) placeBin(b.id, b.zoneId, l, k); else put('bins', b.id, { level: 0, slot: 0 }, 0);
    binParts(false); return;
  }
  if (t.id === 'aimodel') { AI.model = t.value; lsSet(AI_KEY, AI); return; }
  if (t.dataset.scan !== undefined && t.files?.length) {
    const files = [...t.files]; t.value = '';
    const id = newBin('');
    const ids = await addPhotos(files); if (!ids.length) return;
    put('bins', id, { photos: { in: [], out: [], note: ids } }, 0);
    if (st.view === 'bin' && st.id === id) { binParts(false); if (hasClaude() || hasPhoneReader()) { const btn = document.querySelector('[data-act=readNote]'); if (btn) readPhotos('note', btn); } else toast('Photo saved. Type the items in, or add a Claude key in Settings to read handwriting.', 6000); }
    return;
  }
  if (t.dataset.import !== undefined && t.files?.length) { const f = t.files[0]; t.value = ''; return importFile(f); }
  if (t.dataset.up && t.files?.length) {
    const kind = t.dataset.up, files = [...t.files], id = st.id; t.value = '';
    const ids = await addPhotos(files); if (!ids.length) return;
    if (kind === 'zone') { const z = Z(id); put('zones', id, { photos: [...(z.photos || []), ...ids] }, 0); if (st.view === 'zone') zoneParts(); }
    else {
      const b = B(id), ph = { in: [], note: [], out: [], ...(b.photos || {}) }; ph[kind] = [...(ph[kind] || []), ...ids]; put('bins', id, { photos: ph }, 0);
      if (st.view === 'bin' && st.id === id) { binParts(false); if (kind === 'note' && (hasClaude() || hasPhoneReader())) { const btn = document.querySelector('[data-act=readNote]'); if (btn) readPhotos('note', btn); } }
    }
  }
});
let vcur = null;
function openViewer(id, kind, src) { vcur = { id, kind }; $('#vimg').src = src || ''; if (!src) getPhoto(id).then((d) => { if (d) $('#vimg').src = d; }); $('#viewer').hidden = false; }
$('#vclose').onclick = () => ($('#viewer').hidden = true);
$('#viewer').addEventListener('click', (e) => { if (e.target.id === 'viewer') $('#viewer').hidden = true; });
$('#vdel').onclick = async () => {
  const { id, kind } = vcur; $('#viewer').hidden = true; if (!(await ask('Delete this photo?'))) return;
  if (kind === 'zone') { const z = Z(st.id); put('zones', z.id, { photos: (z.photos || []).filter((x) => x !== id) }, 0); zoneParts(); }
  else { const b = B(st.id), ph = { ...(b.photos || {}) }; ph[kind] = (ph[kind] || []).filter((x) => x !== id); put('bins', b.id, { photos: ph }, 0); binParts(false); }
  dropPhoto(id);
};

/* ---------- Excel file (.xlsx): write, read, table view ---------- */
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function zipStore(files) {
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  for (const f of files) {
    const nm = enc.encode(f.name), d = typeof f.data === 'string' ? enc.encode(f.data) : f.data, crc = crc32(d);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true); h.setUint16(10, 0, true); h.setUint16(12, 0x21, true);
    h.setUint32(14, crc, true); h.setUint32(18, d.length, true); h.setUint32(22, d.length, true); h.setUint16(26, nm.length, true); h.setUint16(28, 0, true);
    parts.push(new Uint8Array(h.buffer), nm, d);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, 0, true); c.setUint16(14, 0x21, true);
    c.setUint32(16, crc, true); c.setUint32(20, d.length, true); c.setUint32(24, d.length, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), nm); off += 30 + nm.length + d.length;
  }
  const cs = central.reduce((s, a) => s + a.length, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, cs, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: XLSX_MIME });
}
const xesc = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const colName = (i) => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
function sheetXml(rows, widths) {
  const body = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
    const ref = colName(ci) + (ri + 1), st = ri === 0 ? ' s="1"' : '';
    if (ri > 0 && typeof v === 'number') return `<c r="${ref}"${st}><v>${v}</v></c>`;
    return `<c r="${ref}" t="inlineStr"${st}><is><t xml:space="preserve">${xesc(v)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const last = colName(rows[0].length - 1) + rows.length;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData><autoFilter ref="A1:${last}"/></worksheet>`;
}
function buildXlsx(sheets) { // [{name, rows, widths}]
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xesc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames>${sheets.map((s, i) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${xesc(s.name)}'!$A$1:$${colName(s.rows[0].length - 1)}$${s.rows.length}</definedName>`).join('')}</definedNames></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF5C518"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s.rows, s.widths) })),
  ];
  return zipStore(files);
}
const qnum = (q) => (/^\d+(\.\d+)?$/.test(String(q ?? '').trim()) ? +q : String(q ?? ''));
function inventorySheets() {
  const zs = sortZ(), allBins = live('bins').sort((a, b) => num(a.code, b.code));
  const zl = (b) => Z(b.zoneId)?.letter || '', zn = (b) => (Z(b.zoneId) ? zname(b.zoneId) : '');
  const items = [['Section', 'Section name', 'Tote #', 'Tote name', 'Item', 'Qty', 'Section ID', 'Tote ID']];
  for (const b of allBins) for (const it of b.items || []) items.push([zl(b), zn(b), b.code || '', b.name || '', it.n || '', qnum(it.q), Z(b.zoneId) ? b.zoneId : '', b.id]);
  const totes = [['Tote #', 'Tote name', 'Section', 'Section name', 'Shelf # (1 = top)', 'Spot # (1 = left)', 'Where', 'Items', 'Photos', 'Notes', 'Section ID', 'Tote ID']];
  for (const b of allBins) { const pz = placed(b, Z(b.zoneId)); totes.push([b.code || '', b.name || '', zl(b), zn(b), pz ? b.level : '', pz ? b.slot : '', whereText(b), nItems(b), Object.values(b.photos || {}).flat().length, b.notes || '', Z(b.zoneId) ? b.zoneId : '', b.id]); }
  const secs = [['Section', 'Section name', 'Where / notes', 'Shelves', 'Totes per shelf', 'Totes', 'Items', 'Section ID']];
  for (const z of zs) { const bs = binsIn(z.id); secs.push([z.letter, z.name || '', z.desc || '', levelsOf(z), slotsOf(z), bs.length, bs.reduce((s, b) => s + nItems(b), 0), z.id]); }
  return [
    { name: 'Items', rows: items, widths: [9, 22, 9, 24, 32, 7, 14, 14] },
    { name: 'Totes', rows: totes, widths: [9, 24, 9, 22, 10, 10, 40, 8, 8, 36, 14, 14] },
    { name: 'Sections', rows: secs, widths: [9, 24, 30, 9, 13, 8, 8, 14] },
  ];
}
function blobToB64(blob) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); }); }
async function exportXlsx(how) {
  if (!live('bins').length && !live('zones').length) return toast('Nothing to export yet — add a section or tote first.');
  const d = new Date(), stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const name = `Basement inventory ${stamp}.xlsx`, blob = buildXlsx(inventorySheets());
  if (window.Android?.shareFile) {
    const b64 = await blobToB64(blob);
    if (how === 'save') { if (Android.saveFile(name, XLSX_MIME, b64)) return toast(`Saved to Downloads: ${name}`, 6000); toast('This phone can\'t save to Downloads — choose where to send it instead.'); }
    return Android.shareFile(name, XLSX_MIME, b64);
  }
  const f = new File([blob], name, { type: XLSX_MIME });
  if (how === 'send' && navigator.canShare?.({ files: [f] })) { try { await navigator.share({ files: [f], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000); toast('Excel file downloaded');
}

/* reading .xlsx / .csv */
async function unzip(buf) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf), dec = new TextDecoder(); let e = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('That file isn\'t an Excel (.xlsx) file.');
  const n = dv.getUint16(e + 10, true), out = {}; let p = dv.getUint32(e + 16, true);
  for (let k = 0; k < n; k++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nl)); p += 46 + nl + xl + cl;
    const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
    out[name.toLowerCase()] = { method, data: u8.subarray(start, start + csize) };
  }
  return async (name) => {
    const f = out[name.toLowerCase()]; if (!f) return null;
    let d = f.data;
    if (f.method === 8) d = new Uint8Array(await new Response(new Blob([d]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    else if (f.method !== 0) throw new Error('This Excel file uses a format the app can\'t open.');
    return dec.decode(d);
  };
}
const colIdx = (ref) => { const m = /^[A-Z]+/.exec(ref); let n = 0; for (const ch of m ? m[0] : 'A') n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
async function readXlsx(buf) {
  const get = await unzip(buf), P = (s) => new DOMParser().parseFromString(s, 'application/xml'), kids = (el, tag) => [...el.getElementsByTagName(tag)];
  const wbx = await get('xl/workbook.xml'); if (!wbx) throw new Error('That file isn\'t an Excel (.xlsx) file.');
  const rels = {}; const rx = await get('xl/_rels/workbook.xml.rels');
  if (rx) kids(P(rx), 'Relationship').forEach((r) => { rels[r.getAttribute('Id')] = r.getAttribute('Target'); });
  const ssx = await get('xl/sharedStrings.xml');
  const ss = ssx ? kids(P(ssx), 'si').map((si) => kids(si, 't').filter((t) => t.parentNode.nodeName !== 'rPh').map((t) => t.textContent).join('')) : [];
  const sheets = {};
  for (const s of kids(P(wbx), 'sheet')) {
    const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    let t = rels[rid] || ''; t = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, '');
    const x = await get(t); if (!x) continue;
    const rows = [];
    for (const row of kids(P(x), 'row')) {
      const r = []; let ci = 0;
      for (const c of kids(row, 'c')) {
        const ref = c.getAttribute('r'); if (ref) ci = colIdx(ref);
        const ty = c.getAttribute('t'), v = c.getElementsByTagName('v')[0]?.textContent ?? '';
        r[ci] = ty === 's' ? ss[+v] ?? '' : ty === 'inlineStr' ? kids(c, 't').map((n) => n.textContent).join('') : v;
        ci++;
      }
      rows.push(Array.from(r, (x) => x ?? ''));
    }
    sheets[s.getAttribute('name')] = rows;
  }
  return sheets;
}
function parseCSV(text) {
  const rows = []; let row = [], cur = '', q = false;
  const sep = (text.split('\n')[0].match(/;/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
function asTable(rows) {
  if (!rows || !rows.length) return [];
  const h = rows[0].map((c) => String(c ?? '').trim().toLowerCase());
  return rows.slice(1).filter((r) => r.some((c) => String(c ?? '').trim())).map((r) => { const o = {}; h.forEach((k, i) => { if (k) o[k] = String(r[i] ?? '').trim(); }); return o; });
}
const pick = (o, ...keys) => { for (const k of keys) if (o[k] !== undefined && o[k] !== '') return o[k]; return ''; };
async function importFile(file) {
  toast('Opening file…', 60000);
  try {
    let sheets;
    if (/\.csv$/i.test(file.name) || file.type === 'text/csv') sheets = { Items: parseCSV(await file.text()) };
    else sheets = await readXlsx(await file.arrayBuffer());
    const byName = (n) => { const k = Object.keys(sheets).find((x) => x.trim().toLowerCase() === n); return k ? asTable(sheets[k]) : null; };
    const secRows = byName('sections') || [], toteRows = byName('totes') || [];
    const itemRows = byName('items') || byName('inventory') || asTable(sheets[Object.keys(sheets)[0]]);
    let nz = 0, nb = 0, ni = 0;
    const findZone = (o) => {
      const id = pick(o, 'section id'), letter = pick(o, 'section', 'section letter', 'shelf'), name = pick(o, 'section name', 'shelf name');
      if (!letter && !name && !id) return '';
      let z = (id && S.zones[id]) || live('zones').find((x) => letter && String(x.letter).toLowerCase() === letter.toLowerCase()) || live('zones').find((x) => name && String(x.name).toLowerCase() === name.toLowerCase());
      if (z) { const f = {}; if (z.del) f.del = false; if (name && !z.name) f.name = name; if (Object.keys(f).length) put('zones', z.id, f, 0); return z.id; }
      const zid = id || 'z' + rid(10);
      put('zones', zid, { letter: letter || nextLetter(), name: name || '', desc: pick(o, 'where / notes', 'where', 'notes'), photos: [], created: Date.now(), del: false }, 0); nz++;
      return zid;
    };
    for (const o of secRows) { const zid = findZone(o); if (!zid) continue; const d = pick(o, 'where / notes'), f = {}; if (d && !S.zones[zid].desc) f.desc = d; const lv = parseInt(pick(o, 'shelves')), sl = parseInt(pick(o, 'totes per shelf')); if (lv > 0) f.levels = Math.min(12, lv); if (sl > 0) f.slots = Math.min(8, sl); if (Object.keys(f).length) put('zones', zid, f, 0); }
    const findTote = (o) => {
      const id = pick(o, 'tote id'), code = pick(o, 'tote #', 'tote', 'tote number', 'bin', 'box'), name = pick(o, 'tote name', 'bin name', 'box name');
      if (!code && !name && !id) return '';
      const zid = findZone(o);
      let b = (id && S.bins[id]) || live('bins').find((x) => code && String(x.code).toLowerCase() === code.toLowerCase()) || (!code && live('bins').find((x) => name && String(x.name).toLowerCase() === name.toLowerCase()));
      if (b) { const f = {}; if (b.del) f.del = false; if (name && !b.name) f.name = name; if (zid && !Z(b.zoneId)) f.zoneId = zid; if (Object.keys(f).length) put('bins', b.id, f, 0); return b.id; }
      const bid = id || 'b' + rid(10);
      put('bins', bid, { code: code || nextCode(zid), name: name || '', zoneId: zid, items: [], notes: '', photos: { in: [], note: [], out: [] }, created: Date.now(), del: false }, 0); nb++;
      return bid;
    };
    for (const o of toteRows) { const bid0 = findTote(o), lv = parseInt(pick(o, 'shelf # (1 = top)', 'shelf #', 'shelf level')), sp = parseInt(pick(o, 'spot # (1 = left)', 'spot #', 'spot')); if (bid0 && lv > 0 && !(S.bins[bid0].level > 0)) put('bins', bid0, { level: lv, slot: sp > 0 ? sp : 1 }, 0); }
    for (const o of toteRows) { const bid = findTote(o); const n = pick(o, 'notes'); if (bid && n && !String(S.bins[bid].notes || '').includes(n)) put('bins', bid, { notes: [S.bins[bid].notes, n].filter(Boolean).join('\n') }, 0); }
    const add = {};
    for (const o of itemRows) {
      const n = pick(o, 'item', 'items', 'item name', 'name', 'contents'); if (!n) continue;
      const bid = findTote(o) || findTote({ 'tote #': 'T-IMPORT', 'tote name': 'Imported items' });
      (add[bid] = add[bid] || []).push({ n, q: pick(o, 'qty', 'quantity', 'count', '#') });
    }
    for (const [bid, list] of Object.entries(add)) {
      const b = S.bins[bid], items = [...(b.items || [])], have = new Map(items.map((i, k) => [String(i.n).toLowerCase(), k]));
      for (const it of list) { const k = it.n.toLowerCase(); if (have.has(k)) { const x = items[have.get(k)]; if (it.q && !x.q) items[have.get(k)] = { ...x, q: it.q }; continue; } have.set(k, items.length); items.push(it); ni++; }
      put('bins', bid, { items }, 0);
    }
    toast(nz + nb + ni ? `Added ${plural(nz, 'section')}, ${plural(nb, 'tote')} and ${plural(ni, 'item')}.` : 'Everything in that file is already in the app.', 7000);
    render();
  } catch (e) { toast(e.message || 'Could not open that file.', 7000); }
}

/* spreadsheet-style table */
const TB = { q: '', sort: 'tote', dir: 1 };
const excelButtons = () => `<div class="row" style="margin-top:10px"><button class="pri" data-act="sendXlsx">Send Excel file</button><button class="sec" data-act="saveXlsx">Save to phone</button>
  <label class="btnlike ghost">Open Excel file<input type="file" accept=".xlsx,.csv,${XLSX_MIME},text/csv" data-import></label></div>`;
function renderTable() {
  $('#topTitle').textContent = 'Table view';
  $('#bar').innerHTML = '';
  app.innerHTML = `<input id="tq" type="search" placeholder="Filter rows…" value="${esc(TB.q)}" aria-label="Filter table">
  <p class="note" id="tcount"></p><div class="tw"><table class="t"><thead><tr>
  <th data-act="sort" data-k="tote">Tote</th><th data-act="sort" data-k="item">Item</th><th data-act="sort" data-k="qty" class="q">Qty</th><th data-act="sort" data-k="sec">Section</th></tr></thead><tbody id="tbody"></tbody></table></div>
  ${excelButtons()}<p class="note">Tap a row to open that tote. Tap a column title to sort.</p>`;
  tableRows();
}
function tableRows() {
  const tb = $('#tbody'); if (!tb) return;
  const toks = TB.q.trim().toLowerCase().split(/\s+/).filter(Boolean), rows = [];
  for (const b of live('bins')) {
    const its = (b.items || []).length ? b.items : [{ n: '', q: '' }];
    for (const it of its) {
      const r = { b, item: it.n || '', qty: it.q || '', tote: b.code || '', name: b.name || '', sec: Z(b.zoneId) ? `${Z(b.zoneId).letter} ${Z(b.zoneId).name || ''}`.trim() : '' };
      const hay = [r.item, r.tote, r.name, r.sec].join(' ').toLowerCase();
      if (toks.every((t) => hay.includes(t))) rows.push(r);
    }
  }
  const k = TB.sort, d = TB.dir;
  rows.sort((a, b) => d * (k === 'qty' ? (parseFloat(a.qty) || 0) - (parseFloat(b.qty) || 0) : num(a[k], b[k]) || num(a.tote, b.tote) || num(a.item, b.item)));
  $('#tcount').textContent = `${plural(rows.filter((r) => r.item).length, 'item')} in ${plural(new Set(rows.map((r) => r.b.id)).size, 'tote')}`;
  tb.innerHTML = rows.map((r) => `<tr data-bin="${esc(r.b.id)}"><td><b>${hl(r.tote, toks)}</b><small>${hl(r.name, toks)}</small></td><td>${r.item ? hl(r.item, toks) : '<small>(no items)</small>'}</td><td class="q">${esc(r.qty)}</td><td>${hl(r.sec, toks)}</td></tr>`).join('')
    || '<tr><td colspan="4"><small>No rows.</small></td></tr>';
}

/* ---------- Basement map: floor plan (blueprint) + racks ---------- */
const U = 10; // svg units per foot
const MAP = { zid: null, arrange: false, sel: null, move: false, picked: null, slot: null, drag: null };
const plan = () => ({ w: 40, h: 30, features: [], ...(S.plan.main && !S.plan.main.del ? S.plan.main : {}) });
const FEAT = { stairs: ['Stairs', 4, 9], door: ['Door', 3, 0.6], furnace: ['Furnace', 3, 3], heater: ['Water heater', 2, 2], window: ['Window', 3, 0.6], other: ['Other', 3, 3] };
const ord = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) ? 0 : n % 10] || 'th');
const levelsOf = (z) => Math.max(1, Math.min(12, +z?.levels || 4)), slotsOf = (z) => Math.max(1, Math.min(8, +z?.slots || 2));
function levelName(z, l) { const n = levelsOf(z); if (n === 1) return 'the shelf'; if (l === 1) return 'top shelf'; if (l === n) return 'bottom shelf'; return `${ord(l)} shelf from top`; }
function spotName(z, s) { const n = slotsOf(z); if (n === 1) return ''; if (n === 2) return s === 1 ? 'left' : 'right'; if (n === 3) return ['left', 'middle', 'right'][s - 1]; return `${ord(s)} from left`; }
const placed = (b, z) => z && b.level >= 1 && b.level <= levelsOf(z) && b.slot >= 1 && b.slot <= slotsOf(z);
function whereText(b, long = true) {
  const z = Z(b.zoneId); if (!z) return 'Not on a section';
  let t = long ? `Section ${z.letter}${z.name ? ' — ' + z.name : ''}` : `Section ${z.letter}`;
  if (placed(b, z)) { const sp = spotName(z, b.slot); t += ` · ${levelName(z, b.level)}${sp ? ', ' + sp : ''}`; }
  return t;
}
function zoneBox(z, i) { // floor-plan rectangle in feet; unplaced ones line up along the top wall
  if (z.px != null) return { x: +z.px, y: +z.py, w: +z.pw || 3, h: +z.ph || 1.5 };
  return { x: 1 + (i % 7) * 5, y: 1 + Math.floor(i / 7) * 4, w: 3, h: 1.5 };
}

/* blueprint drawing of a rack for the home page (uses section A's real totes when there are some) */
function blueprintRack() {
  const z = sortZ()[0], L = z ? Math.min(levelsOf(z), 5) : 4, N = z ? Math.min(slotsOf(z), 3) : 2;
  const at = {}; if (z) for (const b of binsIn(z.id)) if (placed(b, z) && b.level <= L && b.slot <= N) at[b.level + '-' + b.slot] = b;
  const W = 300, H = 230, x0 = 70, x1 = 230, top = 30, bot = 200, lh = (bot - top) / L, sw = (x1 - x0 - 8) / N;
  let s = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Blueprint of a storage rack with totes">
  <defs><pattern id="bpg" width="10" height="10" patternUnits="userSpaceOnUse"><path d="M10 0H0V10" fill="none" stroke="#5f8fd0" stroke-width=".5" opacity=".55"/></pattern></defs>
  <rect width="${W}" height="${H}" fill="#1b4f8f"/><rect width="${W}" height="${H}" fill="url(#bpg)"/>
  <g stroke="#eaf2ff" fill="none" stroke-width="2"><line x1="${x0}" y1="${top - 8}" x2="${x0}" y2="${bot + 12}"/><line x1="${x1}" y1="${top - 8}" x2="${x1}" y2="${bot + 12}"/></g>`;
  for (let l = 1; l <= L; l++) {
    const yb = top + l * lh; // shelf board under this level
    s += `<rect x="${x0 - 4}" y="${yb - 3}" width="${x1 - x0 + 8}" height="6" fill="#f5c518" stroke="#eaf2ff" stroke-width="1"/>`;
    for (let k = 1; k <= N; k++) {
      const b = at[l + '-' + k], bx = x0 + 4 + (k - 1) * sw + 3, bw = sw - 6, bh = lh - 12, by = yb - 3 - bh;
      if (z && !b) { s += `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" fill="none" stroke="#9fc0ec" stroke-dasharray="4 3"/>`; continue; }
      s += `<path d="M${bx + 3} ${by + 7}h${bw - 6}l-3 ${bh - 7}h${-(bw - 12)}z" fill="#151514" stroke="#eaf2ff" stroke-width=".8"/>
      <rect x="${bx}" y="${by}" width="${bw}" height="8" rx="2" fill="#f5c518" stroke="#eaf2ff" stroke-width=".8"/>
      <rect x="${bx + bw / 2 - 12}" y="${by + bh / 2 - 2}" width="24" height="10" rx="1.5" fill="none" stroke="#f5c518" stroke-width=".8"/>`;
      if (b) s += `<text x="${bx + bw / 2}" y="${by + bh / 2 + 6}" text-anchor="middle" font-family="Archivo,Inter,sans-serif" font-weight="800" font-size="8" fill="#f5c518">${esc(b.code)}</text>`;
    }
    s += `<text x="${x1 + 12}" y="${yb - lh / 2 + 3}" font-family="Inter,sans-serif" font-size="9" fill="#cfe0fa">${l === 1 ? 'TOP' : l === L ? 'BOTTOM' : 'SHELF ' + l}</text>`;
  }
  s += `<g stroke="#cfe0fa" stroke-width=".8" fill="#cfe0fa" font-family="Inter,sans-serif" font-size="9">
    <line x1="${x0}" y1="${bot + 22}" x2="${x1}" y2="${bot + 22}"/><path d="M${x0} ${bot + 22}l6 -3v6zM${x1} ${bot + 22}l-6 -3v6z" stroke="none"/>
    <text x="${(x0 + x1) / 2}" y="${bot + 18}" text-anchor="middle" stroke="none">${z ? 'SECTION ' + esc(z.letter) : 'RACK'} · ${N} ${N === 1 ? 'TOTE' : 'TOTES'} WIDE</text>
    <line x1="${x0 - 22}" y1="${top}" x2="${x0 - 22}" y2="${bot}"/><path d="M${x0 - 22} ${top}l-3 6h6zM${x0 - 22} ${bot}l-3 -6h6z" stroke="none"/>
    <text transform="translate(${x0 - 28} ${(top + bot) / 2}) rotate(-90)" text-anchor="middle" stroke="none">${L} SHELVES</text></g>
  <text x="12" y="18" font-family="Archivo,Inter,sans-serif" font-weight="800" font-size="11" fill="#eaf2ff" letter-spacing=".5">BASEMENT MAP</text></svg>`;
  return s;
}

/* floor plan */
function planSVG(hotZone) {
  const p = plan(), W = p.w * U, H = p.h * U, zs = sortZ();
  let s = `<svg id="plansvg" viewBox="-6 -6 ${W + 12} ${H + 12}" xmlns="http://www.w3.org/2000/svg">
  <defs><pattern id="g1" width="${U}" height="${U}" patternUnits="userSpaceOnUse"><path d="M${U} 0H0V${U}" fill="none" stroke="#5f8fd0" stroke-width=".4" opacity=".6"/></pattern>
  <pattern id="g5" width="${U * 5}" height="${U * 5}" patternUnits="userSpaceOnUse"><path d="M${U * 5} 0H0V${U * 5}" fill="none" stroke="#8fb3e6" stroke-width=".9" opacity=".7"/></pattern></defs>
  <rect x="-6" y="-6" width="${W + 12}" height="${H + 12}" fill="#1b4f8f"/><rect width="${W}" height="${H}" fill="url(#g1)"/><rect width="${W}" height="${H}" fill="url(#g5)"/>
  <rect width="${W}" height="${H}" fill="none" stroke="#eaf2ff" stroke-width="4"/>`;
  for (const f of p.features || []) {
    const sel = MAP.sel === 'f:' + f.id ? ' picked' : '', fs = Math.max(6, Math.min(14, Math.min(f.w, f.h) * U * 0.45));
    s += `<g class="f${sel}" data-el="f:${esc(f.id)}"><rect x="${f.x * U}" y="${f.y * U}" width="${f.w * U}" height="${f.h * U}" rx="2"/>`
      + (f.kind === 'stairs' ? Array.from({ length: Math.floor((f.h > f.w ? f.h : f.w)) }, (_, i) => f.h > f.w ? `<line x1="${f.x * U}" x2="${(f.x + f.w) * U}" y1="${(f.y + i + 1) * U}" y2="${(f.y + i + 1) * U}"/>` : `<line y1="${f.y * U}" y2="${(f.y + f.h) * U}" x1="${(f.x + i + 1) * U}" x2="${(f.x + i + 1) * U}"/>`).join('') : '')
      + `<text x="${(f.x + f.w / 2) * U}" y="${(f.y + f.h / 2) * U + fs / 3}" font-size="${fs}" text-anchor="middle">${esc(f.label)}</text></g>`;
  }
  zs.forEach((z, i) => {
    const b = zoneBox(z, i), cls = ['z', MAP.zid === z.id ? 'sel' : '', hotZone === z.id ? 'hot' : '', MAP.sel === 'z:' + z.id ? 'picked' : ''].join(' ');
    const fs = Math.max(8, Math.min(26, Math.min(b.w, b.h) * U * 0.62));
    const cx = (b.x + b.w / 2) * U, py = b.y * U > 30 ? b.y * U - 16 : (b.y + b.h) * U + 16;
    s += `<g class="${cls}" data-el="z:${esc(z.id)}"><rect x="${b.x * U}" y="${b.y * U}" width="${b.w * U}" height="${b.h * U}" rx="2"/>
      ${Math.min(b.w, b.h) >= 3 ? `<text x="${cx}" y="${(b.y + b.h / 2) * U + fs / 3}" font-size="${fs}" text-anchor="middle">${esc(z.letter)}</text>` : ''}
      <circle class="pin" cx="${cx}" cy="${py}" r="13"/><text class="pint" x="${cx}" y="${py + 5.5}" font-size="15" text-anchor="middle">${esc(z.letter)}</text></g>`;
  });
  s += `<text x="${W - 4}" y="${H - 6}" text-anchor="end" font-size="9" fill="#cfe0fa">${p.w} ft × ${p.h} ft · grid 1 ft</text></svg>`;
  return s;
}
function rackHTML(z, hotBin) {
  const L = levelsOf(z), N = slotsOf(z), at = {}, loose = [];
  for (const b of binsIn(z.id)) { const k = b.level + '-' + b.slot; if (placed(b, z) && !at[k]) at[k] = b; else loose.push(b); }
  let h = `<div class="rack">`;
  for (let l = 1; l <= L; l++) {
    h += `<div class="lvl"><span class="lvlname">${esc(levelName(z, l).replace(/^\w/, (c) => c.toUpperCase()))}</span><div class="slots" style="grid-template-columns:repeat(${N},minmax(0,1fr))">`;
    for (let k = 1; k <= N; k++) {
      const b = at[l + '-' + k];
      h += b ? `<button class="tote${b.id === hotBin ? ' hot' : ''}${MAP.picked === b.id ? ' picked' : ''}" data-slot="${z.id}|${l}|${k}" data-bin="${esc(b.id)}"><span class="lid"></span><b>${esc(b.code)}</b><small>${esc(b.name || '')}</small></button>`
        : `<button class="slot empty" data-slot="${z.id}|${l}|${k}" aria-label="Empty spot: ${esc(levelName(z, l))} ${esc(spotName(z, k))}">+</button>`;
    }
    h += `</div></div>`;
  }
  h += `</div>`;
  if (loose.length) h += `<p class="note">Not on a shelf yet (tap <b>Move totes</b>, tap one, then tap a spot):</p><div class="row">${loose.map((b) => `<button class="chip${MAP.picked === b.id ? ' picked' : ''}${b.id === hotBin ? ' hotc' : ''}" data-loose="${esc(b.id)}">${esc(b.code)} ${esc(b.name || '')}</button>`).join('')}</div>`;
  return h;
}
function renderMap() {
  $('#topTitle').textContent = 'Basement map'; $('#bar').innerHTML = '';
  let hotBin = null, hotZone = null;
  if (st.id && B(st.id)) { hotBin = st.id; hotZone = Z(B(st.id).zoneId) ? B(st.id).zoneId : null; }
  else if (st.id && Z(st.id)) hotZone = st.id;
  if (hotZone) MAP.zid = hotZone;
  if (!Z(MAP.zid)) MAP.zid = sortZ()[0]?.id || null;
  const hb = hotBin && B(hotBin);
  app.innerHTML = `${hb ? `<div class="banner"><b>${esc(hb.code)}</b> ${esc(hb.name || '')} is here: <b>${esc(whereText(hb))}</b></div>` : ''}
  <div class="plan${MAP.arrange ? ' arr' : ''}" id="planbox">${planSVG(hotZone)}</div>
  <div class="row" style="margin-top:10px"><button class="${MAP.arrange ? 'pri' : 'sec'}" data-act="arrange">${MAP.arrange ? 'Done arranging' : 'Arrange the floor plan'}</button></div>
  <div id="arrpanel"></div>
  <div id="rackbox"></div>`;
  mapParts(hotBin);
}
function mapParts(hotBin = (st.id && B(st.id) ? st.id : null)) {
  const pb = $('#planbox'); if (!pb) return;
  const hotZone = hotBin ? B(hotBin)?.zoneId : (Z(st.id) ? st.id : null);
  if (!MAP.drag) pb.innerHTML = planSVG(hotZone);
  pb.className = 'plan' + (MAP.arrange ? ' arr' : '');
  $('#arrpanel').innerHTML = MAP.arrange ? arrangePanel() : '<p class="note">Tap a shelf unit to see its totes. Use <b>Arrange</b> to drag shelves to where they really are and add the stairs, furnace and doors.</p>';
  const z = Z(MAP.zid);
  $('#rackbox').innerHTML = z ? `<h2 class="h2">Section ${esc(z.letter)} <small>${esc(z.name || '')}</small></h2>
    <div class="row" style="margin-bottom:10px"><button class="${MAP.move ? 'pri' : 'ghost'}" data-act="moveMode">${MAP.move ? 'Done moving' : 'Move totes'}</button><button class="ghost" data-go="zone-${esc(z.id)}">Open section</button></div>
    ${MAP.move ? '<p class="note">Tap a tote, then tap the spot where it goes. Tapping a full spot swaps the two.</p>' : ''}
    ${rackHTML(z, hotBin)}` : '<div class="empty"><b>No sections yet</b>Add a section from the home screen and it shows up here.</div>';
}
function arrangePanel() {
  const p = plan(); let h = '<div class="pg">';
  const [kind, id] = (MAP.sel || '').split(':');
  if (kind === 'z' && Z(id)) {
    const z = Z(id), b = zoneBox(z, sortZ().indexOf(z));
    h += `<h3>Section ${esc(z.letter)}</h3><div class="two"><label class="f"><span>Width (ft)</span><input id="ew" inputmode="decimal" value="${b.w}"></label><label class="f"><span>Depth (ft)</span><input id="eh" inputmode="decimal" value="${b.h}"></label></div><button class="ghost" data-act="rot">Turn 90°</button>`;
  } else if (kind === 'f') {
    const f = (p.features || []).find((x) => x.id === id);
    if (f) h += `<h3>${esc(f.label)}</h3><label class="f"><span>Label</span><input id="el" value="${esc(f.label)}"></label><div class="two"><label class="f"><span>Width (ft)</span><input id="ew" inputmode="decimal" value="${f.w}"></label><label class="f"><span>Depth (ft)</span><input id="eh" inputmode="decimal" value="${f.h}"></label></div><div class="row"><button class="ghost" data-act="rot">Turn 90°</button><button class="danger" data-act="delFeat">Remove</button></div>`;
  } else h += '<p class="note" style="margin-top:0">Drag a shelf or landmark to move it. Tap one to change its size.</p>';
  h += `<h3 style="margin-top:14px">Add to the plan</h3><div class="row" style="margin-top:8px">${Object.entries(FEAT).map(([k, v]) => `<button class="chip" data-feat="${k}">+ ${v[0]}</button>`).join('')}</div>
  <h3 style="margin-top:14px">Basement size</h3><div class="two"><label class="f"><span>Width (ft)</span><input id="pw" inputmode="decimal" value="${p.w}"></label><label class="f"><span>Length (ft)</span><input id="ph" inputmode="decimal" value="${p.h}"></label></div></div>`;
  return h;
}
const fnum = (v, min, max) => Math.max(min, Math.min(max, Math.round((parseFloat(v) || 0) * 2) / 2));
function setFeatures(fn) { const p = plan(); put('plan', 'main', { w: p.w, h: p.h, features: fn([...(p.features || []).map((f) => ({ ...f }))]) }, 300); }
function svgPt(e) { const svg = $('#plansvg'), m = svg.getScreenCTM().inverse(), q = new DOMPoint(e.clientX, e.clientY).matrixTransform(m); return { x: q.x / U, y: q.y / U }; }
function elBox(el) {
  const [k, id] = el.split(':');
  if (k === 'z') { const z = Z(id); return z ? zoneBox(z, sortZ().indexOf(z)) : null; }
  const f = (plan().features || []).find((x) => x.id === id); return f ? { x: f.x, y: f.y, w: f.w, h: f.h } : null;
}
function saveBox(el, box) {
  const [k, id] = el.split(':');
  if (k === 'z') put('zones', id, { px: box.x, py: box.y, pw: box.w, ph: box.h }, 300);
  else setFeatures((fs) => fs.map((f) => (f.id === id ? { ...f, ...box } : f)));
}
document.addEventListener('pointerdown', (e) => {
  const svg = e.target.closest('#plansvg'); if (!svg) return;
  const g = e.target.closest('[data-el]');
  if (!MAP.arrange) { if (g && g.dataset.el.startsWith('z:')) { MAP.zid = g.dataset.el.slice(2); if (st.id) { history.replaceState(null, '', '#map'); st.id = null; renderMap(); } else mapParts(null); } return; }
  if (!g) { MAP.sel = null; mapParts(); return; }
  e.preventDefault(); MAP.sel = g.dataset.el;
  const b = elBox(MAP.sel), p0 = svgPt(e); if (!b) return;
  MAP.drag = { el: MAP.sel, g, dx: p0.x - b.x, dy: p0.y - b.y, box: { ...b }, ox: b.x, oy: b.y };
  try { svg.setPointerCapture(e.pointerId); } catch {}
});
document.addEventListener('pointermove', (e) => {
  const d = MAP.drag; if (!d) return;
  const p = plan(), q = svgPt(e);
  d.box.x = fnum(q.x - d.dx, 0, Math.max(0, p.w - d.box.w)); d.box.y = fnum(q.y - d.dy, 0, Math.max(0, p.h - d.box.h));
  d.g.setAttribute('transform', `translate(${(d.box.x - d.ox) * U} ${(d.box.y - d.oy) * U})`);
});
document.addEventListener('pointerup', () => {
  const d = MAP.drag; if (!d) return; MAP.drag = null;
  if (d.box.x !== d.ox || d.box.y !== d.oy || S.zones[d.el.slice(2)]?.px == null) saveBox(d.el, d.box);
  if (d.el.startsWith('z:')) MAP.zid = d.el.slice(2);
  mapParts();
});
function placeBin(bid, zid, l, k) {
  const b = B(bid), z = Z(zid); if (!b || !z) return;
  const other = binsIn(zid).find((x) => x.id !== bid && x.level === l && x.slot === k);
  if (other) { if (b.zoneId === zid && placed(b, z)) put('bins', other.id, { level: b.level, slot: b.slot }, 0); else put('bins', other.id, { level: 0, slot: 0 }, 0); }
  put('bins', bid, { zoneId: zid, level: l, slot: k }, 0);
  toast(`${b.code} → ${whereText(B(bid), false)}`);
}
function openSheet(html) { $('#sheetBody').innerHTML = html; $('#sheet').hidden = false; }
function closeSheet() { $('#sheet').hidden = true; MAP.slot = null; }
function slotClick(t) {
  const [zid, l, k] = t.dataset.slot.split('|'), L = +l, K = +k, bid = t.dataset.bin;
  if (MAP.move) {
    if (bid && !MAP.picked) { MAP.picked = bid; return mapOrZoneParts(); }
    if (MAP.picked) { if (MAP.picked !== bid) placeBin(MAP.picked, zid, L, K); MAP.picked = null; return mapOrZoneParts(); }
  }
  if (bid) return go('bin-' + bid);
  const z = Z(zid); MAP.slot = { zid, l: L, k: K };
  const cands = live('bins').filter((b) => !placed(b, Z(b.zoneId))).sort((a, b) => (a.zoneId === zid ? -1 : 0) - (b.zoneId === zid ? -1 : 0) || num(a.code, b.code));
  openSheet(`<h3>${esc(levelName(z, L).replace(/^\w/, (c) => c.toUpperCase()))}${spotName(z, K) ? ', ' + esc(spotName(z, K)) : ''}</h3>
    <p class="note">Section ${esc(z.letter)}. Put a tote here:</p>
    <button class="pri" style="width:100%" data-act="newHere">+ New tote in this spot</button>
    ${cands.length ? `<p class="note">Or pick one that isn't on a shelf yet:</p><div class="tl">${cands.map((b) => `<button class="chip" data-placebin="${esc(b.id)}">${esc(b.code)} ${esc(b.name || '')} <small>${esc(Z(b.zoneId) ? 'Section ' + Z(b.zoneId).letter : 'no section')}</small></button>`).join('')}</div>` : ''}
    <button class="ghost" style="width:100%;margin-top:12px" data-act="closeSheet">Cancel</button>`);
}
function mapOrZoneParts() { if (st.view === 'map') mapParts(); else if (st.view === 'zone') zoneParts(); }
async function mapClick(t, e) {
  if (t.dataset.slot) { slotClick(t); return true; }
  if (t.dataset.loose) { if (!MAP.move) { MAP.move = true; } MAP.picked = MAP.picked === t.dataset.loose ? null : t.dataset.loose; mapOrZoneParts(); return true; }
  if (t.dataset.placebin) { const s = MAP.slot; closeSheet(); placeBin(t.dataset.placebin, s.zid, s.l, s.k); mapOrZoneParts(); return true; }
  if (t.dataset.feat) {
    const [label, w, h] = FEAT[t.dataset.feat], p = plan(), id = 'f' + rid(8);
    setFeatures((fs) => [...fs, { id, kind: t.dataset.feat, label, w, h, x: fnum(p.w / 2 - w / 2, 0, p.w), y: fnum(p.h / 2 - h / 2, 0, p.h) }]);
    MAP.sel = 'f:' + id; mapParts(); toast(`${label} added in the middle — drag it into place.`); return true;
  }
  switch (t.dataset.act) {
    case 'arrange': MAP.arrange = !MAP.arrange; MAP.sel = null; mapParts(); return true;
    case 'moveMode': MAP.move = !MAP.move; MAP.picked = null; mapOrZoneParts(); return true;
    case 'closeSheet': closeSheet(); return true;
    case 'newHere': { const s = MAP.slot; closeSheet(); const id = newBin(s.zid); put('bins', id, { level: s.l, slot: s.k }, 0); return true; }
    case 'rot': { const b = elBox(MAP.sel); if (b) { saveBox(MAP.sel, { ...b, w: b.h, h: b.w }); mapParts(); } return true; }
    case 'delFeat': { const id = MAP.sel.slice(2); setFeatures((fs) => fs.filter((f) => f.id !== id)); MAP.sel = null; mapParts(); return true; }
  }
  return false;
}
function mapInput(t) {
  if (t.id === 'pw' || t.id === 'ph') { const p = plan(); put('plan', 'main', { w: t.id === 'pw' ? fnum(t.value, 6, 200) : p.w, h: t.id === 'ph' ? fnum(t.value, 6, 200) : p.h, features: p.features || [] }, 600); clearTimeout(mapInput.t); mapInput.t = setTimeout(() => { const pb = $('#planbox'); if (pb) pb.innerHTML = planSVG(Z(st.id) ? st.id : B(st.id)?.zoneId); }, 400); return true; }
  if ((t.id === 'ew' || t.id === 'eh') && MAP.sel) { const b = elBox(MAP.sel); if (!b) return true; b[t.id === 'ew' ? 'w' : 'h'] = fnum(t.value, 0.5, 100); saveBox(MAP.sel, b); clearTimeout(mapInput.t); mapInput.t = setTimeout(() => { const pb = $('#planbox'); if (pb) pb.innerHTML = planSVG(); }, 400); return true; }
  if (t.id === 'el' && MAP.sel) { const id = MAP.sel.slice(2); setFeatures((fs) => fs.map((f) => (f.id === id ? { ...f, label: t.value } : f))); clearTimeout(mapInput.t); mapInput.t = setTimeout(() => { const pb = $('#planbox'); if (pb) pb.innerHTML = planSVG(); }, 400); return true; }
  return false;
}

/* ---------- start ---------- */
(async () => {
  try { const saved = await idb.get('kv', 'state'); if (saved) { S.zones = saved.zones || {}; S.bins = saved.bins || {}; S.plan = saved.plan || {}; } }
  catch { toast('This phone blocked storage — totes will not be saved.', 8000); }
  route();
  // One-time load of the basement inventory from the video walkthrough (Dec 2026). Adds only; never erases.
  if (!lsGet('basement.seed.video1')) {
    try {
      const r = await fetch('seed-video.xlsx');
      if (r.ok) { await importFile(new File([await r.blob()], 'seed-video.xlsx', { type: XLSX_MIME })); lsSet('basement.seed.video1', Date.now()); toast('Your basement video inventory was added: 10 sections and 115 items.', 8000); }
    } catch {}
  }
  const cfg = lsGet(SYNC_KEY);
  if (cfg) Sync.start(cfg).catch((e) => { Sync.state = 'error'; stats(); toast('Sync is offline: ' + e.message, 6000); });
  if ('serviceWorker' in navigator && location.protocol === 'https:' && !window.Android) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
