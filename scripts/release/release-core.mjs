/**
 * release-core.mjs — le RAISONNEMENT d'une release, sans aucune entrée/sortie.
 *
 * Tout ce qui décide vit ici : validation de version, lecture des messages de
 * commit, ordre de publication, audit des métadonnées, rendu du changelog,
 * détection de contenu suspect. `release.mjs` n'en est que l'orchestration —
 * git, npm, le disque.
 *
 * ── POURQUOI CETTE SÉPARATION ───────────────────────────────────────────────
 *
 * Une release ne se répète pas : la version est brûlée au premier `publish`. On
 * ne peut donc pas « essayer pour voir ». Ces fonctions étant PURES — mêmes
 * entrées, même sortie, aucun effet de bord — elles s'éprouvent exhaustivement,
 * y compris sur les cas que l'on n'aura peut-être jamais l'occasion de vivre :
 * un lot dépareillé, une rupture annoncée en pied de message, un tarball qui
 * emporte un secret.
 *
 * Là où une décision dépend du monde (un chemin existe-t-il ?), le verdict est
 * INJECTÉ plutôt que lu : c'est ce qui permet de tester « répertoire déclaré
 * mais absent » sans fabriquer l'absence sur le disque.
 *
 * @usage import { validerVersion, comparerVersions, SEMVER } from "./release-core.mjs"
 */

/**
 * Expression régulière de la spécification semver 2.0.0 elle-même.
 *
 * Elle n'est pas recopiée par élégance : une regex maison laisse passer ce que
 * la spec interdit. `01.2.3` porte un zéro en tête (clause 2 — « MUST NOT
 * contain leading zeroes ») et serait accepté par un `\d+` naïf ; à l'inverse
 * `1.0.0+exp.sha.5114f85` est une version VALIDE avec métadonnées de build
 * (clause 10) qu'une regex sans le `+` refuserait à tort.
 */
/**
 * Plafond de sortie des commandes git de la release, en octets.
 *
 * `execSync` tronque à 1 Mio par défaut — et échoue en `ENOBUFS`, pas
 * silencieusement. Le journal complet de ce dépôt en pèse déjà plus de trois :
 * comme AUCUN tag `v*` n'existe encore, la release repart du premier commit et
 * lit TOUT. La publication réelle serait donc morte là, après quarante minutes
 * d'épreuve, sur un message qui ne parle que de tampon.
 *
 * La valeur n'est pas un chiffre rond posé au hasard : un test la confronte à la
 * taille RÉELLE du journal, pour qu'elle redevienne rouge avant de redevenir
 * bloquante.
 */
export const MAX_BUFFER_GIT = 64 * 1024 * 1024;

export const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/**
 * Valide une version et en extrait la pré-release.
 *
 * @param {string} v
 * @returns {{ok: boolean, prerelease: string|null, build: string|null}}
 */
export function validerVersion(v) {
  const m = typeof v === "string" ? SEMVER.exec(v) : null;
  if (!m) return { ok: false, prerelease: null, build: null };
  return { ok: true, prerelease: m[4] ?? null, build: m[5] ?? null };
}

/**
 * Compare deux versions sur leurs seuls majeur/mineur/patch.
 *
 * Suffisant pour ce dont ce script se sert — les planchers de npm et de Node —
 * et volontairement pas davantage : la précédence complète de semver (clause
 * 11.4, comparaison identifiant par identifiant des pré-releases) n'est pas
 * nécessaire ici, et une demi-implémentation de cette règle serait pire que son
 * absence.
 *
 * @returns {number} négatif si a < b, 0 si égaux, positif si a > b
 */
export function comparerVersions(a, b) {
  const [pa, pb] = [a, b].map((v) =>
    String(v)
      .split(".")
      .map((n) => parseInt(n, 10) || 0),
  );
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Ordre de publication : les dépendances avant ceux qui en dépendent.
 *
 * npm ne publie pas par lot — chaque `publish` est indépendant. Publier un
 * paquet avant celui dont il dépend ouvre une fenêtre où un utilisateur
 * installe une version qui référence un paquet absent du registre.
 *
 * Les dépendances internes de ce dépôt sont déclarées en `peerDependencies`
 * autant qu'en `dependencies` : ne lire que les secondes rendrait un ordre faux
 * sans que rien ne le signale.
 *
 * @param {Array<{nom: string, pkg: object}>} paquets
 * @returns {{ordre: string[], cycles: string[][]}}
 */
export function ordreTopologique(paquets) {
  const noms = new Set(paquets.map((p) => p.nom));
  const arcs = new Map(
    paquets.map((p) => [
      p.nom,
      Object.keys({
        ...p.pkg.dependencies,
        ...p.pkg.peerDependencies,
      }).filter((d) => noms.has(d) && d !== p.nom),
    ]),
  );

  const ordre = [];
  const cycles = [];
  const etat = new Map();

  const visiter = (nom, pile) => {
    const e = etat.get(nom);
    if (e === "fini") return;
    if (e === "encours") {
      // Un cycle n'est pas fatal — ce dépôt en assume au niveau des types — mais
      // il doit être RENDU : l'ordre est alors arbitraire sur ces paquets-là, et
      // taire ce fait ferait croire à une garantie qui n'existe pas.
      cycles.push([...pile.slice(pile.indexOf(nom)), nom]);
      return;
    }
    etat.set(nom, "encours");
    for (const dep of arcs.get(nom) ?? []) visiter(dep, [...pile, nom]);
    etat.set(nom, "fini");
    ordre.push(nom);
  };

  for (const p of paquets) visiter(p.nom, []);
  return { ordre, cycles };
}

/**
 * Audite les métadonnées qui font REFUSER une publication.
 *
 * Aucun de ces défauts ne se voit dans le dépôt : ils ne se manifestent qu'au
 * `npm publish`, c'est-à-dire le jour J, au milieu d'un lot déjà partiellement
 * parti — donc au pire moment possible.
 *
 * @param {Array<{nom: string, pkg: object}>} paquets
 * @param {{depotAttendu: string, existe: (chemin: string) => boolean}} ctx
 *        `existe` est INJECTÉ : le verdict « ce répertoire est là » vient de
 *        l'appelant, ce qui rend l'audit éprouvable sans toucher au disque.
 * @returns {{bloquants: string[], avertissements: string[]}}
 */
/**
 * Noms sous lesquels npm inclut d'office un fichier de licence à la racine d'un
 * paquet. La liste est celle du registre, pas une préférence : un fichier nommé
 * autrement ne voyagerait que s'il figure dans `files`.
 */
export const FICHIERS_LICENCE = [
  "LICENSE",
  "LICENSE.txt",
  "LICENSE.md",
  "LICENCE",
  "LICENCE.txt",
  "LICENCE.md",
];

/**
 * Longueur minimale d'une `description` de paquet publiable.
 *
 * Calibré sur le terrain : les six descriptions fautives du dépôt tenaient
 * entre 13 et 34 caractères (« nodefony http », « Nodefony Framework Module
 * Mongoose »), les correctes entre 56 et 165. Le seuil sépare « le nom du
 * paquet répété » d'« une phrase qui dit ce qu'il fait ».
 */
export const LONGUEUR_MIN_DESCRIPTION = 40;

/**
 * Chemins de types qu'un installeur résout : le champ racine `types` et toute
 * clé `types` d'`exports`, conditions imbriquées comprises.
 *
 * Les autres conditions (`nodefony-source`, `import`…) ne sont pas lues ici :
 * seule `types` est ce que le TypeScript de l'installeur retient.
 *
 * @param pkg - le manifeste du paquet.
 * @returns les chemins déclarés, sans doublon.
 */
export function ciblesDeTypes(pkg) {
  const cibles = new Set();
  if (typeof pkg.types === "string") cibles.add(pkg.types);
  const parcourir = (noeud) => {
    if (noeud === null || typeof noeud !== "object") return;
    for (const [cle, valeur] of Object.entries(noeud)) {
      if (cle === "types" && typeof valeur === "string") cibles.add(valeur);
      else parcourir(valeur);
    }
  };
  parcourir(pkg.exports);
  return [...cibles];
}

/**
 * Dit si un chemin du paquet est emporté par la liste `files` de npm.
 *
 * Une entrée couvre le fichier qu'elle nomme et tout ce qui est sous le
 * dossier qu'elle nomme ; `*` ne traverse pas un `/`, `**` si.
 *
 * @param cible - chemin relatif au paquet (`./dist/types/index.d.ts`).
 * @param files - la liste `files` du manifeste.
 * @returns vrai si le fichier voyage dans le tarball.
 */
export function couvertParFiles(cible, files) {
  const net = (c) => c.replace(/^\.\//u, "").replace(/\/+$/u, "");
  const chemin = net(cible);
  return files.some((entree) => {
    const e = net(entree);
    if (e.includes("*")) {
      const motif = e
        .replace(/[.+?^${}()|[\]\\]/gu, "\\$&")
        .replace(/\*\*/gu, "\u0000")
        .replace(/\*/gu, "[^/]*")
        .replace(/\u0000/gu, ".*");
      return new RegExp(`^${motif}(/.*)?$`, "u").test(chemin);
    }
    return chemin === e || chemin.startsWith(`${e}/`);
  });
}

/** Sources qu'un bundler compile dans `dist/` — elles voyagent sans être dans `files`. */
const SOURCE_COMPILEE = /\.(?:[cm]?[jt]sx?|vue|svelte|css|scss|html|json)$/u;
/**
 * Ce qui vit à côté du code sans jamais être empaqueté : un DOSSIER de test
 * n'importe où dans le chemin, ou un FICHIER de test. Deux expressions plutôt
 * qu'une alternance dont une branche seule est ancrée en fin — la précédence
 * de `|` se lisait mal.
 */
const DOSSIER_DE_TEST = /(?:^|\/)(?:tests?|__tests__|fixtures?)\//u;
const FICHIER_DE_TEST = /\.(?:test|spec|bench)\.[^/]+$/u;
/** Réglages de construction à la racine du paquet : ils bâtissent l'artefact, ils n'y entrent pas. */
const CONFIG_DE_BUILD =
  /^(?:tsconfig[^/]*\.json|[^/]*\.config\.[cm]?[jt]s|turbo\.json|\.[^/]+)$/u;
/** npm les emporte quelle que soit la liste `files`. */
const TOUJOURS_EMPAQUETE = /^(?:package\.json|readme[^/]*|licen[cs]e[^/]*)$/iu;

/**
 * Construit le prédicat « ce chemin du dépôt atteint-il un installeur ? ».
 *
 * Un chemin l'atteint s'il appartient à un paquet PUBLIABLE et qu'il y est soit
 * emporté par `files` (ou par npm d'office : manifeste, README, licence), soit
 * une source que le build compile dans ce qu'emporte `files` — un `feat(http)`
 * touche `nodefony/**\/*.ts`, que `files: ["dist"]` ne nomme pas et qui part
 * pourtant chez l'utilisateur. Les tests et les réglages de build du paquet
 * n'y entrent pas. Tout ce qui est hors d'un paquet publiable (`.claude/`,
 * `scripts/`, la racine) ne l'atteint jamais.
 *
 * Le critère ne porte PAS sur la portée du commit : `cli`, `kernel`,
 * `scaffold` ne sont pas des paquets et concernent l'utilisateur ; une liste de
 * portées écrite à la main dériverait au premier nom neuf, sans rien dire.
 *
 * @param paquets - `{ location, pkg }` par paquet publiable (`location` relatif
 *        à la racine du dépôt, dans l'un ou l'autre séparateur).
 * @returns `(chemin) => boolean`, chemin relatif à la racine du dépôt.
 */
export function perimetrePublie(paquets) {
  const racines = paquets.map(({ location, pkg }) => ({
    prefixe: `${location.replaceAll("\\", "/").replace(/\/+$/u, "")}/`,
    files: Array.isArray(pkg?.files) ? pkg.files : null,
  }));
  return (brut) => {
    const chemin = String(brut).replaceAll("\\", "/");
    const racine = racines.find((r) => chemin.startsWith(r.prefixe));
    if (!racine) return false;
    const rel = chemin.slice(racine.prefixe.length);
    if (TOUJOURS_EMPAQUETE.test(rel)) return true;
    if (
      DOSSIER_DE_TEST.test(rel) ||
      FICHIER_DE_TEST.test(rel) ||
      CONFIG_DE_BUILD.test(rel)
    )
      return false;
    // Sans `files`, npm emporte le dossier entier.
    if (racine.files === null || couvertParFiles(rel, racine.files))
      return true;
    return SOURCE_COMPILEE.test(rel);
  };
}

export function auditerMetadonnees(paquets, { depotAttendu, existe }) {
  const bloquants = [];
  const avertissements = [];

  for (const p of paquets) {
    const r = p.pkg.repository;
    const url = typeof r === "string" ? r : r?.url;

    if (!url) {
      // La doc npm cite le `repository` discordant parmi les causes premières
      // d'ENEEDAUTH en trusted publishing — et npm ne valide RIEN à
      // l'enregistrement du publieur : l'erreur ne sort qu'à la publication.
      bloquants.push(`${p.nom} : \`repository\` absent ou vide`);
    } else {
      if (!url.includes(depotAttendu)) {
        bloquants.push(
          `${p.nom} : repository → ${url} (attendu ${depotAttendu})`,
        );
      }
      // GitHub ne sert plus `git://` depuis 2022 : l'URL est morte, et le lien
      // « Repository » de npmjs.com n'atteint rien.
      if (url.startsWith("git://")) {
        bloquants.push(
          `${p.nom} : protocole git:// mort depuis 2022 → git+https://`,
        );
      }
      const dir = typeof r === "object" ? r.directory : null;
      if (dir && !existe(dir)) {
        bloquants.push(
          `${p.nom} : repository.directory « ${dir} » n'existe pas`,
        );
      }
    }

    // Un paquet scopé est PRIVÉ par défaut : sans cette clé, la publication est
    // refusée faute de plan payant, ou réussit… en privé.
    if (p.nom.startsWith("@") && p.pkg.publishConfig?.access !== "public") {
      bloquants.push(
        `${p.nom} : publishConfig.access ≠ "public" (paquet scopé)`,
      );
    }

    // `files` en ALLOWLIST est ce qui empêche un `.env` de partir dans le
    // tarball. Son absence bascule npm en liste de REFUS, où tout ce qui n'est
    // pas explicitement exclu voyage.
    if (!Array.isArray(p.pkg.files) || p.pkg.files.length === 0) {
      bloquants.push(
        `${p.nom} : \`files\` absent — le tarball emporterait tout le dossier`,
      );
    }

    // ── La LICENCE doit VOYAGER dans le tarball ────────────────────────────
    //
    // Un dépôt monolithique a UN fichier de licence, à sa racine — et npm
    // n'inclut d'office que les fichiers de licence posés à la racine du
    // PAQUET. Les deux ne sont pas au même endroit, et rien ne le signale :
    // mesuré sur l'artefact reçu, le tarball `@nodefony/http@10.0.0` porte
    // 154 fichiers et ZÉRO licence, tout en déclarant `license: "Apache-2.0"`.
    // Les licences libres — Apache 2.0 comme MIT ou BSD — exigent que leur texte
    // accompagne la distribution : le paquet publié ne remplit donc pas la
    // condition sous laquelle il autorise sa propre réutilisation.
    //
    // Le champ SEUL ne suffit pas, et le fichier SEUL non plus : npmjs.com
    // affiche « UNLICENSED » sans le champ — ce qui suffit à faire refuser une
    // dépendance par l'inventaire de conformité d'une entreprise — et un champ
    // sans texte laisse l'installeur sans les termes qu'il est censé accepter.
    if (!p.pkg.license) {
      bloquants.push(
        `${p.nom} : champ \`license\` absent — npmjs.com affichera « UNLICENSED »`,
      );
    }
    // `location` peut manquer chez un appelant qui ne le fournit pas : on
    // CONSTATE alors qu'on ne peut pas vérifier, au lieu de conclure au vert.
    if (p.location === undefined) {
      avertissements.push(
        `${p.nom} : \`location\` non fournie — présence du texte de licence NON vérifiée`,
      );
    } else if (!FICHIERS_LICENCE.some((f) => existe(`${p.location}/${f}`))) {
      bloquants.push(
        `${p.nom} : aucun texte de licence dans le paquet` +
          ` (attendu ${FICHIERS_LICENCE.join(" ou ")} dans ${p.location})` +
          ` — le tarball déclarerait « ${p.pkg.license ?? "?"} » sans en fournir les termes`,
      );
    }

    // ── Les TYPES publiés doivent VOYAGER dans le tarball ─────────────────
    //
    // Le dépôt lit ses paquets du cœur en SOURCE par la condition d'export
    // `nodefony-source` (déclarée dans ses tsconfigs) ; l'installeur, qui ne la
    // déclare pas, retombe sur `types`. Si `types` désigne un fichier que
    // `files` n'emporte pas, le dépôt n'en souffre jamais et l'installeur n'a
    // aucun type (`TS7016`). La chaîne a longtemps RÉÉCRIT ce champ au pack —
    // invisible du dépôt, donc incontrôlé : c'est maintenant un refus.
    if (Array.isArray(p.pkg.files)) {
      for (const cible of ciblesDeTypes(p.pkg)) {
        if (!couvertParFiles(cible, p.pkg.files)) {
          bloquants.push(
            `${p.nom} : types → ${cible} hors de \`files\` (${p.pkg.files.join(", ")})` +
              ` — absent du tarball, l'installeur n'aurait aucun type (TS7016)`,
          );
        }
      }
    }

    // ── Ce que npm et les moteurs INDEXENT ────────────────────────────────
    //
    // La page npm d'une version est FIGÉE : une description ratée ne se
    // rattrape qu'en publiant une version de plus. C'est la seule métadonnée
    // dont l'erreur est irrattrapable sans brûler un numéro — d'où le
    // bloquant, alors que npm, lui, publierait sans broncher.
    //
    // Le seuil dit « une phrase », pas « deux mots » : « nodefony http » (13)
    // et « Nodefony Framework » (18) ne disent pas ce que le paquet FAIT.
    const description = (p.pkg.description ?? "").trim();
    if (description.length < LONGUEUR_MIN_DESCRIPTION) {
      bloquants.push(
        `${p.nom} : description de ${description.length} caractère(s)` +
          ` — « ${description || "∅"} » ne dit pas ce que le paquet fait` +
          ` (minimum ${LONGUEUR_MIN_DESCRIPTION} ; la page npm d'une version est figée)`,
      );
    }

    // Ni l'un ni l'autre n'empêche une publication — d'où l'avertissement.
    if (!Array.isArray(p.pkg.keywords) || p.pkg.keywords.length === 0) {
      avertissements.push(
        `${p.nom} : \`keywords\` vide — le paquet ne remonte sur aucune recherche npm`,
      );
    } else if (p.pkg.keywords.includes("javascript")) {
      avertissements.push(
        `${p.nom} : mot-clé « javascript » sur un projet TypeScript strict`,
      );
    }
    if (!p.pkg.homepage) {
      avertissements.push(`${p.nom} : \`homepage\` absent`);
    }

    for (const s of ["prepack", "prepare", "prepublishOnly"]) {
      if (p.pkg.scripts?.[s]) {
        // La chaîne empaquette avec `--ignore-scripts` (voir `pack-all.mjs`),
        // parce qu'un `prepack` qui reconstruit EFFACE la préparation du
        // tarball. Ces hooks ne s'exécutent donc PAS : ils sont inertes, et
        // c'est précisément le danger — ils se lisent comme un filet qui
        // garantirait un `dist` frais, alors que rien ne tourne. Le dire, pour
        // que personne ne s'appuie dessus.
        avertissements.push(
          `${p.nom} : \`${s}\` = « ${p.pkg.scripts[s]} » est INERTE — le pack passe \`--ignore-scripts\`, ce hook ne s'exécute jamais et fait croire à un filet qui n'existe pas ; le retirer`,
        );
      }
    }
  }

  return { bloquants, avertissements };
}

/**
 * Les champs qu'un INSTALLEUR résout — donc les seuls où une référence interne
 * désalignée atteint l'utilisateur.
 *
 * Partagé par la détection (`referencesFigees`) et par la correction
 * (`alignerReferencesInternes`) : deux périmètres qui divergeraient laisseraient
 * passer exactement ce que le premier prétend voir.
 */
export const CHAMPS_DEPENDANCES = ["dependencies", "peerDependencies"];

/**
 * Aligne sur la version publiée les références internes ÉPINGLÉES d'un manifeste.
 *
 * ## Pourquoi la correction ne peut pas rester un avertissement
 *
 * En lockstep, un paquet qui épingle un frère sur une AUTRE version publie une
 * dépendance absente du registre : l'installation échoue en `ETARGET` chez le
 * premier utilisateur, et la version est brûlée. Le cas vécu est le pire
 * possible — `create-nodefony` épinglait `nodefony@10.0.0` à la veille d'une
 * `10.0.0-alpha.1` : la PORTE D'ENTRÉE du framework (`npm create nodefony`),
 * cassée pour tout le monde, sans qu'aucun test du dépôt ne puisse le voir
 * (l'épreuve d'installation vierge substitue des tarballs locaux, elle ne
 * résout jamais depuis le registre).
 *
 * ## Pourquoi l'étoile ne peut plus rester
 *
 * `*` était la convention du dépôt pour les dépendances de pair. Confrontée au
 * registre, elle produit l'inverse de ce qu'elle promet : `*` accepte TOUT,
 * donc npm prend `latest`. Mesuré sur l'alpha.1 publiée, dans un dossier vide,
 * `npm i @nodefony/http@10.0.0-alpha.1` installait `nodefony@7.0.2` et quatorze
 * `*-bundle@7.0.2` — un framework d'une autre ère, en silence. Rien ne pouvait
 * le voir ici : une application générée épingle le cœur, ce qui contraint le
 * pair, et l'épreuve d'installation vierge ne passe que par là.
 *
 * D'où la distinction, qui n'est pas cosmétique :
 *
 * - une **dépendance** interne est verrouillée par le lockstep → version EXACTE ;
 * - un **pair** interne exprime une compatibilité → `^version`, qui refuse la
 *   7.x, accepte les préversions suivantes du même tuple puis les 10.x stables.
 *
 * Un pair EXTERNE en `*` n'est pas touché : on ne possède pas sa cadence.
 *
 * La réécriture est TEXTUELLE et ciblée, jamais un `JSON.stringify` global :
 * celui-ci réordonnerait les clés et gonflerait le diff jusqu'à le rendre
 * illisible — or ce diff est exactement ce que l'auteur relit avant de taguer.
 *
 * @param brut - le texte du `package.json`, tel qu'il est sur le disque
 * @param noms - les noms des paquets du lot (tout le reste est externe)
 * @param version - la version publiée par ce lot
 * @returns le contenu réécrit, les références alignées, et celles dont la
 *   plage n'a PAS été retrouvée dans le texte — un remplacement muet
 *   publierait la référence d'origine, donc il se dit.
 */
export function alignerReferencesInternes(brut, noms, version) {
  const internes = noms instanceof Set ? noms : new Set(noms);
  const pkg = JSON.parse(brut);
  const alignees = [];
  const introuvables = [];
  let contenu = brut;

  // Les champs de l'installeur, PLUS les dépendances de dev : elles ne partent
  // pas chez l'utilisateur, mais un remplacement global les alignait par
  // ACCIDENT — seulement quand le même paquet figurait aussi en pair avec la
  // même plage. Vécu : `realtime` gardait drizzle, orm-core et security en
  // `^beta.6` à la beta.7, quand ses framework et http montaient.
  for (const champ of [...CHAMPS_DEPENDANCES, "devDependencies"]) {
    // Une dépendance est une version du LOT ; un pair, et une dépendance de dev
    // (l'espace de travail la résout), expriment une compatibilité.
    const cible = champ === "dependencies" ? version : `^${version}`;
    for (const [dep, plage] of Object.entries(pkg[champ] ?? {})) {
      if (!internes.has(dep) || plage === cible) continue;
      // Le remplacement reste DANS le bloc du champ : un paquet déclaré dans deux
      // champs reçoit la cible de chacun, pas celle du premier traité. Un bloc de
      // dépendances est plat (aucune accolade dedans), d'où `[^}]*`.
      const bloc = new RegExp(`("${champ}"\\s*:\\s*\\{)([^}]*)(\\})`);
      const motif = new RegExp(
        `("${echapperRegex(dep)}"\\s*:\\s*")${echapperRegex(plage)}(")`,
      );
      const remplace = contenu.replace(
        bloc,
        (_, debut, corps, fin) =>
          `${debut}${corps.replace(motif, `$1${cible}$2`)}${fin}`,
      );
      if (remplace === contenu) {
        if (!introuvables.includes(`${dep}@${plage}`)) {
          introuvables.push(`${dep}@${plage}`);
        }
        continue;
      }
      contenu = remplace;
      const trace = `${dep}@${plage} → ${cible}`;
      if (!alignees.includes(trace)) alignees.push(trace);
    }
  }

  return { contenu, alignees, introuvables };
}

/** Neutralise les métacaractères d'un littéral inséré dans une expression. */
function echapperRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Références internes figées sur une autre version que celle publiée.
 *
 * La convention du dépôt est `*`. Si elle change un jour, publier un lot dont
 * les références pointent la version précédente produit des installations
 * incohérentes — et ce script doit le VOIR plutôt que le laisser passer.
 */
export function referencesFigees(paquets, version) {
  const noms = new Set(paquets.map((p) => p.nom));
  const figees = [];
  for (const p of paquets) {
    for (const champ of CHAMPS_DEPENDANCES) {
      for (const [dep, plage] of Object.entries(p.pkg[champ] ?? {})) {
        if (noms.has(dep) && plage !== "*" && !plage.includes(version)) {
          figees.push(`${p.nom} → ${dep}@${plage} (${champ})`);
        }
      }
    }
  }
  return figees;
}

/**
 * Les paquets que le VERROU (`package-lock.json`) n'annonce pas à la version
 * demandée — absents compris.
 *
 * ## Pourquoi le verrou se contrôle à part
 *
 * L'estampille réécrit les `package.json`, pas le verrou, qui garde la version
 * d'avant pour chaque paquet du dépôt. Vécu sur la 10.0.1 : le verrou annonçait
 * 10.0.0 pour les seize paquets, tout `npm ci` installait autre chose que ce
 * qu'il décrivait, et la garde « installation ≠ verrou » de l'outillage de
 * tickets refusait toute branche ouverte sur la maintenance. Une estampille se
 * termine donc par un verrou régénéré, et ce constat dit qu'il l'a bien été.
 *
 * Les clés du verrou s'écrivent en `/` sur toutes les plateformes : la
 * `location` est normalisée AVANT d'être cherchée.
 *
 * @param verrou - le `package-lock.json` lu (`{ packages }`).
 * @param paquets - `{ nom, location }` de chaque publiable.
 * @param version - celle que l'estampille vient d'écrire.
 * @returns `["nom@versionDuVerrou", …]` — vide si le verrou suit l'estampille.
 */
export function verrouNonEstampille(verrou, paquets, version) {
  const entrees = verrou?.packages ?? {};
  return paquets
    .map((p) => ({
      nom: p.nom,
      trouvee: entrees[p.location.replaceAll("\\", "/")]?.version,
    }))
    .filter((p) => p.trouvee !== version)
    .map((p) => `${p.nom}@${p.trouvee ?? "(absent du verrou)"}`);
}

/**
 * Les paquets dont le `package.json` ne porte PAS la version demandée.
 *
 * ## Pourquoi cette vérification existe séparément de l'estampillage
 *
 * Préparer et publier sont deux gestes, à deux moments, sur deux machines. La
 * préparation écrit (versions, changelog) et se relit ; la publication, elle,
 * part d'un tag et **ne doit RIEN écrire** — ce qui est publié doit être
 * exactement ce qui a été commité et relu.
 *
 * Sans cette garde, le mode publication n'a que deux issues, toutes deux
 * mauvaises : estampiller lui-même — et publier alors du code qui n'existe dans
 * aucun commit —, ou publier des tarballs dont la version ne correspond pas au
 * tag qui les a déclenchés.
 *
 * @param paquets - `{ nom, pkg }` de chaque publiable.
 * @param version - celle que le tag exige.
 * @returns `["nom@versionTrouvée", …]` — vide si le lot est cohérent.
 */
export function paquetsNonEstampilles(paquets, version) {
  return paquets
    .filter((p) => p.pkg?.version !== version)
    .map((p) => `${p.nom}@${p.pkg?.version ?? "(version absente)"}`);
}

/** Nom du module que rolldown émet pour un `import … from "./package.json"`. */
export const MODULE_PACKAGE_JSON = "package.json.js";

/**
 * La version que le bundler a FIGÉE dans un `package.json.js` émis, ou `null`.
 *
 * ## Pourquoi
 *
 * Un paquet qui importe son `package.json` (le cœur : `nodefony --version`,
 * `nodefony upgrade`) en porte une COPIE dans son `dist`, figée au build.
 * Estampiller sans rebâtir donne un tarball `x@10.0.3` qui annonce « 10.0.2
 * installé » — vécu sur une répétition `--write --pack`. Le `package.json`
 * du tarball dit vrai, le code qui le lit ment.
 *
 * @param texte - contenu du module émis.
 * @returns la version lue, ou `null` si le module n'en fige aucune.
 */
export function versionFigee(texte) {
  const m = /\bvar version(?:\$\d+)?\s*=\s*"([^"]+)"/u.exec(texte);
  return m ? m[1] : null;
}

/**
 * Pont Conventional Commits → catégories **Common Changelog**.
 *
 * ## Pourquoi Common Changelog plutôt que Keep a Changelog
 *
 * Keep a Changelog donne des CONSEILS ; Common Changelog pose des règles
 * normatives (MUST/SHOULD), et c'est ce qui le rend exploitable par une
 * machine : ensemble de catégories FERMÉ, ordre imposé, une entrée par ligne,
 * référence de commit obligatoire, rupture préfixée. Un outil peut alors lire
 * ce fichier sans le deviner.
 *
 * ## Pourquoi les titres restent en ANGLAIS dans un projet francophone
 *
 * Les quatre catégories sont un ensemble fermé de la spécification. Les
 * traduire romprait la conformité — aucun lecteur automatique ne reconnaîtrait
 * « Ajouté » — sans rien apporter à l'humain, qui lit les ENTRÉES, écrites dans
 * la langue du projet.
 *
 * ## Les types ABSENTS de cette table, et pourquoi
 *
 * `docs`, `build`, `ci`, `test`, `chore`, `style` ne produisent aucune entrée :
 * la spécification demande d'écarter les changements sans effet pour celui qui
 * met à jour (« skip no-op changes »). Ils sont COMPTÉS et annoncés par le
 * script, jamais écrits en silence — l'auteur reste libre d'en remonter un à la
 * main s'il change quelque chose pour l'utilisateur.
 */
export const SECTIONS = {
  perf: "Changed",
  refactor: "Changed",
  feat: "Added",
  revert: "Removed",
  fix: "Fixed",
};

/**
 * L'ordre des catégories est NORMATIF (« must be in the following order »).
 * Il n'est pas arbitraire : ce qui CHANGE sous les pieds de l'utilisateur vient
 * avant ce qui s'ajoute, et les corrections ferment la marche.
 */
export const ORDRE_SECTIONS = ["Changed", "Added", "Removed", "Fixed"];

/**
 * Le pied de rupture — SEULE grammaire, lue par `analyserCommits` et par
 * `pr-finish.mjs#squashMessage` (deux grammaires divergeaient sur `:\t`).
 */
export const PIED_RUPTURE = /^BREAKING[ -]CHANGE:[ \t]*(.+)$/u;
/** Le même, indenté sous la ligne de son commit dans un squash de `pr-finish`. */
const PIED_INDENTE = /^\s+BREAKING[ -]CHANGE:[ \t]*(.+)$/u;
/** Le trailer qui DÉCLARE un squash de `pr-finish` (`Squash-Of: #N`). */
export const TRAILER_SQUASH = /^Squash-Of: #\d+$/mu;

/** En-tête Conventional Commits : type, portée, `!`, description. */
const EN_TETE = /^(\w+)(?:\(([^)]*)\))?(!)?:[ \t]+(.+)$/;
/** Le même, dans le corps d'un squash écrit par `pr-finish` : puce `- ` en colonne 0. */
const EN_TETE_CORPS = /^- (\w+)(?:\(([^)]*)\))?(!)?:[ \t]+(.+)$/;

/**
 * Lit des messages de commit ENTIERS et en tire les ruptures et les sections.
 *
 * ⚠️ Le message entier, pas le sujet. Conventional Commits 1.0.0 admet DEUX
 * façons de signaler une rupture : le `!` avant le deux-points (règle 1) et le
 * pied de message `BREAKING CHANGE:` (règle 12). Ne lire que les sujets rate la
 * seconde — c'est-à-dire rate précisément l'information la plus importante
 * d'une release majeure, celle qui casse la production d'un utilisateur.
 *
 * La spec exige les MAJUSCULES pour ce pied (« the uppercase text BREAKING
 * CHANGE ») et admet `BREAKING-CHANGE` comme synonyme. Une graphie en
 * minuscules n'est donc PAS une rupture — l'accepter reviendrait à inventer une
 * norme, et à signaler des ruptures là où l'auteur n'en annonçait aucune.
 *
 * ## La RÉFÉRENCE de commit est normative
 *
 * Common Changelog : « changes must reference relevant commits ». Une entrée
 * sans référence est une affirmation invérifiable — celui qui lit le changelog
 * pour comprendre une régression ne peut plus remonter au code. Chaque message
 * arrive donc accompagné de son empreinte.
 *
 * ## Le PÉRIMÈTRE : un commit qui n'atteint aucun installeur est écarté
 *
 * Le type ne suffit pas : les scripts du dépôt, ses bancs et la chaîne de
 * publication elle-même se commitent en `feat`/`fix`, comme il se doit — et
 * noyaient les vraies entrées (alpha.3 : 8 coupes à la main sur 20). Quand
 * `publie` est fourni, un commit dont AUCUN fichier ne le satisfait est écarté
 * et compté avec les autres. Un seul fichier publié suffit à le garder. Un
 * commit sans liste de fichiers est gardé : écarter dans le doute publierait
 * un oubli pour toujours, garder ne coûte qu'une relecture.
 *
 * ## Plusieurs changements dans UN commit (squash d'une demande de fusion)
 *
 * Une PR fusionnée en squash devient un seul commit dont le SUJET est le titre
 * de la PR (`chore(pilotage): …`) : deux `fix` publiés qu'elle portait
 * disparaissaient du brouillon, comptés parmi les « écartés » (revue #796, N1).
 * Antériorité : release-please lit les en-têtes conventionnels SUPPLÉMENTAIRES
 * écrits dans le corps (« represent multiple changes in a single commit »).
 * Même règle ici, sur UNE forme : la ligne `- type(portée)!: texte` en colonne 0,
 * qu'écrit `pr-finish.mjs#squashMessage` après avoir écarté l'outillage, les
 * commits d'ouverture et de mise de côté. La puce `* ` du squash par défaut de
 * GitHub n'est PAS lue : elle recopie TOUS les commits, sans ce tri — sur
 * `v10.0.0..release/10.0.x`, elle faisait passer le brouillon de 2 à 20 entrées,
 * commit d'ouverture et outillage compris (revue #796, R1).
 *
 * Chaque pied `BREAKING CHANGE:` est une rupture, tous gardés, quel que soit
 * le type. Il décrit son VOISIN : indenté sous une ligne `- type: …`, ce
 * changement-là (c'est ainsi que `pr-finish` l'écrit) ; en colonne 0, le
 * commit lui-même. Un `!` est une rupture même sans section (`chore!`).
 *
 * @param {Array<{sha?: string, message: string, fichiers?: string[]}>|string[]} commits — messages
 *        complets (sujet + corps), avec leur empreinte quand elle est connue,
 *        et les chemins touchés (relatifs à la racine du dépôt).
 *        La forme « tableau de chaînes » reste acceptée : elle produit des
 *        entrées sans référence, ce que le script signale.
 * @param {{publie?: (chemin: string) => boolean}} [options] — le prédicat de
 *        `perimetrePublie` ; absent, seul le type filtre.
 * @returns {{ruptures: Array<{portee: string, texte: string, sha: string}>, groupes: Map<string, Array<{portee: string, texte: string, sha: string}>>, horsConvention: number, ecartes: number, squashNonTries: string[]}}
 *   `squashNonTries` = empreintes des squash au corps par défaut de GitHub
 *   (`* type: …`), dont les sous-entrées ne sont PAS lues : à relire à la main
 */
export function analyserCommits(commits, { publie } = {}) {
  const ruptures = [];
  const groupes = new Map();
  let horsConvention = 0;
  let ecartes = 0;
  const squashNonTries = [];

  for (const entree of commits) {
    const brut = typeof entree === "string" ? entree : entree?.message;
    const sha = typeof entree === "string" ? "" : (entree?.sha ?? "");
    const texteBrut = (brut ?? "").trim();
    if (!texteBrut) continue;
    const [sujet, ...reste] = texteBrut.split("\n");
    const corps = reste.join("\n");

    const m = EN_TETE.exec(sujet);
    if (!m) {
      horsConvention++;
      continue;
    }
    // Les changements que le commit porte, chacun AVEC ses pieds de rupture.
    //
    // 🔴 Un squash de `pr-finish` se reconnaît à son TRAILER `Squash-Of: #N`,
    // jamais à sa FORME : deviner « sujet (#N) + puces `- mot:` » prenait la
    // prose de commits ordinaires pour des entrées — #644, #559 et #545
    // perdaient la leur (revue #796, R-A). Sans trailer, le corps ne porte
    // aucune entrée : un commit ordinaire se juge comme il l'a toujours été.
    //
    // Dans un squash, chaque pied décrit son VOISIN, jamais une position : un
    // pied INDENTÉ sous une ligne `- type: …` décrit ce changement-là ; un pied
    // en colonne 0, ou indenté sans voisin, décrit le TITRE de la PR. Le titre
    // n'est pas une entrée (ses commits le sont), sauf s'il porte une rupture —
    // `feat(http)!: …` ne se perd pas (R-B).
    const lignes = corps.split("\n");
    const squash = TRAILER_SQUASH.test(corps);
    const changements = [{ h: m, pieds: [], titre: squash }];
    let courant = null;
    for (const l of lignes) {
      const e = squash ? EN_TETE_CORPS.exec(l) : null;
      if (e) {
        courant = { h: e, pieds: [], titre: false };
        changements.push(courant);
        continue;
      }
      const indente = squash ? PIED_INDENTE.exec(l) : null;
      if (indente) {
        (courant ?? changements[0]).pieds.push(indente[1].trim());
        continue;
      }
      const pied = PIED_RUPTURE.exec(l);
      if (pied) changements[0].pieds.push(pied[1].trim());
      if (!/^\s/u.test(l)) courant = null;
    }
    // Retenu : un type qui a une section, OU une rupture — un `!` vaut rupture
    // quel que soit le type (spec, règle 1) : `chore(deps)!: Node 24` relève le
    // plancher et casse l'installation de qui n'a pas migré.
    const vus = new Set();
    const retenus = changements.filter(({ h, pieds, titre }) => {
      if (titre && !h[3] && pieds.length === 0) return false;
      if (!SECTIONS[h[1]] && !h[3] && pieds.length === 0) return false;
      const cle = `${h[1]}(${h[2] ?? ""})${h[3] ?? ""}: ${h[4]}\u0000${pieds.join("\u0000")}`;
      if (vus.has(cle)) return false;
      vus.add(cle);
      return true;
    });
    const fichiers = typeof entree === "string" ? null : entree?.fichiers;
    if (
      publie &&
      Array.isArray(fichiers) &&
      fichiers.length > 0 &&
      !fichiers.some(publie)
    ) {
      ecartes++;
      continue;
    }
    // Corps de squash par défaut de GitHub (`* type: …`, types connus) : ses
    // sous-entrées ne sont pas lues (non triées), mais on le DIT — sinon des
    // correctifs publiés disparaissent du brouillon sans un mot (revue #796, R1).
    // Signalé APRÈS le périmètre (hors périmètre : rien à relire) mais AVANT
    // l'écart par type : un squash au sujet `chore(deps)` porte des `* fix` publiés.
    if (
      /^\* (?:feat|fix|perf|refactor|revert|docs|chore|ci|build|test|style)(?:\([^)]*\))?!?:[ \t]/mu.test(
        corps,
      )
    )
      squashNonTries.push(sha);
    // Un type CONVENTIONNEL mais sans effet pour l'utilisateur (`docs`, `ci`,
    // `chore`…) n'est pas « hors convention » : il est délibérément ÉCARTÉ.
    // Confondre les deux comptes donnerait à l'auteur un chiffre qui ne veut
    // rien dire — et lui ferait chercher des commits mal écrits qui n'existent pas.
    if (retenus.length === 0) {
      ecartes++;
      continue;
    }

    for (const { h, pieds } of retenus) {
      const [, type, portee, bang, texte] = h;
      // Quand `!` ET pied coexistent, le pied fait foi pour la DESCRIPTION : la
      // spec dit que le sujet ne la donne que si le pied est omis (« MAY be
      // omitted … and the commit description SHALL be used to describe the
      // breaking change »).
      if (pieds.length) {
        for (const p of pieds)
          ruptures.push({ portee: portee ?? "", texte: p, sha });
      } else if (bang) {
        ruptures.push({ portee: portee ?? "", texte, sha });
      }
      // Une rupture s'ÉCRIT : le brouillon ne rend que les groupes. Un type sans
      // section qui casse (`build(engines)!: Node 24`) va donc sous « Changed ».
      const section = SECTIONS[type] ?? "Changed";
      if (!groupes.has(section)) groupes.set(section, []);
      groupes.get(section).push({
        portee: portee ?? "",
        texte,
        sha,
        rupture: Boolean(bang || pieds.length),
      });
    }
  }

  return { ruptures, groupes, horsConvention, ecartes, squashNonTries };
}

/**
 * Rend la section de changelog d'une version.
 *
 * « Don't let your friends dump git logs into changelogs » — Keep a Changelog.
 * La critique est juste : un journal brut est écrit pour son auteur, pas pour
 * son lecteur. Ce qui sort d'ici est donc un BROUILLON, marqué comme tel dans
 * le fichier même, que l'auteur relit et réécrit. L'automate rassemble la
 * matière — sans lui on oublie des changements ; l'humain écrit — sans lui on
 * publie un mur que personne ne lit.
 */
export function rendreChangelog({ version, date, groupes }) {
  // Titre NORMATIF : `## VERSION - DATE`. Ni crochets (Common Changelog n'a pas
  // de lien de comparaison à ancrer), ni tiret cadratin — un lecteur automatique
  // attend cette forme exacte, et la date en ISO 8601.
  const lignes = [
    `## ${version} - ${date}`,
    "",
    "<!-- BROUILLON — structure conforme à Common Changelog, FORMULATION à réécrire.",
    "     La spec exige des entrées à l'IMPÉRATIF, d'UNE ligne, et AUTO-DESCRIPTIVES",
    "     (compréhensibles hors de leur catégorie). Les sujets de commit de ce dépôt",
    "     sont narratifs : ils font une matière première, pas un changelog.",
    "     « Don't take the easy way out with full automation. » -->",
    "",
  ];

  for (const section of ORDRE_SECTIONS) {
    const entrees = groupes.get(section);
    if (!entrees?.length) continue;
    lignes.push(`### ${section}`, "");

    // « Breaking changes should be listed before other changes (per category) » :
    // c'est la seule information qui peut casser la production de quelqu'un.
    // Tri stable ensuite par portée, pour qu'un même sous-système se lise d'un bloc.
    const triees = [...entrees].sort(
      (a, b) =>
        Number(b.rupture) - Number(a.rupture) ||
        a.portee.localeCompare(b.portee),
    );
    for (const e of triees) lignes.push(`- ${rendreEntree(e)}`);
    lignes.push("");
  }

  return lignes.join("\n");
}

/**
 * Une entrée, à la forme normative de Common Changelog.
 *
 * `- **Breaking:** texte (sha)` · `- **portée (breaking):** texte (sha)`
 *
 * La spec veut le préfixe en GRAS et, pour un sous-système, la forme
 * `**<subsystem> (breaking):** ` — une seule paire de parenthèses pour les
 * références, jamais `(#1) (#2)`.
 */
function rendreEntree(e) {
  const ref = e.sha ? ` (${e.sha})` : "";
  if (e.rupture) {
    return e.portee
      ? `**${e.portee} (breaking):** ${e.texte}${ref}`
      : `**Breaking:** ${e.texte}${ref}`;
  }
  return e.portee ? `**${e.portee}:** ${e.texte}${ref}` : `${e.texte}${ref}`;
}

export const ENTETE_CHANGELOG =
  "# Changelog\n\n" +
  "Format : [Common Changelog](https://common-changelog.org/) — catégories fermées et\n" +
  "ordonnées, une entrée par ligne, à l'impératif, chacune référençant son commit.\n" +
  "Versions selon [Semantic Versioning](https://semver.org/).\n\n" +
  "Les sections naissent d'un BROUILLON rendu par `npm run release` depuis les messages\n" +
  "de commit, puis sont RÉÉCRITES à la main : un journal git est écrit pour l'auteur,\n" +
  "un changelog pour celui qui met à jour.\n\n";

/**
 * Insère une section en tête du changelog, en antéchronologique.
 *
 * Refuse d'écraser une section existante : elle a peut-être déjà été relue et
 * réécrite à la main, et ce travail-là ne se retrouve nulle part ailleurs.
 *
 * @returns {{contenu: string}|{erreur: string}}
 */
export function fusionnerChangelog(ancien, section, version) {
  const texte = ancien ?? "";
  if (
    new RegExp(
      `^## \\[${version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]`,
      "m",
    ).test(texte)
  ) {
    return {
      erreur:
        `CHANGELOG.md porte déjà une section « ${version} ».\n` +
        "  Réécrire par-dessus effacerait ce qui a peut-être déjà été relu et corrigé.",
    };
  }
  const i = texte.indexOf("\n## ");
  const corps = i >= 0 ? texte.slice(i + 1) : "";
  return { contenu: ENTETE_CHANGELOG + section + "\n" + corps };
}

/**
 * Fichiers qui n'ont rien à faire dans un tarball publié.
 *
 * 🔴 **Cette règle est une COPIE ASSUMÉE de celle du produit**
 * (`src/nodefony/src/cli/image/suspectFiles.ts`), et c'est une frontière de
 * paquets qui l'impose : `scripts/` n'est pas publié, et la chaîne de
 * publication ne doit dépendre d'AUCUN `dist`. Un import du `dist` ferait
 * échouer `release:pack`, `release:smoke` et le préflight dès qu'une
 * construction manque — c'est-à-dire risquer la publication entière pour une
 * économie de vingt lignes.
 *
 * Ce que la copie coûte est donc PAYÉ par un test : `imageCheck.test.ts` (core)
 * confronte les deux implémentations sur un corpus commun, et tombe si l'une
 * dérive. Deux copies sans ce test divergeraient en silence, chacune verte sur
 * ses propres assertions. **Toute modification ici se répercute là-bas, et
 * réciproquement.**
 *
 * Le motif vise des noms de fichiers ENTIERS, pas des fragments : une page de
 * documentation nommée `environment.md` ou un module `keys.js` sont légitimes,
 * et les signaler entraînerait l'habitude d'ignorer cette alerte.
 *
 * 🔴 `keyset.json` est dans la liste parce qu'un secret ne se reconnaît PAS à
 * son extension. C'est le trousseau JWT que `JwtKeystore` écrit sous
 * `var/keys/` hors production — une clé privée Ed25519 dans un fichier qui a
 * l'air d'une configuration. Toute la liste dit la même chose : ce sont des
 * NOMS connus du produit, pas une heuristique sur les suffixes.
 */
export function detecterSuspects(fichiers) {
  const SUSPECT =
    /(^|\/)(\.env(\.(?!example$)[\w-]+)?|\.npmrc|\.netrc|id_rsa|id_ed25519|keyset\.json|[\w.-]+\.(pem|p12|pfx|key|keystore)|secrets?\.(json|ya?ml|toml))$/i;
  const GIT = /(^|\/)\.git\//;
  return fichiers.filter((f) => SUSPECT.test(f) || GIT.test(f));
}

/**
 * La MÊME règle, appliquée à l'inventaire d'une image de conteneur.
 *
 * Copie assumée elle aussi (cf {@link detecterSuspects}) : le jumeau vit dans
 * `detectSuspectImageFiles`, et le test de parité du core garde les deux
 * alignées. Les deux tolérances et leurs bornes y sont expliquées en détail —
 * ne pas les modifier ici sans les modifier là-bas.
 *
 * - **`node_modules/`** — un `.pem` y est une donnée de test de la dépendance
 *   qui l'apporte.
 * - **les magasins de certificats PUBLICS du système** — jamais
 *   `etc/ssl/private/`, et jamais une `.key`, fût-elle sous `certs/`.
 *
 * @param fichiers - tous les chemins de toutes les COUCHES, sans `/` initial
 * @returns les chemins qui interdisent la publication
 */
export function detecterSuspectsImage(fichiers) {
  const DEPENDANCE = /(^|\/)node_modules\//;
  // `ssl[^/]*` couvre le `ssl1.1` d'Alpine sans ouvrir `etc/ssl/private/`.
  const MAGASIN_PUBLIC =
    /^(etc\/ssl[^/]*\/(certs?\.pem|certs\/)|etc\/pki\/tls\/certs\/|etc\/ca-certificates\/|usr\/(local\/)?share\/ca-certificates\/|usr\/lib\/ssl\/certs\/)/;
  const CERTIFICAT = /\.(pem|crt|cer)$/i;
  return detecterSuspects(
    fichiers.filter(
      (f) =>
        !DEPENDANCE.test(f) && !(MAGASIN_PUBLIC.test(f) && CERTIFICAT.test(f)),
    ),
  );
}

/**
 * Fichiers TEXTE dont la garde de contenu lit l'intérieur — le reste (images,
 * polices, binaires natifs) n'a ni carte de sources ni consigne d'agent.
 */
export const EXTENSIONS_INSPECTEES =
  /\.(m?js|cjs|css|md|mdx|tpl|json|ts|mts|cts|html|ya?ml|txt)$/i;

// Contrôles bidirectionnels (Trojan Source, CVE-2021-42574), caractères de
// format invisibles et balises Unicode (ASCII « smuggling »). Le ZWJ (U+200D)
// et le sélecteur de variante (U+FE0F) sont TOLÉRÉS : ils composent les emoji
// des titres (🧑‍⚖️), et les refuser apprendrait à ignorer l'alerte.
const INVISIBLES = /[​‌‎‏‪-‮⁠-⁤⁦-⁩﻿]|[\u{E0000}-\u{E007F}]/u;
const LUS_PAR_UN_AGENT = /\.(md|mdx|tpl)$/i;

/**
 * Ce que le CONTENU d'un fichier publié ne doit pas porter — le complément de
 * {@link detecterSuspects}, qui ne juge que les noms.
 *
 * - **carte de sources** (`.map`, `sourceMappingURL`) : elle publie le source
 *   et les chemins de la machine de build ; le défaut du dépôt est
 *   `sourcemap: false`, cette garde l'IMPOSE au lieu de le supposer.
 * - **chemin absolu de la machine de build** (`racines`, ex. le dépôt et le
 *   dossier personnel) : une fuite d'arborescence, et un `dist` qui ne marche
 *   que chez nous. Les racines sont DONNÉES, pas devinées : un motif générique
 *   (`/home/…`) mordrait sur les exemples de la doc.
 * - **caractère invisible dans ce qu'un agent LIT** (`.md`, gabarits) : une
 *   consigne cachée dans un `AGENTS.md` ou un skill publié voyage dans toutes
 *   les applications. Le JS est exclu : des bibliothèques embarquées (KaTeX)
 *   portent légitimement ces caractères dans leurs chaînes.
 *
 * @param chemin - chemin du fichier DANS le tarball, séparateur `/`
 * @param texte - contenu, ou `null` si le fichier n'est pas inspecté
 * @param racines - chemins absolus qui ne doivent apparaître nulle part
 * @returns les motifs de refus, vide si rien
 */
export function detecterContenuSuspect(chemin, texte, racines = []) {
  const motifs = [];
  if (/\.map$/i.test(chemin)) motifs.push("carte de sources publiée");
  if (texte === null) return motifs;
  if (/^\s*\/[/*][#@]\s*sourceMappingURL=/m.test(texte))
    motifs.push("référence sourceMappingURL");
  for (const r of racines) {
    if (r && texte.includes(r)) motifs.push(`chemin de build « ${r} »`);
  }
  if (LUS_PAR_UN_AGENT.test(chemin)) {
    const m = INVISIBLES.exec(
      texte.charCodeAt(0) === 0xfeff ? texte.slice(1) : texte,
    );
    if (m) {
      const cp = m[0]
        .codePointAt(0)
        ?.toString(16)
        .toUpperCase()
        .padStart(4, "0");
      motifs.push(`caractère invisible U+${cp}`);
    }
  }
  return motifs;
}

/**
 * Ce que la passe fait vraiment, à partir des seuls drapeaux.
 *
 * 🔴 PUBLIER N'IMPLIQUE PAS ÉCRIRE. Préparer et publier sont deux gestes, à
 * deux moments : la préparation écrit (versions, changelog) et se relit ; la
 * publication part d'un TAG et ne doit RIEN écrire — ce qui part doit être
 * exactement ce qui a été commité et relu.
 *
 * La règle vit ICI, pure, parce qu'elle s'est déjà trompée en restant inline :
 * une sortie « répétition » gardée par le seul `!ecrire` rendait `--publish`
 * INERTE — et sortait en 0. Sur la seule commande du dépôt qui ne se rattrape
 * pas, « rien n'a été publié » se lisait comme « tout est publié ». Une
 * condition de mode ne se relit pas ; elle s'éprouve.
 *
 * @param options - drapeaux de la ligne de commande
 * @returns les phases à exécuter
 */
export function phasesDeLaPasse({
  ecrire = false,
  publier = false,
  pack = false,
} = {}) {
  const empaqueter = pack || publier;
  return {
    // La répétition n'est le mode par défaut que si RIEN d'autre n'est demandé.
    repetition: !ecrire && !empaqueter,
    estampiller: ecrire,
    changelog: ecrire,
    empaqueter,
    publier,
  };
}

/**
 * Pairs INTERNES dont la plage n'est bornée par rien.
 *
 * `*` accepte tout, donc npm sert `latest` — c'est-à-dire, pour ce dépôt, la
 * 7.0.2 d'une autre ère. La garde existe parce que la convention est revenue
 * une fois : une règle retirée du code mais absente des gardes se réécrit toute
 * seule au paquet suivant, et personne ne le voit avant le registre.
 *
 * Les pairs EXTERNES sont laissés : leur cadence ne nous appartient pas.
 *
 * @param paquets - les publiables, `{ nom, pkg }`
 * @returns les pairs internes non bornés, nommés `paquet → dep@plage (champ)`
 */
export function pairsTropLarges(paquets) {
  const noms = new Set(paquets.map((p) => p.nom));
  const trop = [];
  for (const p of paquets) {
    for (const [dep, plage] of Object.entries(p.pkg.peerDependencies ?? {})) {
      if (noms.has(dep) && (plage === "*" || plage === "x")) {
        trop.push(`${p.nom} → ${dep}@${plage} (peerDependencies)`);
      }
    }
  }
  return trop;
}

/**
 * La version qu'ANNONCE une page de manuel roff, ou `null` si elle est illisible.
 *
 * `man/nodefony.1` est GÉNÉRÉE puis commitée, et elle embarque la version. Rien
 * ne la régénérait à l'estampillage : elle a annoncé `nodefony 10.0.0` dans le
 * tarball d'une `10.0.0-alpha.1`, et le gate de fraîcheur du cœur en est resté
 * rouge sur les trois plateformes — un échec qui ne nommait pas la release.
 *
 * La ligne `.TH` porte la version échappée à la mode roff (`10.0.0\-alpha.1`) :
 * le tiret y est protégé pour ne pas être pris pour une césure. On le retire
 * pour comparer à une version semver.
 *
 * Rend `null` plutôt que de deviner : une page qu'on ne sait pas lire ne doit
 * jamais se faire passer pour une page à jour.
 *
 * @param page - le contenu de la page de manuel
 * @returns la version annoncée, ou `null`
 */
export function versionDeLaPageMan(page) {
  const m = /^\.TH\s+\S+\s+\d+\s+"[^"]*"\s+"nodefony\s+([^"]+)"/m.exec(
    page ?? "",
  );
  return m ? m[1].replace(/\\-/g, "-").trim() : null;
}

/**
 * Les paquets de l'ère « Bundle », et ce qui les remplace en 10.
 *
 * Cette table est la SOURCE de la dépréciation : `docs/release/nodefony-10.md`
 * §7.3ter la commente, il ne la duplique pas. Une liste tenue à la main dans un
 * document et une autre dans un script divergent en silence — chacune paraît
 * juste à qui ne lit que l'une des deux.
 *
 * `successeur: null` n'est PAS un oubli : c'est une fin de vie assumée, dont le
 * message doit le dire clairement plutôt que renvoyer vers rien.
 */
export const PAQUETS_HISTORIQUES = [
  {
    nom: "@nodefony/http-bundle",
    successeur: "@nodefony/http",
    nature: "renommage",
  },
  {
    nom: "@nodefony/framework-bundle",
    successeur: "@nodefony/framework",
    nature: "renommage",
  },
  {
    nom: "@nodefony/security-bundle",
    successeur: "@nodefony/security",
    nature: "renommage",
  },
  {
    nom: "@nodefony/realtime-bundle",
    successeur: "@nodefony/realtime",
    nature: "renommage",
  },
  {
    nom: "@nodefony/redis-bundle",
    successeur: "@nodefony/redis",
    nature: "renommage",
  },
  {
    nom: "@nodefony/mongoose-bundle",
    successeur: "@nodefony/mongoose",
    nature: "renommage",
  },
  {
    nom: "@nodefony/documentation-bundle",
    successeur: "@nodefony/documentation",
    nature: "renommage",
  },
  {
    nom: "@nodefony/mongo-bundle",
    successeur: "@nodefony/mongoose",
    nature: "fusion",
  },
  {
    nom: "@nodefony/passport-wrapper",
    successeur: "@nodefony/security",
    nature: "fusion",
  },
  {
    nom: "@nodefony/sequelize-bundle",
    successeur: "@nodefony/drizzle",
    nature: "moteur",
  },
  {
    nom: "@nodefony/unittests-bundle",
    successeur: null,
    nature: "fin-de-vie",
    note: "les tests passent par vitest",
  },
  { nom: "@nodefony/mail-bundle", successeur: null, nature: "fin-de-vie" },
  { nom: "@nodefony/elastic-bundle", successeur: null, nature: "fin-de-vie" },
  {
    nom: "@nodefony/monitoring-bundle",
    successeur: null,
    nature: "fin-de-vie",
  },
  {
    nom: "@nodefony/demo-bundle",
    successeur: null,
    nature: "fin-de-vie",
    note: "une application se crée par `nodefony create app`",
  },
  { nom: "@nodefony/stage", successeur: null, nature: "fin-de-vie" },
];

/**
 * Les deux paquets qu'il ne faut JAMAIS déprécier, et pourquoi.
 *
 * Ils sont énumérés ICI plutôt que simplement absents de la table : une absence
 * ne dit pas si elle est voulue, et la question se reposerait à chaque release.
 */
export const EXCLUS_DE_LA_DEPRECIATION = [
  {
    nom: "nodefony",
    motif:
      "même nom, nouvelle majeure — déprécier le paquet déprécierait AUSSI la 10",
  },
  {
    nom: "nodefony-client",
    motif:
      "en production sur du télécom (SIP + médias), trajectoire propre — ce n'est pas un vestige",
  },
];

/**
 * Le message affiché à qui installe un paquet historique.
 *
 * Il NOMME où aller et ne promet aucune commande d'installation : le successeur
 * peut n'exister qu'en préversion, où `npm i <successeur>` servirait la 7. Un
 * message qui vieillit mal est pire qu'un message absent — il se lit comme une
 * instruction.
 *
 * @param entree - une entrée de {@link PAQUETS_HISTORIQUES}
 * @param depot - l'URL du dépôt à citer
 * @returns le message, prêt pour `npm deprecate`
 */
export function messageDeDepreciation(entree, depot) {
  const ou = `voir ${depot}`;
  const suffixe = entree.note ? ` — ${entree.note}` : "";
  switch (entree.nature) {
    case "renommage":
      return `Nodefony 10 : ce paquet devient ${entree.successeur} (${ou})${suffixe}`;
    case "fusion":
      return `Nodefony 10 : ce paquet est repris par ${entree.successeur} (${ou})${suffixe}`;
    case "moteur":
      return `Nodefony 10 : ce paquet est remplacé par ${entree.successeur}, qui change de moteur de base de données (${ou})${suffixe}`;
    case "fin-de-vie":
      return `Nodefony 10 : ce paquet n'a pas de successeur (${ou})${suffixe}`;
    default:
      throw new Error(`nature inconnue : ${entree.nature}`);
  }
}

/**
 * Refuse une publication dont le commit n'appartient pas à la branche de
 * publication — ou rend `null` si tout est en ordre.
 *
 * 🔴 La branche de publication n'est pas une convention de rangement : c'est
 * elle que décrivent le site public, les README publiés et les liens
 * `/blob/<branche>/` que reçoit l'installeur. Publier depuis une autre branche
 * met en ligne un code que rien de ce qui est publié ne décrit — et le défaut
 * ne se voit qu'après, chez celui qui suit un lien.
 *
 * Le verdict est INJECTÉ plutôt que lu : à la publication, la forge travaille
 * sur un HEAD détaché (checkout d'un tag), où `git branch --show-current` rend
 * une chaîne vide. Seule l'APPARTENANCE du commit à la branche se constate — et
 * une fonction pure la rend éprouvable sans fabriquer un dépôt.
 *
 * Une branche introuvable REFUSE, elle ne passe pas : une garde qui se désarme
 * quand elle ne sait pas ne garde rien. Le message nomme alors le geste.
 *
 * @param branche - la branche qui porte les publications (`main`)
 * @param brancheTrouvee - la référence existe-t-elle dans ce checkout ?
 * @param contenue - le commit publié appartient-il à cette branche ?
 * @returns le motif du refus, ou `null` si la publication peut se faire
 */
export function refusDePublicationHorsBranche({
  branche,
  brancheTrouvee,
  contenue,
}) {
  if (!brancheTrouvee) {
    return (
      `la branche de publication « ${branche} » est introuvable dans ce checkout.\n` +
      "  Impossible de vérifier que le tag est bien posé dessus — et l'on ne publie pas\n" +
      "  sur une question ouverte. Dans la forge : `fetch-depth: 0` sur actions/checkout.\n" +
      `  En local : git fetch origin ${branche}`
    );
  }
  if (!contenue) {
    return (
      `le commit publié n'appartient PAS à « ${branche} ».\n` +
      "  C'est cette branche que décrivent le site public, les README publiés et les\n" +
      "  liens `/blob/` que reçoit l'installeur : publier d'ailleurs met en ligne un code\n" +
      "  que rien de ce qui est publié ne décrit.\n" +
      `  Fusionner dans ${branche}, PUIS poser le tag sur ${branche}.`
    );
  }
  return null;
}

/**
 * L'AVIS de branche à la préparation — ce que les deux gardes ne disent pas
 * encore.
 *
 * 🔴 Le trou qu'elle bouche : les deux gardes de branche ne s'expriment qu'au
 * moment d'AGIR. `--write` refuse hors de la branche de préparation, et
 * `--publish` refuse un commit qui n'appartient pas à la branche de
 * publication. La RÉPÉTITION, elle, ne dit rien — elle imprime
 * « ✓ gardes … branche dev » et déroule un rapport entièrement vert. On en
 * conclut que la publication est prête, alors qu'elle sera refusée deux gestes
 * plus loin ; et l'on ne découvre la contrainte qu'APRÈS avoir estampillé
 * quinze manifestes, c'est-à-dire au pire moment.
 *
 * C'est un AVIS, jamais un refus : préparer depuis la branche de développement
 * est le cas NORMAL de ce dépôt (`main` n'avance qu'aux publications). Ce qui
 * ne l'est pas, c'est de le découvrir trop tard — donc on le DIT tôt, avec le
 * geste exact, plutôt que d'ajouter une garde qui bloquerait un usage légitime.
 *
 * Pure, donc éprouvable sans fabriquer un dépôt : l'appartenance est INJECTÉE,
 * comme pour {@link refusDePublicationHorsBranche}.
 *
 * @param {object} etat
 * @param {string | null} etat.branche - la branche courante, ou `null` sur un HEAD détaché
 * @param {string} etat.branchePublication - celle qui porte les publications (`main`)
 * @param {boolean} etat.brancheTrouvee - la référence existe-t-elle dans ce checkout ?
 * @param {boolean} etat.contenue - HEAD appartient-il déjà à la branche de publication ?
 * @param {number | null} [etat.avance] - combien de commits HEAD a d'avance sur elle (ou `null`)
 * @returns le texte de l'avis, ou `null` s'il n'y a rien à dire
 */
export function avisDeBranche({
  branche,
  branchePublication,
  brancheTrouvee,
  contenue,
  avance = null,
}) {
  // Déjà dedans : la préparation ne prépare aucune surprise.
  if (contenue) return null;
  // 🔴 On EST sur la branche de publication, et l'appartenance est constatée
  // contre la référence DISTANTE — qui est en retard tant qu'on n'a pas
  // poussé. C'est le cas NORMAL de l'estampillage : on vient d'avancer `main`
  // en local, le distant suivra au push, et le tag partira avec. Avertir ici
  // rendrait un message absurde (« HEAD « main » n'appartient PAS à « main » »)
  // — et un avis absurde décrédibilise les avis justes du même script.
  if (branche === branchePublication) return null;
  // Sans la référence, on ne sait rien — et un avis inventé serait pire que
  // le silence. Le refus de publication, lui, mordra le moment venu.
  if (!brancheTrouvee) {
    return (
      `branche de publication « ${branchePublication} » introuvable dans ce checkout —\n` +
      "  impossible de dire ici si le commit y sera contenu. La garde de publication,\n" +
      `  elle, REFUSERA. En local : git fetch origin ${branchePublication}`
    );
  }
  const ou = branche ? `« ${branche} »` : "(HEAD détaché)";
  const ecart =
    typeof avance === "number" && avance > 0
      ? ` (${avance} commit${avance > 1 ? "s" : ""} d'avance)`
      : "";
  // Tête détachée : la promotion pousse une BRANCHE — le dire avant tout geste.
  if (!branche) {
    return (
      `HEAD ${ou} n'appartient PAS à « ${branchePublication} »${ecart} —\n` +
      "  la promotion pousse une branche, pas un commit isolé.\n" +
      "  → git switch <branche d'où l'on publie>  (release/x.y.x ou dev), puis relancer."
    );
  }
  // 🔴 Ce texte conseillait « git checkout main && git merge --ff-only <branche> »
  // — le flux d'AVANT la promotion. Depuis `--promouvoir` (qui pousse
  // `<branche>:main` en avance rapide), le suivre sautait la poussée de la
  // branche d'où l'on publie : l'estampille n'atteignait pas `origin/<branche>`
  // (revue #796, G4). Le bon geste se fait d'ICI.
  return (
    `HEAD ${ou} n'appartient pas encore à « ${branchePublication} »${ecart} —\n` +
    `  c'est normal : préparer hors de ${branchePublication} reste légitime, et le tag doit être posé SUR ${branchePublication}.\n` +
    `  Le geste, depuis ${ou} — sans changer de branche :\n` +
    `    1. estampiller :  npm run release -- --version <v> --branch ${branche} --write\n` +
    `    2. promouvoir  :  npm run release -- --version <v> --promouvoir\n` +
    `       (pousse ${branche}:${branchePublication} en avance rapide, ET ${branche})\n` +
    `    3. le tag, sur le commit que la promotion affiche.`
  );
}

/**
 * Le verdict de SYNCHRONISATION : la branche locale d'où l'on prépare est-elle
 * à jour de `origin/<branche>` ?
 *
 * 🔴 Le trou qu'il bouche (#796, revue du flux, bloquants 1 et 2) : en travail
 * par demandes de fusion, `release/x.y.x` et `dev` avancent sur GitHub, jamais
 * en local. Une branche locale en retard faisait estampiller un état FAUX — sans
 * les correctifs fusionnés — et le refus ne tombait qu'au push de
 * `--promouvoir`, quinze manifestes plus tard. Et la garde D9
 * ({@link refusDeMaintenance}) lisait des `origin/release/*` jamais
 * rafraîchies : un correctif fusionné depuis le dernier `fetch` lui restait
 * invisible.
 *
 * Résilient avant d'être sévère : le seul cas SÛR — retard pur (aucun commit
 * local en propre), arbre propre, au moment d'estampiller — se répare seul en
 * avance rapide, et le dit. Ce qui demande un jugement (branches divergées,
 * réseau muet) refuse à l'estampille, avec la commande exacte ; en répétition,
 * tout n'est qu'un avis.
 *
 * Pure : le résultat du `fetch` et l'écart des branches sont INJECTÉS.
 *
 * @param {object} etat
 * @param {string | null} etat.branche - la branche courante (`null` : HEAD détaché)
 * @param {boolean} etat.ecrire - va-t-on estampiller ou promouvoir (refus possible) ?
 * @param {boolean} etat.horsLigne - `--offline` : aucun `fetch` tenté
 * @param {boolean} etat.fetchOk - `git fetch origin --prune` a-t-il réussi ?
 * @param {boolean} etat.suivie - `origin/<branche>` existe-t-elle ?
 * @param {number} etat.avance - commits de HEAD absents de `origin/<branche>`
 * @param {number} etat.retard - commits de `origin/<branche>` absents de HEAD
 * @param {boolean} etat.arbrePropre - l'arbre de travail est-il propre ?
 * @returns {{ geste: "rien" | "avis" | "avancer" | "refus", texte: string | null }}
 *   `avancer` = l'appelant fait `git merge --ff-only origin/<branche>` puis dit `texte`
 */
export function verdictDeSynchro({
  branche,
  ecrire,
  horsLigne,
  fetchOk,
  suivie,
  avance,
  retard,
  arbrePropre,
}) {
  if (branche === null) return { geste: "rien", texte: null };
  const severe = (texte) => ({ geste: ecrire ? "refus" : "avis", texte });

  if (horsLigne || !fetchOk) {
    const pourquoi = horsLigne
      ? "--offline : l'état distant n'est PAS rafraîchi"
      : "`git fetch origin --prune` a échoué — l'état distant n'est PAS rafraîchi";
    return severe(
      `${pourquoi}.\n` +
        "  Les gardes de branche liraient des références d'un autre jour : un correctif\n" +
        "  fusionné sur GitHub depuis resterait invisible, et l'estampille porterait un état faux.\n" +
        (horsLigne
          ? "  → retirer --offline pour estampiller (la répétition hors ligne reste permise)."
          : "  → vérifier la connexion, puis relancer. Pour lire l'erreur :  git fetch origin --prune"),
    );
  }
  if (!suivie) {
    return {
      geste: "avis",
      texte:
        `« ${branche} » n'existe pas sur origin — rien à quoi la comparer.\n` +
        "  Normal pour une branche jamais poussée ; une branche longue (main, dev,\n" +
        "  release/x.y.x) absente d'origin, elle, signale un mauvais dépôt.",
    };
  }
  if (retard === 0) return { geste: "rien", texte: null };

  const n = `${retard} commit${retard > 1 ? "s" : ""}`;
  if (avance === 0) {
    if (ecrire && arbrePropre) {
      return {
        geste: "avancer",
        texte:
          `« ${branche} » avait ${n} de retard sur origin/${branche} — rattrapée en avance\n` +
          `  rapide (git merge --ff-only origin/${branche}). Rien de local n'est perdu : il n'y\n` +
          "  avait aucun commit en propre.",
      };
    }
    return severe(
      `« ${branche} » a ${n} de retard sur origin/${branche} : estampiller d'ici publierait\n` +
        "  un état SANS ces commits (correctifs fusionnés sur GitHub).\n" +
        `  → git merge --ff-only origin/${branche}` +
        (arbrePropre
          ? ""
          : "   (arbre à rendre propre d'abord : commit, jamais stash)"),
    );
  }
  return severe(
    `« ${branche} » a DIVERGÉ d'origin/${branche} : ${avance} commit(s) local(aux), ${n} distant(s).\n` +
      "  La poussée de --promouvoir serait refusée (pas une avance rapide).\n" +
      `  → git merge origin/${branche}   (fusion, JAMAIS rebase d'une branche poussée), puis relancer.`,
  );
}

/**
 * Le verdict de PUBLICATION : `origin/<publication>` (`main`) porte-t-elle des
 * commits que la branche d'où l'on publie n'a pas ?
 *
 * 🔴 Le trou qu'il bouche (#796, revue du flux, bloquant 4) : après une
 * publication depuis `release/x.y.x`, le job `accueil` de `release.yml` peut
 * commiter sur `main`. Ce commit n'atteint jamais `release/x.y.x` : au
 * correctif suivant, `release/x.y.x:main` n'était plus une avance rapide, et la
 * poussée atomique de `--promouvoir` tombait APRÈS l'estampille et le commit.
 *
 * Résilient avant d'être sévère : à l'estampille ou à la promotion, arbre
 * propre, la branche INTÈGRE `origin/<publication>` d'elle-même (avance rapide
 * si possible, sinon commit de fusion) — ce que `main` porte en propre se
 * réduit aux commits d'accueil, que la publication suivante doit de toute façon
 * annoncer. Un SEUL cas refuse, quel que soit le mode : `main` porte déjà une
 * version qui CLÔT la ligne ({@link clotMaintenance}) — fusionner ferait entrer
 * la mineure suivante dans la maintenance, et pousser par-dessus la ferait
 * reculer (D8).
 *
 * Pure : l'écart et la version de `main` sont INJECTÉS.
 *
 * @param {object} etat
 * @param {string | null} etat.branche - la branche courante (`null` : HEAD détaché)
 * @param {string} etat.branchePublication - la branche qui porte les publications (`main`)
 * @param {boolean} etat.ecrire - va-t-on estampiller ou promouvoir (geste permis) ?
 * @param {number} etat.retard - commits de `origin/<publication>` absents de HEAD
 * @param {string | null} etat.versionPublication - la version que `origin/<publication>` porte
 * @param {boolean} etat.arbrePropre - l'arbre de travail est-il propre ?
 * @returns {{ geste: "rien" | "avis" | "fusionner" | "refus", texte: string | null }}
 *   `fusionner` = l'appelant fait `git merge --no-edit origin/<publication>` puis dit `texte`
 */
export function verdictDeBranchePublication({
  branche,
  branchePublication,
  ecrire,
  retard,
  versionPublication,
  arbrePropre,
}) {
  if (branche === null || branche === branchePublication || retard === 0) {
    return { geste: "rien", texte: null };
  }
  const n = `${retard} commit${retard > 1 ? "s" : ""}`;
  if (
    branche.startsWith("release/") &&
    clotMaintenance(versionPublication ?? "", branche)
  ) {
    return {
      geste: ecrire ? "refus" : "avis",
      texte:
        `origin/${branchePublication} porte ${versionPublication} : la maintenance « ${branche} » est CLOSE (D8).\n` +
        `  Publier d'ici ferait reculer ${branchePublication} ; y fusionner ${branchePublication} y ferait entrer la mineure suivante.\n` +
        "  → publier le correctif depuis dev (cran suivant), puis supprimer la branche :\n" +
        `       git push origin --delete ${branche}`,
    };
  }
  if (ecrire && arbrePropre) {
    return {
      geste: "fusionner",
      texte:
        `origin/${branchePublication} avait ${n} absent(s) de « ${branche} » (accueil d'une publication) —\n` +
        `  intégré(s) (git merge origin/${branchePublication}) : ${branche}:${branchePublication} redevient une avance rapide.`,
    };
  }
  return {
    geste: "avis",
    texte:
      `origin/${branchePublication} porte ${n} absent(s) de « ${branche} » (accueil d'une publication) :\n` +
      `  la promotion ${branche}:${branchePublication} ne serait pas une avance rapide.\n` +
      `  Rien à faire : l'estampille (--write) les intègre d'elle-même, arbre propre.\n` +
      `  À la main :  git merge origin/${branchePublication}` +
      (arbrePropre
        ? ""
        : "   (arbre à rendre propre d'abord : commit, jamais stash)"),
  };
}

/**
 * Une version CLÔT-elle la ligne de maintenance `x.y` ?
 *
 * Oui dès que sa mineure dépasse celle de la ligne — préversion comprise :
 * `10.1.0-alpha.1` sur `main` clôt `10.0.x`, car `release/10.0.x:main` n'est
 * plus une avance rapide et npm (≥ 11) refuse d'étiqueter `latest` une version
 * inférieure. UNE règle, deux lecteurs : {@link refusDeMaintenance} (ne pas
 * publier par-dessus un lot de correctifs ouvert) et `ticket-start#baseFor`
 * (ne pas ouvrir un correctif sur une maintenance déjà close).
 *
 * Jugée sur la VERSION, jamais sur l'ascendance des commits : le commit du job
 * `accueil` poussé sur `main` casse l'ascendance sans rien clore.
 *
 * @param {string} version - la version publiée ou à publier (`10.1.0-alpha.1`)
 * @param {string} ligne - la ligne visée : `release/10.0.x`, `10.0.x` ou `10.0.2`
 * @returns `true` si la ligne ne peut plus recevoir de correctif publiable
 */
export function clotMaintenance(version, ligne) {
  const v = /^(\d+)\.(\d+)\./u.exec(version ?? "");
  const l = /^(?:release\/)?(\d+)\.(\d+)\./u.exec(ligne ?? "");
  if (v === null || l === null) return false;
  const [vM, vm, lM, lm] = [v[1], v[2], l[1], l[2]].map(Number);
  return vM > lM || (vM === lM && vm > lm);
}

/** Un titre de jalon de CORRECTIF : `x.y.x`, ou `x.y.z` avec z ≥ 1. */
export function estJalonDeCorrectif(titre) {
  const m = /^(\d+)\.(\d+)\.(x|\d+)$/u.exec(titre ?? "");
  return m !== null && (m[3] === "x" || Number(m[3]) >= 1);
}

/**
 * Le refus de MAINTENANCE : ce qu'une branche `release/x.y.x` vivante interdit à
 * une publication faite depuis une AUTRE branche.
 *
 * Toute publication avance `main` en avance rapide. Publier depuis `dev` alors
 * que `release/x.y.x` porte des correctifs non publiés ferme la maintenance pour
 * de bon : `release/x.y.x:main` ne sera plus jamais une avance rapide, et
 * `npm` (≥ 11) refuse d'étiqueter `latest` une version inférieure. Ces correctifs
 * ne pourraient plus sortir qu'avec la mineure suivante — y compris par une
 * simple préversion. D'où la décision D9 (#796) : **pas de publication depuis
 * `dev` tant qu'un correctif publiable attend sur `release/x.y.x`** — on publie
 * le x.y.z d'abord, ou l'on déplace le correctif.
 *
 * Second motif, l'oubli de la fusion arrière : une `release/x.y.x` dont le
 * contenu n'est pas dans la branche publiée laisse hors de la publication
 * l'estampille et le changelog du dernier x.y.z — et sans eux `git describe`
 * borne mal le changelog suivant (cf `git-scm.com/docs/gitworkflows`, « merge
 * upwards »).
 *
 * Seuls comptent les commits qui atteignent un installeur ({@link perimetrePublie}) :
 * l'outillage de pilotage, qui part de la plus ancienne `release/*`, ne bloque
 * rien. Pure : l'état des branches est INJECTÉ.
 *
 * Troisième motif (#796, bloquant 3) : un LOT de correctifs ouvert (jalon
 * `x.y.x` ou `x.y.z` portant des tickets ouverts) que la version publiée
 * clôturerait ({@link clotMaintenance}). Sans lui, une préversion de la mineure
 * suivante passait tant qu'aucun commit n'avait encore atteint `release/x.y.x`
 * — et les tickets du lot devenaient impubliables en x.y.z.
 *
 * @param {object} etat
 * @param {string | null} etat.branche - la branche d'où l'on publie (`null` : HEAD détaché)
 * @param {Array<{ nom: string, fusionnee: boolean, nonPublies: number }>} etat.maintenance -
 *   par `origin/release/*` : contenue dans HEAD ?, et nombre de commits PUBLIABLES absents de `main`
 * @param {string | null} [etat.version] - la version à publier (absente : motif 3 non jugé)
 * @param {Array<{ titre: string, ouverts: number }> | null | (() => Array<{ titre: string, ouverts: number }> | null)} [etat.lots] -
 *   jalons OUVERTS et leurs tickets ouverts (`null` : non lus). Une FONCTION n'est
 *   appelée que si le motif 3 est jugé : lire les jalons coûte un appel à GitHub,
 *   et sur une tête détachée (le tag, dans le job de publication, sans jeton) ou
 *   une branche de maintenance la garde n'en a pas besoin — la lecture y échouait
 *   pour rien et faisait douter du job (#856).
 * @returns le texte du refus, ou `null` s'il n'y a rien à refuser
 */
export function refusDeMaintenance({
  branche,
  maintenance,
  version = null,
  lots = null,
}) {
  if (branche === null || branche.startsWith("release/")) return null;
  const motifs = [];
  for (const m of maintenance) {
    if (m.nonPublies > 0) {
      motifs.push(
        `${m.nom} porte ${m.nonPublies} commit(s) publiable(s) absent(s) de main.\n` +
          `    Publier depuis ${branche} fermerait la maintenance : ${m.nom}:main ne serait\n` +
          "    plus une avance rapide, et ces correctifs ne sortiraient qu'avec la mineure.\n" +
          `    → publier d'abord le correctif depuis ${m.nom} (D9) ; ou CLORE cette maintenance :\n` +
          `      fusionner ${m.nom} dans ${branche} (release-sync), puis supprimer origin/${m.nom} (D8).`,
      );
    } else if (!m.fusionnee) {
      motifs.push(
        `${m.nom} n'est pas fusionnée dans ${branche} — fusion arrière due.\n` +
          "    Sans elle, l'estampille et le changelog du dernier correctif manquent à\n" +
          "    cette publication, et le changelog suivant se borne mal.\n" +
          `    → fusionner origin/main puis ${m.nom} dans ${branche} (commit de FUSION, pas de squash) :\n` +
          "      node .claude/skills/nodefony-ticket/scripts/release-sync.mjs",
      );
    }
  }
  const lotsLus =
    typeof lots === "function" ? (version === null ? null : lots()) : lots;
  for (const lot of lotsLus ?? []) {
    if (
      lot.ouverts > 0 &&
      estJalonDeCorrectif(lot.titre) &&
      version !== null &&
      clotMaintenance(version, lot.titre)
    ) {
      motifs.push(
        `le lot ${lot.titre} a ${lot.ouverts} ticket(s) ouvert(s) : publier ${version} clôturerait sa maintenance,\n` +
          "    et ces correctifs ne pourraient plus sortir qu'avec la mineure.\n" +
          `    → publier d'abord ce lot ; ou déplacer ses tickets vers le jalon de ${version.replace(/-.*$/u, "")}\n` +
          "      et clore la maintenance (D8).",
      );
    }
  }
  return motifs.length
    ? `publication depuis ${branche} refusée :\n  · ${motifs.join("\n  · ")}`
    : null;
}

/**
 * Refuse d'estampiller ou de promouvoir DEPUIS la branche de publication.
 *
 * `main` ne reçoit que des commits déjà poussés sur `dev` ou `release/x.y.x`,
 * et aucun workflow de CI ne se déclenche sur un push vers elle (une seule CI
 * par sha, #796). Une estampille commitée sur `main` partirait donc sans AUCUNE
 * CI : la garde de publication la refuserait après sa fenêtre de grâce, tag
 * déjà posé. On le dit avant d'écrire quoi que ce soit.
 *
 * Pure : la branche est INJECTÉE.
 *
 * @param {{branche: string | null, branchePublication: string}} p
 * @returns {string | null} le refus, ou `null` si la branche convient
 */
export function refusDepuisPublication({ branche, branchePublication }) {
  if (branche !== branchePublication) return null;
  return (
    `on n'estampille plus sur « ${branchePublication} » : aucune CI ne s'y déclenche (une seule CI par sha, sur la branche d'où l'on publie).\n` +
    "  → publier depuis la branche qui porte la version :\n" +
    "       git switch release/x.y.x   (correctif)   ou   git switch dev   (mineure, majeure)\n" +
    "       npm run release -- --version <v> --branch <cette branche> --write"
  );
}

/**
 * Ce que `--promouvoir` POUSSE : la branche de publication ET la branche d'où
 * l'on publie, en UNE poussée atomique.
 *
 * La branche d'où l'on publie (`dev`, `release/x.y.x`) DOIT porter l'estampille
 * sur `origin`. Le travail se fait en demandes de fusion : plus aucune poussée
 * ordinaire n'atteint une branche longue, donc une estampille laissée en local
 * n'y arrive jamais. La suite part alors d'une `origin/<branche>` aux manifestes
 * de la version PRÉCÉDENTE, et sa propre promotion `<branche>:main` est refusée
 * (plus d'avance rapide). Aucun workflow de CI ne se déclenche sur un push
 * vers `main` : la CI de ce commit tourne UNE fois, sur la branche d'où l'on
 * publie — c'est elle que `attendre-ci.mjs` juge.
 * Atomique : les deux références avancent ensemble, ou aucune.
 *
 * @param {{branche: string, branchePublication: string}} p
 * @returns {{refspecs: string[]}} les références à pousser vers `origin`, dans
 *   une seule poussée `--atomic`.
 */
export function planDePromotion({ branche, branchePublication }) {
  if (branche === branchePublication) {
    return { refspecs: [branchePublication] };
  }
  return { refspecs: [`${branche}:${branchePublication}`, branche] };
}

/**
 * Les workflows du commit tagué qui NE bloquent PAS la publication.
 *
 * 🔴 Liste d'EXCLUSIONS, jamais liste d'inclusions : un workflow neuf doit
 * bloquer par défaut. Une liste de « ceux qui comptent » laisse passer en
 * silence tout ce qu'on ajoute ensuite — et personne ne s'en aperçoit avant
 * d'avoir publié sur un rouge.
 *
 * Chaque entrée porte son MOTIF : sans lui, l'exclusion suivante se copie sur
 * la précédente sans qu'on sache si elle est encore fondée.
 */
export const WORKFLOWS_NON_BLOQUANTS = [
  {
    nom: "Site — documentation et mesures",
    motif:
      "publie le site public, ne juge aucun code ; il est de toute façon republié par le job d'annonce",
  },
  // « Code généré (3 systèmes) » a occupé cette liste, au motif qu'il installait
  // l'application générée DEPUIS le registre : sur un commit d'estampillage, la
  // version cherchée n'existe pas encore, et l'exiger vert aurait interbloqué
  // toute publication. L'exclusion énonçait sa propre condition de levée — « le
  // jour où le banc ne dépendra plus du registre » —, elle est remplie : le gate
  // de format câble ses variantes sur le checkout local
  // (`scripts/scaffold/check-scaffold-format.mjs`). Le workflow a été constaté VERT sur
  // le commit d'estampille de la 10.0.0-alpha.8, version alors absente de npm —
  // la seule fenêtre où ce vert prouve quelque chose. Il bloque donc de nouveau.
  {
    nom: "Tenue dans la durée (soak RSS)",
    motif:
      "mesure longue (plusieurs heures) : l'attendre ferait expirer la publication, et son verdict est une TENDANCE, pas une régression franche",
  },
];

/**
 * Le verdict de la CI du commit qu'on s'apprête à publier.
 *
 * 🔴 Le trou qu'elle bouche : le tag et le push de la branche déclenchent des
 * workflows SÉPARÉS, qui courent en parallèle et s'ignorent. `release.yml`
 * n'exerce que le build, le cœur du script et l'installation vierge — les
 * suites unitaires et d'intégration, le typecheck, les gates du dépôt et
 * l'analyse de sécurité vivent dans les workflows de la BRANCHE. Sans cette
 * garde, une CI rouge n'empêche rien : les paquets partent, et npm ne reprend
 * jamais une version.
 *
 * Rendre `attendre` plutôt que de dormir ici garde la fonction PURE : c'est
 * l'appelant qui boucle, et le raisonnement s'éprouve sans réseau ni horloge.
 *
 * @param runs - les exécutions du même commit : `{nom, statut, conclusion, id}`
 * @param moiMeme - l'id de l'exécution courante, à ne jamais s'attendre soi-même
 * @param exclusions - les workflows non bloquants (défaut : {@link WORKFLOWS_NON_BLOQUANTS})
 * @returns `{verdict}` — `vert`, `rouge` (avec `motif`) ou `attendre` (avec `enCours`)
 */
export function verdictCiDuCommit({
  runs,
  moiMeme,
  exclusions = WORKFLOWS_NON_BLOQUANTS,
  patienceEpuisee = true,
}) {
  const exclus = new Set(exclusions.map((e) => e.nom));
  const candidats = (runs ?? []).filter(
    (r) => String(r.id) !== String(moiMeme) && !exclus.has(r.nom),
  );
  // Un `cancelled` ne dit rien du code : quand une AUTRE exécution du même
  // workflow sur ce commit a conclu autrement, c'est elle qui parle. Vécu sur la
  // vitrine de la 10.0.0-alpha.8 — le commit poussé sur une branche de
  // répétition (CI annulée) puis sur `main` (CI verte). Seul `cancelled` est
  // doublé : un `failure` reste bloquant, un rejeu vert ne l'efface pas.
  const ontConclu = new Set(
    candidats
      .filter((r) => r.statut === "completed" && r.conclusion !== "cancelled")
      .map((r) => r.nom),
  );
  // Et tant que ce jumeau TOURNE, le `cancelled` ne tranche rien non plus : il
  // faut attendre que l'autre parle. Vécu à la 10.0.0-beta.3 — le run de `dev`
  // annulé pendant que celui de `main`, même commit, finissait : la garde
  // refusait sur un rouge qui n'en était pas un.
  const enVol = new Set(
    candidats.filter((r) => r.statut !== "completed").map((r) => r.nom),
  );
  const juges = candidats.filter(
    (r) =>
      !(
        r.conclusion === "cancelled" &&
        (ontConclu.has(r.nom) || enVol.has(r.nom))
      ),
  );

  // Aucun run : la garde ne se DÉSARME pas quand elle ne sait rien — c'est
  // exactement là qu'elle devrait mordre. Le cas arrive si l'on tague un
  // commit que la branche n'a jamais porté.
  //
  // 🔴 Mais « je n'ai RIEN VU » et « il n'y a RIEN » sont deux états
  // différents, et les confondre fabrique un faux rouge. Une exécution met
  // quelques secondes à devenir interrogeable par `head_sha` : le juge appelé
  // dans cette fenêtre lit une liste vide sur un commit dont les chaînes
  // existent déjà. Vécu sur la vitrine de la 10.0.0-alpha.8 — commit poussé à
  // 22:04:51, ses deux chaînes créées à 22:04:54, refus à 22:05:10 pour
  // « aucune exécution », alors que les deux ont fini VERTES.
  //
  // La patience est donc BORNÉE, et son épuisement est INJECTÉ : le cœur reste
  // pur — c'est l'appelant qui tient l'horloge, comme partout ici. Tant qu'elle
  // dure, une liste vide vaut « attendre » ; passé le délai, elle redevient le
  // rouge qu'elle doit être, et la garde mord toujours sur un commit que la
  // branche n'a jamais porté. Le défaut reste `true` : un appelant qui ne dit
  // rien du temps obtient la garde la plus sévère, jamais la plus laxiste.
  if (juges.length === 0) {
    if (!patienceEpuisee) return { verdict: "attendre", enCours: [] };
    return {
      verdict: "rouge",
      motif:
        "aucune exécution de CI trouvée pour ce commit.\n" +
        "  Le tag porte-t-il bien un commit poussé sur la branche de publication ?\n" +
        "  Publier sans qu'aucune suite ne se soit prononcée sur ce code exact\n" +
        "  reviendrait à publier sur une question ouverte.",
    };
  }

  // `skipped` est un SUCCÈS : un workflow dont les filtres de chemin n'ont rien
  // vu passer n'a rien à reprocher. `cancelled` et `timed_out`, eux, ne disent
  // PAS que le code va bien — ils disent qu'on ne sait pas.
  const rouges = juges.filter(
    (r) =>
      r.statut === "completed" &&
      !["success", "skipped", "neutral"].includes(r.conclusion),
  );
  if (rouges.length > 0) {
    return {
      verdict: "rouge",
      motif:
        "la CI de ce commit n'est pas verte :\n" +
        rouges.map((r) => `    ✗ ${r.nom} — ${r.conclusion}`).join("\n") +
        "\n  Une version npm ne se reprend jamais : on ne publie pas sur un rouge.",
      rouges,
    };
  }

  const enCours = juges.filter((r) => r.statut !== "completed");
  if (enCours.length > 0) return { verdict: "attendre", enCours };
  return { verdict: "vert", juges };
}

/**
 * Les paquets dont le dist-tag `latest` est resté sur une préversion PÉRIMÉE.
 *
 * 🔴 Le piège qu'elle nomme, constaté sur la `10.0.0-alpha.2` : npm pose
 * `latest` à la PREMIÈRE publication d'un paquet, quel que soit `--tag`. Les
 * treize paquets nés en `alpha.1` ont donc gardé `latest = 10.0.0-alpha.1` —
 * la version défectueuse — pendant que `alpha` avançait. `npm i @nodefony/http`
 * sans nommer de canal servait encore le défaut que la publication corrigeait.
 *
 * La règle est asymétrique, et c'est ce qui la rend sûre : on ne déplace
 * `latest` QUE s'il pointe déjà une préversion. S'il porte une version stable
 * — `nodefony` en `7.0.2` — y toucher servirait une alpha à tout `npm i` de
 * la terre, ce qu'aucune fenêtre de retrait ne rattrape.
 *
 * @param etats - un état par paquet : `{ nom, latest, publiee }`
 * @param estPreversion - dit si une version porte une étiquette de préversion
 * @returns les paquets à recaler, chacun avec le motif
 */
export function latestsRestesEnArriere(etats, estPreversion) {
  const aRecaler = [];
  for (const { nom, latest, publiee } of etats) {
    if (!latest || latest === publiee) continue;
    // `latest` stable : intouchable. C'est le cas qui protège `nodefony@7.0.2`.
    if (!estPreversion(latest)) continue;
    aRecaler.push({ nom, de: latest, vers: publiee });
  }
  return aRecaler;
}

/**
 * Trie les paquets avant un recalage de `latest` : ce qui est recalable, et ce
 * qui ne l'est PAS parce que la version visée n'existe pas au registre.
 *
 * 🔴 La garde que cette fonction ajoute à {@link latestsRestesEnArriere} : le
 * dépôt peut être EN AVANCE sur le registre — versions estampillées par
 * `--write` mais pas encore publiées, ou paquet neuf jamais sorti. Recaler
 * `latest` vers une version absente échoue paquet par paquet, au milieu d'un
 * lot, avec un message de npm qui ne dit pas la cause. On le CONSTATE avant de
 * toucher quoi que ce soit, et on le nomme.
 *
 * La décision de recalage elle-même n'est pas réécrite ici : elle est déléguée
 * à {@link latestsRestesEnArriere}, seule porteuse de la règle asymétrique qui
 * protège un `latest` stable.
 *
 * @param etats - un état par paquet : `{ nom, latest, publiee, versions }`,
 *   où `versions` liste les versions connues du registre (absent = non vérifié)
 * @param estPreversion - dit si une version porte une étiquette de préversion
 * @returns `{ aRecaler, absentes }` — les recalages à faire, et les paquets
 *   dont la version visée manque au registre
 */
export function trierPourRecalage(etats, estPreversion) {
  const absentes = [];
  const candidats = [];
  for (const etat of etats) {
    const { versions, nom, publiee } = etat;
    if (Array.isArray(versions) && !versions.includes(publiee)) {
      absentes.push({ nom, vers: publiee });
      continue;
    }
    candidats.push(etat);
  }
  return {
    aRecaler: latestsRestesEnArriere(candidats, estPreversion),
    absentes,
  };
}

/**
 * Canaux de préversion, du moins mûr au plus mûr. `latest` vient après eux.
 */
export const CANAUX_DE_PREVERSION = ["alpha", "beta", "rc"];

/**
 * Les canaux de préversion restés DERRIÈRE un canal plus mûr.
 *
 * 🔴 Le piège qu'elle nomme, constaté au banc devkit (#785) : la publication
 * pose UN canal (`--tag beta`) et laisse les autres où ils étaient. `alpha` est
 * resté sur `10.0.0-alpha.9` pendant que `beta` avançait jusqu'à la `beta.8` —
 * `npx nodefony@alpha new` créait donc une application sur une version plus
 * VIEILLE que la beta. Un canal moins mûr promet d'être au moins aussi récent
 * qu'un canal plus mûr ; dès qu'un plus mûr le dépasse, il ment.
 *
 * Seuls les canaux de {@link CANAUX_DE_PREVERSION} sont jugés. Une étiquette
 * hors de cette liste (`beta.0` en `4.0.0-beta.0` sur `nodefony`, héritée) n'est
 * ni recalée ni prise pour référence, et `latest` n'est jamais déplacé ici —
 * c'est le rôle de {@link latestsRestesEnArriere}, qui le protège.
 *
 * La comparaison est INJECTÉE (`semver.gt` en production) : la précédence des
 * préversions (semver, clause 11.4) ne se réimplémente pas à moitié.
 *
 * @param etats - un état par paquet : `{ nom, distTags }`
 * @param estPlusRecente - `(a, b) => a > b` selon semver
 * @returns `{ nom, tag, de, vers, devant }` par canal à recaler — `devant`
 *   nomme le canal plus mûr qui l'a dépassé
 */
export function canauxEnArriere(etats, estPlusRecente) {
  const aRecaler = [];
  for (const { nom, distTags } of etats) {
    if (!distTags) continue;
    CANAUX_DE_PREVERSION.forEach((canal, rang) => {
      const actuelle = distTags[canal];
      if (!actuelle) return;
      let vers = actuelle;
      let devant = null;
      for (const plusMur of [
        ...CANAUX_DE_PREVERSION.slice(rang + 1),
        "latest",
      ]) {
        const candidate = distTags[plusMur];
        if (candidate && estPlusRecente(candidate, vers)) {
          vers = candidate;
          devant = plusMur;
        }
      }
      if (devant !== null) {
        aRecaler.push({ nom, tag: canal, de: actuelle, vers, devant });
      }
    });
  }
  return aRecaler;
}

/**
 * La version que porte une image publiée, lue sur son étiquette OCI
 * `org.opencontainers.image.version`.
 *
 * Prend la sortie de `docker buildx imagetools inspect <ref> --format
 * "{{json .Image}}"` : un index multi-plateforme y rend une table plateforme →
 * configuration, une image seule rend sa configuration. C'est ce qui permet de
 * traiter une étiquette d'image (`:beta`) comme un dist-tag npm : on y lit la
 * version qu'elle sert, puis {@link canauxEnArriere} tranche, la même règle
 * pour les deux registres.
 *
 * @param image - la configuration rendue par `imagetools inspect`
 * @returns la version, ou `null` si aucune variante ne la porte
 * @throws Si deux variantes d'un même index portent des versions différentes —
 *   un index incohérent ne se recale pas au hasard de l'ordre des plateformes.
 */
export function imageVersionFromInspect(image) {
  if (image === null || typeof image !== "object") return null;
  const configs = "config" in image ? [image] : Object.values(image);
  const versions = new Set();
  for (const c of configs) {
    const v = c?.config?.Labels?.["org.opencontainers.image.version"];
    if (typeof v === "string" && v !== "") versions.add(v);
  }
  if (versions.size > 1) {
    throw new Error(
      `index incohérent : ses variantes portent ${[...versions].join(", ")}`,
    );
  }
  return versions.size === 1 ? [...versions][0] : null;
}

/**
 * Déplie la sortie JSON de `npm view` : l'enveloppe éventuelle (cf
 * {@link lireVueNpm}) aplatie en une liste.
 *
 * @param brut - la sortie standard de npm, telle quelle
 * @returns les éléments, ou `null` si la sortie n'est pas du JSON
 */
function deplierVueNpm(brut) {
  try {
    return [JSON.parse(brut ?? "")].flat();
  } catch {
    return null;
  }
}

/** Majeure d'une version semver, ou `null` si invalide. */
function majeureDe(version) {
  const m = typeof version === "string" ? SEMVER.exec(version) : null;
  return m ? Number(m[1]) : null;
}

/**
 * Version PUBLIÉE contre laquelle éprouver la compatibilité de la version
 * locale, d'après `npm view <nom> dist-tags time --json`.
 *
 * 1. Le canal de la version locale ({@link canalDeVersion}), s'il sert une
 *    version de la MÊME majeure — le cas courant : une `beta.6` face à la `beta.5`.
 * 2. Sinon, la version de cette majeure publiée le plus RÉCEMMENT parmi celles
 *    qu'un canal sert — la première stable d'une majeure face à sa dernière
 *    pré-version. Départagée par la date de publication, jamais par la
 *    précédence des pré-versions (cf {@link comparerVersions}).
 * 3. Sinon `null` : aucune version de la majeure en ligne, rien à éprouver —
 *    la compatibilité ne se promet pas entre majeures.
 *
 * Le canal se LIT, il ne se suppose pas : sur `nodefony`, `latest` sert
 * l'ancien framework JS (7.x) tant que la 10 n'est pas stable.
 *
 * @param brut - la sortie standard de npm, telle quelle (enveloppée ou non)
 * @param versionLocale - la version du manifeste local
 * @returns `{ canal, version }`, ou `null`
 */
export function referenceDeCompat(brut, versionLocale) {
  const majeure = majeureDe(versionLocale);
  const doc = deplierVueNpm(brut)?.find((v) => v && typeof v === "object");
  const tags = doc?.["dist-tags"];
  if (majeure === null || !tags || typeof tags !== "object") return null;
  const memeMajeure = (v) =>
    typeof v === "string" && validerVersion(v).ok && majeureDe(v) === majeure;
  const canal = canalDeVersion(versionLocale);
  if (memeMajeure(tags[canal])) return { canal, version: tags[canal] };
  const dates = doc.time && typeof doc.time === "object" ? doc.time : {};
  const quand = (v) => Date.parse(dates[v] ?? "") || 0;
  const candidats = Object.entries(tags)
    .filter(([, v]) => memeMajeure(v))
    .sort(([, a], [, b]) => quand(b) - quand(a));
  if (candidats.length === 0) return null;
  const [canalRetenu, version] = candidats[0];
  return { canal: canalRetenu, version };
}

/**
 * Verdict du banc de compatibilité entre versions, selon la référence.
 *
 * Une référence en PRÉ-VERSION ne promet rien (semver 2.0.0 §9) : une rupture
 * entre `beta.5` et `beta.6`, ou entre la dernière pré-version et la première
 * stable, est ACCEPTÉE — elle est annoncée, pour le changelog, sans bloquer la
 * publication. Une référence STABLE porte la garantie publique : une rupture
 * bloque.
 *
 * @param reference - la version publiée éprouvée
 * @param compatible - le banc est-il vert ?
 * @returns `{ code, message }` — code 0 (passe) ou 1 (bloque)
 */
export function verdictCompat(reference, compatible) {
  if (compatible) return { code: 0, message: `compatible avec ${reference}` };
  if (validerVersion(reference).prerelease !== null)
    return {
      code: 0,
      message: `⚠️ RUPTURE avec ${reference} — ACCEPTÉE : une pré-version ne promet rien (semver §9). À écrire au changelog (\`**Breaking:**\`), avec ce que l'ancien client ou l'ancien pod cesse de comprendre.`,
    };
  return {
    code: 1,
    message: `⛔ RUPTURE avec ${reference}, version STABLE : la garantie publique interdit de publier. Corriger, ou déclarer la rupture en majeure (docs/guides/compatibilite.md).`,
  };
}

/**
 * Canal npm qui sert les installations d'une version : son identifiant de
 * pré-version (`10.0.0-beta.6` → `beta`), sinon `latest`.
 *
 * @param version - une version semver
 * @returns le canal, ou `null` si la version est invalide
 */
export function canalDeVersion(version) {
  const { ok, prerelease } = validerVersion(version);
  if (!ok) return null;
  return prerelease === null ? "latest" : prerelease.split(".")[0];
}

/**
 * Lit la sortie de `npm view <nom> dist-tags --json` : les étiquettes du paquet.
 *
 * 🔴 Même enveloppe que {@link lireVueNpm} : sur un nom nu, npm rend
 * `[{ alpha, beta, latest }]`, pas l'objet. Lire `.latest` sur ce tableau rend
 * `undefined` en silence — le constat d'après publication du `latest` resté en
 * arrière n'a ainsi JAMAIS pu se déclencher (constaté pendant #785).
 *
 * @param brut - la sortie standard de npm, telle quelle
 * @returns les étiquettes `{ canal: version }`, ou `null` si illisibles
 */
export function lireDistTags(brut) {
  const plat = deplierVueNpm(brut);
  const tags = plat?.find((v) => v && typeof v === "object") ?? null;
  return tags;
}

/**
 * Lit la sortie de `npm view <nom> dist-tags versions --json`.
 *
 * 🔴 Le piège, vécu : npm ENVELOPPE sa réponse dans un tableau dès que le
 * spécificateur peut correspondre à plusieurs versions — ce qui est le cas d'un
 * nom nu. Lire `doc["dist-tags"]` sur ce tableau rend `undefined` en silence,
 * et le mode `--dist-tags` a annoncé « rien à recaler » sur quatorze paquets
 * qui l'étaient tous. Une sortie muette ne dit jamais qu'elle est mal lue.
 *
 * `dist-tags` est un champ du document racine, identique dans chaque élément de
 * l'enveloppe : le premier fait foi. Les listes de versions, elles, se
 * concatènent sans dommage — on ne fait qu'y chercher une appartenance.
 *
 * @param brut - la sortie standard de npm, telle quelle
 * @returns `{ latest, distTags, versions }`, ou `null` si la sortie est illisible
 */
export function lireVueNpm(brut) {
  const plat = deplierVueNpm(brut);
  if (plat === null) return null;
  // 🔴 `npm view <nom> versions --json` rend un TABLEAU DE CHAÎNES, pas un
  // objet : filtrer sur `typeof === "object"` le vidait entièrement, la
  // fonction rendait `null`, et l'attente de propagation concluait « aucun
  // paquet servi » À CHAQUE TOUR. Mesuré sur la 10.0.0-alpha.5 : 32 tours,
  // 302 s — la limite entière — pendant que les quinze paquets étaient
  // servis depuis plusieurs minutes. Une sonde qui ne peut JAMAIS rendre un
  // vert n'attend pas : elle brûle son délai puis laisse passer.
  const versionsNues = plat.filter((v) => typeof v === "string");
  const vues = plat.filter((v) => v && typeof v === "object");
  if (vues.length === 0 && versionsNues.length === 0) return null;
  return {
    latest: vues[0]?.["dist-tags"]?.latest ?? null,
    distTags: vues[0]?.["dist-tags"] ?? null,
    versions: [
      ...versionsNues,
      ...vues.flatMap((v) => [v.versions ?? []].flat()),
    ],
  };
}

/**
 * npm a-t-il refusé pour cause de code à deux facteurs — absent, faux, EXPIRÉ ?
 *
 * 🔴 Ce que ça évite : un code TOTP vit une trentaine de secondes. Un lot de
 * quatorze `dist-tag add`, à une ou deux secondes chacun, frôle cette limite —
 * et le temps de LIRE puis de TAPER le code en a déjà consommé une part. Le
 * refus tombe alors au milieu du lot, sur un paquet quelconque. Sans le
 * reconnaître, on le prendrait pour un échec du paquet et l'on relancerait tout
 * le lot ; en le reconnaissant, on redemande un code frais et l'on reprend là
 * où l'on en était.
 *
 * @param {string | null | undefined} sortie - ce que npm a écrit (sortie standard et d'erreur).
 * @returns {boolean} vrai si le motif du refus est le second facteur.
 */
export function estRefusOtp(sortie) {
  return /\bEOTP\b|one[- ]time pass|otp required|invalid one[- ]time/iu.test(
    sortie ?? "",
  );
}

/**
 * Ce qu'on a tapé est-il un code à deux facteurs utilisable ?
 *
 * 🔴 Ce que ça évite : `--otp` attend un code d'APPLICATION D'AUTHENTIFICATION,
 * six chiffres, valable une trentaine de secondes. Une clé de sécurité n'en
 * produit aucun — npm valide alors par le navigateur. Or le NOM qu'on donne à
 * une clé est souvent numérique : il se prend pour un code, npm refuse, et
 * l'erreur qui suit ne parle ni de clé ni d'application. On tranche donc AVANT
 * d'envoyer quoi que ce soit, en nommant les deux cas.
 *
 * @param {string | null | undefined} saisie - ce que l'opérateur a tapé.
 * @returns {{ok: true, code: string, alerte?: string} | {ok: false, raison: string}}
 */
export function validerOtp(saisie) {
  const code = (saisie ?? "").trim();
  if (code === "") {
    return { ok: false, raison: "aucun code saisi." };
  }
  if (/^\d{6}$/u.test(code)) {
    return { ok: true, code };
  }
  if (/^\d+$/u.test(code)) {
    return {
      ok: true,
      code,
      alerte:
        `${code.length} chiffres — npm en attend 6. Si c'est le NOM d'une clé ` +
        "de sécurité et non un code d'application, npm refusera : une clé ne " +
        "produit pas de code, elle valide par le navigateur.",
    };
  }
  return {
    ok: false,
    raison:
      `« ${code} » n'est pas un code à deux facteurs (six chiffres attendus).\n` +
      "  Une clé de sécurité n'en produit AUCUN — laisser vide et répondre dans\n" +
      "  le navigateur, ou lire le code de l'application d'authentification.",
  };
}

/**
 * Les paquets que le registre ne SERT pas encore dans cette version.
 *
 * 🔴 Ce que ça évite : `npm publish` rend 0 dès que le registre a ACCEPTÉ le
 * paquet, pas quand il le SERT. La propagation prend de quelques secondes à
 * quelques minutes, et elle est indépendante par paquet. Tout ce qui installe
 * depuis le registre juste derrière échoue alors sur un paquet au hasard —
 * `ERESOLVE … nodefony@undefined`, `ETARGET … No matching version found for
 * @nodefony/drizzle` —, un message qui accuse la dépendance alors que le lot
 * est intact. Constaté sur la `10.0.0-alpha.4` : les deux jobs qui suivent la
 * publication sont tombés à quarante secondes d'intervalle, sur deux paquets
 * différents, pendant que le lot était complet et correct.
 *
 * La fonction est PURE : on lui donne ce que le registre a répondu, elle dit
 * ce qui manque. L'attente et les appels vivent chez l'appelant.
 *
 * @param {string} version - la version publiée, telle qu'elle doit apparaître.
 * @param {Record<string, {versions?: string[]} | null>} vues - par paquet, ce
 *   que le registre rend (`null` = paquet encore introuvable).
 * @returns {string[]} les noms encore non servis, dans l'ordre reçu.
 */
export function paquetsNonServis(version, vues) {
  return Object.entries(vues ?? {})
    .filter(([, vue]) => !(vue?.versions ?? []).includes(version))
    .map(([nom]) => nom);
}

/**
 * Le plan d'une publication qui peut REPRENDRE un lot interrompu, à la même version.
 *
 * npm ne connaît pas la transaction : un lot coupé au huitième paquet (réseau,
 * registre en 5xx, jeton OIDC expiré) laisse sept paquets en ligne. Ils ne sont
 * pas « brûlés » pour autant : si l'on republie les huit restants à la MÊME
 * version, le lot redevient cohérent. Ce qui brûle une version, c'est de devoir
 * CHANGER un paquet déjà en ligne — et ça se constate : l'empreinte `dist.integrity`
 * du registre diffère alors de celle du tarball local.
 *
 * Donc, pour chaque paquet, AVANT le premier `publish` :
 * - absent du registre → à publier ;
 * - présent avec l'empreinte du tarball local → déjà fait, sauté ;
 * - présent avec une AUTRE empreinte → divergent : on refuse tout le lot, rien
 *   ne part. Aucun paquet n'est publié à côté d'un frère qu'on ne contrôle pas.
 *
 * Une empreinte locale inconnue vaut divergence : on ne saute jamais sur un doute.
 *
 * @param ordre - noms dans l'ordre topologique de publication
 * @param locales - par paquet, l'empreinte `sha512-…` du tarball local
 * @param enLigne - par paquet, l'empreinte publiée à cette version, ou `null`
 *   si la version n'existe pas sur le registre
 * @returns `{ aPublier, dejaEnLigne, divergents }`, chacun dans l'ordre reçu
 */
export function planDeReprise(ordre, locales, enLigne) {
  const aPublier = [];
  const dejaEnLigne = [];
  const divergents = [];
  for (const nom of ordre) {
    const publie = enLigne[nom] ?? null;
    if (publie === null) aPublier.push(nom);
    else if (locales[nom] && publie === locales[nom]) dejaEnLigne.push(nom);
    else divergents.push(nom);
  }
  return { aPublier, dejaEnLigne, divergents };
}

/** L'auteur que npm inscrit sur une version publiée par la forge (OIDC). */
export const AUTEUR_FORGE = /npm-oidc-no-reply@github\.com/;

/**
 * La version dont l'auteur témoigne du publieur de confiance : la plus récente
 * de TOUS les canaux d'un paquet, pas celle du canal visé.
 *
 * Lire le seul canal visé trompait au passage à la stable : `latest` servait
 * encore `nodefony@7.0.2`, publiée à la main des années plus tôt, et l'alerte
 * accusait un paquet que la forge publiait depuis toute la ligne 10 (vécu à la
 * 10.0.0, fausse alerte levée à la main avant le tag).
 *
 * @param distTags - `{ canal: version }` lus sur npm
 * @param estPlusRecente - `(a, b) => a > b` selon semver (injectée : la
 *   précédence des préversions ne se réimplémente pas)
 * @returns la version la plus récente, ou `null` si le paquet n'en a aucune
 */
export function versionDeReference(distTags, estPlusRecente) {
  let reference = null;
  for (const v of Object.values(distTags ?? {})) {
    if (typeof v !== "string") continue;
    if (reference === null || estPlusRecente(v, reference)) reference = v;
  }
  return reference;
}

/**
 * Le verdict sur les paquets que la forge n'a JAMAIS publiés sur ce canal.
 *
 * Le publieur de confiance se déclare à la main, paquet par paquet, sur
 * npmjs.com — et npm ne permet pas de lire cette déclaration sans y être
 * connecté. Un `--dry-run` ne la vérifie pas non plus : il passe, puis le
 * `publish` réel rend `E404` au milieu du lot. L'auteur de la dernière version
 * du canal (`_npmUser`) est le seul indice LISIBLE : publiée depuis le poste,
 * elle dit que la forge n'a peut-être jamais reçu le droit. Vécu
 * (10.0.0-beta.4) : `@nodefony/ai`, né du poste, a cassé le lot au 4ᵉ paquet.
 * Un indice, pas une preuve — d'où une alerte, jamais un refus. Et jamais un
 * refus sur la forge non plus : c'est sa PREMIÈRE publication qui valide la
 * déclaration, refuser la rendrait impossible.
 *
 * Le message porte aussi le DÉLAI, que npm impose sans le montrer ailleurs
 * que sur la page du paquet : une déclaration neuve que la forge n'a pas
 * validée sous 2 jours EXPIRE, et l'expirée ne se modifie plus (doc npm,
 * « Trusted publisher configuration expiry »). Vécu (#985) : déclarée un mois
 * avant le tag, elle aurait expiré bien avant lui.
 *
 * @param auteurs - `[{ nom, auteur }]`, `auteur` = `_npmUser` lu sur le canal
 *   (`null` si le paquet n'y a aucune version)
 * @returns `null` si la forge a publié chacun, sinon `{ fatal: false, message }`
 */
export function verdictPublieurDeConfiance(auteurs) {
  const suspects = auteurs.filter(
    (a) => a.auteur !== null && !AUTEUR_FORGE.test(a.auteur),
  );
  if (suspects.length === 0) return null;
  return {
    fatal: false,
    message:
      `${suspects.length} paquet(s) dont la dernière version du canal ne vient PAS de la forge :\n` +
      suspects
        .map((s) => `    • ${s.nom} — publié par ${s.auteur}`)
        .join("\n") +
      "\n\n  Leur publieur de confiance n'est peut-être pas déclaré : la forge y rendrait\n" +
      "  E404 au milieu du lot. Vérifier AVANT le tag, sur npmjs.com → Settings →\n" +
      "  Trusted Publisher (GitHub Actions) : dépôt et workflow `release.yml`,\n" +
      "  environnement VIDE, publication directe autorisée.\n\n" +
      "  ⏳ Une déclaration que la forge n'a pas encore validée EXPIRE 2 jours après\n" +
      "  sa création (« Pending validation » sur la page du paquet) : la poser moins\n" +
      "  de 2 jours avant le tag, jamais à l'avance. Une fois expirée, elle ne se\n" +
      "  modifie plus : la supprimer, puis la recréer. Constater par `npm trust list <paquet>`\n" +
      "  (code à deux facteurs, depuis le poste).",
  };
}

/**
 * Le verdict sur les paquets dont la version visée est DÉJÀ en ligne.
 *
 * Un lot ENTIÈREMENT en ligne ne se republie pas : la répétition le refuse, et
 * la seule issue est la version suivante. Un lot PARTIELLEMENT en ligne est
 * une REPRISE — la publication précédente a été coupée en route —, et la
 * répétition doit la laisser passer : sur la forge, elle précède l'étape de
 * publication dans le MÊME job, si bien qu'un refus ici rendait toute reprise
 * impossible. Rien n'est relâché pour autant : avant le premier `publish`,
 * `planDeReprise` compare l'empreinte de chaque paquet en ligne à celle du
 * tarball local, et refuse tout le lot à la moindre divergence.
 *
 * @param deja - `nom@version` déjà en ligne
 * @param contexte - `publier` : la passe publie ; `total` : taille du lot
 * @returns `null` si aucune version n'est occupée, sinon `{ fatal, message }`
 */
export function verdictVersionsOccupees(deja, { publier, total }) {
  if (deja.length === 0) return null;
  const liste = deja.map((d) => `    • ${d}`).join("\n");
  if (!publier && deja.length >= total) {
    return {
      fatal: true,
      message:
        `${deja.length} version(s) DÉJÀ publiée(s) sur le registre — le lot entier :\n` +
        liste +
        "\n\n  Une version publiée ne se réécrit pas. Passer à la version suivante.",
    };
  }
  return {
    fatal: false,
    message:
      `${deja.length} version(s) déjà en ligne sur ${total} — reprise d'un lot interrompu ?\n` +
      liste +
      "\n  Leur contenu sera comparé aux tarballs avant toute publication ; " +
      "la moindre divergence refuse tout le lot.",
  };
}

/**
 * Le verdict sur les paquets JAMAIS publiés, selon le chemin de publication.
 *
 * Le publieur de confiance (OIDC) se déclare dans les réglages d'un paquet QUI
 * EXISTE, et npm n'a pas de « publieur en attente ». Un paquet neuf ne peut donc
 * pas naître de la forge : son `publish` y échoue, et les paquets qui le
 * précèdent dans l'ordre sont déjà en ligne. `planDeReprise` ne le voit pas —
 * pour lui, « paquet inconnu » et « version pas encore publiée » sont le même
 * `null`. Depuis le poste, c'est au contraire le cas NORMAL d'une première
 * publication : seul un rappel est dû, celui de déclarer ensuite le publieur.
 *
 * @param inconnus - noms absents du registre, dans l'ordre de publication
 * @param contexte - `forge` : la passe tourne sur la forge (publication OIDC,
 *   aucun jeton) ; `publier` : la passe publie ; `canal` : le dist-tag visé
 * @returns `null` si aucun paquet n'est neuf, sinon `{ fatal, message }` —
 *   `fatal` sur la forge, où rien ne doit partir
 */
export function verdictPaquetsNeufs(inconnus, { forge, publier, canal }) {
  if (inconnus.length === 0) return null;
  const liste = inconnus.map((n) => `    • ${n}`).join("\n");
  const tag = canal ? ` --tag ${canal}` : "";
  const declarer =
    "  Puis, sur npmjs.com → Settings → Trusted Publisher (GitHub Actions) :\n" +
    "  dépôt et workflow `release.yml` comme les autres paquets, environnement\n" +
    "  VIDE, publication directe autorisée ; et Publishing access → 2FA, jetons refusés.";
  if (forge) {
    return {
      fatal: true,
      message:
        `${inconnus.length} paquet(s) jamais publié(s) — la forge ne peut PAS les faire naître :\n` +
        liste +
        "\n\n  Le publieur de confiance ne se déclare que sur un paquet qui existe. Lancé\n" +
        "  d'ici, le lot partirait et casserait sur eux, ceux d'avant déjà en ligne.\n" +
        "  Rien n'est publié. Depuis le poste, au choix :\n" +
        "    • les faire naître à la DERNIÈRE version publiée du lot :\n" +
        `        npm run release:pack && npm publish release/tarballs/<tarball>${tag} --access public\n` +
        "    • ou publier toute cette version depuis le poste :\n" +
        "        npm run release -- --version <v> --publish\n" +
        declarer +
        "\n  Relancer ensuite ce job.",
    };
  }
  return {
    fatal: false,
    message: publier
      ? `${inconnus.length} paquet(s) naîtront de cette publication :\n${liste}\n\n` +
        declarer
      : `${inconnus.length} paquet(s) jamais publié(s) — la forge ne pourra pas publier ce lot :\n` +
        `${liste}\n\n  Les faire naître depuis le poste AVANT de pousser le tag, ou publier cette\n` +
        "  version d'ici (`--publish`). La forge refusera tant qu'ils n'existent pas.",
  };
}

/**
 * Les paquets dont la dépréciation reste à poser — ou dont le message a changé.
 *
 * 🔴 Ce que ça évite : un mode de répétition qui rejoue sa liste à l'aveugle ne
 * CONSTATE rien. Il ne peut donc jamais dire « il n'y a plus rien à faire », et
 * l'opérateur qui le relance six mois plus tard ne sait pas s'il regarde un
 * travail à faire ou un travail déjà fait. C'est le même défaut que le dist-tag
 * laissé sans constat rejouable : le geste existait, la mesure non.
 *
 * Le constat porte sur la version `latest` du paquet — celle que reçoit qui
 * écrit `npm install <paquet>`, donc celle dont l'avertissement compte. Une
 * dépréciation posée sans borne de version les couvre toutes ; rejouer le geste
 * est sans effet de bord, ce qui rend un faux « à faire » anodin et un faux
 * « rien à faire » seul dangereux.
 *
 * @param etats - un état par paquet : `{ nom, message, attendu }`, où `message`
 *   est ce que porte le registre (`null` si le paquet n'est pas déprécié)
 * @returns les paquets à traiter, chacun avec le motif
 */
export function depreciationsAFaire(etats) {
  return etats
    .filter(({ message, attendu }) => message !== attendu)
    .map(({ nom, message }) => ({
      nom,
      motif: message ? "message PÉRIMÉ" : "jamais dépréciée",
    }));
}
