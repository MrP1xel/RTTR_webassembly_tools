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

Un assistant IA (Gemini CLI…) peut aussi piloter l'Atelier et générer des images : voir
[Assistant IA (MCP)](#assistant-ia-mcp--générer-des-assets-avec-gemini).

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

### Planches de sprites

**Planches de sprites (.zip)** met les images des fichiers cochés sur des planches (*sprite sheets*), pour les
redessiner d'un bloc, à la main ou avec une IA d'images, puis les réimporter :

- une série de planches par fichier (ou **tout ensemble**), **64 images par planche** par défaut (16 à 256, ou
  **toutes** sur une seule planche) ;
- les sprites sont **alignés sur leur point d'origine** : les étapes d'une animation se superposent (ou centrés en
  bas, au choix) ;
- **fond magenta** (pratique pour une IA, qui le garde facilement) ou transparent ; **zoom** ×1 à ×8 ;
- à côté de chaque `planche.png`, un `planche.json` dit où se trouve chaque sprite (fichier, image, case, origine).

```
settlers2-planches.zip
└── planches/
    ├── Personnages/DATA_BOBS_JOBS.BOB-01.png  + .json
    ├── Personnages/DATA_BOBS_JOBS.BOB-02.png  + .json
    ├── …
    └── LISEZMOI.txt
```

**Importer des planches…** (le `.zip`, ou des paires `.png` + `.json` de même nom) redécoupe chaque case :

- la planche peut avoir été **agrandie ou réduite**, même avec des proportions changées (cas des IA qui rendent du
  1024 × 1024) : la position de chaque case est recalculée ;
- le fond est retiré, chaque pixel prend la **couleur dominante** de son bloc, puis la **palette du jeu** ;
- un sprite garde au moins sa taille d'origine (largeur des caractères de police, animations), et peut **grandir**
  si le dessin déborde de son rectangle dans la case ;
- seules les images qui ont vraiment changé deviennent des modifications.

« Toutes les images sur une seule planche » est possible, dans la limite de 16 384 pixels de côté : pour le jeu
entier, c'est une image immense, qu'aucune IA d'images ne redessinera fidèlement. Pour une IA, préférez des planches
de 16 à 64 images, autour de 1 000 pixels (c'est ce que fait l'outil MCP `generer_planche`).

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

#### Relief 3D isométrique

Donne aux sprites d'origine du **volume et de la lumière en gardant le pixel art**, sans IA :

| Réglage | Effet |
|---|---|
| Profondeur, arrondi des bords | Bombé du volume, calculé à partir de la silhouette |
| Relief des détails | Les couleurs claires ressortent, les sombres se creusent |
| Direction et hauteur de la lumière | Lumière directionnelle (135° = haut gauche, comme dans le jeu) |
| Intensité, lumière ambiante | Force du modelé |
| Ombre dans les creux, reflets | Occlusion ambiante et petits reflets sur les bosses |
| Épaisseur isométrique | 1 à 4 pixels de faces latérales assombries en bas à droite, façon voxel |
| Contour sombre | Contour d'un pixel autour du sprite |

Le résultat est ramené à la palette du jeu ; les pixels de couleur du joueur restent couleur du joueur (la lumière
choisit une teinte plus claire ou plus foncée). Une épaisseur ou un contour agrandit l'image ; le point d'origine
est ajusté pour que le sprite reste à sa place.

- **Sur une image** : bouton **✨ Relief 3D…** dans l'éditeur, avec aperçu en direct ; **Appliquer** s'annule avec
  Ctrl+Z.
- **Sur la sélection** : bouton **✨ Relief 3D sur la sélection…** : mêmes réglages, aperçu avant / après sur le
  fichier affiché, puis application à toutes les images des fichiers cochés. Par défaut, il part des images
  d'origine et laisse de côté les ombres, les **polices** (une épaisseur décalerait le texte) et les **images
  sans transparence** (écrans, textures) ; des cases permettent de les inclure.

C'est un effet de relief, pas une vraie 3D : la vue reste celle des sprites d'origine (on ne peut pas tourner un
personnage). Pour une transformation plus profonde, voir `generer_planche` avec Gemini.

#### Aperçu en jeu

Le bouton **🎮** (sous chaque image, dans l'aperçu agrandi, dans l'éditeur, ou en cliquant sur un aperçu de la
fenêtre « Relief 3D sur la sélection ») montre l'image **comme le jeu la dessine**, original et version modifiée côte
à côte :

- la **couleur du joueur** choisi (bleu, jaune, rouge, violet, noir, vert, blanc) est appliquée comme dans
  Return to the Roots : le gris des pixels « joueur » multiplié par la couleur du joueur ;
- l'**ombre** du sprite (l'image suivante du fichier quand c'est une ombre : bâtiments, arbres…) en noir à 25 % ;
- le sprite est posé sur son **point d'origine**, sur un **terrain** au choix (prairie, steppe, désert, neige…,
  approximatif) ;
- taille **réelle** (×1) ou agrandie, et **animation** de cette image et des suivantes du fichier.

Depuis l'éditeur, l'aperçu montre l'état en cours, y compris un relief 3D en train d'être réglé.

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

## Assistant IA (MCP) : générer des assets avec Gemini

L'Atelier a un **serveur MCP** (`mcp/server.mjs`, copié dans `dist/mcp-server.mjs`) : un assistant IA qui parle
MCP, comme **Gemini CLI** (ou Claude Code), peut parcourir les images du jeu, les regarder, en **générer de nouvelles
avec le modèle d'images de Gemini**, en dessiner, et exporter le pack pour le jeu. Tout ce que fait l'assistant
apparaît en direct dans la page, où vous pouvez retoucher le résultat dans l'éditeur.

```
Gemini CLI ──MCP (stdio)──► mcp-server.mjs ──► page de l'Atelier (http://127.0.0.1:7311)
                                  │                 fichiers du jeu, éditeur, conversion
                                  └──► API Gemini (génération d'images)
```

### Mise en place

1. **Node.js 18 ou plus récent**. Le serveur n'a aucune dépendance à installer.
2. **L'Atelier compilé** : `./build.sh` (ou le contenu de `s2extract-web.zip` de la release `latest`). Le serveur
   sert le dossier où il se trouve (`dist/mcp-server.mjs`) ; sinon, indiquez-le avec `--web <dossier dist>`.
3. **Clé API Gemini** pour la génération d'images (facultative : sans clé, tout le reste fonctionne) : créez-la
   dans Google AI Studio et mettez-la dans la variable d'environnement `GEMINI_API_KEY`.
4. **Déclarez le serveur à Gemini CLI**, dans `~/.gemini/settings.json` (ou `.gemini/settings.json` du projet) :

   ```json
   {
     "mcpServers": {
       "s2-atelier": {
         "command": "node",
         "args": ["/chemin/vers/RTTR_webassembly_tools/dist/mcp-server.mjs"],
         "env": { "GEMINI_API_KEY": "$GEMINI_API_KEY" },
         "timeout": 300000
       }
     }
   }
   ```

   Avec Claude Code : `claude mcp add s2-atelier -- node /chemin/vers/dist/mcp-server.mjs`.
5. Lancez `gemini`, puis ouvrez **http://127.0.0.1:7311/** dans votre navigateur et choisissez le dossier de
   Settlers II. Le bandeau « IA connectée » apparaît en haut de la page.

Demandez ensuite, par exemple :

> Montre-moi les porteurs de JOBS.BOB, puis génère une version viking du bûcheron en gardant la même pose,
> et exporte le pack pour le jeu en l'installant directement.

> Fais redessiner par planches de 16 toutes les images de CARRIER.BOB en style viking, puis installe le pack.

Pour une série d'images (animation, peuple entier), `generer_planche` envoie au modèle une planche de 16 à 64
sprites alignés sur fond magenta (environ 1 024 pixels) et réimporte chaque case : les étapes restent cohérentes
entre elles. `exporter_planches` + `importer_planche` permettent aussi de passer par un autre outil d'images.

### Outils MCP

| Outil | Rôle |
|---|---|
| `etat` | Adresse de la page, page connectée ou non, fichiers chargés, clé Gemini présente |
| `lister_fichiers` | Fichiers du jeu par catégorie, avec leur contenu |
| `lister_images` | Images modifiables d'un fichier : identifiant, taille, origine, type, modifiée ou non |
| `planche_images` | Planche de 100 images au plus, avec leurs identifiants (l'assistant la voit) |
| `voir_image` | Une image agrandie, avec son point d'origine (version modifiée ou d'origine) |
| `palette_image` | Couleurs utilisables (palette du jeu, couleur du joueur) |
| `generer_image` | Génère une image avec Gemini, l'image actuelle servant de référence de style, puis l'adapte au jeu |
| `importer_image` | Remplace une image par un fichier de l'ordinateur (PNG, JPEG, WebP…), adapté au jeu |
| `exporter_planches` | Planches de sprites (PNG + JSON) d'un fichier, d'une catégorie ou de tout, écrites sur le disque, avec un aperçu de la première |
| `importer_planche` | Réimporte une planche redessinée (même agrandie ou déformée) : chaque case devient une modification |
| `generer_planche` | Fait redessiner par Gemini toute une planche d'un fichier (16 images par défaut, 64 au plus) selon une consigne, puis la réimporte : plus cohérent pour une animation ou une série |
| `effet_3d` | Relief 3D isométrique (volume, lumière, épaisseur, contour) sur une image ou un fichier entier |
| `dessiner_image` | Dessine en pixel art : une grille de caractères et une légende (`a=37`, `b=#ff8800`, `.=transparent`, `P=joueur2`) ; remplace l'image ou dessine par-dessus à une position |
| `annuler_modification` | Remet une image à l'original |
| `lister_modifications` | Toutes les images modifiées |
| `ouvrir_dans_editeur` | Ouvre l'éditeur de la page sur une image, pour une retouche à la main |
| `exporter_pour_le_jeu` | Pack pour RTTR : `.zip`, dossier, ou `installer: true` pour l'écrire directement dans le dossier utilisateur de RTTR (`~/.s25rttr/LSTS`, `Saved Games\Return To The Roots\LSTS`…) |

Les images s'identifient comme dans `pack.json` : `"42"`, ou `"0/42"` dans un `.BOB` ou une police. Les fichiers
se désignent par leur chemin (`DATA/BOBS/JOBS.BOB`) ou leur nom seul (`JOBS.BOB`).

### Adaptation des images générées ou importées

Une image venue d'ailleurs (générée, dessinée dans un autre logiciel) est adaptée au jeu :

1. le **fond** est rendu transparent : couleur des bords (`fond: "auto"`), une couleur donnée (`"#ff00ff"`) ou
   aucun (`"aucun"`) ; pour la génération, le modèle reçoit la consigne d'un fond magenta uni ;
2. le sujet est **recadré**, puis réduit à la taille du sprite d'origine (`ajustement: "contenir"`), posé en bas
   (`ancrage: "bas"`) ; `largeur`, `hauteur`, `marge`, `nx`, `ny` changent la taille et le point d'origine ;
3. les couleurs sont **ramenées à la palette** du jeu ; pour les images avec couleur du joueur, la teinte choisie
   (`couleur_joueur: "bleu"`, par défaut pour la génération) devient la couleur du joueur, en 4 nuances.

Le résultat est enregistré comme modification (visible dans la page) et renvoyé en aperçu à l'assistant.
`enregistrer_brut` garde aussi l'image générée telle quelle.

### Génération : réglages

| Variable d'environnement | Rôle | Défaut |
|---|---|---|
| `GEMINI_API_KEY` (ou `GOOGLE_API_KEY`) | Clé de l'API Gemini | — |
| `S2_GEMINI_MODEL` | Modèle d'images | `gemini-2.5-flash-image` |
| `S2_GEMINI_ENDPOINT` | Adresse de l'API | `https://generativelanguage.googleapis.com/v1beta` |
| `S2_ATELIER_PORT` | Port de la page (ou option `--port`) | `7311` (le suivant libre si occupé) |

Options du serveur : `--port <n>`, `--web <dossier>`, `--open` (ouvre la page dans le navigateur au démarrage).

L'appel au modèle d'images suit l'API `generateContent` de Gemini (texte + image de référence en entrée, image en
sortie). Il a été testé avec un faux service local, pas avec la vraie API : si Google change le nom du modèle,
réglez `S2_GEMINI_MODEL`.

### Sécurité

- La page et le pont n'écoutent que sur `127.0.0.1`.
- Le pont exige un jeton aléatoire que seule la page servie par le serveur peut lire ; les requêtes d'une autre
  adresse sont refusées. Un autre site ouvert dans le navigateur ne peut donc pas piloter l'Atelier.
- La clé Gemini reste dans le serveur (jamais envoyée à la page).
- `importer_image` lit les fichiers image désignés par l'assistant ; `exporter_pour_le_jeu` et `enregistrer_brut`
  écrivent là où il l'indique. Gemini CLI demande confirmation avant chaque appel d'outil, sauf si le serveur est
  marqué `"trust": true`.

---

## Récupérer la page prête à l'emploi (git)

Le dossier **`site/`** du dépôt contient la page compilée (WebAssembly compris), mise à jour automatiquement par
GitHub Actions à chaque modification. Pas besoin de compiler :

```bash
git clone https://github.com/MrP1xel/RTTR_webassembly_tools.git
cd RTTR_webassembly_tools/site
python3 -m http.server 8080
```

Sous Windows : `py -m http.server 8080`. Ouvrez ensuite <http://localhost:8080/>.

Pour récupérer la dernière version :

```bash
cd RTTR_webassembly_tools
git pull
```

puis rechargez la page avec Ctrl+F5. Vos images modifiées sont gardées dans le navigateur et ne sont pas touchées
par la mise à jour. Le serveur MCP (facultatif) est aussi dans ce dossier : `site/mcp-server.mjs`.

La même page est aussi dans la release `latest` (`s2extract-web.zip`).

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
| `sheets.js` | Planches de sprites (export, réimport) |
| `relief.js`, `relief-ui.js` | Relief 3D isométrique |
| `ingame.js` | Aperçu en jeu |
| `bridge.js`, `mcp-server.mjs` | Pont et serveur MCP pour les assistants IA |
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
site/                     Page compilée, prête à servir (mise à jour par GitHub Actions)
CHANGELOG.md              Journal des modifications
extractor/s2extract.cpp   Extraction et reconversion au format du jeu (C++ / libsiedler2), appelées depuis JavaScript
extractor/CMakeLists.txt  Compilation WebAssembly (ou native pour les tests)
extractor/emscripten_stubs.cpp  Remplace une fonction de libutil sans équivalent dans le navigateur
web/index.html, app.js    Page de l'outil (app.css : styles)
web/categories.js         Classement des fichiers du jeu par catégorie
web/editor.js             Éditeur d'images
web/zip.js, store.js      Lecture/écriture .zip, modifications gardées dans le navigateur (IndexedDB)
web/worker.js             Worker qui exécute le module WebAssembly
web/relief.js, relief-ui.js  Relief 3D isométrique (moteur, fenêtre « sur la sélection »)
web/ingame.js             Aperçu en jeu (couleur du joueur, ombre, terrain, animation)
web/sheets.js             Planches de sprites : export PNG + JSON, réimport d'une planche redessinée
web/bridge.js             Pont entre la page et le serveur MCP (exécute les outils de l'assistant)
mcp/server.mjs            Serveur MCP (Node.js, sans dépendance) : outils, page sur 127.0.0.1, API Gemini
.github/workflows/        Compilation automatique et publication GitHub Pages optionnelle
```

## Licence

**GPL-2.0-or-later**, comme Return to the Roots et libsiedler2 dont il dépend. *The Settlers II* est une marque
de Ubisoft / Blue Byte ; ses fichiers de jeu ne font pas partie de ce projet.
