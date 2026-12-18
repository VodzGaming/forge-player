/* Forge Player: your phone's music and your Suno songs in one player.
   Plain script, no build step. Data lives in this browser's IndexedDB. */
{
'use strict';

// ---------- helpers ----------
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const AUDIO_EXT = /\.(mp3|m4a|aac|flac|ogg|oga|opus|wav|webm|weba|mp4|aiff?)$/i;
const MIME = {mp3:'audio/mpeg',m4a:'audio/mp4',mp4:'audio/mp4',aac:'audio/aac',flac:'audio/flac',ogg:'audio/ogg',oga:'audio/ogg',opus:'audio/ogg',wav:'audio/wav',webm:'audio/webm',weba:'audio/webm',aif:'audio/aiff',aiff:'audio/aiff'};
const mimeOf = n => MIME[(n.split('.').pop() || '').toLowerCase()] || 'audio/mpeg';
const sunoMp3 = id => `https://cdn1.suno.ai/${id}.mp3`;
const sunoImg = id => `https://cdn2.suno.ai/image_${id}.jpeg`;
const sunoPage = id => `https://suno.com/song/${id}`;
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const fmt = s => { if (!isFinite(s) || s < 0) s = 0; s = Math.floor(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const mb = n => n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + ' MB';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const hue = s => { let h = 7; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const collate = new Intl.Collator(undefined, {sensitivity: 'base', numeric: true}).compare;
const pref = {
  get(k, d) { try { const v = localStorage.getItem('fp.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('fp.' + k, JSON.stringify(v)); } catch {} },
};

let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
function status(msg) { const s = $('#scan'); s.textContent = msg || ''; s.hidden = !msg; }

// ---------- IndexedDB ----------
const DB = (() => {
  let p;
  const open = () => p ??= new Promise((res, rej) => {
    const r = indexedDB.open('forge-player', 1);
    r.onupgradeneeded = () => { for (const s of ['tracks', 'folders']) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, {keyPath: 'id'}); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => { p = null; rej(r.error); };
  });
  const run = async (store, mode, fn) => {
    const d = await open();
    return new Promise((res, rej) => {
      const tx = d.transaction(store, mode); const req = fn(tx.objectStore(store));
      tx.oncomplete = () => res(req ? req.result : undefined);
      tx.onerror = tx.onabort = () => rej(tx.error);
    });
  };
  return {
    all: s => run(s, 'readonly', st => st.getAll()),
    get: (s, k) => run(s, 'readonly', st => st.get(k)),
    put: (s, v) => run(s, 'readwrite', st => st.put(v)),
    del: (s, k) => run(s, 'readwrite', st => st.delete(k)),
  };
})();
async function save(t) {
  try { await DB.put('tracks', t); return true; }
  catch (e) { console.warn(e); toast(e?.name === 'QuotaExceededError' ? 'The app has run out of storage space on this phone' : "Couldn't save that change"); return false; }
}

// ---------- tag reader (ID3v2, FLAC, MP4/M4A) ----------
const Tags = (() => {
  const L1 = new TextDecoder('windows-1252'), U8 = new TextDecoder('utf-8');
  const U16LE = new TextDecoder('utf-16le'), U16BE = new TextDecoder('utf-16be');
  const clean = s => s.replace(/^\uFEFF/, '').split('\0')[0].trim();
  function text(b, enc) {
    if (!b.length) return '';
    if (enc === 0) return clean(L1.decode(b));
    if (enc === 3) return clean(U8.decode(b));
    if (enc === 2) return clean(U16BE.decode(b));
    if (b[0] === 0xFE && b[1] === 0xFF) return clean(U16BE.decode(b.subarray(2)));
    if (b[0] === 0xFF && b[1] === 0xFE) return clean(U16LE.decode(b.subarray(2)));
    return clean(U16LE.decode(b));
  }
  const wide = enc => enc === 1 || enc === 2;
  function term(b, i, enc) {
    if (wide(enc)) { for (; i + 1 < b.length; i += 2) if (!b[i] && !b[i + 1]) return i; return b.length; }
    const z = b.indexOf(0, i); return z < 0 ? b.length : z;
  }
  const ss = (b, o) => (b[o] & 127) << 21 | (b[o + 1] & 127) << 14 | (b[o + 2] & 127) << 7 | (b[o + 3] & 127);
  const u32 = (b, o) => (b[o] << 24 >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  const ID3 = {TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', TALB: 'album', TAL: 'album', TPE2: 'albumArtist', TP2: 'albumArtist'};

  async function id3(file) {
    const h = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    const ver = h[3], flags = h[5], size = ss(h, 6);
    const b = new Uint8Array(await file.slice(0, Math.min(10 + size, 20e6)).arrayBuffer());
    let p = 10; const end = b.length, out = {}, hl = ver === 2 ? 6 : 10;
    if (flags & 0x40) p += ver === 4 ? ss(b, 10) : u32(b, 10) + 4;
    while (p + hl <= end) {
      const id = ver === 2 ? String.fromCharCode(b[p], b[p + 1], b[p + 2]) : String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
      const fs = ver === 2 ? (b[p + 3] << 16 | b[p + 4] << 8 | b[p + 5]) : ver === 4 ? ss(b, p + 4) : u32(b, p + 4);
      if (!/^[A-Z0-9]{3,4}$/.test(id) || fs <= 0) break;
      const whole = p + hl + fs <= end, d = b.subarray(p + hl, Math.min(p + hl + fs, end));
      if (ID3[id] && !out[ID3[id]] && d.length > 1) out[ID3[id]] = text(d.subarray(1), d[0]);
      else if ((id === 'APIC' || id === 'PIC') && !out.cover && whole) {
        const enc = d[0]; let i, mime;
        if (id === 'PIC') { mime = L1.decode(d.subarray(1, 4)).toLowerCase() === 'png' ? 'image/png' : 'image/jpeg'; i = 4; }
        else { const z = d.indexOf(0, 1); mime = L1.decode(d.subarray(1, z)).toLowerCase(); i = z + 1; if (!mime.includes('/')) mime = mime.includes('png') ? 'image/png' : 'image/jpeg'; }
        i = term(d, i + 1, enc); i += wide(enc) ? 2 : 1;
        if (i < d.length) out.cover = new Blob([d.slice(i)], {type: mime});
      }
      p += hl + fs;
    }
    return out;
  }

  async function flac(file) {
    const b = new Uint8Array(await file.slice(0, Math.min(file.size, 12e6)).arrayBuffer());
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), out = {};
    const K = {TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', ALBUMARTIST: 'albumArtist'};
    let p = 4;
    while (p + 4 <= b.length) {
      const last = b[p] & 128, type = b[p] & 127, len = b[p + 1] << 16 | b[p + 2] << 8 | b[p + 3];
      p += 4; if (p + len > b.length) break;
      if (type === 4) {
        let q = p + 4 + dv.getUint32(p, true); const n = dv.getUint32(q, true); q += 4;
        for (let k = 0; k < n && q + 4 <= p + len; k++) {
          const l = dv.getUint32(q, true); q += 4;
          const s = U8.decode(b.subarray(q, q + l)); q += l;
          const e = s.indexOf('='), key = K[s.slice(0, e).toUpperCase()];
          if (e > 0 && key && !out[key]) out[key] = s.slice(e + 1).trim();
        }
      } else if (type === 6 && !out.cover) {
        let q = p + 4; const ml = dv.getUint32(q); q += 4;
        const mime = L1.decode(b.subarray(q, q + ml)) || 'image/jpeg'; q += ml;
        q += 4 + dv.getUint32(q) + 16; const pl = dv.getUint32(q); q += 4;
        out.cover = new Blob([b.slice(q, q + pl)], {type: mime});
      }
      p += len; if (last) break;
    }
    return out;
  }

  async function mp4(file) {
    let off = 0, moov = null;
    for (let n = 0; n < 64 && off + 8 <= file.size; n++) {
      const h = new DataView(await file.slice(off, off + 16).arrayBuffer());
      let size = h.getUint32(0); const type = String.fromCharCode(h.getUint8(4), h.getUint8(5), h.getUint8(6), h.getUint8(7));
      if (size === 1 && h.byteLength >= 16) size = Number(h.getBigUint64(8)); else if (size === 0) size = file.size - off;
      if (size < 8) break;
      if (type === 'moov') { moov = [off, size]; break; }
      off += size;
    }
    if (!moov || moov[1] > 80e6) return {};
    const b = new Uint8Array(await file.slice(moov[0], moov[0] + moov[1]).arrayBuffer());
    const dv = new DataView(b.buffer), out = {};
    const kids = (s, e) => { const r = []; while (s + 8 <= e) { const z = dv.getUint32(s); if (z < 8 || s + z > e) break; r.push([L1.decode(b.subarray(s + 4, s + 8)), s + 8, s + z]); s += z; } return r; };
    const find = (s, e, t) => kids(s, e).find(k => k[0] === t);
    const udta = find(8, b.length, 'udta'); if (!udta) return out;
    const meta = find(udta[1], udta[2], 'meta'); if (!meta) return out;
    const start = L1.decode(b.subarray(meta[1] + 4, meta[1] + 8)) === 'hdlr' ? meta[1] : meta[1] + 4;
    const ilst = find(start, meta[2], 'ilst'); if (!ilst) return out;
    const M = {'©nam': 'title', '©ART': 'artist', '©alb': 'album', 'aART': 'albumArtist'};
    for (const [t, s, e] of kids(ilst[1], ilst[2])) {
      const d = find(s, e, 'data'); if (!d) continue;
      const v = b.subarray(d[1] + 8, d[2]);
      if (M[t] && !out[M[t]]) out[M[t]] = U8.decode(v).trim();
      else if (t === 'covr' && !out.cover) out.cover = new Blob([v.slice()], {type: (dv.getUint32(d[1]) & 0xffffff) === 14 ? 'image/png' : 'image/jpeg'});
    }
    return out;
  }

  async function read(file) {
    try {
      const sig = L1.decode(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
      if (sig.startsWith('ID3')) return await id3(file);
      if (sig.startsWith('fLaC')) return await flac(file);
      if (sig.slice(4, 8) === 'ftyp') return await mp4(file);
    } catch (e) { console.warn('tag read failed', e); }
    return {};
  }
  return {read};
})();

function fromName(name) {
  const base = name.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  const m = base.match(/^(.+?)\s+[-–]\s+(.+)$/);
  if (m && !/^\d+$/.test(m[1])) return {artist: m[1].replace(/^\d{1,3}[\s.)-]+/, ''), title: m[2]};
  return {title: (m ? m[2] : base).replace(/^\d{1,3}[\s.)-]+(?=\D)/, '') || base};
}
function makeTrack(name, tags, base) {
  const fn = fromName(name);
  return {title: tags.title || fn.title || name, artist: tags.artist || tags.albumArtist || fn.artist || '', album: tags.album || '',
    cover: tags.cover || null, added: Date.now(), dur: 0, ...base};
}

// ---------- state ----------
const S = {
  tracks: new Map(), folders: [], tab: 'library',
  filter: pref.get('filter', 'all'), sort: pref.get('sort', 'title'), q: '', view: [],
  base: [], queue: [], qi: -1, shuffle: pref.get('shuffle', false), repeat: pref.get('repeat', 'off'),
  cur: null, noCors: false, peekOff: false,
};
const coverUrls = new Map(), handles = new Map(), busy = new Map();
const canLink = typeof window.showDirectoryPicker === 'function';
const canDirInput = 'webkitdirectory' in document.createElement('input');

const live = () => [...S.tracks.values()].filter(t => !t.hidden);
const sunoTracks = () => live().filter(t => t.src === 'suno').sort((a, b) => b.added - a.added);
const folderOf = t => S.folders.find(f => f.id === t.folderId);
const folderOk = t => !!folderOf(t)?.ok;

function coverUrl(t) {
  if (!t.cover) return '';
  let u = coverUrls.get(t.id);
  if (!u) { u = URL.createObjectURL(t.cover); coverUrls.set(t.id, u); }
  return u;
}
function dropCover(id) { const u = coverUrls.get(id); if (u) { URL.revokeObjectURL(u); coverUrls.delete(id); } }
const artSrc = t => coverUrl(t) || (t.src === 'suno' ? sunoImg(t.sunoId) : '');
function artInner(t) {
  const ph = `<span class="ph" style="--h:${hue(t.artist || t.title)}">${esc((t.title || '?').trim().charAt(0).toUpperCase() || '?')}</span>`;
  const u = artSrc(t);
  return ph + (u ? `<img src="${esc(u)}" alt="" loading="lazy" decoding="async">` : '');
}
// a cover that fails to load just reveals the lettered tile underneath
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.hidden = true; }, true);

// ---------- rendering ----------
function visible() {
  let a = live();
  if (S.filter === 'phone') a = a.filter(t => t.src !== 'suno');
  else if (S.filter === 'suno') a = a.filter(t => t.src === 'suno');
  const q = S.q.trim().toLowerCase();
  if (q) a = a.filter(t => `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(q));
  if (S.sort === 'recent') a.sort((x, y) => y.added - x.added);
  else if (S.sort === 'artist') a.sort((x, y) => collate(x.artist || '\uffff', y.artist || '\uffff') || collate(x.album, y.album) || collate(x.title, y.title));
  else a.sort((x, y) => collate(x.title, y.title));
  return a;
}
function subline(t) {
  const bits = [t.artist, t.album].filter(Boolean).join(' · ');
  if (t.src === 'suno') {
    const b = busy.get(t.id);
    if (b) return b;
    return (bits ? bits + ' · ' : '') + (t.blob ? `Saved in app · ${mb(t.size || t.blob.size)}` : 'Streams from Suno');
  }
  if (t.src === 'folder' && !folderOk(t)) return `Reconnect “${folderOf(t)?.name || 'folder'}” to play`;
  return bits || 'Unknown artist';
}
function row(t) {
  const off = t.src === 'folder' && !folderOk(t);
  return `<li class="tr${S.cur?.id === t.id ? ' on' : ''}${off ? ' off' : ''}" data-id="${esc(t.id)}">`
    + `<button class="hit" data-act="play"><span class="art">${artInner(t)}</span>`
    + `<span class="meta"><b>${esc(t.title)}</b><small>${t.src === 'suno' ? '<em class="tag">Suno</em>' : ''}${esc(subline(t))}</small></span>`
    + `<span class="dur">${t.dur ? fmt(t.dur) : ''}</span></button>`
    + `<button class="icb" data-act="menu" aria-label="Options for ${esc(t.title)}"><svg class="ic"><use href="#i-more"/></svg></button></li>`;
}
function dlControl(t) {
  if (busy.has(t.id)) return `<span class="pct" aria-hidden="true">…</span>`;
  if (t.blob) return `<button class="icb saved" data-act="save" aria-label="Save ${esc(t.title)} to phone"><svg class="ic"><use href="#i-check"/></svg></button>`;
  if (S.noCors) return `<a class="icb" href="${sunoMp3(t.sunoId)}" target="_blank" rel="noopener" aria-label="Open ${esc(t.title)} MP3 to download"><svg class="ic"><use href="#i-down"/></svg></a>`;
  return `<button class="icb" data-act="dl" aria-label="Download ${esc(t.title)}"><svg class="ic"><use href="#i-down"/></svg></button>`;
}
function srow(t) {
  return `<li class="tr${S.cur?.id === t.id ? ' on' : ''}" data-id="${esc(t.id)}">`
    + `<button class="hit" data-act="play"><span class="art">${artInner(t)}</span>`
    + `<span class="meta"><b>${esc(t.title)}</b><small>${esc(subline(t))}</small></span>`
    + `<span class="dur">${t.dur ? fmt(t.dur) : ''}</span></button>`
    + dlControl(t)
    + `<button class="icb" data-act="menu" aria-label="Options for ${esc(t.title)}"><svg class="ic"><use href="#i-more"/></svg></button></li>`;
}
function renderLib() {
  const total = live().length, v = visible();
  S.view = v;
  $('#list').innerHTML = v.map(row).join('');
  $('#empty').hidden = total > 0;
  $('#libTools').hidden = total === 0;
  $('#shown').textContent = v.length === total ? plural(total, 'song') : `${v.length} of ${total}`;
  $('#playAll').disabled = $('#shuffleAll').disabled = !v.length;
}
function renderSuno() {
  const list = sunoTracks();
  $('#sunoList').innerHTML = list.map(srow).join('');
  $('#sunoEmpty').hidden = list.length > 0;
  $('#dlAll').disabled = $('#copyLinks').disabled = !list.length;
}
function renderFolders() {
  $('#folders').innerHTML = S.folders.map(f => {
    const n = [...S.tracks.values()].filter(t => t.folderId === f.id && !t.hidden).length;
    return `<li data-fid="${esc(f.id)}"><span><b>${esc(f.name)}</b><small>${f.ok ? `${plural(n, 'song')} · linked` : `${plural(n, 'song')} · tap Reconnect to play`}</small></span>`
      + (f.ok ? `<button class="btn sm" data-fa="rescan">Rescan</button>` : `<button class="btn sm primary" data-fa="reconnect">Reconnect</button>`)
      + `<button class="icb" data-fa="unlink" aria-label="Unlink ${esc(f.name)}"><svg class="ic"><use href="#i-x"/></svg></button></li>`;
  }).join('');
}
function render() {
  const all = live();
  $('#libCount').textContent = all.length || '';
  $('#sunoCount').textContent = all.filter(t => t.src === 'suno').length || '';
  renderFolders();
  if (S.tab === 'library') renderLib(); else renderSuno();
}
function setRowText(t) {
  for (const li of $$(`.tr[data-id="${CSS.escape(t.id)}"]`)) {
    const sm = li.querySelector('small'); if (!sm) continue;
    sm.innerHTML = (li.closest('#list') && t.src === 'suno' ? '<em class="tag">Suno</em>' : '') + esc(subline(t));
  }
}
function markRows() {
  for (const li of $$('.tr.on')) li.classList.remove('on');
  if (S.cur) for (const li of $$(`.tr[data-id="${CSS.escape(S.cur.id)}"]`)) li.classList.add('on');
}
function switchTab(tab) {
  S.tab = tab;
  for (const b of $$('.tabs [role=tab]')) b.setAttribute('aria-selected', String(b.id === 'tab-' + tab));
  $('#library').hidden = tab !== 'library';
  $('#suno').hidden = tab !== 'suno';
  if (location.hash.slice(1) !== tab) history.replaceState(null, '', '#' + tab);
  render();
}
async function storageLine() {
  try {
    const e = await navigator.storage.estimate();
    $('#storage').textContent = e.usage > 1e6 ? `Songs you add are copied into the app so they're here next time. It's using ${mb(e.usage)} on this device.` : '';
  } catch {}
}
let askedPersist = false;
function askPersist() { if (askedPersist) return; askedPersist = true; navigator.storage?.persist?.().catch(() => {}); }

// ---------- dialogs ----------
function menu(title, items) {
  const d = $('#menu');
  $('#menuTitle').textContent = title;
  $('#menuBtns').innerHTML = items.map(i => i.href
    ? `<a class="btn" href="${esc(i.href)}" target="_blank" rel="noopener">${esc(i.label)}</a>`
    : `<button class="btn${i.danger ? ' danger' : ''}" value="${esc(i.v)}">${esc(i.label)}</button>`).join('');
  for (const a of $$('#menuBtns a')) a.addEventListener('click', () => d.close(''));
  d.returnValue = ''; d.showModal();
  return new Promise(r => d.addEventListener('close', () => r(d.returnValue), {once: true}));
}
const confirmBox = async (title, label) => (await menu(title, [{v: 'yes', label, danger: true}])) === 'yes';
async function editDetails(t) {
  const d = $('#ren');
  $('#renTitle').value = t.title; $('#renArtist').value = t.artist || '';
  d.returnValue = ''; d.showModal();
  const v = await new Promise(r => d.addEventListener('close', () => r(d.returnValue), {once: true}));
  if (v !== 'ok') return;
  const title = $('#renTitle').value.trim();
  if (title) { t.title = title; t.named = true; }
  t.artist = $('#renArtist').value.trim();
  await save(t); render();
  if (S.cur?.id === t.id) { nowPlaying(); media(t); }
}
$('#renCancel').addEventListener('click', () => $('#ren').close(''));

async function trackMenu(t) {
  const items = [{v: 'next', label: 'Play next'}];
  if (t.src === 'suno') {
    if (t.blob) items.push({v: 'save', label: 'Save MP3 to phone'});
    else if (S.noCors) items.push({href: sunoMp3(t.sunoId), label: 'Open MP3 to download'});
    else items.push({v: 'dl', label: 'Download MP3'});
    items.push({href: sunoPage(t.sunoId), label: 'Open on Suno'});
  }
  items.push({v: 'edit', label: 'Edit title and artist'});
  if (t.src === 'suno' && t.blob) items.push({v: 'unsave', label: 'Delete saved copy (keep streaming)'});
  items.push(t.src === 'folder' ? {v: 'hide', label: 'Hide (comes back on Rescan)', danger: true} : {v: 'remove', label: 'Remove from app', danger: true});
  switch (await menu(t.title, items)) {
    case 'next': playNext(t); break;
    case 'dl': sunoDownload(t); break;
    case 'save': saveFile(t.blob, fileName(t)); break;
    case 'edit': editDetails(t); break;
    case 'unsave': t.blob = null; t.size = 0; await save(t); render(); storageLine(); break;
    case 'hide': t.hidden = true; await save(t); render(); break;
    case 'remove': if (await confirmBox(`Remove “${t.title}”?`, 'Remove from app')) removeTrack(t); break;
  }
}
async function removeTrack(t) {
  try { await DB.del('tracks', t.id); } catch (e) { console.warn(e); }
  S.tracks.delete(t.id); dropCover(t.id);
  S.base = S.base.filter(x => x !== t.id);
  const i = S.queue.indexOf(t.id);
  if (i >= 0) { S.queue.splice(i, 1); if (i < S.qi) S.qi--; else if (i === S.qi) S.qi--; }
  render(); storageLine();
}

// ---------- adding music from the phone ----------
async function addFiles(fileList) {
  const files = [...fileList].filter(f => AUDIO_EXT.test(f.name) || /^audio\//.test(f.type));
  if (!files.length) { toast('No music files in that selection'); return; }
  askPersist();
  const have = new Set([...S.tracks.values()].filter(t => t.src === 'file').map(t => t.name + '|' + t.size));
  let added = 0, skipped = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    status(`Adding ${i + 1} of ${files.length}: ${f.name}`);
    if (have.has(f.name + '|' + f.size)) { skipped++; continue; }
    try {
      const tags = await Tags.read(f);
      const blob = new Blob([await f.arrayBuffer()], {type: f.type || mimeOf(f.name)});
      const t = makeTrack(f.name, tags, {id: 'f:' + uid(), src: 'file', blob, name: f.name, size: f.size});
      t.added += i;
      if (!(await save(t))) break;
      // re-read so the song is backed by storage, not held in memory
      S.tracks.set(t.id, (await DB.get('tracks', t.id)) || t);
      have.add(f.name + '|' + f.size); added++;
      if (added % 12 === 0) render();
    } catch (e) { console.warn(e); }
  }
  status(''); render(); storageLine();
  toast(`Added ${plural(added, 'song')}${skipped ? ` · ${skipped} already here` : ''}`);
}

// Linked folders (browsers with the File System Access API): nothing is copied, the folder is re-read each visit.
async function* walk(dir, path = '') {
  for await (const [name, h] of dir.entries()) {
    if (name.startsWith('.')) continue;
    if (h.kind === 'directory') yield* walk(h, path + name + '/');
    else if (AUDIO_EXT.test(name)) yield [path + name, h];
  }
}
async function linkFolder() {
  let h;
  try { h = await window.showDirectoryPicker({id: 'music', mode: 'read', startIn: 'music'}); }
  catch (e) { if (e.name !== 'AbortError') toast("Couldn't open that folder"); return; }
  for (const f of S.folders) if (await f.handle.isSameEntry(h).catch(() => false)) { f.ok = true; return scan(f); }
  const f = {id: 'd' + uid(), name: h.name, handle: h, added: Date.now()};
  try { await DB.put('folders', f); } catch (e) { console.warn(e); }
  f.ok = true; S.folders.push(f);
  await scan(f);
}
async function scan(f, quiet = false) {
  if (f.scanning) return; f.scanning = true;
  const seen = new Set(); let n = 0, added = 0;
  try {
    for await (const [path, fh] of walk(f.handle)) {
      const id = `d:${f.id}:${path}`; seen.add(id); handles.set(id, fh); n++;
      const old = S.tracks.get(id);
      if (old) { if (!quiet && old.hidden) { old.hidden = false; await save(old); } continue; }
      if (n % 5 === 0 || !quiet) status(`Reading “${f.name}”: ${n} found`);
      const file = await fh.getFile();
      const t = makeTrack(file.name, await Tags.read(file), {id, src: 'folder', folderId: f.id, path, size: file.size});
      t.added += n;
      S.tracks.set(id, t); await save(t); added++;
      if (added % 20 === 0) render();
    }
    for (const t of [...S.tracks.values()]) if (t.folderId === f.id && !seen.has(t.id)) { S.tracks.delete(t.id); dropCover(t.id); DB.del('tracks', t.id).catch(() => {}); }
    if (!quiet || added) toast(`“${f.name}”: ${plural(n, 'song')}${added ? `, ${added} new` : ''}`);
  } catch (e) {
    console.warn(e); f.ok = false;
    toast(`Lost access to “${f.name}”. Tap Reconnect.`);
  } finally { f.scanning = false; status(''); render(); }
}
async function folderAction(e) {
  const b = e.target.closest('[data-fa]'); if (!b) return;
  const f = S.folders.find(x => x.id === b.closest('li').dataset.fid); if (!f) return;
  if (b.dataset.fa === 'reconnect') {
    try { f.ok = (await f.handle.requestPermission({mode: 'read'})) === 'granted'; } catch { f.ok = false; }
    if (f.ok) scan(f, true); else toast('Permission was not given');
  } else if (b.dataset.fa === 'rescan') scan(f);
  else if (b.dataset.fa === 'unlink' && await confirmBox(`Unlink “${f.name}”?`, 'Unlink folder (files stay on your phone)')) {
    S.folders = S.folders.filter(x => x !== f);
    DB.del('folders', f.id).catch(() => {});
    for (const t of [...S.tracks.values()]) if (t.folderId === f.id) { S.tracks.delete(t.id); handles.delete(t.id); dropCover(t.id); DB.del('tracks', t.id).catch(() => {}); }
    render();
  }
}

// ---------- Suno ----------
const UUIDS = /(playlist\/|@|user\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/ig;
function parseSuno(text) {
  const items = [], seen = new Set(), short = [];
  for (const line of String(text).split(/\r?\n/)) {
    for (const m of line.matchAll(/https?:\/\/(?:www\.)?suno\.com\/s\/[A-Za-z0-9_-]+/g)) short.push(m[0]);
    const ids = [...line.matchAll(UUIDS)].filter(m => !m[1]).map(m => m[2].toLowerCase());
    const rest = line.replace(/https?:\/\/\S+/g, ' ').replace(UUIDS, ' ').replace(/\s+/g, ' ')
      .replace(/^[\s\-–—:|•*>\d.)]+/, '').replace(/[\s\-–—:|•]+$/, '').trim();
    for (const id of ids) if (!seen.has(id)) { seen.add(id); items.push({id, title: ids.length === 1 && rest.length <= 90 ? rest : ''}); }
  }
  return {items, short: [...new Set(short)]};
}
async function addSuno(text, shareTitle = '') {
  const {items, short} = parseSuno(text);
  if (items.length === 1 && shareTitle && shareTitle.length <= 90 && !/^https?:/.test(shareTitle)) items[0].title = shareTitle;
  let added = 0, dup = 0; const fresh = [], now = Date.now();
  for (const it of items) {
    const id = 's:' + it.id, old = S.tracks.get(id);
    if (old) { dup++; if (old.hidden) { old.hidden = false; await save(old); } continue; }
    const t = {id, src: 'suno', sunoId: it.id, title: it.title || `Suno song ${it.id.slice(0, 8)}`, named: !!it.title,
      artist: '', album: '', cover: null, blob: null, size: 0, dur: 0, added: now + items.length - added};
    if (!(await save(t))) break;
    S.tracks.set(id, t); fresh.push(t); added++;
  }
  const out = []; // HTML, escaped as it is built
  if (added) out.push(esc(`Added ${plural(added, 'song')}.`));
  if (dup) out.push(esc(`${dup} already in your list.`));
  if (short.length) out.push(esc(`${plural(short.length, 'short link')} can't be read by the app. Open it, copy the full address from the browser bar (it contains /song/) and paste that here: `)
    + short.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a>`).join(' '));
  if (!items.length && !short.length) out.push(esc('No Suno song links found. They look like suno.com/song/1a2b3c4d-…'));
  $('#sunoMsg').innerHTML = out.map(s => `<p>${s}</p>`).join('');
  render();
  peekAll(fresh);
  return added;
}
// If Suno's file server allows it, read the first chunk of each MP3 to fill in the real title and artwork.
async function peekAll(list) { for (const t of list) { if (S.peekOff || S.noCors) return; await sunoPeek(t); } }
async function sunoPeek(t) {
  if (t.blob || t.peeked) return;
  try {
    const r = await fetch(sunoMp3(t.sunoId), {headers: {Range: 'bytes=0-262143'}, credentials: 'omit'});
    if (!r.ok) return;
    const tags = await Tags.read(await r.blob());
    t.peeked = true;
    if (tags.title && !t.named) t.title = tags.title;
    if (tags.artist && !t.artist) t.artist = tags.artist;
    if (tags.cover && !t.cover) t.cover = tags.cover;
    await save(t); render();
    if (S.cur?.id === t.id) { nowPlaying(); media(t); }
  } catch { S.peekOff = true; }
}
const fileName = t => ((t.artist ? t.artist + ' - ' : '') + t.title).replace(/[\\/:*?"<>|]+/g, '').trim().slice(0, 110) + '.mp3';
function saveFile(blob, name) {
  const u = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = u; a.download = name; a.rel = 'noopener';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 60000);
}
async function sunoDownload(t, {toPhone = true} = {}) {
  if (busy.has(t.id)) return false;
  if (t.blob) { if (toPhone) saveFile(t.blob, fileName(t)); return true; }
  busy.set(t.id, 'Downloading…'); render();
  askPersist();
  try {
    const r = await fetch(sunoMp3(t.sunoId), {credentials: 'omit'});
    if (!r.ok) throw new Error(r.status === 404 ? 'notfound' : 'http ' + r.status);
    const total = +r.headers.get('content-length') || 0, parts = [];
    let got = 0;
    const rd = r.body.getReader();
    for (;;) {
      const {done, value} = await rd.read(); if (done) break;
      parts.push(value); got += value.length;
      busy.set(t.id, total ? `Downloading ${Math.round(got / total * 100)}%` : `Downloading ${mb(got)}`); setRowText(t);
    }
    const blob = new Blob(parts, {type: 'audio/mpeg'});
    const tags = await Tags.read(blob);
    if (tags.title && !t.named) t.title = tags.title;
    if (tags.artist && !t.artist) t.artist = tags.artist;
    if (tags.cover && !t.cover) { dropCover(t.id); t.cover = tags.cover; }
    t.blob = blob; t.size = blob.size; t.peeked = true;
    if (await save(t)) { const back = await DB.get('tracks', t.id).catch(() => null); if (back) { Object.assign(t, back); } }
    if (toPhone) saveFile(blob, fileName(t));
    toast(`Downloaded “${t.title}”`);
    return true;
  } catch (e) {
    console.warn(e);
    if (e.message === 'notfound') toast('Suno has no MP3 for that song yet (or the link is wrong)');
    else if (e instanceof TypeError && navigator.onLine) {
      S.noCors = true;
      toast('Suno blocked the in-app download. Tap the download button again to open the MP3 and save it from there.', 6000);
    } else toast("Download failed. Check your connection and try again.");
    return false;
  } finally { busy.delete(t.id); render(); storageLine(); }
}
async function downloadAll() {
  const list = sunoTracks();
  if (S.noCors) { toast("In-app downloads are blocked here. Use each song's download button to open its MP3."); return; }
  let ok = 0;
  for (const t of list) {
    if (await sunoDownload(t)) ok++;
    else if (S.noCors) return;
    await sleep(500);
  }
  toast(`Downloaded ${plural(ok, 'song')}`);
}

// ---------- player ----------
const au = $('#au');
let curUrl = '', pendingSeek = 0, errRun = 0, dragging = false, lastSaved = 0, lastPos = 0;

async function srcFor(t) {
  if (t.blob) return URL.createObjectURL(t.blob);
  if (t.src === 'suno') return sunoMp3(t.sunoId);
  if (t.src === 'folder') {
    const h = handles.get(t.id);
    if (!h || !folderOk(t)) throw new Error('offline');
    try { return URL.createObjectURL(await h.getFile()); } catch { throw new Error('offline'); }
  }
  throw new Error('missing');
}
async function start(t, {autoplay = true, at = 0, quiet = false} = {}) {
  if (!t) return false;
  let u;
  try { u = await srcFor(t); }
  catch (e) {
    if (!quiet) toast(e.message === 'offline' ? `Reconnect “${folderOf(t)?.name || 'your folder'}” in the Library tab first` : "Can't play that song");
    return false;
  }
  if (curUrl.startsWith('blob:')) URL.revokeObjectURL(curUrl);
  curUrl = u; S.cur = t; pendingSeek = at;
  au.src = u;
  pref.set('last', {id: t.id, at});
  nowPlaying(); markRows(); media(t);
  if (autoplay) au.play().catch(err => { if (err.name !== 'AbortError') console.warn(err); });
  return true;
}
function shuffled(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function makeQueue(id) {
  if (S.shuffle) { S.queue = [...(id ? [id] : []), ...shuffled(S.base.filter(x => x !== id))]; S.qi = 0; }
  else { S.queue = S.base.slice(); S.qi = Math.max(0, S.queue.indexOf(id)); }
}
function playList(list, id) {
  if (!list.length) return;
  S.base = list.map(t => t.id);
  makeQueue(id ?? (S.shuffle ? null : S.base[0]));
  errRun = 0;
  start(S.tracks.get(S.queue[S.qi]));
}
function playNext(t) {
  if (!S.cur) return playList([t], t.id);
  const at = S.queue.indexOf(t.id);
  if (at >= 0 && at !== S.qi) { S.queue.splice(at, 1); if (at < S.qi) S.qi--; }
  if (S.queue[S.qi] !== t.id) S.queue.splice(S.qi + 1, 0, t.id);
  toast(`“${t.title}” plays next`);
}
async function step(dir, auto = false) {
  if (!S.queue.length) return;
  if (auto && S.repeat === 'one') { au.currentTime = 0; au.play().catch(() => {}); return; }
  for (let tries = 0; tries < S.queue.length; tries++) {
    let i = S.qi + dir;
    if (i >= S.queue.length) {
      if (auto && S.repeat === 'off') { au.pause(); au.currentTime = 0; return; }
      if (S.shuffle) { S.queue = shuffled(S.queue); }
      i = 0;
    } else if (i < 0) i = S.repeat === 'all' ? S.queue.length - 1 : 0;
    S.qi = i;
    const t = S.tracks.get(S.queue[i]);
    if (t && !t.hidden && await start(t, {quiet: tries > 0})) return;
    if (i === 0 && dir < 0) return;
  }
}
const next = (auto = false) => step(1, auto);
function prev() { if (au.currentTime > 3) { au.currentTime = 0; return; } step(-1); }
function togglePlay() {
  if (!S.cur) { const v = S.tab === 'suno' ? sunoTracks() : S.view; return playList(v); }
  if (au.paused) au.play().catch(() => toast("Couldn't start playback")); else au.pause();
}
function setShuffle(on) {
  S.shuffle = on; pref.set('shuffle', on);
  if (S.base.length) makeQueue(S.cur?.id);
  $('#shuf').setAttribute('aria-pressed', String(on));
}
function cycleRepeat() {
  S.repeat = {off: 'all', all: 'one', one: 'off'}[S.repeat] || 'off';
  pref.set('repeat', S.repeat); repeatUI();
  toast({off: 'Repeat off', all: 'Repeat all', one: 'Repeat this song'}[S.repeat], 1400);
}
function repeatUI() {
  $('#rep').setAttribute('aria-pressed', String(S.repeat !== 'off'));
  $('#rep').setAttribute('aria-label', `Repeat: ${S.repeat}`);
  $('#rep1').hidden = S.repeat !== 'one';
}
function nowPlaying() {
  const t = S.cur;
  $('#mini').hidden = !t; document.body.classList.toggle('has-mini', !!t);
  if (!t) return;
  const who = t.artist || (t.src === 'suno' ? 'Suno' : 'Unknown artist');
  $('#mtitle').textContent = $('#stitle').textContent = t.title;
  $('#martist').textContent = $('#sartist').textContent = who;
  $('#mart').innerHTML = artInner(t);
  $('#sart').innerHTML = `<span class="art">${artInner(t)}</span>`;
  const u = artSrc(t);
  $('#sbg').style.backgroundImage = u ? `url("${u}")` : '';
  document.title = `${t.title} · Forge Player`;
}
function playIcons() {
  const on = !au.paused;
  for (const id of ['#mplay', '#play']) {
    const b = $(id); b.querySelector('use').setAttribute('href', on ? '#i-pause' : '#i-play');
    b.setAttribute('aria-label', on ? 'Pause' : 'Play');
  }
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = on ? 'playing' : 'paused';
}
function media(t) {
  if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
  const u = artSrc(t);
  const artwork = u ? [{src: u, sizes: '512x512', type: t.cover?.type || 'image/jpeg'}] : [{src: new URL('icons/icon-512.png', location.href).href, sizes: '512x512', type: 'image/png'}];
  try { navigator.mediaSession.metadata = new MediaMetadata({title: t.title, artist: t.artist || (t.src === 'suno' ? 'Suno' : ''), album: t.album || '', artwork}); } catch {}
}
function progress() {
  const d = au.duration, c = au.currentTime;
  const f = isFinite(d) && d > 0 ? c / d : 0;
  $('#mprog').style.width = (f * 100).toFixed(2) + '%';
  if (!dragging) { $('#seek').value = Math.round(f * 1000); $('#tcur').textContent = fmt(c); }
  $('#tdur').textContent = fmt(d);
  const now = Date.now();
  if (S.cur && now - lastSaved > 4000) { lastSaved = now; pref.set('last', {id: S.cur.id, at: Math.floor(c)}); }
  if (now - lastPos > 1000 && isFinite(d) && d > 0 && navigator.mediaSession?.setPositionState) {
    lastPos = now;
    try { navigator.mediaSession.setPositionState({duration: d, playbackRate: au.playbackRate, position: Math.min(c, d)}); } catch {}
  }
}

au.addEventListener('play', playIcons);
au.addEventListener('pause', playIcons);
au.addEventListener('timeupdate', progress);
au.addEventListener('loadedmetadata', () => {
  if (pendingSeek && pendingSeek < au.duration - 1) au.currentTime = pendingSeek;
  pendingSeek = 0; progress();
  const t = S.cur;
  if (t && isFinite(au.duration) && Math.abs((t.dur || 0) - au.duration) > 1) {
    t.dur = au.duration; save(t);
    for (const el of $$(`.tr[data-id="${CSS.escape(t.id)}"] .dur`)) el.textContent = fmt(t.dur);
  }
});
au.addEventListener('playing', () => { errRun = 0; });
au.addEventListener('ended', () => next(true));
au.addEventListener('error', () => {
  if (!S.cur || !au.getAttribute('src')) return;
  const t = S.cur;
  toast(t.src === 'suno' && !t.blob ? (navigator.onLine ? `Suno wouldn't stream “${t.title}”` : 'No internet: download Suno songs to play them offline') : `Can't play “${t.title}” (format not supported here)`, 4000);
  if (++errRun < 3 && S.queue.length > 1) setTimeout(() => next(true), 800);
});

if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession, set = (a, f) => { try { ms.setActionHandler(a, f); } catch {} };
  set('play', () => au.play());
  set('pause', () => au.pause());
  set('previoustrack', prev);
  set('nexttrack', () => next());
  set('seekto', d => { if (isFinite(d.seekTime)) au.currentTime = d.seekTime; });
  set('seekbackward', d => { au.currentTime = Math.max(0, au.currentTime - (d.seekOffset || 10)); });
  set('seekforward', d => { au.currentTime = Math.min(au.duration || 0, au.currentTime + (d.seekOffset || 10)); });
}

// ---------- events ----------
function onListClick(e) {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const t = S.tracks.get(b.closest('li')?.dataset.id); if (!t) return;
  const act = b.dataset.act;
  if (act === 'play') {
    if (S.cur?.id === t.id) { if (au.paused) au.play().catch(() => {}); openSheet(); return; }
    playList(e.currentTarget.id === 'sunoList' ? sunoTracks() : S.view, t.id);
  } else if (act === 'menu') trackMenu(t);
  else if (act === 'dl') sunoDownload(t);
  else if (act === 'save') saveFile(t.blob, fileName(t));
}
$('#list').addEventListener('click', onListClick);
$('#sunoList').addEventListener('click', onListClick);
$('#folders').addEventListener('click', folderAction);

for (const b of $$('.tabs [role=tab]')) b.addEventListener('click', () => switchTab(b.id.slice(4)));
addEventListener('hashchange', () => { const h = location.hash.slice(1); if ((h === 'suno' || h === 'library') && h !== S.tab) switchTab(h); });

$('#addFiles').addEventListener('click', () => $('#fileIn').click());
$('#addFolder').addEventListener('click', () => $('#dirIn').click());
$('#linkFolder').addEventListener('click', linkFolder);
$('#fileIn').addEventListener('change', e => { const f = e.target.files; if (f?.length) addFiles(f).finally(() => { e.target.value = ''; }); });
$('#dirIn').addEventListener('change', e => { const f = e.target.files; if (f?.length) addFiles(f).finally(() => { e.target.value = ''; }); });

let qTimer;
$('#search').addEventListener('input', e => { clearTimeout(qTimer); qTimer = setTimeout(() => { S.q = e.target.value; renderLib(); }, 120); });
$('#sort').addEventListener('change', e => { S.sort = e.target.value; pref.set('sort', S.sort); renderLib(); });
for (const b of $$('.chips button')) b.addEventListener('click', () => {
  S.filter = b.dataset.f; pref.set('filter', S.filter);
  for (const c of $$('.chips button')) c.setAttribute('aria-pressed', String(c === b));
  renderLib();
});
$('#playAll').addEventListener('click', () => { setShuffle(false); playList(S.view, S.view[0]?.id); });
$('#shuffleAll').addEventListener('click', () => { setShuffle(true); playList(S.view); });

$('#sunoForm').addEventListener('submit', async e => {
  e.preventDefault();
  const v = $('#sunoIn').value;
  if (!v.trim()) { $('#sunoIn').focus(); return; }
  if (await addSuno(v)) $('#sunoIn').value = '';
});
$('#sunoPaste').addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (!text.trim()) { toast('Your clipboard is empty'); return; }
    $('#sunoIn').value = text;
    if (await addSuno(text)) $('#sunoIn').value = '';
  } catch { toast('Paste into the box instead (long-press, then Paste)'); $('#sunoIn').focus(); }
});
$('#dlAll').addEventListener('click', downloadAll);
$('#copyLinks').addEventListener('click', async () => {
  const text = sunoTracks().map(t => `${t.title} ${sunoPage(t.sunoId)}`).join('\n');
  try { await navigator.clipboard.writeText(text); toast('Song list copied. Paste it anywhere to back it up.'); }
  catch { toast("Couldn't copy on this browser"); }
});

$('#mplay').addEventListener('click', togglePlay);
$('#play').addEventListener('click', togglePlay);
$('#mnext').addEventListener('click', () => next());
$('#next').addEventListener('click', () => next());
$('#prev').addEventListener('click', prev);
$('#shuf').addEventListener('click', () => { setShuffle(!S.shuffle); toast(S.shuffle ? 'Shuffle on' : 'Shuffle off', 1400); });
$('#rep').addEventListener('click', cycleRepeat);
$('#smore').addEventListener('click', () => S.cur && trackMenu(S.cur));
$('#seek').addEventListener('input', e => { dragging = true; if (isFinite(au.duration)) $('#tcur').textContent = fmt(e.target.value / 1000 * au.duration); });
$('#seek').addEventListener('change', e => { if (isFinite(au.duration)) au.currentTime = e.target.value / 1000 * au.duration; dragging = false; });

function openSheet() { if (!S.cur) return; $('#sheet').hidden = false; history.pushState({sheet: 1}, '', location.hash || '#' + S.tab); }
function closeSheet() { if ($('#sheet').hidden) return; $('#sheet').hidden = true; }
$('#openSheet').addEventListener('click', openSheet);
$('#closeSheet').addEventListener('click', () => { if (history.state?.sheet) history.back(); else closeSheet(); });
addEventListener('popstate', closeSheet);
addEventListener('keydown', e => {
  if (e.target.closest('input,textarea,select,dialog')) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'Escape') closeSheet();
});

// install
let deferredInstall;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; $('#installBtn').hidden = false; });
$('#installBtn').addEventListener('click', async () => {
  if (!deferredInstall) return;
  deferredInstall.prompt(); await deferredInstall.userChoice.catch(() => {});
  deferredInstall = null; $('#installBtn').hidden = true;
});
addEventListener('appinstalled', () => { $('#installBtn').hidden = true; });
$('#iosTipX').addEventListener('click', () => { $('#iosTip').hidden = true; pref.set('iosTip', true); });

// ---------- start ----------
async function init() {
  $('#sort').value = S.sort;
  for (const c of $$('.chips button')) c.setAttribute('aria-pressed', String(c.dataset.f === S.filter));
  $('#shuf').setAttribute('aria-pressed', String(S.shuffle)); repeatUI();
  $('#linkFolder').hidden = !canLink;
  $('#addFolder').hidden = canLink || !canDirInput || isIOS;
  if (isIOS && !standalone && !pref.get('iosTip', false)) $('#iosTip').hidden = false;

  try {
    const [tracks, folders] = await Promise.all([DB.all('tracks'), DB.all('folders')]);
    for (const t of tracks) S.tracks.set(t.id, t);
    S.folders = folders.map(f => Object.assign(f, {ok: false}));
  } catch (e) { console.warn(e); toast("This browser won't let the app save songs, so they'll be gone when you close it.", 6000); }

  // Android share sheet → ?title=&text=&url= (see share_target in the manifest)
  const p = new URLSearchParams(location.search);
  const isShare = p.has('text') || p.has('url');
  const shared = isShare ? [p.get('text'), p.get('url')].filter(Boolean).join(' ') : '';
  if (isShare) history.replaceState(null, '', location.pathname + '#suno');
  switchTab(shared || location.hash === '#suno' ? 'suno' : 'library');
  if (shared) addSuno(shared, (p.get('title') || '').trim());

  for (const f of S.folders) {
    try { f.ok = (await f.handle.queryPermission({mode: 'read'})) === 'granted'; } catch { f.ok = false; }
    if (f.ok) await scan(f, true);
  }
  render(); storageLine();

  const last = pref.get('last', null), t = last && S.tracks.get(last.id);
  if (t && !t.hidden && !S.cur) {
    S.base = (t.src === 'suno' && S.tab === 'suno' ? sunoTracks() : visible()).map(x => x.id);
    if (!S.base.includes(t.id)) S.base.unshift(t.id);
    makeQueue(t.id);
    start(t, {autoplay: false, at: last.at || 0, quiet: true});
  }
  peekAll(sunoTracks().filter(x => !x.blob && !x.peeked));
}
init();

if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
