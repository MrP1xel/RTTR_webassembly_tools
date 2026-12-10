// "Style iso pixel": automatic restyle of the game's sprites. Each image gets a volume computed from its shape
// (distance to its outline), a light in a few steps (cel shading), a dark outline on the shadow side and a light
// edge on the lit side. Colours stay in the game's palette (and player colours stay player colours), so the result
// goes back to the game unchanged by "Exporter pour le jeu". The perspective of Settlers II is kept: images keep
// their size and origin point, animations stay aligned.
'use strict';
const S2Restyle = (() => {
  const $ = id => document.getElementById(id);
  const PLAYER_FIRST = 128, PLAYER_COUNT = 4;
  const CATS_SPRITES = ['characters', 'buildings', 'landscape'];
  const CATS_ALL = CATS_SPRITES.concat(['interface', 'pictures', 'other']);
  const LIGHTS = { 'haut-gauche': [-1, -1], haut: [0, -1.25], 'haut-droite': [1, -1] };
  const STEPS = { 3: 0.2, 4: 0.14, 5: 0.1 };
  const DEFAULTS = { volume: 3, force: 0.9, lumiere: 'haut-gauche', paliers: 4, contours: true, reflets: true };

  /**
   * Restyled pixels of one image (before conversion to the palette), or null when the image has nothing to shape
   * (empty, fully opaque like a texture or a screen, or a shadow, whose colour is fixed).
   * img: {w, h, rgba}, pal: 768 bytes, type: item type, o: options (see DEFAULTS).
   */
  function convert(img, pal, type, o) {
    if (type === 'bitmap_shadow') return null;
    const { w, h, rgba } = img, N = w * h;
    const op = new Uint8Array(N);
    let opaque = 0;
    for (let i = 0; i < N; i++) if (rgba[i * 4 + 3] >= 128) { op[i] = 1; opaque++; }
    if (!opaque || opaque === N) return null;

    // Distance to the nearest transparent pixel (outside the image counts as transparent), two chamfer passes
    const d = new Float32Array(N);
    for (let i = 0; i < N; i++) d[i] = op[i] ? 1e6 : 0;
    const D = (x, y) => (x < 0 || y < 0 || x >= w || y >= h) ? 0 : d[y * w + x];
    const S2 = Math.SQRT2;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (op[i]) d[i] = Math.min(d[i], D(x - 1, y) + 1, D(x, y - 1) + 1, D(x - 1, y - 1) + S2, D(x + 1, y - 1) + S2);
    }
    for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (op[i]) d[i] = Math.min(d[i], D(x + 1, y) + 1, D(x, y + 1) + 1, D(x + 1, y + 1) + S2, D(x - 1, y + 1) + S2);
    }

    // Height: a rounded profile from the outline inwards, plus a little of the painted brightness (keeps details)
    const R = Math.max(1, o.volume), hgt = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      if (!op[i]) continue;
      const t = Math.min(d[i], R) / R, lum = (0.3 * rgba[i * 4] + 0.59 * rgba[i * 4 + 1] + 0.11 * rgba[i * 4 + 2]) / 255;
      hgt[i] = Math.sqrt(1 - (1 - t) * (1 - t)) + 0.03 * (lum - 0.5);
    }
    const H = (x, y) => (x < 0 || y < 0 || x >= w || y >= h) ? 0 : hgt[y * w + x];

    // Light: from the chosen side, slightly towards the viewer. A flat surface keeps its colour (factor 1).
    const [lx0, ly0] = LIGHTS[o.lumiere] || LIGHTS['haut-gauche'];
    const lz0 = 1.25, ln = Math.hypot(lx0, ly0, lz0), lx = lx0 / ln, ly = ly0 / ln, lz = lz0 / ln;
    const step = STEPS[o.paliers] || STEPS[4];
    const playerIdx = new Map();
    if (type === 'bitmap_player') for (let k = 0; k < PLAYER_COUNT; k++) {
      const p = (PLAYER_FIRST + k) * 3;
      playerIdx.set((pal[p] << 16) | (pal[p + 1] << 8) | pal[p + 2], k);
    }
    const out = new Uint8ClampedArray(rgba);
    const k = 1.8 * R / 3;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!op[i]) continue;
      let nx = -(H(x + 1, y) - H(x - 1, y)) * k, ny = -(H(x, y + 1) - H(x, y - 1)) * k;
      const nl = Math.hypot(nx, ny, 1);
      const ndl = (nx * lx + ny * ly + lz) / nl;
      let f = 1 + o.force * (ndl - lz) * 1.8;
      f = 1 + Math.round((f - 1) / step) * step;
      // Outline: transparent neighbour away from the light = dark edge, towards the light = light edge
      if (o.contours || o.reflets) {
        let away = false, toward = false;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < w && yy < h && op[yy * w + xx]) continue;
          // (lx0, ly0) points towards the light: a neighbour on that side faces it
          if (dx * lx0 + dy * ly0 < 0) away = true; else if (dx * lx0 + dy * ly0 > 0) toward = true;
        }
        if (o.contours && away) f = Math.min(f, 0.58);
        else if (o.reflets && toward) f = Math.max(f, 1 + 1.5 * step);
      }
      f = Math.max(0.45, Math.min(1.45, f));
      const p = i * 4, r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      const pk = playerIdx.get((r << 16) | (g << 8) | b);
      if (pk !== undefined) {
        // Player colour: move between its 4 shades (index 128 is the lightest), so it stays a player colour
        const shade = Math.max(0, Math.min(PLAYER_COUNT - 1, pk + (f > 1.06 ? -1 : f < 0.94 ? 1 : 0) + (f < 0.7 ? 1 : 0)));
        const q = (PLAYER_FIRST + shade) * 3;
        out[p] = pal[q]; out[p + 1] = pal[q + 1]; out[p + 2] = pal[q + 2];
      } else if (f <= 1) {
        out[p] = r * f; out[p + 1] = g * f; out[p + 2] = b * f;
      } else {
        // Lighter with the same hue; what exceeds 255 spills a little towards white
        const m = Math.max(r, g, b, 1), gain = Math.min(f, 255 / m), t = (f - gain) * 0.5;
        out[p] = r * gain + (255 - r * gain) * t; out[p + 1] = g * gain + (255 - g * gain) * t; out[p + 2] = b * gain + (255 - b * gain) * t;
      }
    }
    return out;
  }

  // ------------------------------------------------------------------------------------------------------------
  // Page: dialog with settings, before/after preview, conversion of the selection

  const app = () => window.S2App;
  const opts = () => ({
    volume: +$('rs-volume').value, force: +$('rs-force').value, lumiere: $('rs-light').value,
    paliers: +$('rs-steps').value, contours: $('rs-outline').checked, reflets: $('rs-rim').checked,
  });
  const eligible = () => {
    const a = app(), cats = $('rs-all').checked ? CATS_ALL : CATS_SPRITES;
    return a.selected().filter(e => cats.includes(e.category));
  };

  /** Converted version of one image, palette applied: {w, h, nx, ny, rgba} or null */
  async function convertAsset(entry, info, rel, o) {
    const a = app(), asset = info.assets.get(rel);
    const img = await a.imageOf(entry, info, rel, true);
    const pal = await a.paletteOf(info, rel);
    const rgba = convert(img, pal, asset.meta.type, o);
    if (!rgba) return null;
    return { w: img.w, h: img.h, nx: img.nx, ny: img.ny, rgba: window.S2Bridge.quantize(rgba, pal, asset.meta.type, null), orig: img };
  }

  function updateCount() {
    const n = eligible().length;
    $('rs-run').disabled = !n || !app().ready;
    $('rs-run').textContent = 'Convertir ' + n + ' fichier' + (n > 1 ? 's' : '');
    const list = $('rs-sample'), keep = list.value;
    const files = (n ? eligible() : app().entries.filter(e => CATS_SPRITES.includes(e.category)));
    list.innerHTML = '';
    for (const e of files) {
      const opt = document.createElement('option');
      opt.value = e.path; opt.textContent = e.path;
      list.appendChild(opt);
    }
    if (files.some(e => e.path === keep)) list.value = keep;
    else { const pref = files.find(e => /ROM_Z|JOBS|MAP_0_Z/i.test(e.path)); if (pref) list.value = pref.path; }
  }

  let previewSeq = 0;
  async function preview() {
    const seq = ++previewSeq, grid = $('rs-preview');
    const path = $('rs-sample').value;
    if (!path) { grid.innerHTML = '<p class="empty">Cochez des fichiers de personnages, de bâtiments ou de paysage.</p>'; return; }
    const a = app(), o = opts();
    let entry, info;
    try { entry = a.findEntry(path); info = await a.infoOf(entry); } catch (e) { grid.textContent = e.message; return; }
    if (seq !== previewSeq) return;
    // A sample spread over the file (large files: not only the first frames of the first animation)
    const all = Array.from(info.assets.keys()).filter(rel => info.assets.get(rel).meta.type !== 'bitmap_shadow');
    const n = Math.min(8, all.length), picks = [];
    for (let k = 0; k < n; k++) picks.push(all[Math.floor(k * all.length / n)]);
    const tiles = [];
    for (const rel of picks) {
      const r = await convertAsset(entry, info, rel, o);
      if (seq !== previewSeq) return;
      if (r) tiles.push(r);
    }
    grid.innerHTML = '';
    if (!tiles.length) { grid.innerHTML = '<p class="empty">Aucune image à mettre en volume dans ce fichier (textures ou écrans pleins, ombres).</p>'; return; }
    const maxH = Math.max(...tiles.map(t => t.h)), zoom = Math.max(1, Math.min(4, Math.floor(150 / maxH)));
    for (const t of tiles) {
      const fig = document.createElement('div');
      fig.className = 'rs-pair';
      for (const [rgba, label] of [[t.orig.rgba, 'avant'], [t.rgba, 'après']]) {
        const c = document.createElement('canvas');
        c.width = t.w; c.height = t.h;
        c.style.width = t.w * zoom + 'px'; c.style.height = t.h * zoom + 'px';
        c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), t.w, t.h), 0, 0);
        c.className = 'checker';
        c.title = label;
        fig.appendChild(c);
      }
      grid.appendChild(fig);
    }
  }

  async function run() {
    const a = app(), list = eligible(), o = opts(), B = a.batch;
    if (!list.length) return;
    close();
    B.start();
    const t0 = performance.now();
    let changed = 0, skipped = 0, failed = 0, done = 0;
    for (const entry of list) {
      if (B.cancelled) break;
      $('batch-text').textContent = 'Style iso pixel… ' + entry.path + ' (' + (done + 1) + ' / ' + list.length + ')';
      $('progress').value = Math.round(100 * done / list.length);
      try {
        const info = await a.infoOf(entry);
        let k = 0;
        for (const rel of info.assets.keys()) {
          if (B.cancelled) break;
          const r = await convertAsset(entry, info, rel, o);
          if (!r) { skipped++; continue; }
          if (await a.saveEdit(entry, info, rel, r, { quiet: true })) changed++;
          if (++k % 200 === 0) await new Promise(res => setTimeout(res, 0));
        }
        B.log('✓ ' + entry.path + ' : ' + k + ' images');
        entry.el && entry.el.classList.add('done');
      } catch (e) {
        failed++;
        B.log('✗ ' + entry.path + ' : ' + e.message);
        entry.el && entry.el.classList.add('failed');
      }
      done++;
    }
    $('progress').value = 100;
    await a.refresh();
    B.end();
    const secs = ((performance.now() - t0) / 1000).toFixed(0);
    $('batch-text').textContent = (B.cancelled ? 'Annulé' : 'Terminé') + ' en ' + secs + ' s : ' + changed + ' images converties'
      + (skipped ? ', ' + skipped + ' laissées telles quelles (ombres, textures et écrans pleins)' : '')
      + (failed ? ', ' + failed + ' fichiers en erreur (voir le journal)' : '') + '.'
      + (!B.cancelled && $('rs-export').checked ? ' Création du pack pour le jeu…' : ' Cliquez sur « Exporter pour le jeu » pour créer le pack.');
    if (!B.cancelled && changed && $('rs-export').checked) $('export-game').click();
  }

  function open() {
    if (!app() || !app().ready) return;
    $('restyle').hidden = false;
    updateCount();
    preview();
    $('rs-close').focus();
  }
  function close() { $('restyle').hidden = true; previewSeq++; }

  function setup() {
    const saved = (() => { try { return JSON.parse(localStorage.getItem('s2-restyle') || 'null'); } catch (e) { return null; } })() || {};
    const o = Object.assign({}, DEFAULTS, saved);
    $('rs-volume').value = o.volume; $('rs-force').value = o.force; $('rs-light').value = o.lumiere;
    $('rs-steps').value = o.paliers; $('rs-outline').checked = o.contours; $('rs-rim').checked = o.reflets;
    const show = () => {
      $('rs-volume-v').textContent = $('rs-volume').value + ' px';
      $('rs-force-v').textContent = Math.round($('rs-force').value * 100) + ' %';
    };
    show();
    let timer = 0;
    const changed = () => {
      show();
      try { localStorage.setItem('s2-restyle', JSON.stringify(opts())); } catch (e) { /* private mode */ }
      clearTimeout(timer); timer = setTimeout(preview, 120);
    };
    for (const id of ['rs-volume', 'rs-force', 'rs-light', 'rs-steps', 'rs-outline', 'rs-rim']) $(id).addEventListener('input', changed);
    $('rs-sample').addEventListener('change', preview);
    $('rs-all').addEventListener('change', () => { updateCount(); preview(); });
    $('rs-reset').addEventListener('click', () => {
      $('rs-volume').value = DEFAULTS.volume; $('rs-force').value = DEFAULTS.force; $('rs-light').value = DEFAULTS.lumiere;
      $('rs-steps').value = DEFAULTS.paliers; $('rs-outline').checked = DEFAULTS.contours; $('rs-rim').checked = DEFAULTS.reflets;
      changed();
    });
    $('restyle-open').addEventListener('click', open);
    $('rs-close').addEventListener('click', close);
    $('rs-run').addEventListener('click', run);
    $('restyle').addEventListener('click', ev => { if (ev.target === $('restyle')) close(); });
    document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && !$('restyle').hidden) close(); });
    // The button follows the extractor's state and the batch in progress
    setInterval(() => {
      const a = app();
      $('restyle-open').disabled = !a || !a.ready || !a.entries.length || a.batch.running;
    }, 500);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup); else setup();
  return { convert, DEFAULTS };
})();
