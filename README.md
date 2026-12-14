# Riffline

Riffline lit une vidéo de guitare et affiche la tablature synchronisée sous le lecteur. L’analyse musicale s’exécute localement avec [Basic Pitch](https://github.com/spotify/basic-pitch). Aucune clé API ni aucun crédit ChatGPT ne sont nécessaires.

## Démarrer

Sur Linux ou macOS, prévoir Node.js 22.12 ou plus récent, npm et Python 3.11 ou plus récent. Le projet utilise `uv` s’il est disponible. Sinon, Python doit avoir les modules `venv` et `pip`.

```sh
npm ci
npm run dev
```

Le premier lancement prépare les dépendances Python dans `.venv`. Ouvrir [Riffline](http://127.0.0.1:5173/) ou l’adresse indiquée par Vite. Le serveur FastAPI écoute sur le port 8787. Une connexion est nécessaire pour installer les dépendances et lire les liens YouTube. La démo et la transcription audio de fichiers fonctionnent ensuite sans réseau. La première séparation des six pistes et le premier suivi de main téléchargent chacun un modèle dans `.models` (environ 258 Mo et 8 Mo, avec vérification SHA-256).

Pour servir la version compilée sur [le port 8787](http://127.0.0.1:8787/), arrêter le serveur de développement et lancer `npm start`. Conserver un seul processus Uvicorn, car la file de traitement et les résultats résident en mémoire.

## Jouer

1. Coller un lien YouTube public puis cliquer sur **Transcrire**, ou choisir **Importer** et sélectionner un enregistrement. Le glisser-déposer fonctionne également. Utiliser uniquement des contenus dont l’analyse est autorisée.
2. Appuyer sur **Espace** pour démarrer ou suspendre la lecture. Cliquer sur la forme d’onde, une mesure ou un chiffre pour se positionner. Les flèches gauche et droite changent de mesure.
3. Choisir la vitesse. Pour répéter un passage, cliquer sur **Boucle** au début, sur **Fin B** à la fin, puis sur **A – B** pour désactiver la répétition. La touche **L** enchaîne les mêmes étapes.
4. Cliquer sur **Standard** pour changer l’accordage, le capodastre, le tempo, la mesure ou le décalage. Le décalage règle la synchronisation à l’écran. Le tempo change la grille et laisse les attaques au même instant.
5. Utiliser **Exporter** pour enregistrer la tablature au format texte. Les positions temporelles y sont arrondies à la grille. Le bouton **Riffline** recharge la démo après un import.

La corde aiguë est en haut. Chaque chiffre indique une case, et 0 signifie une corde à vide. Les notes encore audibles sont surlignées. Désactiver **Défilement auto** permet de parcourir les pages sans déplacer la tête de lecture.

Les accords estimés s’affichent au-dessus des cordes et figurent dans l’export texte. Cliquer sur leur nom ou utiliser le menu **Accords** pour rejoindre un passage. Les noms indiquent la hauteur entendue, même avec un capodastre. Par exemple, D désigne ré majeur et Dm ré mineur. En mode **Guitare solo**, les accords sont estimés à partir du mix complet sur les passages sélectionnés.

## Choisir une piste

Après l’import, ouvrir le sélecteur **Piste** au-dessus de la tablature.

- **Mix complet** transcrit l’enregistrement entier et prépare le mixeur en arrière-plan. D’autres instruments peuvent apparaître dans les notes.
- **Toutes les guitares** transcrit ensemble les guitares rythmiques et solo. La séparation peut laisser des résidus d’autres instruments.
- **Guitare solo** suit une ligne mélodique dans cette piste séparée. Les passages suggérés sont modifiables dans **Passages**. Utiliser les boutons de visée pour reprendre la position du lecteur. Le navigateur mémorise le choix de piste et les plages par identifiant YouTube. Les deux passages du [concert de Pompéi](http://127.0.0.1:5173/?v=LTseTg48568&piste=lead&t=134) ont été délimités à la main. Les nouvelles vidéos ont leurs propres estimations.
- **Tab de la vidéo** lit la grille et suit le curseur du [cours de guitare](http://127.0.0.1:5173/?v=E_zUdhx5Ibk&piste=visual&t=13). Cette lecture cible les six lignes en caractères blancs à chasse fixe sur fond sombre, en bas de l’image, avec une barre rouge verticale. Privilégier la HD. L’accordage de référence est standard.

**Cases vidéo** conserve la piste, les passages et la position de lecture. Ce bouton analyse la vidéo une fois, puis permet de comparer avec le placement issu du son seul. Sur une vidéo sans grille lisible, le suivi cherche les repères circulaires et les frettes sur un manche orienté tête à droite. Plusieurs images cohérentes sont nécessaires. La recherche passe de 6 à 12 images par seconde sur les plans exploitables. Les cases compatibles avec la hauteur audio sont départagées en tenant compte des dernières positions visibles pendant trois secondes au maximum. Un point ambré signale une estimation. Survoler le chiffre indique sa source. Un plan large ou une main masquée peuvent laisser le son comme seul indice. Entre deux écrans de tablature, seules les attaques audio nettes proches d’un repère récent peuvent compléter la grille.

Le suivi harmonique mesure la hauteur toutes les 10 ms environ. Il recherche aussi les montées lentes vers une note tenue et les retours à la hauteur initiale sans nouvelle attaque. La flèche montante indique un bend, la flèche descendante son relâché. « ½ » vaut un demi-ton, « full » un ton. La lecture synthétisée suit la montée, la tenue et le retour, y compris au ralenti. Les arcs H et P indiquent un hammer-on ou un pull-off. La diagonale indique un slide. Les symboles déduits du son restent des estimations. Utiliser **Corriger**, puis cliquer sur un chiffre pour changer la corde, la case ou la technique. Les corrections restent dans la session et sont incluses dans l’export texte. Par exemple, `8b9r8` représente une montée d’un demi-ton à partir de la case 8, puis un retour à la hauteur de départ.

## Mixer les six pistes

En **Mix complet**, la tablature reste utilisable pendant la séparation, qui peut prendre plusieurs minutes. Le mixeur s’ouvre dès que les pistes sont prêtes. Après une annulation, cliquer sur **Séparer les 6 pistes** pour relancer le calcul.

- **6 pistes** affiche ou replie les pistes Guitare, Voix, Basse, Batterie, Piano et Autres. Cliquer sur une forme d’onde déplace la lecture de toutes les pistes.
- Le haut-parleur coupe ou rétablit une piste. Couper **Guitare** permet de jouer avec l’accompagnement. Le casque isole une piste ou plusieurs à la fois. Chaque curseur règle le volume de 0 à 100 %.
- Le premier réglage remplace le son de la vidéo par les pistes synchronisées. **Réinitialiser le mix** rétablit les niveaux et, en mode vidéo, le son original. Les réglages du mixeur ne changent pas la tablature.

## Afficher YouTube et la tablature sur un seul écran

**Vue fractionnée** garde la vidéo à gauche et la tablature à droite dans **un seul onglet**. Sur un écran étroit, la tablature passe sous la vidéo. Avec un fichier vidéo ou un lecteur YouTube intégré, ce bouton réorganise Riffline sans interrompre la lecture. **Vue classique** rétablit la disposition initiale.

Si le propriétaire refuse la [lecture intégrée](https://developers.google.com/youtube/iframe_api_reference#onError), choisir d’abord la piste et cliquer sur **Vue fractionnée**. L’extension [Riffline](extension/) pour Chrome ouvre YouTube dans l’onglet actuel avec la tablature à côté du lecteur. Elle conserve temporairement la partition et le minutage dans la mémoire de session de l’extension. Un clic sur **Retour à Riffline** retrouve le mixeur à la position de lecture. Sur la page YouTube, on entend le son de la vidéo.

1. Dans Chrome, ouvrir `chrome://extensions` et activer le mode développeur.
2. Cliquer sur **Charger l’extension non empaquetée** et sélectionner le dossier `extension` de ce dépôt, qui contient `manifest.json`. Voir le [guide Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked).
3. Si l’extension était déjà installée, cliquer sur sa flèche circulaire pour charger la version 1.3.0.
4. Recharger Riffline sur `127.0.0.1` ou `localhost`, port 5173 ou 8787. Transcrire un lien YouTube ou ouvrir [Tout était dit](http://127.0.0.1:5173/?v=qKJzyoSS0EA&piste=mix).

Pour garder le mixeur actif sur une vidéo qui refuse le lecteur intégré, deux autres commandes restent disponibles.

- **Deux fenêtres** place YouTube à gauche et Riffline à droite dans deux fenêtres Chrome. Le mixeur se replie pour laisser la tablature visible. **6 pistes** le déplie. **Réunir les onglets** rétablit la disposition initiale et conserve la synchronisation.
- **Synchroniser YouTube** ouvre un second onglet avec la tablature sous le lecteur YouTube. Les boutons **Deux fenêtres** et **Retour à Riffline** se trouvent en haut de cette tablature.

Lancer la vidéo si nécessaire. Un changement de position dans la vidéo déplace la tablature. Cliquer sur une note ou un accord déplace la vidéo. Si la liaison échoue, vérifier dans `chrome://extensions` → **Riffline** → **Détails** que l’accès à `www.youtube.com` est autorisé, puis recharger l’onglet YouTube associé.

Seul l’onglet ouvert par Riffline est associé. L’extension transmet la tablature et les réglages de lecture entre les deux onglets. Elle ne transfère aucun contenu audio ou vidéo et suspend le suivi pendant les publicités détectées. Pour arrêter, cliquer sur **Dissocier** ou fermer l’onglet YouTube. Une vidéo privée ou inaccessible sur YouTube reste inaccessible.

## Lire sans la vidéo YouTube

Une fois la séparation terminée, **Audio seul** lance les pistes à la position courante. **Revenir à la vidéo** réactive le lecteur intégré.

Si YouTube refuse la lecture ou si le lecteur ne répond pas dans les 20 secondes après son initialisation, **Lire la tablature** joue une guitare synthétisée à partir des notes affichées, corrections comprises. La vitesse et la boucle restent disponibles. **Écouter les pistes** permet de retrouver le son séparé dès qu’il est prêt. Utiliser **Réessayer** pour relancer le lecteur ou **Ouvrir YouTube** pour rejoindre le même passage sur YouTube.

Si le lecteur intégré fonctionne, le bouton **MP4** à côté de YouTube enregistre une copie avec le son dans les téléchargements du navigateur. Réserver ce bouton aux vidéos dont le téléchargement est autorisé. Les vidéos de sa propre chaîne sont également téléchargeables dans [YouTube Studio](https://support.google.com/youtube/answer/56100?hl=fr). Pour une lecture hors ligne, démarrer Riffline sur la machine puis importer le fichier.

## Fonctionnement et limites

- Chaque analyse accepte jusqu’à **15 minutes et 200 Mio**. Pour une lecture visuelle sur YouTube, le son et l’image partagent cette limite de taille. Les directs et diffusions à venir sont exclus. Si une vidéo est inaccessible, importer un fichier MP4, WebM, WAV ou MP3 lisible par le navigateur.
- Pour les liens, le serveur construit l’URL YouTube et récupère la piste avec [yt-dlp](https://github.com/yt-dlp/yt-dlp). Le navigateur utilise le [lecteur intégré YouTube](https://developers.google.com/youtube/iframe_api_reference). Si YouTube modifie son service, mettre à jour le téléchargeur avec `uv pip install --python .venv/bin/python -U 'yt-dlp[default]'` ou l’équivalent pip.
- FFmpeg convertit le son en PCM mono à 22 050 Hz pour Basic Pitch et stéréo à 44 100 Hz pour la séparation. Les fichiers de travail sont temporaires. Le serveur garde jusqu’à 16 analyses et leurs éventuelles pistes MP3 pendant une heure d’inactivité au maximum. Seules les analyses YouTube sont réutilisées. Les copies MP4 enregistrées par l’utilisateur restent sur sa machine.
- Sur la machine de test, Demucs a traité un extrait de 14 secondes en 13,7 secondes sur processeur, hors encodage, avec un pic de mémoire résidente de 7,7 Gio. Ces valeurs dépendent du matériel. Pour 15 minutes, les fichiers PCM de séparation occupent temporairement jusqu’à 2,54 Go sur disque. Le serveur interrompt la séparation après 30 minutes de calcul.
- Basic Pitch estime les notes, les attaques et leur durée. L’algorithme de doigté tient compte des écarts entre cases, des barrés, des liaisons et des positions visibles ou précédentes. Une même hauteur peut se jouer sur plusieurs cordes. La réduction à une mélodie peut écarter des notes ou des accords entiers.
- Le tempo est estimé globalement et la grille commence au début du média en 4/4. Les changements de tempo, les bends, les effets de réverbération et les autres instruments peuvent perturber la transcription. Privilégier une guitare bien isolée.

## Vérifier

```sh
npm run setup
npm test
npm run test:api
npm run build
```

Les tests du navigateur nécessitent Playwright pour Python et un serveur déjà lancé. Pour les exécuter avec `uv` dans un environnement séparé, utiliser les commandes suivantes.

```sh
uv run --with playwright python -m playwright install chromium
uv run --with playwright python tests/browser.py
uv run --with playwright python tests/browser.py --mixer
uv run --with playwright python tests/browser.py --youtube
```

Le scénario `--mixer` sépare le WebM local avec Demucs et vérifie les six pistes, les solos multiples, les volumes, la synchronisation et le retour au son original. Le scénario `--youtube` effectue une requête réelle sur YouTube. Les variables `RIFFLINE_URL` et `CHROMIUM` permettent de changer l’URL du serveur et le chemin du navigateur.

Pour tester l’extension dans un profil temporaire, exécuter `uv run --with playwright python tests/extension_browser.py` avec `CHROMIUM` défini sur le chemin d’un Chromium complet. Ce scénario simule le refus d’intégration et l’onglet YouTube à partir du WebM de démo.

## Crédits

- Démo issue de [Valhalla Shimmer TEST](https://www.youtube.com/watch?v=MQPW9yAhIjc) par [Wubaii](https://www.youtube.com/channel/UCM11jb91-ZVXBB-Ns4xpidA), [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Valhalla_Shimmer_TEST.webm). L’extrait de 48 secondes a été recadré, réencodé en WebM et terminé par un fondu sonore. Sa tablature a été relue et ajustée. Un lien saisi dans l’interface passe par l’analyse automatique.
- [Modèle ONNX de Basic Pitch](https://github.com/spotify/basic-pitch/tree/main/basic_pitch/saved_models/icassp_2022) de Spotify AB, fourni sans modification dans `backend/models/nmp.onnx`, avec sa [licence Apache 2.0](backend/models/LICENSE).
- Séparation locale avec [Demucs](https://github.com/facebookresearch/demucs) et son [export ONNX à six pistes](https://huggingface.co/StemSplitio/htdemucs-6s-onnx). Détection du manche avec OpenCV et repérage de la main avec [MediaPipe](https://github.com/google-ai-edge/mediapipe).
- Polices Manrope, DM Sans et IBM Plex Mono distribuées localement via Fontsource. Icônes Lucide.
