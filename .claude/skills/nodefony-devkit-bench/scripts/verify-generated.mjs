#!/usr/bin/env node
/**
 * Banc de VÉRITÉ du code généré — « ce que le scaffold produit tient-il debout ? »
 *
 * Le banc frère (`bench-discoverability.mjs`) mesure la DÉCOUVRABILITÉ : un agent lâché
 * dans une app fraîche trouve-t-il l'outillage ? Celui-ci mesure autre chose, et
 * la distinction est la raison d'être des deux : **le code généré compile-t-il,
 * ses tests passent-ils, et répond-il vraiment en HTTP ?**
 *
 * Pourquoi il existe : jusqu'à sa création, RIEN ne compilait le code produit par
 * `create entity`. Les assertions du dépôt lisent des chaînes dans des fichiers
 * rendus — elles ne peuvent pas voir qu'un échantillon viole son propre schéma
 * Zod, qu'une relation déclarée fait lever l'ORM au démarrage, ou qu'un type
 * généré ne compile pas. Ces trois pannes ont été trouvées par ce protocole,
 * joué à la main, en une seule session. Un protocole qui trouve des bugs mérite
 * d'être rejouable.
 *
 * À lancer AVANT de dire qu'une évolution du scaffold est finie, et après toute
 * modification de : templates, `entityFields.ts`, `engine.ts`, `ResourceController`,
 * ou du DDL de développement.
 *
 * Usage :
 *   node scripts/verify-generated.mjs            # décor ISOLÉ + toutes les étapes
 *   node scripts/verify-generated.mjs --link     # décor lié au checkout (boucle courte)
 *   node scripts/verify-generated.mjs --repack   # force le re-pack des tarballs
 *   node scripts/verify-generated.mjs --keep     # garde l'app témoin (pour fouiller)
 *   node scripts/verify-generated.mjs --no-e2e   # saute le boot réel (plus rapide)
 *
 * Prérequis : le checkout est BUILDÉ (`npm run build`) — les tarballs sont
 * fabriqués depuis le `dist/` local, donc le banc teste ce que tu viens de
 * compiler, mais tel qu'un installeur le reçoit.
 *
 * Sortie : rapport console + code de sortie 1 à la première étape rouge.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { garderDrapeaux } from "./lib/argv.mjs";
import {
  mkdirSync,
  rmSync,
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  copyFileSync,
  renameSync,
  statSync,
  utimesSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertIsolated,
  assertPeerUnique,
  epinglerPairs,
  installFromTarballs,
  packTarballs,
  peerOverrides,
} from "./lib/isolation.mjs";
import { decorRoot } from "./lib/decor-root.mjs";
import { envDecor } from "./lib/env-decor.mjs";
import { needsShell } from "./lib/exec-portable.mjs";
import { extraitEchec, lignesLisibles } from "./lib/extrait-echec.mjs";
import { MOT_DE_PASSE_POSE, TEMOIN, TEMOIN_ADMIN } from "./lib/identites.mjs";
import { PORTES } from "./lib/redteam-portes-mcp.mjs";
import { pullWithRetry } from "../../../../scripts/ci/retry-pull.mjs";
import { createRequire } from "node:module";

/**
 * Le CODE de TOUT le manifeste de l'application témoin — racine ET fragments
 * de `nodefony/config/`.
 *
 * 🔴 Ce banc lisait `nodefony.config.ts` en dur, et il est devenu aveugle le
 * jour où la configuration d'un module est partie dans son fragment : le
 * générateur écrivait bien `ROLE_ADMIN: [… "ROLE_COFFRE"]` dans
 * `nodefony/config/security.ts`, et le banc déclarait le rôle absent. Un banc
 * qui accuse un générateur qui a fait son travail est pire qu'un banc absent.
 *
 * La règle de lecture n'est PAS recopiée ici : on appelle celle du produit,
 * depuis le paquet que l'application a REÇU. Le banc éprouve ainsi, au
 * passage, que ce lecteur est bien exposé par le paquet publié.
 */
function manifesteComplet() {
  // SYNCHRONE, et ce n'est pas un détail de style : `step()` appelle son
  // corps sans l'attendre. Une étape rendue asynchrone verrait son erreur
  // avalée et passerait pour VERTE — un faux vert dans le banc qui existe
  // pour empêcher les faux verts. `require()` d'un module ESM est disponible
  // sans drapeau depuis Node 22.12, et le plancher du dépôt est Node 24.
  const require = createRequire(path.join(APP, "package.json"));
  const { readManifestCode, diskManifestReader } = require("nodefony");
  return readManifestCode(APP, diskManifestReader);
}

/**
 * Racine du dépôt, trouvée en REMONTANT plutôt qu'en comptant les « .. ».
 *
 * Ces scripts vivent dans un skill, et un skill se déplace : un chemin relatif
 * figé casse au premier rangement, sur une erreur (« module introuvable ») qui
 * ne dit pas qu'elle parle d'un déplacement.
 */
function findRepoRoot(from) {
  let dir = from;
  for (let up = 0; up < 8; up += 1) {
    if (existsSync(path.join(dir, "src/nodefony/bin/nodefony"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("racine du dépôt Nodefony introuvable depuis " + from);
}

// 🔴 Avant toute chose : ce banc installe une application complète, la
// compile et la démarre. Un drapeau mal tapé lui faisait dérouler tout ça « au
// cas où » — la même garde protège les trois bancs, depuis une seule
// implémentation.
garderDrapeaux({
  args: process.argv.slice(2),
  connus: ["--database", "--keep", "--link", "--no-e2e", "--repack"],
  aValeur: ["--database"],
  usage: [
    "Banc de vérité du code généré — compile-t-il, teste-t-il, répond-il ?",
    "",
    "  node verify-generated.mjs                  décor ISOLÉ, toutes les étapes",
    "  node verify-generated.mjs --database <m>   le moteur du décor (défaut : sqlite)",
    "",
    "  --link    décor lié au dépôt : boucle courte, verdict AMPUTÉ",
    "  --keep    conserve le décor à la fin (pour inspecter)",
    "  --no-e2e  saute le boot réel et les requêtes HTTP (plus rapide)",
    "  --repack  refabrique les tarballs même s'ils paraissent à jour",
    "",
    "Sorties : 0 toutes les étapes passent · 1 une étape a échoué · 64 usage",
  ].join("\n"),
  avertissement:
    "Rien n'a été lancé — ce banc installe, compile et démarre une application.",
});

const REPO = findRepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const BIN = path.join(REPO, "src/nodefony/bin/nodefony");

/**
 * Décor LIÉ au checkout — boucle courte, verdict amputé.
 *
 * `--link` symlinke les paquets du framework depuis le dépôt : c'est rapide,
 * mais la résolution de modules de Node remonte alors jusqu'aux `node_modules`
 * du monorepo, et l'application témoin TROUVE des paquets qu'elle ne déclare
 * pas. Toute la famille « dépendance manquante du gabarit » devient invisible —
 * mesuré : l'étape production restait verte avec ET sans `@node-rs/argon2`,
 * alors qu'une application réellement installée mourait au boot.
 */
const LINKED = process.argv.includes("--link");

/**
 * Lit une option `--nom valeur` de la ligne de commande.
 *
 * @param {string} nom - l'option, tirets compris.
 * @param {string} defaut - la valeur retenue quand l'option est absente.
 * @returns {string} la valeur.
 */
function option(nom, defaut) {
  const i = process.argv.indexOf(nom);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : defaut;
}

/**
 * Le MOTEUR de base de données de l'application témoin.
 *
 * Il ne se surcharge PAS par une variable d'environnement, et c'est le coeur du
 * sujet : le moteur n'est pas un réglage d'exécution, c'est une décision prise
 * à la CRÉATION de l'application — son compose, son `.env`, ses migrations
 * versionnées. Les entités générées sont portables ; celles écrites avec
 * `--dialect` restent liées à leur moteur. Pointer une application SQLite vers
 * un serveur PostgreSQL ne l'éprouve donc pas : il faut une AUTRE application.
 *
 * C'est aussi pourquoi le decor porte le moteur dans son chemin : deux passes
 * de moteurs differents ne doivent jamais se marcher dessus, ni l'une conserver
 * le decor que l'autre vient d'ecraser.
 */
const DATABASE = option("--database", "sqlite");
const MOTEURS = ["sqlite", "postgres", "mysql", "mariadb", "mongodb"];
/**
 * MongoDB : une application SANS ORM SQL (`@nodefony/mongoose`, pas Drizzle).
 * `create entity` y REFUSE — il n'écrit que des tables —, donc tout ce que ce
 * banc éprouve À TRAVERS des entités générées est sans objet. Ces étapes sont
 * DITES sautées (`sqlOnly`), jamais tues : un saut muet se lirait comme un vert.
 */
const MONGO = DATABASE === "mongodb";
if (!MOTEURS.includes(DATABASE)) {
  process.stderr.write(
    `--database ${DATABASE} inconnu — attendus : ${MOTEURS.join(", ")}\n`,
  );
  process.exit(78);
}

/**
 * Où vit le décor. HORS du dépôt par défaut : la distance fait partie du
 * verdict, elle ne s'obtient pas en interdisant un chemin.
 *
 * Deux gestes, tous deux nécessaires — l'un sans l'autre ne suffit pas : le
 * décor sort du dépôt (sinon la remontée des `node_modules` y ramène) et les
 * paquets s'installent depuis les TARBALLS (sinon le lien rebranche les sources
 * malgré la distance). Le banc de découvrabilité l'avait appris avant nous ;
 * l'implémentation est PARTAGÉE (`lib/isolation.mjs`) et non recopiée — deux
 * copies de « isolé » divergent en silence, chacune passant ses propres contrôles.
 */
/**
 * Le décor vit HORS du dépôt dans les deux modes, et c'est structurel.
 *
 * `--link` le posait dans `REPO/tmp/devkit-verify`, par commodité — un décor
 * qu'on retrouve à côté du code qu'on débogue. Le prix était invisible et
 * total : le `.gitignore` du dépôt ignore `tmp/`, oxlint respecte les
 * `.gitignore` REMONTANTS, et aucune option ne le désactive (`--no-ignore` ne
 * porte que sur `.eslintignore`). L'étape de lint rendait donc
 * « No files found to lint » — le banc entier s'arrêtait là, et jamais un seul
 * mode `--link` n'a pu aller jusqu'au bout.
 *
 * La leçon vaut au-delà d'oxlint : **un décor de banc placé sous un chemin
 * ignoré hérite en silence de règles écrites pour autre chose**. Deux dossiers
 * distincts, pour qu'un run lié n'écrase pas un décor isolé conservé.
 */
const ROOT = decorRoot({ linked: LINKED, database: DATABASE });
const APP = path.join(ROOT, "app");

/**
 * Le module témoin, et son nom NPM.
 *
 * Les deux, parce qu'ils ne coïncident pas : le dossier est `modules/blog`, le
 * paquet `@app/blog` — c'est ce dernier que le Kernel importe et que le
 * manifeste déclare. Confondre les deux est l'erreur qui rend un module
 * introuvable au démarrage, avec un message qui parle de paquet manquant.
 */
const MODULE = "blog";
const MODULE_PKG = `@app/${MODULE}`;
/** Le nom de sa classe exportée — `blog` → `BlogModule`, la règle du générateur. */
const PASCAL_MODULE = MODULE[0].toUpperCase() + MODULE.slice(1);

/**
 * Le controller RÉSERVÉ à une habilitation, et le rôle qu'il exige.
 *
 * Un rôle qu'aucune application générée ne déclare : sinon la hiérarchie
 * attendue serait vraie AVANT le premier geste, et l'étape passerait sur un
 * générateur qui n'a rien fait.
 */
const CONTROLLER_GARDE = "coffre";
const CONTROLLER_GARDE_CLASS = "CoffreController";
const ROLE_GARDE = "ROLE_COFFRE";

/**
 * Les deux PORTES MCP générées (#602) : une locale, une protégée par jeton.
 *
 * Elles sortent de deux branches d'un même gabarit, et ce qui les distingue —
 * l'import de l'émetteur, le service qui publie le document RFC 9728, le
 * `401` — n'est vu par aucune assertion du dépôt : il faut le compiler, le
 * tester, puis le FRAPPER sur un serveur réel.
 */
// Les noms des trois portes : ceux que la red-team frappe — une seule source.
const MCP_LOCAL = PORTES.locale.prefixe;
const MCP_OAUTH = PORTES.protegee.prefixe;
const MCP_MIXTE = PORTES.mixte.prefixe;
/** La red-team des trois portes générées — lancée dans l'app, serveur up. */
const REDTEAM_PORTES_MCP = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "lib",
  "redteam-portes-mcp.mjs",
);

/**
 * Le service témoin, la méthode qui REMPLACE son exemple, et la commande qui
 * l'appelle.
 *
 * Trois générateurs sur sept n'étaient exercés par rien ici (`controller` l'est
 * indirectement par `create module --controller rest`) — et c'est exactement par
 * ce trou qu'un défaut est passé : `create command --service` exigeait la méthode
 * `greet()` du gabarit, que ce même gabarit dit de remplacer. Suivre le conseil
 * cassait la commande. Le banc fait donc le geste que le gabarit RÉCLAME.
 *
 * La méthode d'exemple ne se renomme pas au hasard : un générateur ne doit
 * dépendre d'AUCUN nom de son propre exemple.
 */
const SERVICE = "Report";
const SERVICE_METHOD = "bilan";
/** Le service qui INJECTE le premier — `create service … --inject`. */
const INJECTED_SERVICE = "Facture";
const COMMAND_ACTION = "sync";
const COMMAND_CLASS = "SyncCommand";
/**
 * La variante SERVIE EN DIRECT (`create command --read-state`) : son
 * `readState()` sort d'un bloc conditionnel du gabarit, que seules les
 * assertions de chaînes du dépôt lisent. Ici elle est compilée, lintée et
 * exécutée — avec `--service`, la branche la plus riche (service lu DANS le
 * producteur partagé).
 */
const LIVE_ACTION = "stats";
const LIVE_CLASS = "StatsCommand";

/**
 * Nom complet de la commande générée (`<module>:<action>`), DÉRIVÉ du `super(…)`
 * de l'`index.ts` au moment de la génération — jamais écrit en dur : c'est le
 * générateur qui décide du préfixe, et le banc ne doit pas figer sa décision.
 */
let commandFullName = null;

const keep = process.argv.includes("--keep");
const withE2e = !process.argv.includes("--no-e2e");

/**
 * Entités générées par le banc — choisies pour EXERCER la grammaire, pas pour
 * faire joli. Chaque champ couvre un cas qui a déjà cassé :
 *  - `:unique`      → le 409 (et l'échantillon paramétré qui l'évite au test) ;
 *  - `enum(...)=`   → union TS + `z.enum` + défaut posé côté JS ;
 *  - `int=0`        → défaut numérique (littéral nu, pas une chaîne) ;
 *  - `:index`       → index réellement émis en base ;
 *  - `ref:`         → relation déclarée, et son entité cible enregistrée au test.
 *
 * `Author` et non `User` : une entité nommée `User` entre en collision avec celle
 * du module de sécurité, et l'application ne démarre plus. Le banc ne doit pas
 * échouer sur un piège qu'il ne teste pas.
 *
 * 🔴 Mais NOMMER une entité `User` et en RÉFÉRENCER une sont deux gestes
 * différents, et seul le premier était couvert. `Note` ci-dessous vise l'entité
 * `User` que `create app` POSE lui-même — la relation la plus évidente qu'un
 * débutant écrive, et la seule qui traverse la frontière du framework. Elle ne
 * compilait pas : la table du framework est bâtie depuis une spec calculée, son
 * type ne portait plus aucune colonne, et `.references(() => userTable.id)`
 * tombait en `TS2339`. Viser une entité de l'APPLICATION ne pouvait pas le voir.
 */
const ENTITIES = [
  // `role` : un champ qui porte le nom d'une clé de PROMOTION. Le test généré
  // « anti-promotion » envoyait `role: "admin"` comme champ inconnu ; sur une
  // entité qui déclare `role`, la valeur tombait hors énumération et le test
  // naissait rouge (banc de découvrabilité, tâche 45 : trois agents sur trois).
  [
    "Author",
    "email:string:unique",
    "name:string",
    "role:enum(reader,editor)=reader",
  ],
  [
    "Post",
    "title:string:unique",
    "status:enum(draft,published)=draft",
    "views:int=0",
    "slug:string:index",
    "author:ref:Author",
  ],
  // Tailles de colonne et index de table — la moitié d'un schéma réel. Chacun de
  // ces champs a produit une entité cassée avant d'être couvert ici : un
  // échantillon de test qui violait le schéma de sa propre entité (décimal et
  // caractère fixe), et une référence dont le type ne correspondait pas à la clé
  // visée — invisible tant qu'on lit les fichiers rendus au lieu de les exécuter.
  [
    "Invoice",
    "reference:string(40):unique",
    "currency:char(3)",
    "amount:decimal(12,2)",
    "trace:uuid",
    "author:ref:Author",
    "--index",
    "author,createdAt",
    "--unique",
    "reference,currency",
  ],
  // La référence qui traverse la frontière du FRAMEWORK : `User` n'est pas une
  // entité du banc, c'est celle que `create app` pose dans toute application.
  ["Note", "body:string", "owner:ref:User"],
  // Une entité qui se désigne ELLE-MÊME — l'arbre (catégories, fils de
  // discussion, incidents rattachés). Son fichier d'entité compilait ; ses
  // TESTS importaient et enregistraient l'entité une seconde fois comme parent
  // (`TS2300`), ce qu'aucune assertion sur le rendu ne voyait.
  ["Category", "name:string", "parent:ref:Category?"],
  // Les DEUX suivantes sont émises pour PostgreSQL, et c'est indispensable : en
  // SQLite, une clé `uuid` et une colonne texte sont le MÊME type, si bien qu'une
  // référence mal typée y est indétectable. La sonde de cohérence FK ↔ PK ne peut
  // donc mordre que sur un moteur qui distingue les deux. Aucune base n'est
  // requise — Drizzle déclare ces types sans se connecter.
  // `--no-tests` : leurs tests s'exécuteraient sur la base SQLite en mémoire de
  // l'application, avec un schéma PostgreSQL — un échec qui ne dirait rien du
  // générateur. Ces deux entités ne servent qu'à faire LIRE leurs types.
  ["PgAuthor", "email:string:unique", "--dialect", "postgres", "--no-tests"],
  [
    "PgInvoice",
    "reference:string(40):unique",
    "currency:char(3)",
    "amount:decimal(12,2)",
    "author:ref:PgAuthor",
    "--dialect",
    "postgres",
    "--no-tests",
    "--no-controller",
  ],
];

/**
 * Le MÊME banc sur MongoDB : la grammaire entière, SANS les options SQL, que
 * le générateur y refuse (`--index`, `--unique`, `--dialect`). Les références
 * visent une entité du banc ET `User` — l'identité que `create app` pose sur
 * Mongoose, dont la clé est un ObjectId comme celle de toute entité document.
 */
const MONGO_ENTITIES = [
  // `role` : un champ qui porte le nom d'une clé de PROMOTION. Le test généré
  // « anti-promotion » envoyait `role: "admin"` comme champ inconnu ; sur une
  // entité qui déclare `role`, la valeur tombait hors énumération et le test
  // naissait rouge (banc de découvrabilité, tâche 45 : trois agents sur trois).
  [
    "Author",
    "email:string:unique",
    "name:string",
    "role:enum(reader,editor)=reader",
  ],
  [
    "Post",
    "title:string:unique",
    "status:enum(draft,published)=draft",
    "views:int=0",
    "slug:string:index",
    "tags:json?",
    "author:ref:Author",
  ],
  [
    "Invoice",
    "reference:string(40):unique",
    "currency:char(3)",
    "amount:decimal(12,2)",
    "trace:uuid",
    // Facultative : le test e2e généré y éprouve la remise à `null` à la
    // suppression du parent — `Post.author`, obligatoire, en éprouve le refus.
    "author:ref:Author?",
  ],
  ["Note", "body:string", "owner:ref:User"],
  ["Category", "name:string", "parent:ref:Category?"],
];

/**
 * Sonde de cohérence FK ↔ PK, écrite dans l'application témoin par le banc.
 *
 * Drizzle expose la configuration réelle d'une table (`getTableConfig`) : on y
 * lit le type de la colonne de référence et celui de la clé primaire visée. S'ils
 * divergent, aucune jointure SQL ne s'exécutera — et rien d'autre dans ce banc ne
 * le remarquerait.
 */
const FK_TYPE_PROBE = `import { describe, it, expect } from "vitest";
import { getTableConfig } from "drizzle-orm/pg-core";
import { pgAuthorTable } from "../nodefony/entity/PgAuthor";
import { pgInvoiceTable } from "../nodefony/entity/PgInvoice";

/** Type SQL réel d'une colonne, tel que Drizzle le déclare au moteur. */
const columnType = (table: unknown, name: string): string => {
  const config = getTableConfig(table as Parameters<typeof getTableConfig>[0]);
  const column = config.columns.find((c) => c.name === name);
  if (!column) throw new Error(\`colonne « \${name} » absente de \${config.name}\`);
  return column.getSQLType();
};

describe("une référence porte le type de la clé qu'elle vise", () => {
  it("PgInvoice.author correspond à PgAuthor.id", () => {
    // Avec une colonne texte face à une clé \`uuid\`, PostgreSQL refuse la
    // jointure : « operator does not exist: text = uuid ». L'ORM, lui, continue
    // de charger la relation — il procède par requêtes paramétrées — donc rien
    // d'autre dans ce banc ne le verrait.
    expect(columnType(pgInvoiceTable, "author")).toBe(
      columnType(pgAuthorTable, "id"),
    );
  });

  it("les tailles déclarées sont bien celles émises", () => {
    // Un \`char(3)\` qui sortirait en 255 passerait toutes les autres épreuves.
    expect(columnType(pgInvoiceTable, "currency")).toBe("char(3)");
    expect(columnType(pgInvoiceTable, "reference")).toBe("varchar(40)");
    expect(columnType(pgInvoiceTable, "amount")).toBe("numeric(12, 2)");
  });
});
`;

/**
 * Sonde de PORTABILITÉ, écrite dans l'application témoin par le banc.
 *
 * Une entité générée sans `--dialect` est une DESCRIPTION : aucun moteur n'y est
 * figé, et chaque connecteur en décline sa table au démarrage. Ce que la sonde
 * exige, sans aucune base : pas un import de `drizzle-orm/<moteur>-core` dans le
 * fichier, et les TROIS tables déclinées, sous les mêmes colonnes. Une table
 * native (le gabarit revenu en arrière) n'a pas de `.table()` : la sonde tombe.
 * `User` en est : c'est l'entité que `create app` pose, et la cible de la
 * première relation qu'une application écrit.
 */
const PORTABLE_ENTITIES = [
  "User",
  "Author",
  "Post",
  "Invoice",
  "Note",
  "Category",
];
/**
 * Le service généré suit la base ENREGISTRÉE — il ne garde pas celle d'avant.
 *
 * `get<Entité>Service()` gardait à vie le service bâti sur la première base vue.
 * Un test qui ouvre une base par cas (`beforeEach`) parlait dès le deuxième à
 * une base fermée — « The database connection is not open », sans un mot sur la
 * cause. Banc de découvrabilité, tâche 45 : un agent a jeté son test d'exclusion
 * plutôt que de comprendre. Les tests générés ne le voyaient pas : ils ouvrent
 * leur propre connecteur, jamais `default`.
 */
/**
 * Sonde #785 — une écriture REST arrive aux abonnés de la socket générée par
 * `create controller NoteLive --kind realtime --entity Note`, sur le serveur
 * RÉEL. Le test unitaire généré prouve le relais ; lui seul ne voit pas qu'il
 * est BRANCHÉ au démarrage (`onPostReady`) dans un worker de production —
 * un relais jamais construit laisse la socket muette, tests unitaires verts.
 */
const NOTE_LIVE_PROBE = `import { describe, it, expect } from "vitest";
import { csrfHeaders, runningAppPort } from "nodefony/testing";
import { NodefonySocket } from "nodefony/client";
import { adminLogin } from "./e2e.setup";
import { noteSample } from "../nodefony/entity/Note";

describe("sonde #785 — POST /api/notes arrive sur note:events", () => {
  it("un abonné reçoit la création, sans la redemander", async () => {
    const base = \`http://127.0.0.1:\${runningAppPort()}\`;
    const auth = await csrfHeaders(base, await adminLogin());
    const res = await fetch(\`\${base}/nodefony/user/api/me\`, {
      headers: auth,
    });
    const me: unknown = await res.json();
    const owner =
      typeof me === "object" && me !== null && "id" in me ? me.id : undefined;
    if (typeof owner !== "string" && typeof owner !== "number") {
      throw new Error("identité illisible sur /nodefony/user/api/me");
    }

    const socket = new NodefonySocket({
      url: \`\${base.replace(/^http/u, "ws")}/api/note-live/realtime\`,
      headers: { cookie: auth["cookie"] ?? "", origin: base },
    });
    const received = new Promise<unknown>((resolve) => {
      socket.on("note:events", resolve);
    });
    await socket.connect();
    socket.subscribe("note:events");
    // L'accusé d'abonnement, pas un délai : sans lui, la création pourrait
    // partir avant que le serveur ait inscrit l'abonné.
    await socket.whenSubscribed("note:events");

    const created = await fetch(\`\${base}/api/notes\`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify(noteSample(785, { User: owner })),
    });
    expect(created.status).toBe(201);
    expect(await received).toMatchObject({ type: "created" });
    socket.disconnect();
  });
});
`;

const SERVICE_REBIND_PROBE = `import { describe, it, expect } from "vitest";
import { DrizzleOrm } from "@nodefony/drizzle";
import { entityRegistry, ormRegistry } from "@nodefony/orm-core";
import { AuthorEntity } from "../nodefony/entity/Author";
import { getAuthorService } from "../nodefony/service/AuthorService";

async function open(): Promise<DrizzleOrm> {
  entityRegistry.register({ ...AuthorEntity, connector: "default" });
  const orm = new DrizzleOrm("default", { filename: ":memory:" });
  await orm.connect();
  return orm;
}

async function close(orm: DrizzleOrm): Promise<void> {
  await orm.disconnect();
  entityRegistry.unregister("Author", "default");
  ormRegistry.unregister("default");
}

describe("service généré — une base par cas", () => {
  it("le service suit la base enregistrée, pas celle du cas précédent", async () => {
    const first = await open();
    expect(await getAuthorService().count()).toBe(0);
    await close(first);
    const second = await open();
    expect(await getAuthorService().count()).toBe(0);
    await close(second);
  });
});
`;

const PORTABILITY_PROBE = `import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { getTableConfig as mysqlConfig } from "drizzle-orm/mysql-core";
import { getTableConfig as pgConfig } from "drizzle-orm/pg-core";
import { getTableConfig as sqliteConfig } from "drizzle-orm/sqlite-core";
${PORTABLE_ENTITIES.map((n) => `import { ${n.charAt(0).toLowerCase()}${n.slice(1)}Table } from "../nodefony/entity/${n}";`).join("\n")}

const ENTITIES = {
${PORTABLE_ENTITIES.map((n) => `  ${n}: ${n.charAt(0).toLowerCase()}${n.slice(1)}Table,`).join("\n")}
};

/** Noms des colonnes en base, triés — ce qui doit être le MÊME sur chaque moteur. */
const names = (config: { columns: { name: string }[] }): string[] =>
  config.columns.map((c) => c.name).sort();

describe("les entités générées sont PORTABLES", () => {
  for (const [name, entity] of Object.entries(ENTITIES)) {
    it(\`\${name} : aucun moteur figé, trois tables sous les mêmes colonnes\`, () => {
      const source = readFileSync(\`nodefony/entity/\${name}.ts\`, "utf8");
      expect(source).not.toMatch(/drizzle-orm\\/(sqlite|pg|mysql)-core/u);
      const sqlite = names(sqliteConfig(entity.table("sqlite")));
      expect(sqlite.length).toBeGreaterThan(1);
      expect(names(pgConfig(entity.table("postgres")))).toEqual(sqlite);
      expect(names(mysqlConfig(entity.table("mysql")))).toEqual(sqlite);
    });
  }
});
`;

const steps = [];
let failed = false;

/** Joue une étape, la chronomètre, et retient son verdict. */
/**
 * Une étape qui n'existe que sur un moteur SQL — un autre dialecte, une clé
 * étrangère face à sa clé primaire, des migrations, le contrat de TABLE de
 * `User` : rien de tout cela n'existe sur MongoDB.
 *
 * Sur MongoDB elle est ANNONCÉE sautée, avec sa raison, et le rapport la porte
 * (`skipped`) : un banc qui tairait ce qu'il n'a pas regardé délivrerait un
 * vert que personne n'a mérité.
 */
function sqlOnly(label, why, run) {
  if (!MONGO) return step(label, why, run);
  skipStep(
    label,
    "sans objet sur MongoDB — étape propre au SQL (dialecte, clé étrangère, migrations, contrat de table)",
    "MongoDB",
  );
}

/**
 * Une étape qui ouvre une base SQLite EN MÉMOIRE — la seule que les tests
 * générés ouvrent eux-mêmes (le gabarit de test n'éprouve la couche données
 * qu'en `dialect === "sqlite"`). Sur un moteur serveur, le pilote SQLite n'est
 * pas installé : l'étape est DITE sautée. La propriété qu'elle prouve ne
 * dépend pas du moteur — le décor SQLite la porte pour les trois.
 */
function sqliteOnly(label, why, run) {
  if (DATABASE === "sqlite") return step(label, why, run);
  skipStep(
    label,
    `sans objet sur ${DATABASE} — la sonde ouvre une base SQLite en mémoire, dont le pilote n'est installé qu'au décor sqlite (qui la porte)`,
    DATABASE,
  );
}

/** Annonce une étape sautée, avec sa raison, et la porte au rapport (`skipped`). */
function skipStep(label, reason, skipped) {
  if (failed) return;
  process.stdout.write(`\n━━ ${label}\n   ⏭ ${reason}\n`);
  steps.push({ label, ok: true, ms: 0, skipped, commands: [] });
}

/**
 * Le moteur de conteneurs Linux est-il là ? `null` s'il l'est, sinon la
 * raison — CONSTATÉE en le questionnant, jamais déduite du système : les
 * runners macOS n'ont pas docker, ceux de Windows n'exécutent que des
 * conteneurs Windows, et un poste Linux peut très bien ne pas l'avoir.
 */
function linuxContainersMissing() {
  const info = spawnSync("docker", ["info", "--format", "{{.OSType}}"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  if (info.status !== 0) return "docker absent ou arrêté";
  if (info.stdout.trim() !== "linux") {
    return `docker n'exécute pas de conteneurs Linux (${info.stdout.trim()})`;
  }
  const compose = spawnSync("docker", ["compose", "version"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  return compose.status === 0 ? null : "docker compose absent";
}

/**
 * Une étape qui exige des conteneurs Linux. Sans eux, elle est DITE sautée,
 * avec sa raison, jamais tue — et refusée si `NF_DEVKIT_REQUIRE_DOCKER=1` :
 * là où la capacité est promise (job Linux de l'intégration continue), un
 * saut serait un trou.
 */
function containersOnly(label, why, run) {
  if (failed) return;
  const missing = linuxContainersMissing();
  if (missing === null) return step(label, why, run);
  if (process.env.NF_DEVKIT_REQUIRE_DOCKER === "1") {
    return step(label, why, () => {
      throw new Error(
        `${missing} — or NF_DEVKIT_REQUIRE_DOCKER=1 exige cette étape ici`,
      );
    });
  }
  skipStep(label, `NON ÉPROUVÉ : ${missing}`, missing);
}

function step(label, why, run) {
  if (failed) return;
  process.stdout.write(`\n━━ ${label}\n   ${why}\n`);
  const started = process.hrtime.bigint();
  stepCommands = [];
  try {
    run();
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    steps.push({ label, ok: true, ms, commands: stepCommands });
    process.stdout.write(`   ✅ ${Math.round(ms)} ms\n`);
  } catch (error) {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    steps.push({
      label,
      ok: false,
      ms,
      error: String(error.message ?? error),
      commands: stepCommands,
    });
    process.stdout.write(
      `   ❌ ${String(error.message ?? error).slice(0, 400)}\n`,
    );
    failed = true;
  }
}

/**
 * Ports DÉDIÉS à l'application témoin.
 *
 * Sans eux, le banc se fait piéger par n'importe quel serveur Nodefony déjà en
 * marche : `--detach --wait` sonde les ports par défaut, l'AUTRE serveur répond,
 * la readiness est déclarée — et tous les tests interrogent alors une
 * application qui n'est pas celle qu'on teste. Le symptôme est un 404 partout,
 * y compris sur les routes du gabarit, ce qui envoie chercher très loin d'ici.
 */
const PORTS = { NF_PORT: "5361", NF_PORT_HTTPS: "5362" };

/** Exécute une commande dans l'app témoin, en faisant remonter sa sortie si elle échoue. */
/**
 * Commandes lancées par l'étape en cours — chacune avec son code et son BILAN.
 * Rattachées à l'étape dans `report.json` : un banc vert ne disait jusqu'ici
 * rien de ce que ses commandes avaient rendu, et un test SAUTÉ passait pour vert.
 */
let stepCommands = [];
/** Numéro de la commande — nomme son journal complet (`journaux/NN-….log`). */
let commandSeq = 0;

/**
 * La sortie sans ses codes de couleur ANSI.
 *
 * À appliquer AVANT toute regex sur une sortie de commande : en intégration
 * continue (`FORCE_COLOR`), un code de couleur s'intercale entre deux mots, et
 * un motif écrit sur le texte lu à l'écran ne mord plus — l'étape tombe en CI et
 * passe en local, pour une raison qui n'est pas dans le produit.
 */
function withoutAnsi(text) {
  return text.replace(new RegExp(String.raw`\u001b\[[0-9;]*m`, "gu"), "");
}

/**
 * Le bilan d'une sortie, en quelques lignes — ce qu'un lecteur doit voir sans
 * ouvrir le journal complet : le compte vitest (passés, échoués, SAUTÉS), les
 * fichiers sautés, l'installation npm. Rien d'autre : la sortie entière est sur
 * disque, et un journal de banc qui recopierait tout ne se lirait plus.
 */
function bilanDe(out) {
  const plain = withoutAnsi(out);
  return plain
    .split("\n")
    .map((l) => l.trim())
    .filter(
      (l) =>
        /^(Test Files|Tests)\s+\d/u.test(l) ||
        /^↓ .*skipped/u.test(l) ||
        /^(added|removed|changed|up to date)\b.*packages?/u.test(l),
    )
    .slice(0, 6);
}

/**
 * Télécharge l'image d'un service compose, en réessayant une panne réseau
 * passagère (`scripts/ci/retry-pull.mjs`, règle partagée avec la CI) ; toute autre faute échoue tout de suite,
 * par `run`, qui journalise et nomme la commande.
 */
function pullImage(compose, service, env) {
  const args = [...compose, "pull", service];
  const { status } = pullWithRetry(() => {
    const res = spawnSync("docker", args, {
      cwd: APP,
      encoding: "utf8",
      timeout: 600_000,
      env: envDecor(PORTS, env),
    });
    return {
      status: res.status,
      output: `${res.stdout ?? ""}${res.stderr ?? ""}`,
    };
  });
  // Échec définitif : un dernier essai par `run`, pour le journal et le
  // message nommé que porte toute autre commande du banc.
  if (status !== 0) run("docker", args, APP, env);
}

function run(cmd, args, cwd = APP, env = {}, expected = 0) {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    timeout: 600_000,
    env: envDecor(PORTS, env),
    // `npm` sous Windows est un `.cmd` : sans shell, Node rend `ENOENT` — un
    // message qui accuse une installation absente. Cf `lib/exec-portable.mjs`.
    shell: needsShell(cmd),
  });
  const sortie = `${res.stdout ?? ""}${res.stderr ?? ""}`.trim();
  // La commande, lisible : le chemin du binaire du framework se lit mal.
  const shown = [cmd === process.execPath ? "node" : cmd, ...args]
    .map((a) => (a === BIN ? "nodefony" : a))
    .join(" ");
  commandSeq += 1;
  const journalComplet = path.join(
    ROOT,
    "journaux",
    `${String(commandSeq).padStart(2, "0")}-${shown.replace(/[^\w.-]+/gu, "_").slice(0, 60)}.log`,
  );
  try {
    mkdirSync(path.dirname(journalComplet), { recursive: true });
    writeFileSync(journalComplet, `$ ${shown}\n(cwd ${cwd})\n\n${sortie}\n`);
  } catch {
    /* le décor a pu être démonté — le bilan reste affiché */
  }
  const bilan = bilanDe(sortie);
  stepCommands.push({
    command: shown,
    status: res.status,
    bilan,
    log: journalComplet,
  });
  process.stdout.write(
    `   · $ ${shown.length > 90 ? `${shown.slice(0, 87)}…` : shown} → code ${res.status}\n` +
      bilan.map((l) => `       ${l}\n`).join(""),
  );
  if (res.status !== expected) {
    const out = sortie;
    // La sortie ENTIÈRE sur disque avant tout filtrage — l'affichage, lui, ne
    // peut pas tout porter. Vécu : le lanceur du framework refusait la readiness
    // en NOMMANT le module qui manquait, puis un moteur de test écrivait sa
    // propre pile par-dessus ; garder « la fin » ne montrait plus que la pile,
    // et le diagnostic — produit, exact — n'atteignait aucun lecteur. C'est
    // `extraitEchec` qui choisit maintenant quoi montrer : la cause d'abord.
    const journal = path.join(ROOT, "echec.log");
    try {
      writeFileSync(journal, `$ ${cmd} ${args.join(" ")}\n\n${out}\n`);
    } catch {
      /* le décor a pu être démonté — le message reste utile sans le fichier */
    }
    throw new Error(
      `${cmd} ${args.join(" ")} → code ${res.status}` +
        (expected !== 0 ? ` (attendu : ${expected})` : "") +
        ` (sortie entière : ${journal})\n${extraitEchec(out)}`,
    );
  }
  return res.stdout ?? "";
}

process.stdout.write(
  "Banc de vérité du code généré — le scaffold produit-il du code qui tient ?\n",
);

/** Constat d'isolation du décor — repris dans le rapport, `null` tant qu'il n'est pas monté. */
let isolation = null;

step(
  LINKED
    ? "décor : application témoin LIÉE au checkout"
    : "décor : application témoin ISOLÉE, installée depuis les tarballs",
  LINKED
    ? "`--link` pointe vers ce que tu viens de compiler — mais masque toute dépendance manquante."
    : "Ce qu'un installeur npm reçoit, et rien de plus : hors du dépôt, paquets dépaquetés.",
  () => {
    rmSync(ROOT, { recursive: true, force: true });
    mkdirSync(ROOT, { recursive: true });
    run(
      process.execPath,
      [
        BIN,
        "create",
        "app",
        "app",
        "--preset",
        "complete",
        // Le témoin naît avec un FRONT, et c'est `vue` — pas par préférence :
        // le compilateur de composants monofichiers TRANSFORME le gabarit
        // (un `src="/…"` littéral y devient un import d'asset du bundle),
        // là où Angular garde son template dans une chaîne TypeScript et où
        // JSX laisse la chaîne intacte. C'est donc le front où le build de
        // production dit quelque chose que le mode développement ne dit pas —
        // vécu sur la vitrine du dépôt, cassée depuis sa création et invisible
        // jusqu'au premier build (`606add6c`).
        //
        // Rien d'autre à câbler : le `npm run build` de l'application générée
        // enchaîne déjà `nodefony frontend:build` dès qu'un front existe
        // (`templates/app/base/package.json.tpl:14`). L'étape « build » de ce
        // banc bâtit donc le front sans une ligne de plus.
        "--frontend",
        "vue",
        // Le moteur est un argument de CRÉATION, pas d'exécution : c'est lui
        // qui décide du dialecte dans lequel les entités seront écrites.
        "--database",
        DATABASE,
        // La démo (#747) : un module privé `modules/demo` qui porte sa zone à
        // jeton par surcharge `module-security`. Le témoin la reçoit pour que
        // son contenu soit compilé, testé et APPELÉ comme le reste.
        "--demo",
        ...(LINKED ? ["--link"] : []),
        // 🔴 En décor ISOLÉ, le scaffold ne doit PAS installer : ses dépendances
        // `@nodefony/*` ne sont publiées nulle part (#175), son `npm install`
        // part donc sur le registre et rend 404. C'est `installFromTarballs`,
        // deux lignes plus bas, qui installe — depuis les tarballs, ce qui est
        // tout l'objet de ce décor.
        //
        // Cet appel était là depuis toujours et ne se voyait pas : `create app`
        // rendait 0 sur une installation ratée, le banc enchaînait, et la
        // réécriture en `file:` réparait tout après coup. `103d688a` a rendu
        // l'échec FATAL — il n'a rien cassé, il a montré que ce décor
        // s'appuyait sur une tolérance. En `--link`, l'install du scaffold est
        // légitime : les chemins `file:` visent le checkout, ils résolvent.
        ...(LINKED ? [] : ["--no-install"]),
        "--yes",
      ],
      ROOT,
    );
    if (LINKED) {
      // `--link` symlinke les paquets du framework, mais npm ne hisse PAS leurs
      // dépendances dans l'app : `drizzle-orm` peut manquer, et le typecheck
      // d'une entité échoue sur un import introuvable. Ce n'est pas un défaut du
      // code généré — on le neutralise pour mesurer ce qu'on veut mesurer.
      //
      // Les dépendances de PAIR ne se rattrapent pas ainsi : elles s'installent
      // des DEUX côtés du lien, en deux exemplaires que TypeScript refuse
      // d'unifier. On les épingle donc sur l'exemplaire du dépôt, par un
      // `overrides` DÉRIVÉ de ce qui y est installé — jamais d'une liste écrite
      // à la main, qui se périmerait au premier relèvement sans rien dire.
      const manifestesFramework = [
        path.join(REPO, "src/nodefony/package.json"),
        ...(existsSync(path.join(REPO, "src/packages/@nodefony"))
          ? readdirSync(path.join(REPO, "src/packages/@nodefony")).map((n) =>
              path.join(REPO, "src/packages/@nodefony", n, "package.json"),
            )
          : []),
      ].filter((p) => existsSync(p));
      const versions = peerOverrides(REPO, manifestesFramework);
      if (Object.keys(versions).length > 0) {
        const { directes, indirectes } = epinglerPairs(APP, versions);
        process.stdout.write(
          `   décor lié : ${Object.keys(versions).length} pair(s) épinglée(s) sur le dépôt ` +
            `(${directes.length} déclarée(s) par l'app, ${indirectes.length} en overrides)\n`,
        );
      }
      // `drizzle-orm` est LIÉ à l'exemplaire du dépôt — celui que résolvent les
      // paquets liés —, jamais réinstallé. Deux raisons, payées toutes deux :
      // un littéral (`drizzle-orm@0.45.2`) a survécu au relèvement en 0.45.3
      // et rouvert le doublon ; puis, à version ÉGALE, deux copies physiques
      // refusent toujours de compiler ensemble — les colonnes Drizzle sont des
      // classes à membres privés, que TypeScript compare par identité.
      run("npm", [
        "install",
        `drizzle-orm@file:${path.join(REPO, "node_modules", "drizzle-orm")}`,
        "--no-audit",
        "--no-fund",
      ]);

      // 🔴 CONSTATER, pas supposer. L'épinglage ci-dessus peut échouer sans un
      // mot — une pair déclarée par un paquet non lié, un `overrides` qu'npm
      // écarte. Sans cette sonde, l'échec se manifesterait douze étapes plus
      // loin, à la compilation, sous les traits d'un défaut du code GÉNÉRÉ.
      const pairs = assertPeerUnique(REPO, APP);
      for (const f of pairs.facts) process.stdout.write(`   ${f}\n`);
      if (!pairs.ok) {
        throw new Error(
          "décor LIÉ défaillant : une dépendance de pair existe en deux " +
            "exemplaires. Ce n'est PAS un défaut du code généré — npm ne hisse " +
            "pas les dépendances des paquets atteints par un lien `file:`. " +
            "Rejouer en décor ISOLÉ (sans --link) pour obtenir un verdict.",
        );
      }
    } else {
      installFromTarballs(
        APP,
        packTarballs(REPO, process.argv.includes("--repack")),
      );
      // Le geste que `create app --no-install` NOMME : « installe, puis
      // scaffold:sync ». Il pose ce que livrent les paquets installés
      // (`nodefony.contribute`) — le realm et les thèmes Keycloak que le
      // compose monte. Sans lui, le témoin n'est PAS l'application que
      // l'utilisateur reçoit : elle les a dès sa création.
      run(process.execPath, [BIN, "scaffold:sync"]);
      // L'autre geste nommé : `ai:sync`, qui pose les pointeurs de skills que
      // `create app` pose de lui-même après SON installation. Sans eux, `doctor`
      // refuse le témoin (« skills sans pointeur → nodefony upgrade ») — à
      // raison : l'application reçue par l'utilisateur les porte.
      run(process.execPath, [BIN, "ai:sync"]);
    }

    // L'isolation se CONSTATE avant la première mesure : mieux vaut aucun
    // verdict qu'un verdict rendu sur un décor mieux servi que l'utilisateur.
    isolation = assertIsolated(REPO, APP);
    for (const f of isolation.facts) process.stdout.write(`   ${f}\n`);
    if (!LINKED && !isolation.ok) {
      throw new Error(
        "décor NON isolé — une dépendance manquante du gabarit resterait invisible",
      );
    }
    if (LINKED) {
      process.stdout.write(
        "   ⚠️  décor LIÉ (--link) : les dépendances du monorepo restent " +
          "atteignables — aucune dépendance manquante n'est détectable ici\n",
      );
    }
  },
);

if (DATABASE === "postgres" || DATABASE === "mysql" || DATABASE === "mariadb") {
  step(
    "la base de DÉVELOPPEMENT part VIDE (moteur serveur)",
    "Une base serveur survit au décor : son historique d'un run passé fausse l'adoption et les migrations.",
    // Le dossier de l'application est neuf à chaque run ; la base `app` du
    // serveur, elle, PERSISTE. Constaté : un historique `nodefony_migrations`
    // vieux d'un mois y faisait refuser `orm:migrate:baseline` (« modifiée après
    // coup ») — un verdict sur le décor, lu comme un défaut du générateur. À la
    // forge les conteneurs sont neufs et l'étape ne change rien ; en local, elle
    // est ce qui rend le run rejouable. Les gestes sont ceux du PRODUIT : vider,
    // puis rejouer ce que `create app` fait sur une base neuve — écrire la
    // migration initiale (qu'une base sale lui a fait REFUSER : constaté en
    // MySQL, aucun `0000_init`) et l'appliquer. L'état de la forge.
    // Le décor installe sans CONSTRUIRE ; or `orm:*` boote l'application et
    // refuse un projet non bâti (« NON CONSTRUIT ») — d'où le build d'abord.
    () => {
      run("npm", ["run", "build"]);
      run(process.execPath, [BIN, "orm:reset", "--yes", "--drop-accounts"]);
      const dir = path.join(
        APP,
        "migrations",
        DATABASE === "mariadb" ? "mysql" : DATABASE,
      );
      const versioned =
        existsSync(dir) && readdirSync(dir).some((f) => f.endsWith(".sql"));
      if (!versioned) {
        run(process.execPath, [BIN, "orm:generate", "--name", "init"]);
      }
      run(process.execPath, [BIN, "orm:migrate"]);
    },
  );
}

step(
  "un SERVICE, puis la COMMANDE qui l'appelle — exemple REMPLACÉ",
  "Le geste que le gabarit RÉCLAME, et qu'un générateur punissait : suivre son conseil le cassait.",
  // Le service visé est DÉSIGNÉ (`--service <Nom>`), il n'est plus déduit de
  // l'ordre du disque. Cette étape reposait sur « le dossier n'existe pas
  // encore, donc le premier service trouvé est forcément le nôtre » — un
  // présupposé que la première application livrant deux services d'exemple a
  // suffi à casser : le générateur choisissait alors le premier
  // ALPHABÉTIQUEMENT, et l'assertion ci-dessous ne mesurait plus rien de ce
  // qu'elle prétend. Un banc ne doit pas dépendre d'un ordre de répertoire.
  () => {
    run(process.execPath, [BIN, "create", "service", SERVICE, "--yes"]);
    const svcFile = path.join(
      APP,
      "nodefony",
      "service",
      `${SERVICE}Service.ts`,
    );
    const ifaceFile = path.join(
      APP,
      "nodefony",
      "interfaces",
      `I${SERVICE}Service.ts`,
    );
    // « Exemple de méthode métier — à remplacer par la vôtre » : on le fait, dans
    // la classe ET dans son interface — sinon ce n'est plus le même contrat, et
    // le typecheck de l'étape suivante le dirait à notre place.
    for (const file of [svcFile, ifaceFile]) {
      const before = readFileSync(file, "utf8");
      const after = before.replaceAll("greet(", `${SERVICE_METHOD}(`);
      if (after === before) {
        throw new Error(
          `méthode d'exemple introuvable dans ${path.basename(file)} — ` +
            "le gabarit a changé de forme, et cette étape ne mesure plus rien",
        );
      }
      writeFileSync(file, after, "utf8");
    }

    run(process.execPath, [
      BIN,
      "create",
      "command",
      COMMAND_ACTION,
      "--service",
      `${SERVICE}Service`,
      "--yes",
    ]);

    // La variante EN DIRECT, sur le même service : jamais posée par défaut
    // (ADR-0013 §7), demandée ici explicitement.
    run(process.execPath, [
      BIN,
      "create",
      "command",
      LIVE_ACTION,
      "--service",
      `${SERVICE}Service`,
      "--read-state",
      "--yes",
    ]);
    const live = readFileSync(
      path.join(APP, "nodefony", "command", `${LIVE_CLASS}.ts`),
      "utf8",
    );
    if (!live.includes("override async readState(")) {
      throw new Error(
        "--read-state n'a pas posé readState() — la variante en direct n'existe pas",
      );
    }
    if (!live.includes(`.${SERVICE_METHOD}(`)) {
      throw new Error(
        `la commande en direct n'appelle pas « ${SERVICE_METHOD}() »`,
      );
    }

    // Un SECOND service, injecté par le premier. Le geste que le banc de
    // découvrabilité a mesuré ROUGE : sans exemple ACTIF, l'agent passe
    // exclusivement par `container.get`, et sa dépendance n'est ni déclarée ni
    // ordonnée. Ici l'appel généré porte sur la méthode RENOMMÉE — donc il
    // prouve, comme la commande, que le générateur cherche au lieu de supposer.
    run(process.execPath, [
      BIN,
      "create",
      "service",
      INJECTED_SERVICE,
      "--inject",
      `${SERVICE}Service`,
      "--yes",
    ]);
    const injected = readFileSync(
      path.join(APP, "nodefony", "service", `${INJECTED_SERVICE}Service.ts`),
      "utf8",
    );
    if (!injected.includes(`@Inject("${SERVICE}Service")`)) {
      throw new Error(
        "le service généré n'injecte rien par le constructeur — `--inject` a-t-il été honoré ?",
      );
    }
    if (!injected.includes(`.${SERVICE_METHOD}()`)) {
      throw new Error(
        `le service injecté n'est jamais APPELÉ (${SERVICE_METHOD}) — ` +
          "une dépendance déclarée et non lue ne compile pas, et ne montre rien",
      );
    }

    const generated = readFileSync(
      path.join(APP, "nodefony", "command", `${COMMAND_CLASS}.ts`),
      "utf8",
    );
    if (!generated.includes(`.${SERVICE_METHOD}(`)) {
      throw new Error(
        `la commande n'appelle pas « ${SERVICE_METHOD}() » — ` +
          "le générateur a-t-il CHERCHÉ la méthode, ou l'a-t-il supposée ?",
      );
    }
    if (/\bgreet\b/u.test(generated)) {
      throw new Error(
        "la commande appelle « greet » : le générateur exige encore son propre exemple",
      );
    }

    // Un controller RÉSERVÉ à une habilitation — la seule voie par laquelle la
    // garde de rôle générée est COMPILÉE quelque part. Elle sort d'un bloc
    // conditionnel du gabarit (import compris) : les assertions de chaînes du
    // dépôt la lisent, personne ne la compile, et un décorateur importé de
    // nulle part passerait tous les contrôles jusqu'à l'application de
    // l'utilisateur.
    run(process.execPath, [
      BIN,
      "create",
      "controller",
      CONTROLLER_GARDE,
      "--role",
      ROLE_GARDE,
      "--yes",
    ]);
    const garde = readFileSync(
      path.join(APP, "nodefony", "controllers", `${CONTROLLER_GARDE_CLASS}.ts`),
      "utf8",
    );
    if (!garde.includes(`@IsGranted("${ROLE_GARDE}")`)) {
      throw new Error(
        `le controller généré ne porte pas la garde « ${ROLE_GARDE} » — ` +
          "`--role` a-t-il été honoré ?",
      );
    }
    // La hiérarchie vit dans le manifeste de l'APPLICATION : sans elle,
    // l'administrateur devrait porter le rôle, et la garde ne généralise pas.
    const manifeste = manifesteComplet();
    if (
      !new RegExp(`ROLE_ADMIN\\s*:\\s*\\[[^\\]]*"${ROLE_GARDE}"`, "u").test(
        manifeste,
      )
    ) {
      throw new Error(
        `« ${ROLE_GARDE} » n'est pas déclaré sous ROLE_ADMIN dans roleHierarchy — ` +
          "la garde ne vaudrait que pour les porteurs du rôle",
      );
    }

    // Le câblage, constaté sur le disque plutôt que supposé : une classe que
    // rien n'enregistre compile parfaitement et n'existe pour personne.
    const index = readFileSync(path.join(APP, "index.ts"), "utf8");
    if (
      !new RegExp(`@services\\(\\[[^\\]]*${SERVICE}Service`, "u").test(index)
    ) {
      throw new Error(
        `${SERVICE}Service absent de @services([…]) — le conteneur ne le connaîtra pas`,
      );
    }
    if (!index.includes(`this.addCommand(${COMMAND_CLASS})`)) {
      throw new Error(
        `addCommand(${COMMAND_CLASS}) absent d'index.ts — la commande ne sera jamais atteignable`,
      );
    }
    // Le préfixe vient du module que l'`index.ts` DÉCLARE, pas du nom du paquet.
    const declared = /super\(\s*"([^"]+)"/u.exec(index);
    if (!declared) {
      throw new Error(
        'nom de module introuvable dans index.ts (`super("…"`) — impossible de nommer la commande',
      );
    }
    commandFullName = `${declared[1]}:${COMMAND_ACTION}`;
  },
);

step(
  "génération : deux entités qui exercent toute la grammaire",
  "unique, énumération, défauts, index et relation — les cas qui ont déjà cassé.",
  () => {
    // Le dialecte SQL de l'application témoin : `mariadb` est servi par le
    // moteur `mysql`.
    const appDialect = DATABASE === "mariadb" ? "mysql" : DATABASE;
    for (const [name, ...fields] of MONGO ? MONGO_ENTITIES : ENTITIES) {
      // Une entité écrite pour un AUTRE moteur que celui du connecteur sort en
      // 78 (#679) : ses fichiers sont écrits, aucune base de l'app ne porte sa
      // table. Un 0 ici serait le défaut — un succès sur une app qui ne démarre
      // plus tant que l'entité est câblée.
      const at = fields.indexOf("--dialect");
      const foreign = at >= 0 && fields[at + 1] !== appDialect;
      run(
        process.execPath,
        [BIN, "create", "entity", name, ...fields, "--yes"],
        APP,
        {},
        foreign ? 78 : 0,
      );
    }
  },
);

sqlOnly(
  "les entités d'un AUTRE dialecte quittent le câblage",
  "Un schéma PostgreSQL enregistré sur un connecteur SQLite fait échouer le boot.",
  // Elles restent sur le disque — c'est leur COMPILATION et leurs TYPES qu'on
  // veut, pas leur exécution (`nodefony/**/*.ts` est dans le tsconfig : les
  // fichiers se compilent sans être importés). Les laisser déclarées fait
  // refuser le démarrage, donc AUSSI chaque `orm:generate` — y compris celui
  // que `create entity` lance pour l'entité du module, à l'étape suivante.
  // D'où la place de cette étape : JUSTE après leur génération, comme le geste
  // que `create entity` conseille quand il sort en 78 (#679).
  () => {
    const index = path.join(APP, "index.ts");
    const before = readFileSync(index, "utf8");
    // Les imports partent avec le câblage : laissés seuls, ils seraient
    // inutilisés, et le lint de l'application tomberait sur le banc.
    const after = before
      .replace(/^import \{ PgAuthorEntity \} from "[^"]+";\r?\n/mu, "")
      .replace(/^import PgAuthorController from "[^"]+";\r?\n/mu, "")
      .replace(/^import \{ PgInvoiceEntity \} from "[^"]+";\r?\n/mu, "")
      .replace(/,\s*PgAuthorEntity/u, "")
      .replace(/,\s*PgInvoiceEntity/u, "")
      .replace(/,\s*PgAuthorController/u, "");
    if (after === before || /PgAuthor|PgInvoice/u.test(after)) {
      throw new Error(
        "câblage des entités PostgreSQL introuvable dans index.ts — le scaffold a changé de forme",
      );
    }
    writeFileSync(index, after, "utf8");

    // 🔴 Décâblées ne suffit pas : `doctor` scanne les FICHIERS, pas le
    // câblage. Il voyait donc deux entités PostgreSQL dans une application
    // SQLite et les accusait — « la table ne sera jamais créée » —, ce qui
    // faisait échouer l'étape unitaire qui appelle `nodefony doctor`. La forge
    // est restée rouge une journée là-dessus.
    //
    // Le produit offre le mécanisme exact pour ce cas, et son message le dit :
    // « le projet a DÉCLARÉ que cette divergence est voulue — un dépôt qui
    // porte un banc multi-moteurs ne doit pas être condamné pour cela ». Le
    // banc EST ce dépôt : il déclare, plutôt que d'être excusé en silence.
    //
    // 🔴 La clé est `nodefony.doctor`, celle que `readExceptions` LIT
    // (`runDoctor.ts:141`). Elle s'appelait `nodefony.check` ; le retrait de
    // l'alias de la commande l'a renommée dans le produit et dans le manifeste
    // du dépôt, mais pas ici — et une exception posée sous un nom que personne
    // ne lit ne se signale JAMAIS : elle laisse simplement le contrôle accuser.
    const manifestePath = path.join(APP, "package.json");
    const manifeste = JSON.parse(readFileSync(manifestePath, "utf8"));
    manifeste.nodefony ??= {};
    manifeste.nodefony.doctor ??= {};
    // Écrits en `/` : c'est une clé qui VOYAGE, lue sur les trois systèmes.
    manifeste.nodefony.doctor.entityDialect = [
      "entity/PgAuthor.ts",
      "entity/PgInvoice.ts",
    ];
    writeFileSync(
      manifestePath,
      `${JSON.stringify(manifeste, null, 2)}\n`,
      "utf8",
    );
  },
);

step(
  "un MODULE naît câblé, et porte sa propre entité",
  "Le chemin que rien n'éprouvait : workspace npm, manifeste, entité ciblée.",
  // `create module` est le générateur le plus structurant et le seul qui n'avait
  // aucun banc. Ce qu'il pose n'est pas un dossier mais un **workspace npm** :
  // le Kernel importe un module PAR SON NOM, donc npm doit savoir le résoudre.
  // Si l'une des trois pièces manque — le workspace déclaré, le symlink installé,
  // l'entrée `use()` du manifeste — l'application ne démarre pas, et le message
  // parle d'un paquet introuvable, jamais du câblage.
  //
  // L'installation n'est PAS neutralisée ici : le symlink de workspace EST ce qui
  // rend le module chargeable, et un banc qui l'évite mesurerait autre chose.
  () => {
    run(process.execPath, [
      BIN,
      "create",
      "module",
      MODULE,
      "--controller",
      "rest",
      "--yes",
    ]);
    // L'entité va DANS le module — c'est l'usage réel, et le seul qui exerce la
    // résolution du nom npm par le générateur. Sur MongoDB aussi : une entité
    // document, déclarée dans le module comme une table.
    run(process.execPath, [
      BIN,
      "create",
      "entity",
      "Comment",
      "body:text",
      "author:string",
      "--module",
      MODULE_PKG,
      "--yes",
    ]);

    // Les trois pièces du câblage, constatées sur le disque plutôt que supposées.
    const manifest = JSON.parse(
      readFileSync(path.join(APP, "package.json"), "utf8"),
    );
    if (!(manifest.workspaces ?? []).some((w) => String(w).includes("modules")))
      throw new Error(
        "`modules/*` absent des workspaces npm — le module ne sera pas résolvable par son nom",
      );
    if (!existsSync(path.join(APP, "modules", MODULE, "package.json")))
      throw new Error(
        "le module n'a pas de package.json — ce n'est pas un paquet",
      );
    const config = manifesteComplet();
    if (!config.includes(MODULE_PKG))
      throw new Error(
        `${MODULE_PKG} absent du manifeste \`modules\` — le Kernel ne le chargera pas`,
      );
    // Et l'entité doit être déclarée DANS le module, pas dans l'app.
    const moduleIndex = readFileSync(
      path.join(APP, "modules", MODULE, "index.ts"),
      "utf8",
    );
    if (!/@entities\(\[[^\]]*CommentEntity/u.test(moduleIndex))
      throw new Error(
        "CommentEntity n'est pas déclarée dans le module — sa table ne sera pas créée",
      );
  },
);

step(
  "génération : trois PORTES MCP, locale, protégée par jeton et mixte (#602)",
  "Le controller qui sert une porte, ses outils, son test — et, protégée ou mixte, le service qui publie son document RFC 9728.",
  () => {
    run(process.execPath, [
      BIN,
      "create",
      "controller",
      MCP_LOCAL,
      "--kind",
      "mcp",
      "--yes",
    ]);
    run(process.execPath, [
      BIN,
      "create",
      "controller",
      MCP_OAUTH,
      "--kind",
      "mcp",
      "--expose",
      "oauth",
      "--yes",
    ]);
    run(process.execPath, [
      BIN,
      "create",
      "controller",
      MCP_MIXTE,
      "--kind",
      "mcp",
      "--expose",
      "mixte",
      "--yes",
    ]);
    // Le câblage, constaté sur le disque : une porte protégée dont le service
    // de publication n'est pas enregistré compile et répond 401 — avec un défi
    // qui désigne une adresse servie par personne.
    const index = readFileSync(path.join(APP, "index.ts"), "utf8");
    for (const classe of [
      "OutilsController",
      "AgentController",
      "VitrineController",
    ]) {
      if (!new RegExp(`@controllers\\(\\[[^\\]]*${classe}`, "u").test(index))
        throw new Error(`${classe} absent de @controllers([…])`);
    }
    for (const service of ["AgentGateService", "VitrineGateService"]) {
      if (!new RegExp(`@services\\(\\[[^\\]]*${service}`, "u").test(index))
        throw new Error(
          `${service} absent de @services([…]) — le document RFC 9728 ne sera pas publié`,
        );
    }
    if (/OutilsGateService/u.test(index))
      throw new Error(
        "la porte LOCALE a reçu un service de publication — elle ne protège rien",
      );
  },
);

step(
  "génération : la socket des écritures d'une ENTITÉ (#785)",
  "`--kind realtime --entity` : la socket, le relais déclaré dans @services et leur test — compilés, joués et démarrés par les étapes suivantes.",
  () => {
    run(process.execPath, [
      BIN,
      "create",
      "controller",
      "NoteLive",
      "--kind",
      "realtime",
      "--entity",
      "Note",
      "--yes",
    ]);
    // Un relais non déclaré n'est jamais construit : la socket compile,
    // s'abonne, et ne reçoit jamais rien.
    // La preuve sur le serveur réel est jouée par l'étape e2e (serveur démarré).
    writeFileSync(
      path.join(APP, "tests", "note-live.probe.e2e.test.ts"),
      NOTE_LIVE_PROBE,
      "utf8",
    );
    const index = readFileSync(path.join(APP, "index.ts"), "utf8");
    if (!/@services\(\[[^\]]*NoteEventsRelay/u.test(index))
      throw new Error(
        "NoteEventsRelay absent de @services([…]) — le canal note:events resterait muet",
      );
  },
);

step(
  "le code généré COMPILE",
  "L'étape qui n'existait pas : les assertions de chaînes ne voient pas un type faux.",
  () => run("npm", ["run", "typecheck"]),
);

step(
  "le code généré COMPILE sous les options strictes du framework",
  "Le gabarit pose `noUncheckedIndexedAccess` et s'arrête là (choix de " +
    "l'application) ; qui active aussi `exactOptionalPropertyTypes` — option " +
    "du dépôt — ne doit pas hériter d'un code engendré qui ne compile plus.",
  () => {
    // `tsgo` appelé DIRECTEMENT : le script `typecheck` de l'app enchaîne
    // `tsgo … && npm run typecheck --workspaces`, et des options passées après
    // `--` tombent sur le `npm` du second maillon, qui les refuse.
    const strict = [
      "--noEmit",
      "--noUncheckedIndexedAccess",
      "--exactOptionalPropertyTypes",
    ];
    run("npx", ["tsgo", ...strict]);
    const modules = path.join(APP, "modules");
    for (const name of existsSync(modules) ? readdirSync(modules) : []) {
      for (const config of ["tsconfig.json", "tsconfig.tests.json"]) {
        if (existsSync(path.join(modules, name, config)))
          run(
            "npx",
            ["tsgo", ...strict, "-p", config],
            path.join(modules, name),
          );
      }
    }
  },
);

/**
 * Les expressions de code citées dans un document que l'agent lit d'office.
 *
 * On garde la CHAÎNE D'ACCÈS (`this.context?.cspNonce`, `this.renderJson`) en
 * coupant à l'appel : les arguments d'un exemple (`obj`, `html`, `f`) sont des
 * noms libres qu'aucun décor ne peut fournir, alors que le membre visé, lui,
 * se compile tel quel — c'est là que se logent les fautes.
 */
function expressionsCitees(markdown) {
  const trouvees = new Set();
  for (const [, inline] of markdown.matchAll(/`([^`\n]+)`/gu)) {
    for (const [expr] of inline.matchAll(/this(?:\??\.[A-Za-z_$][\w$]*)+/gu)) {
      trouvees.add(expr);
    }
  }
  return [...trouvees].sort();
}

step(
  "le code écrit dans les AGENTS.md COMPILE",
  "Un exemple faux AGIT : trois agents ont recopié `this.context.cspNonce` sans le `?.` — typecheck rouge 3/3.",
  // Ce document est lu AVANT le code par tout agent qui entre dans l'app :
  // ce qu'il montre pèse plus que ce qu'il explique. Rien ne le compilait —
  // ni `create.test.ts` (qui cherche des chaînes) ni le typecheck de l'app
  // (le markdown n'est pas une source). La sonde replace chaque expression
  // dans le contexte où l'agent la recopiera, et laisse le compilateur juger.
  () => {
    const cibles = [
      {
        md: path.join(APP, "AGENTS.md"),
        classe: "Controller",
        depuis: 'import { Controller } from "@nodefony/framework";',
      },
      {
        md: path.join(APP, "modules", MODULE, "AGENTS.md"),
        classe: "Module",
        depuis: 'import { Module } from "nodefony";',
      },
    ];
    const imports = [];
    const classes = [];
    let total = 0;
    for (const [i, cible] of cibles.entries()) {
      if (!existsSync(cible.md)) {
        throw new Error(`${path.relative(APP, cible.md)} n'a pas été généré`);
      }
      const exprs = expressionsCitees(readFileSync(cible.md, "utf8"));
      total += exprs.length;
      if (!exprs.length) {
        continue;
      }
      imports.push(cible.depuis);
      classes.push(
        `class SondeAgents${i} extends ${cible.classe} {\n` +
          `  sonde(): void {\n` +
          exprs.map((e) => `    void (${e});`).join("\n") +
          `\n  }\n}\nexport type _Sonde${i} = SondeAgents${i};`,
      );
    }
    // Un gate qui ne trouve plus rien à compiler ne garde plus rien, et il le
    // dit en vert. Le seuil est bas à dessein : il constate que l'extraction
    // MORD encore, il ne juge pas la densité du document.
    if (total < 3) {
      throw new Error(
        `seulement ${total} expression(s) extraites des AGENTS.md — l'extraction ne mord plus, ce gate ne prouverait rien`,
      );
    }
    const sonde = path.join(APP, "tests", "agents-md.probe.ts");
    writeFileSync(
      sonde,
      `// Sonde du banc — expressions citées dans les AGENTS.md générés.\n` +
        `${[...new Set(imports)].join("\n")}\n\n${classes.join("\n\n")}\n`,
      "utf8",
    );
    try {
      run("npm", ["run", "typecheck"]);
    } finally {
      rmSync(sonde, { force: true });
    }
  },
);

/**
 * Efface un fichier de travail du banc — et SEULEMENT s'il est dans l'app.
 *
 * Payé pendant l'écriture de l'étape suivante : en débranchant le gate pour le
 * voir rouge, le chemin de la config a été pointé sur celle du DÉPÔT, et le
 * nettoyage de fin l'a supprimée pour de bon. Un `rmSync` sur un chemin calculé
 * doit donc être BORNÉ par construction, jamais par la prudence de qui l'édite.
 */
function effaceDansApp(cible) {
  const dansApp = path.relative(APP, cible);
  if (dansApp.startsWith("..") || path.isAbsolute(dansApp)) {
    throw new Error(
      `refus d'effacer hors de l'application témoin : ${cible} (le banc ne nettoie que ${APP})`,
    );
  }
  rmSync(cible, { force: true });
}

/**
 * Témoin du gate de lint : il DOIT être signalé, sinon le lint ne lit rien.
 *
 * Il porte la faute exacte déjà payée — une erreur re-jetée sans sa `cause`,
 * que le gabarit de config d'un module a portée deux sessions durant.
 */
const OXLINT_TEMOIN = `export function temoinDuBanc(): never {
  try {
    throw new Error("témoin");
  } catch (e) {
    throw new Error(\`témoin \${String(e)}\`);
  }
}
`;

step(
  "le code généré passe le LINT",
  "Un avertissement n'est ni une erreur de type ni une chaîne absente : rien d'autre ne le voit.",
  // Ce que cette étape protège, vécu : le gabarit `defineModuleConfig.ts.tpl`
  // re-jetait une erreur sans sa `cause`. Ni `create.test.ts` (qui cherche des
  // chaînes), ni le typecheck (un avertissement n'est pas un type faux), ni le
  // lint du dépôt (un `.tpl` n'est pas du TypeScript) ne pouvaient le voir. Il
  // a fallu qu'un module GÉNÉRÉ soit commité dans le dépôt pour que la forge
  // le trouve — sur une machine où personne ne débogue.
  () => {
    // La grille est celle du dépôt, COPIÉE dans l'app — pas relue, pas
    // réécrite : le fichier porte des commentaires (JSONC), et le dériver
    // demanderait un parseur qu'on n'a pas. La copie règle en même temps le
    // piège mesuré : les motifs d'exclusion sont résolus depuis le dossier de
    // la CONFIG, si bien que le `tmp/**` du dépôt écartait tout le décor lié —
    // oxlint répondait « No files found to lint » et l'étape rendait VERT sans
    // avoir rien lu. Posés dans l'app, ces mêmes motifs ne désignent plus rien.
    copyFileSync(
      path.join(REPO, ".oxlintrc.json"),
      path.join(APP, ".oxlintrc.banc.json"),
    );
    const rcPath = path.join(APP, ".oxlintrc.banc.json");
    const bin = path.join(
      REPO,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "oxlint.cmd" : "oxlint",
    );
    // La grille du dépôt est TYPÉE (`typeAware`) : oxlint délègue ces règles à
    // l'exécutable `tsgolint`, qu'il cherche depuis le dossier courant — l'app
    // ne l'installe pas, et oxlint sortait en 1 sur « Failed to find tsgolint
    // executable », que la garde ci-dessous lisait comme une exclusion. On lui
    // donne le binaire NATIF du dépôt, résolu pour la plateforme qui tourne
    // (le lanceur `.bin/tsgolint` est un script Node, pas un exécutable).
    const tsgolint = createRequire(path.join(REPO, "package.json")).resolve(
      `@oxlint-tsgolint/${process.platform}-${process.arch}/tsgolint${process.platform === "win32" ? ".exe" : ""}`,
    );
    const lance = () =>
      spawnSync(bin, ["--config", rcPath, "--deny-warnings", "."], {
        cwd: APP,
        encoding: "utf8",
        timeout: 120_000,
        env: { ...process.env, OXLINT_TSGOLINT_PATH: tsgolint },
        // `oxlint.cmd` est un script batch : son chemin a beau être ABSOLU,
        // Node ne peut pas l'exécuter sans shell. Le symptôme est `status null`
        // — pas un message d'erreur — et la garde ci-dessous le traduisait en
        // « un motif d'exclusion écarte l'application », qui envoyait chercher
        // du côté de la configuration. Cf `lib/exec-portable.mjs`.
        shell: needsShell(bin),
      });
    const temoin = path.join(APP, "tests", "oxlint.selfcheck.ts");
    try {
      // 1. Le gate se prouve AVANT de juger : un témoin fautif doit tomber.
      writeFileSync(temoin, OXLINT_TEMOIN, "utf8");
      const preuve = lance();
      const vu = `${preuve.stdout ?? ""}${preuve.stderr ?? ""}`;
      effaceDansApp(temoin);
      if (preuve.status === 0 || !vu.includes("oxlint.selfcheck")) {
        throw new Error(
          `le lint ne LIT PAS l'application témoin (code ${preuve.status}) — ` +
            `un motif d'exclusion l'écarte, et ce gate rendrait vert sans rien juger :\n${extraitEchec(vu, { budget: 800 })}`,
        );
      }
      // 2. Verdict réel, témoin retiré.
      const verdict = lance();
      if (verdict.status !== 0) {
        throw new Error(
          extraitEchec(`${verdict.stdout ?? ""}${verdict.stderr ?? ""}`),
        );
      }
      // 3. La grille de L'APPLICATION, celle que lance son `npm run lint` :
      // c'est elle que l'utilisateur subit, et elle diffère de celle du dépôt
      // (`unicorn/no-array-sort` coupé ici, allumé là). Vécu : une application
      // `--demo` sortait rouge de son propre lint, et aucun banc ne le voyait.
      run("npm", ["run", "lint"]);
    } finally {
      effaceDansApp(temoin);
      effaceDansApp(rcPath);
    }
  },
);

sqlOnly(
  "une RÉFÉRENCE a le type de la clé qu'elle vise",
  "Sinon la jointure est refusée par le moteur — invisible en SQLite, fatale ailleurs.",
  // Ce que ce banc protège, mesuré : avec une colonne texte face à une clé
  // `uuid`, PostgreSQL refuse « operator does not exist: text = uuid ». Le
  // chargement de relation de l'ORM, lui, continue de marcher — il procède par
  // requêtes paramétrées — donc ni les tests générés ni la ressource HTTP ne le
  // voient. Seule la comparaison des TYPES le dit, et elle vaut pour les trois
  // moteurs sans qu'aucune base soit nécessaire.
  () => {
    writeFileSync(
      path.join(APP, "tests", "fk-type.probe.test.ts"),
      FK_TYPE_PROBE,
      "utf8",
    );
    run("npx", ["vitest", "run", "tests/fk-type.probe.test.ts"]);
  },
);

sqlOnly(
  "les entités générées sont PORTABLES — chaque moteur en décline sa table",
  "Une entité figée sur un moteur lie l'application à sa première base, sans un mot.",
  // Ce que rien d'autre ne voit : une table native compile, se migre et répond
  // en HTTP sur le moteur de CETTE passe — et refuse de démarrer le jour où
  // l'application change de base. Seule la déclinaison sur les TROIS moteurs,
  // sans aucun serveur, dit que l'entité n'en a figé aucun.
  () => {
    writeFileSync(
      path.join(APP, "tests", "portability.probe.test.ts"),
      PORTABILITY_PROBE,
      "utf8",
    );
    run("npx", ["vitest", "run", "tests/portability.probe.test.ts"]);
  },
);

sqliteOnly(
  "le service généré suit la base enregistrée (une base par cas de test)",
  "Un test qui ouvre une base par cas parle sinon à une base FERMÉE, et l'erreur ne nomme pas le cache.",
  () => {
    writeFileSync(
      path.join(APP, "tests", "service-rebind.probe.test.ts"),
      SERVICE_REBIND_PROBE,
      "utf8",
    );
    run("npx", ["vitest", "run", "tests/service-rebind.probe.test.ts"]);
  },
);

step(
  "le code généré est BÂTI",
  "Le runtime charge le `dist/` : sans build, une entité neuve est invisible du serveur.",
  // Étape à part entière, et pas un détail de décor : c'est la cause n°1 des
  // « ma route répond 404 alors qu'elle existe ». Le banc la joue explicitement
  // pour que son absence se voie ici plutôt qu'en session.
  () => run("npm", ["run", "build"]),
);

step(
  "le MODULE généré tient debout comme un PAQUET",
  "Il compile, se teste, se consomme, et sa config REFUSE une faute de frappe.",
  // Le module est un paquet npm complet — configuration validée, exports,
  // types, documents pour agents, bundler. Chacune de ces pièces peut être
  // fausse sans qu'aucune assertion de chaîne ne s'en aperçoive : c'est
  // exactement par là qu'un défaut est déjà passé sur `create command`.
  //
  // ⚠️ Ce que cette étape ne prouve PAS, et qu'il faut savoir avant de la lire :
  // le `include` du tsconfig d'une application ne contient pas `modules/**`,
  // mais `create module` CHAÎNE les scripts de l'app vers ses workspaces
  // (`ensureWorkspaces`, engine.ts) — le module est donc bien typechecké, testé
  // et bâti par `npm run typecheck|test|build` de l'app. La lecture du seul
  // tsconfig fait conclure à un trou qui n'existe pas ; c'est le chaînage npm
  // qui décide. D'où le TÉMOIN FAUTIF ci-dessous : il constate que ce chaînage
  // MORD, au lieu de le supposer d'après un fichier de configuration.
  //
  // Ce qui restait, lui, sans preuve : la frontière de paquet (les types du
  // module se résolvent-ils depuis l'application ?) et le refus d'une clé de
  // configuration mal orthographiée.
  () => {
    const dossier = path.join(APP, "modules", MODULE);

    // 1. IL COMPILE — avec SON tsconfig, tests compris. La sonde se prouve
    //    d'abord sur un témoin fautif : un typecheck qui ne lit rien rend vert.
    const temoin = path.join(dossier, "nodefony", "temoin-du-banc.ts");
    try {
      writeFileSync(
        temoin,
        'const faux: number = "pas un nombre";\nexport default faux;\n',
        "utf8",
      );
      let aTremble = false;
      try {
        run("npm", ["--workspace", MODULE_PKG, "run", "typecheck"]);
      } catch {
        aTremble = true;
      }
      if (!aTremble) {
        throw new Error(
          "le typecheck du module ne LIT PAS ses sources — un type faux le laisse vert, " +
            "cette sonde ne prouverait rien (vérifier `include` de son tsconfig)",
        );
      }
    } finally {
      effaceDansApp(temoin);
    }
    run("npm", ["--workspace", MODULE_PKG, "run", "typecheck"]);

    // 2. IL SE TESTE — le gabarit livre trois cas (import sans kernel, défauts,
    //    refus d'une config invalide) et rien ne les lançait.
    run("npm", ["--workspace", MODULE_PKG, "run", "test"]);

    // 3. IL SE CONSOMME — ses types doivent se résoudre depuis l'APPLICATION,
    //    pas seulement depuis son propre dossier. C'est la frontière de paquet
    //    que le typecheck du module ne franchit jamais.
    const consommateur = path.join(APP, "nodefony", "consommateur-du-banc.ts");
    try {
      writeFileSync(
        consommateur,
        `import ${PASCAL_MODULE}Module from "${MODULE_PKG}";\n` +
          `export const _sonde: typeof ${PASCAL_MODULE}Module = ${PASCAL_MODULE}Module;\n`,
        "utf8",
      );
      run("npm", ["run", "typecheck"]);
    } finally {
      effaceDansApp(consommateur);
    }

    // 4. SA CONFIG REFUSE UNE FAUTE DE FRAPPE — au DÉMARRAGE, pas en silence.
    //    Zod retire par défaut les clés qu'il ne connaît pas : `use()` avec
    //    `greting` produirait une application qui démarre en ignorant ce que
    //    l'utilisateur a écrit, et le défaut n'éclate qu'à la lecture.
    const manifeste = path.join(APP, "nodefony.config.ts");
    const intact = readFileSync(manifeste, "utf8");
    try {
      // La forme écrite par `create module` est `use("<pkg>", {}),` — cf
      // `engine.ts`. Viser une autre forme rendrait la sonde muette : d'où le
      // refus explicite ci-dessous plutôt qu'un remplacement silencieux.
      const fautif = intact.replace(
        `use("${MODULE_PKG}", {})`,
        `use("${MODULE_PKG}", { greting: "faute de frappe" } as never)`,
      );
      if (fautif === intact) {
        throw new Error(
          `impossible d'injecter une clé fautive dans le manifeste — ` +
            `\`use("${MODULE_PKG}")\` ne s'y trouve pas sous la forme attendue`,
        );
      }
      writeFileSync(manifeste, fautif, "utf8");
      // Le refus peut tomber à DEUX moments, et les deux sont bons : `build`
      // démarre un kernel (c'est ainsi qu'il rend le `dist/`), donc une erreur
      // de configuration l'arrête avant même qu'on inspecte. N'attendre le refus
      // que d'`inspect` faisait lire cette réussite comme un échec du banc.
      let refus = null;
      for (const geste of [
        () => run("npm", ["run", "build"]),
        () => run(process.execPath, [BIN, "inspect", "routes", "--json"]),
      ]) {
        try {
          geste();
        } catch (e) {
          refus = e;
          break;
        }
      }
      if (!refus) {
        throw new Error(
          "une clé de config INCONNUE (`greting`) est acceptée en silence : " +
            "l'application démarre en ignorant ce que l'utilisateur a écrit",
        );
      }
      if (!/greting/u.test(String(refus.message))) {
        throw new Error(
          "l'application refuse, mais SANS nommer la clé fautive — le message " +
            `n'aide pas à corriger : ${String(refus.message).slice(0, 300)}`,
        );
      }
    } finally {
      writeFileSync(manifeste, intact, "utf8");
      run("npm", ["run", "build"]);
    }
  },
);

step(
  "le FRONT généré se bâtit — pour de bon, pas « à jour »",
  "Un composant qui ne compile qu'en développement passe TOUT le reste du banc.",
  // Étape séparée du build ci-dessus, et pour deux raisons qui se cumulent —
  // sans elle, ce banc croirait couvrir le front sans jamais le compiler :
  //
  //  1. `nodefony frontend:build` est INCRÉMENTAL : le front a déjà été bâti
  //     par `create app`, donc le `npm run build` précédent répond « à jour »
  //     et ne compile RIEN. `--force` est ce qui distingue une compilation
  //     d'une constatation de fraîcheur.
  //  2. `create app` AVALE l'échec : il l'annonce (« npm run build a échoué »)
  //     puis rend 0, parce que l'application, elle, est bien créée. Un banc qui
  //     s'en remettrait au code de sortie de la création ne verrait donc jamais
  //     un front cassé — c'est exactement ce qui a laissé une vitrine du dépôt
  //     ne plus se bâtir pendant des semaines.
  //
  // Ce que ça attrape et que rien d'autre ne peut voir : le compilateur de
  // composants monofichiers TRANSFORME le gabarit (une URL littérale y devient
  // un import d'asset), et le mode développement sert la même page sans rien
  // résoudre. Seul un build de PRODUCTION tranche.
  () => run("npx", ["nodefony", "frontend:build", "--force"]),
);

step(
  "la COMMANDE générée s'EXÉCUTE, et son service RÉPOND",
  "Ni le typecheck ni un test ne voient qu'un service n'est pas enregistré au conteneur.",
  // La sonde porte sur le CONTENU de la sortie, et pas sur le code de retour :
  // le gabarit journalise « service non enregistré » puis rend la main
  // NORMALEMENT — un service absent du conteneur sortirait donc en 0. C'est la
  // seule preuve que les trois maillons tiennent ensemble : la classe est
  // enregistrée (`@services`), la commande est câblée (`addCommand`), et la clé
  // de conteneur écrite par le générateur est bien celle du `super(…)` du
  // service.
  () => {
    const out = run(process.execPath, [BIN, commandFullName, "-j"]);
    if (!/"message"\s*:/u.test(out)) {
      throw new Error(
        `${commandFullName} n'a rendu aucun JSON — service « ${SERVICE.toLowerCase()} » ` +
          "absent du conteneur, ou commande non atteignable (elle sort 0 en le journalisant)",
      );
    }
    // La variante en direct, par la CLI : `generate` imprime les parts du
    // producteur partagé. Elle sort NON NUL si le service manque (69) — `run`
    // lève alors —, et sa sortie standard est le JSON SEUL, parsable.
    const liveName = commandFullName.replace(/:[^:]+$/u, `:${LIVE_ACTION}`);
    const liveOut = run(process.execPath, [BIN, liveName, "-j"]).trim();
    const lastLine = liveOut.split("\n").at(-1) ?? "";
    let parsed = null;
    try {
      parsed = JSON.parse(lastLine);
    } catch {
      // rendu plus bas
    }
    if (parsed === null || typeof parsed.message !== "string") {
      throw new Error(
        `${liveName} -j n'a pas rendu le JSON du producteur — dernière ligne : ${lastLine}`,
      );
    }
  },
);

step(
  "les tests générés PASSENT",
  "Couche donnée : la table se crée, l'aller-retour marche, le schéma refuse le vide.",
  () => {
    const out = run("npm", ["test"]);
    if (/\bskipped\b/.test(out) && !out.includes("0 skipped")) {
      // Un test sauté compte comme vert et ne prouve rien : on le dit.
      process.stdout.write(
        "   ⚠ des tests ont été SAUTÉS — vérifie qu'ils devaient l'être\n",
      );
    }
  },
);

/**
 * Le geste que la documentation prescrit à un développeur, et que ce banc ne
 * faisait pas — d'où un e2e qui ne pouvait pas passer.
 *
 * Le harnais e2e généré applique les migrations avant le trafic (c'est le patron
 * de production : en `ddl: none`, le démarrage ne fabrique JAMAIS le schéma).
 * Mais il applique ce qui EXISTE : celles du framework, livrées dans le paquet,
 * et celles de l'application… si quelqu'un les a écrites. Le banc crée cinq
 * entités et n'écrivait jamais les leurs : les tables du framework arrivaient,
 * les tables applicatives non, et toutes les routes de ressources rendaient 500.
 *
 * Une seule commande manquait, celle qu'un développeur tape après avoir modifié
 * une entité. La faire ici, c'est éprouver la chaîne entière — générer, puis
 * appliquer — sur l'application que l'utilisateur reçoit.
 */
sqlOnly(
  "les migrations de l'application sont ÉCRITES",
  "Le geste du développeur après une entité : `orm:generate`. Sans lui, la " +
    "production démarre sur une base sans tables applicatives.",
  () => {
    // Deux réponses possibles du produit, et les deux comptent.
    //
    // L'application générée VERSIONNE déjà une migration (`0000_init`, la
    // table `User`) : en développement, le démarrage applique donc les
    // migrations (`ddl: migrate`, `resolveDdlMode`) et ne dérive PAS les tables
    // des entités créées depuis. La base n'a pas `posts`, et `orm:generate`
    // ÉCRIT la première migration applicative (constaté en décor `--link`).
    // L'appliquer est le geste du DÉPLOIEMENT, fait par l'étape production.
    // ⚠️ Le décor isolé, lui, passe par la branche REFUS ci-dessous : les deux
    // branches sont donc exercées, et l'étape production les suit toutes deux.
    //
    // Si une base portait déjà ces tables (DDL `auto` écrit dans la config,
    // ou base fabriquée avant la première migration), demander la première
    // migration reviendrait à créer des tables qui existent — la garde
    // d'adoption le refuse, à raison. Le banc ne contourne pas ce refus : il le
    // CONSTATE, puis fait le geste que le produit prescrit dans sa propre
    // sortie ; un refus qui n'offrirait pas d'issue ferait tomber l'étape.
    // `run` JETTE sur un code non nul — or ici l'échec est une réponse
    // possible du produit, pas une panne. On exécute donc à la main pour LIRE
    // le refus au lieu de le subir.
    const essai = spawnSync(
      process.execPath,
      [BIN, "orm:generate", "--name", "schema_initial"],
      {
        cwd: APP,
        encoding: "utf8",
        timeout: 600_000,
        env: envDecor(PORTS, {}),
        shell: needsShell(process.execPath),
      },
    );
    const premier = `${essai.stdout ?? ""}${essai.stderr ?? ""}`;
    const refusee = /NF_GENERATE_DATABASE_NOT_ADOPTED/u.test(premier);
    if (essai.status !== 0 && !refusee) {
      throw new Error(
        `orm:generate a échoué pour une autre raison — sortie :\n${premier}`,
      );
    }
    if (refusee) {
      const adoption = run(process.execPath, [
        BIN,
        "orm:migrate:baseline",
        "--from-database",
        "--connector",
        "default",
      ]);
      if (!/déclarée?\(s\) comme appliquée|base_existante/u.test(adoption)) {
        throw new Error(
          `le geste que le refus PRESCRIT n'a rien produit — sortie :\n${adoption}`,
        );
      }
      return;
    }
    if (/Migration \S+ écrite/u.test(premier)) return;
    // Troisième réponse, et c'est désormais la nominale : `create entity` a
    // ÉCRIT la migration de chaque table neuve (#657). `orm:generate` n'a donc
    // plus rien à écrire — mais ce « rien » ne vaut quitus que si ces fichiers
    // existent : un schéma à jour sur une base sans migration applicative
    // serait le défaut que cette étape existe pour attraper.
    if (/rien à écrire/u.test(premier)) {
      const dir = path.join(
        APP,
        "migrations",
        DATABASE === "mariadb" ? "mysql" : DATABASE,
      );
      const applicatives = existsSync(dir)
        ? readdirSync(dir).filter(
            (f) =>
              f.endsWith(".sql") &&
              /CREATE TABLE\s+[`"]?posts[`"]?/u.test(
                readFileSync(path.join(dir, f), "utf8"),
              ),
          )
        : [];
      if (applicatives.length > 0) return;
      throw new Error(
        `orm:generate n'a rien à écrire, et aucune migration ne crée \`posts\` sous ${dir} — sortie :\n${premier}`,
      );
    }
    throw new Error(
      `orm:generate n'a écrit aucune migration — sortie :\n${premier}`,
    );
  },
);

sqlOnly(
  "une entité `User` AMPUTÉE fait REFUSER — au build ET au démarrage",
  "Le seul chemin qui prouve le contrat de bout en bout : app générée, entité " +
    "de l'application, kernel qui démarre pour de vrai.",
  // 🔴 Ce que rien d'autre ne voit, et pourquoi cette étape existe ici.
  //
  // Le contrôle du contrat de colonnes est éprouvé par des tests unitaires du
  // dépôt (`user-contrat-colonnes.test.ts`, trois dialectes) — mais ceux-là
  // appellent `registerDrizzleFrameworkStores` DIRECTEMENT. Ils ne disent rien
  // du chemin réel : une entité écrite par un développeur dans SON application,
  // compilée dans SON `dist/`, chargée par un kernel qui démarre. Entre les
  // deux il y a le câblage de `index.ts`, l'ordre de chargement des modules,
  // le `dist`, et surtout la POLITIQUE DE RÉSILIENCE DU BOOT — qui a déjà
  // dégradé ce refus en simple avertissement, laissant démarrer une
  // application amputée de six colonnes avec un code de sortie nul.
  //
  // Le geste simulé est celui que le produit REDOUTE : régénérer son `User`
  // avec ses propres champs, et laisser tomber une colonne du contrat en
  // chemin. Sans refus, l'application démarre, la commande qui liste les
  // comptes les AFFICHE, et le défaut n'éclate qu'à la première lecture de la
  // colonne absente — des semaines plus tard.
  () => {
    const entite = path.join(APP, "nodefony", "entity", "User.ts");
    const rendu = path.join(APP, "dist", "nodefony", "entity", "User.js");
    const sourceIntacte = readFileSync(entite, "utf8");
    const renduIntact = readFileSync(rendu, "utf8");
    // 🔴 Les DATES aussi, pas seulement le contenu.
    //
    // Réécrire un fichier à l'identique lui donne un mtime NEUF. Cette étape
    // rendait donc une source plus récente que son `dist` — et l'étape
    // suivante, `nodefony check`, refusait l'application sur « Fraîcheur du
    // build » : des sources ont changé après le dernier build. Un jour entier
    // de forge rouge sur toutes les plateformes, pour un fichier dont pas un
    // octet n'avait bougé. Tout ce qui raisonne sur la fraîcheur — ce
    // contrôle, un build incrémental, un watcher — lit la DATE, jamais le
    // contenu : restaurer un fichier, c'est restaurer sa date.
    const datesSource = statSync(entite);
    const datesRendu = statSync(rendu);

    // Grammaire du moteur de CETTE passe : une table Drizzle est écrite pour un
    // dialecte, et la lire dans un autre LÈVE (mesuré sur les six croisements).
    const grammaire =
      DATABASE === "postgres"
        ? {
            core: "pg-core",
            table: "pgTable",
            col: (nom) => `text("${nom}")`,
            imports: "pgTable, text",
          }
        : DATABASE === "mysql" || DATABASE === "mariadb"
          ? {
              core: "mysql-core",
              table: "mysqlTable",
              col: (nom) => `varchar("${nom}", { length: 255 })`,
              imports: "mysqlTable, varchar",
            }
          : {
              core: "sqlite-core",
              table: "sqliteTable",
              col: (nom) => `text("${nom}")`,
              imports: "sqliteTable, text",
            };

    // Le corps est le MÊME en source et en rendu : le gabarit n'écrit que de
    // l'ESM, et le bundler ne fait ici que retirer les types. Une seule
    // définition, donc, pour que les deux constats portent sur la même entité.
    const corps = `import { defineEntity } from "@nodefony/orm-core";
import { FRAMEWORK_CONNECTOR } from "@nodefony/drizzle";
import { ${grammaire.imports} } from "drizzle-orm/${grammaire.core}";

// SONDE DU BANC — une entité \`User\` d'application à qui manquent des colonnes
// que le framework LIT (\`roles\` en tête). Restaurée en fin d'étape.
export const userTable = ${grammaire.table}("User", {
  id: ${grammaire.col("id")}.primaryKey(),
  identifier: ${grammaire.col("identifier")}.notNull().unique(),
  password: ${grammaire.col("password")},
  createdAt: ${grammaire.col("createdAt")}.notNull(),
  updatedAt: ${grammaire.col("updatedAt")}.notNull(),
});

export const UserEntity = defineEntity({
  name: "User",
  module: "app",
  connector: FRAMEWORK_CONNECTOR,
  schema: userTable,
});
`;

    /** Un refus qui ne dit ni la colonne, ni son lecteur, ni le geste de sortie
     * envoie chercher au hasard : il vaut à peine mieux que le silence. */
    const exigerLeMessage = (sortie, quand) => {
      for (const [quoi, motif] of [
        ["la colonne manquante", /\broles\b/u],
        ["un lecteur de la colonne", /countActiveAdmins|role=/u],
        ["le geste de sortie", /orm:generate/u],
      ]) {
        if (!motif.test(sortie)) {
          throw new Error(
            `${quand} : le refus ne nomme pas ${quoi} — sortie :\n${sortie}`,
          );
        }
      }
    };

    const lancer = (cmd, args) =>
      spawnSync(cmd, args, {
        cwd: APP,
        encoding: "utf8",
        timeout: 600_000,
        env: envDecor(PORTS, {}),
        shell: needsShell(cmd),
      });

    try {
      // ── 1. Au BUILD — le développeur est arrêté au plus tôt ────────────────
      // Le `build` d'une application Nodefony DÉMARRE un kernel (il bâtit le
      // front par la configuration effective), donc le contrôle y tombe déjà.
      // Ce n'est pas le sujet de l'étape, mais c'est gratuit et ça vaut d'être
      // gardé : si un jour le build cessait de booter, ce constat le dirait.
      writeFileSync(entite, corps, "utf8");
      const build = lancer("npm", ["run", "build"]);
      const sortieBuild = `${build.stdout ?? ""}${build.stderr ?? ""}`;
      if (build.status === 0) {
        throw new Error(
          `le build a RÉUSSI avec une entité \`User\` amputée — sortie :\n${sortieBuild}`,
        );
      }
      exigerLeMessage(sortieBuild, "au build");

      // ── 2. Au DÉMARRAGE — le vrai sujet ───────────────────────────────────
      // Le build vient d'échouer : le `dist/` porte donc encore l'entité
      // INTACTE. On ampute le RENDU directement — c'est le seul fichier que le
      // kernel charge, et le seul moyen d'atteindre le démarrage sans repasser
      // par un build qui refuse. Sans cette précaution, l'étape mesurerait un
      // kernel lisant l'entité complète, et serait verte sans rien prouver.
      writeFileSync(entite, sourceIntacte, "utf8");
      writeFileSync(rendu, corps, "utf8");
      if (readFileSync(rendu, "utf8") === renduIntact) {
        throw new Error(
          "le rendu n'a pas changé — l'étape mesurerait l'entité intacte",
        );
      }
      const boot = lancer(process.execPath, [BIN, "orm:migrate:status"]);
      const sortieBoot = `${boot.stdout ?? ""}${boot.stderr ?? ""}`;
      if (boot.status === 0) {
        throw new Error(
          "l'application a DÉMARRÉ avec une entité `User` amputée — le refus " +
            "existe mais la politique de résilience du boot le dégrade en " +
            `avertissement. Sortie :\n${sortieBoot}`,
        );
      }
      exigerLeMessage(sortieBoot, "au démarrage");
    } finally {
      writeFileSync(entite, sourceIntacte, "utf8");
      writeFileSync(rendu, renduIntact, "utf8");
      utimesSync(entite, datesSource.atime, datesSource.mtime);
      utimesSync(rendu, datesRendu.atime, datesRendu.mtime);
    }
  },
);

/**
 * Ce que le noyau journalise quand une brique de sécurité démarre sans sa clé
 * en production (`totp.ts`, `webhooks.ts` de `@nodefony/security`).
 */
const BRIQUE_DESACTIVEE = /(?:totp|webhooks): AUCUNE clé de chiffrement[^\n]*/u;

/**
 * Rejoue l'étape qui pose le pilote du navigateur, TELLE QU'ÉCRITE dans le
 * `ci.yml` rendu (#891) : le témoin naît avec un front, et sa suite e2e ouvre
 * la page dans un navigateur. Une commande recopiée ici resterait verte le
 * jour où le gabarit perdrait l'étape — et la CI de l'utilisateur rougirait.
 *
 * @throws {Error} quand le `ci.yml` n'a pas l'étape, ou qu'elle échoue
 */
function piloteDuNavigateurDeLaCi() {
  const ci = readFileSync(
    path.join(APP, ".github", "workflows", "ci.yml"),
    "utf8",
  );
  const etape = ci.match(/^\s+- run: (.*\bsee --install)$/mu);
  if (etape === null) {
    throw new Error(
      "le ci.yml rendu n'a pas l'étape qui pose le pilote du navigateur : " +
        "le test du front de l'application rougirait dans sa CI.",
    );
  }
  const [cmd, ...args] = etape[1].trim().split(/\s+/u);
  const res = spawnSync(cmd, args, {
    cwd: APP,
    encoding: "utf8",
    timeout: 600_000,
    env: envDecor(PORTS, {}),
    shell: needsShell(cmd),
  });
  process.stdout.write(`   · $ ${etape[1]} → code ${res.status}\n`);
  if (res.status !== 0) {
    throw new Error(
      `${etape[1]} → code ${res.status}\n${res.stdout ?? ""}${res.stderr ?? ""}${res.error?.message ?? ""}`,
    );
  }
}

/**
 * Rejoue l'étape « clés de production » du `ci.yml` rendu, comme la forge.
 *
 * La commande est lue dans le fichier et lancée telle quelle ; la redirection
 * `>> "$GITHUB_ENV"`, elle, est faite ici. Pas par `bash -c` : sous Windows, le
 * `bash` du PATH est le lanceur WSL de `System32`, qui sort en 1 sans un mot
 * faute de distribution — la forge, elle, prend Git Bash pour `shell: bash`.
 * Vécu au premier passage en CI. Sa sortie n'entre dans aucun journal : elle
 * porte les clés.
 *
 * Chaque ligne doit être une `NF_…=valeur` : une ligne de journal glissée sur la
 * sortie standard serait lue par la forge comme une affectation, et c'est ce
 * que ce contrôle refuse.
 *
 * @returns {Record<string, string>} les clés, à poser sur l'environnement de l'e2e
 * @throws {Error} quand le `ci.yml` n'a pas l'étape, ou qu'elle rend autre chose
 */
function clesDeProductionDeLaCi() {
  const ci = readFileSync(
    path.join(APP, ".github", "workflows", "ci.yml"),
    "utf8",
  );
  const etape = ci.match(
    /^\s+run: (.*security:secrets --env) >> "\$GITHUB_ENV"$/mu,
  );
  if (etape === null) {
    throw new Error(
      "le ci.yml rendu n'a plus l'étape des clés de production : " +
        "sa suite e2e éprouverait une production amputée.",
    );
  }
  // Aucun guillemet dans la commande du gabarit : un découpage aux espaces suffit.
  const [cmd, ...args] = etape[1].trim().split(/\s+/u);
  const res = spawnSync(cmd, args, {
    cwd: APP,
    encoding: "utf8",
    timeout: 120_000,
    env: envDecor(PORTS, {}),
    shell: needsShell(cmd),
  });
  process.stdout.write(`   · $ ${etape[1]} → code ${res.status}\n`);
  if (res.status !== 0) {
    throw new Error(
      `${etape[1]} → code ${res.status}\n${res.stderr ?? ""}${res.error?.message ?? ""}`,
    );
  }
  const cles = {};
  for (const ligne of (res.stdout ?? "").split(/\r?\n/u)) {
    if (ligne === "") continue;
    const affectation = ligne.match(/^(NF_[A-Z0-9_]+)=(.+)$/u);
    if (affectation === null) {
      // Seul ce qui précède le `=` est cité : la ligne peut porter une clé.
      throw new Error(
        "l'étape des clés a écrit une ligne qui n'est pas une affectation " +
          `NF_… : « ${ligne.split("=")[0].slice(0, 40)}… »`,
      );
    }
    cles[affectation[1]] = affectation[2];
  }
  if (Object.keys(cles).length === 0) {
    throw new Error("l'étape des clés de production n'a rien écrit.");
  }
  return cles;
}

if (withE2e) {
  // Sur MongoDB, la même suite éprouve AUSSI le démarrage en production, la
  // session et le temps réel sur Mongoose — la base e2e vidée par le pilote
  // (Mongoose n'a pas d'orm:reset).
  step(
    "la ressource RÉPOND vraiment (HTTP, serveur réel)",
    "201+Location, 422, 409 sur doublon, page hasNext, PATCH, 204 puis 404 — " +
      "et la suppression EXIGE une identité : refusée sans elle, la donnée survit.",
    () => {
      // L'e2e se joue COMME DANS UN CLONE : sans le `.env` du poste, jamais
      // versionné. La CI de l'application générée n'en a pas, et un secret que
      // seul le `.env` fournit y manque — la production refuse alors de
      // démarrer. Vécu à la 10.0.0-beta.3 : ce banc passait avec le `.env`, la
      // vitrine (un clone) rougissait, APRÈS la publication. Écarté hors de
      // l'application : un `.env.<suffixe>` laissé à côté serait refusé au
      // démarrage comme fichier de l'ancienne convention.
      const envFile = path.join(APP, ".env");
      const aside = path.join(ROOT, "env-hors-application");
      const present = existsSync(envFile);
      if (present) renameSync(envFile, aside);
      try {
        // Les clés de production, par l'étape TELLE QU'ÉCRITE dans le `ci.yml`
        // rendu — pas par une commande recopiée ici, qui resterait verte le jour
        // où le gabarit perdrait l'étape. Sans elles, la production démarre avec
        // le second facteur et les webhooks DÉSACTIVÉS, et l'e2e passe quand
        // même : seul le journal le dit.
        const cles = clesDeProductionDeLaCi();
        piloteDuNavigateurDeLaCi();
        run("npm", ["run", "test:e2e"], APP, cles);
        const journal = readFileSync(stepCommands.at(-1).log, "utf8");
        const amputee = journal.match(BRIQUE_DESACTIVEE);
        if (amputee !== null) {
          throw new Error(
            `e2e verte sur une production AMPUTÉE — « ${amputee[0]} » : ` +
              "une clé de production manque à l'étape du ci.yml rendu.",
          );
        }
      } finally {
        if (present) renameSync(aside, envFile);
      }
    },
  );
}

/**
 * Le mode qu'aucune étape n'exerçait — développement partout ailleurs.
 *
 * Le mot de passe admin est POSÉ à dessein : sans lui le provisionnement
 * s'arrête avant de hacher (`seedAdmin` rend la main quand aucun mot de passe
 * n'est fourni en production), l'encodeur n'est jamais chargé, et l'étape serait
 * verte sans avoir rien exercé. Une vraie production, elle, a un mot de passe.
 *
 * Elle a été écrite pour garder le défaut qu'un agent tiers venait de trouver :
 * une application générée qui meurt au boot en production sur `Cannot find
 * package '@node-rs/argon2'`, dépendance absente du `package.json` généré.
 *
 * Longtemps elle ne pouvait pas le voir, et c'était mesuré : jouée AVEC la
 * dépendance puis SANS elle, elle était verte les deux fois. La cause était le
 * décor, pas la sonde — monté sous le dépôt et lié au checkout, il laissait la
 * résolution de modules de Node remonter jusqu'aux `node_modules` du monorepo,
 * où le binding est installé. L'application trouvait une dépendance qu'elle ne
 * déclarait pas. Le décor par défaut est désormais ISOLÉ (hors du dépôt,
 * paquets dépaquetés depuis les tarballs), et c'est la FAMILLE entière des
 * dépendances manquantes qui devient visible ici — pas seulement `argon2`.
 *
 * ⚠️ Sous `--link`, l'angle mort revient tel quel : le mode est là pour la
 * boucle courte, et son verdict sur la production ne vaut pas preuve.
 *
 * Ce qu'elle garde en propre, indépendamment des dépendances : que le mode
 * production BOOTE et SERVE — un hook de cycle de vie qui jette, une config
 * absente en production, un service `policy:"dev"` requis au boot.
 */
/**
 * Sur MongoDB, chaque brique durable doit être servie par `mongoose` — lu dans
 * le journal du serveur qu'on vient de démarrer, en production.
 *
 * C'est le défaut que rien d'autre ne voit : `@nodefony/mongoose` chargé APRÈS
 * `@nodefony/security`, ou une brique résolue ailleurs, et le serveur démarre
 * quand même, répond 200 — en ayant rangé sessions, jetons et audit en
 * MÉMOIRE, perdus au redémarrage.
 */
function exigerBriquesMongoose() {
  const journal = lignesLisibles(
    readFileSync(path.join(APP, "logs", "nodefony-detached.log"), "utf8"),
  ).join("\n");
  const resolues = [...journal.matchAll(/(\S+) "auto" → "([a-z]+)"/gu)];
  const ailleurs = resolues.filter(([, , backend]) => backend !== "mongoose");
  // Sept briques auto-résolues : sessions, idempotence, jetons, passkeys,
  // audit, 2FA, webhooks. L'annuaire des utilisateurs, lui, est choisi par
  // l'application (`provisionUsers`) et ne le dit que s'il retombe en mémoire.
  if (resolues.length < 7 || ailleurs.length > 0 || /EN MÉMOIRE/u.test(journal))
    throw new Error(
      `briques durables hors de mongoose — ${resolues.length} résolues, ` +
        (ailleurs
          .map(([, brique, backend]) => `${brique} → ${backend}`)
          .join(", ") || "aucune ailleurs") +
        (/EN MÉMOIRE/u.test(journal) ? ", annuaire EN MÉMOIRE" : ""),
    );
}

/**
 * Les deux portes MCP générées, FRAPPÉES sur le serveur de production (#602).
 *
 * Trois faits qu'aucune autre étape ne voit : la porte locale sert un vrai
 * `tools/call` à la machine ; la porte protégée refuse l'appel sans jeton en
 * `401` ET désigne, dans son défi, un document que le serveur SERT — un défi
 * vers un `404` est un mur pour l'agent ; ce document nomme la porte.
 *
 * Le document n'est servi que sur l'autorité de sa ressource (`https`, port
 * TLS) : la sonde le lit donc là, en acceptant le certificat de développement.
 */
function frapperPortesMcp() {
  const sonde = `
    const appel = (port, chemin, outil = "${MCP_LOCAL}_echo") => fetch("http://127.0.0.1:" + port + chemin, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: outil, arguments: { text: "bonjour-banc" } } }),
    });
    const echec = (m) => { console.error(m); process.exit(1); };
    const locale = await appel(${PORTS.NF_PORT}, "/mcp/${MCP_LOCAL}");
    const texte = await locale.text();
    if (locale.status !== 200 || !texte.includes("bonjour-banc"))
      echec("porte locale → " + locale.status + " " + texte.slice(0, 300));
    const protegee = await appel(${PORTS.NF_PORT}, "/mcp/${MCP_OAUTH}");
    const defi = protegee.headers.get("www-authenticate") ?? "";
    if (protegee.status !== 401)
      echec("porte protégée SANS jeton → " + protegee.status + " (401 attendu)");
    const meta = /resource_metadata="([^"]+)"/u.exec(defi)?.[1];
    if (!meta) echec("défi sans resource_metadata : " + defi);
    const doc = await fetch(meta);
    const corps = await doc.text();
    if (doc.status !== 200 || !corps.includes("/mcp/${MCP_OAUTH}"))
      echec("document RFC 9728 (" + meta + ") → " + doc.status + " " + corps.slice(0, 300));
    // La porte MIXTE : sans jeton, l'outil public répond ; l'outil réservé
    // n'existe pas pour l'appelant — servi en 200, jamais en 401.
    const publique = await appel(${PORTS.NF_PORT}, "/mcp/${MCP_MIXTE}", "${MCP_MIXTE}_echo");
    const textePublic = await publique.text();
    if (publique.status !== 200 || !textePublic.includes("bonjour-banc"))
      echec("porte mixte, outil public SANS jeton → " + publique.status + " " + textePublic.slice(0, 300));
    const reservee = await appel(${PORTS.NF_PORT}, "/mcp/${MCP_MIXTE}", "${MCP_MIXTE}_batch");
    const texteReserve = await reservee.text();
    if (!texteReserve.includes("outil inconnu"))
      echec("porte mixte, outil RÉSERVÉ servi SANS jeton → " + reservee.status + " " + texteReserve.slice(0, 300));
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", sonde], {
    encoding: "utf8",
    timeout: 30_000,
    // Certificat de développement de l'application : la sonde lit le document
    // sur l'autorité https de la ressource, seule où il est servi.
    env: { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: "0" },
  });
}

step(
  "l'app DÉMARRE en PRODUCTION et sert une route",
  "Le mode que les autres étapes n'exercent jamais — un défaut de dépendance " +
    "n'y apparaît qu'au déploiement, quand plus personne ne regarde.",
  () => {
    // 🔴 La clé de signature PARTAGÉE, par le geste que la documentation
    // prescrit — la commande de l'application elle-même. Sans elle, un
    // exemplaire de production qui sert refuse de démarrer (jwt.keystore).
    // Sortie standard SEULE : `run` mêle les deux flux, et la valeur est une
    // ligne JSON qu'un avertissement sur stderr rendrait illisible.
    const keySet = spawnSync(
      process.execPath,
      [BIN, "security:secrets", "--jwt-keyset"],
      { cwd: APP, encoding: "utf8", env: envDecor(PORTS, {}) },
    );
    if (keySet.status !== 0 || !keySet.stdout.startsWith('{"active":')) {
      throw new Error(
        `security:secrets --jwt-keyset n'a pas produit de clé — sortie :\n${keySet.stdout}${keySet.stderr}`,
      );
    }
    const env = {
      NF_ADMIN_PASSWORD: MOT_DE_PASSE_POSE,
      NF_JWT_KEYSET: keySet.stdout.trim(),
    };
    // 🔴 Les migrations AVANT les exemplaires — le patron de déploiement, celui
    // du service `migrate` du `compose.yaml` généré : une étape à part, en
    // production, qui se termine. La production n'applique RIEN elle-même
    // (`ddl: none`) ; sans ce geste, `/api/posts` rend 500 sur `no such table`
    // et l'étape tombe pour une raison de banc, masquant ce qu'elle garde.
    // `NODE_ENV=production` n'est pas décoratif : en développement, le boot du
    // kernel applique déjà les migrations (`ddl: migrate`) AVANT la commande,
    // qui n'aurait alors plus rien à prouver.
    if (!MONGO) {
      const migre = run(process.execPath, [BIN, "orm:migrate"], APP, {
        ...env,
        NODE_ENV: "production",
      });
      if (
        !/\bapp\s+\d+ appliquées?\s+·\s+0 en attente/u.test(withoutAnsi(migre))
      ) {
        throw new Error(
          `orm:migrate n'a pas mis l'application à jour — sortie :\n${migre}`,
        );
      }
    }
    // Le démarrage est DANS le `try` : s'il lève (boot dégradé, délai), un
    // serveur peut quand même tourner — l'arrêt du `finally` doit le voir.
    try {
      run(
        process.execPath,
        [BIN, "production", "--detach", "--wait"],
        APP,
        env,
      );
      // `--wait` dit que le serveur écoute ; il ne dit pas qu'il RÉPOND. Le
      // boot peut aussi échouer APRÈS l'ouverture du port (hook de cycle de
      // vie), et c'est exactement le cas qu'on garde ici.
      // Deux routes, et la seconde n'est pas un doublon : `/api/posts` vient de
      // l'APPLICATION, `/api/<module>` d'un MODULE — un paquet npm séparé, que
      // le Kernel importe par son nom et dont les controllers sont montés par
      // un autre chemin. Un module qui se charge sans monter ses routes rendait
      // 404 sans que rien ne le signale : le boot est vert, l'inventaire des
      // routes se lit hors serveur, et aucune étape ne le frappait EN VRAI.
      for (const chemin of ["/api/posts", `/api/${MODULE}`]) {
        const res = execFileSync(
          process.execPath,
          [
            "-e",
            `fetch("http://127.0.0.1:${PORTS.NF_PORT}${chemin}")` +
              `.then((r) => { if (!r.ok && r.status !== 401 && r.status !== 403) ` +
              `{ console.error("${chemin} → status " + r.status); process.exit(1); } })` +
              `.catch((e) => { console.error("${chemin} → " + String(e.message ?? e)); process.exit(1); })`,
          ],
          { encoding: "utf8", timeout: 30_000 },
        );
        void res;
      }
      frapperPortesMcp();
      if (MONGO) exigerBriquesMongoose();
    } finally {
      // Toujours, même en échec : un serveur détaché qui survit au banc tient
      // les ports et fait échouer le run SUIVANT sur un symptôme sans rapport.
      spawnSync(process.execPath, [BIN, "stop"], {
        cwd: APP,
        encoding: "utf8",
        env: envDecor(PORTS),
      });
    }
  },
);

step(
  "la démo n'est PAS chargée en production, et l'est en développement (#747)",
  'La démo montre le framework, elle ne sert pas l\'application : `policy: "dev"` au manifeste. ' +
    "Écrite sans, elle partirait en ligne avec ses routes et sa zone à jeton.",
  () => {
    /** Clés des modules chargés sous ce mode, lues par `inspect modules --json`. */
    const loadedKeys = (nodeEnv) => {
      const r = spawnSync(
        process.execPath,
        [BIN, "inspect", "modules", "--json"],
        {
          cwd: APP,
          encoding: "utf8",
          timeout: 600_000,
          env: envDecor(PORTS, { NODE_ENV: nodeEnv }),
        },
      );
      if (r.status !== 0) {
        throw new Error(
          `inspect modules (${nodeEnv}) : code ${r.status} — sortie :\n${withoutAnsi(`${r.stdout}${r.stderr}`)}`,
        );
      }
      const modules = JSON.parse(r.stdout);
      if (!Array.isArray(modules)) {
        throw new Error(
          `inspect modules (${nodeEnv}) : pas un tableau — ${r.stdout}`,
        );
      }
      return modules.map((m) => m.key);
    };
    const dev = loadedKeys("development");
    if (!dev.includes("demo")) {
      throw new Error(
        `la démo manque en développement — modules : ${dev.join(", ")}`,
      );
    }
    const prod = loadedKeys("production");
    if (prod.includes("demo")) {
      throw new Error(
        `la démo est chargée en PRODUCTION — modules : ${prod.join(", ")}`,
      );
    }
  },
);

step(
  "la démo APPELLE son API partenaire avec un jeton (#544, #747)",
  "`demo:partner:call` est livrée pour être lancée : un jeton émis par l'app doit " +
    "ouvrir `/demo/api/partner`, et un émetteur non configuré doit SORTIR en échec en nommant le geste.",
  () => {
    try {
      run(process.execPath, [BIN, "development", "--detach"], APP, {
        NODE_ENV: "development",
      });
      const out = run(
        process.execPath,
        [BIN, "demo:partner:call", "--json"],
        APP,
        { NODE_ENV: "development" },
      );
      // `--json` : une ligne, `{ status, body }`. Le journal peut se mêler à
      // la sortie : on prend la DERNIÈRE ligne qui commence par `{`.
      const ligne = out.split("\n").findLast((l) => l.startsWith("{"));
      const answer = ligne ? JSON.parse(ligne) : null;
      if (answer?.status !== 200) {
        throw new Error(
          `l'API partenaire n'a pas rendu 200 — sortie :\n${out}`,
        );
      }
      const attendu = `https://localhost:${PORTS.NF_PORT_HTTPS}`;
      if (
        answer.body?.identifier !== "admin" ||
        answer.body?.issuer !== attendu
      ) {
        throw new Error(
          `identité inattendue — attendu admin émis par ${attendu}, reçu ${JSON.stringify(answer.body)}`,
        );
      }
      // L'échec DIT : Keycloak non configuré, la commande sort non nul en
      // NOMMANT ce qui manque. Le `.env` généré pose les variables ACTIVES :
      // on les vide dans l'environnement du processus, qui gagne sur le
      // fichier — sinon l'étape mesurerait un Keycloak injoignable.
      const kc = spawnSync(
        process.execPath,
        [BIN, "demo:partner:call", "--issuer", "keycloak"],
        {
          cwd: APP,
          encoding: "utf8",
          timeout: 600_000,
          env: envDecor(PORTS, {
            NODE_ENV: "development",
            NF_KEYCLOAK_ISSUER: "",
            NF_KEYCLOAK_MACHINE_SECRET: "",
          }),
        },
      );
      const dit = `${kc.stdout ?? ""}${kc.stderr ?? ""}`;
      if (kc.status === 0 || !dit.includes("NF_KEYCLOAK_ISSUER")) {
        throw new Error(
          `--issuer keycloak sans configuration : code ${kc.status}, la variable manquante n'est pas nommée — sortie :\n${dit}`,
        );
      }
    } finally {
      spawnSync(process.execPath, [BIN, "stop"], {
        cwd: APP,
        encoding: "utf8",
        env: envDecor(PORTS),
      });
    }
  },
);

/**
 * Port publié par le Keycloak du témoin. Pas celui du gabarit (8444) : c'est
 * celui du Keycloak du DÉPÔT, souvent en marche sur un poste de développement.
 */
const KEYCLOAK_PORT = "8464";

containersOnly(
  "la connexion KEYCLOAK ouvre une session dans l'app générée (#525)",
  "Le realm, le compose, le thème et les variables viennent des tarballs : " +
    "c'est le seul endroit où leur accord se constate de bout en bout.",
  () => {
    // Projet compose NOMMÉ : le démontage final ne vise que ce décor.
    const compose = [
      "compose",
      "-p",
      "nf-devkit-verify-keycloak",
      "--profile",
      "keycloak",
    ];
    const kcEnv = {
      KEYCLOAK_PORT,
      // Sous Linux natif, la clé privée montée (600) n'est lisible que par
      // son propriétaire — le conteneur doit tourner sous le même uid.
      ...(typeof process.getuid === "function"
        ? { KEYCLOAK_UID: String(process.getuid()) }
        : {}),
    };
    const realmFile = path.join(
      APP,
      "docker",
      "keycloak",
      "import",
      "realm.json",
    );
    const realmName = JSON.parse(readFileSync(realmFile, "utf8")).realm;
    const issuer = `https://localhost:${KEYCLOAK_PORT}/realms/${realmName}`;
    const appEnv = { NODE_ENV: "development", NF_KEYCLOAK_ISSUER: issuer };

    // 1. Le certificat que Keycloak va servir — il naît d'ordinaire au premier
    //    démarrage ; la commande le pose sans ouvrir de port.
    //    Le JSON commence à la première ligne `{` : le boot console peut
    //    journaliser avant.
    const certOut = run(
      process.execPath,
      [BIN, "http:certificates", "--json"],
      APP,
      appEnv,
    ).split("\n");
    const certificates = JSON.parse(
      certOut.slice(certOut.findIndex((l) => l.startsWith("{"))).join("\n"),
    );
    // 2. Le realm réaligné sur les ports RÉELS du témoin, par la commande que
    //    la documentation prescrit quand l'application change de port.
    run(
      process.execPath,
      [BIN, "security:keycloak:realm", "--write"],
      APP,
      appEnv,
    );
    const realm = JSON.parse(readFileSync(realmFile, "utf8"));
    const callbacks = realm.clients.flatMap((c) => c.redirectUris ?? []);
    if (!callbacks.some((u) => u.includes(`:${PORTS.NF_PORT_HTTPS}/`))) {
      throw new Error(
        `realm non réaligné sur le port ${PORTS.NF_PORT_HTTPS} : ${callbacks.join(", ")}`,
      );
    }
    const user = realm.users?.[0];
    const password = user?.credentials?.find(
      (c) => c.type === "password",
    )?.value;
    if (!user?.username || !password) {
      throw new Error("realm généré sans compte à mot de passe");
    }

    run("docker", [...compose, "down", "-v"], APP, kcEnv);
    // L'image se télécharge AVANT `up`, avec réessai sur panne réseau
    // seulement : une coupure en route (vécu : quay.io, `unexpected EOF`)
    // rougissait ce test sans aucun défaut du code généré.
    pullImage(compose, "keycloak", kcEnv);
    try {
      run("docker", [...compose, "up", "-d", "--wait", "keycloak"], APP, kcEnv);
      try {
        run(process.execPath, [BIN, "development", "--detach"], APP, appEnv);
        const probe = spawnSync(
          process.execPath,
          [
            ...(certificates.caPath ? [] : ["--use-system-ca"]),
            path.join(
              path.dirname(fileURLToPath(import.meta.url)),
              "keycloak-login-probe.mjs",
            ),
            "--app",
            `https://localhost:${PORTS.NF_PORT_HTTPS}`,
            "--username",
            user.username,
            "--password",
            password,
            ...(certificates.caPath ? ["--ca", certificates.caPath] : []),
          ],
          { encoding: "utf8", timeout: 120_000 },
        );
        const answer = probe.stdout.trim().split("\n").at(-1) ?? "";
        if (probe.status !== 0 || !answer.startsWith("{")) {
          throw new Error(
            `connexion Keycloak échouée (code ${probe.status}) : ${probe.stderr}${probe.stdout}`,
          );
        }
        const session = JSON.parse(answer);
        process.stdout.write(
          `   · session ouverte : ${session.identifier} (${session.roles.join(", ")})\n`,
        );
      } finally {
        spawnSync(process.execPath, [BIN, "stop"], {
          cwd: APP,
          encoding: "utf8",
          env: envDecor(PORTS),
        });
      }
    } finally {
      // Volume compris : Keycloak n'importe un realm qu'à sa CRÉATION, un
      // volume survivant ferait jouer au run suivant le realm d'aujourd'hui.
      spawnSync("docker", [...compose, "down", "-v"], {
        cwd: APP,
        encoding: "utf8",
        env: envDecor(PORTS, kcEnv),
      });
    }
  },
);

step(
  "l'app se laisse INSPECTER sans ouvrir de port",
  "`inspect` doit rendre un flux JSON pur, même si un serveur occupe déjà les ports.",
  () => {
    const out = run(process.execPath, [BIN, "inspect", "routes", "--json"]);
    const routes = JSON.parse(out);
    if (!Array.isArray(routes) || routes.length === 0) {
      throw new Error(
        "aucune route rendue — le plan d'administration est-il monté ?",
      );
    }
    const entity = routes.find((r) => String(r.path).startsWith("/api/posts"));
    if (!entity) {
      throw new Error("les routes de l'entité générée n'apparaissent pas");
    }
  },
);

step(
  "l'app sait ENGENDRER la configuration de son reverse-proxy",
  "`proxy:generate` est publiée et documentée — elle ne rendait RIEN dans une application générée.",
  () => {
    // 🔴 Le défaut que cette étape ferme, et pourquoi il a survécu si longtemps :
    // la commande marchait dans le DÉPÔT, dont la configuration pose
    // `trustedHosts` en liste. Toute application générée garde le défaut du
    // schéma — `false` — et la commande, qui lisait cette clé comme un tableau,
    // levait `domains.filter is not a function`. L'exception partait dans le
    // fail-soft du démarrage : sortie vide, code 0, pas un mot. Aucune assertion
    // de chaîne ne pouvait le voir : il fallait EXÉCUTER la commande dans une
    // application générée, ce que rien ne faisait.
    const conf = run(process.execPath, [BIN, "proxy:generate", "nginx"]);
    if (conf.trim() === "") {
      throw new Error(
        "sortie VIDE — la commande n'a rien produit (exception avalée ?)",
      );
    }
    // Ce que la configuration doit porter pour décrire CETTE application, et
    // pas un gabarit : le tunnel WebSocket, la borne de corps du serveur, et le
    // repli nommé vers le backend qui sert les statiques multi-modules.
    for (const attendu of [
      "map $http_upgrade",
      "client_max_body_size",
      "upstream nodefony",
      "location @nodefony",
      "server_name",
    ]) {
      if (!conf.includes(attendu)) {
        throw new Error(`configuration incomplète — « ${attendu} » absent`);
      }
    }

    // `--out` écrit le fichier ET le DIT : la confirmation partait dans un
    // journal que le boot silencieux d'une commande de module coupe.
    const cible = path.join(ROOT, "nginx-genere.conf");
    const dit = run(process.execPath, [
      BIN,
      "proxy:generate",
      "nginx",
      "--out",
      cible,
    ]);
    if (!existsSync(cible)) {
      throw new Error("`--out` n'a créé aucun fichier");
    }
    if (!dit.includes(cible)) {
      throw new Error(
        `\`--out\` n'annonce pas le fichier écrit — sortie : « ${dit.trim()} »`,
      );
    }

    // Et l'échec se VOIT : une commande qui se plaint en rendant 0 laisse un
    // script d'intégration continuer sur une configuration qui n'existe pas.
    const rate = spawnSync(
      process.execPath,
      [BIN, "proxy:generate", "cible-qui-nexiste-pas"],
      { cwd: APP, encoding: "utf8", timeout: 600_000, env: envDecor(PORTS) },
    );
    if (rate.status === 0) {
      throw new Error(
        "une cible inconnue rend un SUCCÈS — l'échec d'une commande doit sortir en code non nul",
      );
    }
  },
);

step(
  "l'app sait émettre le JETON de sa propre porte MCP",
  "Sans audience déclarée, l'émetteur refuse (`invalid_target`) et `ai:mcp --auth` livre une porte que rien n'ouvre.",
  () => {
    // 🔴 Le défaut que cette étape existe pour fermer : le DÉPÔT savait émettre
    // ce jeton grâce à son module de banc, qui déclarait `security.jwt.audiences`
    // pour toute l'application. Aucune application générée ne l'a — et rien ici
    // ne pouvait le montrer, puisque tous les essais tournaient dans le dépôt.
    // Une audience est une décision d'APPLICATION : elle appartient au gabarit,
    // et une étape qui l'EXÉCUTE est la seule preuve qui vaille.
    const out = run(
      process.execPath,
      [
        BIN,
        "security:mcp:token",
        "--json",
        "--ttl",
        "15",
        "--scope",
        "admin:read",
      ],
      APP,
      // La porte MCP est servie par un module de DÉVELOPPEMENT : sans cet
      // environnement, le CLI démarre en production et la porte n'existe pas.
      { NODE_ENV: "development" },
    );
    const token = JSON.parse(out);
    if (typeof token.access_token !== "string" || !token.access_token) {
      throw new Error("aucun token rendu");
    }
    // L'audience INSCRITE, pas celle demandée : c'est elle que la porte
    // comparera à son propre URI, et elle seule dit que le jeton ouvrira.
    const charge = JSON.parse(
      Buffer.from(token.access_token.split(".")[1], "base64url").toString(),
    );
    if (!String(charge.aud ?? "").endsWith("/nodefony/mcp")) {
      throw new Error(
        `token émis pour « ${charge.aud} » — ce n'est pas la porte MCP`,
      );
    }
  },
);

/**
 * Un `tools/call` sur une porte MCP du serveur témoin — statut et corps, lus
 * dans un process à part (le banc reste synchrone).
 */
function appelMcp(chemin, outil, jeton, args = { text: "jeton-banc" }) {
  const sonde = `
    const r = await fetch("http://127.0.0.1:${PORTS.NF_PORT}${chemin}", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ${jeton ? `authorization: "Bearer ${jeton}",` : ""}
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "${outil}", arguments: ${JSON.stringify(args)} } }),
    });
    console.log(JSON.stringify({ status: r.status, body: await r.text() }));
  `;
  return JSON.parse(
    execFileSync(process.execPath, ["--input-type=module", "-e", sonde], {
      encoding: "utf8",
      timeout: 30_000,
    }),
  );
}

/** Un jeton émis par l'application pour une ressource — `access_token` seul. */
function jetonPour(resource, scope) {
  const out = run(
    process.execPath,
    [
      BIN,
      "security:mcp:token",
      "--json",
      "--ttl",
      "15",
      "--resource",
      resource,
      ...(scope ? ["--scope", scope] : []),
    ],
    APP,
    { NODE_ENV: "development" },
  );
  const token = JSON.parse(out).access_token;
  if (typeof token !== "string" || token === "")
    throw new Error(`aucun jeton rendu pour ${resource}`);
  return token;
}

step(
  "la porte MCP protégée S'OUVRE avec un jeton de l'application, et se REFERME révoqué (#602)",
  "Le jeton signé par l'application est reconnu par sa propre porte — aux conditions de l'authentificateur `jwt` : audience, révocation.",
  () => {
    // Le geste que la note de `create controller --expose oauth` prescrit,
    // ÉCRIT tel qu'elle le dit : l'audience de la porte dans `jwt.audiences`,
    // en expression sur place. Une note fausse (elle a déjà conseillé un import
    // qui faisait un cycle) tombe ici, pas chez l'utilisateur.
    const securite = path.join(APP, "nodefony", "config", "security.ts");
    const source = readFileSync(securite, "utf8");
    const ancre = /audiences: ctx\.isProd\s*\?\s*\[\]\s*:\s*\[/u;
    if (!ancre.test(source))
      throw new Error(
        "bloc `jwt.audiences` du gabarit introuvable — la note de --expose oauth désigne un endroit qui n'existe plus",
      );
    writeFileSync(
      securite,
      source.replace(
        ancre,
        (m) =>
          `${m}\n            \`\${publicBaseUrl(ctx.env)}/mcp/${MCP_OAUTH}\`,` +
          `\n            \`\${publicBaseUrl(ctx.env)}/mcp/${MCP_MIXTE}\`,`,
      ),
    );
    run("npm", ["run", "build"]);
    const ressource = `https://localhost:${PORTS.NF_PORT_HTTPS}/mcp/${MCP_OAUTH}`;
    try {
      run(process.execPath, [BIN, "development", "--detach", "--wait"]);
      const jeton = jetonPour(ressource);
      const ouvert = appelMcp(`/mcp/${MCP_OAUTH}`, `${MCP_OAUTH}_echo`, jeton);
      if (ouvert.status !== 200 || !ouvert.body.includes("jeton-banc"))
        throw new Error(
          `jeton de l'application REFUSÉ par sa propre porte → ${ouvert.status} ${ouvert.body.slice(0, 300)}`,
        );
      // RFC 8707 : un jeton émis pour une AUTRE ressource de la même
      // application (la porte de développement) ne s'y rejoue pas.
      const autre = jetonPour(
        `https://localhost:${PORTS.NF_PORT_HTTPS}/nodefony/mcp`,
      );
      const rejoue = appelMcp(`/mcp/${MCP_OAUTH}`, `${MCP_OAUTH}_echo`, autre);
      if (rejoue.status !== 401)
        throw new Error(
          `jeton d'une AUTRE audience servi → ${rejoue.status} (401 attendu)`,
        );
      // La RED-TEAM des trois portes générées, sur ce serveur, AVANT la
      // rotation : sa session d'administrateur (une session ne doit rien ouvrir)
      // se connecte avec le mot de passe semé. Matrice conçue sans lire la
      // mécanique — chaque vecteur dit ce que la norme exige.
      run(
        process.execPath,
        [
          BIN,
          "security:user:add",
          TEMOIN.username,
          "--password",
          TEMOIN.password,
        ],
        APP,
        { NODE_ENV: "development" },
      );
      // Son administrateur, à mot de passe CONNU : celui d'`admin` dépend du
      // moteur (semé par l'étape de production quand la base est partagée).
      run(
        process.execPath,
        [
          BIN,
          "security:user:add",
          TEMOIN_ADMIN.username,
          "--password",
          TEMOIN_ADMIN.password,
          "--admin",
        ],
        APP,
        { NODE_ENV: "development" },
      );
      run(process.execPath, [REDTEAM_PORTES_MCP]);
      // Le geste d'exploitant qui révoque : changer le mot de passe du compte
      // révoque ses jetons. Le jeton qui ouvrait la porte doit cesser de
      // l'ouvrir AVANT son expiration — c'est ce que la lecture du seul jeu de
      // clés publiques laissait passer.
      run(process.execPath, [
        BIN,
        "security:user:password",
        "admin",
        "--password",
        "Banc-rotation-602!",
      ]);
      // La porte MIXTE : un jeton SANS le scope de l'outil réservé est accepté
      // et ne l'ouvre pas ; le scope l'ouvre. Jetons émis APRÈS la rotation :
      // ils portent le mot de passe courant. `batches: 1` — l'outil refuse un
      // argument qu'il ne déclare pas (`text`).
      const mixte = `https://localhost:${PORTS.NF_PORT_HTTPS}/mcp/${MCP_MIXTE}`;
      const sansScope = appelMcp(
        `/mcp/${MCP_MIXTE}`,
        `${MCP_MIXTE}_batch`,
        jetonPour(mixte),
        { batches: 1 },
      );
      if (!sansScope.body.includes("outil inconnu"))
        throw new Error(
          `porte mixte : outil réservé ouvert par un jeton SANS son scope → ${sansScope.status} ${sansScope.body.slice(0, 300)}`,
        );
      const avecScope = appelMcp(
        `/mcp/${MCP_MIXTE}`,
        `${MCP_MIXTE}_batch`,
        jetonPour(mixte, `${MCP_MIXTE}:write`),
        { batches: 1 },
      );
      if (avecScope.status !== 200 || !avecScope.body.includes("lots traités"))
        throw new Error(
          `porte mixte : jeton au scope ${MCP_MIXTE}:write REFUSÉ → ${avecScope.status} ${avecScope.body.slice(0, 300)}`,
        );
      // `actsForUser` (#648) : `_me` agit AU NOM du propriétaire du jeton — son
      // compte retrouvé par le VRAI résolveur de @nodefony/security, posé dans
      // la requête avant le handler. Le test généré l'éprouve sur des doubles ;
      // seul ce tir prouve le câblage de l'application installée.
      const moi = appelMcp(
        `/mcp/${MCP_MIXTE}`,
        `${MCP_MIXTE}_me`,
        jetonPour(mixte, `${MCP_MIXTE}:read`),
        {},
      );
      if (
        moi.status !== 200 ||
        moi.body.includes('"isError":true') ||
        !moi.body.includes("admin")
      )
        throw new Error(
          `porte mixte : l'outil actsForUser n'a pas agi au nom du propriétaire du jeton → ${moi.status} ${moi.body.slice(0, 300)}`,
        );
      const revoque = appelMcp(`/mcp/${MCP_OAUTH}`, `${MCP_OAUTH}_echo`, jeton);
      if (revoque.status !== 401)
        throw new Error(
          `jeton RÉVOQUÉ encore servi → ${revoque.status} (401 attendu)`,
        );
    } finally {
      spawnSync(process.execPath, [BIN, "stop"], {
        cwd: APP,
        encoding: "utf8",
        env: envDecor(PORTS),
      });
    }
  },
);

// ── Rapport ─────────────────────────────────────────────────────────────────
process.stdout.write("\n━━ verdict\n");
for (const s of steps) {
  process.stdout.write(
    s.skipped
      ? `  ⏭ ${s.label} (sans objet — ${s.skipped})\n`
      : `  ${s.ok ? "✅" : "❌"} ${s.label} (${Math.round(s.ms)} ms)\n`,
  );
}
// Un saut se COMPTE dans le verdict : « tout est vert » sur huit étapes sur
// quatorze ne dit pas la même chose que sur quatorze.
const sautees = steps.filter((s) => s.skipped).length;
const report = {
  steps,
  app: APP,
  generatedAt: null,
  // Le décor est une VARIABLE du verdict, pas un détail d'exécution : sous
  // `--link`, l'étape production ne prouve rien sur les dépendances déclarées.
  decor: LINKED ? "lié au checkout (--link)" : "isolé (tarballs, hors dépôt)",
  isolation,
};
if (existsSync(ROOT)) {
  writeFileSync(
    path.join(ROOT, "report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
  );
}
if (!failed && !keep) {
  rmSync(ROOT, { recursive: true, force: true });
} else if (failed) {
  // ⚠️ Sur une forge, cette machine est JETÉE à la fin du job : le chemin ne
  // désigne alors rien, et il envoie le lecteur ouvrir un dossier qui n'existe
  // plus. Ce qu'il lui reste est l'objet déposé — c'est cela qu'il faut nommer.
  process.stdout.write(
    process.env.CI
      ? `\n  décor NON récupérable (machine de forge jetée) — la preuve est` +
          ` dans l'objet déposé du job, pas dans ${APP}\n`
      : `\n  décor CONSERVÉ pour investigation : ${APP}\n`,
  );
}
process.stdout.write(
  failed
    ? "\n❌ le code généré ne tient pas — corrige avant de dire « fait »\n"
    : `\n✅ le code généré compile, se teste et répond${sautees > 0 ? ` — ${sautees} étape(s) SANS OBJET sur ce moteur, non éprouvées` : ""}\n`,
);
process.exit(failed ? 1 : 0);
