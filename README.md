# RTTR WebAssembly Tools

Outils web pour les fichiers de *The Settlers II*, compagnons de
[RTTR_webassembly](https://github.com/MrP1xel/RTTR_webassembly) (Return to the Roots dans le navigateur).

## Atelier d'assets

Une page web pour **extraire, classer et retoucher** les images de *The Settlers II*, puis les **utiliser dans
Return to the Roots**. Tout se passe dans le navigateur, en **WebAssembly** : les fichiers ne sont envoyés nulle
part. Testé avec les fichiers originaux du jeu.

> Ce dépôt ne contient aucun fichier du jeu. Il faut une installation de **The Settlers II Gold Edition**
> (en vente sur GOG.com et l'Ubisoft Store).

Le décodage et la reconversion utilisent **libsiedler2**, la bibliothèque de Return to the Roots qui lit et
écrit les formats S2. C'est le même code que celui du jeu, compilé avec Emscripten (`extractor/s2extract.cpp`).
Les évolutions sont listées dans [CHANGELOG.md](CHANGELOG.md).

Le parcours en trois étapes :

1. **Extraire** : charger le jeu, parcourir les images par catégorie, enregistrer un PNG ou un pack complet ;
2. **Retoucher** : dans l'éditeur intégré, ou avec un autre logiciel puis réimporter le pack ;
3. **Jouer** : exporter un pack de remplacement et l'installer dans Return to the Roots.

### Charger les fichiers

- **Choisir le dossier…** : le dossier d'installation (celui qui contient `DATA` et `GFX`). Tout ce qui précède
  `DATA/` ou `GFX/` dans les chemins est ignoré, on peut donc choisir le dossier parent.
- **Choisir des fichiers…** : quelques fichiers seulement.
- **Glisser-déposer** un dossier ou des fichiers sur la zone d'accueil.
- **Essayer avec des fichiers d'exemple** : visible seulement si la page est publiée avec un dossier `demo/`
  (voir [Fichiers d'exemple](#fichiers-dexemple)).

Les noms en minuscules (version GOG) sont acceptés. Les fichiers `.IDX` sont lus avec leur `.DAT`. Formats
reconnus : `.LST`, `.BOB`, `.IDX`/`.DAT`, `.BBM`, `.LBM`, `.ACT`, `.BMP`, `.SWD`, `.WLD`, `.ENG`, `.GER`, `.INI`.

### Catégories

La liste de gauche range les fichiers par catégorie, avec une description de chacun :

| Catégorie | Fichiers du jeu |
|---|---|
| 🧑 Personnages | `BOBS/CARRIER.BOB` (porteurs), `BOBS/JOBS.BOB` (ouvriers et métiers), `CBOB/ROM_BOBS.LST` (soldats, animaux, ânes, animations), `BOBS/BOAT.LST` (bateaux) |
| 🏠 Bâtiments | `MBOB/AFR_Z`, `JAP_Z`, `ROM_Z`, `VIK_Z` (africains, japonais, romains, vikings ; versions hiver `W*_Z`), `MIS0BOBS`…`MIS5BOBS` (missions) |
| 🌲 Paysage et décors | `MAP_0_Z` (terres vertes), `MAP_1_Z` (désert), `MAP_2_Z` (hiver) : arbres, pierres, champs, drapeaux ; `GFX/TEXTURES` (terrain) |
| 🖱️ Interface | `IO/IO.DAT` (boutons, fenêtres, icônes), `RESOURCE.DAT` (polices, curseurs), `MBOB/*_ICON.LST` (icônes des bâtiments), fichiers de l'éditeur de cartes |
| 🖼️ Illustrations | `GFX/PICS` (écrans), `GFX/PICS/MISSION`, `BOOT_Z.LST` |
| 🔊 Sons et musiques | `SOUNDDAT/SOUND.LST` (effets), `SOUNDDAT/SNG` (musique) |
| 🗺️ Cartes | `MAPS` (campagne), `MAPS2` (continents), `MAPS3`, `MAPS4` |
| 📜 Textes | `.ENG` (anglais), `.GER` (allemand) |
| 🎨 Palettes | `GFX/PALETTE` |
| 📦 Autres | le reste |

Le classement se fait par fichier : un fichier qui mélange plusieurs sortes d'images (`ROM_BOBS.LST` : soldats,
animaux, ânes…) est rangé en entier dans une seule catégorie. Les règles sont dans `web/categories.js`.

Dans la liste :
- **Filtrer** par nom de fichier ou par description (« romains », « JOBS », « .LBM »…) ;
- cases à cocher par fichier et par catégorie, boutons **Tout** / **Aucun** : elles définissent la sélection
  extraite par **Pack de la sélection** ;
- badge **n modif.** sur les fichiers qui contiennent des images modifiées ;
- après une extraction, ✓ (réussi) ou ✗ (échec, détail dans le **Journal**).

### Aperçu d'un fichier

Un clic sur un fichier l'extrait et affiche son contenu :

- **images** en galerie, sur damier (transparence visible), avec leur taille. Chaque image a :
  - **⬇ PNG** : l'enregistrer seule ;
  - **✎** : l'ouvrir dans l'éditeur (images modifiables : sprites, polices, écrans, textures) ;
  - un clic sur la vignette ouvre l'**aperçu agrandi** (zoom ×1 à ×8, taille, point d'origine `nx`/`ny`, type,
    boutons Télécharger et Modifier) ;
  - les images modifiées sont affichées dans leur version modifiée, avec le badge **modifié** ;
- **sons** et musiques avec un lecteur audio ;
- **textes** affichés directement ;
- autres fichiers produits (`info.json`, `.mid`, `.bin`…) en liens ;
- **Ce fichier (.zip)** : tout le contenu du fichier affiché.

L'aperçu montre les 800 premières images d'un fichier ; le `.zip` contient toujours tout.

Réglages en haut de page :
- **Palette** : palette des images qui n'ont pas la leur. Par défaut `GFX/PALETTE/PAL5.BBM` s'il est dans la
  sélection, sinon une copie intégrée de PAL5. `PAL6`, `PAL7`, `PALETTI*`… peuvent être choisies ;
- **Masques couleur joueur** : ajoute `*.player.png`, la zone de couleur du joueur (blanc, la teinte en niveaux de
  gris) ;
- **Ombres brutes** : garde les couleurs d'origine des ombres au lieu du noir translucide.

### Formats produits

| Fichiers S2 | Résultat |
|---|---|
| `.LST`, `.BOB`, `.IDX`+`.DAT` (sprites) | Un PNG RGBA par image (`0042.png`, ou `0042_nom.png` si l'image a un nom) + `info.json` par dossier : index, type, taille, point d'origine `nx`/`ny`, empreinte `crc`. Couleur du joueur : couleurs de la palette. Ombres : noir translucide. `.BOB` : sous-dossier `0000.bob/` et `links.txt` (liens corps / tête) |
| Polices (dans les `.LST`) | Un dossier `0001.font/` avec un PNG par caractère |
| `.LBM`, `.BMP` (écrans, textures) | PNG, et sa palette propre en `.palette.act` |
| `.BBM`, `.ACT` (palettes) | Nuancier PNG 16×16, `.act` (Photoshop) et liste texte `index R G B` |
| Sons (`SOUND.LST`) | `.wav` |
| Musiques (`SNG_*.DAT`, XMIDI) | `.mid` (MIDI standard) + `.xmi` d'origine |
| `.ENG`, `.GER` (textes) | `.txt` en UTF-8 |
| `.SWD`, `.WLD` (cartes) | `header.json` (nom, auteur, taille, monde, joueurs, QG) ; chaque couche en `.bin` brut et en PNG (altitude, terrains, routes, objets, animaux, ressources, ombres…) |

### 1. Extraire un pack

**Pack de la sélection (.zip)** extrait tous les fichiers cochés, en parallèle (jusqu'à 4 workers), avec une
barre de progression, un bouton **Annuler** et un journal. **Dans un dossier…** (Chrome, Edge) écrit la même
chose directement sur le disque, utile pour l'installation complète.

```
settlers2-pack.zip
├── Personnages/DATA/BOBS/JOBS.BOB/0000.bob/0001.png …
├── Bâtiments/DATA/MBOB/ROM_Z.LST/0042.png …
├── …
├── pack.json       (une entrée par image modifiable)
└── LISEZMOI.txt    (comment retoucher le pack)
```

Les images déjà modifiées dans l'outil sont mises dans le pack dans leur version modifiée.

`pack.json` décrit chaque image modifiable : fichier du jeu (`s`), image dans ce fichier (`i`, par exemple `42` ou
`0/42` dans un BOB ou une police), type (`t`), taille (`w`, `h`), point d'origine (`nx`, `ny`) et d'origine
(`o`), empreinte des pixels d'origine (`c`), empreinte du PNG (`z`), image déjà modifiée (`e`).

### 2. Retoucher

#### Dans l'éditeur

Le bouton ✎ ouvre l'éditeur :

| Outil | Raccourci | Effet |
|---|---|---|
| ✏️ Crayon | B | Dessine avec la couleur choisie (taille 1, 2, 3, 5 ou 8) |
| 🧽 Gomme | E | Rend transparent |
| 🪣 Remplissage | G | Remplit la zone de même couleur |
| 💧 Pipette | I | Prend la couleur d'un pixel |
| 📏 Ligne | L | Trace une ligne (aperçu pendant le tracé) |
| ⬛ Rectangle | R | Rectangle plein |
| 🎯 Origine | O | Place le point d'origine `nx`/`ny` (croix rouge) |

- Annuler / rétablir : **Ctrl+Z** / **Ctrl+Y** (ou Ctrl+Maj+Z), jusqu'à 100 étapes ;
- zoom : **+** / **−**, Ctrl+molette, bouton ⤢ (ajuster), ou valeur 1 à 32 ; grille au-delà de ×6 ;
- **miroir** horizontal ⇋ et vertical ⇵ ;
- `nx` / `ny` saisis au clavier ; **largeur / hauteur** + **Redimensionner** (ancré en haut à gauche) ;
- **Importer un PNG…** : remplace l'image (2048 × 2048 maximum), couleurs ramenées à la palette ;
- **Télécharger le PNG** ; **Image d'origine** (annulable) ;
- **Enregistrer** ; si l'image redevient identique à l'originale, la modification est supprimée ;
- **Fermer** ou Échap ; avec des modifications non enregistrées, un second clic confirme (« Fermer sans
  enregistrer ? »).

La **palette** à droite ne propose que les couleurs que le jeu sait afficher, pour que l'image revienne au
format du jeu sans perte :
- **Transparent** ;
- **Couleur du joueur** (4 teintes), pour les images qui en ont (personnages, bâtiments, drapeaux…) : ces pixels
  prennent la couleur de chaque joueur en partie ;
- les couleurs de la palette de l'image (celle de l'écran pour un `.LBM`) ;
- pour une **ombre**, seulement *Ombre* et *Transparent* : seule la forme compte.

#### Avec un autre logiciel

Retouchez les PNG du pack (en gardant leur nom), puis **Importer un pack retouché…**. L'outil compare chaque image
à l'originale grâce aux empreintes de `pack.json` et ne garde que celles qui ont changé ; une image remise comme
à l'origine annule sa modification. Pour déplacer un point d'origine, changez `nx` / `ny` dans `pack.json`. Le
`.zip` peut être recompressé et le pack placé dans un sous-dossier ; `pack.json` doit rester présent. Les couleurs
hors palette seront remplacées par la plus proche à l'export.

#### Images modifiées

Les modifications sont gardées dans le navigateur (IndexedDB) et retrouvées à la visite suivante.
**✎ Images modifiées** (au-dessus de la liste) les montre toutes, par fichier : ouvrir le fichier, télécharger
le PNG, revenir à l'original (↺), ou **Annuler toutes les modifications** (second clic pour confirmer).

### 3. Exporter pour le jeu

**Exporter pour le jeu (n)** convertit les images modifiées dans leur format d'origine (image avec couleur du
joueur, RLE, ombre, caractère de police, image de BOB…) et produit `rttr-pack-images.zip` :

```
LSTS/ROM_BOBS.LST/2.player.nx9.ny0.bmp
LSTS/ROM_Z.LST/4.shadow.nx52.ny61.bmp
LSTS/SETUP010.LBM/0.nx0.ny0.bmp
LISEZMOI.txt
```

C'est le format des remplacements de Return to the Roots (celui de son outil `lstpacker`) : un dossier par
fichier du jeu, une image BMP par image remplacée, nommée `<index>[.player|.rle|.shadow].nx<X>.ny<Y>.bmp`. RTTR
charge les images de `<données utilisateur>/LSTS/<FICHIER>/` à la place des originales, sans modifier les
fichiers du jeu. Les fichiers d'origine doivent être dans la sélection pour l'export (ils servent à retrouver
le type et la palette de chaque image).

Installation :
- **RTTR installé** : copiez le dossier `LSTS` dans le dossier des données utilisateur (celui qui contient
  `CONFIG.INI`) :
  - Windows : `%USERPROFILE%\Saved Games\Return To The Roots` (« Parties enregistrées ») ;
  - Linux : `~/.s25rttr` ;
  - macOS : `~/Library/Application Support/Return To The Roots` ;
- **Version navigateur** ([RTTR_webassembly](https://github.com/MrP1xel/RTTR_webassembly)) : bouton
  **Installer un pack d'images** sur la page du jeu (branche `pack-images`, en attente de fusion).

Supprimez le dossier `LSTS` (ou **Retirer le pack**) pour revenir aux images d'origine.

### Limites

- Seules les **images** se retouchent et se renvoient au jeu ; sons, musiques, textes et cartes s'extraient
  seulement.
- Les images à l'intérieur d'un BOB ne sont modifiables que dans un fichier `.BOB` (où le BOB est le premier
  élément), comme les remplacements de RTTR le prévoient.
- La couleur (255, 0, 143) signifie « transparent » dans les fichiers lus par RTTR : elle n'est jamais utilisée
  pour un pixel visible (remplacée par la teinte la plus proche).
- Un pack exporté a été vérifié en relisant les remplacements avec libsiedler2, comme le fait RTTR ; testez vos
  retouches en jeu.

### Fichiers d'exemple

Si un fichier `demo/manifest.json` est publié à côté de la page, le bouton **Essayer avec des fichiers
d'exemple** apparaît. Format : `{"note": "…", "files": ["DATA/BOBS/JOBS.BOB", …]}` (fichiers dans `demo/`), ou
`{"path": "…", "base64": "…"}` pour intégrer un fichier. Ne publiez pas les fichiers originaux du jeu, protégés
par le droit d'auteur.

### Dans un artefact claude.ai

La page fonctionne aussi comme artefact claude.ai (déclarez la capacité `downloads`) : les téléchargements passent
par la fonction d'enregistrement de claude.ai, qui demande confirmation et n'accepte que certains types de
fichiers (PNG, .zip, .txt, .json… mais pas .wav ni .mid). Aucune fenêtre bloquante n'est utilisée.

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
CHANGELOG.md              Journal des modifications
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
