// "Relief 3D" on many images: settings, before/after preview, application to all the images of the checked files
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  let params = Object.assign({}, S2Relief.DEFAULTS);
  let samples = [];   // [{entry, info, rel, type, pal, img}] for the preview
  let running = false, cancelled = false;
  const skipOpts = () => ({ polices: $('relief-fonts').checked, pleines: $('relief-opaque').checked });

  const canvasOf = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  function drawImg(img, maxSide) {
    const z = Math.max(1, Math.min(6, Math.floor(maxSide / Math.max(img.w, img.h))));
    const c = canvasOf(img.w * z, img.h * z), t = canvasOf(img.w, img.h);
    t.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.rgba), img.w, img.h), 0, 0);
    const ctx = c.getContext('2d'); ctx.imageSmoothingEnabled = false; ctx.drawImage(t, 0, 0, c.width, c.height);
    return c;
  }

  function renderPreview() {
    const box = $('relief-preview');
    box.textContent = '';
    if (!samples.length) { box.innerHTML = '<p class="small">Aucune image concernée dans le fichier affiché. Ouvrez un fichier de sprites (personnages, bâtiments…) dans la liste pour voir un aperçu.</p>'; return; }
    for (const s of samples) {
      const pair = document.createElement('button'); pair.type = 'button'; pair.className = 'relief-pair checker';
      pair.title = 'Aperçu en jeu avec ces réglages';
      const after = S2Relief.apply(s.img, s.pal, s.type, params);
      pair.append(drawImg(s.img, 96), drawImg(after, 96));
      const p = Object.assign({}, params);
      pair.addEventListener('click', () => S2InGame.open({ entry: s.entry, info: s.info, rel: s.rel, transform: (img, rel, type, pal) => S2Relief.apply(img, pal, type, p) }));
      box.appendChild(pair);
    }
  }

  async function loadSamples() {
    const a = window.S2App;
    samples = [];
    const entry = a.current || a.selected()[0];
    if (!entry) return;
    let info;
    try { info = await a.infoOf(entry); } catch (e) { return; }
    const list = [];
    for (const [rel, x] of info.assets) {
      const img = await a.imageOf(entry, info, rel, $('relief-from-orig').checked);
      if (!S2Relief.skipReason(rel, x.meta.type, img, skipOpts())) list.push({ rel, x, img });
      if (list.length >= 60) break;
    }
    // A few images spread over the file
    const pick = list.length <= 6 ? list : Array.from({ length: 6 }, (_, k) => list[Math.floor(k * list.length / 6)]);
    for (const { rel, x, img } of pick) samples.push({ entry, info, rel, type: x.meta.type, pal: await a.paletteOf(info, rel), img });
    $('relief-sample-name').textContent = entry.path;
  }

  async function open() {
    const a = window.S2App;
    if (!a || !a.ready || !a.entries.length) return;
    $('relief-modal').hidden = false;
    $('relief-status').textContent = '';
    const files = a.selected();
    $('relief-count').textContent = files.length + ' fichiers cochés';
    S2Relief.form($('relief-form'), params, p => { params = p; renderPreview(); });
    await loadSamples();
    renderPreview();
  }

  async function applyAll() {
    const a = window.S2App;
    const files = a.selected();
    if (!files.length || running) return;
    running = true; cancelled = false;
    $('relief-apply').disabled = true; $('relief-stop').hidden = false;
    let done = 0, images = 0;
    const skipped = {};
    const fromOrig = $('relief-from-orig').checked;
    const t0 = performance.now();
    const status = () => {
      const s = (performance.now() - t0) / 1000;
      $('relief-status').textContent = 'Relief 3D… ' + done + ' / ' + files.length + ' fichiers, ' + images + ' images (' + Math.round(images / Math.max(0.1, s)) + ' images/s)';
    };
    // Extraction of the next file runs in a worker while this one is processed
    let nextInfo = files.length ? a.infoOf(files[0]).catch(() => null) : null;
    try {
      for (let f = 0; f < files.length; f++) {
        if (cancelled) break;
        const entry = files[f];
        const info = await nextInfo;
        nextInfo = f + 1 < files.length ? a.infoOf(files[f + 1]).catch(() => null) : null;
        if (!info) { done++; continue; }
        const batch = { put: [], removed: [] };
        const list = Array.from(info.assets.entries());
        // Images are decoded 32 at a time (the browser decodes them in parallel), then processed
        for (let k = 0; k < list.length && !cancelled; k += 32) {
          const chunk = list.slice(k, k + 32);
          const decoded = await Promise.all(chunk.map(async ([rel]) => {
            const orig = await a.imageOf(entry, info, rel, true);
            return { orig, img: fromOrig ? orig : await a.imageOf(entry, info, rel, false) };
          }));
          for (let c = 0; c < chunk.length; c++) {
            const [rel, x] = chunk[c], { orig, img } = decoded[c];
            const why = S2Relief.skipReason(rel, x.meta.type, img, skipOpts());
            if (why) { skipped[why] = (skipped[why] || 0) + 1; continue; }
            const out = S2Relief.apply(img, await a.paletteOf(info, rel), x.meta.type, params);
            await a.saveEdit(entry, info, rel, out, { batch, original: orig });
            images++;
          }
          status();
          await new Promise(r => setTimeout(r, 0));
        }
        await a.EditStore.putMany(batch.put, batch.removed); // one database transaction per file
        done++;
        $('relief-progress').value = Math.round(100 * done / files.length);
        $('relief-status').textContent = 'Relief 3D… ' + done + ' / ' + files.length + ' fichiers, ' + images + ' images';
      }
    } catch (e) {
      $('relief-status').textContent = 'Erreur : ' + ((e && e.message) || e) + ' (' + images + ' images traitées)';
      console.error(e);
      cancelled = true;
    } finally {
      running = false;
      $('relief-apply').disabled = false; $('relief-stop').hidden = true;
      await a.refresh();
    }
    if (/^Erreur/.test($('relief-status').textContent)) return;
    $('relief-status').textContent = (cancelled ? 'Arrêté : ' : 'Terminé : ') + images + ' images en relief dans ' + done + ' fichiers'
      + (Object.keys(skipped).length ? ' (inchangées : ' + Object.entries(skipped).map(([k, v]) => v + ' ' + k + (v > 1 ? 's' : '')).join(', ') + ')' : '') + '. « Exporter pour le jeu » les convertit ; ↺ dans « Images modifiées » pour revenir en arrière.';
  }

  $('relief-open').addEventListener('click', open);
  $('relief-close').addEventListener('click', () => { if (!running) $('relief-modal').hidden = true; });
  $('relief-apply').addEventListener('click', applyAll);
  $('relief-stop').addEventListener('click', () => { cancelled = true; });
  for (const id of ['relief-from-orig', 'relief-fonts', 'relief-opaque']) $(id).addEventListener('change', async () => { await loadSamples(); renderPreview(); });
  $('relief-modal').addEventListener('click', e => { if (e.target === $('relief-modal') && !running) $('relief-modal').hidden = true; });
})();
