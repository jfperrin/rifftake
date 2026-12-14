# Riffline

Riffline lit une vidéo de guitare et affiche la tablature synchronisée sous le lecteur. L’analyse musicale s’exécute localement avec [Basic Pitch](https://github.com/spotify/basic-pitch). Aucune clé API ni aucun crédit ChatGPT ne sont nécessaires.

## Démarrer

Sur Linux ou macOS, prévoir Node.js 22.12 ou plus récent, npm et Python 3.11 ou plus récent. Le projet utilise `uv` s’il est disponible. Sinon, Python doit avoir les modules `venv` et `pip`.

```sh
npm ci
npm run dev
```

Le premier lancement prépare les dépendances Python dans `.venv`. Ouvrir [Riffline](http://127.0.0.1:5173/) ou l’adresse indiquée par Vite. Le serveur FastAPI écoute sur le port 8787. Une connexion est nécessaire pour installer les dépendances et lire les liens YouTube. La démo et l’import de fichiers fonctionnent ensuite sans réseau.

Pour servir la version compilée sur [le port 8787](http://127.0.0.1:8787/), arrêter le serveur de développement et lancer `npm start`. Conserver un seul processus Uvicorn, car la file de traitement et les résultats résident en mémoire.

## Jouer

1. Coller un lien YouTube public puis cliquer sur **Transcrire**, ou choisir **Importer** et sélectionner un enregistrement. Le glisser-déposer fonctionne également. Utiliser uniquement des contenus dont l’analyse est autorisée.
2. Appuyer sur **Espace** pour démarrer ou suspendre la lecture. Cliquer sur la forme d’onde, une mesure ou un chiffre pour se positionner. Les flèches gauche et droite changent de mesure.
3. Choisir la vitesse. Pour répéter un passage, cliquer sur **Boucle** au début, sur **Fin B** à la fin, puis sur **A – B** pour désactiver la répétition. La touche **L** enchaîne les mêmes étapes.
4. Cliquer sur **Standard** pour changer l’accordage, le capodastre, le tempo, la mesure ou le décalage. Le décalage règle la synchronisation à l’écran. Le tempo change la grille et laisse les attaques au même instant.
5. Utiliser **Exporter** pour enregistrer la tablature au format texte. Les positions temporelles y sont arrondies à la grille. Le bouton **Riffline** recharge la démo après un import.

La corde aiguë est en haut. Chaque chiffre indique une case, et 0 signifie une corde à vide. Les notes encore audibles sont surlignées. Désactiver **Défilement auto** permet de parcourir les pages sans déplacer la tête de lecture.

## Fonctionnement et limites

- Le serveur accepte un identifiant YouTube de onze caractères ou un fichier de 200 Mio maximum. Les sources sont limitées à 10 minutes par traitement. Les vidéos en direct, privées, restreintes ou dont l’intégration est désactivée peuvent échouer. Un MP4, WebM, WAV ou MP3 lisible par le navigateur convient comme solution de repli.
- Pour les liens, le serveur construit l’URL YouTube et récupère la piste avec [yt-dlp](https://github.com/yt-dlp/yt-dlp). Le navigateur utilise le [lecteur intégré YouTube](https://developers.google.com/youtube/iframe_api_reference). Si YouTube modifie son service, mettre à jour le téléchargeur avec `uv pip install --python .venv/bin/python -U 'yt-dlp[default]'` ou l’équivalent pip.
- FFmpeg convertit le son en PCM mono à 22 050 Hz. Le serveur supprime les fichiers temporaires à la fin du traitement ou lors d’une annulation. Il conserve en mémoire les résultats des dernières analyses et écarte les entrées de plus d’une heure à la prochaine requête. Seules les analyses YouTube sont réutilisées.
- Basic Pitch estime les notes, les attaques et leur durée. L’algorithme de doigté tient compte de l’écart des frettes, des barrés et des positions précédentes. Seul l’audio est analysé. Une même hauteur peut se jouer sur plusieurs cordes. Les doigtés peuvent donc différer de ceux visibles à l’écran.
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
uv run --with playwright python tests/browser.py --youtube
```

Le dernier scénario effectue une requête réelle sur YouTube. Les variables `RIFFLINE_URL` et `CHROMIUM` permettent de changer l’URL du serveur et le chemin du navigateur.

## Crédits

- Démo issue de [Valhalla Shimmer TEST](https://www.youtube.com/watch?v=MQPW9yAhIjc) par [Wubaii](https://www.youtube.com/channel/UCM11jb91-ZVXBB-Ns4xpidA), [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Valhalla_Shimmer_TEST.webm). L’extrait de 48 secondes a été recadré, réencodé en WebM et terminé par un fondu sonore. Sa tablature a été relue et ajustée. Un lien saisi dans l’interface passe par l’analyse automatique.
- [Modèle ONNX de Basic Pitch](https://github.com/spotify/basic-pitch/tree/main/basic_pitch/saved_models/icassp_2022) de Spotify AB, fourni sans modification dans `backend/models/nmp.onnx`, avec sa [licence Apache 2.0](backend/models/LICENSE).
- Polices Manrope, DM Sans et IBM Plex Mono distribuées localement via Fontsource. Icônes Lucide.
