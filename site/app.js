// Settlers II asset workshop: extraction (WebAssembly workers), classification, gallery, editing, packs.
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const SUPPORTED = new Set(['lst', 'bob', 'idx', 'dat', 'bbm', 'lbm', 'act', 'bmp', 'swd', 'wld', 'ger', 'eng', 'ini']);
  const PALETTE_EXT = new Set(['bbm', 'act', 'lbm']);
  const FLAG_PLAYER_MASK = 1, FLAG_RAW_SHADOWS = 2;
  const MAX_TILES = 800;
  const PACK_FORMAT = 's2-asset-pack';

  const ext = p => { const m = /\.([^./]+)$/.exec(p); return m ? m[1].toLowerCase() : ''; };
  const dirOf = p => p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
  const baseOf = p => p.slice(p.lastIndexOf('/') + 1);
  const join = (a, b) => a ? a + '/' + b : b;
  const fmtSize = n => n < 1024 ? n + ' o' : n < 1048576 ? (n / 1024).toFixed(0) + ' Ko' : (n / 1048576).toFixed(1) + ' Mo';
  const sortNum = (a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
  const catById = id => S2_CATEGORIES.find(c => c.id === id) || S2_CATEGORIES[S2_CATEGORIES.length - 1];
  const statusEl = $('status');
  const setStatus = (msg, err) => { statusEl.textContent = msg || ''; statusEl.classList.toggle('error', !!err); };
  const nextFrame = () => new Promise(r => setTimeout(r, 0));

  // ------------------------------------------------------------------------------------------------------------
  // Workers: one per core (max 4), each with its own copy of the WebAssembly module
  const workers = [];
  let readyCount = 0, nextId = 1;
  const pending = new Map();
  const nWorkers = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));

  let paletteMsg = null;       // last palette choice, also sent to workers started later
  let workerError = '';       // why the extractor could not start, shown again where it matters
  let workerBlobSource = null; // worker.js as a blob URL, for servers that send .js files as text/plain

  function workerFailed(msg) {
    if (readyCount > 0) return;
    workerError = msg;
    setStatus('Impossible de charger l\'extracteur WebAssembly : ' + msg
      + '\nVérifiez que la page est servie depuis le dossier qui contient index.html, worker.js, s2extract.js et s2extract.wasm.', true);
  }

  /** Starts the worker of a slot: from worker.js, or from a copy of it if the browser refused the file */
  async function createWorker(slot, fromBlob) {
    let w;
    if (fromBlob) {
      if (!workerBlobSource) {
        const res = await fetch('worker.js');
        if (!res.ok) throw new Error('worker.js : HTTP ' + res.status);
        const base = new URL('.', location.href).href;
        workerBlobSource = URL.createObjectURL(new Blob(['self.S2_BASE = ' + JSON.stringify(base) + ';\n' + await res.text()], { type: 'text/javascript' }));
      }
      w = new Worker(workerBlobSource);
    } else w = new Worker('worker.js');
    slot.w = w;
    if (paletteMsg) w.postMessage(paletteMsg);
    let started = false;
    w.onmessage = e => {
      const m = e.data;
      if (m.type === 'ready') {
        started = true;
        if (++readyCount === 1) { setStatus('Extracteur prêt (' + m.version + ').'); updateButtons(); }
      } else if (m.type === 'fatal') {
        workerFailed(m.message);
      } else if (m.type === 'result') {
        const p = pending.get(m.id);
        if (p) { pending.delete(m.id); p(m); }
      }
    };
    w.onerror = e => {
      e.preventDefault();
      // The browser may refuse worker.js itself (wrong content type): retry once from a copy
      if (!started && !fromBlob) { w.terminate(); createWorker(slot, true).catch(err => workerFailed(err.message)); }
      else workerFailed((e && e.message) || 'erreur du worker');
    };
  }

  function startWorkers() {
    for (let i = 0; i < nWorkers; i++) {
      const slot = { w: null, busy: 0 };
      workers.push(slot);
      createWorker(slot, false).catch(err => workerFailed(err.message));
    }
  }

  function request(msg, workerIdx) {
    const slot = workerIdx !== undefined ? workers[workerIdx] : workers.reduce((a, b) => (b.busy < a.busy ? b : a));
    const id = nextId++;
    slot.busy++;
    return new Promise(resolve => {
      pending.set(id, m => { slot.busy--; resolve(m); });
      slot.w.postMessage(Object.assign({ id }, msg));
    });
  }

  const inputsOf = entry => [{ path: entry.path, file: entry.file }].concat(entry.companions);
  const currentFlags = () => ($('opt-mask').checked ? FLAG_PLAYER_MASK : 0) | ($('opt-shadow').checked ? FLAG_RAW_SHADOWS : 0);
  const extract = (entry, workerIdx) => request({ type: 'extract', path: entry.path, inputs: inputsOf(entry), flags: currentFlags() }, workerIdx);

  // ------------------------------------------------------------------------------------------------------------
  // PNG helpers
  let decodeCanvas = null, decodeCtx = null; // reused: creating a canvas per image is slow
  async function decodePng(bytes) {
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    if (!decodeCanvas || decodeCanvas.width < bmp.width || decodeCanvas.height < bmp.height) {
      decodeCanvas = new OffscreenCanvas(Math.max(bmp.width, decodeCanvas ? decodeCanvas.width : 0, 256), Math.max(bmp.height, decodeCanvas ? decodeCanvas.height : 0, 256));
      decodeCtx = decodeCanvas.getContext('2d', { willReadFrequently: true });
    }
    const w = bmp.width, h = bmp.height;
    decodeCtx.clearRect(0, 0, w, h);
    decodeCtx.drawImage(bmp, 0, 0);
    bmp.close();
    return { w, h, rgba: decodeCtx.getImageData(0, 0, w, h).data };
  }
  async function encodePng(w, h, rgba) {
    const c = new OffscreenCanvas(w, h);
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
    return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
  }

  // ------------------------------------------------------------------------------------------------------------
  // Extraction results: metadata of the items and which images can be edited
  /** Item path of an extracted PNG ("42", or "0/42" inside a BOB or font) or null if it cannot be sent back to the game */
  function itemPathOf(entry, rel) {
    const parts = rel.split('/');
    const nums = [];
    for (let k = 0; k < parts.length; k++) {
      const m = /^(\d+)/.exec(parts[k]);
      if (!m) return null;
      if (k < parts.length - 1) {
        const isFont = /\.font$/.test(parts[k]);
        const isBob = /\.bob$/.test(parts[k]) && ext(entry.path) === 'bob' && +m[1] === 0;
        if (!isFont && !isBob) return null;
      }
      nums.push(+m[1]);
    }
    return nums.length <= 2 ? nums.join('/') : null;
  }

  /** {files: Map(rel -> data), meta: Map(rel -> item info), assets: Map(rel -> {item, meta})} */
  function analyze(entry, res) {
    const files = new Map(res.files.map(f => [f.path, f.data]));
    const meta = new Map(), assets = new Map();
    for (const [path, data] of files) {
      if (baseOf(path) !== 'info.json') continue;
      let info;
      try { info = JSON.parse(new TextDecoder().decode(data)); } catch (e) { continue; }
      const d = dirOf(path);
      for (const it of info.items) {
        if (!it.file) continue;
        const rel = join(d, it.file);
        meta.set(rel, Object.assign({ dir: d }, it));
        if (/^bitmap/.test(it.type) && it.width) {
          const item = itemPathOf(entry, rel);
          if (item !== null) assets.set(rel, { item, meta: meta.get(rel) });
        }
      }
    }
    return { files, meta, assets };
  }

  // ------------------------------------------------------------------------------------------------------------
  // Input files
  let entries = [];          // {path, file, size, companions, category, label, el, checkbox}
  let palettes = [];         // {path, file}
  const entryByPath = new Map(); // upper-case path -> entry

  async function walkEntry(entry, prefix, out) {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ file, rel: prefix + entry.name });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const e of batch) await walkEntry(e, prefix + entry.name + '/', out);
      }
    }
  }

  function setFiles(list) {
    // Paths relative to the game folder: strip everything before DATA/ or GFX/
    let cut = null;
    for (const { rel } of list) {
      const parts = rel.split('/');
      const k = parts.findIndex(p => /^(data|gfx)$/i.test(p));
      if (k >= 0 && k < parts.length - 1) { cut = parts.slice(0, k).join('/'); break; }
    }
    const items = list.map(({ file, rel }) => {
      let path = rel;
      if (cut !== null && (cut === '' || rel.startsWith(cut + '/'))) path = cut ? rel.slice(cut.length + 1) : rel;
      return { file, path };
    });
    const byUpper = new Map(items.map(it => [it.path.toUpperCase(), it]));

    entries = [];
    palettes = [];
    entryByPath.clear();
    for (const it of items) {
      const e = ext(it.path);
      if (PALETTE_EXT.has(e)) palettes.push(it);
      if (!SUPPORTED.has(e)) continue;
      const stemUpper = it.path.toUpperCase().replace(/\.[^.]+$/, '');
      const companions = [];
      if (e === 'idx') {
        const dat = byUpper.get(stemUpper + '.DAT');
        if (!dat) continue;
        companions.push({ path: dat.path, file: dat.file });
      }
      if (e === 'dat' && byUpper.has(stemUpper + '.IDX')) continue; // handled with its .IDX
      const { category, label } = classifyS2(it.path);
      const entry = { path: it.path, file: it.file, size: it.file.size + companions.reduce((s, c) => s + c.file.size, 0), companions, category, label };
      entries.push(entry);
      entryByPath.set(it.path.toUpperCase(), entry);
    }
    entries.sort((a, b) => sortNum(a.path, b.path));
    if (!entries.length) {
      setStatus('Aucun fichier Settlers II reconnu dans cette sélection.', true);
      return;
    }
    buildPaletteSelect();
    buildList();
    $('main').hidden = false;
    const counts = S2_CATEGORIES.map(c => [c, entries.filter(e => e.category === c.id).length]).filter(([, n]) => n);
    setStatus(entries.length + ' fichiers reconnus (' + fmtSize(entries.reduce((s, e) => s + e.size, 0)) + ') : '
      + counts.map(([c, n]) => c.name.toLowerCase() + ' ' + n).join(', ') + '.'
      + (workerError ? '\nAttention : l\'extracteur WebAssembly n\'a pas pu démarrer (' + workerError + ').' : ''), !!workerError);
    updateButtons();
    updateEditsLink();
  }

  $('pick-dir').addEventListener('change', e => {
    setFiles(Array.from(e.target.files).map(f => ({ file: f, rel: f.webkitRelativePath || f.name })));
    e.target.value = '';
  });
  $('pick-files').addEventListener('change', e => {
    setFiles(Array.from(e.target.files).map(f => ({ file: f, rel: f.name })));
    e.target.value = '';
  });
  const drop = $('drop');
  ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, () => drop.classList.remove('over')));
  drop.addEventListener('drop', async e => {
    e.preventDefault();
    const items = Array.from(e.dataTransfer.items || []).map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    const out = [];
    if (items.length) {
      setStatus('Lecture des fichiers déposés…');
      for (const it of items) await walkEntry(it, '', out);
    } else {
      for (const f of e.dataTransfer.files) out.push({ file: f, rel: f.name });
    }
    setFiles(out);
  });

  // ------------------------------------------------------------------------------------------------------------
  // Palette
  let paletteColors = null; // Uint8Array(768) of the selected palette, loaded on demand

  function buildPaletteSelect() {
    const sel = $('palette');
    sel.textContent = '';
    const add = (value, label) => { const o = document.createElement('option'); o.value = value; o.textContent = label; sel.appendChild(o); };
    add('', 'PAL5 intégrée (standard)');
    palettes.sort((a, b) => a.path.localeCompare(b.path));
    let def = '';
    for (const p of palettes) {
      if (!/palette|\.(bbm|act)$/i.test(p.path)) continue; // LBM images are only offered from GFX/PALETTE
      add(p.path, p.path);
      if (/(^|\/)pal5\.bbm$/i.test(p.path)) def = p.path;
    }
    sel.value = def;
    sendPalette();
  }
  function sendPalette() {
    paletteColors = null;
    const path = $('palette').value;
    const p = palettes.find(x => x.path === path);
    const send = data => {
      paletteMsg = { type: 'palette', name: path ? baseOf(path) : '', data };
      workers.forEach(s => { if (s.w) s.w.postMessage(paletteMsg); });
    };
    if (!p) { send(null); return Promise.resolve(); }
    return p.file.arrayBuffer().then(send);
  }
  async function currentPalette() {
    if (!paletteColors) paletteColors = (await request({ type: 'getPalette' }, 0)).palette;
    return paletteColors;
  }
  $('palette').addEventListener('change', () => sendPalette().then(refreshPreview));
  $('opt-mask').addEventListener('change', refreshPreview);
  $('opt-shadow').addEventListener('change', refreshPreview);

  // ------------------------------------------------------------------------------------------------------------
  // File list, by category

  function buildList() {
    const list = $('list');
    list.textContent = '';
    for (const cat of S2_CATEGORIES) {
      const items = entries.filter(e => e.category === cat.id);
      if (!items.length) continue;
      const det = document.createElement('details');
      det.className = 'cat';
      det.open = ['characters', 'buildings'].includes(cat.id) || entries.length < 15;
      const sum = document.createElement('summary');
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.checked = true; cb.title = 'Inclure toute la catégorie';
      cb.setAttribute('aria-label', 'Inclure la catégorie ' + cat.name);
      cb.addEventListener('click', ev => ev.stopPropagation());
      cb.addEventListener('change', () => { items.forEach(i => { i.checkbox.checked = cb.checked; }); updateButtons(); });
      const name = document.createElement('span'); name.textContent = cat.icon + ' ' + cat.name;
      const n = document.createElement('span'); n.className = 'n'; n.textContent = items.length;
      sum.append(cb, name, n);
      det.appendChild(sum);
      det._items = items; det._cb = cb;
      for (const e of items) {
        const row = document.createElement('div');
        row.className = 'file';
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        const c = document.createElement('input');
        c.type = 'checkbox'; c.checked = true;
        c.setAttribute('aria-label', 'Inclure ' + e.path);
        c.addEventListener('click', ev => ev.stopPropagation());
        c.addEventListener('change', updateButtons);
        const txt = document.createElement('span'); txt.className = 'txt';
        const nm = document.createElement('span'); nm.className = 'name'; nm.textContent = baseOf(e.path); nm.title = e.path;
        const lb = document.createElement('span'); lb.className = 'label'; lb.textContent = e.label || dirOf(e.path);
        txt.append(nm, lb);
        const badge = document.createElement('span'); badge.className = 'badge'; badge.hidden = true;
        const size = document.createElement('span'); size.className = 'size'; size.textContent = fmtSize(e.size);
        row.append(c, txt, badge, size);
        row.addEventListener('click', () => preview(e));
        row.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); preview(e); } });
        e.el = row; e.checkbox = c; e.badge = badge;
        det.appendChild(row);
      }
      list.appendChild(det);
    }
    updateBadges();
  }

  function updateBadges() {
    // One pass over the edits (not one per file: that was slow with thousands of edits)
    const counts = new Map();
    for (const r of EditStore.all()) { const k = r.source.toUpperCase(); counts.set(k, (counts.get(k) || 0) + 1); }
    for (const e of entries) {
      if (!e.badge) continue;
      const n = counts.get(e.path.toUpperCase()) || 0;
      e.badge.hidden = !n;
      e.badge.textContent = n + ' modif.';
    }
  }

  $('filter').addEventListener('input', () => {
    const q = $('filter').value.trim().toLowerCase();
    for (const det of $('list').children) {
      let visible = 0;
      for (const e of det._items) {
        const show = !q || e.path.toLowerCase().includes(q) || (e.label || '').toLowerCase().includes(q);
        e.el.hidden = !show; visible += show;
      }
      det.hidden = !visible;
      if (q && visible) det.open = true;
    }
  });
  $('sel-all').addEventListener('click', () => { entries.forEach(e => { if (!e.el.hidden) e.checkbox.checked = true; }); updateButtons(); });
  $('sel-none').addEventListener('click', () => { entries.forEach(e => { if (!e.el.hidden) e.checkbox.checked = false; }); updateButtons(); });

  const selected = () => entries.filter(e => e.checkbox && e.checkbox.checked);
  let batchRunning = false;
  function updateButtons() {
    const sel = selected();
    $('count').textContent = sel.length + ' / ' + entries.length + ' sélectionnés';
    for (const det of $('list').children) {
      if (!det._items) continue;
      const n = det._items.filter(i => i.checkbox.checked).length;
      det._cb.checked = n === det._items.length; det._cb.indeterminate = n > 0 && n < det._items.length;
    }
    const can = readyCount > 0 && sel.length > 0 && !batchRunning;
    $('zip').disabled = !can;
    $('sheets').disabled = !can;
    $('relief-open').disabled = !can;
    $('to-dir').hidden = !window.showDirectoryPicker;
    $('to-dir').disabled = !can;
    $('export-game').disabled = readyCount === 0 || batchRunning || !EditStore.size;
    $('export-game').textContent = 'Exporter pour le jeu' + (EditStore.size ? ' (' + EditStore.size + ')' : '');
  }

  function updateEditsLink() {
    const n = EditStore.size;
    const b = $('show-edits');
    b.hidden = !n || !entries.length;
    b.textContent = '✎ Images modifiées : ' + n;
    updateButtons();
    updateBadges();
  }
  $('show-edits').addEventListener('click', showEdits);

  // ------------------------------------------------------------------------------------------------------------
  // Preview gallery
  let current = null, currentResult = null, currentInfo = null, previewSeq = 0;
  let objectUrls = [];
  const blobUrl = (data, type) => { const u = URL.createObjectURL(new Blob([data], { type })); objectUrls.push(u); return u; };
  const MIME = { png: 'image/png', wav: 'audio/wav', mid: 'audio/midi', txt: 'text/plain', json: 'application/json', ini: 'text/plain', act: 'application/octet-stream' };
  const clearUrls = () => { objectUrls.forEach(u => URL.revokeObjectURL(u)); objectUrls = []; };

  function refreshPreview() { if (current) preview(current); }

  async function preview(entry) {
    if (readyCount === 0) {
      $('preview-head').hidden = true;
      $('gallery').innerHTML = '<p class="empty"></p>';
      $('gallery').firstChild.textContent = workerError
        ? 'L\'extracteur WebAssembly n\'a pas pu démarrer, les images ne peuvent pas être lues :\n' + workerError
          + '\n\nVérifiez que la page est servie depuis le dossier qui contient index.html, worker.js, s2extract.js et s2extract.wasm, puis rechargez-la.'
        : 'L\'extracteur WebAssembly est encore en cours de chargement… Réessayez dans un instant.';
      return;
    }
    showingEdits = false;
    current = entry;
    entries.forEach(e => e.el && e.el.classList.toggle('active', e === entry));
    const seq = ++previewSeq;
    $('preview-head').hidden = false;
    $('preview-zip').hidden = false;
    $('preview-title').textContent = entry.path;
    $('preview-label').textContent = catById(entry.category).icon + ' ' + catById(entry.category).name + (entry.label ? ' · ' + entry.label : '');
    $('gallery').innerHTML = '<p class="empty">Extraction…</p>';
    const res = await extract(entry, 0);
    if (seq !== previewSeq) return;
    currentResult = res;
    currentInfo = res.count >= 0 ? analyze(entry, res) : null;
    await renderGallery(entry, res, currentInfo);
  }

  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  /** PNG bytes to show/download for an extracted image: the edited version if there is one */
  async function displayedPng(entry, info, rel) {
    const a = info.assets.get(rel);
    const rec = a && EditStore.get(EditStore.key(entry.path, a.item));
    if (rec) return { data: await encodePng(rec.w, rec.h, rec.rgba), rec };
    return { data: info.files.get(rel), rec: null };
  }

  function pngName(entry, rel) {
    return baseOf(entry.path).replace(/\./g, '_') + '_' + rel.replace(/\//g, '_');
  }

  async function renderGallery(entry, res, info) {
    clearUrls();
    const g = $('gallery');
    g.textContent = '';
    if (res.count < 0) {
      const p = document.createElement('p'); p.className = 'empty';
      p.textContent = 'Ce fichier n\'a pas pu être lu.\n' + res.log;
      g.appendChild(p);
      return;
    }
    const groups = new Map();
    for (const f of res.files) {
      const d = dirOf(f.path);
      if (!groups.has(d)) groups.set(d, []);
      groups.get(d).push(f);
    }
    let tiles = 0, editable = 0;
    for (const d of Array.from(groups.keys()).sort(sortNum)) {
      const files = groups.get(d).sort((a, b) => sortNum(a.path, b.path));
      const sec = document.createElement('div');
      sec.className = 'group';
      if (d) { const h = document.createElement('h3'); h.textContent = d + '/'; sec.appendChild(h); }
      const grid = document.createElement('div'); grid.className = 'grid';
      const other = document.createElement('div'); other.className = 'other';
      for (const f of files) {
        const e = ext(f.path), base = baseOf(f.path);
        if (e === 'png' && !base.endsWith('.player.png')) {
          if (tiles++ >= MAX_TILES) continue;
          const a = info.assets.get(f.path);
          if (a) editable++;
          grid.appendChild(await makeTile(entry, info, f.path, a));
        } else if (e === 'wav' || e === 'ogg') {
          const row = document.createElement('div'); row.className = 'sound';
          const au = document.createElement('audio'); au.controls = true; au.preload = 'none'; au.src = blobUrl(f.data, e === 'wav' ? 'audio/wav' : 'audio/ogg');
          const l = document.createElement('a'); l.href = au.src; l.download = pngName(entry, f.path); l.textContent = base; l.className = 'chip';
          row.append(l, au);
          sec.appendChild(row);
        } else if ((e === 'txt' || e === 'ini') && files.length <= 40 && f.data.length < 200000) {
          const h = document.createElement('div'); h.className = 'small'; h.textContent = base;
          const pre = document.createElement('pre'); pre.className = 'text'; pre.textContent = new TextDecoder().decode(f.data);
          sec.append(h, pre);
        } else if (!base.endsWith('.palette.act')) {
          const l = document.createElement('a'); l.className = 'chip'; l.textContent = base;
          l.href = blobUrl(f.data, MIME[e] || 'application/octet-stream'); l.download = pngName(entry, f.path);
          other.appendChild(l);
        }
      }
      if (grid.children.length) sec.appendChild(grid);
      if (other.children.length) sec.appendChild(other);
      g.appendChild(sec);
    }
    const head = document.createElement('p');
    head.className = 'small';
    head.textContent = res.files.length + ' fichiers produits'
      + (editable ? ', ' + editable + ' images modifiables (✎)' : '')
      + (tiles > MAX_TILES ? ' — aperçu limité aux ' + MAX_TILES + ' premières images (le .zip contient tout)' : '') + '.';
    if (res.log.trim()) head.title = res.log;
    g.prepend(head);
  }

  async function makeTile(entry, info, rel, asset) {
    const m = info.meta.get(rel);
    const shown = await displayedPng(entry, info, rel);
    const url = blobUrl(shown.data, 'image/png');
    const tile = document.createElement('div');
    tile.className = 'tile' + (shown.rec ? ' edited' : '');
    const box = document.createElement('button');
    box.type = 'button'; box.className = 'img checker'; box.title = 'Agrandir';
    const img = document.createElement('img'); img.src = url; img.alt = baseOf(rel); img.loading = 'lazy';
    box.appendChild(img);
    box.addEventListener('click', () => openViewer(url, entry, rel, m, asset));
    const cap = document.createElement('div'); cap.className = 'cap';
    const w = shown.rec ? shown.rec.w : m && m.width, h = shown.rec ? shown.rec.h : m && m.height;
    cap.textContent = baseOf(rel).replace(/\.png$/, '') + (w ? ' · ' + w + '×' + h : '');
    const tools = document.createElement('div'); tools.className = 'tools';
    const dl = document.createElement('a'); dl.className = 'btn'; dl.href = url; dl.download = pngName(entry, rel);
    dl.textContent = '⬇ PNG'; dl.title = 'Enregistrer cette image en PNG';
    tools.appendChild(dl);
    if (asset) {
      const ed = document.createElement('button'); ed.type = 'button'; ed.textContent = '✎'; ed.title = 'Modifier cette image';
      ed.setAttribute('aria-label', 'Modifier ' + baseOf(rel));
      ed.addEventListener('click', () => editAsset(entry, info, rel));
      const ig = document.createElement('button'); ig.type = 'button'; ig.textContent = '🎮'; ig.title = 'Aperçu en jeu (original / modifié)';
      ig.setAttribute('aria-label', 'Aperçu en jeu de ' + baseOf(rel));
      ig.addEventListener('click', () => S2InGame.open({ entry, info, rel }));
      tools.append(ed, ig);
    }
    tile.append(box, cap, tools);
    if (shown.rec) { const b = document.createElement('span'); b.className = 'badge'; b.textContent = 'modifié'; tile.appendChild(b); }
    return tile;
  }

  function openViewer(url, entry, rel, m, asset) {
    const img = $('viewer-img');
    img.src = url;
    const apply = () => { const z = +$('viewer-zoom').value; img.style.width = img.naturalWidth * z + 'px'; img.style.height = img.naturalHeight * z + 'px'; };
    img.onload = apply;
    $('viewer-zoom').onchange = apply;
    $('viewer-meta').textContent = entry.path + ' / ' + rel + (m ? ' — ' + [m.width && m.width + '×' + m.height + ' px', m.nx !== undefined && 'origine (nx, ny) = (' + m.nx + ', ' + m.ny + ')', m.type].filter(Boolean).join(' · ') : '');
    $('viewer-dl').href = url; $('viewer-dl').download = pngName(entry, rel);
    $('viewer-edit').hidden = !asset;
    $('viewer-edit').onclick = () => { closeViewer(); editAsset(entry, currentInfo, rel); };
    $('viewer-ingame').hidden = !asset;
    $('viewer-ingame').onclick = () => { closeViewer(); S2InGame.open({ entry, info: currentInfo, rel }); };
    $('viewer').hidden = false;
    $('viewer-close').focus();
  }
  const closeViewer = () => { $('viewer').hidden = true; };
  $('viewer-close').addEventListener('click', closeViewer);
  $('viewer').addEventListener('click', e => { if (e.target === $('viewer')) closeViewer(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('viewer').hidden) closeViewer(); });

  $('preview-zip').addEventListener('click', async () => {
    if (!current || !currentInfo) return;
    const zip = new ZipWriter();
    for (const f of currentResult.files) {
      const shown = currentInfo.assets.has(f.path) ? await displayedPng(current, currentInfo, f.path) : { data: f.data };
      zip.add(join(current.path, f.path), shown.data);
    }
    download(zip.finish(), baseOf(current.path).replace(/\./g, '_') + '.zip');
  });

  // ------------------------------------------------------------------------------------------------------------
  // Editing
  async function editAsset(entry, info, rel) {
    const asset = info.assets.get(rel);
    if (!asset) return;
    const m = asset.meta;
    const orig = await decodePng(info.files.get(rel));
    const key = EditStore.key(entry.path, asset.item);
    const rec = EditStore.get(key);
    const ownPalette = m.palette && info.files.get(join(m.dir, m.palette));
    const palette = ownPalette || await currentPalette();
    S2Editor.open({
      title: entry.path + ' — ' + rel,
      type: m.type,
      w: rec ? rec.w : orig.w, h: rec ? rec.h : orig.h,
      nx: rec ? rec.nx : m.nx, ny: rec ? rec.ny : m.ny,
      rgba: rec ? new Uint8ClampedArray(rec.rgba) : orig.rgba,
      palette,
      original: { w: orig.w, h: orig.h, nx: m.nx, ny: m.ny, rgba: orig.rgba },
      downloadName: pngName(entry, rel),
      context: { entry, info, rel },
      onSave: async e => {
        await EditStore.put({ key, source: entry.path, item: asset.item, file: rel, type: m.type, w: e.w, h: e.h, nx: e.nx, ny: e.ny, rgba: e.rgba.buffer });
        afterEdit();
      },
      onRevert: async () => { await EditStore.remove(key); afterEdit(); },
    });
  }

  async function afterEdit() {
    updateEditsLink();
    if (showingEdits) showEdits();
    else if (current && currentResult && currentInfo) await renderGallery(current, currentResult, currentInfo);
  }

  // All edited images, across files
  let showingEdits = false;
  async function showEdits() {
    showingEdits = true;
    current = null;
    entries.forEach(e => e.el && e.el.classList.remove('active'));
    clearUrls();
    $('preview-head').hidden = false;
    $('preview-zip').hidden = true;
    $('preview-title').textContent = 'Images modifiées';
    $('preview-label').textContent = 'Enregistrées dans ce navigateur. « Exporter pour le jeu » les convertit au format du jeu.';
    const g = $('gallery');
    g.textContent = '';
    const recs = EditStore.all().sort((a, b) => sortNum(a.key, b.key));
    if (!recs.length) { g.innerHTML = '<p class="empty">Aucune image modifiée.</p>'; return; }
    const top = document.createElement('div'); top.className = 'row';
    const clear = document.createElement('button'); clear.textContent = 'Annuler toutes les modifications';
    let armed = false;
    clear.addEventListener('click', async () => {
      // No blocking dialog: the first click asks, the second one confirms
      if (!armed) {
        armed = true;
        clear.textContent = 'Confirmer : supprimer les ' + recs.length + ' modifications';
        clear.classList.add('danger');
        setTimeout(() => { armed = false; clear.textContent = 'Annuler toutes les modifications'; clear.classList.remove('danger'); }, 5000);
        return;
      }
      await EditStore.clear(); updateEditsLink(); showEdits();
    });
    top.appendChild(clear);
    g.appendChild(top);
    const bySource = new Map();
    for (const r of recs) { if (!bySource.has(r.source)) bySource.set(r.source, []); bySource.get(r.source).push(r); }
    let shownEdits = 0;
    if (recs.length > MAX_TILES) {
      const p = document.createElement('p'); p.className = 'small';
      p.textContent = recs.length + ' images modifiées : aperçu des ' + MAX_TILES + ' premières (toutes sont exportées).';
      g.appendChild(p);
    }
    for (const [source, list] of bySource) {
      const sec = document.createElement('div'); sec.className = 'group';
      const h = document.createElement('h3');
      const entry = entryByPath.get(source.toUpperCase());
      h.textContent = source + (entry ? '' : ' (fichier absent de la sélection)');
      sec.appendChild(h);
      const grid = document.createElement('div'); grid.className = 'grid';
      for (const r of list) {
        if (++shownEdits > MAX_TILES) break;
        const url = blobUrl(await encodePng(r.w, r.h, r.rgba), 'image/png');
        const tile = document.createElement('div'); tile.className = 'tile edited';
        const box = document.createElement('button'); box.type = 'button'; box.className = 'img checker';
        box.title = entry ? 'Ouvrir le fichier' : '';
        const img = document.createElement('img'); img.src = url; img.alt = r.file;
        box.appendChild(img);
        if (entry) box.addEventListener('click', () => { showingEdits = false; preview(entry); });
        const cap = document.createElement('div'); cap.className = 'cap'; cap.textContent = r.file + ' · ' + r.w + '×' + r.h;
        const tools = document.createElement('div'); tools.className = 'tools';
        const dl = document.createElement('a'); dl.className = 'btn'; dl.href = url; dl.download = baseOf(source).replace(/\./g, '_') + '_' + r.file.replace(/\//g, '_'); dl.textContent = '⬇ PNG';
        const undo = document.createElement('button'); undo.type = 'button'; undo.textContent = '↺'; undo.title = 'Revenir à l\'image d\'origine';
        undo.addEventListener('click', async () => { await EditStore.remove(r.key); afterEdit(); });
        tools.append(dl, undo);
        tile.append(box, cap, tools);
        grid.appendChild(tile);
      }
      sec.appendChild(grid);
      g.appendChild(sec);
    }
  }

  // ------------------------------------------------------------------------------------------------------------
  // Batch: pack of all the selected files, classified by category
  let cancelled = false;
  $('cancel').addEventListener('click', () => { cancelled = true; });

  function startBatch() {
    batchRunning = true; cancelled = false; updateButtons();
    $('batch').hidden = false; $('cancel').hidden = false;
    $('log').textContent = '';
  }
  function endBatch() { batchRunning = false; $('cancel').hidden = true; updateButtons(); }
  const log = t => { $('log').textContent += t + '\n'; };

  async function exportPack(sink, label) {
    const list = selected();
    startBatch();
    entries.forEach(e => e.el.classList.remove('done', 'failed'));
    let done = 0, failed = 0, files = 0, bytes = 0, next = 0;
    const assets = {};
    const t0 = performance.now();
    const progress = () => {
      $('progress').value = Math.round(100 * done / list.length);
      $('batch-text').textContent = label + ' — ' + done + ' / ' + list.length + ' fichiers, ' + files + ' assets (' + fmtSize(bytes) + ')' + (failed ? ', ' + failed + ' en échec' : '');
    };
    progress();
    const runOne = async idx => {
      while (!cancelled && next < list.length) {
        const entry = list[next++];
        const res = await extract(entry, idx);
        if (res.count < 0) { failed++; entry.el.classList.add('failed'); log('✗ ' + entry.path + ' : ' + res.log.trim()); }
        else {
          entry.el.classList.add('done');
          if (res.log.trim()) log('! ' + entry.path + ' : ' + res.log.trim());
          const info = analyze(entry, res);
          const prefix = catById(entry.category).name + '/' + entry.path + '/';
          for (const f of res.files) {
            const a = info.assets.get(f.path);
            let data = f.data, rec = null;
            if (a) ({ data, rec } = await displayedPng(entry, info, f.path));
            const crc = await sink(prefix + f.path, data);
            files++; bytes += data.length;
            if (a) {
              const m = a.meta;
              assets[prefix + f.path] = {
                s: entry.path, i: a.item, f: f.path, t: m.type,
                w: rec ? rec.w : m.width, h: rec ? rec.h : m.height, nx: rec ? rec.nx : m.nx, ny: rec ? rec.ny : m.ny,
                o: [m.nx, m.ny], c: m.crc, z: hex8(crc), e: rec ? 1 : 0,
              };
            }
          }
        }
        done++; progress();
      }
    };
    try {
      await Promise.all(workers.map((_, i) => runOne(i)));
      if (!cancelled) {
        await sink('pack.json', JSON.stringify({
          format: PACK_FORMAT, version: 1, created: new Date().toISOString(),
          palette: $('palette').value || 'PAL5 intégrée', assets,
        }));
        await sink('LISEZMOI.txt', PACK_README);
      }
    } finally { endBatch(); }
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    $('batch-text').textContent = (cancelled ? 'Annulé' : 'Terminé') + ' en ' + secs + ' s — ' + (done - failed) + ' fichiers extraits, '
      + files + ' assets (' + fmtSize(bytes) + '), ' + Object.keys(assets).length + ' images modifiables'
      + (failed ? ', ' + failed + ' en échec (voir le journal)' : '') + '.';
    return !cancelled;
  }

  const PACK_README = [
    'Pack d\'assets Settlers II',
    '==========================',
    '',
    'Les images sont classées par catégorie (Personnages, Bâtiments, Paysage et décors…), puis par fichier du jeu.',
    'Chaque dossier contient info.json : taille, point d\'origine (nx, ny) et type de chaque image.',
    '',
    'Retoucher : modifiez les PNG avec le logiciel de votre choix, en gardant le nom des fichiers et',
    'les couleurs de la palette du jeu (les autres couleurs seront remplacées par la plus proche).',
    'Le transparent reste transparent. Pour déplacer le point d\'origine, changez "nx"/"ny" dans pack.json.',
    'Ne supprimez pas pack.json : il permet de retrouver les images modifiées.',
    '',
    'Ensuite, dans l\'Atelier d\'assets : « Importer un pack retouché », puis « Exporter pour le jeu ».',
    '',
  ].join('\n');

  $('zip').addEventListener('click', async () => {
    const zip = new ZipWriter();
    const ok = await exportPack((name, data) => zip.add(name, data), 'Extraction');
    if (ok && zip.count) {
      const text = $('batch-text').textContent;
      $('batch-text').textContent = text + ' Création du .zip…';
      await nextFrame();
      const blob = zip.finish();
      download(blob, 'settlers2-pack.zip');
      $('batch-text').textContent = text + ' Fichier settlers2-pack.zip prêt (' + fmtSize(blob.size) + ').';
    }
  });

  $('to-dir').addEventListener('click', async () => {
    let root;
    try { root = await window.showDirectoryPicker({ mode: 'readwrite' }); } catch (e) { return; }
    const dirs = new Map([['', root]]);
    const getDir = async path => {
      if (dirs.has(path)) return dirs.get(path);
      const parent = await getDir(dirOf(path));
      const h = await parent.getDirectoryHandle(baseOf(path), { create: true });
      dirs.set(path, h);
      return h;
    };
    await exportPack(async (name, data) => {
      if (typeof data === 'string') data = new TextEncoder().encode(data);
      const dir = await getDir(dirOf(name));
      const fh = await dir.getFileHandle(baseOf(name), { create: true });
      const w = await fh.createWritable();
      await w.write(data); await w.close();
      return crc32(data);
    }, 'Écriture dans « ' + root.name + ' »');
  });

  // ------------------------------------------------------------------------------------------------------------
  // Import an edited pack
  $('import-pack').addEventListener('change', async ev => {
    const file = ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    startBatch();
    let added = 0, reverted = 0, unchanged = 0, bad = 0;
    try {
      $('batch-text').textContent = 'Lecture de ' + file.name + '…';
      const zipEntries = await readZip(file);
      const pj = zipEntries.find(e => baseOf(e.name) === 'pack.json');
      if (!pj) throw new Error('pack.json introuvable : ce n\'est pas un pack créé par l\'Atelier d\'assets.');
      const prefix = dirOf(pj.name) ? dirOf(pj.name) + '/' : '';
      const pack = JSON.parse(new TextDecoder().decode(await pj.read()));
      if (pack.format !== PACK_FORMAT) throw new Error('pack.json n\'est pas au bon format.');
      const byName = new Map(zipEntries.map(e => [e.name, e]));
      const list = Object.entries(pack.assets || {});
      let n = 0;
      for (const [zp, a] of list) {
        if (cancelled) break;
        if (++n % 200 === 0) {
          $('progress').value = Math.round(100 * n / list.length);
          $('batch-text').textContent = 'Comparaison des images… ' + n + ' / ' + list.length;
          await nextFrame();
        }
        const ze = byName.get(prefix + zp);
        if (!ze) continue;
        const moved = a.nx !== a.o[0] || a.ny !== a.o[1];
        if (!a.e && ze.crc === parseInt(a.z, 16) && !moved) { unchanged++; continue; }
        let img;
        try { img = await decodePng(await ze.read()); } catch (e) { bad++; log('✗ ' + zp + ' : image illisible'); continue; }
        const key = EditStore.key(a.s, a.i);
        if (!moved && hex8(crc32(img.rgba)) === a.c) {
          if (EditStore.has(key)) { await EditStore.remove(key); reverted++; } else unchanged++;
          continue;
        }
        await EditStore.put({ key, source: a.s, item: a.i, file: a.f, type: a.t, w: img.w, h: img.h, nx: a.nx | 0, ny: a.ny | 0, rgba: img.rgba.buffer });
        added++;
      }
      $('progress').value = 100;
      $('batch-text').textContent = 'Pack importé : ' + added + ' images modifiées' + (reverted ? ', ' + reverted + ' revenues à l\'origine' : '')
        + ', ' + unchanged + ' inchangées' + (bad ? ', ' + bad + ' illisibles' : '') + '.';
    } catch (e) {
      $('batch-text').textContent = 'Import impossible : ' + e.message;
    } finally { endBatch(); }
    afterEdit();
  });

  // ------------------------------------------------------------------------------------------------------------
  // Export for the game: RTTR override folders (LSTS/<FILE>/<index>.<type>.nx<X>.ny<Y>.bmp)
  const GAME_README = [
    'Pack de remplacement pour Return to the Roots',
    '=============================================',
    '',
    'Ce pack remplace des images de Settlers II dans Return to the Roots (RTTR). Les fichiers',
    'originaux du jeu ne sont pas modifiés : supprimez le dossier LSTS pour revenir aux images d\'origine.',
    '',
    'Installation',
    '------------',
    'Copiez le dossier LSTS dans le dossier des données utilisateur de RTTR (celui qui contient CONFIG.INI) :',
    '  - Windows : %USERPROFILE%\\Saved Games\\Return To The Roots   (« Parties enregistrées »)',
    '  - Linux   : ~/.s25rttr',
    '  - macOS   : ~/Library/Application Support/Return To The Roots',
    'puis relancez le jeu.',
    '',
    'Version navigateur (RTTR_webassembly) : sur la page du jeu, utilisez « Installer un pack d\'images »',
    'avec ce fichier .zip.',
    '',
    'Contenu',
    '-------',
    'Un dossier par fichier du jeu (même nom), avec une image BMP par image remplacée :',
    '<index>[.player|.rle|.shadow].nx<X>.ny<Y>.bmp  (format de l\'outil lstpacker de RTTR).',
    '',
  ].join('\n');

  function overrideFolderName(entry) {
    // RTTR identifies a file by its name without extension; keep the name of the main file (.DAT for IDX/DAT)
    if (ext(entry.path) === 'idx' && entry.companions[0]) return baseOf(entry.companions[0].path);
    return baseOf(entry.path);
  }

  /**
   * Converts all edited images to the game format.
   * Returns {files: [{path, data}], written, missing: [source], log: [line]} with paths like LSTS/<FILE>/<name>.bmp
   */
  async function buildGamePack(onProgress, isCancelled) {
    const recs = EditStore.all();
    const bySource = new Map();
    for (const r of recs) { const k = r.source.toUpperCase(); if (!bySource.has(k)) bySource.set(k, []); bySource.get(k).push(r); }
    const out = { files: [], written: 0, missing: [], log: [] };
    const groups = Array.from(bySource.entries());
    let next = 0, done = 0;
    const runOne = async idx => {
      while (!(isCancelled && isCancelled()) && next < groups.length) {
        const [k, list] = groups[next++];
        const entry = entryByPath.get(k);
        if (!entry) { out.missing.push(list[0].source); done++; continue; }
        const res = await request({
          type: 'overrides', inputs: inputsOf(entry),
          jobs: list.map(r => ({ item: r.item, w: r.w, h: r.h, nx: r.nx, ny: r.ny, rgba: new Uint8Array(r.rgba) })),
        }, idx);
        if (res.log.trim()) out.log.push((res.count < 0 ? '✗ ' : '! ') + entry.path + ' : ' + res.log.trim());
        for (const f of res.files) { out.files.push({ path: 'LSTS/' + overrideFolderName(entry) + '/' + f.path, data: f.data }); out.written++; }
        done++;
        if (onProgress) onProgress(done, groups.length);
      }
    };
    await Promise.all(workers.map((_, i) => runOne(i)));
    if (out.missing.length) out.log.push('Fichiers absents de la sélection (choisissez le dossier du jeu) : ' + out.missing.join(', '));
    return out;
  }

  $('export-game').addEventListener('click', async () => {
    if (!EditStore.size) return;
    startBatch();
    let pack;
    try {
      pack = await buildGamePack((done, total) => {
        $('progress').value = Math.round(100 * done / total);
        $('batch-text').textContent = 'Conversion au format du jeu… ' + done + ' / ' + total + ' fichiers';
      }, () => cancelled);
    } finally { endBatch(); }
    if (cancelled) { $('batch-text').textContent = 'Annulé.'; return; }
    pack.log.forEach(log);
    if (!pack.written) {
      $('batch-text').textContent = 'Aucune image convertie.' + (pack.missing.length ? ' Les fichiers d\'origine ne sont pas dans la sélection : choisissez le dossier de Settlers II.' : ' Voir le journal.');
      return;
    }
    const zip = new ZipWriter();
    for (const f of pack.files) zip.add(f.path, f.data);
    zip.add('LISEZMOI.txt', GAME_README);
    const blob = zip.finish();
    download(blob, 'rttr-pack-images.zip');
    $('batch-text').textContent = 'rttr-pack-images.zip prêt : ' + pack.written + ' images remplacées (' + fmtSize(blob.size) + ').'
      + (pack.missing.length ? ' ' + pack.missing.length + ' fichiers ignorés (voir le journal).' : '')
      + ' Copiez le dossier LSTS dans le dossier utilisateur de RTTR (voir LISEZMOI.txt).';
  });

  // ------------------------------------------------------------------------------------------------------------
  // Sprite sheets (sheets.js): export of the selection, import of redrawn sheets
  const sheetOpts = () => ({
    perSheet: +$('sheet-per').value, zoom: +$('sheet-zoom').value, background: $('sheet-bg').value,
    align: $('sheet-align').value, group: $('sheet-group').value,
  });

  $('sheets').addEventListener('click', async () => {
    const list = selected();
    if (!list.length) return;
    startBatch();
    entries.forEach(e => e.el.classList.remove('done', 'failed'));
    let sheets = [];
    try {
      sheets = await S2Sheets.build(list, Object.assign(sheetOpts(), {
        onProgress: (done, total) => {
          $('progress').value = Math.round(100 * done / total);
          $('batch-text').textContent = 'Planches… ' + done + ' / ' + total;
        },
      }));
    } catch (e) {
      $('batch-text').textContent = 'Planches impossibles : ' + e.message;
      endBatch();
      return;
    }
    endBatch();
    if (!sheets.length) { $('batch-text').textContent = 'Aucune image modifiable dans la sélection.'; return; }
    const zip = new ZipWriter();
    for (const sh of sheets) {
      zip.add('planches/' + sh.name + '.png', sh.png);
      zip.add('planches/' + sh.name + '.json', JSON.stringify(sh.json));
    }
    zip.add('planches/LISEZMOI.txt', SHEET_README);
    const blob = zip.finish();
    download(blob, 'settlers2-planches.zip');
    $('batch-text').textContent = sheets.length + ' planches, ' + sheets.reduce((n, s) => n + s.count, 0) + ' images : settlers2-planches.zip prêt (' + fmtSize(blob.size) + ').';
  });

  const SHEET_README = [
    'Planches de sprites Settlers II',
    '===============================',
    '',
    'Chaque planche (.png) regroupe des images du jeu ; le fichier .json du même nom dit où est chacune.',
    'Les sprites sont alignés sur leur point d\'origine : les étapes d\'une animation se superposent.',
    '',
    'Redessinez la planche (à la main ou avec une IA d\'images) en gardant la disposition : chaque sprite',
    'reste dans sa case et le fond garde sa couleur. Un sprite peut grandir dans sa case. La planche peut',
    'être agrandie ou réduite (proportions gardées).',
    '',
    'Ensuite, dans l\'Atelier d\'assets : « Importer des planches… » avec le .png et son .json (ou ce .zip).',
    'Seules les images qui ont changé deviennent des modifications.',
    '',
  ].join('\n');

  $('import-sheets').addEventListener('change', async ev => {
    const files = Array.from(ev.target.files);
    ev.target.value = '';
    if (!files.length) return;
    startBatch();
    const totals = { changed: 0, unchanged: 0, empty: 0, errors: [] };
    try {
      // Pairs name.png + name.json, from .zip files or picked directly
      const pngs = new Map(), jsons = new Map();
      const stem = n => n.replace(/\.[^./]+$/, '');
      for (const f of files) {
        if (/\.zip$/i.test(f.name)) {
          for (const e of await readZip(f)) {
            if (/\.png$/i.test(e.name)) pngs.set(stem(e.name), () => e.read());
            else if (/\.json$/i.test(e.name)) jsons.set(stem(e.name), () => e.read());
          }
        } else if (/\.png$/i.test(f.name)) pngs.set(stem(f.name), async () => new Uint8Array(await f.arrayBuffer()));
        else if (/\.json$/i.test(f.name)) jsons.set(stem(f.name), async () => new Uint8Array(await f.arrayBuffer()));
      }
      const pairs = Array.from(pngs.keys()).filter(k => jsons.has(k));
      if (!pairs.length) throw new Error('aucune paire planche .png + .json de même nom');
      let n = 0;
      for (const k of pairs) {
        $('batch-text').textContent = 'Import des planches… ' + (++n) + ' / ' + pairs.length;
        $('progress').value = Math.round(100 * n / pairs.length);
        const json = JSON.parse(new TextDecoder().decode(await jsons.get(k)()));
        const r = await S2Sheets.importSheet(await pngs.get(k)(), json, {});
        totals.changed += r.changed; totals.unchanged += r.unchanged; totals.empty += r.empty;
        r.errors.forEach(e => totals.errors.push(baseOf(k) + ' : ' + e));
      }
      totals.errors.forEach(log);
      $('batch-text').textContent = pairs.length + ' planches importées : ' + totals.changed + ' images modifiées, ' + totals.unchanged + ' inchangées'
        + (totals.empty ? ', ' + totals.empty + ' cases vides ignorées' : '') + (totals.errors.length ? ', ' + totals.errors.length + ' erreurs (voir le journal)' : '') + '.';
    } catch (e) {
      $('batch-text').textContent = 'Import impossible : ' + e.message;
    } finally { endBatch(); }
  });

  // Optional sample files published next to the page (demo/manifest.json: {note, files: [path | {path, base64}]})
  async function setupDemo() {
    let manifest;
    try {
      const res = await fetch('demo/manifest.json', { cache: 'no-store' });
      if (!res.ok) return;
      manifest = await res.json();
    } catch (e) { return; }
    const btn = $('demo');
    btn.hidden = false;
    btn.title = manifest.note || '';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        // Each file: a path next to the manifest, or {path, base64} with its content inline
        const list = await Promise.all(manifest.files.map(async f => {
          if (typeof f === 'object') {
            const bin = atob(f.base64), bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            return { file: new File([bytes], baseOf(f.path)), rel: f.path };
          }
          const res = await fetch('demo/' + f);
          if (!res.ok) throw new Error(f + ' : HTTP ' + res.status);
          return { file: new File([await res.blob()], baseOf(f)), rel: f };
        }));
        setFiles(list);
        if (manifest.note) setStatus(statusEl.textContent + '\n' + manifest.note);
        const first = entries.find(e => e.category === 'characters') || entries[0];
        if (first) preview(first);
      } catch (e) {
        setStatus('Fichiers d\'exemple indisponibles : ' + e.message, true);
      } finally { btn.disabled = false; }
    });
  }

  // Inside a claude.ai artifact, pages cannot download directly: route every download link through the
  // platform's "downloads" capability (outside an artifact, window.claude does not exist and links work as usual)
  let platformDownloads = null;
  if (window.claude && window.claude.use) {
    window.claude.use('downloads').then(d => { platformDownloads = d; }, () => {});
    document.addEventListener('click', async ev => {
      const a = ev.target.closest && ev.target.closest('a[download]');
      if (!a || !platformDownloads) return;
      ev.preventDefault();
      try {
        const blob = await (await fetch(a.href)).blob();
        await platformDownloads.save({ filename: a.download || 'fichier', data: blob });
      } catch (e) {
        if (e && e.code === 'declined') return;
        const msg = e && e.code === 'rejected_extension' ? 'Ce type de fichier ne peut pas être enregistré depuis cette page (' + a.download + ').'
          : 'Enregistrement impossible : ' + ((e && (e.message || e.code)) || e);
        if (!$('batch').hidden) $('batch-text').textContent = msg; else setStatus(msg, true);
      }
    }, true);
  }

  // ------------------------------------------------------------------------------------------------------------
  // Internal API, used by the AI bridge (bridge.js)
  const infoCache = new Map(); // entry path -> {key, info}, the last extractions
  const cacheKey = () => currentFlags() + '|' + $('palette').value;

  /** Finds a game file from a path or a file name (any case). Throws with a helpful message. */
  function findEntry(query) {
    const q = String(query || '').trim().replace(/\\/g, '/').replace(/^\/+/, '').toUpperCase();
    if (!q) throw new Error('fichier manquant');
    const exact = entryByPath.get(q);
    if (exact) return exact;
    const byName = entries.filter(e => baseOf(e.path).toUpperCase() === q || e.path.toUpperCase().endsWith('/' + q));
    if (byName.length === 1) return byName[0];
    if (byName.length > 1) throw new Error('plusieurs fichiers correspondent à « ' + query + ' » : ' + byName.map(e => e.path).join(', '));
    throw new Error('fichier introuvable : « ' + query + ' ». Utilisez lister_fichiers.');
  }

  /** Extraction result of a file (cached): {files, meta, assets} */
  async function infoOf(entry) {
    const key = cacheKey();
    const hit = infoCache.get(entry.path);
    if (hit && hit.key === key) return hit.info;
    const res = await extract(entry);
    if (res.count < 0) throw new Error('lecture impossible de ' + entry.path + ' : ' + res.log.trim());
    const info = analyze(entry, res);
    infoCache.set(entry.path, { key, info });
    while (infoCache.size > 6) infoCache.delete(infoCache.keys().next().value);
    return info;
  }

  /** Finds an image of a file by its item id ("42", "0/42") */
  function assetOf(entry, info, item) {
    const id = String(item).trim().replace(/^0+(\d)/, '$1').replace(/\/0+(\d)/, '/$1');
    for (const [rel, a] of info.assets) if (a.item === id) return { rel, asset: a };
    throw new Error('image « ' + item + ' » introuvable ou non modifiable dans ' + entry.path + '. Utilisez lister_images.');
  }

  async function paletteOf(info, rel) {
    const m = info.meta.get(rel);
    const own = m && m.palette && info.files.get(join(m.dir, m.palette));
    return own || await currentPalette();
  }

  /** Current image of an asset: the edit if there is one, else the original */
  async function imageOf(entry, info, rel, original) {
    const a = info.assets.get(rel), m = a.meta;
    const rec = original ? null : EditStore.get(EditStore.key(entry.path, a.item));
    if (rec) return { w: rec.w, h: rec.h, nx: rec.nx, ny: rec.ny, rgba: new Uint8ClampedArray(rec.rgba), edited: true };
    const img = await decodePng(info.files.get(rel));
    return { w: img.w, h: img.h, nx: m.nx, ny: m.ny, rgba: img.rgba, edited: false };
  }

  /** Saves an edit (removes it if the image is back to the original); shows the file */
  /**
   * Saves an edit (removes it if the image is back to the original); shows the file.
   * opts.quiet: no display update (call refresh() at the end); opts.original: the decoded original image, if the
   * caller has it; opts.batch: {put: [], removed: []} collects the changes for one EditStore.putMany() later.
   */
  async function saveEdit(entry, info, rel, img, opts) {
    opts = opts || {};
    const a = info.assets.get(rel), m = a.meta;
    const key = EditStore.key(entry.path, a.item);
    const orig = opts.original || await decodePng(info.files.get(rel));
    const same = img.w === orig.w && img.h === orig.h && img.nx === m.nx && img.ny === m.ny
      && img.rgba.length === orig.rgba.length && img.rgba.every((v, i) => v === orig.rgba[i]);
    const rec = same ? null : { key, source: entry.path, item: a.item, file: rel, type: m.type, w: img.w, h: img.h, nx: img.nx, ny: img.ny, rgba: new Uint8ClampedArray(img.rgba).buffer };
    if (opts.batch) {
      if (same) { if (EditStore.has(key)) opts.batch.removed.push(key); } else opts.batch.put.push(rec);
      return !same;
    }
    if (same) await EditStore.remove(key); else await EditStore.put(rec);
    if (!opts.quiet) {
      if (current !== entry) await preview(entry); else await afterEdit();
      updateEditsLink();
    }
    return !same;
  }

  async function removeEdit(entry, item) {
    const key = EditStore.key(entry.path, item);
    const had = EditStore.has(key);
    await EditStore.remove(key);
    await afterEdit();
    return had;
  }

  window.S2App = {
    get ready() { return readyCount > 0; },
    get entries() { return entries; },
    get paletteName() { return $('palette').value || 'PAL5 intégrée'; },
    get current() { return current; },
    categories: S2_CATEGORIES, catById, findEntry, infoOf, assetOf, paletteOf, imageOf, saveEdit, removeEdit,
    buildGamePack, gameReadme: GAME_README, decodePng, encodePng, EditStore,
    show: entry => preview(entry),
    openEditor: async (entry, rel) => { await preview(entry); await editAsset(entry, currentInfo, rel); },
    edits: () => EditStore.all(),
    selected: () => selected(),
    refresh: () => { updateEditsLink(); return afterEdit(); },
  };

  // Test hook for automated checks
  window.s2x = { setFiles, get entries() { return entries; }, request, EditStore, decodePng, encodePng };

  if (location.protocol === 'file:') setStatus('Cette page doit être servie en HTTP (pas ouverte depuis le disque).', true);
  else {
    EditStore.load().then(updateEditsLink);
    startWorkers();
    setupDemo();
  }
})();
