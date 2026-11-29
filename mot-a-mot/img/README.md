# Illustrations

Ce dossier reçoit les illustrations, **plusieurs par notion**, une variante du
sujet chacune (un chien brun, un dalmatien, un chiot…), dans un dossier par
notion : `chien/01.webp`, `chien/02.webp`… `images.js` dit lesquelles Mot à Mot
montre ; une notion absente garde son emoji.

Elles sont générées sur le PC de la maison et triées à la main : voir
[`outils/images/README.md`](../../outils/images/README.md).

| Fichier | Quoi |
| --- | --- |
| `<notion>/<nn>.webp` | Les images (`<nn>-t1.webp`… : refaites après un rejet). |
| `candidats.js` | Toutes les images générées (écrit par `generer.py`). |
| `images.js` | Les images gardées (écrit par `revue.html`) : c'est lui que lit Mot à Mot. |

## Cahier des charges d'une image

- Plusieurs images par notion, mais une seule variable : le sujet (race,
  couleur, âge, coupé en deux). Jamais le style.
- Style unique pour toute la série : aplats, contour noir de 6 à 8 px à l'échelle
  1024 px, aucun dégradé, aucune ombre, aucune texture.
- Vue canonique (le chien de profil, la pomme de face). Jamais de scène, jamais
  l'objet en action, jamais de perspective inhabituelle.
- Un seul sujet, détouré, fond transparent, occupant 70 à 80 % du cadre,
  optiquement centré.
- Palette de 8 couleurs saturées, partagée par toutes les images, fixée une fois.
- PNG 1024×1024 (gardé sur le PC), et un WebP 768×768 à fond transparent :
  c'est le WebP qu'on référence.

## Test de validation (simulation Kaleido)

Réduire l'image à 4096 couleurs, baisser la saturation de 40 %, puis la montrer
à quelqu'un qui ne sait pas ce qu'elle représente. S'il hésite, l'image est
refusée.

Dans `revue.html`, l'**Aperçu e-ink** fait la baisse de saturation (pas la
réduction de couleurs).

## Brancher une image à la main

Le plus simple : l'ajouter à la liste de sa notion dans `images.js`. Sinon, dans
`mot-a-mot/index.html`, remplacer l'emoji de la ligne par le chemin :

```js
["🐕", "chien", "animal", [...]]           // avant
["img/chien.webp", "chien", "animal", [...]] // après
```

Le code détecte un chemin (présence d'un `/` ou d'une extension d'image) et rend
une `<img>` préchargée au lieu d'un glyphe. Rien d'autre à toucher. Les deux
formes peuvent coexister pendant la transition.
