// Bridge between the page and the local MCP server (mcp/server.mjs): an AI assistant (Gemini CLI, Claude…) calls
// the server's tools, the server forwards them here, and this page runs them on the loaded game files.
//
// Active only when the page is served by the MCP server (GET /bridge/hello answers). Commands arrive through
// Server-Sent Events (/bridge/events) and results go back with POST /bridge/result. A random token, readable only
// by pages of the server's own origin, protects both.
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const PLAYER_FIRST = 128, PLAYER_COUNT = 4;
  const SHADOW = [0, 0, 0, 128];
  let token = null;

  // ------------------------------------------------------------------------------------------------------------
  // Helpers
  const app = () => {
    const a = window.S2App;
    if (!a || !a.ready) throw new Error('l\'Atelier n\'est pas encore prêt (module WebAssembly en chargement)');
    if (!a.entries.length) throw new Error('aucun fichier du jeu chargé : dans la page, choisissez le dossier de Settlers II');
    return a;
  };
  const b64 = bytes => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const unb64 = str => { const bin = atob(str); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; };
  const hex = c => '#' + [c[0], c[1], c[2]].map(v => v.toString(16).padStart(2, '0')).join('');
  const typeName = t => ({ bitmap_player: 'image avec couleur du joueur', bitmap_shadow: 'ombre', bitmap_rle: 'image (RLE)', bitmap: 'image' }[t] || t);

  function canvasOf(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  async function pngOf(canvas) { return new Uint8Array(await (await new Promise(r => canvas.toBlob(r, 'image/png'))).arrayBuffer()); }
  function drawRgba(ctx, img, x, y, zoom) {
    const c = canvasOf(img.w, img.h);
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.rgba), img.w, img.h), 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(c, x, y, img.w * zoom, img.h * zoom);
  }
  function checker(ctx, x, y, w, h, size) {
    ctx.fillStyle = '#3a3125'; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#2d261c';
    for (let yy = 0; yy < h; yy += size) for (let xx = ((yy / size) % 2) * size; xx < w; xx += size * 2) ctx.fillRect(x + xx, y + yy, Math.min(size, w - xx), Math.min(size, h - yy));
  }

  /** Zoomed view of an image, with its origin (nx, ny) marked in red, as PNG */
  async function viewPng(img, maxSide) {
    const zoom = Math.max(1, Math.min(16, Math.floor((maxSide || 384) / Math.max(img.w, img.h))));
    const pad = 8, W = img.w * zoom + pad * 2, H = img.h * zoom + pad * 2;
    const c = canvasOf(W, H), ctx = c.getContext('2d');
    checker(ctx, 0, 0, W, H, 8);
    drawRgba(ctx, img, pad, pad, zoom);
    const ox = pad + (img.nx + 0.5) * zoom, oy = pad + (img.ny + 0.5) * zoom;
    ctx.strokeStyle = '#ff3b3b'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(ox - 6, oy); ctx.lineTo(ox + 6, oy); ctx.moveTo(ox, oy - 6); ctx.lineTo(ox, oy + 6); ctx.stroke();
    return { png: await pngOf(c), zoom };
  }

  // ------------------------------------------------------------------------------------------------------------
  // Palette and color conversion (same rules as the editor and s2extract)
  function usable(pal, i) { return i !== 0 && !(pal[i * 3] === 255 && pal[i * 3 + 1] === 0 && pal[i * 3 + 2] === 143); }
  const isPlayerIdx = i => i >= PLAYER_FIRST && i < PLAYER_FIRST + PLAYER_COUNT;
  const palColor = (pal, i) => [pal[i * 3], pal[i * 3 + 1], pal[i * 3 + 2], 255];

  function nearestIdx(pal, type, r, g, b, cache) {
    const k = (r << 16) | (g << 8) | b;
    let idx = cache.get(k);
    if (idx !== undefined) return idx;
    let best = 1e9;
    idx = 1;
    for (let i = 1; i < 256; i++) {
      if (!usable(pal, i) || isPlayerIdx(i)) continue; // player shades only on request (playerHue)
      const dr = pal[i * 3] - r, dg = pal[i * 3 + 1] - g, db = pal[i * 3 + 2] - b;
      const d = 0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db;
      if (d < best) { best = d; idx = i; }
    }
    cache.set(k, idx);
    return idx;
  }

  function hueOf(r, g, b) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    if (!d) return { h: 0, s: 0, v: mx / 255 };
    let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
    return { h, s: d / mx, v: mx / 255 };
  }

  /**
   * Snaps RGBA pixels to colors the item can hold. Pixels already equal to a player shade stay player colors.
   * playerHue (degrees): pixels of that hue become player colors (shade from brightness).
   */
  function quantize(rgba, pal, type, playerHue) {
    const out = new Uint8ClampedArray(rgba.length), cache = new Map();
    const playerKeys = new Map();
    if (type === 'bitmap_player') for (let i = 0; i < PLAYER_COUNT; i++) playerKeys.set((pal[(PLAYER_FIRST + i) * 3] << 16) | (pal[(PLAYER_FIRST + i) * 3 + 1] << 8) | pal[(PLAYER_FIRST + i) * 3 + 2], PLAYER_FIRST + i);
    // Pixels of the player hue become player colors (4 shades, lightest = index 128)
    const playerV = new Float32Array(rgba.length / 4).fill(-1);
    if (type === 'bitmap_player' && playerHue !== null && playerHue !== undefined) {
      for (let i = 0; i < rgba.length; i += 4) {
        if (rgba[i + 3] < 128 || playerKeys.has((rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2])) continue;
        const hsv = hueOf(rgba[i], rgba[i + 1], rgba[i + 2]);
        const dh = Math.min(Math.abs(hsv.h - playerHue), 360 - Math.abs(hsv.h - playerHue));
        if (dh <= 25 && hsv.s >= 0.35 && hsv.v >= 0.15) playerV[i / 4] = hsv.v;
      }
    }
    // The dominant brightness (median) gets the normal player shade (129); lighter and darker parts the neighbours
    const vs = Array.from(playerV).filter(v => v >= 0).sort((x, y) => x - y);
    const med = vs.length ? vs[vs.length >> 1] : 1;
    const shadeOf = v => v >= med * 1.15 ? 0 : v >= med * 0.85 ? 1 : v >= med * 0.6 ? 2 : 3;
    for (let i = 0; i < rgba.length; i += 4) {
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], a = rgba[i + 3];
      let c;
      if (a < 128) c = [0, 0, 0, 0];
      else if (type === 'bitmap_shadow') c = SHADOW;
      else {
        let idx = playerKeys.get((r << 16) | (g << 8) | b);
        if (idx === undefined && playerV[i / 4] >= 0) idx = PLAYER_FIRST + shadeOf(playerV[i / 4]);
        if (idx === undefined) idx = nearestIdx(pal, type, r, g, b, cache);
        c = palColor(pal, idx);
      }
      out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = c[3];
    }
    return out;
  }

  const HUES = { rouge: 0, orange: 30, jaune: 55, vert: 120, cyan: 180, bleu: 220, violet: 275, rose: 320, magenta: 300 };
  function parseHue(v) {
    if (v === undefined || v === null || v === '' || v === 'aucune' || v === 'non') return null;
    if (typeof v === 'number') return ((v % 360) + 360) % 360;
    const s = String(v).trim().toLowerCase();
    if (s in HUES) return HUES[s];
    if (/^#?[0-9a-f]{6}$/.test(s)) { const n = parseInt(s.replace('#', ''), 16); return hueOf(n >> 16, (n >> 8) & 255, n & 255).h; }
    if (/^-?\d+(\.\d+)?$/.test(s)) return ((+s % 360) + 360) % 360;
    throw new Error('couleur_joueur inconnue : « ' + v + ' » (ex. bleu, rouge, 220, #2060ff, aucune)');
  }

  // ------------------------------------------------------------------------------------------------------------
  // Fitting an outside image (generated, imported) to a sprite: background removal, crop, scale, anchor
  function parseColor(s) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(s).trim());
    if (!m) throw new Error('couleur invalide : « ' + s + ' » (format #rrggbb)');
    const n = parseInt(m[1], 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  }

  /** Makes the background transparent: flood fill from the borders over colors close to the key color */
  function removeBackground(data, w, h, mode) {
    if (mode === 'aucun' || mode === 'none') return;
    let key;
    if (!mode || mode === 'auto') {
      // Most common border color (ignoring already transparent pixels)
      const counts = new Map();
      const add = i => { if (data[i + 3] < 128) return; const k = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3); counts.set(k, (counts.get(k) || 0) + 1); };
      for (let x = 0; x < w; x++) { add(x * 4); add(((h - 1) * w + x) * 4); }
      for (let y = 0; y < h; y++) { add(y * w * 4); add((y * w + w - 1) * 4); }
      if (!counts.size) return;
      const k = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0][0];
      key = [((k >> 10) & 31) * 8 + 4, ((k >> 5) & 31) * 8 + 4, (k & 31) * 8 + 4];
    } else key = parseColor(mode);
    const tol = 60 * 60;
    const near = i => { const dr = data[i] - key[0], dg = data[i + 1] - key[1], db = data[i + 2] - key[2]; return data[i + 3] < 128 || dr * dr + dg * dg + db * db <= tol; };
    const seen = new Uint8Array(w * h), stack = [];
    for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
    for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
    while (stack.length) {
      const p = stack.pop();
      if (seen[p]) continue;
      seen[p] = 1;
      if (!near(p * 4)) continue;
      data[p * 4 + 3] = 0;
      const x = p % w, y = (p - x) / w;
      if (x > 0) stack.push(p - 1);
      if (x < w - 1) stack.push(p + 1);
      if (y > 0) stack.push(p - w);
      if (y < h - 1) stack.push(p + w);
    }
  }

  function bbox(data, w, h) {
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3] >= 128) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  /** Scales a canvas region down in halving steps (better quality than one big step) */
  function scaled(src, sx, sy, sw, sh, dw, dh, smooth) {
    let cur = canvasOf(sw, sh);
    cur.getContext('2d').drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh);
    let cw = sw, ch = sh;
    while (smooth && cw / 2 >= dw && ch / 2 >= dh) {
      const nw = Math.max(dw, Math.floor(cw / 2)), nh = Math.max(dh, Math.floor(ch / 2));
      const next = canvasOf(nw, nh), ctx = next.getContext('2d');
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(cur, 0, 0, cw, ch, 0, 0, nw, nh);
      cur = next; cw = nw; ch = nh;
    }
    const out = canvasOf(dw, dh), ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = smooth; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, cw, ch, 0, 0, dw, dh);
    return out;
  }

  /**
   * Fits an outside image to the target sprite. opts: {fond, ajustement: contenir|etirer|taille_reelle, ancrage: bas|centre,
   * largeur, hauteur, nx, ny, marge}. Returns {w, h, nx, ny, rgba} (not yet snapped to the palette).
   */
  async function fitImage(bytes, target, opts) {
    const bmp = await createImageBitmap(new Blob([bytes]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    if (bmp.width > 4096 || bmp.height > 4096) throw new Error('image trop grande (4096 × 4096 maximum)');
    const src = canvasOf(bmp.width, bmp.height), sctx = src.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(bmp, 0, 0);
    const id = sctx.getImageData(0, 0, bmp.width, bmp.height);
    removeBackground(id.data, bmp.width, bmp.height, opts.fond);
    sctx.putImageData(id, 0, 0);
    const box = bbox(id.data, bmp.width, bmp.height);
    if (!box) throw new Error('l\'image est vide après suppression du fond (essayez fond = "aucun" ou une autre couleur)');
    const W = Math.max(1, Math.min(2048, opts.largeur | 0 || target.w)), H = Math.max(1, Math.min(2048, opts.hauteur | 0 || target.h));
    const mode = opts.ajustement || 'contenir';
    const margin = Math.max(0, opts.marge | 0);
    let dw, dh;
    if (mode === 'etirer') { dw = W - 2 * margin; dh = H - 2 * margin; }
    else if (mode === 'taille_reelle') { dw = box.w; dh = box.h; }
    else {
      const k = Math.min((W - 2 * margin) / box.w, (H - 2 * margin) / box.h);
      dw = Math.max(1, Math.round(box.w * k)); dh = Math.max(1, Math.round(box.h * k));
    }
    const small = scaled(src, box.x, box.y, box.w, box.h, dw, dh, dw < box.w || dh < box.h);
    const out = canvasOf(W, H), octx = out.getContext('2d', { willReadFrequently: true });
    const x = Math.round((W - dw) / 2);
    const y = (opts.ancrage || 'bas') === 'bas' ? H - margin - dh : Math.round((H - dh) / 2);
    octx.drawImage(small, x, y);
    const rgba = octx.getImageData(0, 0, W, H).data;
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = rgba[i] >= 128 ? 255 : 0;
    const keepOrigin = W === target.w && H === target.h;
    return {
      w: W, h: H, rgba,
      nx: opts.nx !== undefined && opts.nx !== null ? opts.nx | 0 : keepOrigin ? target.nx : Math.round(W / 2),
      ny: opts.ny !== undefined && opts.ny !== null ? opts.ny | 0 : keepOrigin ? target.ny : H - 1 - margin,
    };
  }

  // ------------------------------------------------------------------------------------------------------------
  // Commands
  async function resolve(args) {
    const a = app();
    const entry = a.findEntry(args.fichier);
    const info = await a.infoOf(entry);
    return { a, entry, info };
  }
  async function resolveAsset(args) {
    const r = await resolve(args);
    if (args.image === undefined || args.image === null || args.image === '') throw new Error('paramètre « image » manquant (identifiant donné par lister_images, ex. "42" ou "0/42")');
    const { rel, asset } = r.a.assetOf(r.entry, r.info, args.image);
    return Object.assign(r, { rel, asset, meta: asset.meta });
  }

  function describe(entry, asset, img) {
    const m = asset.meta;
    return entry.path + ' image ' + asset.item + ' — ' + typeName(m.type) + ', ' + img.w + '×' + img.h + ' px, origine (nx, ny) = (' + img.nx + ', ' + img.ny + ')'
      + (img.edited ? ' — MODIFIÉE (original ' + m.width + '×' + m.height + ', origine ' + m.nx + ', ' + m.ny + ')' : '');
  }

  async function saveAndShow(r, img, verb) {
    const changed = await r.a.saveEdit(r.entry, r.info, r.rel, img);
    activity(verb + ' ' + r.entry.path + ' image ' + r.asset.item);
    const view = await viewPng(img, 384);
    return {
      text: (changed ? 'Enregistré. ' : 'Identique à l\'original : modification supprimée. ') + describe(r.entry, r.asset, Object.assign({ edited: changed }, img))
        + '\nAperçu ci-joint (zoom ×' + view.zoom + ', croix rouge = point d\'origine). L\'utilisateur peut retoucher dans l\'éditeur de la page.',
      images: [b64(view.png)],
    };
  }

  const commands = {
    async etat() {
      const a = window.S2App;
      if (!a || !a.ready) return { text: 'Page ouverte, module WebAssembly en cours de chargement.' };
      const counts = {};
      for (const e of a.entries) counts[e.category] = (counts[e.category] || 0) + 1;
      return {
        text: a.entries.length
          ? 'Page connectée. ' + a.entries.length + ' fichiers du jeu chargés (' + a.categories.filter(c => counts[c.id]).map(c => c.name + ' ' + counts[c.id]).join(', ') + '). Palette : ' + a.paletteName + '. Images modifiées : ' + a.edits().length + '.'
          : 'Page connectée, mais aucun fichier du jeu chargé : demandez à l\'utilisateur de choisir le dossier de Settlers II dans la page.',
      };
    },

    async lister_fichiers(args) {
      const a = app();
      const cat = args.categorie ? String(args.categorie).toLowerCase() : '';
      const lines = [];
      for (const c of a.categories) {
        if (cat && !(c.id === cat || c.name.toLowerCase().includes(cat))) continue;
        const list = a.entries.filter(e => e.category === c.id);
        if (!list.length) continue;
        lines.push('## ' + c.name + ' (' + c.id + ')');
        for (const e of list) lines.push('- ' + e.path + (e.label ? ' — ' + e.label : ''));
      }
      return { text: lines.length ? lines.join('\n') : 'Aucun fichier dans cette catégorie.' };
    },

    async lister_images(args) {
      const r = await resolve(args);
      const all = Array.from(r.info.assets.entries());
      const start = Math.max(0, args.debut | 0), count = Math.max(1, Math.min(500, args.nombre | 0 || 200));
      const edits = new Set(r.a.edits().filter(x => x.source.toUpperCase() === r.entry.path.toUpperCase()).map(x => x.item));
      const lines = all.slice(start, start + count).map(([rel, a]) => {
        const m = a.meta;
        return a.item + '\t' + m.width + '×' + m.height + '\tnx ' + m.nx + ' ny ' + m.ny + '\t' + typeName(m.type) + (m.name ? '\t« ' + m.name + ' »' : '') + (edits.has(a.item) ? '\tMODIFIÉE' : '');
      });
      r.a.show(r.entry);
      return {
        text: r.entry.path + (r.entry.label ? ' (' + r.entry.label + ')' : '') + ' : ' + all.length + ' images modifiables'
          + (all.length > start + count ? ', affichées ' + (start + 1) + ' à ' + (start + lines.length) + ' (paramètres debut / nombre pour la suite)' : '')
          + '.\nidentifiant\ttaille\torigine\ttype\n' + lines.join('\n'),
      };
    },

    async voir_image(args) {
      const r = await resolveAsset(args);
      const img = await r.a.imageOf(r.entry, r.info, r.rel, !!args.original);
      const view = await viewPng(img, args.taille_max | 0 || 384);
      return { text: describe(r.entry, r.asset, img) + '\nZoom ×' + view.zoom + ', croix rouge = point d\'origine.', images: [b64(view.png)] };
    },

    async planche_images(args) {
      const r = await resolve(args);
      const all = Array.from(r.info.assets.entries());
      const start = Math.max(0, args.debut | 0), count = Math.max(1, Math.min(100, args.nombre | 0 || 48));
      const list = all.slice(start, start + count);
      if (!list.length) throw new Error('aucune image à partir de ' + start + ' (le fichier en a ' + all.length + ')');
      const cell = 112, label = 16, cols = Math.min(8, list.length), rows = Math.ceil(list.length / cols);
      const c = canvasOf(cols * cell, rows * (cell + label)), ctx = c.getContext('2d');
      ctx.fillStyle = '#1a150f'; ctx.fillRect(0, 0, c.width, c.height);
      for (let k = 0; k < list.length; k++) {
        const [rel, a] = list[k];
        const img = await r.a.imageOf(r.entry, r.info, rel);
        const x = (k % cols) * cell, y = Math.floor(k / cols) * (cell + label);
        checker(ctx, x + 2, y + 2, cell - 4, cell - 4, 8);
        const zoom = Math.max(1, Math.min(8, Math.floor((cell - 8) / Math.max(img.w, img.h))));
        if (img.w * zoom <= cell - 4 && img.h * zoom <= cell - 4) drawRgba(ctx, img, x + Math.round((cell - img.w * zoom) / 2), y + Math.round((cell - img.h * zoom) / 2), zoom);
        else { // larger than the cell: scale down
          const k2 = (cell - 8) / Math.max(img.w, img.h), t = canvasOf(img.w, img.h);
          t.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.rgba), img.w, img.h), 0, 0);
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(t, x + (cell - img.w * k2) / 2, y + (cell - img.h * k2) / 2, img.w * k2, img.h * k2);
        }
        ctx.fillStyle = img.edited ? '#7fb6ff' : '#efe6d4';
        ctx.font = '12px sans-serif'; ctx.textAlign = 'center';
        ctx.fillText(a.item + ' (' + img.w + '×' + img.h + ')' + (img.edited ? ' *' : ''), x + cell / 2, y + cell + 12);
      }
      r.a.show(r.entry);
      return {
        text: r.entry.path + ' : images ' + list[0][1].item + ' à ' + list[list.length - 1][1].item + ' (' + list.length + ' sur ' + all.length + '). Sous chaque image : identifiant (taille), * = modifiée.',
        images: [b64(await pngOf(c))],
      };
    },

    async palette_image(args) {
      const r = await resolveAsset(args);
      const pal = await r.a.paletteOf(r.info, r.rel);
      const type = r.meta.type;
      const lines = [];
      if (type === 'bitmap_shadow') return { text: 'Image d\'ombre : seule la forme compte. Couleurs possibles : « transparent » et « ombre ».' };
      if (type === 'bitmap_player') lines.push('Couleur du joueur (remplacée par la couleur de chaque joueur en partie) : joueur1 ' + hex(palColor(pal, 128)) + ', joueur2 ' + hex(palColor(pal, 129)) + ', joueur3 ' + hex(palColor(pal, 130)) + ', joueur4 ' + hex(palColor(pal, 131)) + ' (du plus clair au plus foncé).');
      const cols = [];
      for (let i = 1; i < 256; i++) if (usable(pal, i) && !isPlayerIdx(i)) cols.push(i + '=' + hex(palColor(pal, i)));
      lines.push('Transparent : « transparent ». Couleurs de la palette (index=couleur) :');
      for (let i = 0; i < cols.length; i += 12) lines.push(cols.slice(i, i + 12).join(' '));
      return { text: lines.join('\n') };
    },

    async dessiner_image(args) {
      const r = await resolveAsset(args);
      const pal = await r.a.paletteOf(r.info, r.rel);
      const type = r.meta.type;
      const rows = Array.isArray(args.lignes) ? args.lignes.map(String) : null;
      if (!rows || !rows.length) throw new Error('« lignes » doit être une liste de chaînes (une par ligne de pixels)');
      const legend = new Map();
      for (const raw of args.legende || []) {
        const m = /^(.)\s*=\s*(.+)$/u.exec(String(raw));
        if (!m) throw new Error('légende invalide : « ' + raw + ' » (format « a=37 », « b=#ff8800 », « .=transparent », « P=joueur2 »)');
        const v = m[2].trim().toLowerCase();
        let c;
        if (v === 'transparent') c = [0, 0, 0, 0];
        else if (v === 'ombre') c = SHADOW;
        else if (/^joueur[1-4]$/.test(v)) {
          if (type !== 'bitmap_player') throw new Error('cette image n\'a pas de couleur du joueur (type : ' + typeName(type) + ')');
          c = palColor(pal, PLAYER_FIRST + (+v.slice(6)) - 1);
        } else if (/^\d+$/.test(v)) {
          const i = +v;
          if (i < 1 || i > 255 || !usable(pal, i)) throw new Error('index de palette invalide : ' + i);
          c = palColor(pal, i);
        } else { const rgb = parseColor(v); c = [rgb[0], rgb[1], rgb[2], 255]; }
        legend.set(m[1], c);
      }
      const keep = ' ';
      const overlay = args.x !== undefined || args.y !== undefined;
      let img;
      if (overlay) {
        img = await r.a.imageOf(r.entry, r.info, r.rel);
        img = { w: img.w, h: img.h, nx: img.nx, ny: img.ny, rgba: new Uint8ClampedArray(img.rgba) };
      } else {
        const w = Math.max(...rows.map(l => Array.from(l).length));
        if (w > 512 || rows.length > 512) throw new Error('dessin trop grand (512 × 512 maximum)');
        img = { w, h: rows.length, nx: r.meta.nx, ny: r.meta.ny, rgba: new Uint8ClampedArray(w * rows.length * 4) };
      }
      const ox = args.x | 0, oy = args.y | 0;
      rows.forEach((line, y) => Array.from(line).forEach((ch, x) => {
        if (overlay && ch === keep) return;
        const c = legend.get(ch);
        if (!c) throw new Error('caractère « ' + ch + ' » absent de la légende (ligne ' + (y + 1) + ')');
        const px = ox + x, py = oy + y;
        if (px < 0 || py < 0 || px >= img.w || py >= img.h) return;
        img.rgba.set(c, (py * img.w + px) * 4);
      }));
      if (args.nx !== undefined) img.nx = args.nx | 0;
      if (args.ny !== undefined) img.ny = args.ny | 0;
      img.rgba = quantize(img.rgba, pal, type, null);
      return saveAndShow(r, img, overlay ? 'Dessin sur' : 'Dessin de');
    },

    /** args.donnees: base64 of the image (read by the server from a file, or generated) */
    async importer_image(args) {
      const r = await resolveAsset(args);
      const pal = await r.a.paletteOf(r.info, r.rel);
      const cur = await r.a.imageOf(r.entry, r.info, r.rel, true);
      const fitted = await fitImage(unb64(args.donnees), cur, args);
      fitted.rgba = quantize(fitted.rgba, pal, r.meta.type, r.meta.type === 'bitmap_player' ? parseHue(args.couleur_joueur) : null);
      return saveAndShow(r, fitted, args.verbe || 'Import dans');
    },

    /** Reference picture for an image generator: the current image enlarged on a flat background */
    async reference(args) {
      const r = await resolveAsset(args);
      const img = await r.a.imageOf(r.entry, r.info, r.rel, !!args.original);
      const zoom = Math.max(1, Math.floor(512 / Math.max(img.w, img.h)));
      const pad = 16, c = canvasOf(img.w * zoom + pad * 2, img.h * zoom + pad * 2), ctx = c.getContext('2d');
      ctx.fillStyle = args.fond || '#ff00ff'; ctx.fillRect(0, 0, c.width, c.height);
      drawRgba(ctx, img, pad, pad, zoom);
      return {
        text: describe(r.entry, r.asset, img), data: b64(await pngOf(c)),
        meta: { w: img.w, h: img.h, type: r.meta.type, label: r.entry.label || '', file: r.entry.path, category: r.a.catById(r.entry.category).name },
      };
    },

    async annuler_modification(args) {
      const r = await resolve(args);
      const id = r.a.assetOf(r.entry, r.info, args.image).asset.item;
      const had = await r.a.removeEdit(r.entry, id);
      if (had) activity('Retour à l\'original : ' + r.entry.path + ' image ' + id);
      return { text: had ? 'Modification supprimée : ' + r.entry.path + ' image ' + id + ' revient à l\'original.' : 'Cette image n\'était pas modifiée.' };
    },

    async lister_modifications() {
      const a = app();
      const list = a.edits();
      if (!list.length) return { text: 'Aucune image modifiée.' };
      return { text: list.length + ' images modifiées :\n' + list.map(e => e.source + ' image ' + e.item + ' (' + e.w + '×' + e.h + ', origine ' + e.nx + ', ' + e.ny + ')').join('\n') };
    },

    async exporter_pour_le_jeu() {
      const a = app();
      if (!a.edits().length) throw new Error('aucune image modifiée à exporter');
      const pack = await a.buildGamePack();
      activity('Export pour le jeu : ' + pack.written + ' images');
      return { text: pack.log.join('\n'), files: pack.files.map(f => ({ path: f.path, data: b64(f.data) })), written: pack.written, missing: pack.missing, readme: a.gameReadme };
    },

    // ---- Sprite sheets (sheets.js)
    async exporter_planches(args) {
      const a = app();
      let list;
      if (args.fichier) list = [a.findEntry(args.fichier)];
      else if (args.categorie) {
        const q = String(args.categorie).toLowerCase();
        list = a.entries.filter(e => e.category === q || a.catById(e.category).name.toLowerCase().includes(q));
        if (!list.length) throw new Error('aucun fichier dans la catégorie « ' + args.categorie + ' »');
      } else list = a.entries.slice();
      const sheets = await S2Sheets.build(list, {
        perSheet: args.par_planche === undefined ? 64 : args.par_planche | 0, zoom: args.zoom | 0 || 2,
        background: args.fond || '#ff00ff', align: args.alignement || 'origine', group: args.regrouper || 'fichier',
      });
      if (!sheets.length) throw new Error('aucune image modifiable dans ces fichiers');
      activity('Planches : ' + sheets.length + ' (' + sheets.reduce((n, s) => n + s.count, 0) + ' images)');
      return { sheets: sheets.map(s => ({ name: s.name, count: s.count, width: s.width, height: s.height, png: b64(s.png), json: s.json })) };
    },

    /** One sheet sized for an image model (about 1024 px), from a range of images of a file */
    async planche_generation(args) {
      const a = app();
      const entry = a.findEntry(args.fichier);
      const sheets = await S2Sheets.build([entry], {
        perSheet: 0, range: { start: Math.max(0, args.debut | 0), count: Math.max(1, Math.min(64, args.nombre | 0 || 16)) },
        zoom: 0, maxSide: 1024, background: '#ff00ff', align: args.alignement || 'origine',
      });
      if (!sheets.length) throw new Error('aucune image modifiable dans ' + entry.path + ' à partir de ' + (args.debut | 0));
      const s = sheets[0];
      const types = Array.from(new Set(s.json.cells.map(c => c.t)));
      return { png: b64(s.png), json: s.json, count: s.count, meta: { file: entry.path, label: entry.label || '', category: a.catById(entry.category).name, types } };
    },

    async importer_planche(args) {
      const a = app();
      const json = typeof args.json === 'string' ? JSON.parse(args.json) : args.json;
      const r = await S2Sheets.importSheet(unb64(args.png), json, { couleur_joueur: args.couleur_joueur, fond: args.fond, decoupe: args.decoupe });
      activity((args.verbe || 'Import de planche') + ' : ' + r.changed + ' images modifiées');
      // Preview of the result: the same images, as they are now
      const items = [];
      for (const cell of json.cells.slice(0, 100)) {
        try {
          const entry = a.findEntry(cell.s), info = await a.infoOf(entry), { rel, asset } = a.assetOf(entry, info, cell.i);
          items.push({ entry, info, rel, asset, img: await a.imageOf(entry, info, rel) });
        } catch (e) { /* reported below */ }
      }
      const view = items.length ? await S2Sheets.draw(items, { zoom: 0, maxSide: 768, background: '#3a3125' }) : null;
      return {
        text: r.changed + ' images modifiées, ' + r.unchanged + ' inchangées' + (r.empty ? ', ' + r.empty + ' cases vides ignorées' : '')
          + (r.errors.length ? '\nErreurs : ' + r.errors.slice(0, 10).join(' ; ') : '') + (view ? '\nAperçu ci-joint : ces images telles qu\'elles sont maintenant dans l\'Atelier.' : ''),
        images: view ? [b64(view.png)] : [], changed: r.changed,
      };
    },

    /** Relief 3D (relief.js) on one image, or on all the images of a file */
    async effet_3d(args) {
      const r = await resolve(args);
      const params = {};
      for (const d of S2Relief.PARAMS) if (args[d.k] !== undefined && args[d.k] !== null) params[d.k] = +args[d.k];
      if (args.contour !== undefined) params.contour = !!args.contour;
      const targets = args.image !== undefined && args.image !== null && args.image !== ''
        ? [r.a.assetOf(r.entry, r.info, args.image)] : Array.from(r.info.assets.entries()).map(([rel, asset]) => ({ rel, asset }));
      const items = [];
      const skipped = {};
      const single = targets.length === 1 && args.image !== undefined && args.image !== null && args.image !== '';
      for (const { rel, asset } of targets) {
        const img = await r.a.imageOf(r.entry, r.info, rel, !args.depuis_modifications);
        // A single image is processed as asked; for a whole file, skip fonts and full images unless inclure_tout
        const why = S2Relief.skipReason(rel, asset.meta.type, img, single || args.inclure_tout ? { polices: true, pleines: true } : {});
        if (why) { skipped[why] = (skipped[why] || 0) + 1; continue; }
        const out = S2Relief.apply(img, await r.a.paletteOf(r.info, rel), asset.meta.type, params);
        await r.a.saveEdit(r.entry, r.info, rel, out, { quiet: true });
        items.push({ entry: r.entry, info: r.info, rel, asset, img: out });
      }
      await r.a.refresh();
      r.a.show(r.entry);
      activity('Relief 3D : ' + r.entry.path + ' (' + items.length + ' images)');
      const skippedText = Object.keys(skipped).length ? ' (inchangées : ' + Object.entries(skipped).map(([k, v]) => v + ' ' + k).join(', ') + ' ; inclure_tout=true pour les polices et images pleines)' : '';
      if (!items.length) return { text: 'Aucune image traitée' + skippedText + '.' };
      const view = items.length === 1 ? (await viewPng(items[0].img, 384)).png : (await S2Sheets.draw(items.slice(0, 48), { zoom: 0, maxSide: 768, background: '#3a3125' })).png;
      return {
        text: 'Relief 3D appliqué à ' + items.length + ' images de ' + r.entry.path + skippedText
          + '. Réglages : ' + JSON.stringify(Object.assign({}, S2Relief.DEFAULTS, params)) + '. Aperçu ci-joint' + (items.length > 48 ? ' (48 premières)' : '') + '.',
        images: [b64(view)],
      };
    },

    async ouvrir_dans_editeur(args) {
      const r = await resolveAsset(args);
      await r.a.openEditor(r.entry, r.rel);
      return { text: 'Éditeur ouvert dans la page sur ' + r.entry.path + ' image ' + r.asset.item + '.' };
    },
  };

  // ------------------------------------------------------------------------------------------------------------
  // Connection and activity panel
  function activity(text) {
    const box = $('ai-log');
    if (!box) return;
    const li = document.createElement('li');
    li.textContent = new Date().toLocaleTimeString() + ' — ' + text;
    box.prepend(li);
    while (box.children.length > 30) box.lastChild.remove();
  }
  function setState(ok, text) {
    const bar = $('ai-bar');
    if (!bar) return;
    bar.hidden = false;
    bar.classList.toggle('off', !ok);
    $('ai-state').textContent = text;
  }

  async function post(body) {
    await fetch('/bridge/result?token=' + encodeURIComponent(token), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }

  async function onCommand(msg) {
    const fn = commands[msg.cmd];
    try {
      if (!fn) throw new Error('commande inconnue : ' + msg.cmd);
      const result = await fn(msg.args || {});
      await post({ id: msg.id, ok: true, result });
    } catch (e) {
      await post({ id: msg.id, ok: false, error: (e && e.message) || String(e) });
    }
  }

  async function connect() {
    let hello;
    try {
      const res = await fetch('/bridge/hello', { cache: 'no-store' });
      if (!res.ok) return; // not served by the MCP server: nothing to do
      hello = await res.json();
    } catch (e) { return; }
    token = hello.token;
    setState(false, 'IA (MCP) : connexion…');
    const es = new EventSource('/bridge/events?token=' + encodeURIComponent(token));
    es.addEventListener('open', () => setState(true, 'IA connectée (serveur MCP ' + (hello.name || '') + ') — les actions de l\'assistant s\'affichent ici'));
    es.addEventListener('error', () => setState(false, 'IA (MCP) : serveur injoignable, nouvelle tentative…'));
    es.addEventListener('replaced', () => { es.close(); setState(false, 'IA (MCP) : une autre page a pris la connexion. Rechargez pour la reprendre.'); });
    es.addEventListener('command', ev => {
      const msg = JSON.parse(ev.data);
      if (msg.cmd !== 'etat' && msg.cmd !== 'reference') activity('Demande : ' + msg.cmd + (msg.args && msg.args.fichier ? ' ' + msg.args.fichier : '') + (msg.args && msg.args.image !== undefined ? ' image ' + msg.args.image : ''));
      onCommand(msg);
    });
  }

  window.S2Bridge = { commands, quantize, fitImage, parseHue };
  connect();
})();
