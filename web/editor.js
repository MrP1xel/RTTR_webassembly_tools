// Pixel editor for one Settlers II image, restricted to the colors of its palette so that the edit converts back
// to the game format without loss.
//
//   S2Editor.open({title, type, w, h, nx, ny, rgba, palette, original, onSave, onRevert})
//     rgba: Uint8ClampedArray (w*h*4); palette: Uint8Array(768); original: {w, h, nx, ny, rgba}
//     onSave({w, h, nx, ny, rgba}) / onRevert() return a Promise
'use strict';

const S2Editor = (() => {
  const SHADOW = [0, 0, 0, 128];
  const PLAYER_FIRST = 128, PLAYER_COUNT = 4;
  const TOOLS = [
    { id: 'pencil', icon: '✏️', label: 'Crayon', key: 'b' },
    { id: 'eraser', icon: '🧽', label: 'Gomme', key: 'e' },
    { id: 'fill', icon: '🪣', label: 'Remplissage', key: 'g' },
    { id: 'picker', icon: '💧', label: 'Pipette', key: 'i' },
    { id: 'line', icon: '📏', label: 'Ligne', key: 'l' },
    { id: 'rect', icon: '⬛', label: 'Rectangle plein', key: 'r' },
    { id: 'origin', icon: '🎯', label: 'Point d\'origine (nx, ny)', key: 'o' },
  ];
  const $ = id => document.getElementById(id);

  let st = null; // current session
  let lastReliefParams = null; // relief settings of the last apply, reused next time

  // ---------------------------------------------------------------------------------------------------------------
  // Colors
  /** Index 0 is transparent, and (255, 0, 143) means transparent in the files RTTR reads */
  function usable(i) {
    return i !== 0 && !(st.palette[i * 3] === 255 && st.palette[i * 3 + 1] === 0 && st.palette[i * 3 + 2] === 143);
  }
  function paletteColor(i) { return [st.palette[i * 3], st.palette[i * 3 + 1], st.palette[i * 3 + 2], 255]; }

  /** Snap any RGBA to a color this item can hold (same rules as the conversion in s2extract) */
  function snap(r, g, b, a) {
    if (a < 128) return [0, 0, 0, 0];
    if (st.type === 'bitmap_shadow') return SHADOW;
    const k = (r << 16) | (g << 8) | b;
    let idx = st.snapCache.get(k);
    if (idx === undefined) {
      let best = 1e9;
      idx = 0;
      for (let i = 0; i < 256; i++) {
        if (!usable(i)) continue;
        if (st.type !== 'bitmap_player' && i >= PLAYER_FIRST && i < PLAYER_FIRST + PLAYER_COUNT) continue;
        const dr = st.palette[i * 3] - r, dg = st.palette[i * 3 + 1] - g, db = st.palette[i * 3 + 2] - b;
        const d = dr * dr + dg * dg + db * db;
        if (d < best) { best = d; idx = i; if (d === 0) break; }
      }
      st.snapCache.set(k, idx);
    }
    return paletteColor(idx);
  }

  function snapAll(data) {
    for (let i = 0; i < data.length; i += 4) {
      const c = snap(data[i], data[i + 1], data[i + 2], data[i + 3]);
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = c[3];
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Drawing
  function px(x, y) { return (y * st.w + x) * 4; }
  function setPx(x, y, c) {
    if (x < 0 || y < 0 || x >= st.w || y >= st.h) return;
    const i = px(x, y);
    st.data[i] = c[0]; st.data[i + 1] = c[1]; st.data[i + 2] = c[2]; st.data[i + 3] = c[3];
  }
  function brush(x, y, c) {
    const s = st.size, o = Math.floor((s - 1) / 2);
    for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) setPx(x - o + dx, y - o + dy, c);
  }
  function line(x0, y0, x1, y1, c) {
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      brush(x0, y0, c);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }
  function rect(x0, y0, x1, y1, c) {
    for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++)
      for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) setPx(x, y, c);
  }
  function fill(x, y, c) {
    if (x < 0 || y < 0 || x >= st.w || y >= st.h) return;
    const i0 = px(x, y), d = st.data;
    const t = [d[i0], d[i0 + 1], d[i0 + 2], d[i0 + 3]];
    if (t[0] === c[0] && t[1] === c[1] && t[2] === c[2] && t[3] === c[3]) return;
    const same = i => d[i] === t[0] && d[i + 1] === t[1] && d[i + 2] === t[2] && d[i + 3] === t[3];
    const stack = [[x, y]];
    while (stack.length) {
      const [cx, cy] = stack.pop();
      if (cx < 0 || cy < 0 || cx >= st.w || cy >= st.h || !same(px(cx, cy))) continue;
      setPx(cx, cy, c);
      stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // History
  function snapshot() { return { w: st.w, h: st.h, nx: st.nx, ny: st.ny, data: st.data.slice() }; }
  function restore(s) { st.w = s.w; st.h = s.h; st.nx = s.nx; st.ny = s.ny; st.data = s.data.slice(); syncInputs(); render(); }
  function pushHistory() {
    st.undo.push(snapshot());
    if (st.undo.length > 100) st.undo.shift();
    st.redo = [];
    st.dirty = true;
    updateHistoryButtons();
  }
  function undo() {
    if (st.relief) { closeRelief(false); return; } if (st.undo.length) { st.redo.push(snapshot()); restore(st.undo.pop()); updateHistoryButtons(); } }
  function redo() { if (st.redo.length) { st.undo.push(snapshot()); restore(st.redo.pop()); updateHistoryButtons(); } }
  function updateHistoryButtons() { $('ed-undo').disabled = !st.undo.length; $('ed-redo').disabled = !st.redo.length; }

  // ---------------------------------------------------------------------------------------------------------------
  // Rendering
  function render(preview) {
    const z = st.zoom, cv = $('ed-canvas');
    if (cv.width !== st.w * z || cv.height !== st.h * z) { cv.width = st.w * z; cv.height = st.h * z; }
    const src = st.src;
    if (src.width !== st.w || src.height !== st.h) { src.width = st.w; src.height = st.h; }
    let data = st.data;
    if (preview) { data = st.data.slice(); const keep = st.data; st.data = data; preview(); st.data = keep; }
    src.getContext('2d').putImageData(new ImageData(data, st.w, st.h), 0, 0);
    const ctx = cv.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.drawImage(src, 0, 0, cv.width, cv.height);
    if ($('ed-grid').checked && z >= 6) {
      ctx.strokeStyle = 'rgba(255,255,255,.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 1; x < st.w; x++) { ctx.moveTo(x * z + .5, 0); ctx.lineTo(x * z + .5, cv.height); }
      for (let y = 1; y < st.h; y++) { ctx.moveTo(0, y * z + .5); ctx.lineTo(cv.width, y * z + .5); }
      ctx.stroke();
    }
    if ($('ed-show-origin').checked) {
      const ox = (st.nx + .5) * z, oy = (st.ny + .5) * z;
      ctx.strokeStyle = '#ff3b3b'; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(ox - 8, oy); ctx.lineTo(ox + 8, oy); ctx.moveTo(ox, oy - 8); ctx.lineTo(ox, oy + 8);
      ctx.stroke();
    }
    $('ed-info').textContent = st.w + ' × ' + st.h + ' px · zoom ×' + z + (st.dirty ? ' · modifié' : '');
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Palette panel
  function buildPalette() {
    const box = $('ed-palette');
    box.textContent = '';
    const add = (color, title, extraClass, idx) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sw' + (extraClass ? ' ' + extraClass : '');
      b.title = title;
      if (color[3]) b.style.background = 'rgba(' + color.join(',').replace(/,(\d+)$/, ',' + color[3] / 255) + ')';
      b.addEventListener('click', () => selectColor(color, idx));
      b._idx = idx;
      box.appendChild(b);
      return b;
    };
    const head = t => { const h = document.createElement('div'); h.className = 'sw-head'; h.textContent = t; box.appendChild(h); };
    head('Spécial');
    add([0, 0, 0, 0], 'Transparent', 'sw-transparent', -1);
    if (st.type === 'bitmap_shadow') {
      add(SHADOW, 'Ombre', '', -2);
      $('ed-palette-note').textContent = 'Image d\'ombre : seule la forme compte (ombre ou transparent).';
      return;
    }
    if (st.type === 'bitmap_player') {
      head('Couleur du joueur');
      for (let i = 0; i < PLAYER_COUNT; i++) add(paletteColor(PLAYER_FIRST + i), 'Couleur joueur, teinte ' + (i + 1) + ' (index ' + (PLAYER_FIRST + i) + ')', 'sw-player', PLAYER_FIRST + i);
    }
    head('Palette');
    for (let i = 1; i < 256; i++) {
      if (!usable(i) || (st.type !== 'bitmap_player' && i >= PLAYER_FIRST && i < PLAYER_FIRST + PLAYER_COUNT)) continue;
      add(paletteColor(i), 'Index ' + i + ' : rgb(' + paletteColor(i).slice(0, 3).join(', ') + ')', '', i);
    }
    $('ed-palette-note').textContent = st.type === 'bitmap_player'
      ? 'Les « couleurs du joueur » prennent la couleur de chaque joueur dans le jeu.'
      : 'Seules les couleurs de la palette du jeu sont utilisables.';
  }

  function selectColor(color, idx) {
    st.color = color;
    st.colorIdx = idx;
    const cur = $('ed-current');
    cur.style.background = color[3] ? 'rgba(' + color[0] + ',' + color[1] + ',' + color[2] + ',' + color[3] / 255 + ')' : '';
    cur.classList.toggle('sw-transparent', !color[3]);
    $('ed-current-label').textContent = idx === -1 ? 'Transparent' : idx === -2 ? 'Ombre' : 'Index ' + idx;
    for (const b of $('ed-palette').children) if (b._idx !== undefined) b.classList.toggle('sel', b._idx === idx);
    if (st.tool === 'eraser' || st.tool === 'picker') setTool('pencil');
  }

  function colorAt(x, y) {
    const i = px(x, y), d = st.data;
    if (d[i + 3] < 128) return [[0, 0, 0, 0], -1];
    if (st.type === 'bitmap_shadow') return [SHADOW, -2];
    const order = st.type === 'bitmap_player' ? [128, 129, 130, 131] : [];
    for (let j = 0; j < 256; j++) order.push(j);
    for (const j of order) {
      if (!usable(j)) continue;
      if (st.palette[j * 3] === d[i] && st.palette[j * 3 + 1] === d[i + 1] && st.palette[j * 3 + 2] === d[i + 2]) return [paletteColor(j), j];
    }
    const c = snap(d[i], d[i + 1], d[i + 2], 255);
    return [c, -3];
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Tools and pointer
  function setTool(id) {
    st.tool = id;
    for (const b of $('ed-tools').querySelectorAll('button[data-tool]')) b.classList.toggle('sel', b.dataset.tool === id);
    $('ed-canvas').style.cursor = id === 'picker' ? 'copy' : id === 'origin' ? 'crosshair' : 'crosshair';
  }

  function cellAt(ev) {
    const r = $('ed-canvas').getBoundingClientRect();
    return [Math.floor((ev.clientX - r.left) / st.zoom), Math.floor((ev.clientY - r.top) / st.zoom)];
  }

  function onDown(ev) {
    if (ev.button !== 0 || st.relief) return; // no drawing on the relief preview
    ev.preventDefault();
    $('ed-canvas').setPointerCapture(ev.pointerId);
    const [x, y] = cellAt(ev);
    const color = st.tool === 'eraser' ? [0, 0, 0, 0] : st.color;
    switch (st.tool) {
      case 'picker': {
        if (x < 0 || y < 0 || x >= st.w || y >= st.h) return;
        const [c, idx] = colorAt(x, y);
        selectColor(c, idx);
        return;
      }
      case 'origin':
        pushHistory(); st.nx = x; st.ny = y; syncInputs(); render(); return;
      case 'fill':
        pushHistory(); fill(x, y, color); render(); return;
      case 'line': case 'rect':
        st.drag = { x0: x, y0: y, x1: x, y1: y, color }; return;
      default:
        pushHistory(); st.drag = { last: [x, y], color }; brush(x, y, color); render();
    }
  }
  function onMove(ev) {
    const [x, y] = cellAt(ev);
    $('ed-pos').textContent = x >= 0 && y >= 0 && x < st.w && y < st.h ? 'x ' + x + ', y ' + y : '';
    if (!st.drag) return;
    if (st.tool === 'line' || st.tool === 'rect') {
      st.drag.x1 = x; st.drag.y1 = y;
      const d = st.drag;
      render(() => (st.tool === 'line' ? line : rect)(d.x0, d.y0, d.x1, d.y1, d.color));
    } else {
      line(st.drag.last[0], st.drag.last[1], x, y, st.drag.color);
      st.drag.last = [x, y];
      render();
    }
  }
  function onUp() {
    if (!st || !st.drag) return;
    const d = st.drag;
    st.drag = null;
    if (st.tool === 'line' || st.tool === 'rect') {
      pushHistory();
      (st.tool === 'line' ? line : rect)(d.x0, d.y0, d.x1, d.y1, d.color);
      render();
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Commands
  function flip(horizontal) {
    pushHistory();
    const out = new Uint8ClampedArray(st.data.length);
    for (let y = 0; y < st.h; y++) for (let x = 0; x < st.w; x++) {
      const sx = horizontal ? st.w - 1 - x : x, sy = horizontal ? y : st.h - 1 - y;
      out.set(st.data.subarray(px(sx, sy), px(sx, sy) + 4), px(x, y));
    }
    st.data = out;
    render();
  }

  function resize(w, h) {
    w = Math.max(1, Math.min(2048, w | 0)); h = Math.max(1, Math.min(2048, h | 0));
    if (w === st.w && h === st.h) return;
    pushHistory();
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < Math.min(h, st.h); y++)
      out.set(st.data.subarray(y * st.w * 4, (y * st.w + Math.min(w, st.w)) * 4), y * w * 4);
    st.w = w; st.h = h; st.data = out;
    syncInputs(); render();
  }

  async function importImage(file) {
    let bmp;
    try { bmp = await createImageBitmap(file, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }); }
    catch (e) { flash('Image illisible : ' + file.name); return; }
    if (bmp.width > 2048 || bmp.height > 2048) { flash('Image trop grande (2048 × 2048 maximum).'); return; }
    pushHistory();
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d');
    ctx.drawImage(bmp, 0, 0);
    const data = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
    snapAll(data);
    st.w = bmp.width; st.h = bmp.height; st.data = data;
    syncInputs(); render();
  }

  function syncInputs() {
    $('ed-nx').value = st.nx; $('ed-ny').value = st.ny;
    $('ed-w').value = st.w; $('ed-h').value = st.h;
  }

  function setZoom(z) {
    st.zoom = Math.max(1, Math.min(32, z));
    $('ed-zoom').value = st.zoom;
    render();
  }

  function fitZoom() {
    const wrap = $('ed-wrap');
    const z = Math.floor(Math.min((wrap.clientWidth - 24) / st.w, (wrap.clientHeight - 24) / st.h));
    setZoom(Math.max(1, Math.min(16, z || 1)));
  }

  function toPngBlob() {
    const c = new OffscreenCanvas(st.w, st.h);
    c.getContext('2d').putImageData(new ImageData(st.data, st.w, st.h), 0, 0);
    return c.convertToBlob({ type: 'image/png' });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Relief 3D (relief.js): live preview on the canvas, applied as one undoable step
  function openRelief() {
    if (st.relief) return;
    st.relief = { base: snapshot(), params: Object.assign({}, S2Relief.DEFAULTS, lastReliefParams || {}) };
    $('ed-palette-box').hidden = true;
    $('ed-relief').hidden = false;
    const preview = params => {
      st.relief.params = params;
      const b = st.relief.base;
      const r = S2Relief.apply({ w: b.w, h: b.h, nx: b.nx, ny: b.ny, rgba: b.data }, st.palette, st.type, params);
      st.w = r.w; st.h = r.h; st.nx = r.nx; st.ny = r.ny; st.data = new Uint8ClampedArray(r.rgba);
      syncInputs(); render();
    };
    S2Relief.form($('ed-relief-form'), st.relief.params, preview);
    preview(st.relief.params);
    if (st.type === 'bitmap_shadow') flash('Les ombres ne changent pas : seule leur forme compte.');
  }
  function closeRelief(apply) {
    if (!st || !st.relief) return;
    const base = st.relief.base;
    if (apply) {
      st.undo.push(base);
      if (st.undo.length > 100) st.undo.shift();
      st.redo = [];
      st.dirty = true;
      lastReliefParams = st.relief.params;
      updateHistoryButtons();
    } else restore(base);
    st.relief = null;
    $('ed-relief').hidden = true;
    $('ed-palette-box').hidden = false;
    render();
  }

  function close(force) {
    if (!st) return;
    if (st.relief) closeRelief(false);
    // Unsaved changes: the first click asks, a second click within 4 s closes (no blocking dialog)
    if (!force && st.dirty && !st.confirmClose) {
      st.confirmClose = true;
      $('ed-cancel').textContent = 'Fermer sans enregistrer ?';
      $('ed-cancel').classList.add('danger');
      clearTimeout(st.confirmTimer);
      st.confirmTimer = setTimeout(resetClose, 4000);
      return;
    }
    resetClose();
    $('editor').hidden = true;
    document.removeEventListener('keydown', onKey, true);
    st = null;
  }

  function resetClose() {
    if (st) { st.confirmClose = false; clearTimeout(st.confirmTimer); }
    $('ed-cancel').textContent = 'Fermer';
    $('ed-cancel').classList.remove('danger');
  }

  /** Short message in the editor header */
  function flash(msg) {
    const el = $('ed-msg');
    el.textContent = msg;
    clearTimeout(flash.timer);
    flash.timer = setTimeout(() => { el.textContent = ''; }, 5000);
  }

  function onKey(ev) {
    if (!st) return;
    const ig = document.getElementById('ingame');
    if (ig && !ig.hidden) return; // the in-game preview is on top: keys are for it
    if (ev.target.tagName === 'INPUT' && ev.target.type !== 'checkbox') return;
    const k = ev.key.toLowerCase();
    if ((ev.ctrlKey || ev.metaKey) && k === 'z') { ev.preventDefault(); ev.shiftKey ? redo() : undo(); return; }
    if ((ev.ctrlKey || ev.metaKey) && k === 'y') { ev.preventDefault(); redo(); return; }
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (k === 'escape') { ev.preventDefault(); close(); return; }
    if (k === '+' || k === '=') { setZoom(st.zoom + 1); return; }
    if (k === '-') { setZoom(st.zoom - 1); return; }
    const t = TOOLS.find(t => t.key === k);
    if (t) setTool(t.id);
  }

  let wired = false;
  function wire() {
    if (wired) return;
    wired = true;
    const tools = $('ed-tools');
    for (const t of TOOLS) {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.tool = t.id; b.title = t.label + ' (' + t.key.toUpperCase() + ')';
      b.setAttribute('aria-label', t.label);
      b.innerHTML = '<span aria-hidden="true">' + t.icon + '</span>';
      b.addEventListener('click', () => setTool(t.id));
      tools.appendChild(b);
    }
    const cv = $('ed-canvas');
    cv.addEventListener('pointerdown', onDown);
    cv.addEventListener('pointermove', onMove);
    cv.addEventListener('pointerup', onUp);
    cv.addEventListener('pointercancel', onUp);
    $('ed-wrap').addEventListener('wheel', ev => {
      if (!st || !(ev.ctrlKey || ev.metaKey || ev.altKey)) return;
      ev.preventDefault();
      setZoom(st.zoom + (ev.deltaY < 0 ? 1 : -1));
    }, { passive: false });
    $('ed-size').addEventListener('change', () => { st.size = +$('ed-size').value; });
    $('ed-zoom').addEventListener('change', () => setZoom(+$('ed-zoom').value));
    $('ed-zoom-in').addEventListener('click', () => setZoom(st.zoom + 1));
    $('ed-zoom-out').addEventListener('click', () => setZoom(st.zoom - 1));
    $('ed-zoom-fit').addEventListener('click', fitZoom);
    $('ed-grid').addEventListener('change', () => render());
    $('ed-show-origin').addEventListener('change', () => render());
    $('ed-undo').addEventListener('click', undo);
    $('ed-redo').addEventListener('click', redo);
    $('ed-flip-h').addEventListener('click', () => flip(true));
    $('ed-flip-v').addEventListener('click', () => flip(false));
    $('ed-resize').addEventListener('click', () => resize(+$('ed-w').value, +$('ed-h').value));
    const nxny = () => {
      const nx = parseInt($('ed-nx').value, 10), ny = parseInt($('ed-ny').value, 10);
      if (Number.isNaN(nx) || Number.isNaN(ny) || (nx === st.nx && ny === st.ny)) return;
      pushHistory(); st.nx = Math.max(-32768, Math.min(32767, nx)); st.ny = Math.max(-32768, Math.min(32767, ny)); render();
    };
    $('ed-nx').addEventListener('change', nxny);
    $('ed-ny').addEventListener('change', nxny);
    $('ed-import').addEventListener('change', ev => { const f = ev.target.files[0]; ev.target.value = ''; if (f) importImage(f); });
    $('ed-download').addEventListener('click', async () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await toPngBlob());
      a.download = st.downloadName;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    });
    $('ed-original').addEventListener('click', () => {
      if (!st.original) return;
      pushHistory();
      st.w = st.original.w; st.h = st.original.h; st.nx = st.original.nx; st.ny = st.original.ny;
      st.data = new Uint8ClampedArray(st.original.rgba);
      syncInputs(); render();
    });
    $('ed-relief-open').addEventListener('click', openRelief);
    // In-game preview of the current state (including a relief preview being adjusted)
    $('ed-ingame').addEventListener('click', () => {
      if (!st.context) return;
      S2InGame.open(Object.assign({}, st.context, { current: { w: st.w, h: st.h, nx: st.nx, ny: st.ny, rgba: st.data.slice() } }));
    });
    $('ed-relief-apply').addEventListener('click', () => closeRelief(true));
    $('ed-relief-cancel').addEventListener('click', () => closeRelief(false));
    $('ed-cancel').addEventListener('click', () => close());
    $('ed-save').addEventListener('click', async () => {
      if (st.relief) closeRelief(true);
      const o = st.original;
      const unchanged = o && o.w === st.w && o.h === st.h && o.nx === st.nx && o.ny === st.ny
        && st.data.every((v, i) => v === o.rgba[i]);
      $('ed-save').disabled = true;
      try {
        if (unchanged) await st.onRevert();
        else await st.onSave({ w: st.w, h: st.h, nx: st.nx, ny: st.ny, rgba: st.data.slice() });
        close(true);
      } finally { $('ed-save').disabled = false; }
    });
    $('editor').addEventListener('click', ev => { if (ev.target === $('editor')) close(); });
  }

  return {
    open(opts) {
      wire();
      st = {
        type: opts.type, w: opts.w, h: opts.h, nx: opts.nx || 0, ny: opts.ny || 0,
        data: new Uint8ClampedArray(opts.rgba), palette: opts.palette, original: opts.original,
        onSave: opts.onSave, onRevert: opts.onRevert, downloadName: opts.downloadName || 'image.png', context: opts.context,
        undo: [], redo: [], dirty: false, tool: 'pencil', size: +$('ed-size').value || 1, zoom: 4,
        src: document.createElement('canvas'), snapCache: new Map(), drag: null,
      };
      resetClose();
      $('ed-relief').hidden = true;
      $('ed-palette-box').hidden = false;
      $('ed-title').textContent = opts.title;
      $('ed-type').textContent = {
        bitmap_player: 'Image avec couleur du joueur', bitmap_shadow: 'Ombre', bitmap_rle: 'Image (RLE)', bitmap: 'Image',
      }[opts.type] || opts.type;
      buildPalette();
      // Start with the first opaque color of the image, or a mid palette color
      let start = null;
      for (let i = 0; i < st.data.length && !start; i += 4) if (st.data[i + 3] >= 128) start = colorAt((i / 4) % st.w, Math.floor(i / 4 / st.w));
      selectColor(...(start && start[1] !== -3 ? start : st.type === 'bitmap_shadow' ? [SHADOW, -2] : [paletteColor(1), 1]));
      setTool('pencil');
      syncInputs();
      updateHistoryButtons();
      $('editor').hidden = false;
      document.addEventListener('keydown', onKey, true);
      fitZoom();
      $('ed-save').focus();
    },
  };
})();
