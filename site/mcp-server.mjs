#!/usr/bin/env node
// MCP server of the Settlers II asset workshop (RTTR_webassembly_tools).
//
// An AI assistant that speaks MCP (Gemini CLI, Claude Code…) starts this program (stdio transport). It also serves
// the workshop page on http://127.0.0.1:7311/: open it in a browser and choose the Settlers II folder. The tools
// then act on that page: list and look at images, draw, import or generate (Gemini image model) new ones, export
// a replacement pack for Return to the Roots.
//
//   node server.mjs [--port 7311] [--web <folder with index.html and s2extract.wasm>] [--open]
//
// Environment: GEMINI_API_KEY (or GOOGLE_API_KEY) for generer_image; S2_GEMINI_MODEL (image model, default
// gemini-2.5-flash-image); S2_GEMINI_ENDPOINT (API base URL); S2_ATELIER_PORT.
// No dependencies: Node.js 18 or newer.

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const VERSION = '1.2.0';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const log = (...a) => process.stderr.write('[s2-atelier] ' + a.join(' ') + '\n');

// ---------------------------------------------------------------------------------------------------------------
// Options
const argv = process.argv.slice(2);
const opt = name => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : undefined; };
const wantedPort = +(opt('port') || process.env.S2_ATELIER_PORT || 7311);
const webDir = (() => {
  const candidates = [opt('web'), HERE, path.join(HERE, '..', 'dist')].filter(Boolean).map(p => path.resolve(p));
  return candidates.find(d => fs.existsSync(path.join(d, 'index.html')) && fs.existsSync(path.join(d, 's2extract.wasm'))) || null;
})();
const GEMINI_MODEL = process.env.S2_GEMINI_MODEL || 'gemini-2.5-flash-image';
const GEMINI_ENDPOINT = (process.env.S2_GEMINI_ENDPOINT || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
const geminiKey = () => process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';

// ---------------------------------------------------------------------------------------------------------------
// HTTP: the page and the bridge
const token = crypto.randomBytes(24).toString('hex');
let port = wantedPort;
let client = null;           // SSE response of the connected page
let clientWaiters = [];
const pending = new Map();   // command id -> {resolve, reject, timer}
let nextId = 1;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
const pageUrl = () => 'http://127.0.0.1:' + port + '/';
const hostOk = req => ['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host);
const originOk = req => !req.headers.origin || ['http://127.0.0.1:' + port, 'http://localhost:' + port].includes(req.headers.origin);

function send(res, code, body, type) {
  res.writeHead(code, { 'Content-Type': type || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function setClient(res) {
  if (client) { try { client.write('event: replaced\ndata: {}\n\n'); client.end(); } catch (e) { /* gone */ } }
  client = res;
  const waiters = clientWaiters; clientWaiters = [];
  waiters.forEach(w => w());
  log('page connectée');
}

const server = http.createServer(async (req, res) => {
  try {
    if (!hostOk(req)) return send(res, 403, 'Forbidden');
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/bridge/hello') {
      if (!originOk(req)) return send(res, 403, 'Forbidden');
      return send(res, 200, JSON.stringify({ token, name: 's2-atelier ' + VERSION }), 'application/json');
    }
    if (url.pathname === '/bridge/events') {
      if (url.searchParams.get('token') !== token) return send(res, 403, 'Forbidden');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      setClient(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 15000);
      req.on('close', () => {
        clearInterval(ping);
        if (client === res) {
          client = null;
          log('page déconnectée');
        }
      });
      return;
    }
    if (url.pathname === '/bridge/result' && req.method === 'POST') {
      if (url.searchParams.get('token') !== token || !originOk(req)) return send(res, 403, 'Forbidden');
      const chunks = [];
      let size = 0;
      for await (const c of req) { size += c.length; if (size > 512 * 1024 * 1024) return send(res, 413, 'Too large'); chunks.push(c); }
      const msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const p = pending.get(msg.id);
      if (p) { pending.delete(msg.id); clearTimeout(p.timer); msg.ok ? p.resolve(msg.result) : p.reject(new Error(msg.error)); }
      return send(res, 204, '');
    }
    // Static files of the page
    if (!webDir) return send(res, 404, 'Page introuvable : compilez l\'Atelier (build.sh) ou lancez le serveur avec --web <dossier dist>.');
    const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = path.resolve(webDir, '.' + rel);
    if (!file.startsWith(webDir + path.sep)) return send(res, 403, 'Forbidden');
    let data;
    try { data = await fsp.readFile(file); } catch (e) { return send(res, 404, 'Not found'); }
    return send(res, 200, data, MIME[path.extname(file).toLowerCase()] || 'application/octet-stream');
  } catch (e) {
    log('erreur HTTP :', e.message);
    try { send(res, 500, 'Error'); } catch (e2) { /* ignore */ }
  }
});

function listen(p, attempts) {
  server.once('error', err => {
    if (err.code === 'EADDRINUSE' && attempts > 0) { listen(p + 1, attempts - 1); return; }
    log('impossible d\'ouvrir le port HTTP :', err.message);
  });
  server.listen(p, '127.0.0.1', () => {
    port = p;
    log('Atelier : ouvrez ' + pageUrl() + ' dans votre navigateur' + (webDir ? '' : ' (page introuvable : --web <dossier dist>)'));
    if (argv.includes('--open')) openBrowser(pageUrl());
  });
}

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).unref(); } catch (e) { /* no browser */ }
}

const notConnected = () => 'L\'Atelier n\'est pas ouvert dans un navigateur. Demandez à l\'utilisateur d\'ouvrir ' + pageUrl()
  + ' puis de choisir le dossier d\'installation de Settlers II (celui qui contient DATA et GFX), et réessayez.';

async function waitForClient(ms) {
  if (client) return true;
  return new Promise(resolve => {
    const t = setTimeout(() => { clientWaiters = clientWaiters.filter(w => w !== done); resolve(false); }, ms);
    const done = () => { clearTimeout(t); resolve(true); };
    clientWaiters.push(done);
  });
}

/** Runs a command in the page and returns its result */
async function page(cmd, args, timeoutMs) {
  if (!(await waitForClient(8000))) throw new Error(notConnected());
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('la page n\'a pas répondu à temps (' + cmd + ')')); }, timeoutMs || 180000);
    pending.set(id, { resolve, reject, timer });
    client.write('event: command\ndata: ' + JSON.stringify({ id, cmd, args: args || {} }) + '\n\n');
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Files: zip writer, RTTR user folder
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = d => { let c = 0xFFFFFFFF; for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };

function zipFiles(files) {
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.path, 'utf8'), data = f.data, crc = crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(0x21, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(name.length, 26);
    parts.push(h, name, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10);
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, e]);
}

function rttrUserDir() {
  const home = os.homedir();
  if (process.platform === 'win32') return path.join(home, 'Saved Games', 'Return To The Roots');
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Return To The Roots');
  return path.join(home, '.s25rttr');
}

const expandHome = p => (p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(os.homedir(), p.slice(1)) : p);

/** Writes LSTS/<FILE>/<name>.bmp files into a folder; removes older files of the same images (other nx/ny) */
async function writeOverrides(files, lstsDir) {
  const written = [];
  for (const f of files) {
    const rel = f.path.replace(/^LSTS\//, '');
    const target = path.resolve(lstsDir, rel);
    if (!target.startsWith(path.resolve(lstsDir) + path.sep)) continue;
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const index = path.basename(target).split('.')[0];
    for (const old of await fsp.readdir(path.dirname(target)).catch(() => [])) {
      if (old !== path.basename(target) && old.split('.')[0] === index && /\.(bmp|png)$/i.test(old)) await fsp.rm(path.join(path.dirname(target), old), { force: true });
    }
    await fsp.writeFile(target, f.data);
    written.push(target);
  }
  return written;
}

// ---------------------------------------------------------------------------------------------------------------
// Gemini image generation
async function geminiGenerate(prompt, referencePng) {
  const key = geminiKey();
  if (!key) throw new Error('clé API Gemini absente : définissez la variable d\'environnement GEMINI_API_KEY pour ce serveur MCP (voir le README). '
    + 'Sans clé, utilisez dessiner_image, ou importer_image avec une image générée par un autre outil.');
  const parts = [{ text: prompt }];
  if (referencePng) parts.push({ inlineData: { mimeType: 'image/png', data: referencePng } });
  const body = { contents: [{ role: 'user', parts }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 180000);
  let res;
  try {
    res = await fetch(GEMINI_ENDPOINT + '/models/' + encodeURIComponent(GEMINI_MODEL) + ':generateContent', {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new Error('appel à l\'API Gemini impossible : ' + (e.name === 'AbortError' ? 'délai dépassé' : e.message));
  } finally { clearTimeout(timer); }
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch (e) { throw new Error('réponse inattendue de l\'API Gemini (HTTP ' + res.status + ') : ' + text.slice(0, 300)); }
  if (!res.ok) throw new Error('API Gemini, HTTP ' + res.status + ' : ' + ((json.error && json.error.message) || text.slice(0, 300)));
  const cand = (json.candidates || [])[0];
  const outParts = (cand && cand.content && cand.content.parts) || [];
  const img = outParts.map(p => p.inlineData || p.inline_data).find(Boolean);
  if (!img || !img.data) {
    const said = outParts.map(p => p.text).filter(Boolean).join(' ').slice(0, 400);
    const why = (cand && cand.finishReason) || (json.promptFeedback && json.promptFeedback.blockReason) || 'aucune image';
    throw new Error('le modèle ' + GEMINI_MODEL + ' n\'a pas renvoyé d\'image (' + why + ')' + (said ? ' : ' + said : ''));
  }
  return { data: img.data, mimeType: img.mimeType || img.mime_type || 'image/png', text: outParts.map(p => p.text).filter(Boolean).join(' ') };
}

function generationPrompt(ref, description, opts) {
  const what = [ref.meta.category, ref.meta.label].filter(Boolean).join(' — ');
  const lines = [
    'Create one game sprite for the classic 1996 PC strategy game "The Settlers II" (' + what + ').',
    opts.reference !== false
      ? 'Match the attached reference sprite exactly in art style: hand-painted low-resolution pixel art, same viewing angle (three-quarter top-down view), same scale and proportions, light coming from the top-left, same muted colour palette.'
      : 'Art style: hand-painted low-resolution 1990s pixel art, three-quarter top-down view, light coming from the top-left, muted natural colours.',
    'Subject: ' + description,
    'Draw a single subject, centred and fully visible, on a flat solid magenta (#FF00FF) background. No text, no frame, no border, no ground, no drop shadow.',
  ];
  if (ref.meta.type === 'bitmap_player' && opts.couleur_joueur !== 'aucune')
    lines.push('Paint the parts that show the owner\'s team colour (flags, banners, clothing trims) in saturated pure blue (#2050FF), and use no other strong blue.');
  if (opts.style) lines.push('Additional style notes: ' + opts.style);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// MCP tools
const FICHIER = { type: 'string', description: 'Fichier du jeu : chemin (DATA/BOBS/JOBS.BOB) ou nom seul (JOBS.BOB), voir lister_fichiers' };
const IMAGE = { type: 'string', description: 'Identifiant de l\'image dans le fichier, donné par lister_images ou planche_images (ex. "42", ou "0/42" dans un .BOB ou une police)' };
const FIT = {
  fond: { type: 'string', description: 'Fond à rendre transparent : "auto" (couleur des bords, par défaut), "aucun", ou une couleur "#rrggbb"' },
  ajustement: { type: 'string', description: '"contenir" (par défaut : réduit l\'image dans la taille cible en gardant ses proportions), "etirer", ou "taille_reelle"' },
  ancrage: { type: 'string', description: '"bas" (par défaut : posé en bas, comme un personnage ou un bâtiment) ou "centre"' },
  largeur: { type: 'integer', description: 'Largeur finale en pixels (par défaut : celle de l\'image d\'origine)' },
  hauteur: { type: 'integer', description: 'Hauteur finale en pixels (par défaut : celle de l\'image d\'origine)' },
  marge: { type: 'integer', description: 'Marge transparente autour du sujet, en pixels (par défaut 0)' },
  nx: { type: 'integer', description: 'Point d\'origine X (par défaut : celui de l\'original si la taille est la même)' },
  ny: { type: 'integer', description: 'Point d\'origine Y (par défaut : celui de l\'original si la taille est la même)' },
  couleur_joueur: { type: 'string', description: 'Pour les images avec couleur du joueur : teinte qui deviendra la couleur du joueur ("bleu", "rouge", "220", "#2050ff") ou "aucune"' },
};

const TOOLS = [
  {
    name: 'etat',
    description: 'État de l\'Atelier : adresse de la page, page connectée ou non, fichiers du jeu chargés, clé Gemini disponible. À appeler en premier.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lister_fichiers',
    description: 'Liste les fichiers du jeu chargés, classés par catégorie (personnages, bâtiments, paysage, interface…), avec ce que contient chacun.',
    inputSchema: { type: 'object', properties: { categorie: { type: 'string', description: 'Filtrer sur une catégorie (ex. "personnages", "bâtiments", "paysage")' } } },
  },
  {
    name: 'lister_images',
    description: 'Liste les images modifiables d\'un fichier : identifiant, taille, point d\'origine, type, et si elle est déjà modifiée.',
    inputSchema: { type: 'object', properties: { fichier: FICHIER, debut: { type: 'integer', description: 'Première image (0 par défaut)' }, nombre: { type: 'integer', description: 'Nombre d\'images (200 par défaut, 500 maximum)' } }, required: ['fichier'] },
  },
  {
    name: 'planche_images',
    description: 'Montre une planche d\'images d\'un fichier (jusqu\'à 100), avec leur identifiant, pour trouver visuellement celle à modifier.',
    inputSchema: { type: 'object', properties: { fichier: FICHIER, debut: { type: 'integer', description: 'Position de la première image dans la liste (0 par défaut)' }, nombre: { type: 'integer', description: 'Nombre d\'images (48 par défaut, 100 maximum)' } }, required: ['fichier'] },
  },
  {
    name: 'voir_image',
    description: 'Montre une image agrandie (version modifiée si elle existe), avec sa taille, son type et son point d\'origine (croix rouge).',
    inputSchema: { type: 'object', properties: { fichier: FICHIER, image: IMAGE, original: { type: 'boolean', description: 'true : montrer l\'image d\'origine même si elle est modifiée' }, taille_max: { type: 'integer', description: 'Plus grand côté de l\'aperçu en pixels (384 par défaut)' } }, required: ['fichier', 'image'] },
  },
  {
    name: 'palette_image',
    description: 'Couleurs utilisables pour une image (palette du jeu, couleur du joueur). Utile avant dessiner_image.',
    inputSchema: { type: 'object', properties: { fichier: FICHIER, image: IMAGE }, required: ['fichier', 'image'] },
  },
  {
    name: 'dessiner_image',
    description: 'Dessine une image en pixel art avec une grille de caractères et une légende, et l\'enregistre comme modification. '
      + 'Sans x/y : remplace toute l\'image (la grille donne la nouvelle taille). Avec x/y : dessine par-dessus l\'image actuelle à cette position, l\'espace " " laissant les pixels inchangés. '
      + 'Les couleurs sont ramenées à la palette du jeu.',
    inputSchema: {
      type: 'object',
      properties: {
        fichier: FICHIER, image: IMAGE,
        lignes: { type: 'array', items: { type: 'string' }, description: 'Lignes de pixels, de haut en bas, un caractère par pixel' },
        legende: { type: 'array', items: { type: 'string' }, description: 'Une entrée par caractère : "a=37" (index de palette), "b=#ff8800" (couleur), ".=transparent", "P=joueur1" à "joueur4" (couleur du joueur), "S=ombre"' },
        x: { type: 'integer', description: 'Position X du dessin sur l\'image actuelle (mode superposition)' },
        y: { type: 'integer', description: 'Position Y du dessin sur l\'image actuelle (mode superposition)' },
        nx: FIT.nx, ny: FIT.ny,
      },
      required: ['fichier', 'image', 'lignes', 'legende'],
    },
  },
  {
    name: 'importer_image',
    description: 'Remplace une image du jeu par une image de l\'ordinateur (PNG, JPEG, WebP), par exemple créée par un générateur d\'images : '
      + 'le fond est rendu transparent, le sujet recadré et réduit à la taille du sprite, les couleurs ramenées à la palette du jeu.',
    inputSchema: {
      type: 'object',
      properties: Object.assign({
        fichier: FICHIER, image: IMAGE,
        chemin: { type: 'string', description: 'Chemin du fichier image sur l\'ordinateur' },
        donnees_base64: { type: 'string', description: 'Ou : contenu de l\'image en base64' },
      }, FIT),
      required: ['fichier', 'image'],
    },
  },
  {
    name: 'generer_image',
    description: 'Génère une nouvelle version d\'une image du jeu avec le modèle d\'images de Google Gemini, en lui donnant l\'image d\'origine comme référence de style, '
      + 'puis l\'adapte au jeu (fond transparent, taille du sprite, palette) et l\'enregistre comme modification. Nécessite GEMINI_API_KEY. '
      + 'Vérifiez ensuite le résultat avec l\'aperçu renvoyé ; recommencez ou corrigez avec dessiner_image si besoin.',
    inputSchema: {
      type: 'object',
      properties: Object.assign({
        fichier: FICHIER, image: IMAGE,
        description: { type: 'string', description: 'Ce qu\'il faut dessiner (ex. "un forgeron viking avec un casque à cornes, même pose")' },
        style: { type: 'string', description: 'Indications de style supplémentaires (facultatif)' },
        reference: { type: 'boolean', description: 'Donner l\'image actuelle comme référence (true par défaut)' },
        enregistrer_brut: { type: 'string', description: 'Facultatif : chemin où enregistrer l\'image brute générée (PNG), avant adaptation' },
      }, FIT),
      required: ['fichier', 'image', 'description'],
    },
  },
  {
    name: 'exporter_planches',
    description: 'Met des images du jeu sur des planches de sprites (PNG + JSON, une case par image, alignées sur leur point d\'origine, fond magenta) '
      + 'et les écrit sur le disque, pour les faire redessiner (par une IA d\'images ou à la main) puis les réimporter avec importer_planche. '
      + 'Sans fichier ni catégorie : tous les fichiers chargés. Renvoie aussi un aperçu de la première planche.',
    inputSchema: {
      type: 'object',
      properties: {
        fichier: FICHIER,
        categorie: { type: 'string', description: 'Ou une catégorie entière (ex. "personnages", "bâtiments")' },
        par_planche: { type: 'integer', description: 'Images par planche (64 par défaut ; 0 = toutes sur une seule planche, attention à la taille)' },
        regrouper: { type: 'string', description: '"fichier" (une série de planches par fichier, par défaut) ou "tout" (tous les fichiers mélangés)' },
        zoom: { type: 'integer', description: 'Agrandissement des pixels, 1 à 8 (2 par défaut)' },
        fond: { type: 'string', description: 'Couleur du fond "#rrggbb" (magenta #ff00ff par défaut) ou "transparent"' },
        alignement: { type: 'string', description: '"origine" (par défaut : sprites alignés sur leur point d\'origine) ou "centre"' },
        destination: { type: 'string', description: 'Dossier où écrire les planches (par défaut : ./planches)' },
      },
    },
  },
  {
    name: 'importer_planche',
    description: 'Réimporte une planche de sprites redessinée (PNG, éventuellement agrandie ou réduite par une IA) avec son JSON : '
      + 'chaque case devient la nouvelle version de son image (recadrée, ramenée à la palette). Seules les images qui ont changé sont modifiées.',
    inputSchema: {
      type: 'object',
      properties: {
        chemin: { type: 'string', description: 'Chemin de la planche .png' },
        json: { type: 'string', description: 'Chemin du .json de la planche (par défaut : même nom que le .png)' },
        couleur_joueur: FIT.couleur_joueur,
        fond: { type: 'string', description: 'Couleur du fond à retirer (par défaut : celle de la planche), ou "aucun"' },
        decoupe: { type: 'string', description: '"cellule" (par défaut : toute la case, le sprite peut grandir) ou "sprite" (taille d\'origine)' },
      },
      required: ['chemin'],
    },
  },
  {
    name: 'generer_planche',
    description: 'Fait redessiner par le modèle d\'images de Gemini une planche entière d\'images d\'un fichier (16 par défaut, 64 au plus) selon une consigne, '
      + 'puis réimporte chaque sprite (palette du jeu, couleur du joueur). Plus cohérent que generer_image image par image pour une animation ou une série. '
      + 'Nécessite GEMINI_API_KEY. Vérifiez l\'aperçu renvoyé.',
    inputSchema: {
      type: 'object',
      properties: {
        fichier: FICHIER,
        description: { type: 'string', description: 'Consigne pour toute la planche (ex. "transforme ces porteurs en vikings, mêmes poses")' },
        debut: { type: 'integer', description: 'Première image (position dans lister_images, 0 par défaut)' },
        nombre: { type: 'integer', description: 'Nombre d\'images sur la planche (16 par défaut, 64 au plus)' },
        style: { type: 'string', description: 'Indications de style supplémentaires (facultatif)' },
        couleur_joueur: FIT.couleur_joueur,
        enregistrer_brut: { type: 'string', description: 'Facultatif : dossier où enregistrer la planche envoyée, celle générée et le JSON' },
      },
      required: ['fichier', 'description'],
    },
  },
  {
    name: 'effet_3d',
    description: 'Donne aux images d\'origine un relief 3D isométrique en gardant le pixel art : volume arrondi, lumière directionnelle, ombre dans les creux, reflets, '
      + 'épaisseur isométrique façon voxel, contour. Sur une image, ou sur toutes les images d\'un fichier si « image » est omis. Les couleurs restent celles de la palette du jeu.',
    inputSchema: {
      type: 'object',
      properties: {
        fichier: FICHIER,
        image: { type: 'string', description: 'Identifiant d\'une image (facultatif : sans, tout le fichier)' },
        profondeur: { type: 'number', description: 'Bombé du volume, 0 à 3 (1 par défaut)' },
        arrondi: { type: 'number', description: 'Arrondi des bords en pixels, 1 à 8 (3)' },
        detail: { type: 'number', description: 'Relief des détails selon la clarté des couleurs, 0 à 1.5 (0.5)' },
        angle: { type: 'number', description: 'Direction de la lumière en degrés, 135 = haut gauche (135)' },
        elevation: { type: 'number', description: 'Hauteur de la lumière en degrés, 10 à 80 (40)' },
        intensite: { type: 'number', description: 'Intensité de l\'éclairage, 0 à 1.5 (0.8)' },
        ambiance: { type: 'number', description: 'Lumière ambiante, 0 à 1 (0.35)' },
        occlusion: { type: 'number', description: 'Ombre dans les creux, 0 à 1.5 (0.6)' },
        brillance: { type: 'number', description: 'Reflets, 0 à 1 (0.25)' },
        epaisseur: { type: 'integer', description: 'Épaisseur isométrique en pixels vers le bas à droite, 0 à 4 (0)' },
        contour: { type: 'boolean', description: 'Contour sombre autour du sprite' },
        depuis_modifications: { type: 'boolean', description: 'true : partir des images déjà modifiées au lieu des originales' },
        inclure_tout: { type: 'boolean', description: 'Pour un fichier entier : traiter aussi les caractères de police et les images sans transparence (ignorés par défaut)' },
      },
      required: ['fichier'],
    },
  },
  {
    name: 'annuler_modification',
    description: 'Remet une image à son état d\'origine (supprime sa modification).',
    inputSchema: { type: 'object', properties: { fichier: FICHIER, image: IMAGE }, required: ['fichier', 'image'] },
  },
  {
    name: 'lister_modifications',
    description: 'Liste toutes les images modifiées (enregistrées dans le navigateur).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'ouvrir_dans_editeur',
    description: 'Ouvre l\'éditeur d\'images de la page sur une image, pour que l\'utilisateur la retouche à la main.',
    inputSchema: { type: 'object', properties: { fichier: FICHIER, image: IMAGE }, required: ['fichier', 'image'] },
  },
  {
    name: 'exporter_pour_le_jeu',
    description: 'Convertit toutes les images modifiées au format du jeu et écrit le pack de remplacement pour Return to the Roots (dossier LSTS). '
      + 'Par défaut un .zip ; installer=true l\'installe directement dans le dossier utilisateur de RTTR installé sur cet ordinateur.',
    inputSchema: {
      type: 'object',
      properties: {
        destination: { type: 'string', description: 'Fichier .zip, ou dossier où écrire LSTS/… (par défaut : rttr-pack-images.zip dans le dossier courant)' },
        installer: { type: 'boolean', description: 'true : écrire dans le dossier utilisateur de Return to the Roots (~/.s25rttr/LSTS sous Linux, Parties enregistrées\\Return To The Roots\\LSTS sous Windows)' },
      },
    },
  },
];

const INSTRUCTIONS = 'Atelier d\'assets Settlers II : outils pour voir et remplacer les images du jeu (sprites de personnages, bâtiments, décors, interface) '
  + 'et créer un pack pour Return to the Roots. Commencez par « etat ». L\'utilisateur doit avoir ouvert la page de l\'Atelier et chargé ses fichiers du jeu. '
  + 'Parcours type : lister_fichiers → lister_images ou planche_images → voir_image → generer_image (Gemini), importer_image ou dessiner_image → voir_image → exporter_pour_le_jeu. '
  + 'Pour une série ou une animation : generer_planche (toute une planche d\'un coup), ou exporter_planches puis importer_planche après retouche. '
  + 'Les sprites sont petits (souvent 10 à 60 pixels) : gardez la taille et le point d\'origine des originaux sauf demande contraire.';

const textResult = (text, images) => ({
  content: [{ type: 'text', text }].concat((images || []).map(data => ({ type: 'image', data, mimeType: 'image/png' }))),
});
const pageResult = r => textResult(r.text || '', r.images);
const fitArgs = a => { const o = {}; for (const k of Object.keys(FIT)) if (a[k] !== undefined) o[k] = a[k]; return o; };

async function readImageArg(a) {
  if (a.donnees_base64) return String(a.donnees_base64).replace(/^data:[^,]*,/, '');
  if (!a.chemin) throw new Error('donnez « chemin » (fichier image) ou « donnees_base64 »');
  const file = path.resolve(expandHome(String(a.chemin)));
  const st = await fsp.stat(file).catch(() => null);
  if (!st || !st.isFile()) throw new Error('fichier introuvable : ' + file);
  if (st.size > 30 * 1024 * 1024) throw new Error('image trop lourde (30 Mo maximum)');
  if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(file)) throw new Error('format non pris en charge (PNG, JPEG, WebP, GIF, BMP)');
  return (await fsp.readFile(file)).toString('base64');
}

function sheetPrompt(meta, description, a) {
  const lines = [
    'This image is a sprite sheet from the classic 1996 PC strategy game "The Settlers II" (' + [meta.category, meta.label].filter(Boolean).join(' — ') + '): '
      + 'a grid of separate small sprites (often animation frames) on a flat magenta (#FF00FF) background.',
    'Redraw every sprite of this sheet: ' + description,
    'Keep EXACTLY the same layout: the same grid, the same number of sprites, each sprite at the same position and about the same size, the same pose and orientation as the sprite it replaces, frames of an animation consistent with each other.',
    'Keep the art style of the game: low-resolution hand-painted pixel art, three-quarter top-down view, light from the top-left, muted natural colours.',
    'Keep the flat solid magenta (#FF00FF) background between and around the sprites. No text, no labels, no grid lines, no frame, no drop shadow.',
  ];
  if (meta.types.includes('bitmap_player') && a.couleur_joueur !== 'aucune')
    lines.push('Parts that show the owner\'s team colour (flags, banners, clothing trims) must be saturated pure blue (#2050FF); use no other strong blue.');
  if (a.style) lines.push('Additional style notes: ' + a.style);
  return lines.join('\n');
}

async function writeSheetFiles(dir, sheets) {
  const written = [];
  for (const s of sheets) {
    const base = path.resolve(dir, s.name);
    if (!base.startsWith(path.resolve(dir) + path.sep)) continue;
    await fsp.mkdir(path.dirname(base), { recursive: true });
    await fsp.writeFile(base + '.png', Buffer.from(s.png, 'base64'));
    await fsp.writeFile(base + '.json', JSON.stringify(s.json));
    written.push(base + '.png');
  }
  return written;
}

const handlers = {
  async etat() {
    const lines = [
      'Serveur MCP s2-atelier ' + VERSION + '.',
      'Page de l\'Atelier : ' + pageUrl() + (webDir ? '' : ' — INTROUVABLE : compilez l\'Atelier (build.sh) ou lancez le serveur avec --web <dossier dist>'),
      'Génération d\'images Gemini : ' + (geminiKey() ? 'clé présente, modèle ' + GEMINI_MODEL : 'pas de clé (GEMINI_API_KEY) : generer_image indisponible'),
    ];
    if (!client) {
      lines.push('Page : NON CONNECTÉE. ' + notConnected());
      return textResult(lines.join('\n'));
    }
    const r = await page('etat', {}, 15000).catch(e => ({ text: 'erreur : ' + e.message }));
    lines.push('Page : ' + r.text);
    return textResult(lines.join('\n'));
  },
  lister_fichiers: a => page('lister_fichiers', a).then(pageResult),
  lister_images: a => page('lister_images', a).then(pageResult),
  planche_images: a => page('planche_images', a).then(pageResult),
  voir_image: a => page('voir_image', a).then(pageResult),
  palette_image: a => page('palette_image', a).then(pageResult),
  dessiner_image: a => page('dessiner_image', a).then(pageResult),
  annuler_modification: a => page('annuler_modification', a).then(pageResult),
  lister_modifications: a => page('lister_modifications', a).then(pageResult),
  ouvrir_dans_editeur: a => page('ouvrir_dans_editeur', a).then(pageResult),
  effet_3d: a => page('effet_3d', a, 600000).then(pageResult),

  async importer_image(a) {
    const data = await readImageArg(a);
    return pageResult(await page('importer_image', Object.assign({ fichier: a.fichier, image: a.image, donnees: data }, fitArgs(a))));
  },

  async generer_image(a) {
    if (!a.description) throw new Error('« description » manquante');
    if (!geminiKey()) await geminiGenerate(); // explains how to set the key
    const ref = await page('reference', { fichier: a.fichier, image: a.image });
    const prompt = generationPrompt(ref, String(a.description), a);
    const gen = await geminiGenerate(prompt, a.reference === false ? null : ref.data);
    let saved = '';
    if (a.enregistrer_brut) {
      const file = path.resolve(expandHome(String(a.enregistrer_brut)));
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, Buffer.from(gen.data, 'base64'));
      saved = '\nImage brute enregistrée : ' + file;
    }
    const fit = Object.assign({ fond: 'auto' }, fitArgs(a));
    if (ref.meta.type === 'bitmap_player' && fit.couleur_joueur === undefined) fit.couleur_joueur = 'bleu';
    const r = await page('importer_image', Object.assign({ fichier: a.fichier, image: a.image, donnees: gen.data, verbe: 'Génération (Gemini) pour' }, fit));
    return textResult('Image générée par ' + GEMINI_MODEL + ' puis adaptée au jeu. ' + r.text + saved + (gen.text ? '\nCommentaire du modèle : ' + gen.text.slice(0, 300) : ''), r.images);
  },

  async exporter_planches(a) {
    const r = await page('exporter_planches', a, 600000);
    const dir = path.resolve(expandHome(String(a.destination || 'planches')));
    const written = await writeSheetFiles(dir, r.sheets);
    const total = r.sheets.reduce((n, s) => n + s.count, 0);
    const first = r.sheets[0];
    const lines = r.sheets.slice(0, 40).map(s => '- ' + path.join(dir, s.name) + '.png (' + s.count + ' images, ' + s.width + '×' + s.height + ' px) + .json');
    return textResult(r.sheets.length + ' planches (' + total + ' images) écrites dans ' + dir + ' :\n' + lines.join('\n')
      + (r.sheets.length > 40 ? '\n… et ' + (r.sheets.length - 40) + ' autres.' : '')
      + '\nRedessinez une planche en gardant la disposition et le fond, puis importer_planche avec son .png (le .json du même nom est trouvé automatiquement).'
      + (first && first.png.length < 4e6 ? '\nAperçu ci-joint : ' + first.name + '.png' : ''),
    first && first.png.length < 4e6 ? [first.png] : []);
  },

  async importer_planche(a) {
    const pngPath = path.resolve(expandHome(String(a.chemin || '')));
    const jsonPath = a.json ? path.resolve(expandHome(String(a.json))) : pngPath.replace(/\.[^./\\]+$/, '') + '.json';
    const png = await fsp.readFile(pngPath).catch(() => { throw new Error('planche introuvable : ' + pngPath); });
    const json = await fsp.readFile(jsonPath, 'utf8').catch(() => { throw new Error('JSON de la planche introuvable : ' + jsonPath); });
    const r = await page('importer_planche', { png: png.toString('base64'), json: JSON.parse(json), couleur_joueur: a.couleur_joueur, fond: a.fond, decoupe: a.decoupe }, 600000);
    return pageResult(r);
  },

  async generer_planche(a) {
    if (!a.description) throw new Error('« description » manquante');
    if (!geminiKey()) await geminiGenerate();
    const sheet = await page('planche_generation', { fichier: a.fichier, debut: a.debut, nombre: a.nombre });
    const gen = await geminiGenerate(sheetPrompt(sheet.meta, String(a.description), a), sheet.png);
    let saved = '';
    if (a.enregistrer_brut) {
      const dir = path.resolve(expandHome(String(a.enregistrer_brut)));
      await fsp.mkdir(dir, { recursive: true });
      const stamp = sheet.meta.file.replace(/[\/\\]/g, '_') + '-' + (a.debut | 0);
      await fsp.writeFile(path.join(dir, stamp + '-avant.png'), Buffer.from(sheet.png, 'base64'));
      await fsp.writeFile(path.join(dir, stamp + '-genere.png'), Buffer.from(gen.data, 'base64'));
      await fsp.writeFile(path.join(dir, stamp + '-genere.json'), JSON.stringify(sheet.json));
      saved = '\nPlanches enregistrées dans ' + dir + ' (' + stamp + '-avant.png, -genere.png et -genere.json pour réimporter avec importer_planche)';
    }
    const hue = a.couleur_joueur !== undefined ? a.couleur_joueur : (sheet.meta.types.includes('bitmap_player') ? 'bleu' : undefined);
    const r = await page('importer_planche', { png: gen.data, json: sheet.json, couleur_joueur: hue, verbe: 'Planche générée (Gemini)' }, 600000);
    return textResult('Planche de ' + sheet.count + ' images de ' + sheet.meta.file + ' redessinée par ' + GEMINI_MODEL + ' et réimportée : ' + r.text + saved
      + (gen.text ? '\nCommentaire du modèle : ' + gen.text.slice(0, 300) : ''), r.images);
  },

  async exporter_pour_le_jeu(a) {
    const r = await page('exporter_pour_le_jeu', {}, 600000);
    const files = r.files.map(f => ({ path: f.path, data: Buffer.from(f.data, 'base64') }));
    if (!files.length) throw new Error('aucune image convertie.' + (r.text ? ' ' + r.text : ''));
    let where;
    if (a.installer) {
      const dir = path.join(rttrUserDir(), 'LSTS');
      await writeOverrides(files, dir);
      where = 'installé dans ' + dir + ' (relancez Return to the Roots pour voir les nouvelles images ; supprimez ce dossier pour revenir aux originales)'
        + (fs.existsSync(path.join(rttrUserDir(), 'CONFIG.INI')) ? '' : '\nAttention : ' + rttrUserDir() + ' ne contient pas CONFIG.INI ; Return to the Roots n\'a peut-être jamais été lancé sur cet ordinateur.');
    } else {
      const dest = path.resolve(expandHome(String(a.destination || 'rttr-pack-images.zip')));
      if (/\.zip$/i.test(dest)) {
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        await fsp.writeFile(dest, zipFiles(files.concat([{ path: 'LISEZMOI.txt', data: Buffer.from(r.readme || '', 'utf8') }])));
        where = 'écrit dans ' + dest + ' (installation : dossier LSTS à copier dans le dossier utilisateur de RTTR, ou bouton « Installer un pack d\'images » de la version navigateur)';
      } else {
        const lsts = path.basename(dest).toUpperCase() === 'LSTS' ? dest : path.join(dest, 'LSTS');
        await writeOverrides(files, lsts);
        where = 'écrit dans ' + lsts;
      }
    }
    return textResult('Pack pour le jeu : ' + r.written + ' images remplacées, ' + where + '.'
      + (r.missing && r.missing.length ? '\nIgnorés (fichiers absents de la page) : ' + r.missing.join(', ') : '') + (r.text ? '\n' + r.text : ''));
  },
};

// ---------------------------------------------------------------------------------------------------------------
// MCP over stdio (JSON-RPC 2.0, one message per line)
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const write = msg => process.stdout.write(JSON.stringify(msg) + '\n');

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return; // notification
  try {
    let result;
    switch (method) {
      case 'initialize':
        result = {
          protocolVersion: PROTOCOLS.includes(params && params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 's2-atelier', title: 'Atelier d\'assets Settlers II', version: VERSION },
          instructions: INSTRUCTIONS,
        };
        break;
      case 'ping': result = {}; break;
      case 'tools/list': result = { tools: TOOLS }; break;
      case 'tools/call': {
        const name = params && params.name, fn = handlers[name];
        if (!fn) { write({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool: ' + name } }); return; }
        try {
          result = await fn((params && params.arguments) || {});
        } catch (e) {
          result = { content: [{ type: 'text', text: 'Erreur : ' + e.message }], isError: true };
        }
        break;
      }
      case 'resources/list': result = { resources: [] }; break;
      case 'prompts/list': result = { prompts: [] }; break;
      default:
        write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } });
        return;
    }
    write({ jsonrpc: '2.0', id, result });
  } catch (e) {
    write({ jsonrpc: '2.0', id, error: { code: -32603, message: e.message } });
  }
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch (e) { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
  (Array.isArray(msg) ? msg : [msg]).forEach(m => handle(m));
});
process.stdin.on('end', () => process.exit(0));

listen(wantedPort, 10);
