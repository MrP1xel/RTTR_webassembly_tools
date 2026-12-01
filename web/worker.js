// Worker running the WebAssembly extractor (s2extract.js / .wasm, built from extractor/ with libsiedler2).
//
// Messages from the page:
//   {type: 'palette', name, data}          use this palette file (BBM/ACT/LBM bytes), or data=null for the built-in PAL5
//   {type: 'extract', id, path, inputs, flags}
//        inputs: [{path, file}] the file to extract (inputs[0], path relative to the game folder) and its companions
//        (the .DAT of an .IDX). Replies {type: 'result', id, count, log, files: [{path, data}]}
// On start-up it posts {type: 'ready', version} (or {type: 'fatal', message}).
'use strict';

let Module = null;
let palettePath = '';

const IN = '/in', OUT = '/out', PAL = '/pal';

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

async function extract(msg) {
  rmTree(IN); rmTree(OUT);
  let target = null;
  for (const input of msg.inputs) {
    const p = writeInput(input.path, new Uint8Array(await input.file.arrayBuffer()));
    if (target === null) target = p;
  }
  const count = Module.ccall('s2x_extract', 'number', ['string', 'string', 'string', 'number'],
    [target, OUT, palettePath, msg.flags | 0]);
  const log = Module.UTF8ToString(Module._s2x_log());
  const files = count >= 0 ? collect(OUT, '', []) : [];
  rmTree(IN); rmTree(OUT);
  postMessage({ type: 'result', id: msg.id, count, log, files }, files.map(f => f.data.buffer));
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
      }
    } catch (e) {
      // A crash inside the module (out of memory, abort) only fails this file
      if (msg.type === 'extract') postMessage({ type: 'result', id: msg.id, count: -4, log: String(e && e.message || e), files: [] });
    }
  }
  busy = false;
}

onmessage = e => { queue.push(e.data); pump(); };

try {
  importScripts('s2extract.js');
  createS2Extract({
    print: () => {},
    printErr: t => console.debug('[s2extract]', t),
  }).then(m => {
    Module = m;
    for (const d of [IN, OUT, PAL]) Module.FS.mkdirTree(d);
    postMessage({ type: 'ready', version: Module.UTF8ToString(Module._s2x_version()) });
    pump();
  }, err => postMessage({ type: 'fatal', message: String(err) }));
} catch (e) {
  postMessage({ type: 'fatal', message: String(e) });
}
