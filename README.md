# RiffTake

RiffTake transforme une vidéo YouTube ou un enregistrement en tablature synchronisée. Choisissez la guitare ou la basse, ralentissez un passage et jouez avec l’accompagnement. Au piano, les notes s’affichent sur une grille qui montre leur hauteur et leur durée.

La transcription, la séparation des instruments et la reconnaissance des paroles s’exécutent sur l’ordinateur qui héberge RiffTake. **Aucune clé API n’est nécessaire pour démarrer.**

## Comment démarrer

Sur Linux ou macOS, installez Git, Node.js 22.12 ou plus récent avec npm, et Python 3.11 ou plus récent. Si `uv` est installé, RiffTake l’utilise pour préparer Python. Sinon, Python doit disposer de `venv` et de `pip`.

```sh
git clone https://github.com/jfperrin/rifftake.git
cd rifftake
npm ci
npm run dev
```

Ouvrez [RiffTake sur ce poste](http://127.0.0.1:5173/) ou l’adresse indiquée par Vite. Au premier lancement, le projet installe les dépendances Python dans `.venv` et démarre l’API sur le port 8787.

**Essayez la démo intégrée.** Appuyez sur **Espace** pour lancer la lecture, puis cliquez sur une note pour revenir à son attaque. La démo fonctionne sans extension ni compte YouTube.

### Transcrire un morceau

1. Collez un lien YouTube dans la barre du haut et cliquez sur **Transcrire**, ou utilisez **Importer** pour ouvrir un fichier audio ou vidéo.
2. Dans **Piste**, sélectionnez **Toutes les guitares**, **Guitare solo**, **Basse** ou **Piano**. Pour un solo, ajustez le début et la fin dans **Passages**.
3. Réduisez la vitesse et appuyez sur **L** au début puis à la fin du passage à répéter. Un troisième appui désactive la boucle.
4. Cliquez sur **Corriger** pour modifier une note de la tablature, puis sur **Exporter** pour enregistrer la version texte.

La limite par analyse est de **15 minutes et 200 Mio**. Les directs et les diffusions à venir sont exclus. Utilisez des contenus que vous êtes autorisé à analyser.

Le premier usage de chaque fonction télécharge son modèle dans `.models/`. Prévoyez environ 258 Mo pour la séparation, 8 Mo pour le suivi de la main et 486 Mo pour les paroles. La séparation d’un morceau entier peut prendre plusieurs minutes.

## Travailler un passage

| Objectif | Commande |
| --- | --- |
| Jouer avec le groupe | Dans **6 pistes**, coupez la guitare ou la basse avec le haut-parleur. Le casque isole une piste. |
| Comprendre un bend | Ouvrez **Hauteur**. La courbe passe au vert sur les bends détectés. Cliquez dessus pour réécouter la note. |
| Vérifier une position | Activez **Cases vidéo** si le manche est visible. Un **?** signale un grand déplacement qui reste incertain. |
| Recaler la partition | Utilisez **Maj + ←** pour avancer les notes ou **Maj + →** pour les retarder par pas de 50 ms. |
| Retrouver un accord ou une parole | Cliquez sur un accord au-dessus de la grille ou sur un mot dans **Paroles**. |

La corde aiguë est en haut de la tablature. Chaque chiffre indique une case et **0** désigne une corde à vide. Plusieurs positions peuvent produire la même note. Une main hors champ, une réverbération marquée ou des guitares superposées rendent certaines estimations moins fiables.

## Utiliser l’extension YouTube

Si la vidéo ne peut être lue que sur YouTube, l’extension permet de garder la partition et le lecteur dans le même onglet. Téléchargez le ZIP proposé par RiffTake ou générez les deux archives dans `public/` avec `npm run extensions`.

- **Chrome** — Décompressez le ZIP. Dans `chrome://extensions`, activez le mode développeur, puis cliquez sur **Charger l’extension non empaquetée** et sélectionnez le dossier extrait.
- **Firefox** — Dans `about:debugging`, ouvrez **Ce Firefox**, puis **Charger un module complémentaire temporaire** et sélectionnez le ZIP. Répétez cette étape après un redémarrage du navigateur.

Rechargez RiffTake dans le même navigateur et choisissez **Vue fractionnée**. L’extension reconnaît par défaut `localhost` et `127.0.0.1` sur les ports 5173 et 8787.

[Consulter la politique de confidentialité de l’extension Chrome](https://jfperrin.github.io/rifftake/)

## Traitement des données

Les fichiers importés sont traités sur la machine qui exécute le serveur. Les liens YouTube nécessitent une connexion à YouTube. Une fois les modèles installés, vous pouvez travailler hors ligne avec vos propres fichiers.

La relecture d’une mesure avec **Astra** est facultative. Vous pouvez vérifier l’extrait et les images avant de les partager avec ChatGPT ou de cliquer sur **Envoyer à Astra**. L’envoi direct à OpenAI requiert une clé API et peut entraîner des frais. Sur le poste hôte, `npm run astra:key` permet de la saisir sans l’afficher. Elle reste hors du dépôt.

### Partager sur un réseau de confiance

`npm run share` compile l’application et écoute sur `0.0.0.0:5173`. Ouvrez l’adresse du poste hôte sur le port 5173 depuis l’autre ordinateur. Le serveur HTTP est accessible sans authentification. Les fichiers envoyés au poste hôte transitent en clair sur ce réseau.

Pour utiliser l’extension sur ce réseau, créez un fichier `extension-hosts.local.json` à la racine avec les noms de machines en minuscules ou les adresses IPv4 autorisées, sans protocole ni port. Voici un exemple pour un poste nommé `studio.local`.

```json
["studio.local"]
```

Relancez `npm run share`, puis installez les ZIP locaux nouvellement générés. Git ignore ce fichier et ces archives. Les paquets destinés aux stores excluent systématiquement les hôtes personnalisés.

## Développement

| Commande | Fonction |
| --- | --- |
| `npm run setup` | Installer ou actualiser les dépendances Python. |
| `npm start` | Compiler et servir l’application sur [le port 8787](http://127.0.0.1:8787/) après avoir arrêté le serveur de développement. |
| `npm run build` | Vérifier les types et compiler l’interface dans `dist/`. |
| `npm test` | Exécuter les tests TypeScript. |
| `npm run test:api` | Exécuter les tests Python. |
| `npm run extensions:stores` | Préparer les ZIP Chrome et Firefox dans `downloads/stores/`. |

## Crédits

- Démo issue de [Valhalla Shimmer TEST](https://www.youtube.com/watch?v=MQPW9yAhIjc) par [Wubaii](https://www.youtube.com/channel/UCM11jb91-ZVXBB-Ns4xpidA), [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Valhalla_Shimmer_TEST.webm). L’extrait de 48 secondes a été recadré, réencodé en WebM et terminé par un fondu sonore. Sa tablature a été relue et ajustée. Un lien saisi dans l’interface passe par l’analyse automatique.
- [Modèle ONNX de Basic Pitch](https://github.com/spotify/basic-pitch/tree/main/basic_pitch/saved_models/icassp_2022) de Spotify AB, fourni sans modification dans `backend/models/nmp.onnx`, avec sa [licence Apache 2.0](backend/models/LICENSE).
- Séparation locale avec [Demucs](https://github.com/facebookresearch/demucs) et son [export ONNX à six pistes](https://huggingface.co/StemSplitio/htdemucs-6s-onnx). Détection du manche avec OpenCV et repérage de la main avec [MediaPipe](https://github.com/google-ai-edge/mediapipe).
- Polices Manrope, DM Sans et IBM Plex Mono distribuées localement via Fontsource. Icônes Lucide.
