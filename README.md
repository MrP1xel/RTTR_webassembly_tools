# RTTR WebAssembly Tools

Outils web pour les fichiers de *The Settlers II*, compagnons de
[RTTR_webassembly](https://github.com/MrP1xel/RTTR_webassembly) (Return to the Roots dans le navigateur).

## Extracteur d'assets

Une page web qui convertit les fichiers originaux de Settlers II dans des formats courants : PNG, WAV, MIDI,
texte, JSON. Tout se passe dans le navigateur, en **WebAssembly** : les fichiers ne sont envoyés nulle part.

> Ce dépôt ne contient aucun fichier du jeu. Il faut une installation de **The Settlers II Gold Edition**
> (en vente sur GOG.com et l'Ubisoft Store).

Le décodage utilise **libsiedler2**, la bibliothèque de Return to the Roots qui lit les formats S2. C'est le
même code que celui du jeu, compilé avec Emscripten (`extractor/s2extract.cpp`).

### Utilisation

1. Choisissez le dossier d'installation (celui qui contient `DATA` et `GFX`), ou quelques fichiers. Vous pouvez
   aussi les glisser sur la page. Les noms en minuscules (version GOG) sont acceptés.
2. Cliquez sur un fichier pour voir son contenu : galerie d'images (zoom, point d'origine), sons à écouter,
   textes.
3. **Extraire la sélection (.zip)**, ou **Extraire dans un dossier…** (Chrome/Edge : écrit directement sur le
   disque, utile pour l'installation complète).

Plusieurs workers travaillent en parallèle.

### Ce qui est converti

| Fichiers S2 | Résultat |
|---|---|
| `.LST`, `.BOB`, `.IDX`+`.DAT` (sprites, interface, bâtiments, personnages) | Un PNG RGBA par image + `info.json` (taille, point d'origine `nx`/`ny`, type). Couleur joueur : couleurs de la palette ; option *Masques couleur joueur* : `*.player.png` en plus. Ombres : noir translucide (option *Ombres brutes* pour les couleurs d'origine). `.BOB` : `links.txt` (liens corps / tête) |
| Polices (dans les `.LST`) | Un dossier `*.font/` avec un PNG par caractère |
| `.LBM`, `.BMP` (écrans, textures) | PNG avec la palette du fichier |
| `.BBM`, `.ACT` (palettes) | Nuancier PNG 16×16, `.act` (Photoshop) et liste texte |
| Sons (`SOUND.LST`…) | `.wav` |
| Musiques (`SNG_*.DAT`, XMIDI) | `.mid` (MIDI standard) + `.xmi` d'origine |
| `.ENG`, `.GER` (textes) | `.txt` en UTF-8 |
| `.SWD`, `.WLD` (cartes) | `header.json` (nom, auteur, taille, QG), chaque couche en `.bin` brut et en PNG (altitude, terrains, objets, ressources…) |

Chaque fichier donne un dossier du même nom dans l'archive : `DATA/BOBS/CARRIER.BOB/0000.png`…

Les images sans palette propre utilisent `GFX/PALETTE/PAL5.BBM` s'il fait partie de la sélection (sinon une copie
intégrée de PAL5). Une autre palette (`PAL6`, `PAL7`…) peut être choisie dans la liste.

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
| `index.html`, `worker.js` | La page et son worker |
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
extractor/s2extract.cpp   Extracteur (C++ / libsiedler2), API appelée depuis JavaScript
extractor/CMakeLists.txt  Compilation WebAssembly (ou native pour les tests)
extractor/emscripten_stubs.cpp  Remplace une fonction de libutil sans équivalent dans le navigateur
web/index.html            Page de l'outil
web/worker.js             Worker qui exécute le module WebAssembly
.github/workflows/        Compilation automatique et publication GitHub Pages optionnelle
```

## Licence

**GPL-2.0-or-later**, comme Return to the Roots et libsiedler2 dont il dépend. *The Settlers II* est une marque
de Ubisoft / Blue Byte ; ses fichiers de jeu ne font pas partie de ce projet.
