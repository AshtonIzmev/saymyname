// ==========================================================================
// STOCKAGE. Tout vit sur l'appareil, dans IndexedDB : cartes, paquets,
// boîtes, séances, révisions, et à part les médias (photos). Aucun
// serveur. Pour sauvegarder ou passer à un autre appareil : exporter une
// archive .zip, puis l'importer de l'autre côté.
//
// Un magasin par sorte d'enregistrement (cards, decks, deck_cards, sessions,
// reviews), plus « meta » et « media ». Chaque changement n'écrit que ce qui
// a changé : une note, c'est une entrée et une révision, pas tout l'état.
// L'état complet reste en mémoire pour la lecture.
// ==========================================================================
(function (racine) {
  "use strict";

  const BASE = "flashcards";
  const SORTES = ["cards", "decks", "deck_cards", "sessions", "reviews"];
  const FORMAT = "flashcards-sauvegarde";
  // 1 : un fichier JSON, photos en data URL dedans. 2 : une archive .zip,
  // sauvegarde.json et une photo par fichier (medias/<id>.webp…).
  const VERSION_FORMAT = 2;
  const VERSION_BASE = 2;

  let db = null;
  let etat = null;
  const urls = new Map(); // id média → URL objet, pour l'affichage
  const memoire = new Map(); // repli si IndexedDB est indisponible

  function nouvelId() {
    const o = new Uint8Array(16);
    // getRandomValues plutôt que randomUUID : ce dernier exige un contexte
    // sécurisé, et la page peut être ouverte en http ou depuis un fichier.
    racine.crypto.getRandomValues(o);
    return [...o].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function cleEntree(deckId, cardId) { return deckId + "|" + cardId; }

  function etatVide() {
    const e = {};
    for (const s of SORTES) e[s] = {};
    return e;
  }

  // ---------- IndexedDB, avec repli en mémoire ----------

  function requete(r) {
    return new Promise((ok, ko) => { r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
  }

  async function ouvrirBase() {
    if (!racine.indexedDB) return null;
    try {
      const r = indexedDB.open(BASE, VERSION_BASE);
      r.onupgradeneeded = () => {
        const base = r.result;
        const tx = r.transaction;
        for (const nom of SORTES.concat(["meta", "media"]))
          if (!base.objectStoreNames.contains(nom)) base.createObjectStore(nom);
        // Version 1 : tout l'état en un seul enregistrement, réécrit à chaque
        // note. On le répartit une fois dans les magasins, puis on l'efface.
        if (base.objectStoreNames.contains("etat")) {
          const ancien = tx.objectStore("etat").get("etat");
          ancien.onsuccess = () => {
            const e = ancien.result;
            if (e) {
              for (const sorte of SORTES)
                for (const [cle, valeur] of Object.entries(e[sorte] || {})) tx.objectStore(sorte).put(valeur, cle);
              if (e.migrations) tx.objectStore("meta").put(e.migrations, "migrations");
            }
            base.deleteObjectStore("etat");
          };
        }
      };
      const base = await requete(r);
      // Une autre page (ou une version plus récente) veut la base : on la lui
      // laisse plutôt que de la bloquer.
      base.onversionchange = () => base.close();
      return base;
    } catch (_) { return null; }
  }

  async function lireTout() {
    const e = etatVide();
    const tx = db.transaction(SORTES.concat(["meta"]), "readonly");
    await Promise.all(SORTES.map((sorte) => Promise.all([
      requete(tx.objectStore(sorte).getAllKeys()), requete(tx.objectStore(sorte).getAll()),
    ]).then(([cles, valeurs]) => { cles.forEach((cle, i) => { e[sorte][cle] = valeurs[i]; }); })));
    const migrations = await requete(tx.objectStore("meta").get("migrations"));
    if (migrations) e.migrations = migrations;
    return e;
  }

  function magasin(nom, mode) { return db.transaction(nom, mode).objectStore(nom); }

  // ---------- Écritures : seulement ce qui change ----------
  // Les changements d'une même tâche (une note : l'entrée, la révision) sont
  // groupés en une transaction. Les transactions s'enchaînent dans l'ordre.
  let ecriture = Promise.resolve();
  let lot = new Map();   // sorte → Map(clé → valeur, ou undefined pour effacer)
  let planifie = null;
  // La dernière écriture refusée (stockage plein, base fermée…). L'état en
  // mémoire reste juste, l'appareil ne le garde plus : l'application le dit
  // au départ, au lieu de laisser le parent noter dans le vide pendant des
  // semaines.
  let derniereErreur = null;

  function suivre(promesse) {
    ecriture = ecriture.then(() => promesse())
      .then(() => { derniereErreur = null; }, (e) => { derniereErreur = e || new Error("écriture refusée"); });
    return ecriture;
  }

  function transaction(magasins, remplir) {
    return new Promise((ok, ko) => {
      const tx = db.transaction(magasins, "readwrite");
      tx.oncomplete = () => ok();
      tx.onerror = () => ko(tx.error);
      tx.onabort = () => ko(tx.error || new Error("écriture annulée"));
      try { remplir(tx); } catch (e) { try { tx.abort(); } catch (_) {} ko(e); }
    });
  }

  function noter(sorte, cle, valeur) {
    if (!db) return Promise.resolve();
    if (!lot.has(sorte)) lot.set(sorte, new Map());
    lot.get(sorte).set(cle, valeur);
    if (!planifie) planifie = Promise.resolve().then(() => {
      planifie = null;
      const a = lot;
      lot = new Map();
      return suivre(() => transaction([...a.keys()], (tx) => {
        for (const [sorte, changements] of a) {
          const m = tx.objectStore(sorte);
          for (const [cle, valeur] of changements) { if (valeur === undefined) m.delete(cle); else m.put(valeur, cle); }
        }
      }));
    });
    return planifie;
  }

  // Tout réécrire : la première installation, et l'import d'une sauvegarde.
  function toutEcrire() {
    if (!db) return Promise.resolve();
    lot = new Map();
    return suivre(() => transaction(SORTES.concat(["meta"]), (tx) => {
      for (const sorte of SORTES) {
        const m = tx.objectStore(sorte);
        m.clear();
        for (const [cle, valeur] of Object.entries(etat[sorte])) m.put(valeur, cle);
      }
      tx.objectStore("meta").clear();
      if (etat.migrations) tx.objectStore("meta").put(etat.migrations, "migrations");
    }));
  }

  // Une promesse tenue quand tout ce qui a été demandé est sur le disque.
  function ecrit() { return (planifie || Promise.resolve()).then(() => ecriture); }

  // Les cartes de départ seulement : aucun enfant d'office. Le premier
  // lancement ouvre l'écran des enfants, et chaque enfant ajouté reçoit
  // toutes les cartes (voir ajouterPaquet).
  function semer() {
    for (const c of Graines.cartesDeDepart()) etat.cards[c.id] = c;
  }

  // Les anciennes versions enregistraient la voix du parent sur chaque carte :
  // il n'y a plus de son. On retire ces enregistrements de l'appareil ; le
  // résultat dit si l'état a changé et quels médias ont été supprimés.
  async function retirerAnciensSons() {
    const medias = new Set();
    let modifie = false;
    for (const c of Object.values(etat.cards)) {
      if (!("audio" in c)) continue;
      if (c.audio && c.audio.media) { medias.add(c.audio.media); await supprimerMedia(c.audio.media); }
      delete c.audio;
      noter("cards", c.id, c);
      modifie = true;
    }
    return { modifie, medias };
  }

  // Une installation d'avant la réserve : les lettres, couleurs, formes et
  // chiffres 4–5 que les enfants n'ont jamais vus passent en réserve, comme
  // sur une installation neuve. Ce qui a déjà été montré reste tel quel. Fait
  // une fois ; le parent réveille ensuite ce qu'il veut depuis les réglages.
  function mettreEnReserve() {
    if (etat.migrations && etat.migrations.reserve) return false;
    const vues = new Set(Object.values(etat.reviews).map((r) => r.card_id));
    let modifie = false;
    for (const c of Object.values(etat.cards)) {
      if (c.suspended || vues.has(c.id) || !Graines.groupeReserve(c)) continue;
      c.suspended = true;
      noter("cards", c.id, c);
      modifie = true;
    }
    etat.migrations = Object.assign({}, etat.migrations, { reserve: true });
    noter("meta", "migrations", etat.migrations);
    return modifie;
  }

  async function charger() {
    db = await ouvrirBase();
    etat = db ? await lireTout().catch(() => null) : null;
    // Ni carte ni migration : un appareil neuf.
    if (!etat || (!Object.keys(etat.cards).length && !etat.migrations)) {
      etat = etatVide();
      semer();
      etat.migrations = { reserve: true };
      await toutEcrire();
    } else {
      await retirerAnciensSons();
      mettreEnReserve();
      await ecrit();
    }
    // Demander au navigateur de ne pas effacer ces données pour faire de la
    // place : c'est le seul exemplaire, en dehors des sauvegardes.
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (_) {}
    return etat;
  }

  // ---------- Écritures ----------

  function enregistrerCarte(carte, deckIds) {
    const maintenant = Date.now();
    carte.updated_at = maintenant;
    if (!carte.created_at) carte.created_at = maintenant;
    etat.cards[carte.id] = carte;
    noter("cards", carte.id, carte);
    for (const d of deckIds || []) {
      const k = cleEntree(d, carte.id);
      if (!etat.deck_cards[k]) {
        etat.deck_cards[k] = Planificateur.nouvelleEntree(d, carte.id, maintenant);
        noter("deck_cards", k, etat.deck_cards[k]);
      }
    }
    return carte;
  }

  function enregistrerPaquet(paquet) {
    paquet.updated_at = Date.now();
    etat.decks[paquet.id] = paquet;
    return noter("decks", paquet.id, paquet);
  }

  // Un enfant de plus : un paquet à lui, avec toutes les cartes en boîte 1.
  // Identifiants « deck-1 », « deck-2 »… dans l'ordre d'ajout, jamais réutilisés
  // tant que le paquet existe.
  // `champs` complète le paquet (la couleur de l'enfant, par exemple).
  function ajouterPaquet(nom, champs) {
    const maintenant = Date.now();
    let n = 1;
    while (etat.decks["deck-" + n]) n++;
    const paquet = Object.assign({ id: "deck-" + n, name: nom, photo: null, daily_cap: Planificateur.PLAFOND_DEFAUT },
      champs || {}, { id: "deck-" + n, created_at: maintenant, updated_at: maintenant });
    etat.decks[paquet.id] = paquet;
    noter("decks", paquet.id, paquet);
    for (const id of Object.keys(etat.cards)) {
      const k = cleEntree(paquet.id, id);
      etat.deck_cards[k] = Planificateur.nouvelleEntree(paquet.id, id, maintenant);
      noter("deck_cards", k, etat.deck_cards[k]);
    }
    return paquet;
  }

  // Retirer un enfant efface ses progrès (boîtes, séances, révisions) et sa
  // photo. Les cartes restent : elles servent aux autres.
  async function retirerPaquet(deckId) {
    const paquet = etat.decks[deckId];
    if (!paquet) return;
    for (const sorte of ["deck_cards", "sessions", "reviews"]) {
      for (const [k, x] of Object.entries(etat[sorte])) {
        if (x.deck_id !== deckId) continue;
        delete etat[sorte][k];
        noter(sorte, k, undefined);
      }
    }
    delete etat.decks[deckId];
    await noter("decks", deckId, undefined);
    if (paquet.photo) await supprimerMedia(paquet.photo);
  }

  function enregistrerEntree(entree) {
    const k = cleEntree(entree.deck_id, entree.card_id);
    etat.deck_cards[k] = entree;
    return noter("deck_cards", k, entree);
  }

  function enregistrerSession(session) {
    etat.sessions[session.id] = session;
    return noter("sessions", session.id, session);
  }

  function ajouterRevue(revue) {
    etat.reviews[revue.id] = revue;
    return noter("reviews", revue.id, revue);
  }

  function entrees(deckId) {
    return Object.values(etat.deck_cards).filter((e) => e.deck_id === deckId);
  }

  function entree(deckId, cardId) { return etat.deck_cards[cleEntree(deckId, cardId)] || null; }

  // ---------- Médias (photos) ----------

  async function mettreMedia(id, blob) {
    if (db) await requete(magasin("media", "readwrite").put(blob, id));
    else memoire.set(id, blob);
    if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); }
  }

  async function ajouterMedia(blob) {
    const id = nouvelId();
    await mettreMedia(id, blob);
    return id;
  }

  async function supprimerMedia(id) {
    if (db) await requete(magasin("media", "readwrite").delete(id)).catch(() => {});
    else memoire.delete(id);
    if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); }
  }

  async function lireMedia(id) {
    if (!id) return null;
    if (!db) return memoire.get(id) || null;
    return (await requete(magasin("media", "readonly").get(id)).catch(() => null)) || null;
  }

  async function urlMedia(id) {
    if (!id) return null;
    if (urls.has(id)) return urls.get(id);
    const blob = await lireMedia(id);
    if (!blob) return null;
    const u = URL.createObjectURL(blob);
    urls.set(id, u);
    return u;
  }

  // Les URL déjà résolues, pour un rendu synchrone sur l'écran de l'enfant.
  function urlMediaConnue(id) { return urls.get(id) || null; }

  function mediasReferences(e) {
    const ids = new Set();
    for (const c of Object.values(e.cards)) {
      for (const im of c.images || []) if (im.media) ids.add(im.media);
    }
    for (const d of Object.values(e.decks)) if (d.photo) ids.add(d.photo);
    return ids;
  }

  // ---------- Archive .zip, sans dépendance ----------
  // Méthode « stockée » à l'écriture (les photos sont déjà compressées) ; à
  // la lecture, stockée ou « deflate » (une archive refaite par un autre
  // outil), grâce à DecompressionStream.

  const TABLE_CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(octets) {
    let c = 0xffffffff;
    for (let i = 0; i < octets.length; i++) c = TABLE_CRC[(c ^ octets[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function dateDos(d) {
    return {
      heure: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
      jour: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    };
  }

  // fichiers : [{ nom, blob }]. Les photos ne sont lues qu'une à une, pour
  // leur somme de contrôle : l'archive est un Blob fait de morceaux.
  async function fabriquerZip(fichiers) {
    const { heure, jour } = dateDos(new Date());
    const morceaux = [], central = [];
    let decalage = 0, tailleCentral = 0;
    for (const f of fichiers) {
      const nom = new TextEncoder().encode(f.nom);
      const octets = new Uint8Array(await f.blob.arrayBuffer());
      const crc = crc32(octets), taille = octets.length;
      const l = new DataView(new ArrayBuffer(30));
      l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true);
      l.setUint16(8, 0, true); l.setUint16(10, heure, true); l.setUint16(12, jour, true);
      l.setUint32(14, crc, true); l.setUint32(18, taille, true); l.setUint32(22, taille, true);
      l.setUint16(26, nom.length, true); l.setUint16(28, 0, true);
      morceaux.push(l.buffer, nom, f.blob);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint16(10, 0, true); c.setUint16(12, heure, true); c.setUint16(14, jour, true);
      c.setUint32(16, crc, true); c.setUint32(20, taille, true); c.setUint32(24, taille, true);
      c.setUint16(28, nom.length, true); c.setUint32(42, decalage, true);
      central.push(c.buffer, nom);
      decalage += 30 + nom.length + taille;
      tailleCentral += 46 + nom.length;
    }
    const fin = new DataView(new ArrayBuffer(22));
    fin.setUint32(0, 0x06054b50, true);
    fin.setUint16(8, fichiers.length, true); fin.setUint16(10, fichiers.length, true);
    fin.setUint32(12, tailleCentral, true); fin.setUint32(16, decalage, true);
    return new Blob(morceaux.concat(central, [fin.buffer]), { type: "application/zip" });
  }

  // Une Map nom → (type) => Promise<Blob>. Rien n'est lu avant d'être demandé.
  async function ouvrirZip(fichier) {
    const illisible = () => new Error("Cette archive n'est pas lisible.");
    const queue = new DataView(await fichier.slice(Math.max(0, fichier.size - 65557)).arrayBuffer());
    let i = queue.byteLength - 22;
    while (i >= 0 && queue.getUint32(i, true) !== 0x06054b50) i--;
    if (i < 0) throw illisible();
    const nombre = queue.getUint16(i + 10, true);
    const taille = queue.getUint32(i + 12, true);
    const debut = queue.getUint32(i + 16, true);
    const cd = new DataView(await fichier.slice(debut, debut + taille).arrayBuffer());
    const entrees = new Map();
    let p = 0;
    for (let k = 0; k < nombre; k++) {
      if (p + 46 > cd.byteLength || cd.getUint32(p, true) !== 0x02014b50) throw illisible();
      const methode = cd.getUint16(p + 10, true);
      const compresse = cd.getUint32(p + 20, true);
      const lNom = cd.getUint16(p + 28, true), lExtra = cd.getUint16(p + 30, true), lCom = cd.getUint16(p + 32, true);
      const local = cd.getUint32(p + 42, true);
      const nom = new TextDecoder().decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, lNom));
      entrees.set(nom, async (type) => {
        const h = new DataView(await fichier.slice(local, local + 30).arrayBuffer());
        if (h.getUint32(0, true) !== 0x04034b50) throw illisible();
        const donnees = local + 30 + h.getUint16(26, true) + h.getUint16(28, true);
        const brut = fichier.slice(donnees, donnees + compresse);
        if (methode === 0) return new Blob([brut], { type: type || "" });
        if (methode === 8 && typeof DecompressionStream === "function")
          return new Blob([await new Response(brut.stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer()], { type: type || "" });
        throw new Error("Cette archive est compressée d'une façon que ce navigateur ne sait pas lire.");
      });
      p += 46 + lNom + lExtra + lCom;
    }
    return entrees;
  }

  // ---------- Sauvegarde : exporter, importer ----------

  const EXTENSIONS = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/avif": "avif" };

  // Une archive .zip : sauvegarde.json (l'état complet) et chaque photo dans
  // son fichier, medias/<id>.<ext>. Ouvrable par n'importe quel outil zip.
  async function exporter() {
    const medias = {}, fichiers = [];
    for (const id of mediasReferences(etat)) {
      const blob = await lireMedia(id);
      if (!blob) continue;
      const type = blob.type || "application/octet-stream";
      const nom = "medias/" + id + "." + (EXTENSIONS[type] || "bin");
      medias[id] = { fichier: nom, type };
      fichiers.push({ nom, blob });
    }
    const contenu = { format: FORMAT, version: VERSION_FORMAT, exporte_le: Date.now(), etat, medias };
    fichiers.unshift({ nom: "sauvegarde.json", blob: new Blob([JSON.stringify(contenu)], { type: "application/json" }) });
    return fabriquerZip(fichiers);
  }

  function lireSauvegarde(texte) {
    let s;
    try { s = JSON.parse(texte); } catch (_) { throw new Error("Ce fichier n'est pas une sauvegarde lisible."); }
    if (!s || s.format !== FORMAT) throw new Error("Ce fichier n'est pas une sauvegarde des flashcards.");
    if (s.version > VERSION_FORMAT) throw new Error("Sauvegarde faite par une version plus récente de l'application.");
    for (const sorte of SORTES)
      if (!s.etat || typeof s.etat[sorte] !== "object" || s.etat[sorte] === null) throw new Error("Sauvegarde incomplète (" + sorte + ").");
    return s;
  }

  // Une sauvegarde, qu'elle soit une archive (version 2) ou un ancien fichier
  // JSON (version 1, photos en data URL) : son contenu et ses photos, toutes
  // lues avant qu'on ne touche à quoi que ce soit sur l'appareil.
  async function lireFichierSauvegarde(fichier) {
    const tete = new Uint8Array(await fichier.slice(0, 4).arrayBuffer());
    const blobs = {};
    if (tete[0] === 0x50 && tete[1] === 0x4b && tete[2] === 3 && tete[3] === 4) {
      const zip = await ouvrirZip(fichier);
      const json = zip.get("sauvegarde.json");
      if (!json) throw new Error("Ce fichier n'est pas une sauvegarde des flashcards.");
      const s = lireSauvegarde(await (await json("application/json")).text());
      for (const [id, m] of Object.entries(s.medias || {})) {
        const entree = m && zip.get(m.fichier);
        if (entree) blobs[id] = await entree(m.type);
      }
      return { s, blobs };
    }
    const s = lireSauvegarde(await fichier.text());
    for (const [id, dataUrl] of Object.entries(s.medias || {})) blobs[id] = await (await fetch(dataUrl)).blob();
    return { s, blobs };
  }

  // Remplace tout ce qui est sur cet appareil par le contenu de la sauvegarde.
  async function importer(fichier) {
    const { s, blobs } = await lireFichierSauvegarde(fichier);
    await ecrit();
    if (db) {
      await requete(magasin("media", "readwrite").clear());
      for (const [id, blob] of Object.entries(blobs)) await requete(magasin("media", "readwrite").put(blob, id));
    } else {
      memoire.clear();
      for (const [id, blob] of Object.entries(blobs)) memoire.set(id, blob);
    }
    for (const u of urls.values()) URL.revokeObjectURL(u);
    urls.clear();
    etat = etatVide();
    for (const sorte of SORTES) Object.assign(etat[sorte], s.etat[sorte]);
    if (s.etat.migrations) etat.migrations = s.etat.migrations;
    const { medias: sons } = await retirerAnciensSons();
    mettreEnReserve();
    await toutEcrire();
    return {
      cartes: Object.keys(etat.cards).length,
      revues: Object.keys(etat.reviews).length,
      medias: Object.keys(blobs).filter((id) => !sons.has(id)).length,
      exporte_le: s.exporte_le,
    };
  }

  racine.Stockage = {
    charger, nouvelId, cleEntree,
    get etat() { return etat; },
    // Faux quand IndexedDB est indisponible : tout vit en mémoire, rien ne
    // survit à la fermeture.
    get persistant() { return !!db; },
    get derniereErreur() { return derniereErreur; },
    // Tenue quand tout ce qui a été demandé est écrit (pour les tests).
    ecrit,
    enregistrerCarte, enregistrerPaquet, ajouterPaquet, retirerPaquet, enregistrerEntree, enregistrerSession, ajouterRevue,
    entrees, entree, ajouterMedia, lireMedia, urlMedia, urlMediaConnue, mettreMedia,
    exporter, importer,
  };
})(typeof self !== "undefined" ? self : this);
