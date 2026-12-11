# Journal des modifications

Toutes les évolutions notables de RTTR WebAssembly Tools. Format inspiré de
[Keep a Changelog](https://keepachangelog.com/fr/1.1.0/).

## [1.6] — 2026-12-11 — Aperçu en jeu, vitesse

### Ajouté
- **Aperçu en jeu** (🎮) : original et version modifiée côte à côte comme le jeu les dessine, couleur du joueur
  (calcul de RTTR), ombre à 25 %, point d'origine, terrain au choix, taille réelle ou agrandie, animation des images
  suivantes. Depuis une image, l'aperçu agrandi, l'éditeur (état en cours, relief compris) et la fenêtre du relief.

### Amélioré
- **Relief 3D sur la sélection environ 8 fois plus rapide** (6 000 sprites : 39 s → 5 s) : écriture groupée des
  modifications (une transaction par fichier), image d'origine décodée une seule fois, décodage en parallèle, fichier
  suivant extrait pendant le traitement, liste des fichiers mise à jour une seule fois.
- La liste « Images modifiées » se limite aux 800 premières vignettes quand il y en a des milliers.

### Corrigé
- Les badges « n modif. » de la liste parcouraient toutes les modifications pour chaque fichier (lent avec des
  milliers de modifications).

## [1.5] — 2026-12-11 — Relief 3D

### Ajouté
- **Relief 3D isométrique** en gardant le pixel art : volume calculé à partir de la silhouette et de la clarté des
  couleurs, lumière directionnelle réglable, ombre dans les creux, reflets, épaisseur isométrique façon voxel
  (1 à 4 px), contour ; palette du jeu respectée, couleur du joueur conservée en 4 teintes ; origine ajustée
  quand l'image grandit.
- Dans l'éditeur : bouton **✨ Relief 3D…** avec aperçu en direct, annulable.
- **✨ Relief 3D sur la sélection…** : aperçu avant / après, application à tous les fichiers cochés ; polices,
  ombres et images sans transparence laissées de côté par défaut.
- Outil MCP `effet_3d` (serveur MCP 1.2).

## [1.4.1] — 2026-12-11

### Corrigé
- Avec certains serveurs web (notamment `python -m http.server` sous Windows, qui envoie les `.js` comme du
  texte), le module WebAssembly ne démarrait pas : la liste des fichiers s'affichait mais cliquer sur un fichier
  ne montrait rien. Le worker et le module sont maintenant rechargés autrement si le navigateur les refuse.
- Si l'extracteur ne peut vraiment pas démarrer (fichier manquant…), un message explique pourquoi, en haut de la
  page et à la place de la galerie, au lieu de ne rien afficher.

## [1.4] — 2026-12-09 — Planches de sprites

### Ajouté
- **Planches de sprites** (*sprite sheets*) : les images des fichiers cochés sur des planches PNG + JSON, une série
  par fichier ou tout ensemble, de 16 à 256 images par planche ou toutes sur une seule, alignées sur leur point
  d'origine (animations superposables) ou centrées, fond magenta ou transparent, zoom ×1 à ×8.
- **Importer des planches** (`.zip` ou paires `.png` + `.json`) : chaque case redevient une image, même si la
  planche a été agrandie, réduite ou déformée ; fond retiré, couleur dominante par pixel, palette du jeu ; un sprite
  garde au moins sa taille d'origine et peut grandir ; seules les images changées deviennent des modifications.
- Outils MCP `exporter_planches`, `importer_planche` et `generer_planche` (Gemini redessine toute une planche d'un
  coup, puis elle est réimportée). Serveur MCP en version 1.1.

## [1.3] — 2026-12-06 — Assistant IA (MCP)

### Ajouté
- **Serveur MCP** `mcp/server.mjs` (Node.js, sans dépendance), copié dans `dist/mcp-server.mjs` : un assistant IA
  (Gemini CLI, Claude Code…) pilote l'Atelier ouvert dans le navigateur, servi par le serveur sur
  `http://127.0.0.1:7311`.
- Outils : `etat`, `lister_fichiers`, `lister_images`, `planche_images`, `voir_image`, `palette_image`,
  `generer_image`, `importer_image`, `dessiner_image`, `annuler_modification`, `lister_modifications`,
  `ouvrir_dans_editeur`, `exporter_pour_le_jeu`. Les images sont renvoyées à l'assistant (aperçus, planches).
- **Génération d'images avec Gemini** (`generer_image`) : l'image actuelle sert de référence de style ; le
  résultat est détouré, recadré, réduit à la taille du sprite et ramené à la palette, avec la couleur du joueur
  (4 nuances) pour les personnages et bâtiments. Modèle et adresse réglables (`S2_GEMINI_MODEL`,
  `S2_GEMINI_ENDPOINT`).
- **Dessin en pixel art** par l'assistant (grille de caractères + légende), en remplacement ou par-dessus l'image.
- **Import d'une image du disque** adaptée au jeu (même traitement que la génération).
- **Export pour le jeu** par l'assistant : `.zip`, dossier, ou installation directe dans le dossier utilisateur
  de RTTR (les anciennes versions des mêmes images y sont remplacées).
- Bandeau « IA connectée » et journal des actions de l'assistant dans la page.
- API interne de la page (`window.S2App`) ; l'export pour le jeu devient une fonction réutilisable.

### Sécurité
- Le pont n'écoute que sur 127.0.0.1, vérifie l'adresse demandée et exige un jeton que seule la page du serveur
  peut lire.

## [1.2] — 2026-12-01

### Ajouté
- Bouton **Essayer avec des fichiers d'exemple** : il apparaît quand un fichier `demo/manifest.json` est publié à
  côté de la page (chemins de fichiers, ou fichiers intégrés en base64). Permet d'essayer l'outil sans
  installation de Settlers II.
- Fonctionnement dans un artefact claude.ai : les téléchargements passent par la fonction d'enregistrement de la
  plateforme (`downloads`), avec un message clair quand un type de fichier ne peut pas être enregistré.

### Modifié
- Plus aucune fenêtre bloquante (`confirm`, `alert`), ignorées dans les pages isolées :
  - fermer l'éditeur avec des modifications non enregistrées demande un second clic (« Fermer sans
    enregistrer ? ») ;
  - **Annuler toutes les modifications** demande une confirmation par un second clic ;
  - les erreurs d'import d'image s'affichent dans l'en-tête de l'éditeur.

## [1.1] — 2026-12-01 — Atelier d'assets

### Ajouté
- **Classement par catégorie** des fichiers du jeu (Personnages, Bâtiments, Paysage et décors, Interface,
  Illustrations, Sons et musiques, Cartes, Textes, Palettes, Autres), avec une description de chaque fichier
  (« Ouvriers et métiers », « Bâtiments romains »…). Cases à cocher par catégorie.
- Bouton **⬇ PNG** sur chaque image, et dans l'aperçu agrandi.
- **Pack de la sélection** : extraction classée `<Catégorie>/<fichier du jeu>/…`, avec `pack.json` (origine de
  chaque image, point d'origine, empreinte des pixels) et `LISEZMOI.txt`.
- **Éditeur d'images** limité à la palette du jeu : crayon, gomme, remplissage, pipette, ligne, rectangle, point
  d'origine, taille du pinceau, miroirs, zoom, grille, annuler/rétablir, redimensionner, importer un PNG (couleurs
  ramenées à la palette), télécharger, revenir à l'image d'origine. Teintes de la couleur du joueur pour les
  images qui en ont ; mode ombre pour les ombres.
- **Images modifiées** gardées dans le navigateur (IndexedDB) : liste dédiée, badges par fichier, annulation
  d'une modification ou de toutes.
- **Importer un pack retouché** (.zip, compressé ou non, éventuellement dans un sous-dossier) : seules les images
  réellement changées, ou dont le point d'origine a changé dans `pack.json`, sont retenues.
- **Exporter pour le jeu** : reconversion au format d'origine (image avec couleur du joueur, RLE, ombre, caractère
  de police, image de BOB) et pack de remplacement `LSTS/<FICHIER>/<index>.<type>.nx<X>.ny<Y>.bmp`, le format que
  Return to the Roots charge depuis son dossier utilisateur (celui de son outil `lstpacker`).
- Fonction C++ `s2x_overrides` et mode `--overrides` de l'outil en ligne de commande.
- Palette propre des images qui en ont une (écrans `.LBM`) exportée en `.act` et utilisée par l'éditeur.
- Empreinte (`crc`) des pixels de chaque image dans `info.json`.

### Corrigé
- La couleur (255, 0, 143), qui signifie « transparent » dans les fichiers BMP lus par RTTR, n'est plus utilisée
  pour un pixel visible lors de la reconversion : elle est remplacée par la teinte la plus proche.

## [1.0] — 2026-12-01 — Extracteur

### Ajouté
- Extracteur basé sur libsiedler2 (Return to the Roots), compilé en WebAssembly avec Emscripten.
- Conversion des formats de Settlers II :
  - `.LST`, `.BOB`, `.IDX`+`.DAT` → PNG RGBA + `info.json` (taille, point d'origine, type) ; masques de couleur
    joueur en option ; ombres en noir translucide (ou couleurs brutes en option) ; `links.txt` pour les `.BOB` ;
  - polices → un PNG par caractère ;
  - `.LBM`, `.BMP` → PNG ;
  - `.BBM`, `.ACT` → nuancier PNG, `.act`, liste texte ;
  - sons → `.wav` ; musiques XMIDI → `.mid` + `.xmi` ;
  - `.ENG`, `.GER` → texte UTF-8 ;
  - `.SWD`, `.WLD` → `header.json`, chaque couche en PNG et en `.bin`.
- Page web : choix du dossier ou de fichiers, glisser-déposer, noms en minuscules (version GOG), paires
  `.IDX`/`.DAT`, choix de la palette, aperçu (galerie, zoom, sons, textes), extraction en `.zip` ou dans un
  dossier (Chrome/Edge), plusieurs workers en parallèle.
- `build.sh` autonome : Emscripten, libsiedler2/libutil/libendian à des versions fixées, Boost pour WebAssembly.
- Compilation native pour les tests (`s2extract <fichier> <dossier> [palette]`).
- GitHub Actions : compilation à chaque modification, release `latest`, publication GitHub Pages optionnelle.

## Lié : RTTR_webassembly

- Branche `pack-images` (pas encore fusionnée dans `main`) : bouton **Installer un pack d'images** / **Retirer le
  pack** sur la page du jeu, qui copie le dossier `LSTS` d'un pack exporté dans le dossier utilisateur du jeu
  (gardé dans le navigateur).
