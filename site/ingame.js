// "Aperçu en jeu": an image as the game draws it, original and modified side by side, on a terrain, with the colour
// of a player (RTTR multiplies the grey of the player pixels by the player colour), its shadow (black at 25 %, like
// COLOR_SHADOW in RTTR), at real size or enlarged, and optionally animated over the following images of the file.
//
//   S2InGame.open({entry, info, rel, current: img|null, transform: (img, rel, type, pal) => img | null})
//     current: modified version of this image (editor state); transform: computes the modified version of every
//     frame (relief preview). Without them, the modified version is the saved edit.
'use strict';
const S2InGame = (() => {
  const $ = id => document.getElementById(id);
  // RTTR: PLAYER_COLORS (s25util/colors.h) and the grey levels of the player palette (assets/base/colors.act)
  const PLAYER_COLORS = [['Bleu', 0x0079DB], ['Jaune', 0xCBCB00], ['Rouge', 0xD70000], ['Violet', 0x9A75BE], ['Noir', 0x4D4D4D], ['Vert', 0x41C371], ['Blanc', 0xFFFFFF]];
  const PLAYER_GREY = [255, 232, 184, 156];
  const SHADOW_ALPHA = 0x40;
  const TERRAINS = {
    herbe: { name: 'Prairie', colors: ['#4a7a2a', '#3f6b25', '#5b8c33', '#355e20', '#668f3a'] },
    steppe: { name: 'Steppe', colors: ['#8c8a3c', '#7a7834', '#9e9a48', '#6d6a2e', '#a8a352'] },
    desert: { name: 'Désert', colors: ['#c8a96a', '#b8975a', '#d6b97c', '#a8864d', '#cfb070'] },
    neige: { name: 'Neige', colors: ['#e8eef2', '#d4dde4', '#f5f8fa', '#c2ccd5', '#dde5ea'] },
    lave: { name: 'Terre sombre', colors: ['#5a4632', '#4c3b2a', '#6a543c', '#3f3022', '#735c43'] },
    gris: { name: 'Gris uni', colors: ['#6b6b6b'] },
  };

  let ctxt = null, timer = null, frame = 0;
  const settings = { terrain: 'herbe', player: 0, zoom: 2, shadow: true, animate: false, frames: 8, fps: 8 };

  // ------------------------------------------------------------------------------------------------------------
  // Drawing
  function terrain(ctx, W, H, kind) {
    const cols = (TERRAINS[kind] || TERRAINS.herbe).colors;
    let s = 12345;
    const rnd = () => (s = s * 16807 % 2147483647) / 2147483647;
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) { // 2x2 clumps: looks like pixel-art ground
      ctx.fillStyle = cols[Math.floor(rnd() * cols.length) % cols.length];
      ctx.fillRect(x, y, 2, 2);
    }
  }

  /** RGBA as drawn by the game: player pixels recoloured, shadows translucent black */
  function gameRgba(img, pal, type, playerColor) {
    const out = new Uint8ClampedArray(img.rgba);
    if (type === 'bitmap_shadow') {
      for (let i = 0; i < out.length; i += 4) if (out[i + 3] >= 64) { out[i] = out[i + 1] = out[i + 2] = 0; out[i + 3] = SHADOW_ALPHA; } else out[i + 3] = 0;
      return out;
    }
    if (type === 'bitmap_player' && pal) {
      const shade = new Map();
      for (let s = 0; s < 4; s++) shade.set((pal[(128 + s) * 3] << 16) | (pal[(128 + s) * 3 + 1] << 8) | pal[(128 + s) * 3 + 2], s);
      const pr = playerColor >> 16, pg = (playerColor >> 8) & 255, pb = playerColor & 255;
      for (let i = 0; i < out.length; i += 4) {
        if (out[i + 3] < 128) continue;
        const s = shade.get((out[i] << 16) | (out[i + 1] << 8) | out[i + 2]);
        if (s === undefined) continue;
        const g = PLAYER_GREY[s] / 255;
        out[i] = pr * g; out[i + 1] = pg * g; out[i + 2] = pb * g;
      }
    }
    return out;
  }

  function blit(ctx, img, rgba, x, y) {
    const c = document.createElement('canvas');
    c.width = img.w; c.height = img.h;
    c.getContext('2d').putImageData(new ImageData(rgba, img.w, img.h), 0, 0);
    ctx.drawImage(c, x, y);
  }

  /** frames: [{img, type, pal, shadow: {img, pal} | null}] -> draws the current frame on a canvas */
  function drawScene(canvas, frames, size) {
    const W = size.W, H = size.H, z = settings.zoom;
    const small = document.createElement('canvas');
    small.width = W; small.height = H;
    const ctx = small.getContext('2d');
    terrain(ctx, W, H, settings.terrain);
    const f = frames[frame % frames.length];
    const gx = size.gx, gy = size.gy; // ground point: where the origin (nx, ny) of the sprite goes
    const pc = PLAYER_COLORS[settings.player][1];
    if (f) {
      if (settings.shadow && f.shadow) blit(ctx, f.shadow.img, gameRgba(f.shadow.img, f.shadow.pal, 'bitmap_shadow', pc), gx - f.shadow.img.nx, gy - f.shadow.img.ny);
      blit(ctx, f.img, gameRgba(f.img, f.pal, f.type, pc), gx - f.img.nx, gy - f.img.ny);
    }
    canvas.width = W * z; canvas.height = H * z;
    const out = canvas.getContext('2d');
    out.imageSmoothingEnabled = false;
    out.drawImage(small, 0, 0, W * z, H * z);
  }

  // ------------------------------------------------------------------------------------------------------------
  // Data
  async function loadFrames() {
    const a = window.S2App, { entry, info, rel, current, transform } = ctxt;
    const list = Array.from(info.assets.entries());
    const at = Math.max(0, list.findIndex(([r]) => r === rel));
    const n = settings.animate ? Math.max(1, Math.min(32, settings.frames)) : 1;
    // Frames: this image and the next ones of the same folder (BOB, font) that are not shadows
    const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    const picked = [];
    for (let k = at; k < list.length && picked.length < n; k++) {
      const [r, x] = list[k];
      if (x.meta.type === 'bitmap_shadow' && k !== at) continue;
      if ((r.includes('/') ? r.slice(0, r.lastIndexOf('/')) : '') !== dir) break;
      picked.push([r, x]);
    }
    const orig = [], mod = [];
    let anyModified = !!current || !!transform;
    for (const [r, x] of picked) {
      const pal = await a.paletteOf(info, r);
      // Shadow: the next image of the file, when it is a shadow (buildings, trees…)
      let shadowO = null, shadowM = null;
      const k = list.findIndex(([rr]) => rr === r);
      const next = list[k + 1];
      if (next && next[1].meta.type === 'bitmap_shadow' && x.meta.type !== 'bitmap_shadow') {
        shadowO = { img: await a.imageOf(entry, info, next[0], true), pal };
        shadowM = { img: await a.imageOf(entry, info, next[0], false), pal };
      }
      const o = await a.imageOf(entry, info, r, true);
      let m;
      if (r === rel && current) m = current;
      else if (transform) m = transform(await a.imageOf(entry, info, r, false), r, x.meta.type, pal);
      else { m = await a.imageOf(entry, info, r, false); if (m.edited) anyModified = true; }
      orig.push({ img: o, type: x.meta.type, pal, shadow: shadowO });
      mod.push({ img: m, type: x.meta.type, pal, shadow: shadowM });
    }
    // Scene size: room for every frame and its shadow around the ground point
    let L = 24, R = 24, T = 24, B = 16;
    for (const f of orig.concat(mod)) for (const im of [f.img, f.shadow && f.shadow.img].filter(Boolean)) {
      L = Math.max(L, im.nx + 8); R = Math.max(R, im.w - im.nx + 8); T = Math.max(T, im.ny + 8); B = Math.max(B, im.h - im.ny + 8);
    }
    const size = { W: Math.min(640, L + R), H: Math.min(480, T + B), gx: Math.min(L, 320), gy: Math.min(T, 240) };
    return { orig, mod, anyModified, size, count: picked.length };
  }

  let data = null;
  async function refresh() {
    data = await loadFrames();
    $('ig-mod-box').hidden = !data.anyModified;
    $('ig-note').textContent = data.anyModified ? '' : 'Cette image n\'est pas modifiée : seul l\'original est affiché.';
    $('ig-frames-info').textContent = settings.animate ? data.count + ' images' : '';
    frame = 0;
    draw();
    clearInterval(timer);
    if (settings.animate && data.count > 1) timer = setInterval(() => { frame++; draw(); }, 1000 / Math.max(1, settings.fps));
  }
  function draw() {
    if (!data) return;
    drawScene($('ig-orig'), data.orig, data.size);
    if (data.anyModified) drawScene($('ig-mod'), data.mod, data.size);
  }

  // ------------------------------------------------------------------------------------------------------------
  // Window
  let wired = false;
  function wire() {
    if (wired) return;
    wired = true;
    const t = $('ig-terrain');
    for (const [k, v] of Object.entries(TERRAINS)) { const o = document.createElement('option'); o.value = k; o.textContent = v.name; t.appendChild(o); }
    const p = $('ig-player');
    PLAYER_COLORS.forEach(([name], i) => { const o = document.createElement('option'); o.value = i; o.textContent = name; p.appendChild(o); });
    const bind = (id, key, conv, reload) => $(id).addEventListener('change', () => {
      settings[key] = conv($(id)); if (reload) refresh(); else draw();
    });
    bind('ig-terrain', 'terrain', e => e.value);
    bind('ig-player', 'player', e => +e.value);
    bind('ig-zoom', 'zoom', e => +e.value);
    bind('ig-shadow', 'shadow', e => e.checked);
    bind('ig-animate', 'animate', e => e.checked, true);
    bind('ig-frames', 'frames', e => +e.value, true);
    bind('ig-fps', 'fps', e => +e.value, true);
    $('ig-close').addEventListener('click', close);
    $('ingame').addEventListener('click', e => { if (e.target === $('ingame')) close(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('ingame').hidden) { e.stopImmediatePropagation(); close(); } }, true);
  }
  function close() { clearInterval(timer); timer = null; $('ingame').hidden = true; }

  async function open(c) {
    wire();
    ctxt = c;
    $('ig-terrain').value = settings.terrain; $('ig-player').value = settings.player; $('ig-zoom').value = settings.zoom;
    $('ig-shadow').checked = settings.shadow; $('ig-animate').checked = settings.animate;
    $('ig-frames').value = settings.frames; $('ig-fps').value = settings.fps;
    $('ig-title').textContent = 'Aperçu en jeu — ' + c.entry.path + ' / ' + c.rel.replace(/\.png$/, '');
    $('ingame').hidden = false;
    await refresh();
  }

  return { open, close, PLAYER_COLORS };
})();
