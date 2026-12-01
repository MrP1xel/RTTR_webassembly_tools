// Classification of the Settlers II files into categories (paths relative to the game folder, any case).
// The first matching rule wins. 'label' describes the content of the file.
'use strict';

const S2_CATEGORIES = [
  { id: 'characters', name: 'Personnages', icon: '🧑' },
  { id: 'buildings', name: 'Bâtiments', icon: '🏠' },
  { id: 'landscape', name: 'Paysage et décors', icon: '🌲' },
  { id: 'interface', name: 'Interface', icon: '🖱️' },
  { id: 'pictures', name: 'Illustrations', icon: '🖼️' },
  { id: 'sounds', name: 'Sons et musiques', icon: '🔊' },
  { id: 'maps', name: 'Cartes', icon: '🗺️' },
  { id: 'texts', name: 'Textes', icon: '📜' },
  { id: 'palettes', name: 'Palettes', icon: '🎨' },
  { id: 'other', name: 'Autres', icon: '📦' },
];

const NATIONS = { AFR: 'africains', JAP: 'japonais', ROM: 'romains', VIK: 'vikings' };
const GFX_SETS = { 0: 'terres vertes', 1: 'désert', 2: 'hiver' };

const S2_RULES = [
  // Characters and units
  [/(^|\/)BOBS\/CARRIER\.BOB$/, 'characters', () => 'Porteurs (toutes les marchandises)'],
  [/(^|\/)BOBS\/JOBS\.BOB$/, 'characters', () => 'Ouvriers et métiers'],
  [/(^|\/)CBOB\/ROM_BOBS\.LST$/, 'characters', () => 'Soldats, animaux, ânes et animations'],
  [/(^|\/)BOBS\/BOAT\.LST$/, 'characters', () => 'Bateaux'],
  [/(^|\/)BOBS\//, 'characters', () => 'Personnages'],
  // Buildings
  [/(^|\/)MBOB\/W?(AFR|JAP|ROM|VIK)_Z\.LST$/, 'buildings', m => 'Bâtiments ' + NATIONS[m[2]] + (/\/W[A-Z]{3}_Z/.test(m[0]) ? ' (hiver)' : '')],
  [/(^|\/)MBOB\/(AFR|JAP|ROM|VIK)_ICON\.LST$/, 'interface', m => 'Icônes des bâtiments ' + NATIONS[m[2]]],
  [/(^|\/)MBOB\//, 'buildings', () => 'Bâtiments'],
  [/(^|\/)MIS(\d)BOBS\.LST$/, 'buildings', m => 'Bâtiments et objets de la mission ' + m[2]],
  // Landscape
  [/(^|\/)MAP_(\d)_Z\.LST$/, 'landscape', m => 'Arbres, pierres, champs, drapeaux (' + (GFX_SETS[m[2]] || 'monde ' + m[2]) + ')'],
  [/(^|\/)GFX\/TEXTURES\//, 'landscape', () => 'Textures du terrain'],
  // Interface
  [/(^|\/)IO\/IO\.(IDX|DAT)$/, 'interface', () => 'Boutons, fenêtres et icônes'],
  [/(^|\/)RESOURCE\.(IDX|DAT)$/, 'interface', () => 'Polices, curseurs et éléments d\'interface'],
  [/(^|\/)EDIT[A-Z0-9_]*\.(LST|IDX|DAT)$/, 'interface', () => 'Éditeur de cartes'],
  [/(^|\/)IO\//, 'interface', () => 'Interface'],
  // Pictures
  [/(^|\/)BOOT_Z\.LST$/, 'pictures', () => 'Écran de démarrage'],
  [/(^|\/)GFX\/PICS\/MISSION\//, 'pictures', () => 'Images des missions'],
  [/(^|\/)GFX\/PICS2?\//, 'pictures', () => 'Écrans et illustrations'],
  // Sounds
  [/(^|\/)SOUNDDAT\/SNG\//, 'sounds', () => 'Musique'],
  [/(^|\/)SOUNDDAT\//, 'sounds', () => 'Effets sonores'],
  // Maps, texts, palettes
  [/(^|\/)MAPS(\d?)\//, 'maps', m => ({ '': 'Cartes de la campagne', 2: 'Cartes des continents', 3: 'Anciennes cartes', 4: 'Nouvelles cartes' }[m[2]] || 'Cartes')],
  [/\.(WLD|SWD)$/, 'maps', () => 'Carte'],
  [/\.(ENG|GER)$/, 'texts', m => (/\.GER$/.test(m.input) ? 'Texte allemand' : 'Texte anglais')],
  [/(^|\/)GFX\/PALETTE\//, 'palettes', () => 'Palette de couleurs'],
  [/\.(BBM|ACT)$/, 'palettes', () => 'Palette de couleurs'],
  [/\.(LBM|BMP)$/, 'pictures', () => 'Image'],
];

/** Returns {category, label} for a path relative to the game folder */
function classifyS2(path) {
  const up = path.toUpperCase();
  for (const [re, category, label] of S2_RULES) {
    const m = re.exec(up);
    if (m) { m.input = up; return { category, label: label(m) }; }
  }
  return { category: 'other', label: '' };
}
