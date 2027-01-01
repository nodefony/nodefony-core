/**
 * release.mjs — PRÉPARE une release Nodefony, et refuse tout ce qui ne se rattrape pas.
 *
 * ── CE QUI REND UNE RELEASE DIFFÉRENTE DE TOUT AUTRE GESTE ──────────────────
 *
 * Elle est IRRÉVERSIBLE. Une version publiée sur npm ne se réécrit jamais :
 * `unpublish` n'est ouvert que 72 heures, et seulement si personne n'en dépend
 * — politique adoptée après l'affaire `left-pad` (2016), où un retrait a cassé
 * l'écosystème. Une version publiée par erreur est BRÛLÉE.
 *
 * Pire en lockstep : quinze paquets se publient en séquence et npm ne connaît
 * pas la transaction. Un échec au huitième laisse sept paquets en ligne qui
 * référencent sept absents. Le lot se REPREND alors à la même version : relancer
 * la même commande saute ce qui est déjà en ligne à l'identique (empreinte
 * `dist.integrity` égale à celle du tarball) — cf `planDeReprise`. Une version
 * n'est brûlée que si un paquet DÉJÀ en ligne doit changer ; la reprise se fait
 * alors en version suivante POUR TOUT LE LOT. D'où la règle de ce fichier : tout
 * ce qui peut être vérifié l'est AVANT le premier `publish`, jamais entre deux.
 *
 * La mise en attente npm (staged publishing) a été ÉCARTÉE (#312) : quinze
 * approbations à deux facteurs par publication pour un mainteneur seul, un tag
 * figé à la mise en attente, et le geste irréversible déplacé de la forge vers
 * le poste — pour couvrir un risque que la reprise à version égale couvre déjà.
 *
 * ── LE TAG EST LA CAUSE, PAS LA CONSÉQUENCE ─────────────────────────────────
 *
 * Ce script estampille, écrit un brouillon de changelog et empaquette. Il ne
 * pose PAS le tag : c'est le tag `v<version>` poussé à la main qui déclenche le flux
 * de publication. Inverser les deux enlève à l'auteur le seul point où il relit
 * ce qui va sortir sous son nom.
 *
 *   npm run release -- --version 10.0.0 --npm-tag alpha      # répétition
 *   npm run release -- --version 10.0.0 --npm-tag alpha --write
 *   npm run release -- --version 10.0.0 --npm-tag alpha --write --pack
 *   npm run release -- --version 10.0.0 --publish            # MANUEL
 *   npm run release -- --deprecate                           # les paquets historiques
 *   npm run release -- --deprecate --publish                 # …et les déprécier
 *   npm run release -- --dist-tags                           # `latest` et canaux restés en arrière
 *   npm run release -- --dist-tags --publish                 # …et les recaler
 *
 * Le second facteur, sur `--deprecate --publish` et `--dist-tags --publish` —
 * les seuls gestes que le trusted publishing ne couvre pas. Rien à passer : le
 * code est DEMANDÉ une fois sur l'entrée standard, et il ne traîne alors ni
 * dans l'historique du shell ni dans `ps`, contrairement à un argument.
 * Un code TOTP vit une trentaine de secondes et le lot en dure autant : s'il
 * expire en cours de route, le refus est RECONNU, un code frais est demandé, et
 * seul le paquet en cours est rejoué. Répondre vide laisse npm réclamer
 * lui-même, une fois par paquet — la voie des clés de sécurité, qui ne
 * produisent aucun code.
 * `--otp <code>` reste accepté pour les usages sans terminal ; il ne peut pas
 * se rafraîchir, donc aucune reprise n'est tentée avec lui.
 *
 * **`--from` ne se passe PAS dans le cas normal** : sans lui, la borne du
 * changelog est le dernier tag `v[0-9]*` du dépôt — c'est-à-dire la publication
 * précédente, la seule borne juste. Le réserver au cas où l'on veut remonter
 * AILLEURS (reprendre une borne manquée, repartir du premier commit d'une
 * majeure). Il a longtemps figuré dans les trois exemples ci-dessus, si bien
 * qu'on cherchait quel tag écrire avant chaque répétition — une question à
 * laquelle le script répondait déjà tout seul.
 *
 * Il ne sert QU'AUX trois premières formes : la publication saute le changelog,
 * qui a été écrit, relu et commité avant. Le passer là ne fait rien — et un
 * drapeau qui ne fait rien se recopie sans être compris, sur la seule commande
 * du lot qui ne se rattrape pas.
 *
 * Options : --branch <nom> · --repo <hôte/org/dépôt> · --npm-tag <tag>
 *           --offline (n'interroge pas le registre — une collision passerait)
 *
 * ── POURQUOI UN MODE MANUEL, ALORS QUE LA CIBLE EST L'OIDC ──────────────────
 *
 * Le publieur de confiance se déclare dans les réglages d'un paquet QUI EXISTE
 * DÉJÀ. Les treize `@nodefony/*` n'ont jamais été publiés : ils ne peuvent pas
 * naître par ce chemin. Ce mode sert cette première fois, depuis le poste du
 * mainteneur, avec le code à deux facteurs, sans qu'aucun jeton n'existe. Cette
 * absence n'est pas du confort : le vol de jeton de publication est le vecteur
 * d'`eslint-scope` (2018), d'`ua-parser-js` (2021) et du ver `Shai-Hulud`
 * (2025), qui moissonnait les jetons npm sur les exécuteurs d'intégration.
 *
 * ── CE QU'IL NE FAIT PAS, ET POURQUOI ───────────────────────────────────────
 *
 * Il ne DÉCIDE rien : tout le raisonnement — validation de version, lecture des
 * messages de commit, ordre de publication, audit des métadonnées, rendu du
 * changelog, détection de contenu suspect — vit dans `release-core.mjs`,
 * pur et éprouvé par `release-core.test.mjs`. Ce fichier n'est que l'accès
 * au monde : git, npm, le disque. Une release ne se répétant pas, ce qui décide
 * doit pouvoir s'éprouver sans elle.
 *
 * Il n'empaquette pas non plus : `pack-all.mjs` le fait, avec les peers
 * optionnels et le post-traitement des déclarations.
 *
 * @usage npm run release -- --version <v> --npm-tag <tag> [--write] [--pack]
 * @usage npm run release -- --version <v> --publish
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import semver from "semver";
import {
  planDeReprise,
  verdictPaquetsNeufs,
  verdictVersionsOccupees,
  verdictPublieurDeConfiance,
  versionDeReference,
  alignerReferencesInternes,
  analyserCommits,
  perimetrePublie,
  auditerMetadonnees,
  comparerVersions,
  detecterSuspects,
  fusionnerChangelog,
  messageDeDepreciation,
  ordreTopologique,
  paquetsNonEstampilles,
  verrouNonEstampille,
  pairsTropLarges,
  depreciationsAFaire,
  canauxEnArriere,
  latestsRestesEnArriere,
  lireDistTags,
  lireVueNpm,
  paquetsNonServis,
  validerOtp,
  estRefusOtp,
  trierPourRecalage,
  phasesDeLaPasse,
  refusDePublicationHorsBranche,
  refusDeMaintenance,
  estJalonDeCorrectif,
  verdictDeBranchePublication,
  verdictDeSynchro,
  avisDeBranche,
  planDePromotion,
  refusDepuisPublication,
  referencesFigees,
  rendreChangelog,
  validerVersion,
  versionDeLaPageMan,
  EXCLUS_DE_LA_DEPRECIATION,
  MAX_BUFFER_GIT,
  PAQUETS_HISTORIQUES,
} from "./release-core.mjs";
import { apiDiffChangelogEntries } from "./api-diff-core.mjs";
import { latestPublished, measureApiDiff } from "./api-diff.mjs";
import { releasableWorkspaces } from "../lib/workspaces.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");

// Publiée (`files` de `src/nodefony/package.json`) et posée par npm à
// l'installation : ce n'est pas un artefact de développement.
const CHEMIN_MAN = "src/nodefony/man/nodefony.1";

// ── Étapes NOMMÉES : un échec doit dire lequel des maillons a lâché ─────────
let etape = "démarrage";
const dire = (m) => console.log(m);
const alerter = (m) => console.log(`  ⚠ ${m}`);
const echouer = (msg) => {
  console.error(`\n✗ ÉCHEC à l'étape « ${etape} » :\n  ${msg}\n`);
  process.exit(1);
};

const arg = (nom, def = null) => {
  const i = process.argv.indexOf(`--${nom}`);
  const v = process.argv[i + 1];
  return i >= 0 && v && !v.startsWith("--") ? v : def;
};
const drapeau = (nom) => process.argv.includes(`--${nom}`);

// Le code à deux facteurs, pour les gestes que le trusted publishing ne couvre
// pas (`deprecate`, `dist-tag`). Sans lui, npm le réclame sur le terminal — une
// fois PAR PAQUET, soit trente saisies pour un lot. Un même code TOTP reste
// valable une trentaine de secondes : il passe donc sur tout le lot, à
// condition de ne pas traîner. Absent, le comportement interactif est conservé.
const OTP_ARG = arg("otp");

/**
 * Le code à deux facteurs, DEMANDÉ UNE FOIS sur l'entrée standard.
 *
 * 🔴 Pourquoi ne pas se contenter de `--otp <code>` : un argument de ligne de
 * commande atterrit dans l'historique du shell ET reste lisible dans `ps` par
 * tout compte de la machine, le temps du lot. Un code TOTP n'est valable qu'une
 * trentaine de secondes, mais le laisser traîner en clair n'apporte rien.
 * Le demander ici le garde en mémoire du seul processus.
 *
 * Sans terminal (intégration continue), on ne demande RIEN : le comportement
 * d'origine est conservé, npm réclamera lui-même ce dont il a besoin.
 */
let otpMemo = null;
const otpCourant = () => {
  if (OTP_ARG) return OTP_ARG;
  if (otpMemo !== null) return otpMemo;
  if (!process.stdin.isTTY) {
    otpMemo = "";
    return otpMemo;
  }
  for (;;) {
    const saisie = lireLigne(
      "  Code à deux facteurs — le taper FRAÎCHEMENT généré, il vit ~30 s\n" +
        "  (vide = laisser npm le demander, paquet par paquet) : ",
    );
    if (saisie === "") {
      // Choix explicite : clé de sécurité, ou envie de répondre à npm
      // paquet par paquet. On n'insiste pas.
      alerter(
        "aucun code fourni — npm le réclamera lui-même, une fois PAR PAQUET.",
      );
      otpMemo = "";
      return otpMemo;
    }
    const verdict = validerOtp(saisie);
    if (!verdict.ok) {
      alerter(verdict.raison);
      continue;
    }
    if (verdict.alerte) alerter(verdict.alerte);
    otpMemo = verdict.code;
    return otpMemo;
  }
};

/**
 * Une ligne lue sur l'entrée standard, sans dépendance ni asynchronisme.
 *
 * Tout ce script est synchrone (`spawnSync`) : une lecture asynchrone
 * obligerait à colorer d'`async` toute la chaîne d'appel pour une seule saisie.
 *
 * @param {string} invite - ce qu'on affiche avant de lire.
 * @returns {string} la ligne, sans son saut de ligne ni ses blancs de bord.
 */
function lireLigne(invite) {
  process.stdout.write(invite);
  const octet = Buffer.alloc(1);
  let ligne = "";
  for (;;) {
    let lus;
    try {
      lus = readSync(0, octet, 0, 1, null);
    } catch (e) {
      // Un terminal en mode non bloquant rend EAGAIN tant que rien n'est tapé.
      if (e.code === "EAGAIN") continue;
      throw e;
    }
    if (lus === 0) break;
    const c = octet.toString("utf8");
    if (c === "\n") break;
    if (c === "\r") continue;
    ligne += c;
  }
  return ligne.trim();
}

const avecOtp = (args) => {
  const code = otpCourant();
  return code ? [...args, `--otp=${code}`] : args;
};

if (drapeau("help") || process.argv.length === 2) {
  dire(
    readFileSync(new URL(import.meta.url))
      .toString()
      .split("*/")[0]
      .replace(/^\/\*\*| \* ?/gm, ""),
  );
  process.exit(0);
}

const VERSION = arg("version");
const DEPUIS = arg("from");
const TAG_NPM = arg("npm-tag");
const BRANCHE_ATTENDUE = arg("branch", "main");
// La branche qui PORTE les publications. Distincte de `--branch`, qui dit d'où
// l'on PRÉPARE : préparer depuis `dev` est normal, publier depuis `dev` ne l'est
// pas. Les confondre laissait `--branch dev` désarmer les deux d'un coup.
const BRANCHE_PUBLICATION = arg("publish-branch", "main");
const DEPOT_ATTENDU = arg("repo", "github.com/nodefony/nodefony-core");
const PUBLIER = drapeau("publish");
// 🔴 PUBLIER N'IMPLIQUE PAS ÉCRIRE, et c'est la charnière de tout ce fichier.
//
// Préparer et publier sont deux gestes, à deux moments, sur deux machines.
// La préparation écrit (versions, changelog) et se relit ; la publication part
// d'un TAG et ne doit RIEN écrire — ce qui part doit être exactement ce qui a
// été commité et relu. Les coupler avait deux conséquences, toutes deux
// mauvaises : la forge aurait publié du code n'existant dans aucun commit, et
// elle serait tombée à l'écriture du changelog, qui refuse d'écraser une
// section déjà présente — un rouge sans aucun rapport avec la publication.
const ECRIRE = drapeau("write");
const HORS_LIGNE = drapeau("offline");
const PROMOUVOIR = drapeau("promouvoir");

// Les modes ne se déduisent pas au fil du fichier : la règle est PURE et
// éprouvée (`phasesDeLaPasse`). Une condition de mode écrite inline avait déjà
// rendu `--publish` inerte, en sortant 0.
const PHASES = phasesDeLaPasse({
  ecrire: ECRIRE,
  publier: PUBLIER,
  pack: drapeau("pack"),
});

// `npm` est `npm.cmd` sous Windows, et `execFile` ne résout pas les `.cmd` : la
// règle vit dans le PRODUIT (`needsShell`, publié par le cœur), et ce script
// l'APPELLE plutôt que d'en recopier une variante qui dériverait.
let needsShell;
try {
  ({ needsShell } = await import("nodefony"));
} catch {
  echouer(
    "impossible de charger `nodefony` — le cœur n'est pas bâti.\n" +
      "  Ce script en dépend pour lancer npm de façon portable. → npm run build",
  );
}

const npm = (args, opts = {}) =>
  spawnSync("npm", args, {
    cwd: ROOT,
    encoding: "utf8",
    shell: needsShell("npm"),
    ...opts,
  });

/**
 * Les workspaces PUBLIABLES — `private` fait foi, jamais une liste écrite à la
 * main, dont l'oubli serait silencieux : le paquet manquant ne sort pas, et
 * personne ne le remarque avant qu'un utilisateur ne bute sur une dépendance
 * introuvable.
 *
 * Une seule implémentation, deux appelants — la passe de préparation et le mode
 * `--dist-tags`, qui court-circuite tout le reste du fichier et aurait sinon
 * recopié le geste.
 *
 * @returns un descripteur par paquet : `{ nom, location, chemin, pkg }`
 */
const listerPubliables = () => {
  let publiables;
  try {
    publiables = releasableWorkspaces(ROOT);
  } catch (e) {
    echouer(
      `inventaire des publiables refusé :\n${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const liste = publiables.map((w) => {
    const chemin = path.join(ROOT, w.location, "package.json");
    return {
      nom: w.name,
      location: w.location,
      chemin,
      pkg: JSON.parse(readFileSync(chemin, "utf8")),
    };
  });
  if (liste.length === 0) echouer("aucun workspace publiable.");
  return liste;
};

// ═══════════════════════════════════════════════════════════════════════════
// --deprecate — les paquets de l'ère « Bundle », APRÈS la publication
// ═══════════════════════════════════════════════════════════════════════════
//
// 🔴 C'est un geste SÉPARÉ, et il ne peut pas en être autrement. Le trusted
// publishing ne couvre que `publish` : le jeton qu'il délivre vit quelques
// minutes dans un exécuteur de la forge, auquel personne n'a accès. Aucune
// session npm authentifiée n'existe donc sur le poste après une release, et
// `npm deprecate` réclame la sienne, avec le code à deux facteurs.
//
// Le confondre avec la publication faisait croire que les dépréciations
// partaient avec le lot. Elles ne partaient pas, et rien ne le disait.
//
// Ce mode n'a besoin NI de version, NI de tarballs : il court-circuite donc
// tout le reste du fichier. Sans `--publish`, il ne touche pas au registre.
//
// Les deux modes du POSTE (`--deprecate`, `--dist-tags`) réclament une session
// npm : on la CONSTATE avant le premier geste. Une session expirée sortait
// sinon en E401 au milieu du lot, sur un message qui parle de jeton invalide.
if ((drapeau("deprecate") || drapeau("dist-tags")) && PUBLIER) {
  const qui = npm(["whoami"]);
  if (qui.status !== 0 || !qui.stdout.trim()) {
    echouer(
      "aucune session npm sur ce poste — absente ou expirée (`npm whoami` refuse).\n" +
        "  Ces modes agissent depuis le poste, pas par la forge : `npm login`, puis relancer.",
    );
  }
  dire(`✓ session npm — ${qui.stdout.trim()}`);
}
if (drapeau("deprecate")) {
  etape = "dépréciation";
  const depot = `https://${DEPOT_ATTENDU.replace(/^https?:\/\//, "")}`;
  dire(
    `\n${PUBLIER ? "🔴 DÉPRÉCIATION RÉELLE" : "── RÉPÉTITION — le registre n'est PAS touché"} — ` +
      `${PAQUETS_HISTORIQUES.length} paquets historiques\n`,
  );
  for (const e of EXCLUS_DE_LA_DEPRECIATION) {
    dire(`  ⊘ ${e.nom} — JAMAIS : ${e.motif}`);
  }
  dire("");

  // On CONSTATE avant d'agir. Une liste rejouée à l'aveugle ne peut jamais dire
  // « il n'y a plus rien à faire » — et c'est cette phrase qui rend le mode
  // utile six mois plus tard. Registre illisible : on retombe sur « tout
  // faire », car rejouer une dépréciation est sans effet de bord, quand en
  // sauter une laisse un vestige muet.
  const etatsDep = PAQUETS_HISTORIQUES.map((entree) => {
    const attendu = messageDeDepreciation(entree, depot);
    const r = npm(["view", entree.nom, "deprecated", "--json"]);
    let message = null;
    if (r.status === 0) {
      try {
        message = [JSON.parse(r.stdout || "null")].flat()[0] ?? null;
      } catch {
        message = null;
      }
    }
    return { nom: entree.nom, message, attendu };
  });
  const restantes = new Set(depreciationsAFaire(etatsDep).map((r) => r.nom));
  for (const r of depreciationsAFaire(etatsDep)) {
    alerter(`${r.nom} — ${r.motif}`);
  }
  if (restantes.size === 0) {
    dire(
      `\n✓ dépréciation — les ${PAQUETS_HISTORIQUES.length} paquets portent déjà leur message`,
    );
    process.exit(0);
  }
  dire(`\n  ${restantes.size} sur ${PAQUETS_HISTORIQUES.length} à traiter :\n`);

  const echecs = [];
  for (const entree of PAQUETS_HISTORIQUES) {
    if (!restantes.has(entree.nom)) continue;
    const message = messageDeDepreciation(entree, depot);
    if (!PUBLIER) {
      dire(`  npm deprecate ${entree.nom} "${message}"`);
      continue;
    }
    dire(`  → ${entree.nom}`);
    // `stdio: inherit` : npm demande le code à deux facteurs sur le terminal.
    const r = npm(avecOtp(["deprecate", entree.nom, message]), {
      stdio: "inherit",
    });
    // Un échec n'ARRÊTE PAS le lot, à l'inverse de la publication : une
    // dépréciation est indépendante des autres et RÉVERSIBLE (message vide).
    // S'arrêter au premier raté laisserait quinze paquets muets pour un seul
    // qui résiste — et l'on ne saurait pas lesquels ont abouti.
    if (r.status !== 0) echecs.push(entree.nom);
  }

  if (!PUBLIER) {
    dire("\n  Appliquer : --deprecate --publish (npm demandera le code 2FA)");
  } else if (echecs.length) {
    echouer(
      `dépréciation refusée sur ${echecs.length} paquet(s) : ${echecs.join(", ")}\n` +
        "  Les autres ont abouti. Une dépréciation est réversible (message vide) :\n" +
        "  reprendre ceux-là seuls, il n'y a rien à défaire.",
    );
  } else {
    dire(`\n✓ dépréciation — ${restantes.size} paquets`);
  }
  process.exit(0);
}

// ═══════════════════════════════════════════════════════════════════════════
// --dist-tags — le `latest` ou un canal (`alpha`) resté en arrière, APRÈS la publication
// ═══════════════════════════════════════════════════════════════════════════
//
// 🔴 Pourquoi ce mode existe SÉPARÉMENT de la passe de publication, qui fait
// déjà ce constat : elle ne le fait qu'À CHAUD, pendant qu'un opérateur regarde
// défiler la sortie. Le geste, lui, ne peut PAS partir de la forge — le trusted
// publishing ne couvre que `publish` —, il attend donc le poste du mainteneur
// et son code à deux facteurs. Entre les deux, l'écart reste en ligne et plus
// rien ne le dit : `npm outdated` l'annonce alors comme quatorze paquets « en
// retard », symptôme dont la cause est invisible. Un constat qui ne se rejoue
// pas est un constat perdu.
//
// Comme `--deprecate`, ce mode n'a besoin NI de version, NI de tarballs : il
// court-circuite tout le reste du fichier. Sans `--publish`, il ne touche pas
// au registre.
if (drapeau("dist-tags")) {
  etape = "dist-tags";
  dire(
    `\n${PUBLIER ? "🔴 RECALAGE RÉEL" : "── RÉPÉTITION — le registre n'est PAS touché"}\n`,
  );

  const etats = [];
  const illisibles = [];
  for (const p of listerPubliables()) {
    // Un seul appel par paquet — les deux champs à la fois. La LECTURE de sa
    // sortie est un raisonnement à elle seule (npm enveloppe dans un tableau) :
    // elle vit dans le cœur, éprouvée, plutôt qu'ici où elle a déjà menti.
    const r = npm(["view", p.nom, "dist-tags", "versions", "--json"]);
    const vue = r.status === 0 ? lireVueNpm(r.stdout) : null;
    if (!vue) {
      illisibles.push(p.nom);
      continue;
    }
    etats.push({
      nom: p.nom,
      latest: vue.latest,
      distTags: vue.distTags,
      publiee: p.pkg.version,
      versions: vue.versions,
    });
  }

  const { aRecaler: latestsARecaler, absentes } = trierPourRecalage(
    etats,
    (v) => v.includes("-"),
  );
  // Les canaux de préversion se jugent sur les étiquettes TELLES QU'ELLES
  // SERONT après le recalage de `latest` : sinon `alpha` serait recalé sur
  // l'ancien `latest`, puis laissé derrière le nouveau.
  const latestApres = new Map(latestsARecaler.map((r) => [r.nom, r.vers]));
  const canaux = canauxEnArriere(
    etats.map((e) => ({
      nom: e.nom,
      distTags: e.distTags && {
        ...e.distTags,
        ...(latestApres.has(e.nom) ? { latest: latestApres.get(e.nom) } : {}),
      },
    })),
    (a, b) => semver.gt(a, b),
  );
  const aRecaler = [
    ...latestsARecaler.map((r) => ({ ...r, tag: "latest" })),
    ...canaux,
  ];
  const marqueDe = new Map([
    ...latestsARecaler.map((r) => [r.nom, "← À RECALER"]),
    ...absentes.map((r) => [r.nom, "⊘ version ABSENTE du registre"]),
  ]);
  for (const e of etats) {
    dire(
      `  ${e.nom.padEnd(26)} latest=${(e.latest ?? "—").padEnd(16)}` +
        `dépôt=${e.publiee.padEnd(16)}${marqueDe.get(e.nom) ?? "·"}`,
    );
  }
  for (const c of canaux) {
    dire(
      `  ${c.nom.padEnd(26)} ${c.tag}=${c.de.padEnd(16)}` +
        `derrière ${c.devant}=${c.vers}  ← À RECALER`,
    );
  }
  for (const nom of illisibles) {
    alerter(`${nom} — registre illisible ou paquet jamais publié`);
  }
  dire(
    "\n  Un `latest` STABLE n'est jamais recalé : le déplacer vers une préversion\n" +
      "  servirait une alpha à tout `npm i` de la terre. C'est ce qui protège `nodefony`.",
  );

  if (!aRecaler.length) {
    dire("\n✓ dist-tags — rien à recaler");
    process.exit(0);
  }

  if (!PUBLIER) {
    dire(
      `\n  ${aRecaler.length} étiquette(s) à recaler. Appliquer, depuis le poste\n` +
        "  (npm demandera le code 2FA) : --dist-tags --publish\n" +
        "  Ou, un par un :\n" +
        aRecaler
          .map((r) => `    npm dist-tag add ${r.nom}@${r.vers} ${r.tag}`)
          .join("\n"),
    );
    process.exit(0);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // L'IDENTITÉ D'ABORD — ce mode ne passe PAS par le publieur de confiance.
  //
  // Le trusted publishing de la forge ne couvre que `publish` : `dist-tag`,
  // `deprecate` et `access` réclament leur propre session, depuis le poste.
  // Sans elle, npm refuse paquet par paquet par un `ENEEDAUTH` — quatorze fois
  // de suite, après avoir fait croire que le lot partait. Le constater ICI,
  // avant le premier geste, rend un message qui NOMME la commande à taper.
  //
  // `npm whoami` est un témoin valable pour CE mode, et pour lui seul : il lit
  // la session du poste. Il ne dit jamais rien d'une authentification OIDC —
  // s'en servir comme preuve que la chaîne de publication fonctionne serait un
  // faux verdict.
  {
    const qui = npm(["whoami"]);
    if (qui.status !== 0) {
      echouer(
        "aucune session npm sur ce poste — `dist-tag` n'hérite d'AUCUNE\n" +
          "  authentification de la forge (le publieur de confiance ne couvre que\n" +
          "  `publish`). Ouvrir la session, puis relancer :\n\n" +
          "       npm login\n" +
          `       npm run release -- --dist-tags --publish\n\n` +
          "  Rien n'a été touché : les quatorze dist-tags sont intacts.",
      );
    }
    dire(`\n  session npm : ${(qui.stdout ?? "").trim()}`);
  }

  /**
   * Pose une étiquette (`latest` ou un canal de préversion), en capturant la
   * sortie SEULEMENT si l'on a un code.
   *
   * @param {{nom: string, vers: string, tag: string}} r - le paquet, la
   *   version visée et l'étiquette à y poser.
   * @returns {{status: number, sortie: string}} le verdict et ce que npm a dit.
   */
  const poserDistTag = (r) => {
    const code = otpCourant();
    const args = avecOtp(["dist-tag", "add", `${r.nom}@${r.vers}`, r.tag]);
    if (!code) {
      // Sans code, npm doit pouvoir RÉCLAMER sur le terminal : on ne capture
      // rien, et il n'y a alors pas d'expiration à rattraper.
      const res = npm(args, { stdio: "inherit" });
      return { status: res.status, sortie: "" };
    }
    const res = npm(args);
    const sortie = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
    if (sortie.trim()) process.stderr.write(sortie);
    return { status: res.status, sortie };
  };

  const echecs = [];
  for (const r of aRecaler) {
    dire(`  → ${r.nom} ${r.tag} : ${r.de} ⇒ ${r.vers}`);
    // 🔴 Un code TOTP vit une trentaine de secondes ; ce lot en dure autant.
    // Le refus tombe donc au milieu, sur un paquet quelconque, et rien ne le
    // distingue d'un vrai échec de paquet. On le reconnaît, on redemande un
    // code FRAIS, et l'on rejoue CE paquet — sans reprendre ceux qui sont
    // passés, un dist-tag posé n'ayant pas à l'être deux fois.
    //
    // La sortie n'est capturée que si l'on DÉTIENT un code : sans lui, c'est
    // npm qui doit pouvoir dialoguer avec le terminal, donc `inherit`.
    let res = poserDistTag(r);
    // `--otp` sur la ligne de commande ne se rafraîchit pas, et sans terminal
    // on n'a personne à qui demander : dans ces deux cas on ne tente rien.
    if (
      res.status !== 0 &&
      estRefusOtp(res.sortie) &&
      !OTP_ARG &&
      process.stdin.isTTY
    ) {
      alerter(
        "code à deux facteurs refusé ou EXPIRÉ en cours de lot — il en faut un frais.",
      );
      otpMemo = null;
      res = poserDistTag(r);
    }
    // Un échec n'ARRÊTE PAS le lot, à l'inverse de la publication : un dist-tag
    // est indépendant des autres et se repose autant de fois qu'on veut.
    // S'arrêter au premier raté laisserait treize paquets périmés pour un seul
    // qui résiste — et l'on ne saurait pas lesquels ont abouti.
    if (res.status !== 0) echecs.push(`${r.nom} (${r.tag})`);
  }
  if (echecs.length) {
    echouer(
      `recalage refusé sur ${echecs.length} paquet(s) : ${echecs.join(", ")}\n` +
        "  Les autres ont abouti. Un dist-tag se repose : reprendre ceux-là seuls,\n" +
        "  il n'y a rien à défaire.",
    );
  }
  dire(`\n✓ dist-tags — ${aRecaler.length} étiquette(s) recalée(s)`);
  process.exit(0);
}
/**
 * Une commande git, ARGUMENT PAR ARGUMENT — jamais une ligne de shell.
 *
 * `execSync` passe par `/bin/sh` : la borne `--from`, saisie par l'appelant ou
 * dérivée d'une entrée de workflow, y devenait exécutable — `--from "x; …"`
 * lançait ce qui suit avec les droits du publieur, sur la machine qui publie.
 * `execFileSync` lance git DIRECTEMENT : il n'y a plus de shell à qui parler,
 * et chaque argument arrive tel quel (un motif comme `v[0-9]*` n'a donc plus
 * besoin de guillemets, et n'est plus développé par personne).
 *
 * @param {...string} args - arguments passés à git, un par un.
 */
const git = (...args) =>
  execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    // Le journal complet dépasse le défaut de 1 Mio — cf `MAX_BUFFER_GIT`.
    maxBuffer: MAX_BUFFER_GIT,
  }).trim();

// ═══════════════════════════════════════════════════════════════════════════
// --promouvoir — les quatre gestes mécaniques entre l'estampille et le tag
// ═══════════════════════════════════════════════════════════════════════════
//
// 🔴 POURQUOI CE MODE EXISTE. Le « RESTE À FAIRE » dictait six étapes qu'un
// humain — ou un agent — retapait à la main, alors que trois d'entre elles sont
// purement mécaniques : commiter l'estampille, faire avancer la branche de
// publication (seule poussée), et attendre le verdict de la forge.
// Leur ORDRE est critique, et c'est précisément ce que des instructions écrites
// ne garantissent pas : la garde `garde-main` juge la CI du commit TAGUÉ, donc
// attendre le vert de la branche AVANT d'estampiller est une attente inutile sur
// un commit qui ne sera jamais publié. Cette faute a été commise ; elle ne
// pouvait pas l'être par un script.
//
// CE QU'IL NE FAIT PAS, ET NE FERA JAMAIS : poser le tag. C'est le tag qui
// déclenche la publication, et il reste le seul point où l'auteur relit ce qui
// sortira sous son nom. Ce mode s'arrête juste avant, et rend la commande exacte.
// Il ne réécrit rien non plus : l'estampille et le changelog ont été relus.
//
// Idempotent : relancé après un commit d'estampille déjà fait, il le CONSTATE au
// lieu d'en créer un second — la reprise après une CI rouge est le cas normal.
/**
 * L'état des branches de maintenance `origin/release/*`, vu depuis HEAD — la
 * matière de {@link refusDeMaintenance}, lue sur les références DISTANTES (une
 * locale en retard mentirait).
 *
 * @returns {Array<{ nom: string, fusionnee: boolean, nonPublies: number }>}
 */
const constaterMaintenance = () => {
  const noms = git(
    "for-each-ref",
    "--format=%(refname:strip=3)",
    "refs/remotes/origin/release/",
  )
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (noms.length === 0) return [];
  const estPublie = perimetrePublie(listerPubliables());
  return noms.map((nom) => {
    const ref = `refs/remotes/origin/${nom}`;
    let fusionnee = true;
    try {
      git("merge-base", "--is-ancestor", ref, "HEAD");
    } catch {
      fusionnee = false;
    }
    // Un bloc par commit : « @<sha> » puis ses fichiers.
    const brut = git(
      "log",
      "--format=@%H",
      "--name-only",
      `refs/remotes/origin/${BRANCHE_PUBLICATION}..${ref}`,
    );
    let nonPublies = 0;
    for (const bloc of brut.split("@").slice(1)) {
      const fichiers = bloc.split("\n").slice(1).filter(Boolean);
      if (fichiers.some(estPublie)) nonPublies++;
    }
    return { nom, fusionnee, nonPublies };
  });
};

// 🔴 L'état DISTANT se rafraîchit AVANT toute garde de branche (#796, bloquants
// 1 et 2) : la garde D9 et l'écart local/distant lisent `origin/*`, qui ne vaut
// que ce que vaut le dernier `fetch`. Un réessai : un réseau qui hoquette ne doit
// pas coûter une relance à l'humain. Jamais à la publication (`--publish`) :
// c'est le TAG qui fait foi, et la forge a déjà son checkout.
const FETCH_OK = (() => {
  if (HORS_LIGNE || PUBLIER) return true;
  for (let essai = 1; essai <= 2; essai++) {
    try {
      git("fetch", "origin", "--prune");
      return true;
    } catch {
      if (essai === 1)
        alerter("git fetch origin --prune a échoué — second essai.");
    }
  }
  return false;
})();

/**
 * L'écart de HEAD à `origin/<branche courante>`, et le verdict qui en découle —
 * la règle vit dans {@link verdictDeSynchro} ; ici, seulement l'accès à git.
 *
 * @param {boolean} ecrire - refus permis (estampille, promotion) ou simple avis
 */
const constaterSynchro = (ecrire) => {
  const courante = git("branch", "--show-current") || null;
  let suivie = false;
  let avance = 0;
  let retard = 0;
  if (courante) {
    try {
      git(
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/remotes/origin/${courante}`,
      );
      suivie = true;
      const [a, r] = git(
        "rev-list",
        "--left-right",
        "--count",
        `HEAD...refs/remotes/origin/${courante}`,
      )
        .split(/\s+/)
        .map(Number);
      avance = a;
      retard = r;
    } catch {
      suivie = false;
    }
  }
  return {
    courante,
    ...verdictDeSynchro({
      branche: courante,
      ecrire,
      horsLigne: HORS_LIGNE,
      fetchOk: FETCH_OK,
      suivie,
      avance,
      retard,
      arbrePropre: git("status", "--porcelain") === "",
    }),
  };
};

/**
 * Applique le verdict de {@link constaterSynchro} — SEULE implémentation, lue par
 * l'estampille ET par la promotion.
 *
 * 🔴 La promotion ne traitait que « refus » et « avis » : relancée après une CI
 * d'estampille rouge corrigée par PR, la branche locale est EN RETARD d'un
 * commit (la fusion de la PR), le verdict vaut « avancer »… ignoré, et la
 * poussée atomique échouait en exception brute (revue #796, N2).
 *
 * @param {{ geste: string, texte: string, courante: string | null }} s - le constat
 * @param {boolean} [apresRelecture] - vrai en promotion : le CHANGELOG est déjà
 *   écrit et relu, ce que l'avance rapide apporte n'y figure pas
 */
const appliquerSynchro = (s, apresRelecture = false) => {
  if (s.geste === "refus") echouer(s.texte);
  if (s.geste === "avis") alerter(s.texte);
  if (s.geste !== "avancer") return;
  const avant = git("rev-parse", "HEAD");
  git("merge", "--ff-only", `origin/${s.courante}`);
  dire(`✓ ${s.texte}`);
  if (apresRelecture) {
    // Le CHANGELOG a été écrit et relu AVANT ces commits : un correctif rattrapé
    // ici partirait sans sa ligne, et rien ne le dirait (revue #796, N2).
    alerter(
      "ces commits sont arrivés APRÈS la relecture du CHANGELOG — ajouter leur ligne s'ils sont publiables,\n" +
        "  par la même voie (PR), AVANT le tag :\n" +
        git("log", "--format=    %h %s", `${avant}..HEAD`),
    );
  }
  // Le verrou a changé ? Le `node_modules` installé ne décrit plus l'arbre :
  // l'estampille et le pack partiraient d'une installation fausse.
  try {
    git("diff", "--quiet", avant, "HEAD", "--", "package-lock.json");
  } catch {
    echouer(
      "le rattrapage a changé package-lock.json — l'installation ne décrit plus l'arbre.\n" +
        "  → npm ci && npm run build, puis relancer la même commande.",
    );
  }
};

/**
 * `origin/<publication>` en avance sur HEAD — constat puis geste ; la règle vit
 * dans {@link verdictDeBranchePublication}, ici seulement git. Un refus sort ;
 * une fusion en conflit est ANNULÉE (arbre rendu tel quel) puis refusée.
 *
 * @param {boolean} ecrire - geste permis (estampille, promotion) ou simple avis
 */
const rattraperPublication = (ecrire) => {
  const ref = `refs/remotes/origin/${BRANCHE_PUBLICATION}`;
  let retard = 0;
  let versionPublication = null;
  try {
    retard = Number(git("rev-list", "--count", `HEAD..${ref}`));
    versionPublication = JSON.parse(
      git("show", `${ref}:src/nodefony/package.json`),
    ).version;
  } catch {
    // Pas de `origin/<publication>` (dépôt neuf, clone partiel) : rien à juger.
  }
  const v = verdictDeBranchePublication({
    branche: git("branch", "--show-current") || null,
    branchePublication: BRANCHE_PUBLICATION,
    ecrire,
    retard,
    versionPublication,
    arbrePropre: git("status", "--porcelain") === "",
  });
  if (v.geste === "refus") echouer(v.texte);
  if (v.geste === "avis") alerter(v.texte);
  if (v.geste !== "fusionner") return;
  const r = spawnSync(
    "git",
    ["merge", "--no-edit", `origin/${BRANCHE_PUBLICATION}`],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (r.status !== 0) {
    spawnSync("git", ["merge", "--abort"], { cwd: ROOT });
    echouer(
      `l'intégration de origin/${BRANCHE_PUBLICATION} est en CONFLIT — annulée, rien n'a changé :\n` +
        `${(r.stdout + r.stderr).trim()}\n` +
        `  → git merge origin/${BRANCHE_PUBLICATION}, résoudre, git commit --no-edit, puis relancer.`,
    );
  }
  dire(`✓ ${v.texte}`);
};

/**
 * Les jalons de CORRECTIF ouverts et leurs tickets ouverts — la matière du
 * troisième motif de {@link refusDeMaintenance}. `null` quand GitHub ne répond
 * pas : on le DIT (avis), sans bloquer, car le motif des commits reste jugé.
 *
 * @returns {Array<{ titre: string, ouverts: number }> | null}
 */
const lireLotsOuverts = () => {
  if (HORS_LIGNE || PUBLIER) return null;
  const r = spawnSync(
    "gh",
    [
      "api",
      "repos/{owner}/{repo}/milestones?state=open&per_page=100",
      "--jq",
      '.[] | "\\(.title)\\t\\(.open_issues)"',
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (r.status !== 0) {
    alerter(
      "jalons GitHub non lus (gh) — un lot de correctifs ouvert ne serait pas vu.\n" +
        "  Pour lire l'erreur :  gh api repos/{owner}/{repo}/milestones",
    );
    return null;
  }
  return r.stdout
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [titre, ouverts] = l.split("\t");
      return { titre, ouverts: Number(ouverts) };
    })
    .filter((l) => estJalonDeCorrectif(l.titre));
};

if (PROMOUVOIR) {
  etape = "promotion";
  // Une tête détachée n'est pas une branche : `rev-parse --abbrev-ref` y rend la
  // chaîne « HEAD », que la garde de maintenance ne reconnaît pas, et la poussée
  // `HEAD:main` partirait d'un commit qu'aucune branche ne porte (revue #796, B6).
  if (!(git("branch", "--show-current") || null)) {
    echouer(
      "tête DÉTACHÉE — la promotion pousse une branche, pas un commit isolé.\n" +
        "  → git switch <branche d'où l'on publie>   (release/x.y.x ou dev), puis relancer.",
    );
  }
  {
    const refus = refusDepuisPublication({
      branche: git("branch", "--show-current") || null,
      branchePublication: BRANCHE_PUBLICATION,
    });
    if (refus) echouer(refus);
  }
  {
    const refus = refusDeMaintenance({
      branche: git("rev-parse", "--abbrev-ref", "HEAD").trim(),
      maintenance: constaterMaintenance(),
      version: VERSION ?? null,
      lots: lireLotsOuverts,
    });
    if (refus) echouer(refus);
  }
  if (!VERSION) {
    echouer(
      "`--promouvoir` a besoin de la version qu'il promeut.\n" +
        "  → --version <v>   (celle qui vient d'être estampillée)",
    );
  }

  // (1) L'estampille EST-ELLE en place ? On le CONSTATE sur le manifeste, jamais
  // sur la foi de l'argument : promouvoir une version que les fichiers ne
  // portent pas produirait un tag qui ne désigne pas ce qu'il annonce.
  const manifesteRacine = JSON.parse(
    readFileSync(path.join(ROOT, "src/nodefony/package.json"), "utf8"),
  );
  if (manifesteRacine.version !== VERSION) {
    echouer(
      `le paquet « nodefony » porte ${manifesteRacine.version}, pas ${VERSION}.\n` +
        "  L'estampille n'a pas eu lieu — la faire d'abord, et RELIRE le changelog :\n" +
        `       npm run release -- --version ${VERSION}` +
        `${TAG_NPM ? ` --npm-tag ${TAG_NPM}` : ""} --write`,
    );
  }

  const branche = git("rev-parse", "--abbrev-ref", "HEAD");

  // (2) Commiter — ou constater. Un arbre sale APRÈS une estampille relue est
  // l'état normal ; un arbre propre dont le dernier commit ne nomme pas la
  // version est en revanche suspect, et on le DIT sans rien décider à sa place.
  // LES README PUBLIÉS — la seule surface dont la faute coûte un CRAN de version.
  //
  // Le README d'un paquet EST sa page npmjs.com, et il est figé pour la version
  // publiée : un lien mort, une commande E404 ou un import qui n'existe pas ne se
  // rattrapent qu'en republiant. La passe de la veille de l'alpha avait corrigé
  // huit affirmations fausses et quatorze liens morts — à la main, sans qu'aucun
  // contrôle ne garde le résultat.
  //
  // Ici et pas seulement dans la forge : la forge dit qu'une page ment, la
  // publication doit REFUSER de la graver.
  {
    const r = spawnSync("node", ["scripts/release/readme-gate.mjs"], {
      cwd: ROOT,
      stdio: "inherit",
    });
    if (r.status === 1) {
      echouer(
        "un README publié ment — voir les écarts ci-dessus.\n" +
          "  Ces pages sont FIGÉES pour la version publiée : les corriger maintenant, ou republier un cran pour rien.",
      );
    } else if (r.status !== 0) {
      const msg = `README NON vérifiés (code ${r.status ?? "?"}).`;
      if (PHASES.publier) {
        echouer(
          `${msg}\n  Avant un geste irréversible, ne pas savoir regarder n'est pas un verdict favorable.`,
        );
      }
      alerter(msg);
    }
  }

  // LA QUARANTAINE DES APPLICATIONS — refusée ICI, jamais sur `dev`.
  //
  // Le dépôt monte ses versions le jour de leur sortie, catalogue du scaffold
  // compris : sa forge ne fait que les NOMMER. Mais une application créée avec
  // ce paquet refuse, 3 jours durant, une version tout juste publiée — un
  // plancher trop jeune ferait échouer `create app` chez tout le monde (#1307).
  // C'est donc la publication qui refuse : attendre leur sortie, ou poser le
  // plancher que le rapport calcule.
  {
    const r = spawnSync(
      "node",
      ["scripts/deps/check-deps-latest.mjs", "--gate", "--release"],
      { cwd: ROOT, stdio: "inherit" },
    );
    if (r.status !== 0) {
      echouer(
        "des versions sous quarantaine partiraient chez les applications — voir ci-dessus.\n" +
          "  Attendre leur sortie de quarantaine, ou poser le plancher calculé, puis relancer.",
      );
    }
  }

  const sale = git("status", "--porcelain");
  if (sale) {
    git("commit", "-am", `chore(release): ${VERSION}`);
    dire(`✓ estampille commitée — chore(release): ${VERSION}`);
  } else {
    const sujet = git("log", "-1", "--format=%s");
    if (sujet.includes(VERSION)) {
      dire(`· estampille déjà commitée (${sujet}) — rien à commiter`);
    } else {
      alerter(
        `arbre propre, mais le dernier commit ne nomme pas ${VERSION} :\n` +
          `    ${sujet}\n` +
          "  La promotion continue — vérifier que ce commit porte bien l'estampille.",
      );
    }
  }

  // L'estampille est commitée, l'arbre est propre. Trois cas : HEAD en avance
  // (estampille fraîche, à pousser) ; HEAD en RETARD seul (relance après une CI
  // rouge corrigée par PR : la fusion de la PR est sur origin) → avance rapide ;
  // branches DIVERGÉES → refus avec le geste, AVANT un échec de git.
  {
    appliquerSynchro(constaterSynchro(true), true);
    // `main` a reçu un commit d'accueil depuis l'estampille ? L'intégrer ici
    // garde `<branche>:main` en avance rapide (bloquant 4 de #796).
    rattraperPublication(true);
  }

  const sha = git("rev-parse", "HEAD");

  // (3) Pousser la branche de publication ET la branche d'où l'on publie, d'un
  // seul geste atomique : la règle et son pourquoi vivent dans `planDePromotion`.
  const plan = planDePromotion({
    branche,
    branchePublication: BRANCHE_PUBLICATION,
  });
  git("push", "--atomic", "origin", ...plan.refspecs);
  if (branche !== BRANCHE_PUBLICATION) {
    // Pousser `<branche>:<pub>` avance la branche DISTANTE et laisse la locale
    // où elle était. Un `main` local en retard fait ensuite mentir tout ce qui
    // l'interroge — d'où ce rapatriement, qui n'est pas du rangement.
    git("fetch", "origin", `${BRANCHE_PUBLICATION}:${BRANCHE_PUBLICATION}`);
    dire(
      `✓ ${BRANCHE_PUBLICATION} et ${branche} avancées sur ${sha.slice(0, 8)}` +
        " (une CI par branche, en parallèle, sur ce commit)",
    );
  } else {
    dire(`✓ ${BRANCHE_PUBLICATION} poussée — ${sha.slice(0, 8)}`);
  }

  // (5) Le verdict de la forge, sur CE commit — celui que le tag désignera.
  // La règle et l'attente vivent dans `attendre-ci.mjs`, que `release.yml`
  // appelle déjà : une seconde implémentation divergerait en silence.
  etape = "verdict de la forge";
  dire(
    `\n  Attente du verdict de la forge sur ${sha.slice(0, 8)} — c'est CE commit que\n` +
      "  le tag désignera, et c'est son vert que la garde `garde-main` exigera.\n" +
      "  Rien à attendre avant ce point : le vert d'un commit antérieur ne prouve rien\n" +
      "  sur celui-ci.\n",
  );
  const ci = spawnSync(
    "node",
    ["scripts/release/attendre-ci.mjs", "--sha", sha, "--timeout-min", "45"],
    { cwd: ROOT, stdio: "inherit", env: { ...process.env } },
  );
  if (ci.status !== 0) {
    echouer(
      "la forge n'est PAS verte sur ce commit — voir ci-dessus ce qui a échoué.\n" +
        "  NE PAS taguer : les paquets partiraient sur un rouge, et npm ne\n" +
        "  reprend jamais une version publiée. Deux voies, selon le rouge :\n" +
        "  · job INSTABLE (réseau, délai, course) → le relancer, même commit :\n" +
        "       gh run rerun <id du run> --failed\n" +
        "    puis relancer la même commande `--promouvoir`.\n" +
        "  · VRAI défaut → le corriger par une branche de travail et sa PR vers\n" +
        `    ${branche} (ticket-start.mjs), JAMAIS par un commit sur ${branche} ;\n` +
        "    une fois la PR fusionnée, relancer `--promouvoir` : il rattrape seul\n" +
        "    la fusion (avance rapide) et pousse le nouveau commit.",
    );
  }

  // (6) Le tag reste à l'auteur. On rend la commande EXACTE, sur le sha constaté.
  dire(
    `\n── PRÊT À TAGUER ──\n` +
      `  La forge est verte sur ${sha.slice(0, 8)} (${BRANCHE_PUBLICATION}).\n` +
      `  Le tag déclenche la publication des paquets, et elle ne se reprend pas :\n\n` +
      `       git tag v${VERSION} ${sha} && git push origin v${VERSION}\n\n` +
      "  Ce script ne le pose pas, délibérément : c'est le dernier point où l'on relit\n" +
      "  ce qui sortira sous son nom.",
  );
  process.exit(0);
}

// ═══════════════════════════════════════════════════════════════════════════
etape = "gardes préalables";
// ═══════════════════════════════════════════════════════════════════════════
if (!VERSION) {
  echouer(
    "aucune version donnée. `--version 10.0.0`.\n" +
      "  Ce script n'invente pas la version : le lockstep en pose UNE, et c'est une décision.",
  );
}
const { ok, prerelease } = validerVersion(VERSION);
if (!ok) {
  echouer(
    `« ${VERSION} » n'est pas une version semver 2.0.0 valide.\n` +
      "  Rappels de la spec : pas de zéro en tête (01.2.3 ✗), pré-release après `-`,\n" +
      "  métadonnées de build après `+`, identifiants [0-9A-Za-z-] uniquement.",
  );
}

// Le tag `latest` est ce que reçoit quiconque tape `npm i <paquet>`. Publier une
// préversion sans tag explicite le DÉPLACE : tout l'écosystème installe alors
// une bêta, et le redéplacer ensuite ne rattrape pas les installations parties.
if (prerelease && !TAG_NPM) {
  echouer(
    `« ${VERSION} » est une PRÉVERSION (${prerelease}) et aucun tag npm n'est donné.\n` +
      "  Sans `--npm-tag`, npm la publierait sous `latest` : tout `npm i` la recevrait.\n" +
      "  → --npm-tag next   (ou beta, rc…)",
  );
}
if (!prerelease && TAG_NPM && TAG_NPM !== "latest") {
  alerter(
    `version stable sous le tag « ${TAG_NPM} » : elle ne sera PAS installée par défaut.`,
  );
}

// L'ACCUEIL DU CRAN PRÉCÉDENT — la dette se solde AVANT d'en créer une nouvelle.
//
// L'étape 6 du « RESTE À FAIRE » demandait cette bascule ; elle a été AFFICHÉE à
// l'alpha.5 et oubliée, si bien que la page annonçait l'alpha.4 pendant que le
// registre servait l'alpha.5. Un rappel imprimé ne mord pas — ce refus, oui.
//
// L'accueil est jugé contre l'état d'APRÈS la publication de VERSION (`--en-cours`) :
// le README d'un paquet part dans SON tarball, il doit donc annoncer la version
// qu'il accompagne. L'ancien ordre — basculer après publier — a publié le README
// de la `10.0.0-beta.7` annonçant la beta.6 (#47).
//
// - Répétition et estampille : `--anticiper` juge la page telle que la bascule de
//   l'estampille la laissera. Les VERSIONS se basculent seules ; ce qui reste
//   refusé est la PROSE — au passage de canal (bêta → stable), elle s'écrit
//   AVANT d'estampiller, sans quoi le tarball de la 10.0.0 prescrirait `@beta`.
// - Publication seule (`--publish`, le commit tagué) : la page doit DÉJÀ annoncer
//   VERSION, car on empaquette l'arbre tel quel.
//
// Hors publication et hors estampille, un registre muet n'est qu'un
// avertissement : bloquer une répétition parce que le réseau manque ferait crier
// la garde sur ce qui va bien. L'estampille, elle, refuse ICI, avant d'avoir
// écrit le moindre fichier : un refus après l'écriture laisserait un arbre sale
// que la garde « arbre propre » interdit de relancer.
const PUBLICATION_SEULE = PHASES.publier && !PHASES.estampiller;
{
  const r = spawnSync(
    "node",
    [
      "scripts/release/accueil-gate.mjs",
      "--en-cours",
      VERSION,
      ...(PUBLICATION_SEULE ? [] : ["--anticiper"]),
    ],
    {
      cwd: ROOT,
      stdio: "inherit",
    },
  );
  if (r.status === 1) {
    echouer(
      `l'accueil du dépôt n'annonce pas ${VERSION} — voir les écarts ci-dessus.\n` +
        (PUBLICATION_SEULE
          ? "  Le commit tagué n'a pas été estampillé par `--write` : son README publierait\n" +
            "  la version précédente. Estampiller, puis reposer le tag."
          : "  Les versions se basculent seules à l'estampille ; ce qui reste est de la PROSE\n" +
            "  (canal d'une commande, cran stable). L'écrire, la relire, puis relancer."),
    );
  } else if (r.status !== 0) {
    const msg =
      "accueil NON vérifié — registre injoignable ou surface absente (code " +
      `${r.status ?? "?"}).`;
    if (PHASES.publier || PHASES.estampiller) {
      echouer(
        `${msg}\n  Avant un geste irréversible, ne pas savoir regarder n'est pas un verdict favorable.`,
      );
    }
    alerter(msg);
  }
}

const sale = git("status", "--porcelain");
if (sale && (ECRIRE || PUBLIER)) {
  echouer(
    `l'arbre de travail n'est pas propre (${sale.split("\n").length} fichier(s)).\n` +
      "  Publier depuis un arbre sale produit du code qui n'existe dans AUCUN commit :\n" +
      "  personne — pas même toi — ne pourra plus auditer ce qui a été mis en ligne.\n" +
      sale
        .split("\n")
        .slice(0, 5)
        .map((l) => `    ${l}`)
        .join("\n"),
  );
}

// 🔴 La branche locale doit être à jour d'origin AVANT d'estampiller (#796) —
// et AVANT le contrôle du `dist` ci-dessous : une avance rapide peut changer le
// code, et c'est ce contrôle qui dira alors « reconstruire ».
// Le rattrapage automatique ne vaut que sur la branche où l'on ESTAMPILLE : ailleurs,
// la garde de branche plus bas refusera de toute façon, et l'on ne touche à rien.
if (!PUBLIER) {
  const surBranchePreparee =
    (git("branch", "--show-current") || null) === BRANCHE_ATTENDUE;
  appliquerSynchro(constaterSynchro(ECRIRE && surBranchePreparee));
  // Puis `main` : un commit d'accueil d'une publication précédente y vit sans
  // être dans la branche d'où l'on publie (bloquant 4 de #796).
  if (surBranchePreparee) rattraperPublication(ECRIRE);
}

// 🔴 Le `dist` du cœur se contrôle AVANT d'écrire quoi que ce soit.
//
// La page de manuel est régénérée APRÈS l'estampillage, et son générateur
// refuse — à raison — de travailler sur un `dist` périmé. Mais ce refus
// arrivait alors que les quinze manifestes étaient DÉJÀ réécrits : l'arbre
// restait avec une estampille posée, sans changelog ni page, et la garde
// « arbre propre » ci-dessus interdisait de relancer. On se retrouvait à devoir
// défaire à la main ce que le script venait de faire — vécu à la préparation de
// la 10.0.0-alpha.8.
//
// Le contrôle n'est pas RECOPIÉ ici : `generate-man.mjs --check` le porte, et
// il est seul à le porter. On lui demande simplement de se prononcer pendant
// qu'aucun fichier n'a encore bougé, là où le remède ne coûte que six secondes.
if (ECRIRE || PUBLIER) {
  const r = spawnSync(
    "node",
    ["scripts/generate/generate-man.mjs", "--check"],
    {
      cwd: ROOT,
      encoding: "utf8",
    },
  );
  if (r.status === 69) {
    echouer(
      "le `dist` du cœur est périmé ou absent — la page de manuel serait rendue\n" +
        "  depuis un ANCIEN CLI, et l'estampillage aurait déjà eu lieu quand on s'en\n" +
        "  apercevrait.\n" +
        (r.stderr || "").trim().replace(/^/gm, "    ") +
        "\n  Rien n'a été écrit : réparer, puis relancer.",
    );
  }
}

// `--show-current` rend une chaîne VIDE sur un HEAD détaché — ce qu'est un
// checkout de tag dans la forge. La garde ne vaut donc que pour la préparation :
// à la publication, c'est le TAG qui fait foi, pas la branche depuis laquelle on
// se trouve être.
const branche = git("branch", "--show-current") || "(HEAD détaché)";
if (branche !== BRANCHE_ATTENDUE && ECRIRE) {
  echouer(
    `branche « ${branche} », attendue « ${BRANCHE_ATTENDUE} ».\n` +
      `  Délibéré ? \`--branch ${branche}\`.`,
  );
}
if (ECRIRE) {
  const refus = refusDepuisPublication({
    branche,
    branchePublication: BRANCHE_PUBLICATION,
  });
  if (refus) echouer(refus);
}

/**
 * Le commit courant appartient-il à la branche de publication ?
 *
 * 🔴 UNE seule implémentation, DEUX lecteurs : l'avis de préparation
 * ci-dessous et le refus de publication plus bas. Deux constatations
 * séparées auraient divergé — l'une aurait fini par dire « prêt » là où
 * l'autre refuse, et c'est précisément le défaut qu'on répare ici.
 *
 * La référence DISTANTE passe en premier : un `main` local en retard est le
 * cas courant (`push dev:main` avance le distant et laisse le local), et
 * l'interroger ferait mentir le verdict.
 */
const constaterAppartenance = () => {
  const refExiste = (r) => {
    try {
      git("rev-parse", "--verify", "--quiet", r);
      return true;
    } catch {
      return false;
    }
  };
  const ref = [
    `refs/remotes/origin/${BRANCHE_PUBLICATION}`,
    `refs/heads/${BRANCHE_PUBLICATION}`,
  ].find(refExiste);
  let contenue = false;
  let avance = null;
  if (ref) {
    try {
      git("merge-base", "--is-ancestor", "HEAD", ref);
      contenue = true;
    } catch {
      contenue = false;
    }
    if (!contenue) {
      try {
        avance = Number(git("rev-list", "--count", `${ref}..HEAD`).trim());
      } catch {
        avance = null;
      }
    }
  }
  return { ref, refExiste, contenue, avance };
};

// 🔴 L'AVIS, dès la RÉPÉTITION. Sans lui, répéter depuis la branche de
// développement rend un rapport tout vert, et la contrainte de branche ne se
// découvre qu'après avoir estampillé quinze manifestes. Un avis, pas un
// refus : préparer d'ici est le cas normal de ce dépôt.
if (!PUBLIER) {
  const etat = constaterAppartenance();
  const avis = avisDeBranche({
    branche: branche === "(HEAD détaché)" ? null : branche,
    branchePublication: BRANCHE_PUBLICATION,
    brancheTrouvee: Boolean(etat.ref),
    contenue: etat.contenue,
    avance: etat.avance,
  });
  if (avis) alerter(avis);
  // Même règle qu'à la promotion : un AVIS en répétition, un REFUS dès qu'on
  // estampille — le découvrir après quinze manifestes réécrits est le pire moment.
  const maintenance = refusDeMaintenance({
    branche: branche === "(HEAD détaché)" ? null : branche,
    maintenance: constaterMaintenance(),
    version: VERSION ?? null,
    lots: lireLotsOuverts,
  });
  if (maintenance) (ECRIRE ? echouer : alerter)(maintenance);
}

// À la PUBLICATION, la branche courante ne dit rien (HEAD détaché) : c'est
// l'APPARTENANCE du commit publié à la branche de publication qui se constate.
// Le verdict est calculé ici, la règle est ailleurs et pure.
if (PUBLIER) {
  // La MÊME constatation que l'avis de préparation — cf `constaterAppartenance`.
  const { ref, refExiste, contenue } = constaterAppartenance();
  // Un `main` LOCAL en retard sur le distant est le piège d'après : il naît du
  // geste même qui fait avancer la branche de publication (`push dev:main`
  // avance le DISTANT et laisse le local où il était), et il fait ensuite
  // mentir tout ce qui l'interroge. On le DIT — sans refuser : la garde
  // ci-dessous s'appuie sur la référence distante, qui, elle, est juste.
  if (
    refExiste(`refs/heads/${BRANCHE_PUBLICATION}`) &&
    refExiste(`refs/remotes/origin/${BRANCHE_PUBLICATION}`)
  ) {
    const local = git("rev-parse", `refs/heads/${BRANCHE_PUBLICATION}`).trim();
    const distant = git(
      "rev-parse",
      `refs/remotes/origin/${BRANCHE_PUBLICATION}`,
    ).trim();
    if (local !== distant) {
      alerter(
        `${BRANCHE_PUBLICATION} LOCAL (${local.slice(0, 8)}) diffère du distant (${distant.slice(0, 8)}).\n` +
          `  git fetch origin ${BRANCHE_PUBLICATION}:${BRANCHE_PUBLICATION}` +
          "  (avance en fast-forward, et REFUSE si les deux ont divergé —\n" +
          "   `git branch -f` écraserait sans regarder)",
      );
    }
  }

  const refus = refusDePublicationHorsBranche({
    branche: BRANCHE_PUBLICATION,
    brancheTrouvee: Boolean(ref),
    contenue,
  });
  if (refus) echouer(refus);
  dire(
    `✓ branche de publication — le commit appartient à ${BRANCHE_PUBLICATION}`,
  );
}

// Trusted publishing : ces planchers ne sont pas du confort. En dessous, le CLI
// ne sait pas échanger l'assertion OIDC contre un jeton et rend `ENEEDAUTH` —
// un message qui n'évoque nulle part une version trop ancienne.
const versionNpm = npm(["--version"]).stdout?.trim() ?? "0.0.0";
if (comparerVersions(versionNpm, "11.5.1") < 0) {
  alerter(
    `npm ${versionNpm} — le trusted publishing exige ≥ 11.5.1 (ENEEDAUTH sinon).`,
  );
}
if (comparerVersions(process.versions.node, "22.14.0") < 0) {
  alerter(
    `node ${process.versions.node} — le trusted publishing exige ≥ 22.14.0.`,
  );
}

// 🔴 LA GARDE QUI A COÛTÉ TROIS SEMAINES DE ROUGE.
//
// `src/nodefony/.ai/symbols.json` est GÉNÉRÉ et ignoré par git : il existe sur
// la machine qui vient de commiter — le hook le régénère — et JAMAIS sur un
// checkout frais. Le paquet `nodefony` le déclare dans `files`, donc `pack-all`
// refuse d'empaqueter sans lui. Le banc de release est resté rouge trois passes
// hebdomadaires sur ce seul motif, sans que personne le lise.
if (!existsSync(path.join(ROOT, "src/nodefony/.ai/symbols.json"))) {
  echouer(
    "src/nodefony/.ai/symbols.json absent — le paquet `nodefony` le déclare dans `files`.\n" +
      "  Il est GÉNÉRÉ et ignoré par git, donc absent de tout checkout frais.\n" +
      "  → npm run generate-symbols",
  );
}
dire(
  `✓ gardes — ${VERSION}${prerelease ? ` (préversion → tag « ${TAG_NPM} »)` : ""}` +
    `, branche ${branche}, npm ${versionNpm}`,
);

// ═══════════════════════════════════════════════════════════════════════════
etape = "inventaire des paquets publiables";
// ═══════════════════════════════════════════════════════════════════════════
// `private` fait foi. Une liste écrite à la main se périme au premier paquet
// ajouté, et son oubli est SILENCIEUX : le paquet manquant ne sort pas, et
// personne ne le remarque avant qu'un utilisateur ne bute sur une dépendance
// introuvable.
const paquets = listerPubliables();
dire(`✓ inventaire — ${paquets.length} paquets publiables`);

// ═══════════════════════════════════════════════════════════════════════════
etape = "métadonnées de publication";
// ═══════════════════════════════════════════════════════════════════════════
const { bloquants, avertissements } = auditerMetadonnees(paquets, {
  depotAttendu: DEPOT_ATTENDU,
  existe: (d) => existsSync(path.join(ROOT, d)),
});
for (const a of avertissements) alerter(a);
if (bloquants.length) {
  echouer(
    `${bloquants.length} métadonnée(s) empêcheraient la publication :\n` +
      bloquants.map((b) => `    • ${b}`).join("\n") +
      "\n\n  Ces défauts ne se voient JAMAIS dans le dépôt : ils ne se manifestent qu'au\n" +
      "  `npm publish`, c'est-à-dire le jour J, au milieu d'un lot partiellement publié.\n" +
      "  npm ne valide rien à l'enregistrement du publieur de confiance — l'erreur\n" +
      "  n'apparaît qu'à la tentative de publication.",
  );
}
dire(
  `✓ métadonnées — repository, access et files conformes sur ${paquets.length} paquets`,
);

// ═══════════════════════════════════════════════════════════════════════════
etape = "ordre topologique";
// ═══════════════════════════════════════════════════════════════════════════
const { ordre, cycles } = ordreTopologique(paquets);
for (const c of cycles) alerter(`cycle de dépendances : ${c.join(" → ")}`);
dire(`✓ ordre de publication :\n    ${ordre.join(" → ")}`);

// ═══════════════════════════════════════════════════════════════════════════
etape = "vérification du registre";
// ═══════════════════════════════════════════════════════════════════════════
// La vérification sans session de rattrapage : une version déjà publiée ne peut
// pas être remplacée. Découvrir la collision au huitième paquet d'un lot de
// quinze, c'est brûler les sept précédents.
if (HORS_LIGNE) {
  alerter(
    "--offline : le registre n'est PAS interrogé. Une collision de version passerait.",
  );
} else {
  const deja = [];
  const inconnus = new Set();
  for (const p of paquets) {
    const v = npm(["view", `${p.nom}@${VERSION}`, "version", "--json"]);
    // Seule une sortie 0 non vide signifie « version occupée ».
    if (v.status === 0 && v.stdout.trim()) deja.push(`${p.nom}@${VERSION}`);
    // `nom@version` rend E404 que le PAQUET ou seulement la VERSION soit
    // inconnu — le message seul les distingue, et un texte d'npm ne fait pas
    // contrat. On demande donc le paquet SANS version : E404 = jamais né.
    else if (v.status !== 0) {
      const r = npm(["view", p.nom, "name", "--json"]);
      if (r.status !== 0 && /E404|404 Not Found/.test(r.stderr + r.stdout))
        inconnus.add(p.nom);
    }
  }
  // Qui a publié la dernière version du canal ? Seul indice lisible d'un
  // publieur de confiance non déclaré (cf `verdictPublieurDeConfiance`).
  const auteurs = paquets
    .filter((p) => !inconnus.has(p.nom))
    .map((p) => {
      // La DERNIÈRE version publiée, tous canaux confondus — jamais le seul
      // canal visé (cf `versionDeReference`).
      const tags = npm(["view", p.nom, "dist-tags", "--json"]);
      const reference =
        tags.status === 0
          ? versionDeReference(lireDistTags(tags.stdout), (a, b) =>
              semver.gt(a, b),
            )
          : null;
      const r = npm([
        "view",
        `${p.nom}@${reference ?? TAG_NPM ?? "latest"}`,
        "_npmUser",
        "--json",
      ]);
      let auteur;
      try {
        const lu =
          r.status === 0 && r.stdout.trim() ? JSON.parse(r.stdout) : null;
        auteur = Array.isArray(lu) ? (lu.at(-1) ?? null) : lu;
      } catch {
        auteur = null;
      }
      return { nom: p.nom, auteur: typeof auteur === "string" ? auteur : null };
    });
  const publieurs = verdictPublieurDeConfiance(auteurs);
  if (publieurs) alerter(publieurs.message);
  const neufs = verdictPaquetsNeufs(
    ordre.filter((n) => inconnus.has(n)),
    {
      forge: process.env.GITHUB_ACTIONS === "true",
      publier: PUBLIER,
      canal: TAG_NPM,
    },
  );
  if (neufs?.fatal) echouer(neufs.message);
  else if (neufs) alerter(neufs.message);
  // Une version occupée sur PARTIE du lot est une REPRISE : elle n'est pas
  // jugée ici, faute de tarball — l'étape « plan de reprise » compare les
  // empreintes AVANT le premier `publish`. Cf `verdictVersionsOccupees`.
  const occupees = verdictVersionsOccupees(deja, {
    publier: PHASES.publier,
    total: paquets.length,
  });
  if (occupees?.fatal) echouer(occupees.message);
  else if (occupees) alerter(occupees.message);
  else dire(`✓ registre — ${VERSION} libre sur les ${paquets.length} paquets`);
}

// ═══════════════════════════════════════════════════════════════════════════
etape = "cohérence du lot avec la version demandée";
// ═══════════════════════════════════════════════════════════════════════════
// Ne vaut QUE pour une publication qui n'écrit pas — le cas de la forge, partie
// d'un tag. La préparation, elle, a précisément pour rôle d'aligner ce que cette
// garde exige.
if (PUBLIER && !ECRIRE) {
  const horsVersion = paquetsNonEstampilles(paquets, VERSION);
  if (horsVersion.length) {
    echouer(
      `${horsVersion.length} paquet(s) ne portent pas ${VERSION} :\n` +
        horsVersion.map((h) => `    • ${h}`).join("\n") +
        "\n\n  La publication ne CORRIGE pas : elle publierait alors du code qui n'existe\n" +
        "  dans aucun commit, sous un tag qui promet autre chose. C'est le commit de\n" +
        "  release qui estampille, et il se relit AVANT que le tag ne soit posé :\n" +
        `       npm run release -- --version ${VERSION}${TAG_NPM ? ` --npm-tag ${TAG_NPM}` : ""} --write\n` +
        `       npm run release -- --version ${VERSION} --promouvoir   (commite, pousse, attend la forge)\n` +
        `       git tag v${VERSION} <sha affiché> && git push origin v${VERSION}`,
    );
  }
  dire(`✓ cohérence — les ${paquets.length} paquets portent déjà ${VERSION}`);
}

// ═══════════════════════════════════════════════════════════════════════════
etape = "changelog";
// ═══════════════════════════════════════════════════════════════════════════
// Sauté en publication : le changelog a été écrit, relu et commité AVANT le tag.
// Le rejouer ici n'aurait rien à dire de juste — `git describe` rendrait le tag
// COURANT, donc zéro commit, et l'avertissement « majeure sans rupture »
// partirait à tort sur un intervalle vide.
let ruptures;
let section = "";
if (!(PUBLIER && !ECRIRE)) {
  const dernierTag =
    DEPUIS ??
    (() => {
      try {
        return git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*");
      } catch {
        return null;
      }
    })();

  if (!dernierTag) {
    echouer(
      "aucun tag `v*` dans ce dépôt, et aucune borne donnée.\n" +
        "  Sans borne, le changelog remonterait à la racine de l'historique : un mur que\n" +
        "  personne ne relit — donc une release que personne n'a relue.\n" +
        "  → `--from <ref>` (un commit, `HEAD~200`, le premier commit de la 10…).",
    );
  }

  // Le message ENTIER (`%B`), pas le sujet : Conventional Commits admet la
  // rupture signalée en PIED, qu'un parseur de sujets rate en silence.
  //
  // Et l'EMPREINTE avec lui : Common Changelog fait de la référence de commit
  // une obligation (« changes must reference relevant commits »). Une entrée
  // sans référence est invérifiable — celui qui remonte une régression ne peut
  // plus atteindre le code. Deux séparateurs non imprimables (US entre les
  // champs, RS entre les enregistrements) : ils ne peuvent pas apparaître dans
  // un message, là où n'importe quel caractère lisible finirait par le faire.
  const RS = "\x1e";
  const US = "\x1f";
  //
  // Un historique IMPORTÉ par fusion (#1258, des centaines de commits écrits
  // dans un autre dépôt) n'est pas le journal de cette version : seuls comptent
  // les commits qui descendent de la racine du dépôt, celle qu'on atteint par
  // les premiers parents.
  const racine = git("rev-list", "--first-parent", "--max-parents=0", "HEAD");
  const duDepot = new Set(
    git("rev-list", "--ancestry-path", `${racine}..HEAD`).split("\n"),
  );
  let importes = 0;
  //
  // Et les FICHIERS touchés (`--name-only`) : ce qui n'atteint aucun installeur
  // n'entre pas au changelog (`perimetrePublie`). Git les écrit APRÈS le
  // format, d'où le séparateur d'enregistrement en TÊTE et un dernier US qui
  // isole la liste du message.
  const commits = git(
    "log",
    `${dernierTag}..HEAD`,
    "--no-merges",
    "--name-only",
    `--format=${RS}%H %h${US}%B${US}`,
  )
    .split(RS)
    .map((bloc) => {
      const [ids, ...reste] = bloc.split(US);
      const [complet = "", sha = ""] = ids.trim().split(" ");
      const fichiers = reste.length > 1 ? reste.pop() : "";
      return {
        complet,
        sha,
        message: reste.join(US).trim(),
        fichiers: fichiers
          .split("\n")
          .map((f) => f.trim())
          .filter(Boolean),
      };
    })
    .filter((c) => c.message)
    .filter(({ complet }) => {
      if (duDepot.has(complet)) return true;
      importes++;
      return false;
    });

  const analyse = analyserCommits(commits, {
    publie: perimetrePublie(paquets),
  });
  ruptures = analyse.ruptures;
  // `ruptures` ne se passe plus au rendu : chaque entrée porte son propre
  // marqueur, ce qui permet de la remonter EN TÊTE DE SA CATÉGORIE comme la
  // spec l'exige — une liste séparée ne pouvait pas le faire.
  // La surface publique MESURÉE, pas seulement annoncée : un retrait qu'aucun
  // commit n'a marqué `!` casse l'utilisateur autant qu'un retrait annoncé. La
  // référence est la dernière version PUBLIÉE (ce que les gens ont installé),
  // comparée au `dist` local — d'où l'exigence d'un build complet avant.
  // Common Changelog n'admet que quatre rubriques : les retraits vont sous
  // Removed, les membres requis ajoutés sous Changed ; le reste de la mesure
  // (déclarations à relire) va dans le commentaire du brouillon.
  let noteSurface;
  try {
    const coeur = paquets.find((p) => p.nom === "nodefony") ?? paquets[0];
    const reference = latestPublished(coeur.nom, ROOT);
    if (!reference) throw new Error(`aucune version publiée de ${coeur.nom}`);
    const mesure = measureApiDiff({ from: reference, root: ROOT });
    const entrees = apiDiffChangelogEntries(mesure.report);
    // Un changement sur une surface expérimentale est ANNONCÉ, jamais une
    // rupture (ADR-0026 D11, point 5) : il entre au changelog, pas au compte.
    const toutes = [...entrees.removed, ...entrees.changed];
    const nRuptures = toutes.filter((e) => e.rupture).length;
    const nExperimentaux = toutes.length - nRuptures;
    for (const [rubrique, liste] of [
      ["Removed", entrees.removed],
      ["Changed", entrees.changed],
    ]) {
      if (!liste.length) continue;
      const cible = analyse.groupes.get(rubrique) ?? [];
      analyse.groupes.set(rubrique, cible.concat(liste));
      ruptures = ruptures.concat(liste.filter((e) => e.rupture));
    }
    const t = mesure.totals;
    noteSurface =
      `<!-- Surface publique mesurée depuis ${reference} (npm) : ` +
      `${nRuptures} rupture(s) et ${nExperimentaux} changement(s) expérimental(aux) écrits ci-dessus, ` +
      `${t.review} déclaration(s) de types à relire sur ${t.declarations}` +
      (t.unmeasured
        ? `, ${t.unmeasured} entrée(s) NON MESURÉE(S) à l'exécution`
        : "") +
      `. Détail : npm run release:api-diff -- --from ${reference} --details -->`;
    dire(
      `✓ surface publique — ${nRuptures} rupture(s) et ${nExperimentaux} changement(s) expérimental(aux) mesurés depuis ${reference}, ${t.review} déclaration(s) à relire`,
    );
  } catch (erreur) {
    const raison = String(erreur?.message ?? erreur).split("\n")[0];
    noteSurface = `<!-- Surface publique NON MESURÉE : ${raison} — lancer npm run release:api-diff -->`;
    alerter(
      `surface publique NON mesurée — ${raison}\n    Le brouillon ne liste que les ruptures ANNONCÉES par les commits.`,
    );
  }

  section =
    rendreChangelog({
      version: VERSION,
      date: new Date().toISOString().slice(0, 10),
      groupes: analyse.groupes,
    }) +
    "\n" +
    noteSurface +
    "\n";

  dire(
    `✓ changelog — ${commits.length} commits depuis ${dernierTag}` +
      (ruptures.length
        ? `, dont ${ruptures.length} RUPTURE(S)`
        : ", aucune rupture signalée") +
      (importes ? ` · ${importes} d'un historique importé, écartés` : "") +
      (analyse.ecartes
        ? ` · ${analyse.ecartes} sans effet utilisateur écartés (docs, ci, chore… ou aucun fichier publié)`
        : "") +
      (analyse.horsConvention
        ? ` · ${analyse.horsConvention} HORS CONVENTION (ignorés — messages à corriger)`
        : ""),
  );
  if (analyse.squashNonTries.length) {
    alerter(
      `${analyse.squashNonTries.length} squash fusionné(s) par le bouton de GitHub — leur corps \`* type: …\`\n` +
        "    recopie tous les commits sans tri : seul leur sujet est au brouillon. À RELIRE à la main\n" +
        "    (git log -1 <sha>) pour y reprendre les correctifs publiés :\n" +
        analyse.squashNonTries.map((s) => `      ${s}`).join("\n"),
    );
  }
  if (!ruptures.length && /^\d+\.0\.0$/.test(VERSION)) {
    alerter(
      "version MAJEURE sans une seule rupture signalée — vérifier que les commits\n" +
        "    portaient `!` ou un pied `BREAKING CHANGE:`. Une rupture non annoncée casse\n" +
        "    la production de l'utilisateur sans un mot.",
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// RÉPÉTITION — le mode par DÉFAUT
// ═══════════════════════════════════════════════════════════════════════════
const aChanger = paquets.filter((p) => p.pkg.version !== VERSION);

// ── Un pair interne non borné sert le PASSÉ ─────────────────────────────────
// `*` accepte tout, donc npm prend `latest`. Mesuré sur l'alpha.1 : dans un
// dossier vide, `npm i @nodefony/http@10.0.0-alpha.1` installait
// `nodefony@7.0.2` et quatorze `*-bundle@7.0.2`. Invisible de tout le dépôt —
// une app générée épingle le cœur, ce qui contraint le pair, et l'épreuve
// d'installation vierge ne passe que par là. La préparation ALIGNE
// (étape « estampillage ») ; une passe qui n'écrit pas REFUSE, puisqu'elle
// publierait les manifestes tels qu'ils sont.
const tropLarges = pairsTropLarges(paquets);
if (tropLarges.length) {
  const liste = tropLarges.map((r) => `      ${r}`).join("\n");
  if (PHASES.publier && !PHASES.estampiller) {
    echouer(
      `${tropLarges.length} pair(s) interne(s) sans borne :\n` +
        liste +
        "\n\n  Publier ainsi met en ligne un paquet qui, installé seul, tire la version\n" +
        "  `latest` du cœur — une autre majeure, en silence, chez l'utilisateur.\n" +
        "  C'est la préparation qui borne, et son diff se relit avant le tag :\n" +
        `       npm run release -- --version ${VERSION}${TAG_NPM ? ` --npm-tag ${TAG_NPM}` : ""} --write`,
    );
  }
  alerter(
    `${tropLarges.length} pair(s) interne(s) sans borne :\n` +
      liste +
      `\n    L'estampillage les passera à \`^${VERSION}\`.`,
  );
}

// La page de manuel est PUBLIÉE. Une passe qui n'écrit pas ne peut pas la
// régénérer : elle refuse, plutôt que de mettre en ligne un artefact qui
// annonce une autre version que le paquet qui le porte.
if (PHASES.publier && !PHASES.estampiller) {
  const posee = versionDeLaPageMan(
    readFileSync(path.join(ROOT, CHEMIN_MAN), "utf8"),
  );
  if (posee !== VERSION) {
    echouer(
      `la page de manuel annonce « ${posee ?? "illisible"} », le lot part en ${VERSION}.\n` +
        "  Elle est GÉNÉRÉE et publiée : c'est la préparation qui la régénère.\n" +
        `       npm run release -- --version ${VERSION}${TAG_NPM ? ` --npm-tag ${TAG_NPM}` : ""} --write`,
    );
  }
  dire(`✓ page de manuel — annonce bien ${VERSION}`);
}

const figees = referencesFigees(paquets, VERSION);
if (figees.length) {
  const liste = figees.map((r) => `      ${r}`).join("\n");
  // Une référence interne épinglée sur une AUTRE version publie une dépendance
  // ABSENTE du registre : l'installation casse chez le premier utilisateur, et
  // la version est brûlée. L'épreuve d'installation vierge ne peut pas le voir
  // — elle substitue des tarballs locaux, elle ne résout jamais le registre.
  // Donc : la préparation ALIGNE (étape « estampillage »), et la publication
  // qui n'écrit pas REFUSE, puisqu'elle publierait le manifeste tel qu'il est.
  if (PUBLIER && !ECRIRE) {
    echouer(
      `${figees.length} référence(s) interne(s) figée(s) sur une AUTRE version :\n` +
        liste +
        "\n\n  Publier ainsi mettrait en ligne un paquet dont la dépendance n'existe\n" +
        "  pas sur le registre — `ETARGET` chez qui installe, et la version brûlée.\n" +
        "  C'est la préparation qui aligne, et son diff se relit avant le tag :\n" +
        `       npm run release -- --version ${VERSION}${TAG_NPM ? ` --npm-tag ${TAG_NPM}` : ""} --write`,
    );
  }
  alerter(
    `${figees.length} référence(s) interne(s) figée(s) sur une AUTRE version :\n` +
      liste +
      `\n    Le lockstep les veut alignées` +
      (ECRIRE
        ? " — l'estampillage s'en charge."
        : ` : \`--write\` les passera à ${VERSION}.`),
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// Un budget de bundle est une promesse faite à l'utilisateur, pas une métrique
// de confort : ce qui grossit ici, il le télécharge. Le contrôle vit AVANT le
// pack — après, le tarball existe et la tentation de « voir plus tard » gagne.
// Un dépassement est un blocker (ADR-0007 D10) ; il ne se relève pas d'un
// chiffre dans un fichier, il se relève par un ADR.
//
// Et il se juge AVANT la répétition comme avant toute écriture : il porte sur
// le `dist`, pas sur la version, rien n'oblige à attendre l'estampille. Placé
// après, il a laissé à la 10.0.0-beta.7 une répétition « tout vert » sur deux
// budgets dépassés, puis seize manifestes estampillés que la garde « arbre
// propre » interdisait de relancer — le défaut déjà payé à l'alpha.8 avec la
// page de manuel.
etape = "budgets bundle client (ADR-0007 D10)";
{
  const barrelClient = path.join(
    ROOT,
    "src/nodefony/dist/client/client/index.js",
  );
  if (!existsSync(barrelClient)) {
    if (PHASES.empaqueter) {
      echouer(
        "dist client absent — les budgets portent sur ce que npm publie.\n" +
          "  → npm run build",
      );
    }
    alerter("budgets bundle NON vérifiés — dist client absent (npm run build)");
  } else {
    try {
      execFileSync("node", ["scripts/gates/size-check.mjs"], {
        cwd: ROOT,
        stdio: "inherit",
      });
    } catch {
      echouer(
        "un budget de bundle client est dépassé — voir le tableau ci-dessus.",
      );
    }
  }
}

if (PHASES.repetition) {
  dire(
    "\n── RÉPÉTITION — aucun fichier touché ──\n" +
      `  ${aChanger.length} paquet(s) passeraient à ${VERSION}` +
      (aChanger.length
        ? " :\n" +
          aChanger
            .map((p) => `    ${p.nom} ${p.pkg.version} → ${VERSION}`)
            .join("\n")
        : " (tous y sont déjà)") +
      "\n\n  CHANGELOG.md recevrait :\n" +
      section
        .split("\n")
        .slice(0, 18)
        .map((l) => `    ${l}`)
        .join("\n") +
      (section.split("\n").length > 18 ? "\n    …" : "") +
      "\n\n  Appliquer : --write · empaqueter : --pack · publier : --publish",
  );
  process.exit(0);
}

// Ces deux étapes ÉCRIVENT. La publication n'y entre JAMAIS : ce qui part doit
// être exactement ce qui a été commité et relu, jamais un fichier réécrit par
// la passe qui publie.
if (PHASES.estampiller) {
  // ═══════════════════════════════════════════════════════════════════════════
  etape = "estampillage";
  // ═══════════════════════════════════════════════════════════════════════════
  // Le balayage porte sur TOUS les paquets, pas sur les seuls `aChanger` : un
  // paquet peut déjà porter la version et référencer un frère sur une autre.
  const nomsInternes = new Set(paquets.map((p) => p.nom));
  const alignees = [];
  for (const p of paquets) {
    const brut = readFileSync(p.chemin, "utf8");
    let contenu = brut;

    if (p.pkg.version !== VERSION) {
      // Réécriture ciblée du seul champ `version`, sans reformater le fichier : un
      // `JSON.stringify` global réordonnerait les clés et gonflerait le diff jusqu'à
      // le rendre irrelisible — or ce diff est exactement ce que l'auteur relit.
      contenu = contenu.replace(
        /^(\s*"version"\s*:\s*")[^"]+(")/m,
        `$1${VERSION}$2`,
      );
      if (contenu === brut) echouer(`${p.nom} : champ "version" introuvable`);
    }

    const lockstep = alignerReferencesInternes(contenu, nomsInternes, VERSION);
    if (lockstep.introuvables.length) {
      // Un remplacement muet publierait la référence d'origine : le manifeste et
      // son texte ont divergé, et seule une lecture humaine peut trancher.
      echouer(
        `${p.nom} : référence(s) interne(s) introuvable(s) dans le texte du manifeste :\n` +
          lockstep.introuvables.map((r) => `    • ${r}`).join("\n"),
      );
    }
    contenu = lockstep.contenu;
    for (const trace of lockstep.alignees) alignees.push(`${p.nom} → ${trace}`);

    if (contenu !== brut) writeFileSync(p.chemin, contenu);
  }
  dire(`✓ estampillage — ${aChanger.length} package.json à ${VERSION}`);

  // ── Le VERROU suit les manifestes ────────────────────────────────────────
  // Réécrire les `package.json` sans le verrou laisse celui-ci annoncer la
  // version d'avant pour chaque paquet du dépôt : tout `npm ci` installe
  // alors autre chose que ce qu'il décrit (vécu sur la 10.0.1, #839).
  // `--package-lock-only` réécrit le verrou sans toucher à `node_modules`, et
  // n'y change rien d'autre que les entrées des paquets du dépôt (mesuré).
  etape = "verrou npm";
  {
    const r = npm([
      "install",
      "--package-lock-only",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ]);
    if (r.status !== 0) {
      echouer(
        `régénération du verrou refusée (code ${r.status ?? "?"}) :\n${(r.stderr || r.stdout || "").slice(-2000)}`,
      );
    }
    const restes = verrouNonEstampille(
      JSON.parse(readFileSync(path.join(ROOT, "package-lock.json"), "utf8")),
      paquets,
      VERSION,
    );
    if (restes.length) {
      echouer(
        `le verrou n'annonce pas ${VERSION} pour :\n` +
          restes.map((reste) => `    • ${reste}`).join("\n") +
          "\n  → npm install --package-lock-only, relire le diff du verrou, puis relancer.",
      );
    }
    dire(`✓ verrou npm — ${paquets.length} paquet(s) du dépôt à ${VERSION}`);
  }

  // ── Les artefacts GÉNÉRÉS qui embarquent la version ───────────────────────
  // Un `package.json` n'est pas le seul endroit où la version est écrite. La
  // page de manuel est générée, COMMITÉE, et publiée : elle a annoncé
  // « nodefony 10.0.0 » dans le tarball d'une 10.0.0-alpha.1, parce que
  // l'estampillage ne régénérait qu'elle. Le générateur refuse si le `dist` est
  // plus vieux que les sources — et c'est un refus JUSTE : on ne publie pas
  // depuis un dist périmé.
  etape = "artefacts générés (page de manuel)";
  const sortieMan = execFileSync(
    "node",
    ["scripts/generate/generate-man.mjs"],
    {
      cwd: ROOT,
      encoding: "utf8",
    },
  );
  const posee = versionDeLaPageMan(
    readFileSync(path.join(ROOT, CHEMIN_MAN), "utf8"),
  );
  if (posee !== VERSION) {
    echouer(
      `la page de manuel annonce « ${posee ?? "?"} » après régénération, pas ${VERSION}.\n` +
        `  Sortie du générateur :\n${sortieMan.trim().replace(/^/gm, "    ")}`,
    );
  }
  dire(`✓ artefacts générés — page de manuel à ${VERSION}`);

  // ── L'accueil, basculé AVANT l'empaquetage (#47) ─────────────────────────
  // Le README de chaque paquet part dans son tarball : il doit annoncer VERSION,
  // pas la précédente. La garde préalable a jugé la même bascule par
  // `--anticiper` ; un écart ici veut dire que le registre a bougé entre les
  // deux — on s'arrête plutôt que d'empaqueter une page non constatée.
  etape = "bascule de l'accueil (avant empaquetage)";
  {
    const r = spawnSync(
      "node",
      ["scripts/release/accueil-gate.mjs", "--en-cours", VERSION, "--basculer"],
      { cwd: ROOT, stdio: "inherit" },
    );
    if (r.status !== 0) {
      echouer(
        `l'accueil n'annonce pas ${VERSION} après bascule (code ${r.status ?? "?"}) — ` +
          "voir les écarts ci-dessus.",
      );
    }
  }
  if (alignees.length) {
    dire(
      `✓ lockstep — ${alignees.length} référence(s) interne(s) alignée(s) :\n` +
        alignees.map((r) => `    ${r}`).join("\n"),
    );
  }
}

if (PHASES.changelog) {
  etape = "écriture du changelog";
  const cheminChangelog = path.join(ROOT, "CHANGELOG.md");
  // Lire DIRECTEMENT : `existsSync` puis `readFileSync` teste un état qui peut
  // changer entre les deux appels, et confond « absent » avec « illisible ». Un
  // CHANGELOG.md devenu illisible pour cause de droits doit lever, jamais passer
  // pour vide — sinon la release en écrirait un neuf par-dessus l'ancien.
  // Règle et implémentation de référence : `lireSiPresentSync` de
  // `@nodefony/security` (nodefony/src/token/secretFile.ts) — inatteignable
  // depuis un script du dépôt, qui ne compile pas les paquets.
  const ancienChangelog = (() => {
    try {
      return readFileSync(cheminChangelog, "utf8");
    } catch (e) {
      if (e.code === "ENOENT") return "";
      throw e;
    }
  })();
  const fusion = fusionnerChangelog(ancienChangelog, section, VERSION);
  if (fusion.erreur) echouer(fusion.erreur);
  writeFileSync(cheminChangelog, fusion.contenu);
  dire("✓ changelog écrit — CHANGELOG.md (brouillon à relire)");
}

// ═══════════════════════════════════════════════════════════════════════════
if (PHASES.empaqueter) {
  etape = "pack — tarballs";
  try {
    execFileSync("node", ["scripts/release/pack-all.mjs"], {
      cwd: ROOT,
      stdio: "inherit",
    });
  } catch {
    echouer(
      "pack-all.mjs a échoué — voir sa sortie ci-dessus.\n" +
        "  Causes fréquentes : `dist/` absent (npm run build) ou graphe symbolique manquant.",
    );
  }

  // ── Ce que le tarball CONTIENT réellement ────────────────────────────────
  // `files` est une allowlist, donc la fuite est improbable — mais « improbable »
  // n'est pas « vérifié », et un secret publié est compromis à la seconde où il
  // est en ligne, bien avant la fenêtre de retrait de 72 heures.
  etape = "inspection des tarballs";
  const manifeste = path.join(ROOT, "release/tarballs/manifest.json");
  if (!existsSync(manifeste)) echouer("manifest.json absent après le pack.");
  const tarballs = JSON.parse(readFileSync(manifeste, "utf8"));
  const cwdTar = path.join(ROOT, "release/tarballs");

  const alertesContenu = [];
  let inspectes = 0;
  for (const [nom, tgz] of Object.entries(tarballs)) {
    const t = spawnSync("tar", ["-tzf", tgz], {
      cwd: cwdTar,
      encoding: "utf8",
      shell: needsShell("tar"),
    });
    if (t.status !== 0) {
      // Une inspection qui n'a pas eu lieu ne doit JAMAIS se lire comme une
      // inspection concluante.
      alerter(
        `${nom} : contenu illisible — inspection SAUTÉE, donc non concluante.`,
      );
      continue;
    }
    inspectes++;
    const fichiers = t.stdout.split("\n").filter(Boolean);
    if (fichiers.length === 0) alertesContenu.push(`${nom} : tarball VIDE`);
    for (const f of detecterSuspects(fichiers))
      alertesContenu.push(`${nom} : ${f}`);
  }
  if (alertesContenu.length) {
    echouer(
      "contenu de tarball suspect — un secret publié est public pour toujours :\n" +
        alertesContenu.map((a) => `    • ${a}`).join("\n"),
    );
  }
  dire(
    `✓ pack — ${Object.keys(tarballs).length} tarballs, ${inspectes} inspectés, rien de suspect`,
  );
}

// ═══════════════════════════════════════════════════════════════════════════
if (PHASES.publier) {
  const tarballs = JSON.parse(
    readFileSync(path.join(ROOT, "release/tarballs/manifest.json"), "utf8"),
  );
  const cwd = path.join(ROOT, "release/tarballs");
  const tagArgs = TAG_NPM ? ["--tag", TAG_NPM] : [];

  // Un lot coupé en route se REPREND à la même version : ce qui est déjà en
  // ligne à l'identique (même `dist.integrity` que le tarball local) est sauté,
  // ce qui est en ligne avec un AUTRE contenu refuse tout — avant le premier
  // `publish`. Cf `planDeReprise`.
  etape = "plan de reprise (empreintes registre ↔ tarballs)";
  const locales = {};
  const enLigne = {};
  for (const nom of ordre) {
    if (!tarballs[nom])
      echouer(`${nom} : aucun tarball dans le manifeste — pack incomplet.`);
    locales[nom] =
      "sha512-" +
      createHash("sha512")
        .update(readFileSync(path.join(cwd, tarballs[nom])))
        .digest("base64");
    const v = npm(["view", `${nom}@${VERSION}`, "dist.integrity", "--json"]);
    // E404 (paquet ou version inconnus) = pas en ligne. Toute autre sortie
    // non nulle est un registre injoignable : on ne devine pas, on s'arrête.
    if (v.status !== 0) {
      if (/E404|404 Not Found/.test(v.stderr + v.stdout)) enLigne[nom] = null;
      else
        echouer(
          `${nom} : registre injoignable — impossible de savoir ce qui est en ligne.\n` +
            (v.stderr || v.stdout || "").split("\n").slice(0, 6).join("\n"),
        );
    } else {
      const brut = v.stdout.trim();
      enLigne[nom] = brut ? String(JSON.parse(brut)) : null;
    }
  }
  const plan = planDeReprise(ordre, locales, enLigne);
  if (plan.divergents.length) {
    echouer(
      `${plan.divergents.length} paquet(s) en ligne en ${VERSION} avec un AUTRE contenu :\n` +
        plan.divergents.map((n) => `    • ${n}`).join("\n") +
        "\n\n  Cette version est réellement brûlée : rien n'a été publié. Passer à la\n" +
        "  version suivante POUR TOUT LE LOT — le lockstep ne tolère pas un lot dépareillé.",
    );
  }
  if (plan.dejaEnLigne.length)
    dire(
      `✓ reprise — ${plan.dejaEnLigne.length} paquet(s) déjà en ligne à l'identique, sautés : ` +
        plan.dejaEnLigne.join(", "),
    );
  if (plan.aPublier.length === 0)
    dire(
      `✓ rien à publier — les ${ordre.length} paquets sont en ligne en ${VERSION}`,
    );

  // La répétition porte sur TOUT ce qui reste avant qu'un seul ne parte. C'est la
  // seule parade au lot partiel : npm ne connaît pas la transaction.
  etape = "répétition de publication (--dry-run sur le lot entier)";
  for (const nom of plan.aPublier) {
    const d = npm(
      ["publish", tarballs[nom], "--access", "public", "--dry-run", ...tagArgs],
      { cwd },
    );
    if (d.status !== 0) {
      echouer(
        `${nom} : la RÉPÉTITION échoue — rien n'a été publié, et c'est le but.\n` +
          (d.stderr || d.stdout || "")
            .split("\n")
            .slice(0, 12)
            .map((l) => `    ${l}`)
            .join("\n"),
      );
    }
  }
  dire(
    `✓ répétition — les ${plan.aPublier.length} paquets restants passent le --dry-run`,
  );

  etape = "publication";
  dire(
    `\n🔴 PUBLICATION RÉELLE de ${plan.aPublier.length} paquets en ${VERSION}` +
      (TAG_NPM ? ` sous le tag « ${TAG_NPM} »` : " sous « latest »") +
      ".\n   npm demandera le code à deux facteurs. Une version publiée ne se retire\n" +
      "   plus passé 72 heures — et elle est brûlée à jamais.\n",
  );

  const publies = [...plan.dejaEnLigne];
  for (const nom of plan.aPublier) {
    dire(`  → npm publish ${tarballs[nom]}`);
    // `--loglevel=warn` : `npm publish` énumère sinon TOUT le contenu du tarball
    // en `notice` — 800 lignes pour le seul cœur. Multiplié par quinze, la
    // demande du code à deux facteurs se noie dans un mur que personne ne lit,
    // et l'opérateur ne voit plus ce qu'on attend de lui. Rien n'est perdu : ce
    // que contient chaque tarball vient d'être inspecté à l'étape « inspection
    // des tarballs », qui REFUSE de publier sur un contenu suspect. Le prompt
    // du code, lui, n'est pas un journal : il passe par le terminal.
    const r = npm(
      [
        "publish",
        tarballs[nom],
        "--access",
        "public",
        "--loglevel=warn",
        ...tagArgs,
      ],
      {
        cwd,
        stdio: "inherit",
      },
    );
    if (r.status !== 0) {
      // On s'ARRÊTE net : continuer publierait des paquets qui référencent des
      // frères absents. Et l'on DIT l'état exact — la reprise en dépend.
      echouer(
        `${nom} : publication refusée.\n` +
          `  DÉJÀ EN LIGNE en ${VERSION} : ${publies.join(", ") || "aucun"}\n` +
          `  Reste : ${plan.aPublier.slice(plan.aPublier.indexOf(nom)).join(", ")}\n` +
          "  Traiter la cause, puis RELANCER LA MÊME COMMANDE : les paquets déjà en ligne\n" +
          "  à l'identique sont sautés (plan de reprise). Si la cause exige de modifier\n" +
          "  les paquets déjà publiés, il faut passer à la version suivante POUR TOUT LE\n" +
          "  LOT — le lockstep ne tolère pas un lot dépareillé.",
      );
    }
    publies.push(nom);
  }
  dire(`✓ publication — ${publies.length} paquets en ${VERSION}`);

  // ── Attendre que le registre SERVE ce qu'il vient d'accepter ─────────────
  // `npm publish` rend 0 dès l'ACCEPTATION ; la mise à disposition suit, en
  // quelques secondes à quelques minutes, INDÉPENDAMMENT par paquet. Tout ce
  // qui installe derrière — ici les jobs `vitrine` et `image` — échoue alors
  // sur un paquet au hasard, avec un message qui accuse la dépendance :
  // `ERESOLVE … nodefony@undefined`, `ETARGET … No matching version found for
  // @nodefony/drizzle`. Vécu sur la `10.0.0-alpha.4` : les deux jobs sont
  // tombés à quarante secondes d'intervalle, sur deux paquets DIFFÉRENTS,
  // alors que le lot était complet et correct — j'ai moi-même lu « absent »
  // sur `nodefony` deux minutes avant de le voir apparaître.
  //
  // On n'ÉCHOUE jamais ici : les paquets sont en ligne, irréversiblement.
  // Un rouge à ce stade ferait croire à une publication ratée. On attend, on
  // DIT ce qui manque, et si l'attente expire on avertit — la suite décidera.
  etape = "propagation";
  {
    const PAS_MS = 5_000;
    const LIMITE_MS = 300_000;
    const debut = Date.now();
    let restants = publies;
    while (restants.length > 0 && Date.now() - debut < LIMITE_MS) {
      const vues = {};
      for (const nom of restants) {
        // `--prefer-online` : sans lui, npm répond depuis son cache local et
        // l'attente ne mesurerait que sa propre mémoire.
        const r = npm(["view", nom, "versions", "--json", "--prefer-online"]);
        vues[nom] = r.status === 0 ? lireVueNpm(r.stdout) : null;
      }
      restants = paquetsNonServis(VERSION, vues);
      if (restants.length === 0) break;
      dire(
        `  ⏳ registre — ${restants.length} paquet(s) pas encore servis : ${restants.join(", ")}`,
      );
      // Sommeil SYNCHRONE : tout ce script l'est (`spawnSync`), et une attente
      // active brûlerait un cœur pour rien. `Atomics.wait` sur un tableau que
      // personne ne réveille rend la main au bout du délai, sans consommer.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, PAS_MS);
    }
    const ecoule = Math.round((Date.now() - debut) / 1000);
    if (restants.length === 0) {
      dire(
        `✓ registre — les ${publies.length} paquets sont servis (${ecoule}s)`,
      );
    } else {
      alerter(
        `le registre ne sert pas encore ${restants.length} paquet(s) après ${ecoule}s :\n` +
          `    ${restants.join(", ")}\n` +
          "  Les paquets SONT publiés — rien à reprendre côté npm. Ce qui installe\n" +
          "  depuis le registre dans les minutes qui suivent peut encore échouer sur\n" +
          "  `ERESOLVE`/`ETARGET` : relancer ces étapes plus tard, sans rien republier.",
      );
    }
  }

  // ── `latest` resté en arrière ────────────────────────────────────────────
  // npm pose `latest` à la PREMIÈRE publication d'un paquet, quel que soit
  // `--tag` — et ne le déplace plus ensuite. Un paquet né en préversion garde
  // donc `latest` sur sa toute première alpha : `npm i <paquet>`, sans nommer
  // de canal, sert le défaut que cette publication vient de corriger. Constaté
  // sur les treize paquets scopés de la `10.0.0-alpha.2`.
  //
  // On le CONSTATE ici, à chaud, pendant que l'opérateur regarde — plus tard,
  // personne ne va lire des dist-tags.
  etape = "dist-tags";
  const etats = [];
  for (const nom of publies) {
    const r = npm(["view", nom, "dist-tags", "--json"]);
    if (r.status !== 0) continue;
    // `lireDistTags` déplie l'enveloppe de npm : lire `.latest` sur la sortie
    // brute rendait `undefined`, et ce constat ne se déclenchait jamais.
    const distTags = lireDistTags(r.stdout);
    // Un paquet illisible ne doit pas faire tomber le bilan.
    if (!distTags) continue;
    etats.push({
      nom,
      latest: distTags.latest ?? null,
      distTags,
      publiee: VERSION,
    });
  }
  const aRecaler = latestsRestesEnArriere(etats, (v) => v.includes("-"));
  if (aRecaler.length) {
    alerter(
      `${aRecaler.length} paquet(s) servent encore une préversion PÉRIMÉE sous « latest » :\n` +
        aRecaler
          .map((r) => `    ${r.nom} : latest=${r.de} (publié ${r.vers})`)
          .join("\n") +
        "\n  `npm i <paquet>` sans canal sert donc l'ancienne. Recaler, depuis le poste\n" +
        "  (le trusted publishing ne couvre que `publish`) :\n" +
        aRecaler
          .map((r) => `    npm dist-tag add ${r.nom}@${r.vers} latest`)
          .join("\n"),
    );
  }
  // ── un canal de préversion laissé derrière ─────────────────────────────
  // `--tag beta` pose `beta` et laisse `alpha` où il était : `@alpha` sert
  // alors une version plus VIEILLE que `@beta` (vécu : alpha.9 sous beta.8).
  const canaux = canauxEnArriere(etats, (a, b) => semver.gt(a, b));
  if (canaux.length) {
    alerter(
      `${canaux.length} canal(aux) de préversion resté(s) DERRIÈRE un canal plus mûr :\n` +
        canaux
          .map((c) => `    ${c.nom} : ${c.tag}=${c.de} < ${c.devant}=${c.vers}`)
          .join("\n") +
        "\n  Recaler, depuis le poste : npm run release -- --dist-tags --publish",
    );
  }

  // LA BASCULE D'ACCUEIL, FAITE PLUTÔT QUE RAPPELÉE.
  //
  // C'était l'étape 6 du « RESTE À FAIRE » : trois endroits à rééditer à la
  // main. Elle a été AFFICHÉE à l'alpha.5 et oubliée — la page annonçait
  // l'alpha.4 pendant que le registre servait l'alpha.5. Un rappel imprimé en
  // fin de publication ne mord pas, et la garde préalable ne ferait que déplacer
  // la dette d'un cran : entre deux publications, la page resterait fausse.
  //
  // Le remplacement de la VERSION est mécanique, donc il se fait ici, à chaud,
  // pendant que le registre vient d'être mis à jour. Ce qui relève de la prose —
  // requalifier le `git clone`, dire ce qu'une préversion ne promet pas — reste
  // à la main, et le contrôle intégré au mode `--basculer` le REFUSE tant que ce
  // n'est pas fait : rien n'est déclaré bon sans avoir été constaté.
  etape = "bascule de l'accueil";
  {
    // `--en-cours` : sous `next` (répétition de la stable, #27), `latest` sert
    // encore la 7 ; sans lui, la page de la stable serait jugée fausse.
    const r = spawnSync(
      "node",
      ["scripts/release/accueil-gate.mjs", "--en-cours", VERSION, "--basculer"],
      { cwd: ROOT, stdio: "inherit" },
    );
    if (r.status !== 0) {
      alerter(
        "l'accueil n'est PAS d'aplomb après bascule — les écarts ci-dessus demandent une\n" +
          "  main (formulation, canal d'une commande). À solder avant de pousser le commit.",
      );
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Ce qui reste à la main — dit explicitement, jamais supposé fait
// ═══════════════════════════════════════════════════════════════════════════
dire(
  "\n── RESTE À FAIRE, DANS CET ORDRE ──\n" +
    "  1. RELIRE le brouillon de CHANGELOG.md et le réécrire pour un lecteur\n" +
    `  2. relire le diff (${aChanger.length} package.json + CHANGELOG.md)\n` +
    "  3. laisser la CHAÎNE faire les quatre gestes mécaniques — commiter, pousser,\n" +
    `     faire avancer ${BRANCHE_PUBLICATION}, et attendre le verdict de la forge :\n` +
    `       npm run release -- --version ${VERSION}` +
    `${TAG_NPM ? ` --npm-tag ${TAG_NPM}` : ""} --promouvoir\n` +
    "     Ces quatre gestes étaient dictés ici, et retapés à la main. Leur ORDRE est ce\n" +
    "     qui compte, et c'est exactement ce qu'une consigne écrite ne garantit pas : la\n" +
    "     garde `garde-main` juge la CI du commit TAGUÉ, si bien qu'attendre le vert\n" +
    "     AVANT d'estampiller est une attente sur un commit qui ne sera jamais publié.\n" +
    "     Le mode s'arrête juste avant le tag et rend la commande exacte.\n" +
    "  4. poser le tag — c'est LUI qui déclenche la publication, et il reste à l'auteur :\n" +
    "     le dernier point où l'on relit ce qui sortira sous son nom. La commande exacte,\n" +
    "     avec le sha constaté, est rendue par l'étape précédente.\n" +
    "  6. RELIRE la bascule d'accueil — les VERSIONS ont été réécrites vers\n" +
    `     ${VERSION} à l'estampille, AVANT l'empaquetage : le README de chaque\n` +
    "     tarball annonce la version qu'il accompagne. Ce qui n'est PAS\n" +
    "     automatisable — de la prose à décider, à écrire AVANT d'estampiller\n" +
    "     (la garde refuse sinon) :\n" +
    "       · au cran beta   — dire ce que la préversion ne promet pas\n" +
    "       · au cran stable — `npm create nodefony@latest` en tête, et le\n" +
    "         `git clone` REQUALIFIÉ « contribuer au framework » (jamais supprimé :\n" +
    "         c'est la seule voie pour travailler sur le framework lui-même)\n" +
    "     Tant que `latest` n'est pas la version stable, toute commande annoncée\n" +
    "     NOMME son canal — une forme nue sert `nodefony@7.0.2`, une version\n" +
    "     JavaScript sans rapport avec ce que la page décrit. Le gate refuse une\n" +
    "     commande nue dans un bloc de code ; il ne peut pas écrire la phrase.\n" +
    (PUBLIER
      ? `  7. déclarer le publieur de confiance sur les ${ordre.length} paquets (npmjs.com) :\n` +
        "     même dépôt, même NOM DE FICHIER de workflow, extension comprise — tous les\n" +
        "     champs sont sensibles à la casse, et npm ne valide RIEN à l'enregistrement :\n" +
        "     une erreur ne se voit qu'à la publication suivante.\n" +
        "  8. Settings → Publishing access → exiger la 2FA et interdire les jetons.\n"
      : ""),
);
