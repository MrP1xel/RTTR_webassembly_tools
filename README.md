# RTTR WebAssembly Tools

Outils web pour les fichiers de *The Settlers II*, compagnons de
[RTTR_webassembly](https://github.com/MrP1xel/RTTR_webassembly) (Return to the Roots dans le navigateur).

## Atelier d'assets

Une page web pour extraire, classer et retoucher les images de *The Settlers II*, puis les utiliser dans
Return to the Roots. Tout se passe dans le navigateur, en **WebAssembly** : les fichiers ne sont envoyés nulle part.

> Ce dépôt ne contient aucun fichier du jeu. Il faut une installation de **The Settlers II Gold Edition**
> (en vente sur GOG.com et l'Ubisoft Store).

Le décodage et la reconversion utilisent **libsiedler2**, la bibliothèque de Return to the Roots qui lit et
écrit les formats S2. C'est le même code que celui du jeu, compilé avec Emscripten (`extractor/s2extract.cpp`).

### 1. Extraire et classer

Choisissez le dossier d'installation (celui qui contient `DATA` et `GFX`), ou glissez-le sur la page. Les fichiers
sont rangés par catégorie :

| Catégorie | Fichiers du jeu |
|---|---|
| Personnages | `CARRIER.BOB` (porteurs), `JOBS.BOB` (ouvriers), `ROM_BOBS.LST` (soldats, animaux, ânes), `BOAT.LST` |
| Bâtiments | `MBOB/AFR_Z`, `JAP_Z`, `ROM_Z`, `VIK_Z` (par peuple), `MIS*BOBS.LST` (missions) |
| Paysage et décors | `MAP_0_Z` / `MAP_1_Z` / `MAP_2_Z` (arbres, pierres, champs…), textures du terrain |
| Interface | `IO.DAT`, `RESOURCE.DAT`, icônes des bâtiments, éditeur |
| Illustrations | écrans `GFX/PICS` |
| Sons et musiques, Cartes, Textes, Palettes, Autres | le reste |

Cliquez sur un fichier pour voir son contenu. Chaque image a un bouton **⬇ PNG** pour l'enregistrer seule, et un
bouton **✎** pour la modifier.

**Pack de la sélection (.zip)** (ou **Dans un dossier…** avec Chrome/Edge) extrait tous les fichiers cochés :
`<Catégorie>/<fichier du jeu>/0042.png`… avec un `info.json` par dossier et un `pack.json` à la racine.

| Fichiers S2 | Résultat |
|---|---|
| `.LST`, `.BOB`, `.IDX`+`.DAT` (sprites) | Un PNG RGBA par image + `info.json` (taille, point d'origine `nx`/`ny`, type). Option *Masques couleur joueur* : `*.player.png` en plus. Ombres : noir translucide (option *Ombres brutes*). `.BOB` : `links.txt` |
| Polices (dans les `.LST`) | Un PNG par caractère |
| `.LBM`, `.BMP` | PNG (+ palette propre en `.act`) |
| `.BBM`, `.ACT` (palettes) | Nuancier PNG, `.act` et liste texte |
| Sons, musiques | `.wav`, `.mid` (+ `.xmi`) |
| Textes, cartes | `.txt` UTF-8 ; `header.json` et couches en PNG et `.bin` |

### 2. Retoucher

- **Dans le navigateur** : le bouton ✎ ouvre l'éditeur. Outils : crayon, gomme, remplissage, pipette, ligne,
  rectangle, point d'origine ; taille du pinceau, miroirs, zoom, grille, annuler/rétablir, redimensionner, importer
  un PNG. Les couleurs sont celles de la palette du jeu (plus les 4 teintes de la couleur du joueur pour les
  personnages et bâtiments), pour que l'image revienne au format du jeu sans perte. Les modifications sont
  gardées dans le navigateur (liste **Images modifiées**).
- **Avec un autre logiciel** : retouchez les PNG du pack, puis **Importer un pack retouché…**. L'outil compare
  chaque image à l'original (empreinte dans `pack.json`) et ne garde que celles qui ont changé. Les couleurs hors
  palette sont remplacées par la plus proche. Le point d'origine se change dans `pack.json` (`nx`, `ny`).

### 3. Exporter pour le jeu

**Exporter pour le jeu** convertit les images modifiées au format d'origine (image avec couleur du joueur, RLE,
ombre…) et produit `rttr-pack-images.zip` :

```
LSTS/ROM_BOBS.LST/2.player.nx9.ny0.bmp
LSTS/ROM_Z.LST/4.shadow.nx52.ny61.bmp
LISEZMOI.txt
```

C'est le format des remplacements de Return to the Roots (celui de son outil `lstpacker`) : RTTR charge les
images de `<données utilisateur>/LSTS/<FICHIER>/` à la place des originales, sans toucher aux fichiers du jeu.

- **RTTR installé** : copiez le dossier `LSTS` dans le dossier des données utilisateur (celui qui contient
  `CONFIG.INI`) : `%USERPROFILE%\Saved Games\Return To The Roots` sous Windows, `~/.s25rttr` sous Linux,
  `~/Library/Application Support/Return To The Roots` sous macOS.
- **Version navigateur** ([RTTR_webassembly](https://github.com/MrP1xel/RTTR_webassembly)) : bouton
  **Installer un pack d'images** sur la page du jeu.

Supprimez le dossier `LSTS` (ou **Retirer le pack**) pour revenir aux images d'origine.

---

## Compiler

Linux (ou WSL sous Windows) :

```bash
sudo apt install git cmake ninja-build python3 curl xz-utils
```

```bash
git clone https://github.com/MrP1xel/RTTR_webassembly_tools.git
cd RTTR_webassembly_tools
./build.sh
python3 -m http.server -d dist 8080
```

Puis ouvrez <http://localhost:8080/>. La page doit être servie en HTTP : l'ouvrir depuis le disque (`file://`)
ne fonctionne pas.

Le script :

1. installe Emscripten dans `work/emsdk` si `emcc` n'est pas disponible (version testée : **7.0.1**) ;
2. récupère `libsiedler2`, `libutil` et `libendian` (dépôts de Return to the Roots) dans `work/libs`, aux versions
   fixées dans `build.sh` ;
3. compile Boost 1.86 (filesystem, iostreams, nowide) pour WebAssembly dans `work/deps`, une seule fois ;
4. compile l'extracteur et assemble `dist/`.

La première compilation prend environ 10 minutes (surtout Boost), les suivantes moins d'une minute.

| Option | Rôle | Défaut |
|---|---|---|
| `--work DIR` | Dossier de travail | `./work` |
| `--out DIR` | Dossier final à héberger | `./dist` |
| `--emsdk VERSION` | Version d'Emscripten installée si `emcc` est absent | `7.0.1` |
| `--clean` | Recompile l'extracteur depuis zéro (garde Boost et emsdk) | désactivé |

Autres versions des bibliothèques : `LIBSIEDLER2_REF=master LIBUTIL_REF=master ./build.sh`.

### Résultat (`dist/`)

| Fichier | Contenu |
|---|---|
| `index.html`, `app.js`, `app.css` | La page |
| `editor.js`, `categories.js`, `zip.js`, `store.js` | Éditeur, classement, lecture/écriture .zip, stockage des modifications |
| `worker.js` | Worker qui exécute le module WebAssembly |
| `s2extract.js`, `s2extract.wasm` | L'extracteur (~400 Ko) |
| `VERSION.txt` | Versions compilées |

C'est un site statique : n'importe quel serveur web convient (GitHub Pages, nginx…).

### Outil en ligne de commande (tests)

Sans Emscripten, `extractor/` se compile en outil natif (Boost et zlib installés, sources récupérées par
`build.sh` dans `work/libs`) :

```bash
sudo apt install libboost-filesystem-dev libboost-iostreams-dev libboost-nowide-dev zlib1g-dev
cmake -S extractor -B work/build-native -G Ninja -DRTTR_LIBS_DIR="$PWD/work/libs"
cmake --build work/build-native
work/build-native/s2extract DATA/BOBS/CARRIER.BOB sortie/ [palette.bbm]
# Remplacements pour RTTR : une ligne par image « item<TAB>largeur<TAB>hauteur<TAB>nx<TAB>ny<TAB>fichier.rgba »
work/build-native/s2extract --overrides DATA/BOBS/CARRIER.BOB images.txt LSTS/CARRIER.BOB [palette.bbm]
```

## Automatisation (GitHub Actions)

`.github/workflows/build.yml` exécute `build.sh` à chaque modification sur `main` (ou à la demande : onglet
**Actions** → *Build extractor* → **Run workflow**).

- Le dossier `dist/` est joint à chaque exécution (artefact `s2extract-web`) et à la release `latest`
  (`s2extract-web.zip`).
- **Publication en ligne (optionnelle)** : activez GitHub Pages dans **Settings → Pages → Source : GitHub
  Actions**. L'outil est alors en ligne sur `https://<utilisateur>.github.io/RTTR_webassembly_tools/`.

## Structure du dépôt

```
build.sh                  Compilation complète → dist/
extractor/s2extract.cpp   Extraction et reconversion au format du jeu (C++ / libsiedler2), appelées depuis JavaScript
extractor/CMakeLists.txt  Compilation WebAssembly (ou native pour les tests)
extractor/emscripten_stubs.cpp  Remplace une fonction de libutil sans équivalent dans le navigateur
web/index.html, app.js    Page de l'outil (app.css : styles)
web/categories.js         Classement des fichiers du jeu par catégorie
web/editor.js             Éditeur d'images
web/zip.js, store.js      Lecture/écriture .zip, modifications gardées dans le navigateur (IndexedDB)
web/worker.js             Worker qui exécute le module WebAssembly
.github/workflows/        Compilation automatique et publication GitHub Pages optionnelle
```

## Licence

**GPL-2.0-or-later**, comme Return to the Roots et libsiedler2 dont il dépend. *The Settlers II* est une marque
de Ubisoft / Blue Byte ; ses fichiers de jeu ne font pas partie de ce projet.
