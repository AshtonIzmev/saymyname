#!/usr/bin/env python3
"""Génère les illustrations de Mot à Mot, plusieurs par notion, sur un PC
avec une carte graphique NVIDIA (voir README.md, à côté).

    python generer.py --mots chien,pomme      # l'essai : deux notions
    python generer.py                         # tout : 108 notions × 10
    python generer.py --rejets rejets.json    # refaire ce que la revue a écarté
    python generer.py --essai                 # sans modèle : vérifier la chaîne

Pour chaque notion de sujets.json et chaque variante : une image FLUX.1-schnell
(licence Apache 2.0), fond retiré (rembg), sujet recadré à ~80 % du cadre,
enregistrée en WebP transparent dans mot-a-mot/img/<notion>/<nn>.webp (une
image refaite après un rejet : <nn>-t1.webp, <nn>-t2.webp…), et
l'original en PNG dans outils/images/originaux/ (non versionné).

On peut l'arrêter et le relancer : ce qui existe déjà est sauté. À la fin,
mot-a-mot/img/candidats.js liste toutes les images, pour la page de revue
(mot-a-mot/revue.html).
"""
import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

ICI = Path(__file__).resolve().parent
RACINE = ICI.parent.parent
IMG = RACINE / "mot-a-mot" / "img"
ORIGINAUX = ICI / "originaux"

# Le style, commun à toute la série (cahier des charges : mot-a-mot/img/README.md).
STYLE = (
    "Flat vector illustration for a toddler picture book: {variante}. "
    "{vue}. A single subject, centered, fully visible, filling most of the frame. "
    "Thick bold black outline, flat solid saturated colors, simple shapes. "
    "No shading, no gradient, no texture, no shadow, no text, no background scene. "
    "Plain pure white background."
)


def graine(notion, rang, tentative):
    """Une graine stable par (notion, variante, tentative) : relancer redonne
    la même image ; refaire un rejet change de tentative, donc d'image."""
    h = hashlib.sha256(f"{notion}|{rang}|{tentative}".encode()).hexdigest()
    return int(h[:8], 16)


def nom_fichier(rang, tentative):
    return f"{rang:02d}.webp" if tentative == 0 else f"{rang:02d}-t{tentative}.webp"


def lire_tentatives():
    f = ICI / "tentatives.json"
    return json.loads(f.read_text(encoding="utf-8")) if f.exists() else {}


def ecrire_tentatives(t):
    (ICI / "tentatives.json").write_text(json.dumps(t, indent=1, sort_keys=True), encoding="utf-8")


class Modele:
    def __init__(self, pas):
        import torch
        from diffusers import FluxPipeline

        if not torch.cuda.is_available():
            sys.exit("Pas de carte graphique CUDA visible par PyTorch (voir README.md, « Installer »).")
        self.torch = torch
        self.pas = pas
        print("Chargement de FLUX.1-schnell (la première fois : ~35 Go à télécharger)…", flush=True)
        self.pipe = FluxPipeline.from_pretrained("black-forest-labs/FLUX.1-schnell", torch_dtype=torch.bfloat16)
        # Le modèle complet ne tient pas dans 16 Go de mémoire graphique : ses
        # parties passent à tour de rôle de la RAM (64 Go) à la carte.
        self.pipe.enable_model_cpu_offload()

    def dessiner(self, invite, seed, cote):
        g = self.torch.Generator("cpu").manual_seed(seed)
        return self.pipe(invite, guidance_scale=0.0, num_inference_steps=self.pas,
                         max_sequence_length=256, height=cote, width=cote, generator=g).images[0]


class Essai:
    """Sans modèle : une forme de couleur par image, pour vérifier la chaîne
    (dossiers, reprise, détourage, candidats.js) sur n'importe quelle machine."""

    def dessiner(self, invite, seed, cote):
        from PIL import Image, ImageDraw
        im = Image.new("RGB", (cote, cote), "white")
        d = ImageDraw.Draw(im)
        couleur = ((seed >> 16) & 255, (seed >> 8) & 255, seed & 255)
        m = cote // 5
        d.ellipse([m, m, cote - m, cote - m], fill=couleur, outline="black", width=cote // 60)
        return im


class Detourage:
    def __init__(self, actif):
        self.session = None
        if actif:
            from rembg import new_session
            self.session = new_session("isnet-general-use")

    def __call__(self, image):
        from PIL import Image
        if self.session is None:
            # Essai : le blanc devient transparent.
            im = image.convert("RGBA")
            im.putalpha(image.convert("L").point(lambda v: 0 if v > 245 else 255))
            return im
        from rembg import remove
        return remove(image, session=self.session).convert("RGBA")


def recadrer(image, cote, part=0.8):
    """Le sujet seul, centré, à `part` du cadre carré, sur fond transparent."""
    from PIL import Image
    boite = image.getchannel("A").point(lambda a: 255 if a > 16 else 0).getbbox()
    if boite:
        image = image.crop(boite)
    w, h = image.size
    echelle = (cote * part) / max(w, h, 1)
    image = image.resize((max(1, round(w * echelle)), max(1, round(h * echelle))), Image.LANCZOS)
    fond = Image.new("RGBA", (cote, cote), (0, 0, 0, 0))
    fond.paste(image, ((cote - image.width) // 2, (cote - image.height) // 2), image)
    return fond


def ecrire_candidats():
    """mot-a-mot/img/candidats.js : toutes les images présentes, par notion."""
    sujets = json.loads((ICI / "sujets.json").read_text(encoding="utf-8"))
    liste = {}
    for notion in sujets:
        dossier = IMG / notion
        if dossier.is_dir():
            fichiers = sorted(p.name for p in dossier.glob("*.webp"))
            if fichiers:
                liste[notion] = [f"img/{notion}/{f}" for f in fichiers]
    texte = ("// Produit par outils/images/generer.py : toutes les images générées,\n"
             "// avant la revue (mot-a-mot/revue.html). Ne pas éditer.\n"
             "var CANDIDATS = " + json.dumps(liste, ensure_ascii=False, indent=1) + ";\n")
    (IMG / "candidats.js").write_text(texte, encoding="utf-8")
    return sum(len(v) for v in liste.values())


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--mots", help="notions à faire, séparées par des virgules (défaut : toutes)")
    p.add_argument("--nombre", type=int, default=10, help="variantes par notion (défaut : 10)")
    p.add_argument("--taille", type=int, default=768, help="côté du WebP final, en px (défaut : 768)")
    p.add_argument("--pas", type=int, default=4, help="étapes de FLUX.1-schnell (défaut : 4)")
    p.add_argument("--rejets", help="rejets.json exporté par la page de revue : ces images sont refaites")
    p.add_argument("--essai", action="store_true", help="sans modèle ni rembg : vérifier la chaîne")
    a = p.parse_args()

    sujets = json.loads((ICI / "sujets.json").read_text(encoding="utf-8"))
    notions = list(sujets)
    if a.mots:
        demandees = [m.strip() for m in a.mots.split(",") if m.strip()]
        inconnues = [m for m in demandees if m not in sujets]
        if inconnues:
            sys.exit("Notions inconnues : " + ", ".join(inconnues))
        notions = demandees

    tentatives = lire_tentatives()
    if a.rejets:
        # Un rejet : le fichier est retiré, et sa prochaine tentative prend une
        # autre graine, donc donne une autre image.
        for chemin in json.loads(Path(a.rejets).read_text(encoding="utf-8")):
            f = RACINE / "mot-a-mot" / chemin
            if f.exists():
                f.unlink()
            # « img/chien/02-t1.webp » → la case « chien/02 »
            notion, nom = chemin.removeprefix("img/").split("/", 1)
            cle = notion + "/" + nom.removesuffix(".webp").split("-t")[0]
            tentatives[cle] = tentatives.get(cle, 0) + 1
        ecrire_tentatives(tentatives)

    a_faire = []
    for notion in notions:
        s = sujets[notion]
        for rang, variante in enumerate(s["variantes"][: a.nombre], start=1):
            t = tentatives.get(f"{notion}/{rang:02d}", 0)
            sortie = IMG / notion / nom_fichier(rang, t)
            if not sortie.exists():
                a_faire.append((notion, rang, variante, s["vue"], sortie))
    print(f"{len(a_faire)} image(s) à faire.", flush=True)
    if not a_faire:
        print(f"{ecrire_candidats()} image(s) dans mot-a-mot/img/candidats.js.")
        return

    modele = Essai() if a.essai else Modele(a.pas)
    detourer = Detourage(not a.essai)
    ORIGINAUX.mkdir(exist_ok=True)
    debut = time.time()
    for i, (notion, rang, variante, vue, sortie) in enumerate(a_faire, start=1):
        cle = f"{notion}/{rang:02d}"
        t = tentatives.get(cle, 0)
        invite = STYLE.format(variante=variante, vue=vue[0].upper() + vue[1:])
        brute = modele.dessiner(invite, graine(notion, rang, t), 1024)
        (ORIGINAUX / notion).mkdir(parents=True, exist_ok=True)
        brute.save(ORIGINAUX / notion / f"{rang:02d}-t{t}.png")
        image = recadrer(detourer(brute), a.taille)
        sortie.parent.mkdir(parents=True, exist_ok=True)
        image.save(sortie, "WEBP", quality=85, method=6)
        ecoule = time.time() - debut
        reste = ecoule / i * (len(a_faire) - i)
        print(f"[{i}/{len(a_faire)}] {cle} — {variante}  (encore ~{reste / 60:.0f} min)", flush=True)
        if i % 20 == 0:
            ecrire_candidats()
    print(f"Fini : {ecrire_candidats()} image(s) dans mot-a-mot/img/candidats.js. "
          "Ouvrir mot-a-mot/revue.html pour trier.")


if __name__ == "__main__":
    main()
