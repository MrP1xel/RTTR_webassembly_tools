// Sprite sheets: many images of the game on one PNG, with a JSON map, to be redrawn by hand or by an image AI and
// imported back (each cell is cut out, cropped, snapped to the palette and saved as an edit).
//
// JSON (format "s2-sprite-sheet", version 1):
//   {width, height, zoom, gap, background, cells: [{s: game file, i: item, t: type, f: PNG path in the extraction,
//     cx, cy, cw, ch: cell rectangle in sheet pixels, ox, oy: sprite position in the cell (unscaled),
//     w, h, nx, ny: size and origin of the sprite}]}
'use strict';
const S2Sheets = (() => {
  const FORMAT = 's2-sprite-sheet';
  const MAX_SIDE = 16384, MAX_AREA = 200e6;

  const app = () => {
    const a = window.S2App;
    if (!a || !a.ready) throw new Error('l\'Atelier n\'est pas prêt');
    return a;
  };
  const canvasOf = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const pngOf = async c => new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/png'))).arrayBuffer());
  function parseColor(s) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(s || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  }

  /** Images of the given entries: [{entry, info, rel, asset, img}] (current version: edits included) */
  async function collect(entryList, range) {
    const a = app(), out = [];
    for (const entry of entryList) {
      let info;
      try { info = await a.infoOf(entry); } catch (e) { continue; }
      let list = Array.from(info.assets.entries());
      if (range) list = list.slice(range.start || 0, (range.start || 0) + (range.count || list.length));
      for (const [rel, asset] of list) out.push({ entry, info, rel, asset, img: await a.imageOf(entry, info, rel) });
    }
    return out;
  }

  /** Cell size and sprite offsets: sprites share their origin point (animations stay aligned), or are bottom-centred */
  function layout(items, align) {
    let L = -Infinity, R = -Infinity, T = -Infinity, B = -Infinity, maxW = 1, maxH = 1;
    for (const { img } of items) {
      L = Math.max(L, img.nx); R = Math.max(R, img.w - img.nx); T = Math.max(T, img.ny); B = Math.max(B, img.h - img.ny);
      maxW = Math.max(maxW, img.w); maxH = Math.max(maxH, img.h);
    }
    const originOk = align !== 'centre' && (L + R) * (T + B) <= 4 * maxW * maxH;
    const cw = originOk ? L + R : maxW, ch = originOk ? T + B : maxH;
    const offsets = items.map(({ img }) => originOk ? [L - img.nx, T - img.ny] : [(cw - img.w) >> 1, ch - img.h]);
    return { cw, ch, offsets, align: originOk ? 'origine' : 'centre' };
  }

  /**
   * Draws one sheet. opts: {zoom (1-8, or 0 = fit maxSide), maxSide, background ('#rrggbb' | 'transparent'),
   * align ('origine' | 'centre'), gap}. Returns {png, json, width, height}.
   */
  async function draw(items, opts) {
    const gap = opts.gap === undefined ? 2 : Math.max(0, opts.gap | 0);
    const lay = layout(items, opts.align);
    const cols = Math.max(1, Math.min(items.length, Math.round(Math.sqrt(items.length * lay.ch / lay.cw)) || 1));
    const rows = Math.ceil(items.length / cols);
    const W1 = gap + cols * (lay.cw + gap), H1 = gap + rows * (lay.ch + gap);
    let zoom = opts.zoom | 0;
    if (!zoom) zoom = Math.max(1, Math.min(8, Math.floor((opts.maxSide || 1024) / Math.max(W1, H1))));
    zoom = Math.max(1, Math.min(8, zoom));
    const W = W1 * zoom, H = H1 * zoom;
    if (W > MAX_SIDE || H > MAX_SIDE || W * H > MAX_AREA)
      throw new Error('planche trop grande (' + W + ' × ' + H + ' px) : réduisez le nombre d\'images par planche ou le zoom');
    const c = canvasOf(W, H), ctx = c.getContext('2d');
    const bg = opts.background === 'transparent' ? null : (parseColor(opts.background) || [255, 0, 255]);
    if (bg) { ctx.fillStyle = 'rgb(' + bg.join(',') + ')'; ctx.fillRect(0, 0, W, H); }
    ctx.imageSmoothingEnabled = false;
    const cells = [];
    const tmp = canvasOf(1, 1);
    items.forEach((it, k) => {
      const col = k % cols, row = Math.floor(k / cols);
      const cx = gap + col * (lay.cw + gap), cy = gap + row * (lay.ch + gap);
      const [ox, oy] = lay.offsets[k];
      const { img } = it;
      tmp.width = img.w; tmp.height = img.h;
      tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.rgba), img.w, img.h), 0, 0);
      ctx.drawImage(tmp, (cx + ox) * zoom, (cy + oy) * zoom, img.w * zoom, img.h * zoom);
      cells.push({
        s: it.entry.path, i: it.asset.item, t: it.asset.meta.type, f: it.rel,
        cx: cx * zoom, cy: cy * zoom, cw: lay.cw * zoom, ch: lay.ch * zoom, ox, oy, w: img.w, h: img.h, nx: img.nx, ny: img.ny,
      });
    });
    const json = { format: FORMAT, version: 1, width: W, height: H, zoom, gap, align: lay.align, background: bg ? opts.background || '#ff00ff' : 'transparent', palette: app().paletteName, cells };
    return { png: await pngOf(c), json, width: W, height: H };
  }

  /**
   * Builds the sheets of some files. opts: {perSheet (0 = all on one sheet), group ('fichier' | 'tout'), range: {start, count},
   * zoom, maxSide, background, align, onProgress}. Returns [{name, png, json, count}].
   */
  async function build(entryList, opts) {
    const a = app();
    const per = opts.perSheet | 0;
    const groups = opts.group === 'tout' ? [entryList] : entryList.map(e => [e]);
    const sheets = [];
    let done = 0;
    for (const group of groups) {
      const items = await collect(group, opts.range);
      done++;
      if (opts.onProgress) opts.onProgress(done, groups.length);
      if (!items.length) continue;
      const chunks = per > 0 ? Array.from({ length: Math.ceil(items.length / per) }, (_, k) => items.slice(k * per, (k + 1) * per)) : [items];
      const base = group.length === 1
        ? a.catById(group[0].category).name + '/' + group[0].path.replace(/\//g, '_')
        : 'planche';
      for (let k = 0; k < chunks.length; k++) {
        const sheet = await draw(chunks[k], opts);
        sheets.push(Object.assign(sheet, { name: base + (chunks.length > 1 ? '-' + String(k + 1).padStart(2, '0') : ''), count: chunks[k].length }));
      }
    }
    return sheets;
  }

  // ------------------------------------------------------------------------------------------------------------
  // Import

  /** Opaque bounding box of an RGBA image (alpha >= 128) */
  function bbox(rgba, w, h) {
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (rgba[(y * w + x) * 4 + 3] >= 128) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }
  function crop(rgba, w, box) {
    const out = new Uint8ClampedArray(box.w * box.h * 4);
    for (let y = 0; y < box.h; y++) out.set(rgba.subarray(((box.y + y) * w + box.x) * 4, ((box.y + y) * w + box.x + box.w) * 4), y * box.w * 4);
    return out;
  }
  /** Image cropped to its opaque pixels, with its origin moved accordingly (to compare two images) */
  function normalized(img) {
    const box = bbox(img.rgba, img.w, img.h);
    if (!box) return null;
    return { w: box.w, h: box.h, nx: img.nx - box.x, ny: img.ny - box.y, rgba: crop(img.rgba, img.w, box) };
  }
  const sameImage = (p, q) => !!p && !!q && p.w === q.w && p.h === q.h && p.nx === q.nx && p.ny === q.ny && p.rgba.every((v, i) => v === q.rgba[i]);

  /**
   * Reduces a region of the sheet (which may have been resized) to unscaled pixels. For each target pixel, the
   * central part of its source block decides: transparent if it is mostly background, otherwise its most frequent
   * colour (exact for an enlarged sheet, robust for a redrawn one).
   */
  function sample(src, SW, SH, x0, y0, sx, sy, w, h, bg) {
    const out = new Uint8ClampedArray(w * h * 4);
    const tol = 70 * 70;
    const counts = new Map();
    const span = (start, size, limit) => {
      const m = size >= 3 ? size * 0.25 : 0; // skip a quarter on each side of large blocks
      const a = Math.max(0, Math.min(limit - 1, Math.floor(start + m)));
      return [a, Math.min(limit, Math.max(a + 1, Math.ceil(start + size - m)))];
    };
    for (let py = 0; py < h; py++) {
      const [ya, yb] = span(y0 + py * sy, sy, SH);
      for (let px = 0; px < w; px++) {
        const [xa, xb] = span(x0 + px * sx, sx, SW);
        let n = 0, k = 0, best = -1, bestN = 0;
        counts.clear();
        for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) {
          const i = (y * SW + x) * 4;
          n++;
          if (src[i + 3] < 128) continue;
          if (bg) { const dr = src[i] - bg[0], dg = src[i + 1] - bg[1], db = src[i + 2] - bg[2]; if (dr * dr + dg * dg + db * db <= tol) continue; }
          k++;
          const key = (src[i] << 16) | (src[i + 1] << 8) | src[i + 2];
          const c = (counts.get(key) || 0) + 1;
          counts.set(key, c);
          if (c > bestN) { bestN = c; best = key; }
        }
        if (n && k * 2 >= n) { const o = (py * w + px) * 4; out[o] = best >> 16; out[o + 1] = (best >> 8) & 255; out[o + 2] = best & 255; out[o + 3] = 255; }
      }
    }
    return out;
  }

  /**
   * Imports a sheet: each cell becomes the new version of its image (cropped to its content, so a sprite may grow
   * inside its cell). opts: {couleur_joueur (hue for player-colour images), fond (background colour to remove,
   * default: the one of the sheet), decoupe ('cellule' | 'sprite')}. Returns {changed, unchanged, empty, errors, items}.
   */
  async function importSheet(pngBytes, json, opts) {
    const a = app();
    opts = opts || {};
    if (!json || json.format !== FORMAT || !Array.isArray(json.cells)) throw new Error('fichier .json de planche invalide');
    const bmp = await createImageBitmap(new Blob([pngBytes]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const c = canvasOf(bmp.width, bmp.height), ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    const src = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
    const scaleX = bmp.width / json.width, scaleY = bmp.height / json.height;
    const bg = opts.fond === 'aucun' ? null : parseColor(opts.fond) || (json.background !== 'transparent' ? parseColor(json.background) : null);
    const hueFor = window.S2Bridge && window.S2Bridge.parseHue ? window.S2Bridge.parseHue(opts.couleur_joueur) : null;
    const res = { changed: 0, unchanged: 0, empty: 0, errors: [], items: [] };
    const touched = new Set();
    for (const cell of json.cells) {
      try {
        const entry = a.findEntry(cell.s);
        const info = await a.infoOf(entry);
        const { rel } = a.assetOf(entry, info, cell.i);
        const zoom = json.zoom || 1;
        let img;
        if (opts.decoupe === 'sprite') {
          const rgba = sample(src, bmp.width, bmp.height, (cell.cx + cell.ox * zoom) * scaleX, (cell.cy + cell.oy * zoom) * scaleY, zoom * scaleX, zoom * scaleY, cell.w, cell.h, bg);
          img = { w: cell.w, h: cell.h, nx: cell.nx, ny: cell.ny, rgba };
        } else {
          const cw = Math.round(cell.cw / zoom), ch = Math.round(cell.ch / zoom);
          const rgba = sample(src, bmp.width, bmp.height, cell.cx * scaleX, cell.cy * scaleY, zoom * scaleX, zoom * scaleY, cw, ch, bg);
          const content = bbox(rgba, cw, ch);
          if (!content) { res.empty++; continue; }
          // Keep at least the original rectangle (font glyph widths, animation sizes), grow if the drawing exceeds it
          const x1 = Math.max(0, Math.min(cell.ox, content.x)), y1 = Math.max(0, Math.min(cell.oy, content.y));
          const x2 = Math.min(cw, Math.max(cell.ox + cell.w, content.x + content.w)), y2 = Math.min(ch, Math.max(cell.oy + cell.h, content.y + content.h));
          const box = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
          img = { w: box.w, h: box.h, nx: cell.ox + cell.nx - box.x, ny: cell.oy + cell.ny - box.y, rgba: crop(rgba, cw, box) };
        }
        const pal = await a.paletteOf(info, rel);
        const snap = rgba => window.S2Bridge.quantize(rgba, pal, cell.t, cell.t === 'bitmap_player' ? hueFor : null);
        img.rgba = snap(img.rgba);
        // Unchanged (same content around the same origin, whatever the transparent margins, compared after the same
        // colour conversion): keep the current version
        const cur = await a.imageOf(entry, info, rel);
        if (sameImage(normalized(img), normalized(Object.assign({}, cur, { rgba: snap(cur.rgba) })))) { res.unchanged++; continue; }
        const orig = await a.imageOf(entry, info, rel, true);
        const back = sameImage(normalized(img), normalized(orig));
        await a.saveEdit(entry, info, rel, back ? orig : img, { quiet: true });
        touched.add(entry.path);
        res.changed++;
        res.items.push(entry.path + ' image ' + cell.i);
      } catch (e) {
        res.errors.push(cell.s + ' image ' + cell.i + ' : ' + e.message);
      }
    }
    await a.refresh();
    return res;
  }

  return { FORMAT, build, draw, collect, importSheet };
})();
