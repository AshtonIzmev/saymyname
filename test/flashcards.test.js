// L'écran d'accueil et les flashcards, dans un vrai Chromium, servis en
// http comme par n'importe quel hébergement statique (IndexedDB, sauvegarde
// exportée puis importée sur un deuxième appareil).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const zlib = require("node:zlib");

const RACINE = path.join(__dirname, "..");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };

// Un serveur de fichiers minimal, l'équivalent du nginx de production.
function serveurStatique() {
  return http.createServer((req, res) => {
    let rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (rel.endsWith("/")) rel += "index.html";
    const fichier = path.join(RACINE, path.normalize(rel));
    if (!fichier.startsWith(RACINE) || !fs.existsSync(fichier) || !fs.statSync(fichier).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(fichier)] || "application/octet-stream" });
    fs.createReadStream(fichier).pipe(res);
  });
}

function chargerPlaywright() {
  try { return require("playwright"); } catch (_) {}
  const { execSync } = require("node:child_process");
  return require(path.join(execSync("npm root -g").toString().trim(), "playwright"));
}

let navigateur, serveur, base;

before(async () => {
  serveur = serveurStatique();
  await new Promise((ok) => serveur.listen(0, ok));
  base = "http://127.0.0.1:" + serveur.address().port;
  navigateur = await chargerPlaywright().chromium.launch();
});
after(async () => {
  if (navigateur) await navigateur.close();
  await new Promise((ok) => serveur.close(ok));
});

async function ouvrir(chemin, taille) {
  const contexte = await navigateur.newContext({ viewport: taille || { width: 1280, height: 800 }, hasTouch: true, serviceWorkers: "block" });
  const page = await contexte.newPage();
  const erreurs = [];
  page.on("pageerror", (e) => erreurs.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) erreurs.push(m.text()); });
  await page.goto(base + chemin);
  if (chemin.includes("flashcards")) await page.waitForFunction(() => window.flashcards && window.flashcards.pret);
  return { page, contexte, erreurs };
}

// Gestes au doigt (et non à la souris) : chaque contact a son propre pointerId,
// comme sur la tablette. À un doigt, c'est l'enfant ; à deux, le parent.
async function doigt(page) {
  const cdp = await page.context().newCDPSession(page);
  const envoyer = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  const X = 640, Y = 400;
  const points = (n, dx, dy) => Array.from({ length: n }, (_, i) => ({ id: i + 1, x: X + i * 60 + dx, y: Y + dy }));
  const glisser = async (n, dx, dy) => {
    await envoyer("touchStart", points(n, 0, 0));
    for (let k = 1; k <= 4; k++) await envoyer("touchMove", points(n, (dx * k) / 4, (dy * k) / 4));
    await envoyer("touchEnd", []);
  };
  const appuiLong = async (n, ms) => {
    await envoyer("touchStart", points(n, 0, 0));
    await page.waitForTimeout(ms);
    await envoyer("touchEnd", []);
  };
  return {
    unDoigt: { glisser: (dx, dy) => glisser(1, dx, dy), appuiLong: (ms) => appuiLong(1, ms) },
    deuxDoigts: { glisser: (dx, dy) => glisser(2, dx, dy), appuiLong: (ms) => appuiLong(2, ms) },
    troisDoigts: { glisser: (dx, dy) => glisser(3, dx, dy), appuiLong: (ms) => appuiLong(3, ms) },
  };
}

// Le premier lancement ouvre l'écran des enfants : on en ajoute (deck-1,
// deck-2…), puis on attend qu'IndexedDB ait tout écrit avant d'aller ailleurs.
async function ouvrirAvecEnfants(chemin, taille, noms) {
  const o = await ouvrir("/flashcards/index.html", taille);
  await o.page.waitForSelector("#vue-enfants:not([hidden])");
  for (const n of noms || ["Léa", "Sami"]) {
    await o.page.fill("#nouvel-enfant", n);
    await o.page.click("#ajouter-enfant");
  }
  await ecrituresFaites(o.page);
  if (chemin !== "/flashcards/index.html") {
    await o.page.goto(base + chemin);
    await o.page.reload(); // « #parent » seul ne recharge pas la page
    await o.page.waitForFunction(() => window.flashcards && window.flashcards.pret);
  } else await o.page.click("#enfants-retour");
  return o;
}

// Tout ce qui a été demandé est sur le disque.
function ecrituresFaites(page) {
  return page.evaluate(() => Stockage.ecrit());
}

// Une base d'avant (version 1) : tout l'état en un seul enregistrement « etat ».
// Écrite depuis l'accueil (même origine, flashcards fermées), puis on rouvre.
async function installerBaseV1(page, etat) {
  await page.goto(base + "/index.html");
  await page.evaluate(async (etat) => {
    await new Promise((ok, ko) => { const r = indexedDB.deleteDatabase("flashcards"); r.onsuccess = ok; r.onerror = ko; r.onblocked = ok; });
    const db = await new Promise((ok, ko) => {
      const r = indexedDB.open("flashcards", 1);
      r.onupgradeneeded = () => { r.result.createObjectStore("etat"); r.result.createObjectStore("media"); };
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ko(r.error);
    });
    await new Promise((ok, ko) => { const t = db.transaction("etat", "readwrite"); t.objectStore("etat").put(etat, "etat"); t.oncomplete = ok; t.onerror = ko; });
    db.close();
  }, etat);
  await page.goto(base + "/flashcards/index.html");
  await page.waitForFunction(() => window.flashcards && window.flashcards.pret);
}

// Les fichiers d'une archive .zip (méthode stockée), lus en Node.
function lireZip(octets) {
  let fin = octets.length - 22;
  while (fin >= 0 && octets.readUInt32LE(fin) !== 0x06054b50) fin--;
  const nombre = octets.readUInt16LE(fin + 10);
  let p = octets.readUInt32LE(fin + 16);
  const fichiers = {};
  for (let k = 0; k < nombre; k++) {
    const methode = octets.readUInt16LE(p + 10), taille = octets.readUInt32LE(p + 20);
    const lNom = octets.readUInt16LE(p + 28), lExtra = octets.readUInt16LE(p + 30), lCom = octets.readUInt16LE(p + 32);
    const local = octets.readUInt32LE(p + 42);
    const nom = octets.toString("utf8", p + 46, p + 46 + lNom);
    const donnees = local + 30 + octets.readUInt16LE(local + 26) + octets.readUInt16LE(local + 28);
    assert.equal(methode, 0, "archive stockée");
    assert.equal(zlib.crc32(octets.subarray(donnees, donnees + taille)), octets.readUInt32LE(p + 16), "somme de contrôle de " + nom);
    fichiers[nom] = octets.subarray(donnees, donnees + taille);
    p += 46 + lNom + lExtra + lCom;
  }
  return fichiers;
}

// Une archive .zip compressée (deflate), comme la referait un autre outil.
function zipDeflate(fichiers) {
  const locaux = [], central = [];
  let decalage = 0;
  for (const [nom, contenu] of Object.entries(fichiers)) {
    const n = Buffer.from(nom), comp = zlib.deflateRawSync(contenu), crc = zlib.crc32(contenu);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(8, 8);
    l.writeUInt32LE(crc, 14); l.writeUInt32LE(comp.length, 18); l.writeUInt32LE(contenu.length, 22); l.writeUInt16LE(n.length, 26);
    locaux.push(l, n, comp);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(contenu.length, 24); c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(decalage, 42);
    central.push(c, n);
    decalage += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(fichiers).length, 8); e.writeUInt16LE(Object.keys(fichiers).length, 10);
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(decalage, 16);
  return Buffer.concat([...locaux, cd, e]);
}

// Rendre l'enfant n° deckIndex actif : une tape sur sa puce, au départ.
async function choisirEnfant(page, deckIndex) {
  const deck = "deck-" + (deckIndex + 1);
  await page.waitForSelector("#vue-depart:not([hidden])");
  if (await page.evaluate(() => flashcards.enfantActif) === deck) return;
  await page.click(".puce-enfant[data-enfant='" + deck + "']");
  await page.waitForFunction((d) => flashcards.enfantActif === d, deck);
}

// Appuyer et maintenir un bouton du parent (Parent, encore).
async function maintenir(page, selecteur, ms) {
  const b = await page.locator(selecteur).boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms || 1000);
  await page.mouse.up();
}

async function commencerSeance(page, deckIndex, mode) {
  await choisirEnfant(page, deckIndex);
  await page.click(mode === "choice" ? "#mode-choisir" : "#mode-montrer");
  await page.waitForSelector("#vue-enfant:not([hidden])");
}

// Un PNG uni, sans dépendance.
function png(couleur) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const morceau = (type, data) => { const t = Buffer.from(type); const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([l, t, data, c]); };
  const w = 40, h = 30;
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const ligne = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3).map((_, i) => couleur[i % 3])]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), morceau("IHDR", ihdr),
    morceau("IDAT", zlib.deflateSync(Buffer.concat(Array(h).fill(ligne)))), morceau("IEND", Buffer.alloc(0))]);
}

test("accueil : deux jeux, chacun mène à son application et en revient", async () => {
  const { page, contexte, erreurs } = await ouvrir("/");
  const jeux = await page.$$eval(".jeu", (as) => as.map((a) => ({ nom: a.querySelector(".nom").textContent, href: a.getAttribute("href") })));
  assert.deepEqual(jeux, [{ nom: "Mot à Mot", href: "mot-a-mot/index.html" }, { nom: "Flashcards", href: "flashcards/index.html" }]);

  await page.click("#jeu-mot-a-mot");
  await page.waitForFunction(() => window.motAMot && window.motAMot.etat);
  await page.click("#bouton-jeux");
  await page.waitForSelector("#jeu-flashcards");
  await page.click("#jeu-flashcards");
  await page.waitForFunction(() => window.flashcards && window.flashcards.pret);
  // Premier lancement : l'écran des enfants, avec sa sortie vers les jeux.
  await page.click("#enfants-jeux");
  await page.waitForSelector("#jeu-mot-a-mot");
  await page.click("#jeu-flashcards");
  await page.fill("#nouvel-enfant", "Léa");
  await page.click("#ajouter-enfant");
  await page.click("#enfants-retour");
  await page.click("#lien-jeux");
  await page.waitForSelector("#jeu-mot-a-mot");
  assert.deepEqual(erreurs, []);
  await contexte.close();

  // L'accueil s'ouvre aussi depuis un fichier, comme Mot à Mot.
  const c2 = await navigateur.newContext();
  const p2 = await c2.newPage();
  const e2 = [];
  p2.on("pageerror", (e) => e2.push(String(e)));
  await p2.goto("file://" + path.join(__dirname, "..", "index.html"));
  assert.equal(await p2.locator(".jeu").count(), 2);
  assert.deepEqual(e2, []);
  await c2.close();
});

test("enfants : premier lancement, ajouter, choisir l'actif, le retrouver au rechargement, en retirer un", async () => {
  const { page, contexte, erreurs } = await ouvrir("/flashcards/index.html");
  // Aucun enfant d'office : l'écran des enfants, pas de départ derrière.
  await page.waitForSelector("#vue-enfants:not([hidden])");
  const cartes = await page.evaluate(() => Object.keys(Stockage.etat.cards).length);
  assert.ok(cartes > 100, "les cartes de départ sont là : " + cartes);
  assert.equal(await page.evaluate(() => Object.keys(Stockage.etat.decks).length), 0);
  assert.equal(await page.isVisible("#enfants-retour"), false);
  assert.equal(await page.isVisible("#enfants-jeux"), true);
  assert.equal(await page.isVisible("#enfants-parent"), true, "une sauvegarde peut être importée avant tout");

  await page.click("#ajouter-enfant");
  assert.match(await page.textContent("#enfants-message"), /Il manque le prénom/);
  await page.fill("#nouvel-enfant", "  Léa ");
  await page.click("#ajouter-enfant");
  // Le premier enfant est actif d'office, avec toutes les cartes en boîte 1.
  assert.equal(await page.evaluate(() => flashcards.enfantActif), "deck-1");
  assert.deepEqual(await page.evaluate(() => [Stockage.etat.decks["deck-1"].name, Stockage.entrees("deck-1").length,
    Stockage.entrees("deck-1").every((e) => e.box === 1)]), ["Léa", cartes, true]);
  assert.equal(await page.getAttribute("[data-choisir='deck-1']", "aria-pressed"), "true");
  await page.click("#enfants-retour");
  assert.match(await page.textContent("#enfant-actif"), /Léa/);
  assert.equal((await page.textContent("#changer-enfant")).trim(), "Ajouter un enfant");
  assert.match(await page.textContent("#mode-info"), /3 cartes pour cette séance/);

  // Un deuxième : ajouté, pas actif tant qu'on ne le choisit pas.
  await page.click("#changer-enfant");
  await page.fill("#nouvel-enfant", "Sami");
  await page.click("#ajouter-enfant");
  assert.equal(await page.evaluate(() => flashcards.enfantActif), "deck-1");
  await page.click("[data-choisir='deck-2']");
  assert.equal(await page.getAttribute("[data-choisir='deck-2']", "aria-pressed"), "true");
  assert.equal(await page.getAttribute("[data-choisir='deck-1']", "aria-pressed"), "false");
  await page.click("#enfants-retour");
  assert.match(await page.textContent("#enfant-actif"), /Sami/);
  assert.equal((await page.textContent("#changer-enfant")).trim(), "Gérer les enfants");

  // L'enfant actif est retenu sur l'appareil.
  await ecrituresFaites(page);
  await page.reload();
  await page.waitForFunction(() => window.flashcards && window.flashcards.pret);
  assert.equal(await page.isVisible("#vue-depart"), true);
  assert.match(await page.textContent("#enfant-actif"), /Sami/);

  // Une séance pour Sami, puis on le retire : ses progrès partent avec lui,
  // les cartes restent, et Léa redevient l'enfant actif.
  await commencerSeance(page, 1, "show");
  await page.keyboard.press("ArrowRight");
  await page.evaluate(() => { flashcards.config.verrouFini = 10; });
  await page.keyboard.press("Escape");
  await page.waitForSelector("#vue-depart:not([hidden])");
  assert.equal(await page.evaluate(() => Object.values(Stockage.etat.reviews).filter((r) => r.deck_id === "deck-2").length), 1);
  await page.click("#changer-enfant");
  page.once("dialog", (d) => d.dismiss());
  await page.click("[data-retirer='deck-2']");
  assert.equal(await page.evaluate(() => !!Stockage.etat.decks["deck-2"]), true, "refuser la confirmation ne retire rien");
  page.once("dialog", (d) => d.accept());
  await page.click("[data-retirer='deck-2']");
  await page.waitForFunction(() => !Stockage.etat.decks["deck-2"]);
  const reste = await page.evaluate(() => ({
    entrees: Object.values(Stockage.etat.deck_cards).filter((e) => e.deck_id === "deck-2").length,
    revues: Object.values(Stockage.etat.reviews).filter((r) => r.deck_id === "deck-2").length,
    seances: Object.values(Stockage.etat.sessions).filter((x) => x.deck_id === "deck-2").length,
    cartes: Object.keys(Stockage.etat.cards).length,
    actif: flashcards.enfantActif,
  }));
  assert.deepEqual(reste, { entrees: 0, revues: 0, seances: 0, cartes, actif: "deck-1" });
  assert.equal(await page.locator("#liste-enfants .paquet-reglage").count(), 1);

  // Un enfant ajouté plus tard reçoit aussi les cartes ajoutées entre-temps.
  await page.evaluate(() => Stockage.enregistrerCarte({ id: "carte-x", type: "word", label: "tonton", category: "famille", extras: {},
    source: "emoji", note: "", suspended: false, suspended_until: null,
    images: [{ id: "x0", emoji: "👨", media: null, is_primary: true, order: 0 }] }, ["deck-1"]));
  await page.fill("#nouvel-enfant", "Noé");
  await page.click("#ajouter-enfant");
  const noe = await page.evaluate(() => Object.values(Stockage.etat.decks).find((d) => d.name === "Noé").id);
  assert.equal(await page.evaluate((id) => !!Stockage.entree(id, "carte-x"), noe), true);
  assert.deepEqual(erreurs, []);
  await contexte.close();
});

test("départ : changer d'enfant d'une tape, chacun sa couleur, son filtre et son dernier mode ; raccourcis rappelés", async () => {
  const { page, contexte, erreurs } = await ouvrirAvecEnfants("/flashcards/index.html", null, ["Léa", "Sami", "Noé"]);
  await page.waitForSelector("#vue-depart:not([hidden])");
  // Tous les enfants au départ, l'actif coché.
  const puces = await page.$$eval(".puce-enfant", (bs) => bs.map((b) => [b.dataset.enfant, b.getAttribute("aria-checked")]));
  assert.deepEqual(puces, [["deck-1", "true"], ["deck-2", "false"], ["deck-3", "false"]]);
  // Trois couleurs différentes, enregistrées dans les paquets (elles suivent la sauvegarde).
  const couleurs = await page.evaluate(() => Object.values(Stockage.etat.decks).map((d) => d.color));
  assert.equal(new Set(couleurs).size, 3, "une couleur par enfant : " + couleurs);
  const theme = () => page.evaluate(() => [getComputedStyle(document.documentElement).getPropertyValue("--enfant").trim(),
    getComputedStyle(document.documentElement).backgroundColor]);
  const [c1, fond1] = await theme();
  assert.equal(c1, couleurs[0]);

  // Une tape : Sami joue, sans passer par l'écran des enfants.
  await page.click(".puce-enfant[data-enfant='deck-2']");
  assert.equal(await page.evaluate(() => flashcards.enfantActif), "deck-2");
  assert.equal(await page.isVisible("#vue-depart"), true);
  assert.equal(await page.getAttribute(".puce-enfant[data-enfant='deck-2']", "aria-checked"), "true");
  const [c2, fond2] = await theme();
  assert.equal(c2, couleurs[1]);
  assert.notEqual(fond2, fond1, "le départ change de teinte avec l'enfant");

  // Le filtre est retenu par enfant : Chiffres pour Sami, Tout pour Léa.
  await page.click("#filtre [data-filtre='nombres']");
  await page.keyboard.press("1");
  assert.equal(await page.evaluate(() => flashcards.enfantActif), "deck-1", "touche 1 → le premier enfant");
  assert.equal(await page.getAttribute("#filtre [data-filtre='tout']", "aria-checked"), "true");
  await page.keyboard.press("2");
  assert.equal(await page.getAttribute("#filtre [data-filtre='nombres']", "aria-checked"), "true");
  await page.keyboard.press("8");
  assert.equal(await page.evaluate(() => flashcards.enfantActif), "deck-2", "une touche sans enfant ne fait rien");

  // Le dernier mode est marqué, et Entrée le relance.
  assert.equal(await page.isVisible("#mode-montrer .tuile-marque"), true);
  assert.equal(await page.isVisible("#mode-choisir .tuile-marque"), false);
  await page.evaluate(() => { flashcards.config.verrouFini = 10; });
  // Entrée, alors que le bouton « Chiffres » a encore le focus.
  await page.keyboard.press("Enter");
  await page.waitForSelector("#vue-enfant:not([hidden])");
  assert.equal(await page.evaluate(() => [flashcards.seance.deck, flashcards.seance.mode, flashcards.seance.filtre].join()), "deck-2,show,nombres");
  // L'écran de la séance porte la teinte de l'enfant.
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("vue-enfant")).backgroundColor), fond2);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#vue-depart:not([hidden])");

  // Les raccourcis sont rappelés au départ.
  const rappel = await page.textContent("#raccourcis");
  for (const t of ["→", "↑", "←", "su", "hésitant", "pas su", "Échap", "deux doigts"]) assert.ok(rappel.includes(t), "raccourci absent : " + t);

  // La couleur se change dans l'écran des enfants.
  await page.click("#changer-enfant");
  await page.click(".paquet-reglage[data-deck='deck-3'] .nuance[title='sarcelle']");
  assert.equal(await page.evaluate(() => Stockage.etat.decks["deck-3"].color), "#00796b");
  assert.equal(await page.getAttribute(".paquet-reglage[data-deck='deck-3'] .nuance[title='sarcelle']", "aria-checked"), "true");
  // Les cartes par jour, aux boutons − et +, bornées.
  const cap = page.locator(".paquet-reglage[data-deck='deck-3'] input[type='number']");
  await page.click(".paquet-reglage[data-deck='deck-3'] .pas[aria-label='Une carte de plus']");
  assert.equal(await cap.inputValue(), "7");
  assert.equal(await page.evaluate(() => Stockage.etat.decks["deck-3"].daily_cap), 7);
  await page.click(".paquet-reglage[data-deck='deck-3'] .pas[aria-label='Une carte de moins']");
  assert.equal(await page.isDisabled(".paquet-reglage[data-deck='deck-3'] .pas[aria-label='Une carte de moins']"), true, "6 est le minimum");
  assert.deepEqual(erreurs, []);
  await contexte.close();
});

test("séance « montrer » : écran nu, l'enfant à un doigt ne note rien, le parent note à deux doigts, appui long → « fini » verrouillé", async () => {
  const { page, contexte, erreurs } = await ouvrirAvecEnfants("/flashcards/index.html");
  assert.match(await page.textContent("#enfant-actif"), /Léa/);
  await page.evaluate(() => { flashcards.config.verrouFini = 1500; });
  await commencerSeance(page, 0, "show");

  // Premier jour : tout est neuf, donc trois cartes (au plus trois nouvelles),
  // et des mots : un enfant de deux ans ne commence pas par l'alphabet.
  const file = await page.evaluate(() => flashcards.seance.file.map((c) => c.id));
  assert.equal(file.length, 3);
  assert.ok(file.every((id) => id.startsWith("word-")), "un paquet neuf ouvre sur des mots : " + file);
  // Rien d'autre qu'une image et un mot : aucun bouton, aucun lien, aucune barre.
  assert.equal(await page.locator("#vue-enfant button, #vue-enfant a, #vue-enfant input").count(), 0);
  assert.equal(await page.locator("#scene .visuel").count(), 1);
  assert.equal(await page.locator("#scene .etiquette").count(), 1);
  const visuel = await page.locator("#scene .visuel").boundingBox();
  assert.ok(visuel.height >= 0.6 * 800, "l'image occupe ~70 % de l'écran : " + visuel.height);
  // Le souffleur, pour le parent : la carte est nouvelle, on donne le mot.
  assert.match(await page.textContent("#souffleur"), /Nouveau : dis le mot/);
  assert.ok(/·/.test(await page.textContent("#souffleur")), "une relance suit");
  const souffleur = await page.locator("#souffleur").boundingBox();
  assert.ok(souffleur.y >= visuel.y + visuel.height, "le souffleur est sous l'image");
  assert.ok(souffleur.y + souffleur.height <= 800, "et dans l'écran");
  // Éteint dans les réglages : plus rien en mode montrer.
  await page.evaluate(() => { localStorage.setItem("flashcards.souffleur", "0"); flashcards.rendre(); });
  assert.equal(await page.isHidden("#souffleur"), true);
  await page.evaluate(() => { localStorage.removeItem("flashcards.souffleur"); flashcards.rendre(); });
  assert.equal(await page.isVisible("#souffleur"), true);

  // Tap sur l'image : rien ne se passe, ni note ni changement de carte.
  await page.click("#scene .visuel");
  assert.equal(await page.evaluate(() => flashcards.seance.i), 0);

  // Les gestes d'un enfant : un doigt qui traîne, un doigt qui reste posé,
  // une paume. Rien ne se note, rien ne se termine.
  const toucher = await doigt(page);
  await toucher.unDoigt.glisser(250, 0);
  await toucher.unDoigt.appuiLong(1100);
  await toucher.troisDoigts.glisser(250, 0);
  await toucher.troisDoigts.appuiLong(1100);
  assert.equal(await page.evaluate(() => flashcards.seance.i), 0, "un doigt (ou une paume) ne note jamais");
  assert.equal(await page.isVisible("#vue-enfant"), true, "un doigt posé ne termine pas la séance");

  await toucher.deuxDoigts.glisser(250, 0);   // → su
  await toucher.deuxDoigts.glisser(0, -250);  // ↑ hésitant
  assert.equal(await page.evaluate(() => flashcards.seance.i), 2);
  const entrees = await page.evaluate((ids) => ids.map((id) => Stockage.entree("deck-1", id)), file);
  assert.deepEqual(entrees.slice(0, 2).map((e) => [e.box, e.reviews]), [[2, 1], [1, 1]]);
  assert.equal(entrees[2].reviews, 0);
  // Le deuxième enfant n'est pas touché.
  assert.equal(await page.evaluate((id) => Stockage.entree("deck-2", id).reviews, file[0]), 0);

  // Appui long à deux doigts : fin de séance, par le parent.
  await toucher.deuxDoigts.appuiLong(1100);
  assert.equal(await page.isVisible("#vue-fini"), true);
  assert.equal((await page.textContent("#vue-fini .fini")).trim(), "fini");
  const seance = await page.evaluate(() => Object.values(Stockage.etat.sessions)[0]);
  assert.equal(seance.ended_by, "parent");
  // Verrouillé : taper ne sert à rien, puis retour au départ.
  await page.mouse.click(640, 400);
  assert.equal(await page.isVisible("#vue-fini"), true);
  await page.waitForSelector("#vue-depart:not([hidden])", { timeout: 4000 });

  // Séance suivante sur la même page : les glissements marchent encore
  // après un appui long.
  await commencerSeance(page, 0, "show");
  await toucher.deuxDoigts.glisser(250, 0);
  assert.equal(await page.evaluate(() => flashcards.seance.i), 1, "le glissement après un appui long est bien noté");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#vue-depart:not([hidden])", { timeout: 4000 });

  // Tout est resté sur l'appareil, et survit à un rechargement.
  await page.reload();
  await page.waitForFunction(() => window.flashcards && window.flashcards.pret);
  assert.equal(await page.evaluate(() => Object.keys(Stockage.etat.reviews).length), 3);
  assert.equal(await page.evaluate((id) => Stockage.entree("deck-1", id).box, file[0]), 2);
  assert.deepEqual(erreurs, []);
  await contexte.close();
});

test("séance « choisir » : seulement après « montrer » ; deux images sans étiquette, note automatique, fondu de l'autre image", async () => {
  const { page, contexte, erreurs } = await ouvrirAvecEnfants("/flashcards/index.html");
  await page.evaluate(() => { flashcards.config.verrouFini = 300; flashcards.config.attenteErreur = 300; });

  // Paquet neuf : rien n'a été donné en montrer, donc rien à choisir. La
  // tuile le dit, et n'ouvre pas de séance.
  await choisirEnfant(page, 1);
  assert.equal(await page.isDisabled("#mode-choisir"), true);
  assert.match(await page.textContent("#mode-choisir .tuile-sous"), /d'abord Montrer/);
  await page.click("#mode-choisir", { force: true });
  assert.equal(await page.isVisible("#vue-depart"), true);

  // Une séance montrer : trois mots donnés, deux hésitants, un pas su.
  await page.click("#mode-montrer");
  await page.waitForSelector("#vue-enfant:not([hidden])");
  const donnes = await page.evaluate(() => flashcards.seance.file.map((c) => c.id));
  for (const touche of ["ArrowUp", "ArrowUp", "ArrowLeft"]) await page.keyboard.press(touche);
  await page.waitForSelector("#vue-depart:not([hidden])", { timeout: 4000 });

  // Maintenant Choisir propose exactement ces trois-là.
  assert.equal(await page.isDisabled("#mode-choisir"), false);
  assert.match(await page.textContent("#mode-choisir .tuile-sous"), /où est/);
  await page.click("#mode-choisir");
  await page.waitForSelector("#vue-enfant:not([hidden])");
  assert.deepEqual((await page.evaluate(() => flashcards.seance.file.map((c) => c.id))).sort(), donnes.slice().sort());
  assert.equal(await page.locator("#scene .option").count(), 2);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll("#scene .etiquette")].map((e) => e.textContent).join("")), "");
  // Le souffleur donne au parent le mot à demander, même souffleur éteint.
  const cibleAffichee = await page.evaluate(() => [document.querySelector("#souffleur b").textContent, flashcards.carteCourante.label]);
  assert.equal(cibleAffichee[0], cibleAffichee[1]);
  await page.evaluate(() => { localStorage.setItem("flashcards.souffleur", "0"); flashcards.rendre(); });
  assert.match(await page.textContent("#souffleur"), /où est/);
  await page.evaluate(() => { localStorage.removeItem("flashcards.souffleur"); flashcards.rendre(); });

  // Bonne réponse du premier coup.
  let cote = await page.evaluate(() => flashcards.seance.essai.cote);
  const cible = await page.evaluate(() => flashcards.carteCourante.id);
  const distracteur = await page.evaluate(() => flashcards.seance.essai.distracteur);
  assert.notEqual(distracteur.id, cible);
  const categories = await page.evaluate((d) => [Planificateur.categorie(flashcards.carteCourante), Planificateur.categorie(d)], distracteur);
  assert.notEqual(categories[0], categories[1], "jamais deux animaux face à face");
  const revuesDistracteur = await page.evaluate((id) => Stockage.entree("deck-2", id).reviews, distracteur.id);
  const toucher = await doigt(page);
  await page.locator("#scene .option").nth(cote).tap();
  const apres = await page.evaluate((c) => ({
    estompee: document.querySelectorAll("#scene .option")[1 - c].classList.contains("estompee"),
    etiquette: document.querySelectorAll("#scene .option")[c].querySelector(".etiquette").textContent,
  }), cote);
  assert.equal(apres.estompee, true);
  assert.ok(apres.etiquette.length > 0, "l'étiquette apparaît sous la cible");
  await toucher.deuxDoigts.glisser(0, 250); // ↓ : on garde la note automatique
  let r = await page.evaluate((id) => Object.values(Stockage.etat.reviews).find((x) => x.card_id === id && x.session_id === flashcards.seance.id), cible);
  assert.deepEqual([r.grade, r.touches, r.mode, r.distractor_card_id], ["knew", 1, "choice", distracteur.id]);
  // La révision ne compte que pour la cible, jamais pour le distracteur
  // (vérifié maintenant : il peut être la cible d'une carte suivante).
  assert.equal(await page.evaluate((id) => Stockage.entree("deck-2", id).reviews, distracteur.id), revuesDistracteur);

  // Deux erreurs : pas su, et le parent peut forcer « hésitant » par glissement.
  cote = await page.evaluate(() => flashcards.seance.essai.cote);
  const cible2 = await page.evaluate(() => flashcards.carteCourante.id);
  // La mauvaise, deux fois de suite : la seconde est ignorée (silence d'une
  // seconde en vrai, 300 ms ici). Les deux touchers dans le même tour pour
  // que le test ne dépende pas de la vitesse de la machine.
  await page.evaluate((i) => { flashcards.toucherOption(i); flashcards.toucherOption(i); }, 1 - cote);
  assert.equal(await page.evaluate(() => flashcards.seance.essai.touchers), 1);
  await page.waitForTimeout(600);
  await page.keyboard.press(String(2 - cote));
  assert.equal(await page.evaluate(() => flashcards.seance.essai.auto), "didnt_know");
  await toucher.deuxDoigts.glisser(0, -250);
  r = await page.evaluate((id) => Object.values(Stockage.etat.reviews).find((x) => x.card_id === id && x.session_id === flashcards.seance.id), cible2);
  assert.deepEqual([r.grade, r.touches], ["hesitant", 2]);

  // Le tableau de bord ne compte pas une réussite en choisir comme un mot dit.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#vue-depart:not([hidden])", { timeout: 4000 });
  await maintenir(page, "#ouvrir-parent");
  await page.click("[data-onglet='tableau']");
  await page.click("#tableau-enfant button[data-deck='deck-2']");
  const dits = await page.$eval(".carte-stats[data-deck='deck-2'] dl", (dl) => {
    const dts = [...dl.querySelectorAll("dt")];
    const i = dts.findIndex((d) => /mots dits/.test(d.textContent));
    return dl.querySelectorAll("dd")[i].textContent;
  });
  assert.equal(dits, "0");
  assert.deepEqual(erreurs, []);
  await contexte.close();
});

test("parent : ajouter une carte, elle apparaît dans la séance suivante", async () => {
  const appareil = await ouvrirAvecEnfants("/flashcards/index.html#parent", { width: 390, height: 844 });
  const tel = appareil.page;
  await tel.waitForSelector("#vue-parent:not([hidden])");
  await tel.fill("#ajout-emoji", "🦔");
  await tel.fill("#ajout-mot", "Hérisson");
  await tel.selectOption("#ajout-categorie", "animal");
  await tel.uncheck("#ajout-paquets input[value='deck-2']");
  await tel.click("#ajout-enregistrer-carte");
  await tel.waitForFunction(() => /ajoutée/.test(document.getElementById("ajout-message").textContent));
  const herisson = await tel.evaluate(() => Object.values(Stockage.etat.cards).find((c) => c.label === "hérisson"));
  assert.ok(herisson, "la carte est enregistrée");
  assert.equal(herisson.source, "emoji");
  assert.deepEqual(await tel.evaluate((id) => Object.values(Stockage.etat.deck_cards).filter((e) => e.card_id === id).map((e) => [e.deck_id, e.box]), herisson.id),
    [["deck-1", 1]]);

  // Liste des cartes : recherche et fiche.
  await tel.click("[data-onglet='cartes']");
  await tel.fill("#filtre-texte", "hérisson");
  assert.equal(await tel.locator("#liste-cartes li").count(), 1);
  await tel.click("#liste-cartes li");
  assert.equal(await tel.isVisible("#fiche"), true);
  await tel.click("#fiche >> text=Fermer");

  // Elle est dans la séance suivante du premier enfant.
  await tel.click("#parent-fermer");
  await commencerSeance(tel, 0, "show");
  const ids = await tel.evaluate(() => flashcards.seance.file.map((c) => c.id));
  assert.ok(ids.includes(herisson.id), "la nouvelle carte passe en tête des nouvelles");
  assert.deepEqual(appareil.erreurs, []);
  await appareil.contexte.close();
});

test("parent : import en masse, réglages, tableau de bord", async () => {
  const { page, contexte, erreurs } = await ouvrirAvecEnfants("/flashcards/index.html#parent");
  await page.click("[data-onglet='reglages']");
  // Prénom et plafond : dans l'écran des enfants.
  await page.click("#reglages-enfants");
  const nom = page.locator(".paquet-reglage[data-deck='deck-1'] input[type='text']");
  await nom.fill("Adam");
  await nom.dispatchEvent("change");
  const cap = page.locator(".paquet-reglage[data-deck='deck-1'] input[type='number']");
  await cap.fill("40");
  await cap.dispatchEvent("change");
  assert.equal(await cap.inputValue(), "15", "plafond borné à 6–15");
  assert.equal(await page.evaluate(() => Stockage.etat.decks["deck-1"].name), "Adam");
  // Retour au côté parent, là où on était.
  await page.click("#enfants-retour");
  assert.equal(await page.isVisible("#onglet-reglages"), true);

  // Import : tonton.png et tonton-2.png → une carte, deux images.
  await page.setInputFiles("#import-fichiers", [
    { name: "tonton.png", mimeType: "image/png", buffer: png([200, 40, 40]) },
    { name: "tonton-2.png", mimeType: "image/png", buffer: png([40, 40, 200]) },
    { name: "mamie.png", mimeType: "image/png", buffer: png([40, 200, 40]) },
  ]);
  await page.waitForFunction(() => /créée/.test(document.getElementById("import-message").textContent));
  const tonton = await page.evaluate(() => Object.values(Stockage.etat.cards).find((c) => c.label === "tonton"));
  assert.equal(tonton.images.length, 2);
  assert.equal(tonton.images.filter((i) => i.is_primary).length, 1);
  // Recadrée au carré, en WebP.
  const recadree = await page.evaluate(async (id) => {
    const b = await Stockage.lireMedia(id);
    const bmp = await createImageBitmap(b);
    return [b.type, bmp.width, bmp.height];
  }, tonton.images[0].media);
  assert.deepEqual(recadree, ["image/webp", 30, 30]);

  // La réserve : les lettres dorment, un bouton les réveille, un autre les y remet.
  assert.deepEqual(await page.$$eval("#reserve .groupe", (gs) => gs.map((g) => g.dataset.groupe)), ["lettres", "couleurs", "formes", "grands-nombres"]);
  assert.match(await page.textContent("#reserve .groupe[data-groupe='lettres']"), /26 cartes · en réserve/);
  assert.equal(await page.evaluate(() => Object.values(Stockage.etat.cards).filter((c) => c.type === "letter" && !c.suspended).length), 0);
  await page.click("#reserve .groupe[data-groupe='lettres'] button");
  assert.equal(await page.evaluate(() => Object.values(Stockage.etat.cards).filter((c) => c.type === "letter" && c.suspended).length), 0);
  assert.match(await page.textContent("#reserve .groupe[data-groupe='lettres']"), /en séance/);
  assert.match(await page.textContent("#reserve .groupe[data-groupe='lettres'] button"), /Mettre en réserve/);
  // La suspension d'un mois posée depuis la fiche n'est pas une mise en réserve.
  assert.equal(await page.evaluate(() => Stockage.etat.cards["letter-A"].suspended_until), null);

  // Tableau de bord : un enfant à la fois, jamais côte à côte.
  await page.click("[data-onglet='tableau']");
  assert.equal(await page.locator(".carte-stats").count(), 1);
  assert.match(await page.textContent(".carte-stats[data-deck='deck-1'] h3"), /Adam/);
  assert.equal(await page.getAttribute("#tableau-enfant button[data-deck='deck-1']", "aria-checked"), "true");
  await page.click("#tableau-enfant button[data-deck='deck-2']");
  assert.equal(await page.locator(".carte-stats").count(), 1);
  assert.equal(await page.locator(".carte-stats[data-deck='deck-2']").count(), 1);
  assert.equal(await page.getAttribute("#tableau-enfant button[data-deck='deck-2']", "aria-checked"), "true");
  assert.deepEqual(erreurs, []);

  // Sur l'écran du mode : le filtre Lettres apparaît maintenant que les lettres
  // sont réveillées ; Chiffres aussi (1 à 3 sont en séance dès le départ).
  await page.click("#parent-fermer");
  await page.waitForSelector("#vue-depart:not([hidden])");
  assert.equal(await page.isVisible("#filtre button[data-filtre='lettres']"), true);
  assert.equal(await page.isVisible("#filtre button[data-filtre='nombres']"), true);
  await page.click("#filtre button[data-filtre='lettres']");
  assert.match(await page.textContent("#mode-info"), /3 cartes/);
  await contexte.close();
});

test("réserve : sans lettres actives, pas de filtre Lettres ; une installation d'avant la réserve y passe ses cartes jamais vues", async () => {
  const { page, contexte, erreurs } = await ouvrirAvecEnfants("/flashcards/index.html");
  assert.equal(await page.isVisible("#filtre button[data-filtre='lettres']"), false);
  assert.equal(await page.isVisible("#filtre button[data-filtre='nombres']"), true, "les chiffres 1 à 3 sont en séance");
  assert.equal(await page.isVisible("#filtre button[data-filtre='tout']"), true);

  // Une base d'avant la réserve (et d'avant les magasins séparés : un seul
  // enregistrement) : tout actif, la lettre A déjà montrée.
  const ancien = await page.evaluate(() => {
    const etat = JSON.parse(JSON.stringify(Stockage.etat));
    delete etat.migrations;
    for (const c of Object.values(etat.cards)) c.suspended = false;
    etat.reviews["r-a"] = { id: "r-a", session_id: "s", deck_id: "deck-1", card_id: "letter-A", grade: "knew", mode: "show", at: Date.now() };
    return etat;
  });
  await installerBaseV1(page, ancien);
  // Tout est passé dans les magasins, l'ancien enregistrement est effacé.
  const base_ = await page.evaluate(() => new Promise((ok) => {
    const r = indexedDB.open("flashcards");
    r.onsuccess = () => { const n = [...r.result.objectStoreNames].sort(); r.result.close(); ok(n); };
  }));
  assert.deepEqual(base_, ["cards", "deck_cards", "decks", "media", "meta", "reviews", "sessions"]);
  assert.deepEqual(await page.evaluate(() => [Object.keys(Stockage.etat.decks).sort(), Object.keys(Stockage.etat.deck_cards).length, !!Stockage.etat.reviews["r-a"]]),
    [["deck-1", "deck-2"], Object.keys(ancien.deck_cards).length, true]);
  const apres = await page.evaluate(() => ({
    a: Stockage.etat.cards["letter-A"].suspended,
    b: Stockage.etat.cards["letter-B"].suspended,
    rouge: Stockage.etat.cards["word-rouge"].suspended,
    chien: Stockage.etat.cards["word-chien"].suspended,
    quatre: Stockage.etat.cards["number-4"].suspended,
    trois: Stockage.etat.cards["number-3"].suspended,
    fait: Stockage.etat.migrations.reserve,
  }));
  assert.deepEqual(apres, { a: false, b: true, rouge: true, chien: false, quatre: true, trois: false, fait: true }, "déjà vue : reste ; jamais vue : en réserve");
  // Le filtre Lettres est là : A est active.
  assert.equal(await page.isVisible("#filtre button[data-filtre='lettres']"), true);
  assert.deepEqual(erreurs, []);
  await contexte.close();
});

test("plafond quotidien : une deuxième séance le même jour ne propose que le reste, et rien ne verrouille l'écran", async () => {
  const { page, contexte } = await ouvrirAvecEnfants("/flashcards/index.html");
  // Des révisions « aujourd'hui » pour le deuxième enfant jusqu'au plafond.
  await page.evaluate(() => {
    const d = Stockage.etat.decks["deck-2"];
    Stockage.enregistrerPaquet(Object.assign({}, d, { daily_cap: 6 }));
    const deja = Planificateur.restantAujourdhui(Object.values(Stockage.etat.reviews), "deck-2", 6, Date.now());
    for (let i = 0; i < deja; i++)
      Stockage.ajouterRevue({ id: "test-" + i, session_id: "x", deck_id: "deck-2", card_id: "word-chat", grade: "knew", mode: "show", at: Date.now() });
  });
  await choisirEnfant(page, 1);
  assert.match(await page.textContent("#mode-info"), /Plafond du jour atteint/);
  await page.click("#mode-montrer");
  // Un appui de trop sur une tuile n'enferme pas le parent trente secondes
  // devant « fini » : on reste sur le choix du mode.
  assert.equal(await page.isVisible("#vue-depart"), true);
  assert.equal(await page.isVisible("#vue-fini"), false);
  assert.equal(await page.evaluate(() => Object.keys(Stockage.etat.sessions).length), 0, "aucune séance vide enregistrée");
  await contexte.close();
});

test("fiche : reposer une carte pour un seul enfant, et l'écran de l'enfant prévient quand rien ne s'enregistre", async () => {
  const { page, contexte, erreurs } = await ouvrirAvecEnfants("/flashcards/index.html#parent");
  await page.click("[data-onglet='cartes']");
  await page.fill("#filtre-texte", "chien");
  await page.click("#liste-cartes li");
  await page.click("#fiche button[data-repos='deck-1']");
  const repos = await page.evaluate(() => ({
    j1: Planificateur.enRepos(Stockage.entree("deck-1", "word-chien"), Date.now()),
    j2: Planificateur.enRepos(Stockage.entree("deck-2", "word-chien"), Date.now()),
    drapeau: document.querySelector("#liste-cartes li .drapeaux").textContent,
  }));
  assert.deepEqual([repos.j1, repos.j2], [true, false], "le repos ne vaut que pour un enfant");
  assert.match(repos.drapeau, /repos/);
  // Le premier enfant ne la voit plus en séance ; le deuxième si.
  const vue = await page.evaluate(() => [1, 2].map((n) =>
    Planificateur.choisirSession(Stockage.etat.cards, Stockage.entrees("deck-" + n), { cap: 200, maxNouvelles: 200 }).some((c) => c.id === "word-chien")));
  assert.deepEqual(vue, [false, true]);
  // Réveiller.
  await page.click("#liste-cartes li");
  assert.match(await page.textContent("#fiche button[data-repos='deck-1']"), /Réveiller/);
  await page.click("#fiche button[data-repos='deck-1']");
  assert.equal(await page.evaluate(() => Planificateur.enRepos(Stockage.entree("deck-1", "word-chien"), Date.now())), false);

  // Le stockage refuse d'écrire (plein, fermé…) : le départ le dit, en rouge,
  // au lieu de laisser noter dans le vide.
  await page.evaluate(async () => {
    IDBObjectStore.prototype.put = () => { throw new DOMException("plein", "QuotaExceededError"); };
    Stockage.enregistrerPaquet(Object.assign({}, Stockage.etat.decks["deck-1"], { name: "Adam" }));
    await new Promise((ok) => setTimeout(ok, 50));
  });
  assert.ok(await page.evaluate(() => !!Stockage.derniereErreur), "l'erreur est retenue");
  await page.click("#parent-fermer");
  assert.match(await page.textContent("#statut-depart"), /n'enregistre plus/);
  assert.equal(await page.$eval("#statut-depart", (el) => el.classList.contains("erreur")), true);
  assert.deepEqual(erreurs, []);
  await contexte.close();
});

test("sauvegarde : exporter sur la tablette, importer sur un autre appareil, tout y est", async () => {
  // Appareil A : des progrès, une photo, un prénom.
  const a = await ouvrirAvecEnfants("/flashcards/index.html#parent");
  await a.page.evaluate(async () => {
    const photo = await Stockage.ajouterMedia(new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/webp" }));
    Stockage.enregistrerCarte({ id: "carte-a", type: "word", label: "papi", category: "famille", extras: {},
      source: "photo", note: "", created_at: 0, suspended: false, suspended_until: null,
      images: [{ id: "i1", media: photo, emoji: null, is_primary: true, order: 0 }] }, ["deck-1"]);
    Stockage.enregistrerPaquet(Object.assign({}, Stockage.etat.decks["deck-2"], { name: "Ilyas" }));
    const e = Stockage.entree("deck-1", "word-chien");
    Stockage.enregistrerEntree(Planificateur.noter(e, "knew", Date.now()));
    Stockage.ajouterRevue({ id: "r-a", session_id: "s-a", deck_id: "deck-1", card_id: "word-chien", grade: "knew", mode: "show", at: Date.now() });
  });
  await a.page.click("[data-onglet='reglages']");
  assert.match(await a.page.textContent("#sauvegarde-statut"), /Aucune sauvegarde/);
  const [telechargement] = await Promise.all([a.page.waitForEvent("download"), a.page.click("#exporter")]);
  assert.match(telechargement.suggestedFilename(), /^flashcards-\d{4}-\d{2}-\d{2}\.zip$/);
  const fichier = await telechargement.path();
  const archive = lireZip(fs.readFileSync(fichier));
  const contenu = JSON.parse(archive["sauvegarde.json"].toString("utf8"));
  assert.equal(contenu.format, "flashcards-sauvegarde");
  assert.equal(contenu.version, 2);
  const [photo] = Object.values(contenu.medias);
  assert.equal(Object.keys(contenu.medias).length, 1, "la photo est dans l'archive");
  assert.match(photo.fichier, /^medias\/[0-9a-f]+\.webp$/);
  assert.deepEqual([...archive[photo.fichier]], [1, 2, 3, 4], "la photo, à part, telle quelle");
  await a.page.waitForFunction(() => /téléchargée/.test(document.getElementById("sauvegarde-message").textContent));
  assert.match(await a.page.textContent("#sauvegarde-statut"), /Dernière sauvegarde/);

  // Appareil B, vierge : importer remplace tout par la sauvegarde.
  const b = await ouvrir("/flashcards/index.html#parent");
  await b.page.click("[data-onglet='reglages']");
  b.page.once("dialog", (d) => d.accept());
  await b.page.setInputFiles("#importer-sauvegarde", fichier);
  await b.page.waitForFunction(() => /importée/.test(document.getElementById("sauvegarde-message").textContent));
  const recu = await b.page.evaluate(async () => {
    const c = Stockage.etat.cards["carte-a"];
    const photo = await Stockage.lireMedia(c.images[0].media);
    return {
      label: c.label,
      photo: [photo.type, [...new Uint8Array(await photo.arrayBuffer())]],
      boite: Stockage.entree("deck-1", "word-chien").box,
      revues: Object.keys(Stockage.etat.reviews),
      prenom: Stockage.etat.decks["deck-2"].name,
      membre: !!Stockage.entree("deck-1", "carte-a") && !Stockage.entree("deck-2", "carte-a"),
    };
  });
  assert.deepEqual(recu, {
    label: "papi", photo: ["image/webp", [1, 2, 3, 4]],
    boite: 2, revues: ["r-a"], prenom: "Ilyas", membre: true,
  });
  // Les tuiles de départ ont suivi, et tout survit au rechargement.
  await b.page.reload();
  await b.page.waitForFunction(() => window.flashcards && window.flashcards.pret);
  assert.equal(await b.page.evaluate(() => Stockage.etat.decks["deck-2"].name), "Ilyas");
  assert.equal(await b.page.evaluate(async () => !!(await Stockage.lireMedia(Stockage.etat.cards["carte-a"].images[0].media))), true);

  // Un fichier qui n'est pas une sauvegarde est refusé sans rien toucher.
  b.page.once("dialog", (d) => d.accept());
  await b.page.click("[data-onglet='reglages']");
  await b.page.setInputFiles("#importer-sauvegarde", { name: "photo.json", mimeType: "application/json", buffer: Buffer.from('{"bonjour":1}') });
  await b.page.waitForFunction(() => /pas une sauvegarde/.test(document.getElementById("sauvegarde-message").textContent));
  assert.equal(await b.page.evaluate(() => !!Stockage.etat.cards["carte-a"]), true);

  // Refuser la confirmation n'importe rien.
  const c = await ouvrir("/flashcards/index.html#parent");
  await c.page.click("[data-onglet='reglages']");
  c.page.once("dialog", (d) => d.dismiss());
  await c.page.setInputFiles("#importer-sauvegarde", fichier);
  await c.page.waitForTimeout(300);
  assert.equal(await c.page.evaluate(() => !!Stockage.etat.cards["carte-a"]), false);

  assert.deepEqual(a.erreurs, []);
  assert.deepEqual(b.erreurs, []);
  await Promise.all([a.contexte.close(), b.contexte.close(), c.contexte.close()]);
});

test("stockage : une note n'écrit que ce qui change, et une archive compressée par un autre outil s'importe", async () => {
  const { page, contexte, erreurs } = await ouvrirAvecEnfants("/flashcards/index.html");
  await commencerSeance(page, 0, "show");
  await ecrituresFaites(page);
  await page.evaluate(() => {
    window.__ecrits = [];
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (v, k) { window.__ecrits.push(this.name); return put.call(this, v, k); };
  });
  await page.keyboard.press("ArrowRight");
  await ecrituresFaites(page);
  assert.deepEqual((await page.evaluate(() => window.__ecrits)).sort(), ["deck_cards", "reviews"], "une note : son entrée et sa révision");
  // Et la note survit au rechargement.
  const carte = await page.evaluate(() => Object.values(Stockage.etat.reviews)[0].card_id);
  await page.reload();
  await page.waitForFunction(() => window.flashcards && window.flashcards.pret);
  assert.equal(await page.evaluate((c) => Stockage.entree("deck-1", c).box, carte), 2);

  // Une sauvegarde repassée par un autre outil (compressée) : elle s'importe.
  const etat = await page.evaluate(() => Stockage.etat);
  etat.decks["deck-2"].name = "Inès";
  const zip = zipDeflate({
    "sauvegarde.json": Buffer.from(JSON.stringify({ format: "flashcards-sauvegarde", version: 2, exporte_le: Date.now(), etat,
      medias: { "photo-1": { fichier: "medias/photo-1.png", type: "image/png" } } })),
    "medias/photo-1.png": png([10, 200, 30]),
  });
  await page.goto(base + "/flashcards/index.html#parent");
  await page.reload();
  await page.waitForFunction(() => window.flashcards && window.flashcards.pret);
  await page.click("[data-onglet='reglages']");
  page.once("dialog", (d) => d.accept());
  await page.setInputFiles("#importer-sauvegarde", { name: "repassee.zip", mimeType: "application/zip", buffer: zip });
  await page.waitForFunction(() => /importée/.test(document.getElementById("sauvegarde-message").textContent));
  assert.equal(await page.evaluate(() => Stockage.etat.decks["deck-2"].name), "Inès");
  assert.equal(await page.evaluate(async () => (await Stockage.lireMedia("photo-1")).type), "image/png");
  // Une archive qui n'est pas une sauvegarde est refusée sans rien toucher.
  page.once("dialog", (d) => d.accept());
  await page.setInputFiles("#importer-sauvegarde", { name: "autre.zip", mimeType: "application/zip", buffer: zipDeflate({ "lisez-moi.txt": Buffer.from("bonjour") }) });
  await page.waitForFunction(() => /pas une sauvegarde/.test(document.getElementById("sauvegarde-message").textContent));
  assert.equal(await page.evaluate(() => Stockage.etat.decks["deck-2"].name), "Inès");
  assert.deepEqual(erreurs, []);
  await contexte.close();
});

test("petits gardes-fous : « Parent » se maintient, « fini » plus court quand le parent finit, « encore » relance quelques cartes", async () => {
  const { page, contexte, erreurs } = await ouvrirAvecEnfants("/flashcards/index.html");
  await page.waitForSelector("#vue-depart:not([hidden])");
  // Une tape sur « Parent » n'ouvre rien : elle dit seulement « Maintenir ».
  await page.click("#ouvrir-parent");
  assert.equal(await page.isVisible("#vue-depart"), true);
  assert.equal((await page.textContent("#ouvrir-parent")).trim(), "Maintenir");
  await maintenir(page, "#ouvrir-parent");
  assert.equal(await page.isVisible("#vue-parent"), true, "maintenu, il ouvre");
  await page.click("#parent-fermer");
  // Au clavier, tout de suite.
  await page.focus("#ouvrir-parent");
  await page.keyboard.press("Enter");
  assert.equal(await page.isVisible("#vue-parent"), true, "au clavier, il ouvre");
  await page.click("#parent-fermer");

  // Le parent finit : « fini » ne verrouille que quelques secondes.
  await page.evaluate(() => { flashcards.config.verrouFini = 30000; flashcards.config.verrouFiniParent = 300; });
  await commencerSeance(page, 0, "show");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  assert.equal(await page.isVisible("#vue-fini"), true, "Échap finit la séance sans sauter « fini »");
  await page.waitForSelector("#vue-depart:not([hidden])", { timeout: 2000 });

  // Séance finie d'elle-même (plafond, ou plus rien de prévu) : « fini »
  // verrouillé, mais « encore » est là.
  await page.evaluate(() => { flashcards.config.verrouFiniParent = 30000; });
  await page.click("#mode-montrer");
  await page.waitForSelector("#vue-enfant:not([hidden])");
  while (await page.evaluate(() => !!flashcards.seance)) await page.keyboard.press("ArrowRight");
  assert.equal(await page.isVisible("#vue-fini"), true);
  assert.match(await page.evaluate(() => Object.values(Stockage.etat.sessions).at(-1).ended_by), /^(cap|epuise)$/);
  assert.equal(await page.isVisible("#encore"), true);
  // Une tape d'enfant ne relance rien.
  await page.click("#encore");
  await page.waitForTimeout(200);
  assert.equal(await page.isVisible("#vue-fini"), true);
  // Maintenu : trois cartes de plus, au-delà du plafond.
  await maintenir(page, "#encore");
  await page.waitForSelector("#vue-enfant:not([hidden])");
  assert.deepEqual(await page.evaluate(() => [flashcards.seance.file.length, flashcards.seance.mode, flashcards.seance.deck]), [3, "show", "deck-1"]);
  assert.equal(await page.evaluate(() => Object.values(Stockage.etat.sessions).at(-1).encore), true);
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  assert.equal(await page.isVisible("#vue-fini"), true);
  // Au clavier : Entrée pour encore, Échap pour revenir.
  if (await page.isVisible("#encore")) {
    await page.keyboard.press("Enter");
    await page.waitForSelector("#vue-enfant:not([hidden])");
    await page.keyboard.press("Escape");
  }
  await page.keyboard.press("Escape");
  await page.waitForSelector("#vue-depart:not([hidden])", { timeout: 1000 });
  assert.deepEqual(erreurs, []);
  await contexte.close();
});

test("au départ : les photos d'abord, puis le rappel de sauvegarde seulement quand il y a des progrès à perdre", async () => {
  const { page, contexte } = await ouvrirAvecEnfants("/flashcards/index.html");
  // Paquet neuf, que des emoji : on commence par des photos de la maison.
  assert.match(await page.textContent("#statut-depart"), /photos de la maison/);
  await page.evaluate(async () => {
    const photo = await Stockage.ajouterMedia(new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }));
    Stockage.enregistrerCarte({ id: "doudou", type: "word", label: "doudou", category: "objet", extras: {}, source: "photo", note: "",
      created_at: Date.now(), suspended: false, suspended_until: null, images: [{ id: "i", media: photo, emoji: null, is_primary: true, order: 0 }] }, ["deck-1"]);
  });
  await page.reload();
  await page.waitForFunction(() => window.flashcards && window.flashcards.pret);
  assert.equal((await page.textContent("#statut-depart")).trim(), "", "une photo, rien à perdre : pas de rappel");
  await page.evaluate(() => {
    Stockage.ajouterRevue({ id: "r", session_id: "s", deck_id: "deck-1", card_id: "word-chien", grade: "knew", mode: "show", at: Date.now() });
  });
  await page.reload();
  await page.waitForFunction(() => window.flashcards && window.flashcards.pret);
  assert.match(await page.textContent("#statut-depart"), /Aucune sauvegarde/);
  await page.evaluate(() => localStorage.setItem("flashcards.derniereSauvegarde", String(Date.now() - 2 * 86400000)));
  await page.reload();
  await page.waitForFunction(() => window.flashcards && window.flashcards.pret);
  assert.equal((await page.textContent("#statut-depart")).trim(), "", "sauvegarde récente : pas de rappel");
  await contexte.close();
});

test("police emoji embarquée : chargée en COLRv1, et elle couvre chaque emoji des deux jeux", async () => {
  const Graines = require("../flashcards/graines.js");
  const { charger } = require("./charger");
  const emojis = new Set();
  for (const [e] of Graines.MOTS) emojis.add(e);
  for (const l of Object.values(Graines.IMAGES_COULEURS)) for (const e of l) emojis.add(e);
  for (const [, , e] of Graines.LETTRES) emojis.add(e);
  for (const [, , objets] of Graines.NOMBRES) for (const e of objets) emojis.add(e);
  for (const n of charger().NOTIONS) emojis.add(n[0]);
  assert.ok(emojis.size > 150);

  for (const chemin of ["/flashcards/index.html", "/mot-a-mot/index.html", "/"]) {
    const { page, contexte, erreurs } = await ouvrir(chemin);
    const r = await page.evaluate(async (liste) => {
      await document.fonts.load('40px "Jeux Emoji"', liste.join(""));
      const faces = [...document.fonts].filter((f) => f.family.replace(/"/g, "") === "Jeux Emoji");
      const plages = faces.flatMap((f) => f.unicodeRange.split(",").map((p) => {
        const m = p.trim().match(/^U\+([0-9A-F]+)(?:-([0-9A-F]+))?$/i);
        return [parseInt(m[1], 16), parseInt(m[2] || m[1], 16)];
      }));
      const couvert = (cp) => plages.some(([a, b]) => cp >= a && cp <= b);
      const manquants = [];
      for (const e of liste) for (const ch of e) {
        const cp = ch.codePointAt(0);
        if (cp !== 0xfe0f && !couvert(cp)) manquants.push(e);
      }
      return { faces: faces.length, statuts: [...new Set(faces.map((f) => f.status))], manquants };
    }, [...emojis]);
    assert.equal(r.faces, 10, chemin + " : dix morceaux de police déclarés");
    assert.deepEqual(r.statuts, ["loaded"], chemin + " : Chromium charge la police COLRv1");
    assert.deepEqual(r.manquants, [], chemin + " : emoji hors police");
    assert.deepEqual(erreurs, []);
    await contexte.close();
  }
});

test("aucun son : ni voix de synthèse, ni micro, ni enregistrement, nulle part dans le code", () => {
  const interdits = /speechSynthesis|SpeechSynthesisUtterance|AudioContext|MediaRecorder|getUserMedia|<audio|new Audio\(/;
  const fichiers = [];
  (function parcourir(dossier) {
    for (const f of fs.readdirSync(dossier, { withFileTypes: true })) {
      if (f.name === "node_modules" || f.name === ".git" || f.name === ".vercel" || f.name === "test") continue;
      const chemin = path.join(dossier, f.name);
      if (f.isDirectory()) parcourir(chemin);
      else if (/\.(html|js|css|webmanifest)$/.test(f.name)) fichiers.push(chemin);
    }
  })(RACINE);
  assert.ok(fichiers.length >= 8, "les fichiers sont trouvés : " + fichiers.length);
  for (const f of fichiers) assert.doesNotMatch(fs.readFileSync(f, "utf8"), interdits, path.relative(RACINE, f));
});

test("ancienne sauvegarde avec une voix : la voix est retirée, le reste est intact", async () => {
  const { page, contexte, erreurs } = await ouvrir("/flashcards/index.html#parent");
  const sauvegarde = await page.evaluate(async () => {
    const e = JSON.parse(JSON.stringify(Stockage.etat));
    e.cards["word-chien"].audio = { id: "v1", media: "m-voix", gain: 1.5, recorded_by: "papa" };
    e.cards["word-chat"].audio = null;
    const octets = (a) => btoa(String.fromCharCode(...a));
    return JSON.stringify({ format: "flashcards-sauvegarde", version: 1, exporte_le: Date.now(), etat: e,
      medias: { "m-voix": "data:audio/webm;base64," + octets([9, 8, 7]), "m-photo": "data:image/webp;base64," + octets([1, 2, 3]) } });
  });
  await page.click("[data-onglet='reglages']");
  page.once("dialog", (d) => d.accept());
  await page.setInputFiles("#importer-sauvegarde", { name: "ancienne.json", mimeType: "application/json", buffer: Buffer.from(sauvegarde) });
  await page.waitForFunction(() => /importée/.test(document.getElementById("sauvegarde-message").textContent));
  assert.match(await page.textContent("#sauvegarde-message"), /1 photos\./);
  const apres = await page.evaluate(async () => ({
    chien: "audio" in Stockage.etat.cards["word-chien"], chat: "audio" in Stockage.etat.cards["word-chat"],
    voix: await Stockage.lireMedia("m-voix"), photo: !!(await Stockage.lireMedia("m-photo")),
    cartes: Object.keys(Stockage.etat.cards).length,
  }));
  assert.deepEqual(apres, { chien: false, chat: false, voix: null, photo: true, cartes: 141 });
  assert.deepEqual(erreurs, []);
  await contexte.close();
});
