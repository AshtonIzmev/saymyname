# Générer les illustrations de Mot à Mot

Sur le PC de la maison (carte NVIDIA, RTX 5070 Ti 16 Go, 64 Go de RAM), sans
service payant : **FLUX.1-schnell** (modèle ouvert, licence Apache 2.0) dessine,
**rembg** retire le fond. Tout tourne en local.

| Fichier | Quoi |
| --- | --- |
| `sujets.json` | Les 108 notions : le sujet en anglais (le modèle le suit mieux), la vue, et **10 variantes du sujet lui-même** (races, couleurs, coupé en deux…). Jamais une scène : voir le cahier des charges, `mot-a-mot/img/README.md`. |
| `generer.py` | La génération. Reprend où elle s'est arrêtée. |
| `requirements.txt` | Ce que `pip` installe (PyTorch à part, voir plus bas). |
| `../../mot-a-mot/revue.html` | La revue : garder, écarter, exporter. |

## Installer (une fois)

Il faut Python 3.12 et un pilote NVIDIA récent. Les cartes RTX 50 ont besoin de
**PyTorch construit pour CUDA 12.8 ou plus** : les guides plus anciens installent
une version qui ne voit pas la carte.

Windows (PowerShell, dans le dossier du dépôt) :

```
py -3.12 -m venv .venv
.venv\Scripts\activate
pip install torch --index-url https://download.pytorch.org/whl/cu128
pip install -r outils\images\requirements.txt
```

Linux :

```
python3.12 -m venv .venv
source .venv/bin/activate
pip install torch --index-url https://download.pytorch.org/whl/cu128
pip install -r outils/images/requirements.txt
```

Vérifier que la carte est vue : `python -c "import torch; print(torch.cuda.get_device_name(0))"`.

Le premier lancement télécharge le modèle (~35 Go, dans le cache Hugging Face) et
le modèle de détourage. Si Hugging Face demande une connexion : créer un compte
gratuit, accepter la licence sur la page `black-forest-labs/FLUX.1-schnell`, puis
`huggingface-cli login`.

Le modèle complet ne tient pas dans 16 Go de mémoire graphique : le script en fait
passer les parties à tour de rôle de la RAM à la carte. C'est plus lent qu'un
modèle qui tient tout entier, mais ça marche avec 64 Go de RAM.

## Lancer

1. **Vérifier la chaîne sans modèle** (quelques secondes, n'importe quelle machine) :
   `python outils/images/generer.py --essai --mots chien --nombre 2`, puis
   supprimer `mot-a-mot/img/chien/` et `mot-a-mot/img/candidats.js`.
2. **L'essai** : deux notions, vingt images.
   `python outils/images/generer.py --mots chien,pomme`. Le script affiche le temps
   restant : c'est la mesure de la vitesse réelle de la carte.
3. Ouvrir `mot-a-mot/revue.html` dans le navigateur, regarder à la taille d'un
   cercle et en **Aperçu e-ink**. Si le style ne va pas, c'est `STYLE` dans
   `generer.py` ou les variantes dans `sujets.json` qu'il faut reprendre, pas la
   revue.
4. **Tout** : `python outils/images/generer.py` (108 × 10 = 1 080 images, une
   soirée ou une nuit). On peut l'arrêter (Ctrl+C) et le relancer : ce qui existe
   est sauté.

Options : `--nombre 5` (moins de variantes), `--taille 768` (côté du WebP, en px),
`--pas 4` (étapes du modèle).

## Trier, refaire, brancher

1. `mot-a-mot/revue.html` : toucher une image l'écarte. Une notion sans image
   gardée garde son emoji.
2. **Télécharger images.js** → le mettre dans `mot-a-mot/img/` à la place de
   l'ancien. C'est lui que Mot à Mot lit : rien d'autre à toucher.
3. **Télécharger rejets.json** → `python outils/images/generer.py --rejets rejets.json` :
   les images écartées sont supprimées et refaites avec une autre graine
   (`02.webp` devient `02-t1.webp`, puis `02-t2.webp`…). Revenir à l'étape 1.
4. Versionner `mot-a-mot/img/` (les WebP, `images.js`, `candidats.js`) et
   `outils/images/tentatives.json`. Les originaux PNG (`outils/images/originaux/`)
   restent sur le PC.

Compter ~40 Ko par WebP, soit ~45 Mo pour 1 080 images. Mot à Mot n'en charge que
ce que le plateau peut montrer à la tape suivante ; hors ligne, une image jamais
vue laisse la place à son emoji.
