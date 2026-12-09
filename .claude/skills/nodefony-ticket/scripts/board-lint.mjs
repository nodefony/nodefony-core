#!/usr/bin/env node
/**
 * Confronte le TABLEAU DE BORD à ses propres règles de pilotage.
 *
 * POURQUOI CE SCRIPT EXISTE
 *
 * Les règles de priorisation — tout ticket a un jalon ou le label `backlog`, tout
 * item a un ordre, l'ordre encode les dépendances, un statut « en cours » est
 * adossé à un commit — vivent en PROSE dans le SKILL.md. Une règle écrite en prose
 * n'est appliquée que si quelqu'un y pense au bon moment, et personne n'y pense en
 * relisant un tableau de soixante lignes.
 *
 * La preuve tient en deux numéros : #82 puis #187, à deux mois d'écart, ont reçu un
 * jalon sans jamais être inscrits au tableau. Aucun compteur ne les voyait, et rien
 * ne l'a dit. Le dépôt contrôlait déjà les ancres contre le code (`ticket-verify`)
 * et les estimations contre le constaté (`ticket-effort`) — mais rien ne contrôlait
 * le pilotage lui-même.
 *
 * Ce que ce script N'EST PAS : un juge de la priorisation. Il ne dit jamais qu'un
 * ticket devrait passer avant un autre — c'est un arbitrage, il n'a pas de bonne
 * réponse mécanique. Il ne rend que les incohérences à verdict BINAIRE : ce qui est
 * absent, ce qui est en double, ce qui se contredit.
 *
 * Usage :
 *   node .claude/skills/nodefony-ticket/scripts/board-lint.mjs
 *   node .claude/skills/nodefony-ticket/scripts/board-lint.mjs --json
 *   node .claude/skills/nodefony-ticket/scripts/board-lint.mjs --milestone 10.0.0
 *
 * Code de sortie : 1 s'il reste une ERREUR, 0 sinon (un avertissement ne bloque pas).
 *
 * @usage  node .claude/skills/nodefony-ticket/scripts/board-lint.mjs [--json] [--milestone <jalon>]
 * @option --json        sortie machine
 * @option --milestone   ne contrôle que ce jalon (ex. 10.0.0)
 */
import { execFileSync } from "node:child_process";
import { referencedIssues } from "./pr-complete.mjs";
import {
  checkSeverity,
  parseCvss,
  parseSeverity,
  severityFloor,
} from "./severity.mjs";

import { isPilotageCommit } from "./commit-kind.mjs";
import { guardCli } from "../../nodefony-session/scripts/cli-guard.mjs";

const OWNER = "nodefony";
const REPO = "nodefony-core";
const PROJECT = 2;
/** Le dépôt VITRINE : généré à chaque publication, jamais édité à la main. */
const VITRINE_REPO = "nodefony/nodefony";

/** Au-delà, un statut « en cours » ne s'adosse plus à rien d'observable. */
const JOURS_EN_COURS = 14;
// Tolérance du départ de frise, en jours. Assez large pour qu'un week-end ou deux
// jours d'avance ne crient pas ; assez serrée pour voir un décalage de dix jours.
const TOLERANCE_FRISE = 5;

const sh = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();

// ─────────────────────────────────────────── analyse (pure, donc éprouvable)

/**
 * Extrait les numéros de tickets d'un bloc « Dépend de » d'un corps d'issue.
 *
 * Le bloc est libre de forme (`**Dépend de** : #12, #13`, `Dépend de : rien`), et
 * c'est la seule expression des dépendances que le dépôt possède — le tableau de
 * bord n'a pas de champ pour elles.
 *
 * @param body - le corps brut de l'issue
 * @returns les numéros cités, sans doublon ; vide si le bloc dit « rien » ou manque
 */
export function parseDependsOn(body) {
  const ligne = ligneDependance(body);
  if (!ligne) return [];
  // « rien — mais à faire AVANT #175 » ne dépend de RIEN : le numéro qui suit
  // exprime la contrainte INVERSE, et le lire à l'endroit inverserait l'ordre.
  if (/^\**\s*rien\b/i.test(ligne)) return [];
  const nums = [...ligne.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
  return [...new Set(nums)];
}

/** La ligne « Dépend de », telle qu'elle est écrite — source des deux contraintes. */
function ligneDependance(body) {
  return body?.match(/\*{0,2}D[ée]pend de\*{0,2}\s*:?\s*(.+)/i)?.[1] ?? null;
}

/**
 * Lit la contrainte INVERSE — « à faire AVANT #175 » — que le tableau n'a aucun
 * champ pour exprimer, et qui est pourtant celle qui coûte le plus cher : un
 * renommage passé après une publication devient une rupture majeure.
 *
 * @param body - le corps brut de l'issue
 * @returns les numéros devant lesquels ce ticket doit passer
 */
export function parseBefore(body) {
  const ligne = ligneDependance(body);
  if (!ligne) return [];
  // Le mot « avant » ne compte que HORS des parenthèses, qui expliquent une
  // dépendance (« #1125 (premier étage avant Mailpit), #86 ») : masquées à
  // longueur égale pour TROUVER le mot, les numéros se lisent ensuite sur la
  // ligne d'origine — « AVANT la publication (#175 beta) » garde son #175.
  let masque = ligne;
  for (let avant = ""; avant !== masque;) {
    avant = masque;
    masque = masque.replace(/\([^()]*\)/g, (m) => " ".repeat(m.length));
  }
  const position = masque.search(/\bavant\b/i);
  if (position < 0) return [];
  return [
    ...new Set(
      [...ligne.slice(position).matchAll(/#(\d+)/g)].map((m) => Number(m[1])),
    ),
  ];
}

/**
 * Relève les ancres `fichier.ext:ligne` d'un corps de ticket — la forme que la
 * règle du skill interdit, et qu'aucun automate ne voyait.
 *
 * Une ligne dérive à chaque refactor honnête ; décalée mais présente, elle
 * passe encore la résolution de `ticket-verify` et a l'air d'une preuve. La
 * forme durable est `<fichier>.ts#<Symbole>`. Une URL (`exemple.org:8443`) n'a
 * pas d'extension de fichier devant ses deux-points : elle n'est pas relevée.
 *
 * @param body - le corps brut de l'issue
 * @returns les ancres trouvées, dans l'ordre, doublons compris
 */
export function parseLineAnchors(body) {
  return [
    ...String(body ?? "").matchAll(
      /[\w./@-]+\.(?:ts|tsx|mts|cts|mjs|cjs|js|jsx|json|md|ya?ml|sh|vue|css):\d+/g,
    ),
  ].map((m) => m[0]);
}

/**
 * Lit le lot `beta-N` porté par les labels d'un ticket.
 *
 * @param labels - noms des labels du ticket
 * @returns N si exactement un label `beta-N`, `null` sinon (aucun, ou plusieurs)
 */
/**
 * Label d'un ticket qui ne se vérifie que sur la version PUBLIÉE : il se range
 * toujours dans le lot SUIVANT celui qui la publie (`ATTEND-SA-PUBLICATION`).
 */
export const POST_PUBLICATION_LABEL = "post-publication";

export function lotOf(labels) {
  const lots = (labels ?? [])
    .map((l) => /^beta-(\d+)$/.exec(l)?.[1])
    .filter(Boolean)
    .map(Number);
  return lots.length === 1 ? lots[0] : null;
}

/**
 * Lot `beta-N` qu'un ordre désigne : la partie entière de l'ordre EST le lot.
 *
 * @param ordre - champ `Ordre` du tableau de bord
 * @returns le numéro du lot
 */
export function lotForOrdre(ordre) {
  return Math.floor(ordre);
}

/**
 * Décide du geste sur le label de lot d'un ticket qu'on vient d'ouvrir — la
 * même règle que `SANS-LOT` / `LOT-ORDRE`, appliquée À LA SOURCE au lieu d'être
 * constatée après coup par `ticket:lint`.
 *
 * @param entree.ordre - ordre posé, `undefined` s'il n'y en a pas
 * @param entree.labels - labels déjà posés sur le ticket
 * @param entree.milestoneEnLots - le jalon est-il découpé en lots `beta-N` ?
 * @returns `{ geste: "aucun" }`, `{ geste: "poser", label }` ou
 *   `{ geste: "signaler", lot, attendu }` (contradiction qu'on n'écrase pas)
 */
export function lotAction({ ordre, labels, milestoneEnLots }) {
  if (typeof ordre !== "number" || !milestoneEnLots) return { geste: "aucun" };
  const lot = lotOf(labels);
  const attendu = lotForOrdre(ordre);
  if (lot === null) return { geste: "poser", label: `beta-${attendu}` };
  if (lot !== attendu) return { geste: "signaler", lot, attendu };
  return { geste: "aucun" };
}

/**
 * Dit si l'item `first`, qui doit passer avant `second`, est rangé après lui —
 * règle unique des dépendances (`DEPENDANCE-INVERSEE`) et des contraintes
 * « à faire AVANT » (`CONTRAINTE-INVERSEE`).
 *
 * 🔴 DEUX ORDRES DE JALONS DIFFÉRENTS NE SE COMPARENT PAS. Le tri réel choisit
 * d'abord le JALON (cf `board-next.mjs`), l'ordre ne départage qu'à l'intérieur
 * de l'un d'eux — et E4 scope déjà ses doublons par `milestone@ordre`. Comparer
 * les nombres bruts a fait crier ce contrôle à tort dès qu'un ticket a changé de
 * jalon : #255, monté de la beta à l'alpha, y gagnait un ordre plus grand que sa
 * cible restée en beta ; #685, rangé au 11.0.0 à l'ordre 2, « précédait » son
 * socle #683 de la beta. Un contrôle qui crie faux s'apprend à être ignoré.
 *
 * @param first - item `{ milestone, echeance, ordre }` qui doit passer d'abord
 * @param second - item qui doit passer ensuite
 * @returns `"jalon"` si le jalon de `first` est livré après celui de `second`,
 *   `"ordre"` si, dans le même jalon, `first` est rangé après, sinon `null` —
 *   y compris entre jalons dont une échéance manque : se TAIRE plutôt que deviner
 */
export function precedenceBroken(first, second) {
  if ((first.milestone ?? null) !== (second.milestone ?? null)) {
    const a = first.echeance ? Date.parse(first.echeance) : null;
    const b = second.echeance ? Date.parse(second.echeance) : null;
    return a === null || b === null || a <= b ? null : "jalon";
  }
  return first.ordre <= second.ordre ? null : "ordre";
}

/**
 * Confronte l'état du tableau de bord aux règles de pilotage du dépôt.
 *
 * Chaque contrôle a un verdict binaire et une preuve : aucun n'exige de jugement,
 * c'est ce qui autorise un automate à les rendre tous.
 *
 * @param entree.items - items du tableau, `{ n, title, state, milestone, ordre, jours, prio, status, parent, type }` ;
 *   les items FERMÉS n'y servent qu'aux contrôles `FERME-PAS-DONE` et `FERME-APRES-OUVERT`, tous les autres ne voient que les ouverts
 * @param entree.issues - issues OUVERTES du dépôt, `{ n, title, milestone, labels, dependsOn }`
 * @param entree.commits - par numéro de ticket, les commits qui le citent `{ sha, date, subject }`
 * @param entree.publies - numéros N des `10.x.y-beta.N` déjà étiquetées (tags git), injectés
 * @param entree.now - instant de référence, injecté pour que le test ne dépende pas du calendrier
 * @returns les constats, erreurs d'abord, chacun avec son code, son ticket et son geste
 */
export function lintBoard({
  items: tous,
  issues,
  commits = {},
  vitrine = [],
  alertes = [],
  publies = [],
  prCards = [],
  openPrs = [],
  now = new Date(),
}) {
  const findings = [];
  const add = (severity, code, n, message, unlock) =>
    findings.push({ severity, code, n, message, unlock });

  // E0 — un ticket FERMÉ dont le statut n'est pas « Done » se lit « encore
  // ouvert » sur le tableau. Vécu : #797 et #801, fermés vers `release/*`, passés
  // « Done » par l'automatisme « Item closed », puis REMIS « In Progress » par
  // « Pull request linked to issue » au clic « Development » fait après la
  // clôture — l'auteur les a crus ouverts. Deux automatismes se contredisent :
  // le contrôle ne fait confiance à aucun.
  const items = [];
  for (const item of tous) {
    if (item.state !== "CLOSED") {
      // Le symétrique : OUVERT mais « Done » se lit « livré », et un lot
      // passerait pour soldé avec lui dedans (revue #796, B5).
      if (item.status === "Done") {
        add(
          "erreur",
          "OUVERT-DONE",
          item.n,
          "ouvert mais « Done » au tableau — se lit « livré »",
          `fermer avec son compte rendu : node .claude/skills/nodefony-ticket/scripts/ticket-close.mjs ${item.n} — sinon le remettre « In Progress »`,
        );
      }
      items.push(item);
      continue;
    }
    if (item.status === "Done") continue;
    add(
      "erreur",
      "FERME-PAS-DONE",
      item.n,
      `fermé mais « ${item.status ?? "sans statut"} » au tableau — se lit « encore ouvert »`,
      `node .claude/skills/nodefony-ticket/scripts/ticket-close.mjs ${item.n} --done`,
    );
  }

  // E0bis — un ticket FERMÉ rangé APRÈS un ouvert de sa grappe (même parent,
  // même jalon : l'ordre ne se compare qu'à l'intérieur d'un jalon). Une grappe
  // se lit de haut en bas — ce qui est fait, puis ce qui reste — et un fermé
  // intercalé coupe le reste-à-faire en deux. Vécu : #87 et #1092, fermés,
  // rangés entre les ouverts de l'Epic #83 ; l'auteur l'a vu, aucun contrôle.
  const premierOuvert = new Map();
  for (const item of items) {
    if (item.parent == null || typeof item.ordre !== "number") continue;
    const cle = `${item.parent}@${item.milestone ?? "-"}`;
    const tete = premierOuvert.get(cle);
    if (tete === undefined || item.ordre < tete.ordre)
      premierOuvert.set(cle, item);
  }
  for (const item of tous) {
    if (item.state !== "CLOSED" || item.parent == null) continue;
    if (typeof item.ordre !== "number") continue;
    const tete = premierOuvert.get(`${item.parent}@${item.milestone ?? "-"}`);
    if (tete === undefined || item.ordre < tete.ordre) continue;
    add(
      "avertissement",
      "FERME-APRES-OUVERT",
      item.n,
      `fermé mais rangé à l'ordre ${item.ordre}, après #${tete.n} encore ouvert (${tete.ordre}) dans la grappe de #${item.parent} — les fermés vont en tête`,
      `node .claude/skills/nodefony-ticket/scripts/ticket-reorder.mjs ${item.n}=<ordre inférieur à ${tete.ordre}>`,
    );
  }
  const parItem = new Map(items.map((i) => [i.n, i]));

  // E1 — un jalon promet une date ; hors tableau, personne ne voit la promesse.
  for (const issue of issues) {
    if (!issue.milestone) continue;
    if (parItem.has(issue.n)) continue;
    add(
      "erreur",
      "HORS-TABLEAU",
      issue.n,
      `jalon « ${issue.milestone} » mais absent du tableau de bord — invisible de tout compteur d'avancement`,
      `gh project item-add ${PROJECT} --owner ${OWNER} --url https://github.com/${OWNER}/${REPO}/issues/${issue.n}`,
    );
  }

  // E2 — ni jalon ni backlog : le ticket n'est ni promis ni assumé comme sans date.
  for (const issue of issues) {
    if (issue.milestone) continue;
    if (issue.labels?.includes("backlog")) continue;
    add(
      "erreur",
      "NI-JALON-NI-BACKLOG",
      issue.n,
      "sans jalon et sans label « backlog » — ne promet rien et n'assume pas de ne rien promettre",
      `gh issue edit ${issue.n} --add-label backlog`,
    );
  }

  // E2bis — un label qui PORTE LE NOM d'un jalon confond deux instruments : le
  // jalon promet une date, le label ne promet rien. Le double ne suit pas quand
  // on déplace le jalon, et il finit par le contredire — mesuré : quinze tickets
  // ouverts affichaient une version que leur jalon démentait.
  // Borne ASSUMÉE : les noms de jalons se dérivent des issues ouvertes, donc un
  // jalon que plus aucun ticket ouvert ne porte n'est pas vu. Ne pas l'injecter
  // en paramètre — la liste des jalons serait une seconde source à tenir.
  const jalons = new Set(issues.map((i) => i.milestone).filter(Boolean));
  for (const issue of issues) {
    for (const label of issue.labels ?? []) {
      if (!jalons.has(label)) continue;
      add(
        "erreur",
        "LABEL-DOUBLE-JALON",
        issue.n,
        `le label « ${label} » porte le nom d'un jalon — un jalon promet une DATE, un label groupe un LOT ; le double se périme dès qu'on déplace le jalon`,
        `gh issue edit ${issue.n} --remove-label "${label}"`,
      );
    }
  }

  // A — un ticket ouvert dans le dépôt VITRINE n'entre dans aucun compteur d'ici.
  // Ce dépôt est GÉNÉRÉ à chaque publication : on n'y travaille pas, donc tout
  // ticket qui y reste ouvert décrit un défaut du GABARIT, qui se corrige ici.
  // Vécu : #152 y a survécu onze jours à sa propre correction — poussée le jour
  // même, deux heures après son ouverture — sur le dépôt le plus visible de
  // l'organisation. Rien ne le regardait : ni jalon, ni ordre, ni empreinte.
  // P — le tableau ne porte que des TICKETS (#1183). Une PR y entrait comme une
  // seconde carte que rien n'entretient — ni l'empreinte ni ce contrôle ne
  // lisent son statut — : #1181 restait « Todo » à côté de son ticket #1176
  // « In Progress », et le tableau se contredisait. La PR se lit sur la carte
  // de son ticket (« Linked pull requests »).
  for (const n of prCards) {
    add(
      "erreur",
      "PR-AU-TABLEAU",
      n,
      "PR avec sa PROPRE carte au tableau — personne n'en tient le statut, elle contredit celle de son ticket",
      `node .claude/skills/nodefony-ticket/scripts/pr-complete.mjs ${n} — la retire, et la PR reste visible sur la carte de son ticket`,
    );
  }
  // P bis — une PR vers la branche de travail qui ne cite AUCUN ticket est un
  // travail que le tableau ne voit pas. Vécu : #1180 (un test instable corrigé
  // à chaud) et #1177, invisibles. Un correctif fait à chaud prend un ticket de
  // TRACE (SKILL.md §6) ; seul un automate le rappelle au bon moment.
  for (const pr of openPrs) {
    if (pr.bot || pr.issues.length > 0) continue;
    add(
      "erreur",
      "PR-SANS-TICKET",
      pr.number,
      `PR ouverte « ${pr.title} » sans ticket (ni \`Closes #N\`/\`Refs #N\` au corps, ni numéro en tête de branche) — invisible au tableau`,
      `ouvrir son ticket (de trace pour un correctif à chaud) : npm run ticket:open -- … ; puis \`Closes #N\` au corps de la PR #${pr.number}`,
    );
  }

  for (const t of vitrine) {
    add(
      "avertissement",
      "VITRINE-OUVERTE",
      t.n,
      `ticket ouvert dans ${VITRINE_REPO} — « ${t.title} » : ce dépôt est généré, le défaut se corrige ICI, et rien ne suit ses tickets`,
      `gh issue view ${t.n} --repo ${VITRINE_REPO}`,
    );
  }

  // B — une alerte d'analyse de code OUVERTE, là où l'on regarde déjà.
  //
  // #385 a instruit dix alertes et s'est fermé sur un critère chiffré — « le
  // compte d'alertes ouvertes rend 0 ». Il était vrai ce jour-là, et a cessé de
  // l'être sept jours plus tard : la même règle est remontée sur un site NOUVEAU,
  // né après la clôture. Le verdict avait été posé site par site, à la main —
  // donc tout code neuf rouvre une alerte, et rien ne le disait : le compte
  // n'était lu par AUCUN contrôle. Celle-là a été repérée à l'œil.
  //
  // Avertissement et non erreur : une alerte est un FAIT à instruire, pas une
  // faute de pilotage. Ce qui serait fautif, c'est de ne pas la voir.
  for (const a of alertes) {
    add(
      "avertissement",
      "ALERTE-CODE",
      null,
      `alerte ${a.n} — ${a.rule} à ${a.path}:${a.line} : à corriger, ou à écarter AVEC son motif`,
      `gh api repos/${OWNER}/${REPO}/code-scanning/alerts/${a.n} --method PATCH -f state=dismissed -f dismissed_reason=... -f dismissed_comment=...`,
    );
  }

  // E3 — un item sans ordre tombe en fin de tri, et n'est jamais proposé.
  for (const item of items) {
    if (typeof item.ordre === "number") continue;
    add(
      "erreur",
      "SANS-ORDRE",
      item.n,
      "aucun ordre au tableau — tombe en fin de tri, donc n'est jamais proposé",
      "poser le champ Ordre (il encode les dépendances, pas une préférence)",
    );
  }

  // E4 — deux items au même rang : l'ordre a cessé de trancher.
  const parOrdre = new Map();
  for (const item of items) {
    if (typeof item.ordre !== "number") continue;
    const cle = `${item.milestone ?? "-"}@${item.ordre}`;
    parOrdre.set(cle, [...(parOrdre.get(cle) ?? []), item.n]);
  }
  for (const [cle, ns] of parOrdre) {
    if (ns.length < 2) continue;
    const [ms, ordre] = cle.split("@");
    add(
      "erreur",
      "ORDRE-DOUBLON",
      ns[0],
      `ordre ${ordre} partagé avec ${ns
        .slice(1)
        .map((n) => `#${n}`)
        .join(", ")} dans « ${ms} » — l'ordre ne tranche plus`,
      "donner un rang distinct à chacun",
    );
  }

  // E4bis — l'ordre et le lot sont DEUX champs pour une même décision : la partie
  // entière de l'ordre EST le numéro du lot `beta-N`. Rien ne les liait, si bien
  // qu'un ticket remonté en tête (ordre 1.x) gardait son ancien lot `beta-5` —
  // proposé en premier par `board-next`, publié en dernier par le label. Vécu :
  // #507 remonté à 1.015 sous `beta-5`, #508 à 1.01 sous `beta-2`, et #509 resté
  // `beta-1` après la publication de la beta.1.
  const lotDe = (issue) => lotOf(issue.labels);
  const publiesSet = new Set(publies);
  // La beta qui part ensuite : celle qui suit la dernière publiée.
  const prochaineBeta = publies.length ? Math.max(...publies) + 1 : 1;
  const jalonsEnLots = new Set(
    issues.filter((i) => lotDe(i) !== null).map((i) => i.milestone),
  );
  for (const issue of issues) {
    const moi = parItem.get(issue.n);
    const lot = lotDe(issue);
    if (lot !== null && publiesSet.has(lot)) {
      add(
        "erreur",
        "LOT-PUBLIE",
        issue.n,
        `label « beta-${lot} » alors que la beta.${lot} est déjà publiée — le lot ne peut plus rien livrer`,
        `gh issue edit ${issue.n} --remove-label beta-${lot} --add-label beta-<N suivant>  (et l'ordre N.xx qui va avec)`,
      );
    }
    // Un ticket qui ne se VÉRIFIE que sur la version publiée (banc qui installe
    // depuis npm, application générée) attend la PROCHAINE beta : il ne peut pas
    // appartenir au lot qui la publie — la beta.N attend que son lot se vide, le
    // ticket attend la beta.N. Interblocage, qui se rejoue à chaque reprise.
    // Vécu plusieurs fois (#655). Rangé un lot plus loin, il est pris juste après.
    // Le label dit une ATTENTE, pas une nature : la beta attendue publiée, il se
    // RETIRE. Sinon, ce lot-là devient à son tour celui de la prochaine beta et
    // la règle le repousserait encore — vécu à la beta.5 sur #655 lui-même.
    if (
      lot !== null &&
      lot === prochaineBeta &&
      (issue.labels ?? []).includes(POST_PUBLICATION_LABEL)
    ) {
      add(
        "erreur",
        "ATTEND-SA-PUBLICATION",
        issue.n,
        `label « ${POST_PUBLICATION_LABEL} » dans le lot beta-${lot} — il attend la beta.${lot} publiée, que ce même lot empêche de partir`,
        `la version attendue est DÉJÀ publiée → gh issue edit ${issue.n} --remove-label ${POST_PUBLICATION_LABEL} ; sinon → gh issue edit ${issue.n} --remove-label beta-${lot} --add-label beta-${lot + 1}  (et l'ordre ${lot + 1}.xx qui va avec)`,
      );
    }
    if (!moi || typeof moi.ordre !== "number") continue;
    if (lot === null) {
      if (!jalonsEnLots.has(issue.milestone)) continue;
      add(
        "erreur",
        "SANS-LOT",
        issue.n,
        `ordre ${moi.ordre} dans « ${issue.milestone} », découpé en lots, mais aucun label beta-N — ne part avec aucune publication`,
        `gh issue edit ${issue.n} --add-label beta-${lotForOrdre(moi.ordre)}`,
      );
    } else if (lotForOrdre(moi.ordre) !== lot) {
      add(
        "erreur",
        "LOT-ORDRE",
        issue.n,
        `ordre ${moi.ordre} mais label « beta-${lot} » — la partie entière de l'ordre est le lot : proposé au rang ${Math.floor(moi.ordre)}, publié avec la beta.${lot}`,
        `aligner l'un sur l'autre : ordre ${lot}.xx, ou label beta-${Math.floor(moi.ordre)}`,
      );
    }
  }

  // E5 — une dépendance placée APRÈS son dépendant est un ordre qui ment.
  for (const issue of issues) {
    const moi = parItem.get(issue.n);
    if (!moi || typeof moi.ordre !== "number") continue;
    for (const dep of issue.dependsOn ?? []) {
      const amont = parItem.get(dep);
      if (!amont || typeof amont.ordre !== "number") continue;
      const inversion = precedenceBroken(amont, moi);
      if (inversion === "jalon") {
        add(
          "erreur",
          "DEPENDANCE-INVERSEE",
          issue.n,
          `dépend de #${dep}, dont le jalon « ${amont.milestone} » est livré APRÈS « ${moi.milestone} » — le travail partirait sans son socle`,
          `déplacer #${dep} dans « ${moi.milestone} » ou plus tôt`,
        );
      } else if (inversion === "ordre") {
        add(
          "erreur",
          "DEPENDANCE-INVERSEE",
          issue.n,
          `dépend de #${dep}, placé APRÈS lui (ordre ${moi.ordre} < ${amont.ordre}) — le tri proposera le travail avant son socle`,
          `remonter #${dep} avant l'ordre ${moi.ordre}`,
        );
      }
    }
  }

  // E5bis — une contrainte « à faire AVANT #N » se vérifie comme une dépendance.
  for (const issue of issues) {
    const moi = parItem.get(issue.n);
    if (!moi || typeof moi.ordre !== "number") continue;
    for (const cible of issue.before ?? []) {
      const aval = parItem.get(cible);
      if (!aval || typeof aval.ordre !== "number") continue;
      const inversion = precedenceBroken(moi, aval);
      if (inversion === "jalon") {
        add(
          "erreur",
          "CONTRAINTE-INVERSEE",
          issue.n,
          `doit passer AVANT #${cible}, mais son jalon « ${moi.milestone} » est livré APRÈS « ${aval.milestone} »`,
          `déplacer #${issue.n} dans « ${aval.milestone} » ou plus tôt`,
        );
      } else if (inversion === "ordre") {
        add(
          "erreur",
          "CONTRAINTE-INVERSEE",
          issue.n,
          `doit passer AVANT #${cible}, mais est rangé après dans le même jalon (ordre ${moi.ordre} > ${aval.ordre})`,
          `remonter #${issue.n} avant l'ordre ${aval.ordre}`,
        );
      }
    }
  }

  // E6 — un statut monte tout seul et ne redescend jamais : il ment par défaut.
  const limite = now.getTime() - JOURS_EN_COURS * 86400000;
  for (const item of items) {
    if (item.status !== "In Progress") continue;
    const vivants = (commits[item.n] ?? []).filter(
      (c) => !isPilotageCommit(c.subject) && Date.parse(c.date) >= limite,
    );
    if (vivants.length) continue;
    add(
      "erreur",
      "STATUT-MENTEUR",
      item.n,
      `« En cours » sans aucun commit de travail depuis ${JOURS_EN_COURS} jours — un statut qui ment est pire qu'un statut absent`,
      "le remettre à Todo",
    );
  }

  // E7 — une frise posée À LA MAIN ne repart jamais toute seule. Elle se périme
  // dans les DEUX sens : un départ resté dans le passé (le travail a glissé) comme
  // un départ jamais atteint dans le futur (posé « pour demain » lors d'une passe
  // antérieure). Vécu : la frise démarrait au 21 septembre, un 11 septembre — « on
  // comprend plus rien ». Un SEUL constat, porté par le ticket le plus ancien : 57
  // avertissements pour une seule cause apprendraient à passer outre.
  const jourDe = (iso) => Date.parse(`${iso}T00:00:00Z`);
  const aujourdhui = jourDe(new Date(now).toISOString().slice(0, 10));
  const dates = items
    .filter((i) => i.debut)
    .map((i) => ({ n: i.n, d: i.debut }));
  if (dates.length) {
    const depart = dates.reduce((a, b) => (jourDe(b.d) < jourDe(a.d) ? b : a));
    const ecart = Math.round((jourDe(depart.d) - aujourdhui) / 86400000);
    if (Math.abs(ecart) > TOLERANCE_FRISE)
      add(
        "erreur",
        "FRISE-DECALEE",
        depart.n,
        `la frise démarre le ${depart.d}, ${
          ecart > 0 ? `dans ${ecart} jours` : `il y a ${-ecart} jours`
        } — une frise décalée ne se lit plus, et rien ne la fait repartir`,
        "reposer Début/Cible depuis aujourd'hui, dans l'Ordre (un jour ouvré par ticket)",
      );
  }

  // E8 — une cible antérieure à son départ : la ligne du ticket part à l'envers.
  for (const item of items) {
    if (!item.debut || !item.cible) continue;
    if (jourDe(item.cible) >= jourDe(item.debut)) continue;
    add(
      "erreur",
      "CIBLE-AVANT-DEBUT",
      item.n,
      `Cible ${item.cible} antérieure à Début ${item.debut} — la barre part à l'envers`,
      "corriger l'une des deux dates",
    );
  }

  // A6 — la frise et l'estimation sont posées SÉPARÉMENT, et rien ne les
  // rapproche : un ticket estimé 6,5 jours portait une fenêtre d'UN jour, et le
  // tableau affichait les deux côte à côte sans rien dire (mesuré : 13 items sur
  // 86 datés et estimés). Un plan qui s'accorde moins de temps qu'il n'en a
  // estimé ne tient pas — c'est l'un des deux chiffres qui est faux.
  // UN seul constat, porté par le plus gros écart : même raison qu'en E7.
  const trop = items
    .filter((i) => i.debut && i.cible && typeof i.jours === "number")
    .map((i) => ({
      item: i,
      // Fenêtre CALENDAIRE, bornes incluses : un ticket qui commence et finit le
      // même jour dispose d'un jour, pas de zéro.
      fenetre: (jourDe(i.cible) - jourDe(i.debut)) / 86400000 + 1,
    }))
    .filter(({ item, fenetre }) => fenetre < item.jours)
    .sort((a, b) => b.item.jours - b.fenetre - (a.item.jours - a.fenetre));
  if (trop.length) {
    const { item, fenetre } = trop[0];
    add(
      "avertissement",
      "FRISE-TROP-COURTE",
      item.n,
      `${item.jours} j estimés pour une fenêtre de ${fenetre} j (${item.debut} → ${item.cible})` +
        (trop.length > 1
          ? ` — et ${trop.length - 1} autre(s) ticket(s) dans le même cas`
          : "") +
        " : l'un des deux chiffres est faux",
      "élargir la Cible, ou corriger l'estimation",
    );
  }

  // A5 — une frise À TROUS ne se lit pas davantage. Ne mord QUE dans un jalon déjà
  // daté : un jalon sans aucune date n'est pas en retard, il n'est pas encore planifié.
  const parJalon = new Map();
  for (const item of items) {
    const cle = item.milestone ?? "(sans jalon)";
    parJalon.set(cle, [...(parJalon.get(cle) ?? []), item]);
  }
  for (const [jalon, lot] of parJalon) {
    const datés = lot.filter((i) => i.debut);
    if (!datés.length) continue;
    const nus = lot.filter((i) => !i.debut);
    if (!nus.length) continue;
    add(
      "avertissement",
      "FRISE-A-TROUS",
      nus[0].n,
      `« ${jalon} » : ${nus.length} ticket(s) sans date alors que ${datés.length} en portent — ${nus
        .slice(0, 6)
        .map((i) => `#${i.n}`)
        .join(", ")}${nus.length > 6 ? "…" : ""}`,
      "dater tout le jalon, ou aucun",
    );
  }

  // A1/A2 — un item sans estimation ni priorité ne se trie pas, donc ne se prend pas.
  for (const item of items) {
    if (typeof item.jours !== "number")
      add(
        "avertissement",
        "SANS-JOURS",
        item.n,
        "aucune estimation — ne peut être ni trié ni arbitré",
        "poser le champ Jours",
      );
    if (!item.prio)
      add(
        "avertissement",
        "SANS-PRIORITE",
        item.n,
        "aucune priorité",
        "poser le champ Priorité",
      );
  }

  // A3 — le parent porte la SOMME de ses enfants ; sinon on compte deux fois.
  const enfants = new Map();
  for (const item of items) {
    if (!item.parent) continue;
    enfants.set(item.parent, [...(enfants.get(item.parent) ?? []), item]);
  }
  for (const [parent, fratrie] of enfants) {
    const p = parItem.get(parent);
    if (!p || typeof p.jours !== "number") continue;
    const somme = fratrie.reduce((t, e) => t + (e.jours ?? 0), 0);
    if (Math.abs(somme - p.jours) < 0.01) continue;
    add(
      "avertissement",
      "PARENT-SOMME",
      parent,
      `Jours = ${p.jours} alors que ses ${fratrie.length} enfants OUVERTS totalisent ${somme} — le parent ne porte aucun travail propre`,
      `poser Jours = ${somme} (ou vérifier les enfants fermés)`,
    );
  }

  // E6 — un parent resté dans un lot `beta-N` dont aucun enfant OUVERT ne fait
  // plus partie. Le lot est soldé POUR LUI : son travail restant vit dans un
  // autre lot ou un autre jalon. Laissé là, il garde le lot ouvert — et la règle
  // de départ d'une beta est « `--label beta-N --state open` vide ». Vécu :
  // #268, seize enfants beta-3 fermés, trois restants en 10.1.0, le parent
  // toujours `beta-3` dans le jalon de la beta.
  const parIssue = new Map(issues.map((i) => [i.n, i]));
  for (const [parent, fratrie] of enfants) {
    const p = parIssue.get(parent);
    const lot = p ? lotDe(p) : null;
    if (lot === null) continue;
    const ailleurs = fratrie.map((e) => parIssue.get(e.n) ?? e);
    if (ailleurs.some((e) => lotOf(e.labels) === lot)) continue;
    const destinations = [
      ...new Set(
        ailleurs.map(
          (e) =>
            `${e.milestone ?? "sans jalon"}${lotOf(e.labels) === null ? "" : ` / beta-${lotOf(e.labels)}`}`,
        ),
      ),
    ];
    const jalons = [...new Set(ailleurs.map((e) => e.milestone))];
    const lots = [...new Set(ailleurs.map((e) => lotOf(e.labels)))];
    const geste =
      jalons.length === 1 && lots.length === 1
        ? `gh issue edit ${parent} --remove-label beta-${lot}` +
          (jalons[0] && jalons[0] !== p.milestone
            ? ` --milestone "${jalons[0]}"`
            : "") +
          (lots[0] === null ? "" : ` --add-label beta-${lots[0]}`) +
          " — puis reposer son Ordre dans l'échelle de ce jalon"
        : `ses enfants ouverts sont répartis (${destinations.join(" · ")}) : choisir le jalon du parent, retirer beta-${lot}`;
    add(
      "erreur",
      "PARENT-LOT-SOLDE",
      parent,
      `label « beta-${lot} » mais aucun de ses ${fratrie.length} enfant(s) ouvert(s) n'est dans ce lot (${destinations.join(" · ")}) — il retient la beta.${lot} sans rien lui livrer`,
      geste,
    );
  }

  // A5 — un parent se déclare `Epic`. Le type est ce que GitHub AFFICHE partout
  // (liste, tableau, recherche `type:Epic`) : un parent sans lui ressemble à un
  // ticket de travail, et on le prend — alors qu'il n'en porte aucun. `type`
  // absent (`undefined`) = non lu : on se tait plutôt que de crier faux.
  for (const parent of enfants.keys()) {
    const p = parItem.get(parent);
    if (!p || p.type === undefined || p.type === "Epic") continue;
    add(
      "avertissement",
      "PARENT-SANS-EPIC",
      parent,
      `a ${enfants.get(parent).length} sous-ticket(s) ouvert(s) mais son type est ${p.type ? `« ${p.type} »` : "vide"} — un parent se déclare Epic`,
      `gh issue edit ${parent} --repo ${OWNER}/${REPO} --type Epic`,
    );
  }

  // A6 — le type est OBLIGATOIRE. Sans lui, un ticket échappe à tout tri par
  // nature (`type:Bug`, la vue du tableau) : un défaut se range parmi les
  // évolutions et attend leur tour. `undefined` = type non lu : on se tait.
  for (const it of items) {
    if (it.type !== null) continue;
    add(
      "erreur",
      "SANS-TYPE",
      it.n,
      "aucun type (Task, Bug, Feature, POC, Epic) — le type est obligatoire",
      `gh issue edit ${it.n} --repo ${OWNER}/${REPO} --type <Task|Bug|Feature|POC|Epic> — règle : feat → Feature, fix → Bug, autre → Task, parent → Epic`,
    );
  }

  // A7 — un DÉFAUT porte sa gravité : la classe de l'IEEE 1044 dans la colonne
  // « Gravité » du tableau, qui en est la SOURCE (`severity.mjs`). Sans elle,
  // la priorité se décide à l'impression : vécu sur #739, un arrêt du serveur à
  // la portée d'une URL, classé sans que rien ne dise ce qu'il cassait. UN
  // constat agrégé : les défauts d'avant la règle n'en portent pas, et onze
  // avertissements à chaque reprise apprendraient à passer outre.
  // `gravite === undefined` = colonne non lue : on se tait.
  const sansGravite = items
    .filter((it) => it.type === "Bug" && it.gravite === null)
    .map((it) => it.n)
    .sort((x, y) => x - y);
  if (sansGravite.length > 0) {
    const issueDe = new Map(issues.map((i) => [i.n, i]));
    // Un défaut né du formulaire GitHub porte déjà sa classe au corps : le
    // geste se donne alors tout fait.
    const exemple = sansGravite
      .map((n) => ({ n, lue: checkSeverity(issueDe.get(n)?.severity) }))
      .find((x) => x.lue.ok);
    add(
      "avertissement",
      "BUG-SANS-GRAVITE",
      sansGravite[0],
      `${sansGravite.length} défaut(s) ouvert(s) sans colonne « Gravité » — ${sansGravite
        .slice(0, 8)
        .map((n) => `#${n}`)
        .join(", ")}${sansGravite.length > 8 ? ", …" : ""}`,
      exemple
        ? `node .claude/skills/nodefony-ticket/scripts/ticket-severity.mjs ${exemple.n} "${exemple.lue.cls} — ${exemple.lue.motif}"  (classe lue au corps) — references/gravite.md`
        : 'node .claude/skills/nodefony-ticket/scripts/ticket-severity.mjs <N> "<Blocking|Critical|Major|Minor|Inconsequential> — motif" [--cvss CVSS:3.1/…] — references/gravite.md',
    );
  }
  // A8 — une priorité SOUS le plancher qu'imposent la classe et, pour une
  // faille, le score CVSS : un Blocking en P3 attend son tour derrière des
  // évolutions. On peut monter au-dessus, jamais descendre.
  const cvssDe = new Map(issues.map((i) => [i.n, i.cvss ?? null]));
  for (const it of items) {
    if (typeof it.gravite !== "string" && !cvssDe.get(it.n)) continue;
    const plancher = severityFloor(it.gravite ?? null, cvssDe.get(it.n));
    const prio = String(it.prio ?? "").slice(0, 2);
    if (plancher === null || !/^P[0-3]$/u.test(prio)) continue;
    if (Number(prio[1]) <= Number(plancher[1])) continue;
    add(
      "avertissement",
      "PRIORITE-SOUS-GRAVITE",
      it.n,
      `priorité ${prio} sous le plancher ${plancher} qu'impose sa gravité (${it.gravite ?? "—"}${cvssDe.get(it.n) ? `, ${cvssDe.get(it.n)}` : ""})`,
      `remonter la priorité à ${plancher} au moins, ou revoir la gravité si elle est fausse`,
    );
  }

  // A4 — un P0 rangé derrière un P2 : la priorité et l'ordre se contredisent.
  const rang = { P0: 0, P1: 1, P2: 2, P3: 3 };
  const niveau = (p) => rang[String(p ?? "").slice(0, 2)] ?? 9;
  const tries = items
    .filter((i) => typeof i.ordre === "number" && i.prio)
    .sort((a, b) => a.ordre - b.ordre);
  for (let i = 0; i < tries.length; i += 1) {
    for (let j = 0; j < i; j += 1) {
      if (niveau(tries[i].prio) !== 0) continue;
      // Un P0 précédé de ses PRÉREQUIS est normal — l'ordre encode les dépendances.
      // Seule « fin de cycle » avant « bloque le reste » est une contradiction franche.
      if (niveau(tries[j].prio) !== 3) continue;
      // 🔴 …et seulement DANS UN MÊME JALON. Le jalon encode la livraison,
      // l'ordre encode les dépendances À L'INTÉRIEUR : un P0 de la beta placé
      // après un P3 de l'alpha n'est pas une contradiction, c'est le
      // fonctionnement normal — l'alpha sort d'abord, quoi qu'il arrive.
      // Sans cette borne, le contrôle criait faux à chaque fois (mesuré : trois
      // avertissements permanents sur #340, #341, #348), et un contrôle qui crie
      // faux apprend à passer outre — ce qui le rend pire qu'absent.
      if ((tries[i].milestone ?? null) !== (tries[j].milestone ?? null))
        continue;
      add(
        "avertissement",
        "PRIORITE-ORDRE",
        tries[i].n,
        `P0 placé après #${tries[j].n} (${tries[j].prio}) — « fin de cycle » avant « bloque le reste »`,
        "trancher : soit l'un remonte, soit l'autre change de priorité",
      );
      break;
    }
  }

  // A5 — ancres `fichier:ligne` dans les tickets OUVERTS. La règle du skill les
  // interdit depuis longtemps, mais rien ne la faisait mordre : chaque session
  // en payait la dérive à la main. UN constat agrégé, pas un par ticket — des
  // dizaines de lignes à chaque reprise apprendraient à passer outre. Une
  // ERREUR : en avertissement, 249 s'étaient accumulées. Et la conversion
  // datée (`ticket-anchor-migrate.mjs`) n'est sûre que près de la date
  // d'écriture — plus tard, le code a bougé et l'ancre devient « instable ».
  // Bloquer l'empreinte force à convertir pendant que c'est une commande.
  const ancrees = issues
    .map((i) => ({ n: i.n, anchors: i.lineAnchors ?? [] }))
    .filter((i) => i.anchors.length > 0)
    .sort((a, b) => b.anchors.length - a.anchors.length || a.n - b.n);
  if (ancrees.length > 0) {
    const total = ancrees.reduce((s, i) => s + i.anchors.length, 0);
    const tete = ancrees
      .slice(0, 5)
      .map((i) => `#${i.n} (${i.anchors.length})`)
      .join(", ");
    add(
      "erreur",
      "ANCRE-LIGNE",
      null,
      `${total} ancre(s) fichier:ligne dans ${ancrees.length} ticket(s) ouvert(s) — ${tete}${ancrees.length > 5 ? ", …" : ""} ; ex. ${ancrees[0].anchors[0]}`,
      `node .claude/skills/nodefony-ticket/scripts/ticket-anchor-migrate.mjs --apply ${ancrees.map((i) => i.n).join(" ")} (chaque ancre lue dans le code de SA date) ; ce qu'il laisse, et les ancres sans symbole (.md, .yml, .sh) : un titre ou un motif rg, à la main`,
    );
  }

  const poids = { erreur: 0, avertissement: 1 };
  return findings.sort(
    (a, b) => poids[a.severity] - poids[b.severity] || a.n - b.n,
  );
}

// ─────────────────────────────────────────── lecture du terrain

const QUERY_ITEMS = `
query($endCursor:String){
  organization(login:"${OWNER}"){
    projectV2(number:${PROJECT}){
      items(first:100, after:$endCursor){
        totalCount
        pageInfo{ hasNextPage endCursor }
        nodes{
          content{ __typename ... on Issue { number title state milestone{title dueOn} parent{number} issueType{name} } ... on PullRequest { number } }
          fieldValues(first:20){ nodes{
            ... on ProjectV2ItemFieldNumberValue{ number field{... on ProjectV2FieldCommon{name}} }
            ... on ProjectV2ItemFieldSingleSelectValue{ name field{... on ProjectV2FieldCommon{name}} }
            ... on ProjectV2ItemFieldDateValue{ date field{... on ProjectV2FieldCommon{name}} } } }
        }
      }
    }
  }
}`;

function readItems() {
  // `--slurp` agrège les pages en UN tableau : sans lui, `--paginate` concatène des
  // objets JSON indentés que ni `split("\n")` ni `JSON.parse` ne savent découper.
  const brut = sh("gh", [
    "api",
    "graphql",
    "--paginate",
    "--slurp",
    "-f",
    `query=${QUERY_ITEMS}`,
  ]);
  const pages = JSON.parse(brut);
  const attendu = pages[0].data.organization.projectV2.items.totalCount;
  const nodes = pages.flatMap((p) => p.data.organization.projectV2.items.nodes);
  if (nodes.length !== attendu)
    throw new Error(
      `lecture TRONQUÉE : ${nodes.length} items reçus pour ${attendu} annoncés — ` +
        "ne pas décider sur cet inventaire",
    );
  // Les cartes de PR à part : le tableau ne doit pas en porter (`PR-AU-TABLEAU`).
  const prCards = nodes
    .filter((node) => node.content?.__typename === "PullRequest")
    .map((node) => node.content.number);
  const items = nodes
    // Fermés compris : `lintBoard` les écarte lui-même après le contrôle
    // `FERME-PAS-DONE`, qui ne voit qu'eux.
    .filter((node) => node.content?.__typename === "Issue")
    .map((node) => {
      const f = Object.fromEntries(
        node.fieldValues.nodes
          .filter((v) => v.field?.name)
          .map((v) => [v.field.name, v.number ?? v.name ?? v.date]),
      );
      return {
        n: node.content.number,
        title: node.content.title,
        state: node.content.state,
        milestone: node.content.milestone?.title ?? null,
        echeance: node.content.milestone?.dueOn ?? null,
        parent: node.content.parent?.number ?? null,
        type: node.content.issueType?.name ?? null,
        ordre: typeof f.Ordre === "number" ? f.Ordre : undefined,
        jours: typeof f.Jours === "number" ? f.Jours : undefined,
        prio: f["Priorité"] ?? null,
        gravite: f["Gravité"] ?? null,
        status: f.Status ?? null,
        debut: f["Début"] ?? null,
        cible: f.Cible ?? null,
      };
    });
  return { items, prCards };
}

/**
 * Les PR OUVERTES vers la branche de travail, avec les tickets qu'elles
 * traitent — lus par la MÊME règle que `pr-complete` (`referencedIssues`).
 *
 * @returns {{ number: number, title: string, issues: number[], bot: boolean }[]}
 */
function readOpenPrs() {
  const brut = sh("gh", [
    "pr",
    "list",
    "--state",
    "open",
    "--base",
    "dev",
    "--limit",
    "200",
    "--json",
    "number,title,headRefName,body,author",
  ]);
  return JSON.parse(brut).map((pr) => ({
    number: pr.number,
    title: pr.title,
    issues: referencedIssues(pr),
    bot:
      pr.author?.is_bot === true ||
      /\[bot\]$|^app\//u.test(pr.author?.login ?? ""),
  }));
}

/**
 * Les tickets ouverts du dépôt VITRINE.
 *
 * Lecture TOLÉRANTE : ce dépôt n'est pas le sujet du contrôle, et le rendre
 * bloquant ferait échouer tout le pilotage sur une panne qui ne le concerne
 * pas. Muet ⇒ liste vide, donc aucun avertissement — jamais un faux verdict.
 */
function readVitrine() {
  try {
    const brut = sh("gh", [
      "issue",
      "list",
      "--repo",
      VITRINE_REPO,
      "--state",
      "open",
      "--limit",
      "50",
      "--json",
      "number,title",
    ]);
    return JSON.parse(brut).map((i) => ({ n: i.number, title: i.title }));
  } catch {
    return [];
  }
}

/**
 * Les alertes d'analyse de code OUVERTES du dépôt.
 *
 * Lecture TOLÉRANTE, même raison que `readVitrine` : sans analyse de code
 * configurée, sans droit de lecture sur cet onglet, ou hors ligne, la commande
 * échoue — et un pilotage qui tomberait pour ça ferait d'un contrôle utile une
 * gêne. Muet ⇒ liste vide, donc aucun avertissement, jamais un faux verdict.
 *
 * `--paginate` : le compte dépasse une page dès qu'une règle touche plusieurs
 * sites, et une page unique rendrait un inventaire tronqué qui a l'air complet.
 */
function readAlertes() {
  try {
    const brut = sh("gh", [
      "api",
      "--paginate",
      `repos/${OWNER}/${REPO}/code-scanning/alerts?state=open&per_page=100`,
      "--slurp",
    ]);
    return JSON.parse(brut)
      .flat()
      .map((a) => ({
        n: a.number,
        rule: a.rule?.id ?? "règle inconnue",
        path: a.most_recent_instance?.location?.path ?? "?",
        line: a.most_recent_instance?.location?.start_line ?? 0,
      }));
  } catch {
    return [];
  }
}

/**
 * Numéros des beta déjà publiées, lus sur les tags git `v*-beta.N` — le tag est
 * posé par la chaîne de publication, c'est le fait observable.
 */
function readPublishedBetas() {
  try {
    return sh("git", ["tag", "-l", "v*-beta.*"])
      .split("\n")
      .map((t) => /-beta\.(\d+)$/.exec(t)?.[1])
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}

function readIssues() {
  const brut = sh("gh", [
    "issue",
    "list",
    "--state",
    "open",
    "--limit",
    "400",
    "--json",
    "number,title,milestone,labels,body",
  ]);
  return JSON.parse(brut).map((i) => ({
    n: i.number,
    title: i.title,
    milestone: i.milestone?.title ?? null,
    labels: i.labels.map((l) => l.name),
    dependsOn: parseDependsOn(i.body),
    before: parseBefore(i.body),
    lineAnchors: parseLineAnchors(i.body),
    severity: parseSeverity(i.body),
    cvss: parseCvss(i.body),
  }));
}

/**
 * `true` si ce texte cite VRAIMENT le ticket `n`.
 *
 * Pure et exportée parce qu'elle porte un piège coûteux : `#9` ne doit pas
 * ramener le travail de `#95`, et la borne de mot `\b` — qui exprimerait
 * exactement cela — n'appartient PAS à la grammaire ERE de `git --grep`. Selon
 * la plateforme, elle n'y filtre rien, ou bien elle rejette tout. La règle vit
 * donc ici, en JavaScript, où elle s'éprouve.
 *
 * @param texte - sujet et corps du commit, concaténés
 * @param n - le numéro de ticket cherché
 * @returns `true` si le ticket est cité, borne de mot comprise
 */
export function citeLeTicket(texte, n) {
  return new RegExp(`#${n}(?![0-9])`).test(texte);
}

/** Les commits qui citent chaque ticket — la seule preuve qu'un travail avance. */
function readCommits(numeros) {
  const out = {};
  for (const n of numeros) {
    // ⚠️ Le filtrage FIN se fait en JavaScript, jamais dans `--grep`. La borne
    // de mot `\\b` n'appartient pas à la grammaire ERE : selon la plateforme et
    // la version de git, `--grep='#53\\b' -E` ne rend RIEN — et un lot de
    // commits existants passe pour inexistant. Vécu ici même : six tickets
    // déclarés « en cours sans le moindre commit » alors qu'un commit du jour
    // les citait. `git` dégrossit, la regex tranche.
    // `--branches --remotes` : TOUTES les branches, pas `HEAD` seul. Le travail
    // d'un ticket vit sur SA branche (`fix/810-…`) tant que sa PR attend, et
    // `pr-finish` fait entamer le ticket suivant pendant ce temps : lu depuis
    // une autre branche, `git log` nu ne le voyait pas, et un ticket travaillé
    // le jour même passait pour « en cours sans commit » (vécu : #241, #810, puis
    // #812 et #830, deux PR en vol déclarées menteuses l'une depuis l'autre).
    const brut = sh("git", [
      "log",
      "--branches",
      "--remotes",
      "-30",
      `--grep=#${n}`,
      "--format=%H%x09%cI%x09%s%x09%b%x1e",
    ]);
    out[n] = brut
      ? brut
          .split("\u001e")
          .map((bloc) => bloc.trim())
          .filter(Boolean)
          .map((bloc) => {
            const [sha, date, subject, ...corps] = bloc.split("\t");
            return { sha, date, subject, body: corps.join("\t") };
          })
          .filter((c) => citeLeTicket(`${c.subject} ${c.body}`, n))
      : [];
  }
  return out;
}

// ─────────────────────────────────────────── rendu

/** Page de statut de GitHub — incidents en cours, API publique sans jeton. */
export const GITHUB_STATUS_URL =
  "https://www.githubstatus.com/api/v2/incidents/unresolved.json";

/**
 * Les incidents GitHub EN COURS, ou `null` si la page n'a pas répondu.
 *
 * Consultés seulement quand le tableau présente des erreurs : pendant une panne
 * de GitHub Projects, une issue inscrite reste invisible de `projectV2.items`
 * (vécu : quatre tickets « HORS-TABLEAU » inscrits par la commande qui venait de
 * le confirmer). La réinscrire à la main est inopérant, et le geste se refait à
 * chaque reprise tant que personne ne regarde la page de statut. Un échec de
 * lecture rend `null` — il ne masque jamais le verdict du tableau.
 */
export async function readGithubIncidents(fetcher = globalThis.fetch) {
  try {
    const res = await fetcher(GITHUB_STATUS_URL, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return (body.incidents ?? []).map((i) => ({
      name: String(i.name),
      status: String(i.status),
      link: String(i.shortlink ?? ""),
    }));
  } catch {
    return null;
  }
}

/**
 * L'avertissement à afficher sous les erreurs — pur, éprouvable sans réseau.
 *
 * @param incidents - rendus par {@link readGithubIncidents} (`null` = inconnu).
 * @returns les lignes à afficher, vides s'il n'y a rien à dire.
 */
export function incidentLines(incidents) {
  if (!incidents?.length) return [];
  return [
    "🌩️  GitHub signale un incident EN COURS — une erreur ci-dessus peut en venir, pas du tableau :",
    ...incidents.map(
      (i) => `   ${i.name} — ${i.status}${i.link ? ` — ${i.link}` : ""}`,
    ),
    "   → NE RIEN réinscrire à la main (inopérant pendant la panne) : relancer ce contrôle une fois l'incident résolu.",
    "   Page de statut : https://www.githubstatus.com",
    "",
  ];
}

function render(findings, total, incidents = null) {
  const erreurs = findings.filter((f) => f.severity === "erreur");
  const avis = findings.filter((f) => f.severity === "avertissement");
  const lignes = [];
  lignes.push(`Tableau de bord — ${total} items ouverts contrôlés`);
  lignes.push("");
  for (const [titre, lot] of [
    ["❌ ERREURS — le pilotage est faux tant qu'elles restent", erreurs],
    ["⚠️  AVERTISSEMENTS — le pilotage est incomplet", avis],
  ]) {
    if (!lot.length) continue;
    lignes.push(titre);
    for (const f of lot) {
      // Tout finding ne porte pas sur un TICKET : une alerte d'analyse de code
      // n'en a pas, et écrire « #null » enverrait chercher une issue qui n'existe
      // pas. Son identité est dans le message.
      const ancre = typeof f.n === "number" ? `#${f.n}` : "—".padEnd(4);
      lignes.push(`   ${ancre}  [${f.code}]  ${f.message}`);
      if (f.unlock) lignes.push(`         → ${f.unlock}`);
    }
    lignes.push("");
  }
  if (erreurs.length) lignes.push(...incidentLines(incidents));
  if (!findings.length)
    lignes.push(
      "✅ aucune incohérence — jalons, ordres, statuts et dépendances se tiennent",
    );
  return lignes.join("\n");
}

// ─────────────────────────────────────────── point d'entrée

const estAppelDirect = process.argv[1]?.endsWith("board-lint.mjs");
if (estAppelDirect) {
  guardCli(import.meta.url);
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const msIdx = args.indexOf("--milestone");
  const filtre = msIdx >= 0 ? args[msIdx + 1] : null;

  const board = readItems();
  const { prCards } = board;
  let { items } = board;
  // Une issue-INSTRUMENT n'est pas un ticket : elle ne porte aucun travail, ne
  // promet aucune date et n'entre dans aucun reste-à-faire — c'est une SURFACE
  // d'affichage, régénérée par un script. Lui réclamer un jalon ou un rang
  // reviendrait à la compter comme du travail, ce qu'elle n'est pas ; et lui
  // poser `backlog` pour faire taire le contrôle serait un mensonge commode,
  // exactement ce que ce gate existe pour empêcher.
  let issues = readIssues().filter(
    (i) => !i.labels?.includes("tableau-de-bord"),
  );
  if (filtre) {
    items = items.filter((i) => i.milestone === filtre);
    issues = issues.filter((i) => i.milestone === filtre);
  }
  const ouverts = items.filter((i) => i.state !== "CLOSED").length;
  const enCours = items
    .filter((i) => i.state !== "CLOSED" && i.status === "In Progress")
    .map((i) => i.n);
  const findings = lintBoard({
    items,
    issues,
    commits: readCommits(enCours),
    vitrine: readVitrine(),
    alertes: readAlertes(),
    publies: readPublishedBetas(),
    prCards,
    openPrs: readOpenPrs(),
  });

  const incidents = findings.some((f) => f.severity === "erreur")
    ? await readGithubIncidents()
    : null;
  if (json)
    console.log(
      JSON.stringify({ total: ouverts, findings, incidents }, null, 2),
    );
  else console.log(render(findings, ouverts, incidents));

  process.exit(findings.some((f) => f.severity === "erreur") ? 1 : 0);
}
