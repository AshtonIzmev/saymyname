# Mot à Mot

Un support d'attention conjointe pour un enfant de deux ans et son parent, sur
tablette e-ink couleur. Une image au centre, ses **neuf** plus proches voisines
autour : dix images en tout (cinq, avec quatre voisines aux coins, d'un bouton de
la barre). L'enfant nomme l'image du centre à voix haute ; **l'enfant désigne
une voisine** (« lequel tu veux ? »), le parent la tape, ou l'enfant lui-même ;
elle devient le centre. Indéfiniment.

L'application n'enseigne rien et ne parle pas : aucun texte sur le plateau, aucun
son, aucun score. Elle affiche, et c'est tout.

## Comment s'en servir

À deux ans, pointer est le geste central de l'attention conjointe : c'est l'enfant
qui choisit où l'on va. Le parent nomme l'image du centre si l'enfant ne la nomme
pas, attend, puis demande « lequel tu veux ? » et tape l'image que l'enfant montre.
Quand l'enfant tape lui-même, très bien : un **temps mort d'une seconde et demie**
suit chaque navigation au doigt (`CONFIG.attenteEntreNavigations`, en
millisecondes ; 0 pour le retirer). Un tapotement en rafale ne fait donc défiler
qu'une image, l'appui s'inverse quand même (l'enfant est vu), et la dalle e-ink a le
temps de se redessiner. Les boutons de la barre et le clavier ne sont pas
concernés : le parent n'attend jamais.

## Lancer

Ouvrir `mot-a-mot/index.html` dans un navigateur (ou passer par l'écran de choix
du jeu, `index.html` à la racine). Un seul fichier, sans build, sans réseau,
depuis un `file://`. Sur la liseuse : WebView ou Chromium en plein écran / kiosque.

Commandes du parent (barre du bas) : **Jeux** (retour à l'écran de choix du jeu),
**Retour** (historique), **Au hasard**, **10 images** / **5 images** (neuf ou
quatre voisines ; l'historique repart à chaque bascule),
**E-ink** (aperçu : blanc pur, noir pur, aplats sans teinte, fils épaissis).
Le nombre d'images et le réglage e-ink sont mémorisés si le stockage local le
permet ; sinon tout fonctionne quand même, à dix images.

Raccourcis clavier : `1`–`9` pour les voisines (dans l'ordre de lecture : de
haut en bas, puis de gauche à droite), `Espace` pour le hasard, `Retour arrière`
pour revenir.

## La disposition

Les cercles font le tour du plateau : un à chaque coin, les autres répartis sur
les bords au prorata de leur longueur (en paysage, plus en haut et en bas ; en
portrait, plus sur les côtés). La plaque du centre est la plus grande qui reste
à distance de tous les cercles. Diamètre des cercles : 20 % du plus petit côté
de l'écran, réduit seulement si deux voisins se touchaient sur un écran très
allongé. Tout est calculé en pixels par le script, à chaque redimensionnement
(`disposer()`), jamais estimé en CSS.

## Ajouter une notion

Dans `mot-a-mot/index.html`, bloc `<script id="donnees">`, ajouter **une ligne** au tableau
`NOTIONS` :

```js
// [ image, identifiant, famille, étiquettes[] ]
["🦊", "renard", "animal", ["poil", "pattes", "queue", "orange", "jardin"]],
```

- **image** : un emoji (provisoire) ou un chemin vers une illustration
  (`img/renard.webp`). Le code rend un `<span>` ou une `<img>` selon le cas.
  Après un nouvel emoji, relancer `polices/emoji/fabriquer.py` pour qu'il entre
  dans la police embarquée (sinon il dépend de la police de la liseuse).
- **identifiant** : unique, jamais affiché. Sert aux tests et aux journaux.
- **famille** : `animal`, `fruit`, `legume`, `objet` ou `nature`.
- **étiquettes** : 3 à 6, prises **exclusivement** dans `VOCABULAIRE` (juste
  au-dessus du tableau). Une étiquette hors liste fait planter la page au
  démarrage, volontairement : elle casserait le calcul de proximité en silence.

Rien d'autre à faire : la notion entre dans le graphe immédiatement. Après un
ajout, lancer `npm run test:graphe` pour vérifier que la marche aléatoire garde
sa qualité (voir plus bas).

## Les illustrations : plusieurs par notion

`img/images.js` donne, pour chaque notion, une liste d'images (dix variantes du
sujet : des chiens différents, des pommes rouges, vertes, coupées…). Elles sont
générées sur le PC de la maison et triées à la main : voir
[`outils/images/README.md`](../outils/images/README.md) et le cahier des charges
dans [`img/README.md`](img/README.md). Une notion sans image garde son emoji :
les deux coexistent.

- **Une image par passage.** Quand une notion entre sur le plateau, une de ses
  images est tirée au hasard (pas la même que la fois d'avant), et elle la garde
  tant qu'elle y reste : l'image que l'enfant a désignée devient le centre, la
  même. *Retour* rend exactement les images d'avant.
- **Chargées à la demande.** Jamais toutes : le plateau affiché, les neuf plateaux
  qu'une tape sur une voisine peut amener, et le prochain *Au hasard* sont
  préparés et préchargés ; le reste est oublié. Les images d'un plateau sont
  décodées avant l'échange, qui se fait donc toujours d'un coup (au plus
  `CONFIG.attenteImages` d'attente, 400 ms, si la liseuse traîne).
- **Hors ligne,** une image jamais vue (donc pas dans la copie du service worker)
  ou un fichier manquant laisse la place à l'emoji.

On peut aussi mettre un chemin directement dans `NOTIONS` à la place de l'emoji
(`["img/chien.webp", "chien", …]`) : il sert quand la notion n'a rien dans
`images.js`.

## Le graphe d'association

La proximité se calcule sur les étiquettes, pas sur la famille :

```
score(a, b) = 3 × |étiquettes communes| + 2 × (même famille) + aléa dans [0 ; 1.6]
```

Les voisines d'un centre (neuf, ou quatre) sont les meilleurs scores, hors centre
précédent et hors voisines qu'on vient d'afficher, avec **au plus la moitié de
voisines de la famille du centre** (quatre sur neuf, deux sur quatre). Chacune de ces règles est commentée dans le code ; aucune n'est
décorative.

Critère de qualité, vérifié par test : une marche aléatoire de 50 pas depuis
n'importe quel départ visite au moins 4 familles sur 5 et au moins 25 notions
distinctes, à neuf comme à quatre voisines. Si ce test échoue après un ajout, ce sont les étiquettes qu'il faut
revoir (une étiquette posée sur trop de notions crée un aimant), pas l'algorithme.

## Rendu e-ink

Le CSS s'interdit toute transition, animation, ombre, dégradé, filtre, `:hover`
et opacité partielle. Aucun cadre autour des images ; traits ≥ 2 px ; aucun gris
entre `#666` et `#AAA`. Le retour tactile est une inversion binaire tant que le doigt est posé.

Sur un écran rétroéclairé (tablette, ordinateur), le fond est un papier : blanc
cassé chaud avec un grain léger, parce que le blanc pur y fatigue les yeux. En
mode **E-ink**, le fond redevient blanc pur et plat : la dalle n'éblouit pas et
tramerait le grain en bruit.

Purge du ghosting : `motAMot.purgerDalle()` affiche une frame de noir plein
écran. Pour l'appeler automatiquement toutes les N navigations, passer
`flashAntiGhosting` à `true` dans `CONFIG` (haut du script d'interface). Si la
liseuse expose une API de rafraîchissement, l'assigner à
`motAMot.rafraichirDalle` ; elle sera préférée au flash.

## Tests

```
npm run test:graphe        # données, règles du graphe, marche aléatoire (Node seul)
npm run test:navigateur    # critères d'acceptation dans Chromium (Playwright requis)
npm test                   # les deux
```

Le test navigateur trouve Playwright en local (`npm install`) ou dans les
paquets globaux. Avec `CAPTURES=/un/dossier`, il enregistre aussi des captures
d'écran (plateau, appui, aperçu e-ink) en paysage et en portrait.
