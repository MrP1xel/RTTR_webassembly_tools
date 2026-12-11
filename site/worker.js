// Worker running the WebAssembly extractor (s2extract.js / .wasm, built from extractor/ with libsiedler2).
//
// Messages from the page:
//   {type: 'palette', name, data}          use this palette file (BBM/ACT/LBM bytes), or data=null for the built-in PAL5
//   {type: 'extract', id, path, inputs, flags}
//        inputs: [{path, file}] the file to extract (inputs[0], path relative to the game folder) and its companions
//        (the .DAT of an .IDX). Replies {type: 'result', id, count, log, files: [{path, data}]}
//   {type: 'overrides', id, inputs, jobs}  jobs: [{item, w, h, nx, ny, rgba}] edited images of inputs[0]. Replies like
//        'extract' with the RTTR override files (<index>.<type>.nx<X>.ny<Y>.bmp, relative to the override folder)
//   {type: 'getPalette', id}               replies {type: 'result', id, palette: Uint8Array(768)} (current palette)
// On start-up it posts {type: 'ready', version} (or {type: 'fatal', message}).
'use strict';

let Module = null;
let palettePath = '';

const IN = '/in', OUT = '/out', PAL = '/pal', JOBS = '/jobs';

function rmTree(path) {
  let names;
  try { names = Module.FS.readdir(path); } catch (e) { return; }
  for (const name of names) {
    if (name === '.' || name === '..') continue;
    const full = path + '/' + name;
    if (Module.FS.isDir(Module.FS.stat(full).mode)) { rmTree(full); Module.FS.rmdir(full); } else Module.FS.unlink(full);
  }
}

function collect(path, rel, out) {
  for (const name of Module.FS.readdir(path)) {
    if (name === '.' || name === '..') continue;
    const full = path + '/' + name;
    const r = rel ? rel + '/' + name : name;
    if (Module.FS.isDir(Module.FS.stat(full).mode)) collect(full, r, out);
    else out.push({ path: r, data: Module.FS.readFile(full) });
  }
  return out;
}

function writeInput(path, bytes) {
  const target = IN + '/' + path;
  Module.FS.mkdirTree(target.slice(0, target.lastIndexOf('/')));
  Module.FS.writeFile(target, bytes);
  return target;
}

async function writeInputs(inputs) {
  let target = null;
  for (const input of inputs) {
    const p = writeInput(input.path, new Uint8Array(await input.file.arrayBuffer()));
    if (target === null) target = p;
  }
  return target;
}

async function extract(msg) {
  rmTree(IN); rmTree(OUT);
  const target = await writeInputs(msg.inputs);
  const count = Module.ccall('s2x_extract', 'number', ['string', 'string', 'string', 'number'],
    [target, OUT, palettePath, msg.flags | 0]);
  const log = Module.UTF8ToString(Module._s2x_log());
  const files = count >= 0 ? collect(OUT, '', []) : [];
  rmTree(IN); rmTree(OUT);
  postMessage({ type: 'result', id: msg.id, count, log, files }, files.map(f => f.data.buffer));
}

async function overrides(msg) {
  rmTree(IN); rmTree(OUT); rmTree(JOBS);
  const target = await writeInputs(msg.inputs);
  let list = '';
  msg.jobs.forEach((j, n) => {
    const f = JOBS + '/' + n + '.rgba';
    Module.FS.writeFile(f, new Uint8Array(j.rgba.buffer || j.rgba));
    list += [j.item, j.w, j.h, j.nx, j.ny, f].join('\t') + '\n';
  });
  Module.FS.writeFile(JOBS + '/jobs.txt', list);
  const count = Module.ccall('s2x_overrides', 'number', ['string', 'string', 'string', 'string'],
    [target, palettePath, JOBS + '/jobs.txt', OUT]);
  const log = Module.UTF8ToString(Module._s2x_log());
  const files = count >= 0 ? collect(OUT, '', []) : [];
  rmTree(IN); rmTree(OUT); rmTree(JOBS);
  postMessage({ type: 'result', id: msg.id, count, log, files }, files.map(f => f.data.buffer));
}

function getPalette(msg) {
  // Current palette as 256 RGB triplets: extract the palette file (or read the built-in one)
  let palette = null;
  if (!palettePath) palette = Module.FS.readFile('/pal5.act');
  else {
    rmTree(OUT);
    if (Module.ccall('s2x_extract', 'number', ['string', 'string', 'string', 'number'], [palettePath, OUT, '', 0]) > 0) {
      const act = collect(OUT, '', []).find(f => /\.(act)$/i.test(f.path) && !/\.palette\.act$/i.test(f.path))
        || collect(OUT, '', []).find(f => /\.act$/i.test(f.path));
      if (act) palette = act.data;
    }
    rmTree(OUT);
    if (!palette) palette = Module.FS.readFile('/pal5.act');
  }
  postMessage({ type: 'result', id: msg.id, palette: palette.slice(0, 768) });
}

const queue = [];
let busy = false;
async function pump() {
  if (busy || !Module) return;
  busy = true;
  while (queue.length) {
    const msg = queue.shift();
    try {
      if (msg.type === 'palette') {
        rmTree(PAL);
        if (msg.data) {
          palettePath = PAL + '/' + msg.name.replace(/[^\w.-]/g, '_');
          Module.FS.writeFile(palettePath, new Uint8Array(msg.data));
        } else palettePath = '';
      } else if (msg.type === 'extract') {
        await extract(msg);
      } else if (msg.type === 'overrides') {
        await overrides(msg);
      } else if (msg.type === 'getPalette') {
        getPalette(msg);
      }
    } catch (e) {
      // A crash inside the module (out of memory, abort) only fails this file
      if (msg.id !== undefined) postMessage({ type: 'result', id: msg.id, count: -4, log: String(e && e.message || e), files: [] });
    }
  }
  busy = false;
}

onmessage = e => { queue.push(e.data); pump(); };

// Folder of the page files. Set by the page when it starts this worker from a copy (blob: URL)
const BASE = self.S2_BASE || self.location.href;

// Some web servers send .js files as text/plain (e.g. Python's http.server on Windows): the browser then refuses
// importScripts. Fall back to downloading the script and running it from a blob with the right type.
async function loadScript(name) {
  const url = new URL(name, BASE).href;
  try { importScripts(url); return; } catch (e) { /* retry below */ }
  const res = await fetch(url);
  if (!res.ok) throw new Error(name + ' : HTTP ' + res.status + ' (le fichier est-il à côté de index.html ?)');
  const blobUrl = URL.createObjectURL(new Blob([await res.text()], { type: 'text/javascript' }));
  try { importScripts(blobUrl); } finally { URL.revokeObjectURL(blobUrl); }
}

(async () => {
  await loadScript('s2extract.js');
  return createS2Extract({
    locateFile: p => new URL(p, BASE).href, // the .wasm next to s2extract.js, whatever the worker's own URL
    print: () => {},
    printErr: t => console.debug('[s2extract]', t),
  });
})().then(m => {
  Module = m;
  for (const d of [IN, OUT, PAL, JOBS]) Module.FS.mkdirTree(d);
  postMessage({ type: 'ready', version: Module.UTF8ToString(Module._s2x_version()) });
  pump();
}, err => postMessage({ type: 'fatal', message: String((err && err.message) || err) }));
