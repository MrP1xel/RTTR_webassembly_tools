// "Relief 3D": gives a sprite volume and light while keeping pixel art. A height map is built from the silhouette
// (rounded towards the edges) and from the brightness of the colours; normals give a directional light, hollows get
// ambient occlusion and bumps a small highlight; an optional isometric thickness (darker side faces, like voxels)
// and outline. The result is snapped to the game palette; player-colour pixels stay player colours (4 shades).
'use strict';
const S2Relief = (() => {
  const PLAYER_FIRST = 128, PLAYER_COUNT = 4;

  const DEFAULTS = {
    profondeur: 1, arrondi: 3, detail: 0.5, angle: 135, elevation: 40,
    intensite: 0.8, ambiance: 0.35, occlusion: 0.6, brillance: 0.25, epaisseur: 0, contour: false,
  };
  const PARAMS = [
    { k: 'profondeur', label: 'Profondeur', min: 0, max: 3, step: 0.1, help: 'Bombé du volume' },
    { k: 'arrondi', label: 'Arrondi des bords (px)', min: 1, max: 8, step: 1, help: 'Distance sur laquelle les bords s\'arrondissent' },
    { k: 'detail', label: 'Relief des détails', min: 0, max: 1.5, step: 0.05, help: 'Les couleurs claires ressortent, les sombres se creusent' },
    { k: 'angle', label: 'Direction de la lumière (°)', min: 0, max: 359, step: 5, help: '135 = haut gauche, comme dans le jeu' },
    { k: 'elevation', label: 'Hauteur de la lumière (°)', min: 10, max: 80, step: 5, help: 'Basse = ombres marquées' },
    { k: 'intensite', label: 'Intensité de l\'éclairage', min: 0, max: 1.5, step: 0.05 },
    { k: 'ambiance', label: 'Lumière ambiante', min: 0, max: 1, step: 0.05 },
    { k: 'occlusion', label: 'Ombre dans les creux', min: 0, max: 1.5, step: 0.05 },
    { k: 'brillance', label: 'Reflets', min: 0, max: 1, step: 0.05 },
    { k: 'epaisseur', label: 'Épaisseur isométrique (px)', min: 0, max: 4, step: 1, help: 'Faces latérales en bas à droite, façon voxel' },
  ];

  function usable(pal, i) { return i !== 0 && !(pal[i * 3] === 255 && pal[i * 3 + 1] === 0 && pal[i * 3 + 2] === 143); }

  /** Distance (in pixels, 8-neighbourhood) from each opaque pixel to the nearest transparent pixel or border */
  function distanceToEdge(mask, w, h, cap) {
    const d = new Float32Array(w * h).fill(Infinity);
    const queue = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) { d[i] = 0; continue; }
      const border = x === 0 || y === 0 || x === w - 1 || y === h - 1
        || !mask[i - 1] || !mask[i + 1] || !mask[i - w] || !mask[i + w];
      if (border) { d[i] = 1; queue.push(i); }
    }
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q], x = i % w, y = (i - x) / w;
      if (d[i] >= cap) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if ((!dx && !dy) || xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        const nd = d[i] + (dx && dy ? 1.414 : 1);
        if (mask[j] && nd < d[j]) { d[j] = nd; queue.push(j); }
      }
    }
    return d;
  }

  /**
   * Applies the effect. img: {w, h, nx, ny, rgba}; pal: Uint8Array(768); type: item type. Returns a new image
   * (larger by the thickness, same origin).
   */
  function apply(img, pal, type, params) {
    const p = Object.assign({}, DEFAULTS, params || {});
    if (type === 'bitmap_shadow') return img; // shadows only carry a shape
    const { w, h, rgba } = img;
    const n = w * h;
    const mask = new Uint8Array(n);
    const player = new Int8Array(n).fill(-1);
    const playerRgb = new Map();
    if (type === 'bitmap_player') for (let s = 0; s < PLAYER_COUNT; s++) playerRgb.set((pal[(PLAYER_FIRST + s) * 3] << 16) | (pal[(PLAYER_FIRST + s) * 3 + 1] << 8) | pal[(PLAYER_FIRST + s) * 3 + 2], s);
    for (let i = 0; i < n; i++) {
      if (rgba[i * 4 + 3] < 128) continue;
      mask[i] = 1;
      const s = playerRgb.get((rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2]);
      if (s !== undefined) player[i] = s;
    }

    // Height: rounded silhouette + brightness of the colours
    const R = Math.max(1, p.arrondi);
    const dist = distanceToEdge(mask, w, h, R);
    const height = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (!mask[i]) continue;
      const t = Math.min(dist[i], R) / R;
      const shape = Math.sqrt(1 - (1 - t) * (1 - t));
      const lum = (0.3 * rgba[i * 4] + 0.59 * rgba[i * 4 + 1] + 0.11 * rgba[i * 4 + 2]) / 255;
      height[i] = shape * p.profondeur * R * 0.6 + (lum - 0.5) * p.detail * 2;
    }
    const H = (x, y) => (x < 0 || y < 0 || x >= w || y >= h || !mask[y * w + x]) ? 0 : height[y * w + x];

    // Light: direction in screen space (angle from the right, counter-clockwise; 135 = top left) and elevation
    const az = p.angle * Math.PI / 180, el = p.elevation * Math.PI / 180;
    const L = [Math.cos(az) * Math.cos(el), -Math.sin(az) * Math.cos(el), Math.sin(el)];
    const Hv = [L[0], L[1], L[2] + 1];
    const hn = Math.hypot(...Hv); Hv[0] /= hn; Hv[1] /= hn; Hv[2] /= hn;
    const flat = p.ambiance + (1 - p.ambiance) * L[2]; // brightness of a flat surface: kept as the reference

    const face = new Float32Array(n * 3);
    const factor = new Float32Array(n);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      // Normal from the height gradient
      let gx = (H(x - 1, y) - H(x + 1, y)) / 2, gy = (H(x, y - 1) - H(x, y + 1)) / 2;
      const len = Math.hypot(gx, gy, 1);
      const N = [gx / len, gy / len, 1 / len];
      const diffuse = Math.max(0, N[0] * L[0] + N[1] * L[1] + N[2] * L[2]);
      let f = (p.ambiance + (1 - p.ambiance) * diffuse) / flat;
      f = 1 + (f - 1) * p.intensite;
      // Ambient occlusion: lower than the average of its neighbourhood
      let sum = 0, cnt = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { sum += H(x + dx, y + dy); cnt++; }
      const hollow = Math.max(0, sum / cnt - height[i]);
      f *= 1 - Math.min(0.6, hollow * p.occlusion * 0.5);
      const spec = Math.pow(Math.max(0, N[0] * Hv[0] + N[1] * Hv[1] + N[2] * Hv[2]), 24) * p.brillance;
      factor[i] = f;
      for (let c = 0; c < 3; c++) face[i * 3 + c] = Math.min(255, rgba[i * 4 + c] * f + 255 * spec * 0.6);
    }

    // Output: thickness towards the bottom right (side faces darker), then the lit face on top
    const T = Math.max(0, Math.min(4, p.epaisseur | 0)), pad = p.contour ? 1 : 0;
    const W = w + T + pad * 2, Hh = h + T + pad * 2;
    const out = new Uint8ClampedArray(W * Hh * 4);
    const outPlayer = new Int8Array(W * Hh).fill(-1);
    const put = (x, y, r, g, b, pl) => { const o = (y * W + x) * 4; out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = 255; outPlayer[y * W + x] = pl; };
    for (let t = T; t >= 1; t--) {
      const dark = 0.42 + 0.12 * (T - t) / Math.max(1, T);
      for (let i = 0; i < n; i++) {
        if (!mask[i]) continue;
        const x = i % w, y = (i - x) / w;
        put(x + t + pad, y + t + pad, rgba[i * 4] * dark, rgba[i * 4 + 1] * dark, rgba[i * 4 + 2] * dark, player[i] >= 0 ? Math.min(3, player[i] + 2) : -1);
      }
    }
    for (let i = 0; i < n; i++) {
      if (!mask[i]) continue;
      const x = i % w, y = (i - x) / w;
      // Player colour: the light picks a lighter or darker player shade instead of an RGB colour
      const pl = player[i] >= 0 ? Math.max(0, Math.min(3, Math.round(player[i] + (1 - factor[i]) * 3))) : -1;
      put(x + pad, y + pad, face[i * 3], face[i * 3 + 1], face[i * 3 + 2], pl);
    }
    if (pad) { // dark outline around the volume
      const solid = Uint8Array.from({ length: W * Hh }, (_, j) => out[j * 4 + 3]);
      let darkest = 1, best = 1e9;
      for (let i = 1; i < 256; i++) if (usable(pal, i) && !(i >= PLAYER_FIRST && i < PLAYER_FIRST + PLAYER_COUNT)) { const v = pal[i * 3] + pal[i * 3 + 1] + pal[i * 3 + 2]; if (v < best) { best = v; darkest = i; } }
      for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
        const j = y * W + x;
        if (solid[j]) continue;
        if ((x > 0 && solid[j - 1]) || (x < W - 1 && solid[j + 1]) || (y > 0 && solid[j - W]) || (y < Hh - 1 && solid[j + W]))
          put(x, y, pal[darkest * 3], pal[darkest * 3 + 1], pal[darkest * 3 + 2], -1);
      }
    }
    // Player pixels get their exact player colour, the rest is snapped to the palette
    for (let j = 0; j < W * Hh; j++) if (outPlayer[j] >= 0) { const s = PLAYER_FIRST + outPlayer[j]; out[j * 4] = pal[s * 3]; out[j * 4 + 1] = pal[s * 3 + 1]; out[j * 4 + 2] = pal[s * 3 + 2]; }
    const snapped = window.S2Bridge.quantize(out, pal, type, null);
    return { w: W, h: Hh, nx: img.nx + pad, ny: img.ny + pad, rgba: snapped };
  }

  /** Builds the settings form in a container; onChange(params) is called on every change */
  function form(container, params, onChange) {
    container.textContent = '';
    const values = Object.assign({}, DEFAULTS, params || {});
    for (const d of PARAMS) {
      const row = document.createElement('label');
      row.className = 'relief-row';
      row.title = d.help || '';
      const name = document.createElement('span'); name.textContent = d.label;
      const input = document.createElement('input');
      input.type = 'range'; input.min = d.min; input.max = d.max; input.step = d.step; input.value = values[d.k];
      const val = document.createElement('output'); val.textContent = values[d.k];
      input.addEventListener('input', () => { values[d.k] = +input.value; val.textContent = input.value; onChange(Object.assign({}, values)); });
      row.append(name, input, val);
      container.appendChild(row);
    }
    const row = document.createElement('label');
    row.className = 'relief-row relief-check';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!values.contour;
    cb.addEventListener('change', () => { values.contour = cb.checked; onChange(Object.assign({}, values)); });
    const name = document.createElement('span'); name.textContent = 'Contour sombre';
    row.append(cb, name);
    container.appendChild(row);
    const reset = document.createElement('button');
    reset.type = 'button'; reset.className = 'mini'; reset.textContent = 'Réglages par défaut';
    reset.addEventListener('click', () => { form(container, DEFAULTS, onChange); onChange(Object.assign({}, DEFAULTS)); });
    container.appendChild(reset);
    return values;
  }

  /**
   * Images the effect is not meant for, skipped in batches unless asked: shadows (shape only), font glyphs (a
   * thickness or outline would change the text spacing) and images without transparency (screens, textures:
   * one big block). Returns the reason, or '' when the image suits the effect.
   */
  function skipReason(rel, type, img, opts) {
    opts = opts || {};
    if (type === 'bitmap_shadow') return 'ombre';
    if (!opts.polices && /\.font\//.test(rel)) return 'police';
    if (!opts.pleines) {
      let transparent = false;
      for (let i = 3; i < img.rgba.length; i += 4) if (img.rgba[i] < 128) { transparent = true; break; }
      if (!transparent) return 'image pleine';
    }
    return '';
  }

  return { DEFAULTS, PARAMS, apply, form, skipReason };
})();
