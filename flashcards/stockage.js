// ==========================================================================
// STOCKAGE. Tout vit sur l'appareil, dans IndexedDB : cartes, paquets,
// boîtes, séances, révisions, et à part les médias (photos). Aucun
// serveur. Pour sauvegarder ou passer à un autre appareil : exporter un
// fichier unique, puis l'importer de l'autre côté.
// ==========================================================================
(function (racine) {
  "use strict";

  const BASE = "flashcards";
  const SORTES = ["cards", "decks", "deck_cards", "sessions", "reviews"];
  const FORMAT = "flashcards-sauvegarde";
  const VERSION_FORMAT = 1;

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
      const r = indexedDB.open(BASE, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore("etat");
        r.result.createObjectStore("media");
      };
      return await requete(r);
    } catch (_) { return null; }
  }

  function magasin(nom, mode) { return db.transaction(nom, mode).objectStore(nom); }

  let ecriture = Promise.resolve();
  // La dernière écriture refusée (stockage plein, base fermée…). L'état en
  // mémoire reste juste, l'appareil ne le garde plus : l'application le dit
  // au départ, au lieu de laisser le parent noter dans le vide pendant des
  // semaines.
  let derniereErreur = null;
  function sauver() {
    if (!db) return Promise.resolve();
    // Les écritures s'enchaînent : la dernière gagne toujours.
    ecriture = ecriture
      .then(() => requete(magasin("etat", "readwrite").put(etat, "etat")))
      .then(() => { derniereErreur = null; }, (e) => { derniereErreur = e || new Error("écriture refusée"); });
    return ecriture;
  }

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
      modifie = true;
    }
    etat.migrations = Object.assign({}, etat.migrations, { reserve: true });
    return modifie;
  }

  async function charger() {
    db = await ouvrirBase();
    etat = db ? await requete(magasin("etat", "readonly").get("etat")).catch(() => null) : null;
    if (!etat) {
      etat = etatVide();
      semer();
      etat.migrations = { reserve: true };
      await sauver();
    } else {
      const sons = (await retirerAnciensSons()).modifie;
      if (mettreEnReserve() || sons || !(etat.migrations && etat.migrations.reserve)) await sauver();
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
    for (const d of deckIds || []) {
      const k = cleEntree(d, carte.id);
      if (!etat.deck_cards[k]) etat.deck_cards[k] = Planificateur.nouvelleEntree(d, carte.id, maintenant);
    }
    sauver();
    return carte;
  }

  function enregistrerPaquet(paquet) {
    paquet.updated_at = Date.now();
    etat.decks[paquet.id] = paquet;
    sauver();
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
    for (const id of Object.keys(etat.cards))
      etat.deck_cards[cleEntree(paquet.id, id)] = Planificateur.nouvelleEntree(paquet.id, id, maintenant);
    sauver();
    return paquet;
  }

  // Retirer un enfant efface ses progrès (boîtes, séances, révisions) et sa
  // photo. Les cartes restent : elles servent aux autres.
  async function retirerPaquet(deckId) {
    const paquet = etat.decks[deckId];
    if (!paquet) return;
    for (const [k, e] of Object.entries(etat.deck_cards)) if (e.deck_id === deckId) delete etat.deck_cards[k];
    for (const [k, s] of Object.entries(etat.sessions)) if (s.deck_id === deckId) delete etat.sessions[k];
    for (const [k, r] of Object.entries(etat.reviews)) if (r.deck_id === deckId) delete etat.reviews[k];
    delete etat.decks[deckId];
    await sauver();
    if (paquet.photo) await supprimerMedia(paquet.photo);
  }

  function enregistrerEntree(entree) {
    etat.deck_cards[cleEntree(entree.deck_id, entree.card_id)] = entree;
    sauver();
  }

  function enregistrerSession(session) {
    etat.sessions[session.id] = session;
    sauver();
  }

  function ajouterRevue(revue) {
    etat.reviews[revue.id] = revue;
    sauver();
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

  // ---------- Sauvegarde : exporter, importer ----------

  function enDataUrl(blob) {
    return new Promise((ok, ko) => {
      const r = new FileReader();
      r.onload = () => ok(r.result);
      r.onerror = () => ko(r.error);
      r.readAsDataURL(blob);
    });
  }

  // Un seul fichier JSON : l'état complet, et chaque photo encodée
  // en data URL. Lisible, sans dépendance, réimportable tel quel.
  async function exporter() {
    const medias = {};
    for (const id of mediasReferences(etat)) {
      const blob = await lireMedia(id);
      if (blob) medias[id] = await enDataUrl(blob);
    }
    const contenu = { format: FORMAT, version: VERSION_FORMAT, exporte_le: Date.now(), etat, medias };
    return new Blob([JSON.stringify(contenu)], { type: "application/json" });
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

  // Remplace tout ce qui est sur cet appareil par le contenu de la sauvegarde.
  async function importer(fichier) {
    const s = lireSauvegarde(await fichier.text());
    const blobs = {};
    for (const [id, dataUrl] of Object.entries(s.medias || {})) blobs[id] = await (await fetch(dataUrl)).blob();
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
    await sauver();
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
    enregistrerCarte, enregistrerPaquet, ajouterPaquet, retirerPaquet, enregistrerEntree, enregistrerSession, ajouterRevue,
    entrees, entree, ajouterMedia, lireMedia, urlMedia, urlMediaConnue, mettreMedia,
    exporter, importer,
  };
})(typeof self !== "undefined" ? self : this);
