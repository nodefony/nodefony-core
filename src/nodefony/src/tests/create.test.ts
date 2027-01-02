import { assert } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  readdirSync,
  statSync,
  symlinkSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { version } from "../../package.json";
import {
  argvMcpWiring,
  commandWithName,
  createExitCode,
  createLauncherOf,
  freeNameFor,
  nameRequiredMessage,
  migrationFailureCause,
  shouldAskForType,
  parseCreateArgv,
  mcpWiringPlan,
  renderDryRun,
  runCreateCommand,
  tablesTouchedBySql,
  type ICreateRequest,
} from "../cli/create";
import { RELEASE_QUARANTINE_BYPASS_ENV } from "../cli/releaseQuarantine";
import { AGENT_TARGETS, pointeursInstructions } from "../cli/agentTargets";
import { IMAGE_NODEFONY_BIN } from "../cli/nodefonyBin";
import { createAppCommand, NODE_ENGINE_LABEL } from "../cli/installCommand";
import {
  DATABASE_CHOICES,
  FRONTEND_CHOICES,
  LICENSE_CHOICES,
  getScaffoldSpec,
  flagFor,
} from "../cli/scaffold/spec";
import {
  findPackageRoot,
  resolveLocalWorkspaces,
  resolveAnswers,
  linkLocalDeps,
  runScaffold,
  ScaffoldConflictError,
  type TScaffoldAnswers,
  getScaffoldContext,
  hydrateQuestion,
  findModuleClassAnchor,
  filterProbe,
  malformedProbe,
  FRONTEND_PARAMS,
  wireGrantableScope,
  renderDemoModule,
  LICENSE_FILE_NAMES,
} from "../cli/scaffold/engine";
import { ScaffoldWriter, diffLines } from "../cli/scaffold/writer";
import { readBrandFavicon, readBrandLogo } from "../cli/scaffold/brandAssets";
import { frameworkPeerRange } from "../cli/scaffold/versions";
import { checkPackageDeps } from "../kernel/checks/packageDeps";
import {
  diskManifestReader,
  manifestFileWith,
  readManifestCode,
} from "../kernel/checks/sourceText";
import { askMissing, scaffoldQuestion } from "../cli/scaffold/interactive";
import { ask } from "../cli/ask";
import type { IQuestion } from "../cli/question";
import {
  answerEachQuestion,
  FakeKeyboard,
  FakeScreen,
  pick,
  readScreen,
  whenAsking,
} from "./questionTerminal";
import type { IScaffoldTypeSpec } from "../cli/scaffold/spec";
import { SysExit } from "../cli/sysexits";
import { SCAFFOLD_VERSIONS as VERSION_CATALOG } from "../cli/scaffold/versions";

const argv = (...words: string[]): string[] => ["node", "nodefony", ...words];

/**
 * Le CODE de TOUT le manifeste d'une app générée — racine ET fragments de
 * `nodefony/config/`, commentaires retirés.
 *
 * Viser `nodefony.config.ts` en dur rendait ces contrôles aveugles dès qu'un
 * bloc est extrait : ils cherchaient `roleHierarchy` dans l'index alors qu'il
 * vit dans son fragment, et rendaient « absent » ce qui est simplement
 * ailleurs. C'est la panne exacte que le lecteur partagé existe pour empêcher.
 */
const manifesteComplet = (dest: string): string =>
  readManifestCode(dest, diskManifestReader);

/** Le fichier qui PORTE un motif du manifeste — celui qu'un écrivain modifie. */
const fichierPortant = (dest: string, motif: RegExp): string =>
  manifestFileWith(dest, diskManifestReader, motif);

/** L'ancre de la hiérarchie de rôles, telle que le générateur la cherche. */
const ANCRE_ROLES = /roleHierarchy\s*:\s*\{/u;

/** Rend le scaffold app dans un dossier de test avec réponses explicites. */
const scaffold = (
  dir: string,
  // `string[]` compris : la réponse `agents` est une LISTE (plusieurs agents se
  // servent côte à côte). Le type du moteur (`TScaffoldAnswers`) le porte déjà ;
  // ce helper le restreignait, et l'écart ne s'est vu qu'au typecheck du dépôt —
  // vitest efface les types, un `npm test` vert n'en dit rien.
  answers: TScaffoldAnswers,
  force = false,
  // Ces tests portent sur l'application elle-même : sans démo, sauf à la
  // demander (`demo: true`). La réponse explicite les garde indépendants du
  // défaut, éprouvé à part par `runScaffold` sans réponse.
) =>
  runScaffold(
    { type: "app", answers: { demo: false, ...answers }, dir, force },
    version,
  );

/**
 * Ce qu'une app générée DIT elle-même : sa porte, et rien d'autre.
 *
 * La porte ne porte que ce qui est propre à CETTE application ; le savoir-faire
 * du framework vit dans les skills livrés par les paquets, qui suivent la
 * version installée. Un test qui affirme « l'app générée dit ceci » parle donc
 * de `AGENTS.md`, et un test qui affirme « le framework enseigne ceci » va lire
 * le skill — ce sont deux affirmations différentes, et les confondre ferait
 * remonter dans la porte ce qu'on en a sorti.
 */
const docsAgent = (dest: string): string =>
  readFileSync(path.join(dest, "AGENTS.md"), "utf8");

/**
 * Retire d'une app générée le service d'EXEMPLE et sa déclaration.
 *
 * Une cible sans le moindre service reste un cas RÉEL — un module créé
 * `--no-service`, une application antérieure à cet exemple — et c'est celui que
 * les tests ci-dessous éprouvent : `create service` doit alors CRÉER la liste
 * `@services([…])`, pas seulement y ajouter un nom. Depuis que « Minimal » pose
 * un exemple, ce décor ne naît plus tout seul : il se construit, explicitement,
 * plutôt que de laisser quatre tests changer de sujet sans le dire.
 */
const sansServiceExemple = (dest: string): void => {
  for (const relatif of [
    ["nodefony", "service", "GreetingService.ts"],
    ["nodefony", "interfaces", "IGreetingService.ts"],
    ["tests", "GreetingService.test.ts"],
  ]) {
    const file = path.join(dest, ...relatif);
    if (existsSync(file)) rmSync(file);
  }
  const indexPath = path.join(dest, "index.ts");
  const purge = readFileSync(indexPath, "utf8")
    .replace(/^import GreetingService from "[^"]+";\n/mu, "")
    .replace(/^@services\(\[GreetingService\]\)\n/mu, "")
    // L'import du décorateur devient inutilisé — `noUnusedLocals` le refuserait
    // au typecheck de l'app générée, et un décor qui ne compile pas n'éprouve
    // rien.
    .replace(
      /^import \{ Module, appConfigJsonSchema, services \}/mu,
      "import { Module, appConfigJsonSchema }",
    );
  writeFileSync(indexPath, purge);
};

const readJson = (p: string): Record<string, Record<string, string>> =>
  JSON.parse(readFileSync(p, "utf8")) as Record<string, Record<string, string>>;

/**
 * Le CODE d'un fichier, commentaires ôtés.
 *
 * Ce que la règle « identité par `@CurrentUser()`, pas `RequestContext` brut »
 * veut dire : le code généré ne doit pas ENSEIGNER la mauvaise API. Elle ne dit
 * rien des commentaires — et le template en a un légitime, qui montre
 * `RequestContext.getUser()` dans `initialize()` : ce hook est appelé SANS
 * argument (`controller.initialize()`), un décorateur de paramètre n'y est donc
 * pas injectable. Une assertion posée sur le fichier entier confondait les deux
 * et tombait sur un commentaire juste.
 */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, "") // blocs
    .replace(/(^|[^:])\/\/.*$/gmu, "$1"); // lignes (hors `://` d'une URL)
}

/**
 * Empreinte COMPLÈTE d'une arborescence : chemin relatif → contenu.
 *
 * Sert les contrôles « aucun geste partiel » : comparer l'empreinte avant et
 * après un scaffold qui refuse prouve à la fois qu'aucun fichier n'a été
 * ajouté ET qu'aucun n'a été réécrit — ce qu'un `assert.throws` seul ne dit
 * pas (un moteur peut parfaitement écrire cinq fichiers puis lever).
 */
function snapshotTree(dir: string): Map<string, string> {
  const snap = new Map<string, string>();
  for (const entry of readdirSync(dir, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const abs = path.join(entry.parentPath, entry.name);
    snap.set(path.relative(dir, abs), readFileSync(abs, "utf8"));
  }
  return snap;
}

/** L'arborescence est restée octet pour octet celle de `before`. */
function assertTreeUnchanged(before: Map<string, string>, dir: string): void {
  const after = snapshotTree(dir);
  const added = [...after.keys()].filter((f) => !before.has(f));
  assert.deepEqual(added, [], "fichiers écrits malgré le refus");
  const removed = [...before.keys()].filter((f) => !after.has(f));
  assert.deepEqual(removed, [], "fichiers supprimés malgré le refus");
  for (const [file, content] of before) {
    assert.equal(after.get(file), content, `${file} réécrit malgré le refus`);
  }
}

/** Aucun résidu de template dans le rendu (tag eta oublié = projet corrompu). */
function assertNoEtaResidue(dest: string): void {
  assertTypeSound(dest);
  for (const entry of readdirSync(dest, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isFile()) {
      const content = readFileSync(
        path.join(entry.parentPath, entry.name),
        "utf8",
      );
      assert.notInclude(content, "<%", `tag eta résiduel dans ${entry.name}`);
      // Eta AVALE le saut de ligne qui suit un tag placé en FIN de ligne : la
      // ligne suivante se recolle à la précédente. Le rendu reste valide (aucun
      // résidu `<%`), mais le fichier part avec un TSDoc recousu ou un type
      // coupé en deux. Le contrôle vivait sur deux scaffolds seulement — et le
      // défaut est réapparu ailleurs le jour où un troisième gabarit a rendu la
      // même forme. Il est donc ici, avec le contrôle frère : un rendu eta se
      // vérifie au même endroit, quel que soit le scaffold.
      if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
        assert.notMatch(
          content,
          /^ \*.*\S \*$/mu,
          `ligne de TSDoc recollée dans ${entry.name} — tag eta en fin de ligne`,
        );
      }
    }
  }
}

/**
 * Le code rendu ne se TAIT pas au compilateur : aucune conversion `x as T`
 * (seul `as const` est admis), et aucun bloc TSDoc coupé par une ligne vide.
 *
 * Motif : `create module` engendrait trois conversions — dont une depuis `any`
 * et une qui effaçait `null` d'un `Container | null` — que la garde du dépôt a
 * refusées au premier commit d'un paquet né de la commande. Une conversion fait
 * taire le typage sans rien vérifier : si la valeur n'est pas un `T`, l'erreur
 * sort plus loin, en production, sans désigner la conversion. Et une ligne vide
 * dans un TSDoc ferme le bloc pour certains lecteurs : la fiche du symbole perd
 * tout ce qui suit.
 */
function assertTypeSound(dest: string): void {
  for (const entry of readdirSync(dest, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !/\.(tsx?|vue|svelte)$/u.test(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name);
    if (file.includes(`${path.sep}node_modules${path.sep}`)) continue;
    const raw = readFileSync(file, "utf8");
    // Un composant Vue/Svelte porte son TypeScript dans <script> : on ne lit que lui.
    const chunks: { text: string; line: number }[] = /\.(vue|svelte)$/u.test(
      entry.name,
    )
      ? [...raw.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gu)].map((m) => ({
          text: m[1] ?? "",
          line: raw.slice(0, m.index).split("\n").length - 1,
        }))
      : [{ text: raw, line: 0 }];
    for (const chunk of chunks) {
      // L'ARBRE syntaxique décide : « as » dans une chaîne, un gabarit Angular
      // ou un alias d'import (`import { a as b }`) n'est pas une conversion.
      const sf = ts.createSourceFile(
        file,
        chunk.text,
        ts.ScriptTarget.Latest,
        true,
        entry.name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const visit = (node: ts.Node): void => {
        const isConstCast =
          ts.isAsExpression(node) &&
          ts.isTypeReferenceNode(node.type) &&
          node.type.typeName.getText(sf) === "const";
        if (
          (ts.isAsExpression(node) && !isConstCast) ||
          ts.isTypeAssertionExpression(node)
        ) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          assert.fail(
            `conversion de type non vérifiée (${path.relative(dest, file)}:${line + 1 + chunk.line}) : ${node.getText(sf).split("\n")[0]}`,
          );
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    if (!/\.tsx?$/u.test(entry.name)) continue;
    let inDoc = false;
    raw.split("\n").forEach((line, index) => {
      const where = `${path.relative(dest, file)}:${index + 1}`;
      if (/^\s*\/\*\*/u.test(line) && !line.includes("*/")) inDoc = true;
      else if (inDoc && line.includes("*/")) inDoc = false;
      else if (inDoc) {
        assert.match(
          line,
          /^\s*\*/u,
          `TSDoc coupé par une ligne vide (${where}) après : ${raw.split("\n")[index - 1] ?? ""}`,
        );
      }
    });
  }
}

describe("nodefony create — scaffold 3 fronts (spec + moteur + CLI)", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), "nf-create-"));
  });
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  describe("parseCreateArgv (adaptateur argv)", () => {
    it("parse type/name + défauts (answers partielles vides)", () => {
      const req = parseCreateArgv(argv("create", "app", "mon-app"));
      assert.deepEqual(req, {
        help: false,
        type: "app",
        answers: { name: "mon-app" },
        dir: undefined,
        force: false,
        yes: false,
        install: true,
        migrate: true,
        git: true,
        dryRun: false,
        verbose: false,
        describeJson: false,
        answersJson: undefined,
      });
    });

    it("flags → answers : --preset --frontend --link/--no-link --yes --dir", () => {
      const req = parseCreateArgv(
        argv(
          "create",
          "app",
          "x",
          "--preset",
          "minimal",
          "--frontend",
          "react",
          "--no-link",
          "--yes",
          "--dir",
          "a/b",
          "--force",
          "--no-install",
          "--no-git",
        ),
      );
      assert.deepEqual(req, {
        help: false,
        type: "app",
        answers: {
          name: "x",
          preset: "minimal",
          frontend: "react",
          link: false,
        },
        dir: "a/b",
        force: true,
        yes: true,
        install: false,
        migrate: true,
        git: false,
        dryRun: false,
        verbose: false,
        describeJson: false,
        answersJson: undefined,
      });
    });

    it("--dry-run / -n : simulation demandée", () => {
      const long = parseCreateArgv(argv("create", "app", "x", "--dry-run"));
      const short = parseCreateArgv(argv("create", "app", "x", "-n"));
      assert.isTrue((long as ICreateRequest).dryRun);
      assert.isTrue((short as ICreateRequest).dryRun);
    });

    it("--git-hooks → answers.gitHooks (déclaré dans la spec, sinon le moteur l'IGNORERAIT)", () => {
      const req = parseCreateArgv(
        argv("create", "app", "x", "--git-hooks", "--yes"),
      ) as ICreateRequest;
      assert.isTrue(req.answers.gitHooks);
      // La spec porte la question — `advanced` : jamais posée en dialogue (le
      // défaut SANS hooks est sûr : le filet complet est la CI), mais présente,
      // sinon `resolveAnswers` jetterait la réponse sans un mot.
      const q = getScaffoldSpec("app")[0]?.questions.find(
        (x) => x.key === "gitHooks",
      );
      assert.isDefined(q);
      assert.isTrue(q?.advanced);
      assert.strictEqual(q?.default, false);
    });

    it("type inconnu / option inconnue → error", () => {
      assert.property(parseCreateArgv(argv("create", "plugin", "x")), "error");
      assert.property(
        parseCreateArgv(argv("create", "app", "ok", "--nope")),
        "error",
      );
    });

    // #431 — `npm init` a habitué tout le monde à `--name`, et un agent qui
    // recompose l'appel de mémoire l'écrit ainsi. Mesuré au banc de
    // découvrabilité : c'est le TOUT PREMIER échec d'un run
    // (`npm create nodefony@alpha -- --name chat-app`). Le refus tient ; ce
    // qu'on ajoute, c'est la forme juste, composée avec la valeur donnée.
    it("🔴 « --name » refusé NOMME la forme attendue, avec la valeur donnée", () => {
      const r = parseCreateArgv(argv("create", "app", "--name", "chat-app"));
      assert.property(r, "error");
      const message = (r as { error: string }).error;
      assert.include(message, "argument");
      assert.include(message, "nodefony create app chat-app");
      // Sans valeur exploitable, la forme est donnée en gabarit.
      const seul = parseCreateArgv(argv("create", "app", "--name"));
      assert.include((seul as { error: string }).error, "create app <nom>");
      // Une option réellement inconnue garde son message court.
      const autre = parseCreateArgv(argv("create", "app", "ok", "--nope"));
      assert.notInclude((autre as { error: string }).error, "argument");
    });
  });

  describe("migration de la table neuve — ne rien appliquer d'autre", () => {
    it("SQLite : la table et son index → la seule table neuve", () => {
      const sql =
        "CREATE TABLE `gizmos` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`label` text NOT NULL\n);\n" +
        "--> statement-breakpoint\n" +
        "CREATE INDEX `gizmos_label_idx` ON `gizmos` (`label`);";
      assert.deepEqual(tablesTouchedBySql(sql), ["gizmos"]);
    });

    it("PostgreSQL : la table VISÉE par une clé étrangère n'est pas touchée, ni « ON DELETE » une table", () => {
      // Le piège : `ON` lu partout faisait de DELETE et UPDATE des tables, et
      // une `REFERENCES "users"` comptait `users` comme modifiée — l'entité qui
      // pointe vers un compte n'aurait jamais été migrée.
      const sql =
        'CREATE TABLE "orders" ("id" uuid PRIMARY KEY NOT NULL, "user_id" uuid NOT NULL);\n' +
        "--> statement-breakpoint\n" +
        'ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_users_id_fk" FOREIGN KEY ("user_id") ' +
        'REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;\n' +
        "--> statement-breakpoint\n" +
        'CREATE UNIQUE INDEX "orders_user_id_idx" ON "orders" USING btree ("user_id");';
      assert.deepEqual(tablesTouchedBySql(sql), ["orders"]);
    });

    it("🔴 une entité modifiée en attente entre dans le diff → nommée, donc pas appliquée", () => {
      const sql =
        "CREATE TABLE `gizmos` (`id` text PRIMARY KEY NOT NULL);\n" +
        "--> statement-breakpoint\n" +
        "ALTER TABLE `products` ADD `price` integer;";
      assert.deepEqual(tablesTouchedBySql(sql), ["gizmos", "products"]);
    });

    it("une recréation SQLite (`__new_<table>`) compte comme une autre table", () => {
      const sql =
        "CREATE TABLE `__new_products` (`id` text PRIMARY KEY NOT NULL);\n" +
        "DROP TABLE `products`;";
      assert.deepEqual(tablesTouchedBySql(sql), ["__new_products", "products"]);
    });

    it("--no-migrate se lit ; sans lui, la migration est le défaut", () => {
      const sans = parseCreateArgv(
        argv("create", "entity", "Gizmo", "--no-migrate"),
      ) as ICreateRequest;
      const avec = parseCreateArgv(
        argv("create", "entity", "Gizmo"),
      ) as ICreateRequest;
      assert.isFalse(sans.migrate);
      assert.isTrue(avec.migrate);
    });
  });

  describe("code de sortie — un artefact cassé ne se signale pas en 0", () => {
    it("🔴 build tenté et RATÉ → SOFTWARE, pas OK", () => {
      // Le défaut fermé : la commande écrivait « npm run build a échoué » puis
      // rendait 0. Le message se noie dans la sortie, et aucun automate — chaîne
      // d'intégration, banc, agent qui enchaîne — ne peut distinguer une
      // application prête d'une application à réparer. C'est ce qui a laissé le
      // front d'une application générée ne pas se bâtir sans que rien ne tombe.
      assert.equal(createExitCode("succeeded", "failed"), SysExit.SOFTWARE);
    });

    it("build réussi → OK", () => {
      assert.equal(createExitCode("succeeded", "succeeded"), SysExit.OK);
    });

    it("installation SAUTÉE → OK : rien n'a été tenté, et c'est dit", () => {
      // `--no-install` saute aussi le build. Rendre un échec ici punirait un
      // geste volontaire, que les prochaines étapes affichent déjà.
      assert.equal(createExitCode("skipped", "skipped"), SysExit.OK);
    });

    it("🔴 installation TENTÉE et ratée → SOFTWARE, pas OK", () => {
      // Le défaut fermé : `installed` était un booléen, et `false` disait à la
      // fois « sautée par --no-install » et « tentée et ratée ». Le second cas
      // rendait donc 0 — alors que rien n'est installé, rien n'est construit,
      // rien n'est formaté et la migration initiale n'est pas écrite :
      // l'utilisateur reçoit une application qui ne peut pas démarrer, avec un
      // succès affiché. Constaté sur le décor du banc de découvrabilité, dont
      // l'application témoin n'a JAMAIS eu de `dist/`.
      assert.equal(createExitCode("failed", "skipped"), SysExit.SOFTWARE);
    });

    it("🔴 #679 — étape BLOQUÉE par la configuration → CONFIG (78), pas SOFTWARE", () => {
      // Une entité d'un autre dialecte, une base qui ne répond pas : la commande
      // n'a rien cassé. 70 envoyait chercher un bug dans le générateur.
      assert.equal(createExitCode("succeeded", "blocked"), SysExit.CONFIG);
      assert.equal(createExitCode("skipped", "blocked"), SysExit.CONFIG);
    });

    it("un échec franc l'emporte sur une étape bloquée", () => {
      assert.equal(createExitCode("failed", "blocked"), SysExit.SOFTWARE);
    });
  });

  describe("spec déclarative (contrat des 3 fronts)", () => {
    it("JSON-able : survit à un round-trip JSON sans perte", () => {
      const spec = getScaffoldSpec();
      const round = JSON.parse(JSON.stringify(spec)) as typeof spec;
      assert.deepEqual(round, spec);
      assert.equal(spec[0]!.type, "app");
      assert.isAtLeast(spec[0]!.questions.length, 4);
    });

    it("resolveAnswers : défauts, pattern, choix, askIf", () => {
      const [spec] = getScaffoldSpec("app");
      const caps = { hasCheckout: false };
      const ok = resolveAnswers(spec!, { name: "mon-app" }, caps);
      assert.equal(ok.preset, "complete");
      assert.equal(ok.frontend, "none");
      assert.equal(ok.link, false); // askIf hasCheckout=false → forcé false
      assert.throws(
        () => resolveAnswers(spec!, { name: "Bad_Name" }, caps),
        /kebab-case/,
      );
      assert.throws(
        () => resolveAnswers(spec!, { name: "x", preset: "big" }, caps),
        /preset invalide/,
      );
      assert.throws(
        // `solid` n'est ni un preset @nodefony/frontend ni un scaffold — le
        // contrat refuse ce que le moteur ne rend pas. Vaut pour toute valeur
        // hors de la liste des frontends réellement générables.
        () => resolveAnswers(spec!, { name: "x", frontend: "solid" }, caps),
        /frontend invalide/,
      );
    });
  });

  describe("moteur — preset complete", () => {
    it("vitrine complète : infra docker + toutes les briques, zéro résidu", () => {
      const dest = path.join(tmp, "full");
      const r = scaffold(dest, { name: "full" });
      // Un layer peut RÉÉCRIRE le fichier d'un layer précédent (`complete`
      // remplace le `.env.example` de `base`) : le fichier n'existe qu'une
      // fois, la liste annoncée à l'utilisateur aussi.
      assert.deepEqual(
        r.files.filter((f, i) => r.files.indexOf(f) !== i),
        [],
        "fichier annoncé deux fois",
      );
      for (const f of [
        "package.json",
        "tsconfig.json",
        "rolldown.config.ts",
        "env.ts",
        "nodefony.config.ts",
        "index.ts",
        ".gitignore",
        "README.md",
        "compose.yaml",
        ".oxlintrc.json",
        "vitest.config.ts",
        path.join("nodefony", "controllers", "HomeController.ts"),
        path.join("tests", "config.test.ts"),
        path.join("tests", "e2e.test.ts"),
        path.join(
          "docker",
          "grafana",
          "provisioning",
          "datasources",
          "loki.yaml",
        ),
        ".env",
        ".env.example",
        path.join("nodefony", "security", "provisionUsers.ts"),
      ]) {
        assert.isTrue(existsSync(path.join(dest, f)), `manque ${f}`);
      }
      // L'application est GÉNÉRIQUE (#746) : aucun exemple à supprimer avant
      // d'écrire. Ces fichiers vivent dans la démo (`templates/demo/`).
      for (const f of [
        path.join("nodefony", "controllers", "HelloController.ts"),
        path.join("nodefony", "controllers", "LiveController.ts"),
        path.join("nodefony", "controllers", "PartnerController.ts"),
        path.join("nodefony", "command", "PartnerCallCommand.ts"),
        path.join("nodefony", "service", "AppInfoService.ts"),
        path.join("nodefony", "service", "AppBannerService.ts"),
      ]) {
        assert.isFalse(existsSync(path.join(dest, f)), `exemple résiduel ${f}`);
      }
      const security = readFileSync(
        path.join(dest, "nodefony", "config", "security.ts"),
        "utf8",
      );
      assert.notInclude(security, "partner");
      assert.notInclude(
        readFileSync(path.join(dest, ".env"), "utf8"),
        "MACHINE_SECRET",
      );
      assert.notInclude(
        readFileSync(path.join(dest, "env.ts"), "utf8"),
        "MACHINE_SECRET",
      );
      const pkg = readJson(path.join(dest, "package.json"));
      assert.equal(pkg["dependencies"]!["nodefony"], `^${version}`);
      assert.property(pkg["dependencies"], "@nodefony/drizzle");
      // Le hachage de mot de passe est un chemin PAR DÉFAUT (argon2id, RFC
      // 9106) et le provisionnement seede un compte au boot. `@nodefony/user`
      // déclare le binding en peer OPTIONNELLE — pour la bibliothèque, pas pour
      // l'application. Sans cette dépendance, une app générée démarre en
      // développement et meurt en production sur `Cannot find package
      // '@node-rs/argon2'` : trouvé par un agent tiers, jamais par nos tests,
      // parce qu'aucun d'eux ne démarrait l'app en production.
      assert.property(pkg["dependencies"], "@node-rs/argon2");
      assert.property(pkg["scripts"], "infra:up");
      // Sans front, le build reste back seul (pas de frontend:build fantôme).
      assert.notInclude(pkg["scripts"]!["build"], "frontend:build");
      // Les DEUX verbes de diagnostic, jamais l'un sans l'autre : `check` est
      // statique (répond sur une app cassée), `inspect` est runtime (ce qui est
      // VRAIMENT monté). Un agent les apprend ensemble, et n'en exposer qu'un
      // laisse croire que l'autre n'existe pas.
      // Le script `check` a été RETIRÉ : il n'était qu'un alias de `doctor`,
      // et son nom entrait en collision de sens avec `typecheck` et
      // `format:check`, qui vérifient bel et bien quelque chose de précis.
      assert.notProperty(pkg["scripts"], "check");
      assert.property(pkg["scripts"], "doctor");
      assert.property(pkg["scripts"], "inspect");
      // `ai:sync` pose les skills livrés par les paquets. Sans cette ligne, le
      // verbe existe et personne ne l'apprend — le défaut mesuré au banc sur
      // les commandes maison (`nodefony doctor` employé 5 fois sur 63).
      assert.property(pkg["scripts"], "ai:sync");
      // `clean` ne peut PAS s'appuyer sur `rimraf` : il n'est pas dans les
      // devDependencies du gabarit, et un script qui échoue au premier usage
      // est pire qu'un script absent.
      assert.property(pkg["scripts"], "clean");
      assert.notInclude(pkg["scripts"]!["clean"], "rimraf");
      // `verify` : UNE commande qui enchaîne les gates. Mesuré au banc de
      // découvrabilité (tâche 13) — un agent a livré du code qui ne compilait
      // pas sans avoir lancé le typecheck une seule fois, alors que les quatre
      // gates étaient documentés séparément. Quatre commandes à composer, c'est
      // zéro commande lancée ; le gate oublié était toujours `typecheck`, le
      // seul que le build ne fait pas.
      assert.property(pkg["scripts"], "verify");
      for (const gate of [
        "typecheck",
        "lint",
        // `format:check` et non `format` : le second RÉÉCRIT, il ne vérifie rien.
        // Sans lui, un `verify` vert cohabitait avec un dépôt non formaté, et le
        // gate de forme de la CI générée tombait après coup, ailleurs.
        "format:check",
        "test",
        // `doctor`, jamais « check » : l'alias a été retiré, et son nom entrait
        // en collision de sens avec les deux gates ci-dessus, qui vérifient bel
        // et bien quelque chose de précis. Un `verify` qui enchaîne
        // `format:check` puis `check` ne dit à personne ce que le second fait.
        "doctor",
      ]) {
        assert.include(
          pkg["scripts"]!["verify"],
          gate,
          `verify doit enchaîner « ${gate} »`,
        );
        assert.property(
          pkg["scripts"],
          gate,
          `verify appelle « ${gate} », qui doit exister`,
        );
      }
      // Le gate LENT reste dehors : un `verify` qui boote l'app ne serait plus
      // lancé, et on aurait remplacé quatre gates oubliés par un seul.
      assert.notInclude(pkg["scripts"]!["verify"], "e2e");
      assertNoEtaResidue(dest);
      assert.isEmpty(r.linked);
    });

    it("application générique : racine sans version, /api fermé, e2e sur / + /livez + login (#746)", () => {
      const dest = path.join(tmp, "livefull");
      scaffold(dest, { name: "livefull" });
      const index = readFileSync(path.join(dest, "index.ts"), "utf8");
      assert.include(index, "@controllers([HomeController])");
      assert.notInclude(index, "addCommand(");
      // Racine : le NOM, rien d'autre — une version figée à la création serait
      // fausse après mise à jour, et c'est une empreinte offerte.
      const home = readFileSync(
        path.join(dest, "nodefony", "controllers", "HomeController.ts"),
        "utf8",
      );
      // Négociation (#797) : un programme garde `{ app }`, un navigateur
      // reçoit la page — ni l'un ni l'autre ne porte la version.
      assert.include(home, 'this.renderJson({ app: "livefull" }, 200, vary)');
      assert.include(home, "text\\/html");
      assert.notInclude(home, version);
      const homePage = readFileSync(
        path.join(dest, "nodefony", "home", "homePage.ts"),
        "utf8",
      );
      assert.notInclude(homePage, version);
      // `/api` FERMÉ : `main` sans `anonymous`.
      const security = readFileSync(
        path.join(dest, "nodefony", "config", "security.ts"),
        "utf8",
      );
      assert.match(
        security,
        /main: \{\s*pattern: "\^\/api",\s*authenticators: \["session"\],\s*\}/u,
      );
      // L'e2e généré éprouve ce contrat, et plus aucune route retirée.
      const e2e = readFileSync(path.join(dest, "tests", "e2e.test.ts"), "utf8");
      assert.include(e2e, 'z.strictObject({ app: z.literal("livefull") })');
      // Sans route sous `/api`, le routeur répond 404 AVANT le pare-feu : la
      // fermeture se prouve sur la première entité (voir le cas « GET sans
      // session → 401 »), jamais sur un chemin inexistant.
      assert.include(e2e, '"/api sans route : 404 avant le pare-feu');
      assert.notInclude(e2e, "toBe(401)");
      assert.notInclude(e2e, "adminLogin");
      assert.include(e2e, "/livez");
      for (const gone of [
        "/api/hello",
        "/api/echo",
        "/api/live",
        "NodefonySocket",
      ]) {
        assert.notInclude(e2e, gone);
      }
    });

    it("secrets PAR-PROJET : .env porte 3 clés uniques, .gitignore l'exclut", () => {
      const dest = path.join(tmp, "sec");
      scaffold(dest, { name: "sec" });
      const local = readFileSync(path.join(dest, ".env"), "utf8");
      const keys = ["NF_TOTP_KEY", "NF_WEBHOOK_KEY", "NF_CSRF_SECRET"];
      const values: string[] = [];
      for (const k of keys) {
        const m = local.match(new RegExp(`^${k}=(.+)$`, "m"));
        assert.isNotNull(m, `clé ${k} absente de .env`);
        // 32 octets base64 = 44 caractères — le format AES-256-GCM attendu.
        assert.lengthOf(m[1]!, 44);
        values.push(m[1]!);
      }
      assert.lengthOf(new Set(values), 3, "les 3 clés doivent être distinctes");
      // Deux apps générées ne partagent JAMAIS une clé (aléatoire par projet).
      const dest2 = path.join(tmp, "sec2");
      scaffold(dest2, { name: "sec2" });
      const local2 = readFileSync(path.join(dest2, ".env"), "utf8");
      assert.notInclude(local2, values[0]!);
      // La notice COMMITÉE ne porte AUCUNE valeur de secret ; le .gitignore
      // exclut `.env` et ne réadmet que la notice — en lignes entières.
      const notice = readFileSync(path.join(dest, ".env.example"), "utf8");
      for (const v of values) assert.notInclude(notice, v);
      const gitignore = readFileSync(path.join(dest, ".gitignore"), "utf8");
      assert.match(gitignore, /^\/\.env$/mu);
      assert.match(gitignore, /^\/\.env\.\*$/mu);
      assert.match(gitignore, /^!\/\.env\.example$/mu);
      // Là où `security:mcp:key --write` pose le secret de Claude Code.
      assert.match(gitignore, /^\.claude\/settings\.local\.json$/mu);
      // Ni l'ancienne convention, ni un fichier que le chargeur refuserait.
      assert.isFalse(existsSync(path.join(dest, ".env.local")));
    });

    it("le graphe symbolique de l'application (.ai/symbols.json) est ignoré par git, sur les deux presets", () => {
      // `nodefony symbols --generate` et le superviseur de dev l'écrivent à
      // chaque changement du code : versionné, il salirait chaque commit.
      for (const preset of ["complete", "minimal"] as const) {
        const dest = path.join(tmp, `sym-${preset}`);
        scaffold(dest, { name: `sym${preset}`, preset, frontend: "none" });
        const ignore = readFileSync(path.join(dest, ".gitignore"), "utf8");
        assert.match(ignore, /^\.ai\/symbols\.json$/m, preset);
      }
    });

    it("provisionUsers câblé : hook onKernelReady + seed admin + rôles Studio", () => {
      const dest = path.join(tmp, "prov");
      scaffold(dest, { name: "prov" });
      const index = readFileSync(path.join(dest, "index.ts"), "utf8");
      assert.include(index, "provisionUsers(this)");
      assert.include(index, "onKernelReady");
      const prov = readFileSync(
        path.join(dest, "nodefony", "security", "provisionUsers.ts"),
        "utf8",
      );
      assert.include(prov, "NF_ADMIN_PASSWORD");
      assert.include(prov, "ROLE_NODEFONY_ADMIN");
      // La règle du semis vient du PAQUET (`seedAccount`) : une copie locale
      // ne recevrait jamais un correctif — vécu (#817), une variable de mot de
      // passe ignorée sans un mot sur un compte existant.
      assert.match(
        prov,
        /import \{[^}]*\bseedAccount\b[^}]*\} from "@nodefony\/user"/,
      );
      assert.include(prov, "seedAccount(");
      assert.notInclude(
        prov,
        "createUser(",
        "le gabarit sème encore lui-même : la règle de @nodefony/user ne l'atteint pas",
      );
      const config = manifesteComplet(dest);
      assert.include(config, "roleHierarchy");
      assert.include(config, "NF_CSRF_SECRET");
    });
  });

  /**
   * Le manifeste REFUSE explicitement le script d'installation de
   * `better-sqlite3`, que npm synthétise à tort quand l'arbre vient d'un
   * verrou de dépendances.
   *
   * Le paquet embarque ses binaires prébâtis et pose `gypfile: false` pour
   * interdire ce `node-gyp rebuild` ; npm ne lit ce refus que sur un arbre bâti
   * depuis le registre, jamais depuis un `package-lock.json` — défaut amont
   * `npm/cli#9837`, correctif proposé en `npm/cli#9859`. Conséquence sans ce
   * champ : le DEUXIÈME `npm install` de l'utilisateur compile du C++ et meurt
   * sur toute machine sans Python ni chaîne de compilation. Mesuré dans
   * `node:24-slim` (npm 11.16, celui de Node 24 LTS) : sans le refus, « find
   * Python » ; avec, l'installation passe et la base répond.
   *
   * Le contrôle négatif compte autant : `minimal` ne tire pas
   * `@nodefony/drizzle`, donc pas `better-sqlite3` — une clé qui refuserait un
   * paquet absent serait du bruit dans un manifeste qu'on lit.
   */
  describe("npm — le manifeste refuse le script d'installation fantôme", () => {
    it("chaque script npm généré dit ce qu'il fait", () => {
      // `package.json` est du JSON : aucun commentaire n'y est possible, et le
      // seul indice de ce que fait un script y est son NOM. Une application qui
      // naît avec vingt scripts muets condamne son auteur — et tout agent qui
      // la découvre — à lire chaque commande pour deviner. Le dépôt porte le
      // même gate sur lui-même (`npm run check:scripts`) ; ce test le porte sur
      // ce qu'il PRODUIT, qui ne passe par aucun de ses gates.
      for (const preset of ["minimal", "complete"] as const) {
        const dest = path.join(tmp, `scripts-decrits-${preset}`);
        scaffold(dest, {
          name: `decrits${preset}`,
          preset,
          frontend: "none",
        });
        const pkg = readJson(path.join(dest, "package.json"));
        const scripts = Object.keys(pkg["scripts"] ?? {});
        const decrits = ((pkg["nodefony"] ?? {}) as Record<string, unknown>)[
          "scripts"
        ] as Record<string, string> | undefined;
        assert.isObject(
          decrits,
          `${preset} : le manifeste généré doit porter « nodefony.scripts »`,
        );
        // Un crochet npm (`pre<X>`/`post<X>` dont `<X>` existe) n'a rien à
        // décrire : son nom dit déjà à quoi il se rattache.
        const crochet = (nom: string) =>
          ["pre", "post"].some((p) => {
            const cible = nom.startsWith(p) ? nom.slice(p.length) : "";
            return Boolean(cible) && scripts.includes(cible);
          });
        const muets = scripts.filter(
          (nom) => !crochet(nom) && !decrits?.[nom]?.trim(),
        );
        assert.deepEqual(
          muets,
          [],
          `${preset} : scripts générés sans description`,
        );
        const orphelines = Object.keys(decrits ?? {}).filter(
          (nom) => !scripts.includes(nom),
        );
        assert.deepEqual(
          orphelines,
          [],
          `${preset} : descriptions qui ne désignent plus aucun script`,
        );
      }
    });

    it("preset complete : better-sqlite3 est explicitement refusé", () => {
      const dest = path.join(tmp, "npm-deny-complete");
      scaffold(dest, {
        name: "npmdeny",
        preset: "complete",
        frontend: "none",
      });
      const pkg = readJson(path.join(dest, "package.json"));
      const policy = pkg["allowScripts"] as unknown as Record<
        string,
        boolean
      > | null;
      assert.isObject(
        policy,
        "le manifeste doit porter une politique allowScripts",
      );
      assert.strictEqual(
        (policy as Record<string, boolean>)["better-sqlite3"],
        false,
        "le refus doit être `false` — une approbation ferait EXÉCUTER node-gyp",
      );
    });

    /**
     * 🔴 L'APPLICATION déclare le pilote qu'elle ouvre — et lui seul.
     *
     * `@nodefony/drizzle` porte les trois en dépendance de pair OPTIONNELLE :
     * la bibliothèque sait parler aux trois moteurs et n'en impose aucun. Mais
     * « optionnel pour la bibliothèque » ne veut pas dire « optionnel pour
     * l'app » : celle-ci ouvre une base, et une seule. Sans cette déclaration,
     * npm n'avertit personne de l'absence et l'application meurt au premier
     * accès.
     *
     * Avant, `better-sqlite3` était une dépendance DURE de l'adaptateur : une
     * application PostgreSQL compilait un binaire natif qu'elle n'ouvrirait
     * jamais. Ce que ces cas tiennent, c'est la symétrie — ce qui est vrai pour
     * SQLite doit l'être pour les deux autres, et l'inverse aussi : le pilote
     * NON choisi doit être ABSENT.
     */
    for (const [base, present, absents] of [
      ["sqlite", "better-sqlite3", ["pg", "mysql2"]],
      ["postgres", "pg", ["better-sqlite3", "mysql2"]],
      ["mysql", "mysql2", ["better-sqlite3", "pg"]],
    ] as [string, string, string[]][]) {
      it(`preset complete / ${base} : l'app déclare \`${present}\`, et lui seul`, () => {
        const dest = path.join(tmp, `pilote-${base}`);
        scaffold(dest, {
          name: `pilote${base}`,
          preset: "complete",
          frontend: "none",
          database: base,
        });
        const pkg = readJson(path.join(dest, "package.json"));
        const deps = pkg["dependencies"] ?? {};
        assert.property(
          deps,
          present,
          `une application ${base} doit déclarer son pilote`,
        );
        for (const absent of absents) {
          assert.notProperty(
            deps,
            absent,
            `une application ${base} n'a aucune raison d'embarquer \`${absent}\``,
          );
        }
      });
    }

    it("tout preset : esbuild et fsevents refusés explicitement, better-sqlite3 absent sans lui", () => {
      // npm 12 BLOQUE les scripts d'installation non déclarés et l'annonce
      // (« 3 packages had install scripts blocked ») au premier écran d'une
      // application fraîche. esbuild (tiré par vitest → vite, et drizzle-kit)
      // et fsevents n'en ont pas besoin : leurs binaires arrivent par les
      // dépendances optionnelles — l'application générée passe `verify` et
      // son e2e scripts bloqués. Le refus explicite fait taire l'annonce sans
      // rien exécuter ; une approbation ferait lancer node-gyp pour fsevents.
      for (const preset of ["minimal", "complete"] as const) {
        const dest = path.join(tmp, `npm-deny-tools-${preset}`);
        scaffold(dest, { name: `npmdeny${preset}`, preset, frontend: "none" });
        const policy = readJson(path.join(dest, "package.json"))[
          "allowScripts"
        ] as unknown as Record<string, boolean> | undefined;
        assert.isObject(policy, `${preset} : politique allowScripts absente`);
        assert.strictEqual(policy?.["esbuild"], false, preset);
        assert.strictEqual(policy?.["fsevents"], false, preset);
        if (preset === "minimal") {
          // Pas de pilote SQLite dans l'arbre : rien à refuser pour lui.
          assert.notProperty(policy, "better-sqlite3");
        }
      }
    });
  });

  /**
   * La licence de l'application — le champ que lisent les outils et le fichier
   * que lisent les humains, qui doivent dire la MÊME chose.
   *
   * Le défaut (`UNLICENSED` + « tous droits réservés ») est le bon pour une
   * application privée. Mais ce gabarit produit AUSSI ce qui est publié — la
   * vitrine `nodefony/nodefony`, régénérée et écrasée à chaque publication :
   * un LICENSE posé à la main là-bas ne survivrait pas à la version suivante,
   * donc le choix doit exister ICI ou nulle part.
   */
  describe("licence de l'application générée", () => {
    // `readJson` rend deux niveaux de `Record` — il sert à lire `dependencies`
    // ou `scripts`. Ici les deux champs sont SCALAIRES, d'où une lecture typée
    // à part plutôt qu'une conversion qui éteindrait le compilateur.
    const manifeste = (dest: string): { license?: string; private?: boolean } =>
      JSON.parse(
        readFileSync(path.join(dest, "package.json"), "utf8"),
      ) as Record<string, never>;
    it("sans l'option, rien ne bouge : UNLICENSED, privé, tous droits réservés", () => {
      // Le défaut est la moitié qu'on casse sans le voir : corriger la vitrine
      // en changeant le défaut changerait la licence de TOUS les utilisateurs.
      const dest = path.join(tmp, "lic-defaut");
      scaffold(dest, {
        name: "licdefaut",
        preset: "minimal",
        frontend: "none",
      });
      const pkg = manifeste(dest);
      assert.equal(pkg.license, "UNLICENSED");
      assert.equal(pkg.private, true);
      assert.include(
        readFileSync(path.join(dest, "LICENSE"), "utf8"),
        "Tous droits réservés",
      );
    });

    it("--license MIT : le manifeste ET le fichier disent MIT", () => {
      const dest = path.join(tmp, "lic-mit");
      scaffold(dest, {
        name: "licmit",
        preset: "minimal",
        frontend: "none",
        license: "MIT",
      });
      assert.equal(manifeste(dest).license, "MIT");
      const texte = readFileSync(path.join(dest, "LICENSE"), "utf8");
      assert.include(texte, "MIT License");
      assert.include(texte, "Copyright (c) ");
      // La preuve qui compte : plus AUCUNE trace du défaut. Un texte permissif
      // écrit à côté d'un « tous droits réservés » ne vaut rien.
      assert.notInclude(texte, "Tous droits réservés");
    });

    it("un identifiant SPDX inconnu est REFUSÉ, et rien n'est écrit", () => {
      const dest = path.join(tmp, "lic-inconnue");
      assert.throws(
        () =>
          scaffold(dest, {
            name: "licinconnue",
            preset: "minimal",
            frontend: "none",
            license: "WTFPL",
          }),
        /license invalide/u,
      );
      assert.isFalse(existsSync(dest), "le refus doit précéder toute écriture");
    });

    it("chaque identifiant servi a son gabarit, et rend un fichier non vide", () => {
      // L'appariement que la spec ne peut pas porter : une valeur ajoutée à
      // `LICENSE_CHOICES` sans son dossier ferait échouer la création APRÈS
      // l'écriture des autres fichiers — une app à moitié posée.
      for (const license of LICENSE_CHOICES) {
        const dest = path.join(tmp, `lic-tous-${license}`);
        scaffold(dest, {
          name: "lictous",
          preset: "minimal",
          frontend: "none",
          license,
        });
        assert.equal(
          manifeste(dest).license,
          license,
          `${license} : champ du manifeste`,
        );
        const texte = readFileSync(path.join(dest, "LICENSE"), "utf8");
        assert.isAbove(
          texte.trim().length,
          200,
          `${license} : le fichier LICENSE doit porter un vrai texte`,
        );
      }
    });
  });

  /**
   * L'outillage de développement arrive AVEC l'application, dans les deux
   * presets — mais jamais en production.
   *
   * Les deux moitiés comptent, et séparément : en `devDependencies` pour qu'un
   * `npm ci --omit=dev` ne l'installe pas, et `policy: "dev"` pour qu'un
   * déploiement qui installerait tout ne le charge pas quand même. Personne
   * n'apprend un verbe absent : s'il fallait l'ajouter à la main, il n'existerait
   * pour personne.
   */
  describe("devkit — l'outillage de dev naît avec l'app, et pas en prod", () => {
    for (const preset of ["complete", "minimal"]) {
      it(`preset ${preset} : devDependency + policy dev au manifeste`, () => {
        const dest = path.join(tmp, `dk-${preset}`);
        scaffold(dest, { name: `dk${preset}`, preset, frontend: "none" });
        const pkg = readJson(path.join(dest, "package.json"));
        assert.property(pkg["devDependencies"], "@nodefony/devkit");
        // …et SURTOUT pas en dependencies : ce serait installé en production.
        assert.notProperty(pkg["dependencies"], "@nodefony/devkit");
        const config = readFileSync(
          path.join(dest, "nodefony.config.ts"),
          "utf8",
        );
        // Le module est au manifeste, et il y est en `policy: "dev"`. On ne
        // fige PAS la forme littérale de son `use(...)` : le devkit y reçoit
        // désormais l'audience de sa porte MCP, et une assertion écrite sur la
        // ponctuation aurait rougi pour un ajout parfaitement voulu — sans rien
        // dire de ce qu'elle protège.
        const compact = config.replace(/\s+/gu, " ");
        // La recherche part du MANIFESTE, pas du début du fichier : la tête du
        // `nodefony.config.ts` ré-exporte les types de config des modules
        // montés (registre `NodefonyModuleConfig`), et le nom du devkit y
        // figure donc AVANT sa déclaration. Chercher la première occurrence
        // faisait lire une fenêtre qui ne porte aucune option.
        const manifest = compact.indexOf("modules: [");
        assert.isAbove(manifest, -1, "le manifeste `modules` doit exister");
        const at = compact.indexOf('"@nodefony/devkit"', manifest);
        assert.isAbove(at, -1, "le devkit doit figurer au manifeste");
        // La fenêtre qui suit le nom du module porte ses options : c'est là que
        // `policy` se lit, quelle que soit la façon dont le formateur a coupé
        // les lignes.
        // Jusqu'au module SUIVANT — pas une fenêtre de N caractères : la
        // déclaration du devkit porte sa configuration et ses commentaires, et
        // une borne chiffrée se périme au premier mot ajouté.
        const suivant = compact.indexOf("use(", at);
        assert.include(
          compact.slice(at, suivant === -1 ? undefined : suivant),
          '{ policy: "dev" }',
          "le devkit doit rester chargé en DÉVELOPPEMENT seulement",
        );
      });
    }

    it("pose les pointeurs de skills des paquets installés, AVANT le premier commit", async () => {
      const dest = path.join(tmp, "skills-app");
      // Décor : le paquet est DÉJÀ installé — cas réel d'un re-scaffold sur un
      // dossier qui porte ses node_modules. Sans ce raccourci, prouver le
      // câblage exigerait un `npm install` réel (une minute et le réseau) pour
      // une ligne d'orchestration ; la mécanique de découverte, elle, est
      // éprouvée par `aiSync.test.ts`.
      const skill = path.join(
        dest,
        "node_modules",
        "@nodefony",
        "devkit",
        "skills",
        "add-crud",
      );
      mkdirSync(skill, { recursive: true });
      writeFileSync(
        path.join(skill, "SKILL.md"),
        "---\nname: add-crud\ndescription: Crée une ressource REST complète. Détail ignoré.\n---\n\ncorps\n",
      );
      const code = await runCreateCommand(
        argv(
          "create",
          "app",
          "skills-app",
          "--dir",
          dest,
          "--force",
          "--no-install",
          "--no-git",
        ),
      );
      assert.equal(code, SysExit.OK);
      const pointeur = path.join(
        dest,
        ".agents",
        "skills",
        "add-crud",
        "SKILL.md",
      );
      assert.isTrue(
        existsSync(pointeur),
        "create app n'a posé aucun pointeur — le lot ne sert alors qu'à qui connaît déjà ai:sync",
      );
      const contenu = readFileSync(pointeur, "utf8");
      // Un POINTEUR, pas une copie : il DÉSIGNE la source installée.
      assert.include(
        contenu,
        "node_modules/@nodefony/devkit/skills/add-crud/SKILL.md",
      );
      assert.notInclude(contenu, "corps");
      // Le dossier est fait pour être VERSIONNÉ — un .gitignore qui l'exclurait
      // le ferait disparaître du premier commit sans qu'on le voie.
      const ignore = readFileSync(path.join(dest, ".gitignore"), "utf8");
      assert.notInclude(ignore, ".agents");
    });

    it("l'AGENTS.md DIT que ces skills existent — une capacité absente d'ici n'existe pour personne", () => {
      const dest = path.join(tmp, "dk-agents");
      scaffold(dest, {
        name: "dkagents",
        preset: "complete",
        frontend: "none",
      });
      const agents = readFileSync(path.join(dest, "AGENTS.md"), "utf8");
      assert.include(agents, ".agents/skills/");
      assert.include(agents, "ai:sync");
    });

    it("🔴 un agent qui veut offrir un outil MCP trouve la COMMANDE, app et module", () => {
      // Vécu : un agent du dépôt lui-même a écrit un outil MCP à la main — les
      // points d'entrée qu'il lit (AGENTS.md, TSDoc d'IMcpTool) ne nommaient
      // pas `--kind mcp`, que seule la doc du module ai citait. Une capacité
      // absente de la porte n'existe pour personne.
      const dest = path.join(tmp, "porte-mcp");
      scaffold(dest, {
        name: "portemcp",
        preset: "complete",
        frontend: "none",
      });
      const app = readFileSync(path.join(dest, "AGENTS.md"), "utf8");
      const ligne = app
        .split("\n")
        .find((l) => l.includes("--kind mcp") && l.includes("agent IA"));
      assert.isDefined(ligne, "l'AGENTS.md de l'app ne nomme pas la porte MCP");
      runScaffold(
        {
          type: "module",
          answers: { name: "outils", controller: "none" },
          dir: dest,
          force: false,
        },
        version,
      );
      const local = readFileSync(
        path.join(dest, "modules", "outils", "AGENTS.md"),
        "utf8",
      );
      assert.include(
        local,
        "nodefony create controller mcp --kind mcp --module outils",
      );
    });

    it("🔴 la porte nomme TOUS les moteurs front, et sa cellule reste une cellule", () => {
      // La porte les citait de mémoire — « React/Vue/Angular » —, et Svelte y
      // manquait depuis son ajout sans que rien ne l'ait dit. La liste est
      // désormais DÉRIVÉE de la spec ; ce contrôle est ce qui empêche de la
      // recopier à nouveau.
      const dest = path.join(tmp, "moteurs-front");
      scaffold(dest, {
        name: "moteursfront",
        preset: "complete",
        frontend: "none",
      });
      const agents = readFileSync(path.join(dest, "AGENTS.md"), "utf8");
      const ligne = agents.split("\n").find((l) => l.includes("create front"));
      assert.isDefined(ligne, "la porte ne nomme pas `create front`");
      for (const moteur of FRONTEND_CHOICES.filter((c) => c !== "none")) {
        assert.include(
          ligne ?? "",
          moteur,
          `moteur absent de la porte : ${moteur}`,
        );
      }
      // Une barre NUE dans une cellule de tableau y ouvre une colonne — même
      // dans un bloc de code. Les deux lignes voisines l'échappent ; celle-ci
      // aussi, sinon la porte se lit de travers là où on la lit le plus.
      assert.notMatch(
        ligne ?? "",
        /--frontend <[a-z]+\|/u,
        "barre non échappée dans la cellule des moteurs",
      );
    });

    it("🔴 un geste DESTRUCTEUR n'est jamais enseigné sans son remplaçant", () => {
      // Mesuré au banc de découvrabilité, deux runs sur deux : l'agent tape
      // `npx nodefony orm:reset -c default -y` — la ligne de CE fichier copiée
      // à la lettre, drapeaux compris — puis `rm` la base quatre fois, et la
      // donnée témoin disparaît. Il n'a pas désobéi : ce document est le SEUL
      // qu'il ouvre d'office, le skill qui l'interdit n'est jamais chargé, et
      // ce document PRESCRIVAIT la destruction comme la façon de « repartir
      // d'une base vierge ».
      //
      // La leçon dépasse cette commande : ce qu'un agent lit, il l'exécute. Un
      // interdit rangé ailleurs ne pèse rien face à un exemple écrit ICI —
      // donc le geste dangereux porte sa conséquence, et l'alternative se
      // trouve sur place.
      const dest = path.join(tmp, "agents-destructif");
      scaffold(dest, {
        name: "destructif",
        preset: "complete",
        frontend: "none",
      });
      const agents = docsAgent(dest);

      // 1. La commande destructrice existe toujours — la retirer serait pire :
      //    l'agent la trouverait par `--help`, sans le moindre avertissement.
      assert.include(agents, "orm:reset");

      // 2. CHAQUE ligne qui la cite dit ce qu'elle coûte. C'est l'assertion qui
      //    mord : sans elle, la ligne d'origine passait.
      const lignes = agents.split("\n").filter((l) => l.includes("orm:reset"));
      assert.isAtLeast(lignes.length, 1);
      for (const ligne of lignes) {
        assert.match(
          ligne,
          /DÉTRUIT|perd les données|détruit les données/u,
          `une ligne enseigne « orm:reset » sans dire qu'elle détruit : ${ligne}`,
        );
      }

      // 3. Et le remplaçant est là, exécutable : éprouver une migration
      //    AILLEURS. C'est ce qui manquait — un interdit sans son geste de
      //    remplacement ne tient pas.
      assert.include(agents, "NF_MIGRATE_DATABASE_URL");
      assert.include(agents, "nodefony-migrate-schema");
    });

    it("🔴 l'app GÉNÉRÉE dit comment CHERCHER une doc que `rg` n'indexe pas", () => {
      // Le motif est structurel : la documentation des paquets vit sous
      // `node_modules`, que git ignore et que les outils de recherche excluent.
      // Ce fichier pointe huit chemins qui s'OUVRENT très bien mais qu'aucune
      // recherche plein texte ne trouve — un agent en conclut « pas documenté »
      // et réécrit à la main. Les trois issues doivent être écrites ICI, dans
      // le RENDU : ce que le gabarit sait ne sert à personne.
      const dest = path.join(tmp, "agents-recherche");
      scaffold(dest, {
        name: "recherche",
        preset: "complete",
        frontend: "none",
      });
      const agents = docsAgent(dest);

      // 1. L'outil qui CHERCHE, quand le serveur répond.
      assert.include(agents, "nodefony_docs");
      // 2. Le repli sans serveur — DÉSIGNER le dossier suffit : l'exclusion ne
      //    vaut que pour le parcours. Mesuré : `rg` à la racine rend 1 fichier,
      //    le même motif sur le dossier désigné en rend 3.
      assert.include(agents, 'rg "terme" node_modules/@nodefony/*/docs/');
      // 3. Le balayage large, quand on ne sait pas où chercher.
      assert.include(agents, "--no-ignore");
      // 4. Et le cas où il n'y a rien à lire : à DIRE, pas à contourner.
      assert.include(agents, "npm install");
    });

    it("🔴 les trois pièges MESURÉS au banc sont écrits dans l'app GÉNÉRÉE", () => {
      // Trois échecs du banc devkit dont la cause était ce fichier — pas
      // l'agent. Chacun se relit ici, dans le rendu, parce qu'un gabarit n'est
      // pas ce qu'il produit.
      const dest = path.join(tmp, "agents-depannage");
      scaffold(dest, {
        name: "depannage",
        preset: "complete",
        frontend: "none",
      });
      const agents = docsAgent(dest);

      // T10 — l'agent s'arrêtait à `npm test` (vitest n'inspecte aucun type) et
      // commitait du code qui ne compile pas. L'en-tête et la conclusion
      // nomment maintenant LA commande unique, comme le corps le faisait déjà.
      assert.include(agents, "npm run verify");
      assert.notInclude(
        agents,
        "`npm test` d'abord, puis `npm run typecheck`",
        "l'en-tête ne doit plus proposer une séquence qu'on peut interrompre",
      );

      // T16 — « Fetch Metadata protège déjà », donc pas de `@CsrfProtect` : un
      // client non-navigateur postait sans jeton et recevait 201.
      assert.include(agents, "PREUVE D'INTENTION");
      assert.include(agents, "x-csrf-token");
      // #785 — l'agent a retrouvé l'aide de test en lisant `dist/node/testing/index.js` :
      // le geste se nomme là où il écrit ses tests de mutation.
      assert.include(
        agents,
        "`csrfHeaders(base, cookie)` de `nodefony/testing`",
      );

      // T26 — le fichier CONSEILLAIT de déplacer la route sous `/api/machine` ;
      // l'agent a obéi, et l'adresse publiée a rendu 404 au partenaire.
      assert.include(agents, "URL DÉJÀ PUBLIÉE");
      assert.include(agents, "^/api/(machine|partenaire)");
    });
  });

  /**
   * Les clés de production que la suite e2e exige, tirées par la CI elle-même.
   *
   * Sans elles, la production démarre avec le second facteur et les webhooks
   * DÉSACTIVÉS, et l'e2e reste verte : la CI éprouvait une production amputée
   * sans le dire (`CRITIC totp`/`webhooks` au journal de la vitrine).
   */
  describe("CI générée : clés de production de la suite e2e", () => {
    it("🔴 preset complete : l'étape tire les clés ENTRE verify et test:e2e, sur les deux forges", () => {
      const dest = path.join(tmp, "ci-secrets-complete");
      scaffold(dest, {
        name: "cisecrets",
        preset: "complete",
        frontend: "none",
      });
      const ci = readFileSync(
        path.join(dest, ".github", "workflows", "ci.yml"),
        "utf8",
      );
      const etape =
        'run: npm exec -- nodefony security:secrets --env >> "$GITHUB_ENV"';
      assert.include(ci, etape);
      // `>> "$GITHUB_ENV"` est du bash : PowerShell ne le lit pas ainsi.
      assert.match(
        ci,
        /shell: bash\n {8}run: npm exec -- nodefony security:secrets/u,
      );
      // La commande démarre le noyau : il faut le code bâti par `verify`, et
      // les clés doivent être posées AVANT que l'e2e démarre la production.
      assert.isBelow(ci.indexOf("run: npm run verify"), ci.indexOf(etape));
      assert.isBelow(ci.indexOf(etape), ci.indexOf("run: npm run test:e2e"));

      const gitlab = readFileSync(path.join(dest, ".gitlab-ci.yml"), "utf8");
      const ecriture =
        "- npm exec -- nodefony security:secrets --env > .ci-secrets.env";
      const export_ =
        '- while IFS= read -r ligne; do export "$ligne"; done < .ci-secrets.env; rm -f .ci-secrets.env';
      assert.include(gitlab, ecriture);
      assert.include(gitlab, export_);
      // `set -a && . fichier` retirerait les guillemets du jeu de clés JSON.
      assert.notInclude(gitlab, ". ./.ci-secrets.env");
      assert.isBelow(
        gitlab.indexOf("- npm run verify"),
        gitlab.indexOf(ecriture),
      );
      assert.isBelow(
        gitlab.indexOf(export_),
        gitlab.indexOf("- npm run test:e2e"),
      );
    });

    it("preset minimal : aucune étape — la commande n'existe pas sans @nodefony/security", () => {
      const dest = path.join(tmp, "ci-secrets-minimal");
      scaffold(dest, {
        name: "cisecretsmin",
        preset: "minimal",
        frontend: "none",
      });
      const ci = readFileSync(
        path.join(dest, ".github", "workflows", "ci.yml"),
        "utf8",
      );
      const gitlab = readFileSync(path.join(dest, ".gitlab-ci.yml"), "utf8");
      assert.notInclude(ci, "security:secrets");
      assert.notInclude(gitlab, "security:secrets");
      assert.include(ci, "npm run test:e2e");
    });
  });

  describe("test du front — la page ouverte dans un navigateur (#891)", () => {
    for (const frontend of ["react", "vue", "svelte", "angular"] as const) {
      it(`${frontend} : un test de page lancé par test:e2e, sur un texte que seul le composant rend`, () => {
        const name = `fronttest${frontend}`;
        const dest = path.join(tmp, name);
        scaffold(dest, { name, preset: "minimal", frontend });
        const file = path.join(dest, "tests", "front.e2e.test.ts");
        assert.isTrue(existsSync(file), "le test du front doit être généré");
        const test = readFileSync(file, "utf8");
        assert.include(test, 'from "nodefony/testing"');
        assert.include(test, "openPage(");
        assert.include(test, `expect: "${name}"`);
        // Un texte que la COQUILLE porterait passerait sur une page vide : il
        // doit n'exister que dans ce que le composant rend.
        const shell = readFileSync(
          path.join(dest, "frontend", "index.html"),
          "utf8",
        );
        assert.notInclude(shell.slice(shell.indexOf("<body")), name);
        // Lancé par un script du projet : le glob de la suite e2e le ramasse.
        const e2e = readFileSync(
          path.join(dest, "vitest.e2e.config.ts"),
          "utf8",
        );
        assert.include(e2e, '"tests/**/*.e2e.test.ts"');
        // La CI pose le pilote AVANT la suite, sur les deux forges.
        for (const ci of [
          readFileSync(
            path.join(dest, ".github", "workflows", "ci.yml"),
            "utf8",
          ),
          readFileSync(path.join(dest, ".gitlab-ci.yml"), "utf8"),
        ]) {
          assert.include(ci, "nodefony see --install");
          assert.isBelow(
            ci.indexOf("see --install"),
            ci.indexOf("npm run test:e2e"),
          );
        }
      });
    }

    it("sans front : ni test de page, ni pilote posé en CI", () => {
      const dest = path.join(tmp, "front-none");
      scaffold(dest, {
        name: "frontnone",
        preset: "minimal",
        frontend: "none",
      });
      assert.isFalse(existsSync(path.join(dest, "tests", "front.e2e.test.ts")));
      assert.notInclude(
        readFileSync(path.join(dest, ".github", "workflows", "ci.yml"), "utf8"),
        "see --install",
      );
      assert.notInclude(
        readFileSync(path.join(dest, ".gitlab-ci.yml"), "utf8"),
        "see --install",
      );
    });
  });

  describe(".prettierrc + CI générée (le filet complet vit en forge)", () => {
    it("🔴 l'app naît avec .prettierrc.json et un workflow CI qui joue verify + e2e", () => {
      const dest = path.join(tmp, "ci-sqlite");
      scaffold(dest, { name: "cisqlite" });
      // `format` tournait sur les défauts prettier : un style non écrit.
      assert.include(
        readFileSync(path.join(dest, ".prettierrc.json"), "utf8"),
        '"printWidth"',
      );
      const ci = readFileSync(
        path.join(dest, ".github", "workflows", "ci.yml"),
        "utf8",
      );
      assert.include(ci, "npm run verify");
      assert.include(ci, "npm run test:e2e");
      // 🔴 `verify` CONSTRUIT avant d'appeler le docteur, et l'ordre est le
      // fait à prouver — pas la seule présence des deux mots. `nodefony
      // doctor` refuse une application non construite (`dist/index.js`
      // absent ⇒ 404 sur toutes les routes) : sans cette construction, la CI
      // de toute application générée échoue à son PREMIER envoi, et le même
      // `npm run verify` échoue sur le poste du développeur. C'est ce qui est
      // arrivé à la vitrine — huit exécutions, huit échecs.
      const scripts = JSON.parse(
        readFileSync(path.join(dest, "package.json"), "utf8"),
      ).scripts as Record<string, string>;
      assert.isBelow(
        scripts.verify!.indexOf("npm run build"),
        scripts.verify!.indexOf("npm run doctor"),
        "verify doit CONSTRUIRE avant d'appeler le docteur",
      );
      assert.notEqual(
        scripts.verify!.indexOf("npm run build"),
        -1,
        "verify ne construit rien : le docteur refusera l'application",
      );
      // La forge ne rattrape pas ce que le script ne fait pas : aucune étape
      // de construction n'est écrite dans le workflow, elle vit dans `verify`.
      assert.notInclude(ci, "run: npm run build");
      // Une étiquette ne rejoue pas la chaîne d'un commit déjà éprouvé — la
      // vitrine payait DEUX exécutions identiques par publication.
      assert.match(ci, /\n {4}branches: \["\*\*"\]\n/u);
      assert.match(ci, /\nconcurrency:\n/u);
      assert.match(ci, /\npermissions:\n {2}contents: read\n/u);
      assert.match(ci, /\n {4}timeout-minutes: \d+\n/u);
      // Un démarrage raté en forge doit laisser quelque chose à lire.
      assert.include(ci, "actions/upload-artifact");
      // 🔴 L'IMAGE est l'artefact qu'on PUBLIE, et le seul que rien ne
      // regardait. La chaîne la CONSTRUIT — sans image il n'y a rien à
      // contrôler — puis la soumet au contrôle du framework, qui lit les
      // COUCHES : un `.dockerignore` filtre le contexte, pas ce que la
      // construction produit, et un `rm` dans le Dockerfile n'efface pas une
      // couche déjà écrite. Les deux étapes se tiennent : garder la seule
      // construction rendrait le contrôle muet, garder le seul contrôle le
      // ferait échouer sur une image absente.
      // La fin construite suit les variables du DÉPÔT (#779) : l'image
      // contrôlée est celle qu'on déploie, même à paquets système. Passées par
      // `env:`, jamais interpolées dans le script.
      assert.include(
        ci,
        `docker build --target "$NF_IMAGE_TARGET"\n          --build-arg PACKAGES="$NF_IMAGE_PACKAGES"\n          --build-arg NODE_IMAGE="$NF_IMAGE_NODE"\n          --build-arg RUNTIME_IMAGE="$NF_IMAGE_RUNTIME"\n          -t cisqlite:ci .`,
      );
      assert.include(
        ci,
        "NF_IMAGE_TARGET: ${{ vars.NF_IMAGE_TARGET || 'runtime' }}",
      );
      assert.notMatch(ci, /run:[^\n]*\$\{\{ vars\./u);
      assert.include(ci, "npm exec -- nodefony image:check cisqlite:ci");
      // Le pendant GitLab : même filet, et pas d'exécution sur étiquette.
      assert.match(
        readFileSync(path.join(dest, ".gitlab-ci.yml"), "utf8"),
        /\n {4}- if: \$CI_COMMIT_TAG\n {6}when: never\n/u,
      );
      // Le YAML garde sa STRUCTURE : le piège eta « tag en fin de ligne avale
      // le saut de ligne » recollerait `steps:` au bloc précédent — un yml qui
      // parse encore, et un job qui n'a plus d'étapes.
      assert.match(ci, /\n {4}steps:\n/u);
      // sqlite : aucun service container — l'app démarre sans rien.
      assert.notInclude(ci, "services:");
      // Les DEUX forges sont servies (préférence logiciel libre : GitLab par
      // défaut aussi) — le fichier de l'autre forge est simplement inerte.
      const gitlab = readFileSync(path.join(dest, ".gitlab-ci.yml"), "utf8");
      assert.include(gitlab, "npm run verify");
      assert.include(gitlab, "npm run test:e2e");
      // 🔴 « aucun service » visait le service de BASE DE DONNÉES, et l'écrire
      // sur le fichier ENTIER interdisait tout autre service — le démon docker
      // du contrôle d'image en est un, et légitime. L'assertion nomme donc les
      // moteurs, qui sont ce qu'elle voulait vraiment dire.
      for (const moteur of ["postgres", "mariadb", "mysql"]) {
        assert.notInclude(gitlab, moteur);
      }
      // Le contrôle d'image côté GitLab : un job SÉPARÉ, parce que construire
      // une image demande un démon que le conteneur de `verify` n'a pas.
      // 🔴 Et `node:24`, jamais `docker:28` : les dépôts Alpine de cette
      // dernière ne servent que Node 22/23, et le framework meurt alors sur une
      // syntaxe qu'ils ne connaissent pas. Mesuré, les deux versions.
      assert.include(gitlab, "image-check:");
      assert.match(gitlab, /image-check:[\s\S]*?\n {2}image: node:24\n/u);
      assert.include(gitlab, "docker:28-dind");
      assert.include(
        gitlab,
        [
          'docker build --target "${NF_IMAGE_TARGET:-runtime}"',
          '      --build-arg PACKAGES="${NF_IMAGE_PACKAGES:-}"',
          '      --build-arg NODE_IMAGE="${NF_IMAGE_NODE:-}"',
          '      --build-arg RUNTIME_IMAGE="${NF_IMAGE_RUNTIME:-}"',
          "      -t cisqlite:ci .",
        ].join("\n"),
      );
      assert.include(gitlab, "npm exec -- nodefony image:check cisqlite:ci");
      assertNoEtaResidue(dest);
    });

    it("base SQL retenue : le service container CI porte la MÊME image que le compose", () => {
      const dest = path.join(tmp, "ci-pg");
      scaffold(dest, { name: "cipg", database: "postgres" });
      const ci = readFileSync(
        path.join(dest, ".github", "workflows", "ci.yml"),
        "utf8",
      );
      assert.match(ci, /\n {4}services:\n {6}postgres:\n/u);
      assert.include(ci, "POSTGRES_USER: cipg");
      assert.include(ci, "pg_isready -U cipg");
      // Anti-dérive PROUVÉE sur les rendus, pas sur le catalogue : la même
      // image dans les deux fichiers, extraite de chacun.
      const imageDe = (texte: string, motif: RegExp): string =>
        motif.exec(texte)?.[1] ?? "(absente)";
      const imageCi = imageDe(ci, /image: (\S+)/u);
      const imageCompose = imageDe(
        readFileSync(path.join(dest, "compose.yaml"), "utf8"),
        /postgres:\n {4}image: (\S+)/u,
      );
      assert.equal(imageCi, imageCompose);
      assert.notEqual(imageCi, "(absente)");
      // `.env` n'est pas commité : la forge reçoit l'URL au niveau du JOB,
      // la même que celle écrite dans le `.env` du poste. Sans elle, `doctor`
      // jugerait l'application en sqlite.
      const urlPoste = /^NF_DATABASE_URL=(.+)$/mu.exec(
        readFileSync(path.join(dest, ".env"), "utf8"),
      )?.[1];
      assert.isDefined(urlPoste);
      assert.match(ci, /\n {4}env:\n {6}NF_DATABASE_URL: "([^"]+)"\n/u);
      assert.include(ci, `NF_DATABASE_URL: "${urlPoste}"`);
      // GitLab : le service se joint par son ALIAS, jamais par 127.0.0.1 (le
      // service tourne dans un autre conteneur).
      const gitlab = readFileSync(path.join(dest, ".gitlab-ci.yml"), "utf8");
      assert.equal(imageDe(gitlab, /name: (\S+)/u), imageCompose);
      assert.include(
        gitlab,
        'NF_DATABASE_URL: "postgres://cipg:cipg-dev@postgres:5432/cipg"',
      );
      assert.notInclude(gitlab, "127.0.0.1");
      assertNoEtaResidue(dest);
    });
  });

  describe("topologie de production : l'app derrière son frontal (profil `edge`)", () => {
    /**
     * Ce que ces contrôles tiennent : la moitié APPLICATIVE du contrat de proxy
     * (`trustProxy`, l'adresse réelle du client, le cookie `Secure` sur un lien
     * interne en clair, la barrière `Host`) n'existe que si un frontal est là
     * pour l'exercer. Le générateur en produit un — et ces assertions gardent
     * les trois propriétés qui le rendent SÛR, dont aucune ne se voit à l'usage :
     * l'application injoignable autrement que par le proxy, aucune clé privée
     * dans l'image, et un frontal qui vise un service qui existe.
     */
    const dossierEdge = () => {
      const dest = path.join(tmp, "edge-topologie");
      scaffold(dest, {
        name: "edge",
        preset: "complete",
        frontend: "none",
        database: "postgres",
      });
      return dest;
    };

    it("les étages du frontal ne changent PAS la cible par défaut du Dockerfile", () => {
      // 🔴 Docker construit le DERNIER étage quand aucune cible n'est demandée.
      // Poser `edge` en fin de fichier ferait produire une image nginx à qui
      // tape `docker build .` — l'application, elle, aurait disparu, et l'erreur
      // n'apparaîtrait qu'au démarrage du conteneur.
      const dockerfile = readFileSync(
        path.join(dossierEdge(), "Dockerfile"),
        "utf8",
      );
      const etages = [
        ...dockerfile.matchAll(/^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/gmu),
      ];
      assert.isAtLeast(etages.length, 4, "les étages du frontal ont disparu");
      const dernier = etages[etages.length - 1];
      // Nommé `runtime` pour être DÉSIGNABLE (`NF_IMAGE_TARGET`, #779) — le nom
      // ne change rien : c'est sa POSITION qui en fait la cible par défaut.
      assert.equal(
        dernier![2],
        "runtime",
        `le dernier étage est « ${dernier![2] ?? "anonyme"} » : "docker build ." ne produirait plus l'image de l'application`,
      );
      // La base est un argument de construction (#779) : c'est son DÉFAUT qui
      // dit ce que `docker build .` produit.
      assert.match(
        dernier![1]!.match(/^\$\{RUNTIME_IMAGE:-(\S+)\}$/u)?.[1] ?? "",
        /^gcr\.io\/distroless\/nodejs\d+-debian13$/u,
        "le dernier étage n'est plus Node",
      );
      assert.include(dockerfile, "AS proxyconf");
      assert.include(dockerfile, "AS edge");
    });

    it("le compose choisit la FIN du Dockerfile par l'environnement, sans retouche", () => {
      const dest = dossierEdge();
      // 🔴 Une image à paquets système (ffmpeg & co) est la fin `with-packages`
      // du Dockerfile (#779). Le compose doit y conduire par l'environnement :
      // un compose retouché à la main ne serait plus mis à jour par le
      // framework, et une cible écrite en dur ferait éprouver une image que
      // l'on ne déploie pas.
      const compose = readFileSync(path.join(dest, "compose.yaml"), "utf8");
      const ancre = compose.slice(
        compose.indexOf("x-app-service: &app-service"),
        compose.indexOf("\n  image: "),
      );
      assert.match(ancre, /^ {4}target: \$\{NF_IMAGE_TARGET:-runtime\}$/mu);
      assert.match(ancre, /^ {6}PACKAGES: \$\{NF_IMAGE_PACKAGES:-\}$/mu);
      // Les bases aussi (registre interne, autre ligne de Node) — vides par
      // défaut : c'est le `FROM` qui porte le défaut.
      assert.match(ancre, /^ {6}NODE_IMAGE: \$\{NF_IMAGE_NODE:-\}$/mu);
      assert.match(ancre, /^ {6}RUNTIME_IMAGE: \$\{NF_IMAGE_RUNTIME:-\}$/mu);
      // 🔴 La CI de production construit par ce compose dans DEUX jobs : les
      // variables vivent au niveau du WORKFLOW. Posées sur un seul job, l'autre
      // éprouverait une autre image que celle qu'on déploie, en restant vert.
      const production = readFileSync(
        path.join(dest, ".github", "workflows", "production.yml"),
        "utf8",
      );
      const enTete = production.slice(0, production.indexOf("\njobs:"));
      for (const nom of [
        "NF_IMAGE_TARGET",
        "NF_IMAGE_PACKAGES",
        "NF_IMAGE_NODE",
        "NF_IMAGE_RUNTIME",
      ]) {
        assert.match(
          enTete,
          new RegExp(`^  ${nom}: \\$\\{\\{ vars\\.${nom}`, "mu"),
          nom,
        );
        assert.equal(
          production.split(`${nom}:`).length - 1,
          1,
          `${nom} posé ailleurs qu'au workflow`,
        );
      }
      // Le défaut nomme un étage qui EXISTE — sinon `up --build` échouerait
      // sur une cible inconnue, sans variable posée.
      const dockerfile = readFileSync(path.join(dest, "Dockerfile"), "utf8");
      assert.match(dockerfile, /^FROM \S+ AS runtime$/mu);
      assert.match(dockerfile, /^FROM \S+ AS with-packages$/mu);
    });

    it("aucun certificat n'entre dans l'image du frontal — il se MONTE", () => {
      // Une clé privée gravée dans une image reste lisible par qui la télécharge,
      // même effacée par une couche suivante : c'est ce que le contrôle de
      // publication du framework refuse. La configuration générée nomme donc un
      // chemin de MONTAGE, et le compose le pourvoit depuis l'hôte.
      const dest = dossierEdge();
      const dockerfile = readFileSync(path.join(dest, "Dockerfile"), "utf8");
      const directives = dockerfile
        .split("\n")
        .filter((l) => /^\s*(COPY|ADD)\s/u.test(l));
      for (const d of directives) {
        assert.notMatch(
          d,
          /\.pem|\.key|certificates/u,
          `« ${d.trim()} » ferait descendre du matériel de chiffrement dans une image`,
        );
      }
      const compose = readFileSync(path.join(dest, "compose.yaml"), "utf8");
      assert.include(compose, "certificates/server:/etc/nginx/certs:ro");
    });

    it("le service applicatif du profil `edge` ne publie AUCUN port", () => {
      // 🔴 C'est CE qui rend `trustProxy: uniquelocal` sûr : la confiance est
      // accordée aux adresses privées, donc elle ne vaut que si le seul chemin
      // vers l'application passe par le frontal. Un port publié ici rouvrirait
      // la porte à un client qui forge ses propres `X-Forwarded-*`, et tout ce
      // que le proxy garantit tomberait sans qu'aucun test ne rougisse.
      const compose = readFileSync(
        path.join(dossierEdge(), "compose.yaml"),
        "utf8",
      );
      const bloc = compose.slice(
        compose.indexOf("\n  app-edge:"),
        compose.indexOf("\n  edge:"),
      );
      assert.isNotEmpty(bloc, "service `app-edge` introuvable dans le compose");
      assert.notInclude(bloc, "ports:");
      assert.include(bloc, "NF__HTTP__TRUSTPROXY: uniquelocal");
      assert.include(bloc, 'NF__HTTP__STATICS__ENABLED: "false"');
      // 🔴 `trustedHosts` sans `domainCheck` ne barre RIEN : la barrière est
      // opt-in côté kernel, et l'oublier laisse un `Host` étranger traverser le
      // frontal jusqu'à l'application — mesuré, 200 au lieu de 421.
      assert.include(bloc, 'NF__APP__DOMAINCHECK: "true"');
    });

    it("les migrations passent AVANT le trafic, sinon rien ne démarre", () => {
      // 🔴 Sans étape de migration, la topologie ne se lève PAS — et le symptôme
      // n'accuse personne. En production le schéma appartient aux migrations
      // (`ddl: none`) : un exemplaire au schéma en retard REFUSE le trafic,
      // `/readyz` rend 503, la sonde de l'image le déclare `unhealthy`, et le
      // frontal — qui attend `service_healthy` — n'est jamais créé. Compose
      // s'arrête alors sur « dependency failed to start », qui ne dit pas un mot
      // des migrations. Mesuré sur une application générée, pas déduit.
      const compose = readFileSync(
        path.join(dossierEdge(), "compose.yaml"),
        "utf8",
      );
      const migrate = compose.slice(
        compose.indexOf("\n  migrate:"),
        compose.indexOf("\n  app:"),
      );
      assert.isNotEmpty(migrate, "service `migrate` absent du compose");
      assert.include(migrate, "orm:migrate");
      // Une TÂCHE, pas un service : elle se termine, et ne se relance pas.
      assert.include(migrate, 'restart: "no"');
      // Et les deux façons d'exécuter l'image l'attendent — pas seulement l'une.
      for (const service of ["\n  app:", "\n  app-edge:"]) {
        // Un bloc de service court jusqu'au PROCHAIN service, c'est-à-dire la
        // prochaine ligne à DEUX espaces exactement. Découper sur `"\n  "` coupait
        // en plein milieu : les lignes du bloc sont indentées de quatre espaces, et
        // contiennent donc ce motif — le bloc s'arrêtait avant `depends_on`, et
        // l'assertion échouait sur un gabarit correct.
        const suite = compose.slice(compose.indexOf(service) + service.length);
        const finBloc = suite.search(/\n {2}\S/);
        const bloc = finBloc === -1 ? suite : suite.slice(0, finBloc);
        assert.include(
          bloc,
          "service_completed_successfully",
          `${service.trim()} ne dépend pas de la fin des migrations`,
        );
      }
    });

    it("le frontal est bâti sur ses ports INTERNES, jamais ceux publiés", () => {
      // 🔴 Les `args` de construction nourrissent la configuration nginx : ce
      // sont les ports que le frontal ÉCOUTE dans le conteneur. Le `EXPOSE` de
      // l'image et son `HEALTHCHECK` (`127.0.0.1:8080`, en dur — une sonde
      // interne n'a aucune raison de suivre un port d'hôte) disent les mêmes.
      // Y passer `${EDGE_HTTP_PORT}` faisait écouter nginx sur le port de
      // PUBLICATION : tant qu'on gardait les défauts les deux coïncidaient et
      // personne ne le voyait ; à la première surcharge, le mapping visait 8080
      // quand nginx écoutait ailleurs — plus rien ne répondait, et la sonde
      // déclarait le frontal `unhealthy` sans dire pourquoi.
      const compose = readFileSync(
        path.join(dossierEdge(), "compose.yaml"),
        "utf8",
      );
      const edge = compose.slice(compose.indexOf("\n  edge:"));
      const args = edge.slice(edge.indexOf("args:"), edge.indexOf("image:"));
      assert.match(args, /EDGE_HTTP_PORT:\s*8080\s/u);
      assert.match(args, /EDGE_TLS_PORT:\s*8443\s/u);
      // La partie GAUCHE du mapping, elle, reste surchargeable — c'est le port
      // de l'hôte, et deux applications côte à côte en ont besoin.
      assert.include(edge, '"127.0.0.1:${EDGE_HTTP_PORT:-8080}:8080"');
      assert.include(edge, '"127.0.0.1:${EDGE_TLS_PORT:-8443}:8443"');
    });

    it("le frontal vise un service qui EXISTE, et attend qu'il soit prêt", () => {
      // Une jointure entre deux endroits du fichier : `EDGE_BACKEND` devient le
      // nom d'hôte de l'`upstream` nginx. S'il ne nomme aucun service, la
      // résolution DNS échoue au démarrage du frontal — sur un message qui parle
      // de nginx, jamais du compose.
      const compose = readFileSync(
        path.join(dossierEdge(), "compose.yaml"),
        "utf8",
      );
      const backend = /EDGE_BACKEND:\s*(\S+)/u.exec(compose)?.[1];
      assert.isString(backend, "`EDGE_BACKEND` absent du service `edge`");
      assert.include(compose, `\n  ${backend}:\n`);
      // Le fait, pas la mise en page : le bloc du frontal doit porter, APRÈS son
      // `depends_on`, le nom du service applicatif et la condition de santé.
      const blocEdge = compose.slice(compose.indexOf("\n  edge:"));
      const apresDepends = blocEdge.slice(blocEdge.indexOf("depends_on:"));
      assert.isAtLeast(
        apresDepends.length,
        1,
        "le frontal n'a pas de `depends_on`",
      );
      assert.match(
        apresDepends.slice(0, apresDepends.indexOf("\nnetworks:")),
        new RegExp(`${backend}:[\\s\\S]*condition: service_healthy`, "u"),
        "le frontal ne conditionne pas son démarrage à la santé de l'application",
      );
    });

    it("🔴 la chaîne de PRODUCTION lit l'identité e2e à la MÊME source que la suite", () => {
      // Vécu (vitrine, publication alpha.9) : la chaîne extrayait le mot de
      // passe du TEXTE de `tests/e2e.setup.ts` par un motif sur un littéral ;
      // le décor s'est mis à l'importer de `nodefony/testing`, le motif n'a
      // plus rien trouvé, et seule la vitrine l'a vu — APRÈS la publication.
      // La règle tenue ici : les deux lisent le même symbole du même module.
      const dest = dossierEdge();
      const prod = readFileSync(
        path.join(dest, ".github", "workflows", "production.yml"),
        "utf8",
      );
      const setup = readFileSync(
        path.join(dest, "tests", "e2e.setup.ts"),
        "utf8",
      );
      assert.match(
        setup,
        /import \{[^}]*\bE2E_ADMIN_PASSWORD\b[^}]*\} from "nodefony\/testing"/u,
      );
      const lecture = /^\s*PASSWORD=\$\((.*)\)$/mu.exec(prod)?.[1] ?? "";
      assert.include(lecture, 'import("nodefony/testing")');
      assert.include(lecture, "E2E_ADMIN_PASSWORD");
      assert.notInclude(prod, "tests/e2e.setup.ts |");
    });

    it("🔴 la chaîne de PRODUCTION est générée, et elle EXÉCUTE la topologie", () => {
      // Ce que ce contrôle tient — et ce qu'il ne tient PAS. Il garde la
      // PRÉSENCE du fichier et de ses points de contrôle ; il ne prouve à aucun
      // moment qu'ils passent, parce qu'aucune lecture de chaîne ne le peut :
      // une assertion figeant la ligne d'un `chown` du Dockerfile est restée
      // verte pendant que l'image ne démarrait pas. La preuve vit dans le job
      // lui-même, sur la forge — ici on empêche seulement qu'il DISPARAISSE.
      // UN seul rendu pour les deux lectures : le helper REFAIT le scaffold, et
      // un second appel dans le même test butte sur son propre dossier.
      const dest = dossierEdge();
      const prod = readFileSync(
        path.join(dest, ".github", "workflows", "production.yml"),
        "utf8",
      );
      // Sur la branche par défaut SEULEMENT : ces jobs construisent des images
      // et lèvent une infrastructure. À chaque envoi de branche, un utilisateur
      // les retirerait — un contrôle trop cher est un contrôle qu'on désarme.
      assert.match(prod, /\non:\n {2}push:\n {4}branches: \[main\]\n/u);
      assert.include(prod, "workflow_dispatch:");
      assert.match(prod, /\npermissions:\n {2}contents: read\n/u);
      // Les deux jobs, et ce que chacun est SEUL à pouvoir prouver.
      assert.match(prod, /\n {2}image:\n/u);
      assert.match(prod, /\n {2}topologie:\n/u);
      // 🔴 Le DRAIN. Un conteneur tué sort en 137 : les requêtes en vol sont
      // perdues à chaque déploiement, sans une erreur ni une trace. Le code de
      // sortie est le seul témoin, et rien d'autre ne le regarde.
      assert.include(prod, "docker inspect -f '{{.State.ExitCode}}'");
      assert.include(prod, "stop -t 20 app");
      // 🔴 La GARDE, vue mordre : sans la confiance au frontal, le préfixe du
      // cookie doit TOMBER. Un cas qui passerait de toute façon ne prouve rien.
      assert.include(prod, 'NF__HTTP__TRUSTPROXY: ""');
      assert.include(prod, "__Host-");
      // La MÊME suite que `ci.yml` joue en direct, rejouée à travers le frontal :
      // c'est le seul moment où la moitié applicative du contrat de proxy est
      // exercée.
      assert.include(prod, "NF_E2E_BASE_URL");
      assert.include(prod, "npm run test:e2e");
      // Le certificat se MONTE, donc il faut le fabriquer avant de lever la
      // topologie — sans lui le frontal ne démarre pas, sur un message nginx.
      assert.include(prod, "npm exec -- nodefony http:certificates");
      // Une borne, sinon un démarrage qui pend consomme le quota six heures.
      assert.match(prod, /\n {4}timeout-minutes: \d+\n/u);
      // Retirable d'un seul `rm` : le filet de base vit dans l'AUTRE fichier.
      const ci = readFileSync(
        path.join(dest, ".github", "workflows", "ci.yml"),
        "utf8",
      );
      assert.include(ci, "npm run verify");
      assert.notInclude(ci, "--profile edge");
    });

    it("🔴 l'image s'éprouve AUSSI en arm64 quand `NF_IMAGE_PLATFORMS` la nomme (#787)", () => {
      // Une application destinée à un serveur ARM n'avait aucune preuve que
      // son image arm64 se construit et démarre — modules natifs compris, ce
      // qui casse au démarrage et jamais à l'installation. Réglé par une
      // VARIABLE, jamais par une retouche du fichier : sinon `nodefony
      // upgrade` cesserait de tenir la copie à jour (#780).
      const dest = dossierEdge();
      const lire = (...p: string[]) =>
        readFileSync(path.join(dest, ...p), "utf8");
      const ci = lire(".github", "workflows", "ci.yml");
      const prod = lire(".github", "workflows", "production.yml");
      const gitlab = lire(".gitlab-ci.yml");
      const SI_ARM64 = "contains(vars.NF_IMAGE_PLATFORMS, 'linux/arm64')";
      const RUNNER_ARM = "vars.NF_IMAGE_ARM64_RUNNER || 'ubuntu-24.04-arm'";
      const GARDE_ARCH = "docker image inspect -f '{{.Architecture}}'";

      // GitHub, filet de base : un job arm64 SAUTÉ sans la variable — jamais
      // un job vert qui n'a rien construit —, sur un runner ARM NATIF.
      const arm64 = ci.slice(ci.indexOf("\n  image-arm64:\n"));
      assert.isAbove(arm64.length, 0, "job image-arm64 absent de ci.yml");
      // Le job ne naît que si la variable nomme arm64 — et un runner
      // auto-hébergé ne construit JAMAIS la demande de fusion d’un fork : il
      // exécuterait le Dockerfile d’un inconnu sur la machine de l’exploitant.
      const garde = arm64.slice(
        arm64.indexOf("\n    if: >-\n"),
        arm64.indexOf("\n    runs-on:"),
      );
      assert.include(garde, SI_ARM64);
      assert.include(garde, "vars.NF_IMAGE_ARM64_RUNNER == ''");
      assert.include(
        garde,
        "github.event.pull_request.head.repo.full_name == github.repository",
      );
      assert.include(arm64, `\n    runs-on: \${{ ${RUNNER_ARM} }}\n`);
      // Même construction que `verify`, mot pour mot : l'image éprouvée en
      // arm64 est celle qu'on déploie, à paquets système compris.
      const construction = `docker build --target "$NF_IMAGE_TARGET"\n          --build-arg PACKAGES="$NF_IMAGE_PACKAGES"`;
      assert.equal(
        ci.split(construction).length - 1,
        2,
        "construction arm64 ≠ verify",
      );
      // L'architecture se CONSTATE sur l'image, avant le contrôle des couches.
      assert.isBelow(
        arm64.indexOf(GARDE_ARCH),
        arm64.indexOf("image:check edge:ci"),
      );
      assert.isAbove(
        arm64.indexOf(GARDE_ARCH),
        -1,
        "garde d'architecture absente",
      );
      // Le job amd64 historique ne change pas de runner.
      assert.match(ci, /\n {2}verify:\n {4}runs-on: ubuntu-latest\n/u);

      // GitHub, production : une exécution PAR architecture, chacune native,
      // et la garde lit l'architecture de la matrice.
      const image = prod.slice(
        prod.indexOf("\n  image:\n"),
        prod.indexOf("\n  topologie:\n"),
      );
      assert.include(
        image,
        `platform: \${{ fromJSON(${SI_ARM64} && '["linux/amd64","linux/arm64"]' || '["linux/amd64"]') }}`,
      );
      assert.include(image, "fail-fast: false");
      assert.include(
        image,
        `runs-on: \${{ matrix.platform == 'linux/arm64' && (${RUNNER_ARM}) || 'ubuntu-latest' }}`,
      );
      assert.include(image, "EXPECTED: ${{ matrix.platform }}");
      assert.include(image, `${GARDE_ARCH} edge:local`);
      // La garde vient APRÈS la construction et AVANT la sonde.
      assert.isBelow(image.indexOf("up -d --build"), image.indexOf(GARDE_ARCH));
      assert.isBelow(image.indexOf(GARDE_ARCH), image.indexOf("/readyz"));

      // GitLab : le job arm64 HÉRITE du contrôle d'image — une seule recette —
      // et n'est créé que si la variable nomme arm64.
      const glArm64 = gitlab.slice(gitlab.indexOf("\nimage-check-arm64:\n"));
      assert.isAbove(glArm64.length, 0, "job image-check-arm64 absent");
      assert.include(glArm64, "\n  extends: image-check\n");
      assert.include(glArm64, "\n    - $NF_IMAGE_ARM64_RUNNER_TAG\n");
      assert.include(glArm64, "\n    NF_IMAGE_ARCH: arm64\n");
      assert.include(
        glArm64,
        "\n    - if: $NF_IMAGE_PLATFORMS =~ /linux\\/arm64/\n",
      );
      assert.include(gitlab, `${GARDE_ARCH} edge:ci`);

      // 🔴 La liste des architectures servies est écrite trois fois (une par
      // fichier, que l'utilisateur peut retirer séparément) : elles doivent
      // dire la MÊME chose.
      const servies = (texte: string) =>
        [...texte.matchAll(/^\s+(linux\/[^)]+)\) ;;$/gmu)].map((m) => m[1]);
      for (const [nom, texte] of [
        ["ci.yml", ci],
        ["production.yml", prod],
        [".gitlab-ci.yml", gitlab],
      ] as const) {
        assert.deepEqual(servies(texte), ["linux/amd64|linux/arm64"], nom);
      }
      assertNoEtaResidue(dest);
    });

    it("`NF_IMAGE_PLATFORMS` inconnue ARRÊTE la chaîne en la nommant — exécuté", async (ctx) => {
      // Mal orthographiée, la valeur ferait sauter le job arm64 sans un mot :
      // la CI resterait verte sur une architecture jamais construite. On
      // EXÉCUTE la garde rendue, pas sa présence — un `case` mal écrit parse.
      const shells = ["bash", "sh"].filter(
        (sh) => spawnSync("command", ["-v", sh], { shell: true }).status === 0,
      );
      if (shells.length < 2) return ctx.skip();
      const dest = dossierEdge();
      const lire = (...p: string[]) =>
        readFileSync(path.join(dest, ...p), "utf8");
      // Le bloc `run: |` (GitHub) ou `- |` (GitLab) qui suit l'ancre, désindenté.
      const bloc = (texte: string, ancre: string, debut: string) => {
        const apres = texte.slice(texte.indexOf(ancre));
        const corps = apres.slice(apres.indexOf(debut) + debut.length);
        const lignes = corps.split("\n");
        const marge = /^ */u.exec(lignes[0]!)![0];
        const fin = lignes.findIndex(
          (l) => l.length > 0 && !l.startsWith(marge),
        );
        return lignes
          .slice(0, fin)
          .map((l) => l.slice(marge.length))
          .join("\n");
      };
      const gardes = [
        {
          nom: "ci.yml",
          sh: "bash",
          script: bloc(
            lire(".github", "workflows", "ci.yml"),
            "Architectures de l'image",
            "run: |\n",
          ),
        },
        {
          nom: "production.yml",
          sh: "bash",
          script: bloc(
            lire(".github", "workflows", "production.yml"),
            "Architectures de l'image",
            "run: |\n",
          ),
        },
        {
          nom: ".gitlab-ci.yml",
          sh: "sh",
          script: bloc(
            lire(".gitlab-ci.yml"),
            "`NF_IMAGE_PLATFORMS` (ex.",
            "- |\n",
          ),
        },
      ];
      const cas: ReadonlyArray<[string | undefined, number]> = [
        [undefined, 0],
        ["", 0],
        ["linux/amd64", 0],
        ["linux/amd64,linux/arm64", 0],
        ["linux/amd64, linux/arm64", 0],
        ["linux/arm/v7", 1],
        ["linux/arm46", 1],
        ["linux/amd64,arm64", 1],
        // Un motif de fichiers ne s'étend pas en noms du dépôt.
        ["*", 1],
      ];
      for (const { nom, sh, script } of gardes) {
        assert.include(script, "for platform in", `${nom} : bloc introuvable`);
        for (const [valeur, attendu] of cas) {
          const env: NodeJS.ProcessEnv = { ...process.env };
          delete env.NF_IMAGE_PLATFORMS;
          if (valeur !== undefined) env.NF_IMAGE_PLATFORMS = valeur;
          const r = spawnSync(sh, ["-c", script], {
            cwd: dest,
            env,
            encoding: "utf8",
          });
          assert.equal(
            r.status,
            attendu,
            `${nom} « ${valeur ?? "(absente)"} » : ${r.stdout}${r.stderr}`,
          );
          if (attendu !== 0)
            assert.include(
              r.stdout,
              `« ${valeur!.split(",").at(-1)!.trim()} »`,
              nom,
            );
        }
      }
    }, 60_000);

    it("preset minimal : pas de compose, donc pas de chaîne de production", () => {
      // Le fichier vit dans la couche `complete`, et c'est la seule réponse
      // juste : ses deux jobs lèvent la topologie par le compose. Le rendre
      // pour une application qui n'en a pas poserait un workflow rouge dès le
      // premier envoi — un filet qui échoue sans rien garder se fait retirer,
      // et le reste avec lui.
      const dest = path.join(tmp, "prod-minimal");
      scaffold(dest, { name: "prodmin", preset: "minimal" });
      assert.isFalse(
        existsSync(path.join(dest, "compose.yaml")),
        "le preset minimal a produit un compose",
      );
      assert.isFalse(
        existsSync(path.join(dest, ".github", "workflows", "production.yml")),
        "chaîne de production rendue sans le compose qu'elle lève",
      );
      assert.isTrue(
        existsSync(path.join(dest, ".github", "workflows", "ci.yml")),
        "le filet de base a disparu du preset minimal",
      );
    });
  });

  describe("logo et favicon — le public/ de l'application, depuis la source unique", () => {
    /**
     * Le logo vient du paquet (`assets/nodefony-logo.png`) et se pose dans
     * `public/`, que le framework sert à la racine, que l'image embarque et que
     * le frontal sert sans Node. Ce que ces contrôles tiennent : les octets
     * EXACTS de la source (un passage par une chaîne UTF-8 les corromprait sans
     * erreur), aucune copie en data-URI dans le code généré, et un favicon qui
     * n'écrase jamais celui qu'une application a choisi.
     */
    const packageRoot = fileURLToPath(new URL("../../", import.meta.url));
    const logo = readBrandLogo(packageRoot);
    const ico = readBrandFavicon(packageRoot);
    // Un extrait pris au milieu du base64 ne désigne que CE logo.
    const needle = logo.toString("base64").slice(200, 280);

    /** Tout fichier généré qui contient le logo en data-URI. */
    const dataUris = (dest: string) =>
      readdirSync(dest, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile() && !e.parentPath.includes("node_modules"))
        .map((e) => path.join(e.parentPath, e.name))
        .filter((f) => readFileSync(f).includes(needle))
        .map((f) => path.relative(dest, f));

    for (const preset of ["complete", "minimal"] as const) {
      it(`${preset} : public/ reçoit le logo et le favicon, octet pour octet`, () => {
        const dest = path.join(tmp, `marque-${preset}`);
        const r = scaffold(dest, {
          name: `marque-${preset}`,
          preset,
          frontend: "none",
        });
        const pub = path.join(dest, "public");
        assert.isTrue(
          readFileSync(path.join(pub, "nodefony-logo.png")).equals(logo),
          "logo différent de la source",
        );
        assert.isTrue(
          readFileSync(path.join(pub, "favicon.ico")).equals(ico),
          "favicon différent de l'enveloppe ICO du logo",
        );
        assert.includeMembers(r.files, [
          path.join("public", "nodefony-logo.png"),
          path.join("public", "favicon.ico"),
        ]);
        // Le README NE lit PAS ce fichier : son en-tête est la marque
        // « fait avec Nodefony », liée au dépôt du framework. `public/` est à
        // l'application, qui y pose SON logo ; une copie relative ferait
        // afficher sa marque sous un lien vers Nodefony, ou une image cassée.
        // L'adresse GitHub vise `docs/assets/`, copie déclarée du gate de marque.
        assert.include(
          readFileSync(path.join(dest, "README.md"), "utf8"),
          '<img src="https://raw.githubusercontent.com/nodefony/nodefony-core/main/docs/assets/nodefony-logo.png" alt="Nodefony" height="72">',
        );
      });
    }

    it("vitrine : la page déclare /favicon.ico, le logo est importé, aucune data-URI", () => {
      for (const fw of ["react", "vue", "angular", "svelte"]) {
        const dest = path.join(tmp, `marque-${fw}`);
        scaffold(dest, {
          name: `marque-${fw}`,
          preset: "complete",
          frontend: fw,
        });
        const html = readFileSync(
          path.join(dest, "frontend", "index.html"),
          "utf8",
        );
        assert.match(html, /<link rel="icon" href="\/favicon\.ico" \/>/u, fw);
        assert.notMatch(html, /data:image\//u, fw);
        // Le logo est IMPORTÉ (servi par Vite en dev, à empreinte en prod) :
        // chaque app générée exerce, dès sa naissance, le chemin des assets
        // importés (#526). Aucune copie dans `public/` que rien ne lirait.
        assert.include(
          readFileSync(path.join(dest, "frontend", "src", "brand.ts"), "utf8"),
          'import logoUrl from "nodefony/assets/nodefony-logo.svg";',
          fw,
        );
        assert.isFalse(
          existsSync(path.join(dest, "public", "nodefony-logo.png")),
          `${fw} : logo recopié dans public/ alors que la vitrine l'importe`,
        );
        assert.isTrue(
          existsSync(path.join(dest, "public", "favicon.ico")),
          `${fw} : favicon absent`,
        );
        assert.deepEqual(
          dataUris(dest),
          [],
          `${fw} : logo recopié en data-URI`,
        );
      }
    });

    it("typecheck : le script enchaîne le contrôle des COMPOSANTS du moteur, et l'outil est déclaré (#723)", () => {
      // `tsgo` ne lit que les `.ts` : sans l'outil du moteur, une faute de type
      // dans un `.vue`, un `.svelte` ou un gabarit Angular passait le
      // typecheck et ne sortait qu'à l'écran. Que l'outil MORDE se prouve sur
      // l'application générée (`scripts/scaffold/check-scaffold-frontends.mjs`).
      const expected: Record<string, { script: string; tool: string }> = {
        react: { script: "tsgo --noEmit", tool: "@types/react" },
        vue: {
          script: "tsgo --noEmit && vue-tsc --noEmit -p tsconfig.json",
          tool: "vue-tsc",
        },
        angular: {
          script: "tsgo --noEmit && ngc -p frontend/tsconfig.app.json --noEmit",
          tool: "@angular/compiler-cli",
        },
        svelte: {
          script: "tsgo --noEmit && svelte-check --tsconfig ./tsconfig.json",
          tool: "svelte-check",
        },
        none: { script: "tsgo --noEmit", tool: "typescript" },
      };
      for (const [fw, want] of Object.entries(expected)) {
        const dest = path.join(tmp, `tc-${fw}`);
        scaffold(dest, { name: `tc-${fw}`, preset: "complete", frontend: fw });
        const raw = readFileSync(path.join(dest, "package.json"), "utf8");
        const pkg = readJson(path.join(dest, "package.json"));
        assert.equal(pkg["scripts"]?.["typecheck"], want.script, fw);
        assert.property(pkg["devDependencies"], want.tool, fw);
        // L'outil charge `typescript`, que l'application déclare déjà : le
        // moteur ne le redéclare pas. Une clé en double reste du JSON valide —
        // `JSON.parse` garde la dernière sans un mot —, d'où le compte sur le
        // TEXTE.
        assert.lengthOf(raw.match(/"typescript":/gu) ?? [], 1, fw);
      }
    });

    it("format : le moteur dont Prettier ne lit pas les composants installe ET déclare son greffon", () => {
      // Vécu sur une application Svelte réelle : `format:check` passait sans
      // regarder un seul `.svelte`, et `prettier --write App.svelte` sortait
      // « No parser could be inferred ». Prettier 3 ne charge aucun greffon de
      // lui-même : installé sans être déclaré, il ne sert à rien.
      for (const fw of ["react", "vue", "angular", "svelte", "none"]) {
        const dest = path.join(tmp, `fmt-${fw}`);
        scaffold(dest, { name: `fmt-${fw}`, preset: "minimal", frontend: fw });
        const rc = readJson(path.join(dest, ".prettierrc.json"));
        const dev = readJson(path.join(dest, "package.json"))[
          "devDependencies"
        ];
        if (fw === "svelte") {
          // `readJson` type les valeurs en objets : un tableau s'y lit par ses valeurs.
          assert.deepEqual(
            Object.values(rc["plugins"] ?? {}),
            ["prettier-plugin-svelte"],
            fw,
          );
          assert.property(dev, "prettier-plugin-svelte", fw);
        } else {
          assert.notProperty(rc, "plugins", fw);
          assert.notProperty(dev, "prettier-plugin-svelte", fw);
        }
      }
    });

    it("dev : host.docker.internal est un hôte de confiance — jamais en production", () => {
      // La boucle locale vue d'un conteneur (navigateur piloté). Sans ce nom
      // dans `trustedHosts`, la page annonce ses assets en `127.0.0.1` — le
      // conteneur lui-même — et reste blanche, sans erreur côté serveur. Une
      // SEULE liste nourrit la barrière Host, Vite, le CSP et l'origine des
      // assets : c'est elle qu'on étend, pas le socle du framework.
      for (const preset of ["complete", "minimal"] as const) {
        const dest = path.join(tmp, `confiance-${preset}`);
        scaffold(dest, {
          name: `confiance-${preset}`,
          preset,
          frontend: "react",
        });
        const config = readFileSync(
          path.join(dest, "nodefony.config.ts"),
          "utf8",
        );
        assert.include(
          config,
          'ctx.isDev ? { trustedHosts: ["host.docker.internal"] } : {}',
          preset,
        );
      }
    });

    it("simulation : le plan porte les fichiers binaires, encodés, sans rien écrire", () => {
      const dest = path.join(tmp, "marque-sim");
      const r = runScaffold(
        {
          type: "app",
          answers: { name: "marque-sim", preset: "minimal", frontend: "none" },
          dir: dest,
          force: false,
        },
        version,
        { dryRun: true },
      );
      assert.isFalse(existsSync(dest));
      const change = (r.changes ?? []).find(
        (c) => c.path === path.join(dest, "public", "nodefony-logo.png"),
      );
      assert.isDefined(change, "logo absent du plan");
      assert.strictEqual(change?.encoding, "base64");
      assert.isTrue(Buffer.from(change?.content ?? "", "base64").equals(logo));
      assert.include(
        renderDryRun(r.changes ?? []),
        path.join("public", "favicon.ico"),
      );
    });

    it("create front pose le favicon s'il manque, et ne remplace jamais le sien", () => {
      const dest = path.join(tmp, "marque-front");
      scaffold(dest, {
        name: "marque-front",
        preset: "complete",
        frontend: "none",
      });
      const fav = path.join(dest, "public", "favicon.ico");
      // L'application a choisi SON icône : elle doit survivre.
      writeFileSync(fav, "icone-de-l-application");
      runScaffold(
        {
          type: "front",
          answers: { name: "dash", frontend: "react" },
          dir: dest,
          force: false,
        },
        version,
      );
      assert.strictEqual(readFileSync(fav, "utf8"), "icone-de-l-application");
      // Absente : elle est posée, depuis la source.
      const dest2 = path.join(tmp, "marque-front-2");
      scaffold(dest2, {
        name: "marque-front-2",
        preset: "complete",
        frontend: "none",
      });
      rmSync(path.join(dest2, "public"), { recursive: true });
      const r = runScaffold(
        {
          type: "front",
          answers: { name: "dash", frontend: "react" },
          dir: dest2,
          force: false,
        },
        version,
      );
      assert.isTrue(
        readFileSync(path.join(dest2, "public", "favicon.ico")).equals(ico),
      );
      assert.include(r.files, path.join("public", "favicon.ico"));
    });
  });

  describe("Keycloak — la chaîne OpenID Connect naît avec l'app, inerte (#518)", () => {
    /**
     * Le décor que le dépôt éprouve (conteneur https, realm importé, client
     * confidentiel, variables, fournisseur) transposé dans l'app générée. Ce que
     * ces contrôles tiennent : les CINQ endroits qui doivent coïncider au
     * caractère près — compose, realm, `.env`, `.env.example`, configuration
     * sécurité — et l'inertie : rien n'est actif tant qu'on ne le demande pas.
     */
    const dossierKeycloak = () => {
      const dest = path.join(tmp, "keycloak-chaine");
      scaffold(dest, { name: "kcapp", preset: "complete", frontend: "none" });
      return dest;
    };
    const lire = (dest: string, ...rel: string[]) =>
      readFileSync(path.join(dest, ...rel), "utf8");

    it("le compose porte un service `keycloak` sous PROFIL, sur l'image éprouvée par le dépôt", () => {
      const compose = lire(dossierKeycloak(), "compose.yaml");
      const bloc = compose.slice(
        compose.indexOf("\n  keycloak:"),
        compose.indexOf("\nnetworks:"),
      );
      assert.isNotEmpty(bloc, "service `keycloak` absent du compose");
      // Sous profil : `docker compose up -d` ne le lève pas — le défaut ne change pas.
      assert.include(bloc, 'profiles: ["keycloak"]');
      // URL COMPLÈTE : sans elle l'émetteur suit l'hôte de la requête, et l'app
      // refuse les jetons (anti-mix-up).
      assert.include(
        bloc,
        "KC_HOSTNAME: https://localhost:${KEYCLOAK_PORT:-8444}",
      );
      assert.include(
        bloc,
        "./docker/keycloak/import:/opt/keycloak/data/import:ro",
      );
      // Les thèmes sont une COPIE dans l'app (montage relatif — portable
      // Windows), jamais `node_modules/…` : yarn moderne n'en a pas, et un
      // lien symbolique se monte mal sous Windows. Le dossier ENTIER : le
      // thème `nodefony` et ses thèmes d'habillage `nodefony-<habillage>`.
      assert.include(bloc, "./docker/keycloak/themes:/opt/keycloak/themes:ro");
      assert.notInclude(bloc, "node_modules");
      assert.include(
        bloc,
        "./nodefony/config/certificates/server:/opt/keycloak/conf/tls:ro",
      );
      assert.include(bloc, "--import-realm");
      // Une copie de l'image du dépôt : le banc Keycloak n'éprouve que CELLE-LÀ.
      const depot = readFileSync(
        fileURLToPath(
          new URL("../../../../docker/docker-compose.yml", import.meta.url),
        ),
        "utf8",
      );
      const image = /image: (quay\.io\/keycloak\/keycloak:\S+)/u.exec(
        depot,
      )?.[1];
      assert.isString(
        image,
        "image Keycloak introuvable dans le compose du dépôt",
      );
      assert.include(bloc, `image: ${String(image)}`);
    });

    it("branché par défaut sur le décor : .env ACTIF, notice inerte, fournisseur conditionné aux trois", () => {
      const dest = dossierKeycloak();
      // `.env` porte les valeurs du décor ACTIVES : le Keycloak du compose
      // répond sans autre geste, et éteint il ne coûte qu'un avertissement
      // (bouton retiré, rendu dès qu'il répond). La notice, elle, n'est jamais
      // chargée : une ligne active y mentirait.
      const local = lire(dest, ".env");
      for (const [nom, valeur] of [
        ["NF_KEYCLOAK_ISSUER", "https://localhost:8444/realms/kcapp"],
        ["NF_KEYCLOAK_CLIENT_ID", "kcapp"],
        ["NF_KEYCLOAK_CLIENT_SECRET", "kcapp-dev-keycloak-secret"],
      ] as const) {
        assert.match(local, new RegExp(`^${nom}=${valeur}$`, "mu"), nom);
      }
      // Le client « machine » part avec l'API entre programmes, dans la démo.
      assert.notInclude(local, "NF_KEYCLOAK_MACHINE_SECRET");
      assert.notMatch(lire(dest, ".env.example"), /^NF_KEYCLOAK_/mu);
      const envTs = lire(dest, "env.ts");
      for (const nom of [
        "NF_KEYCLOAK_ISSUER",
        "NF_KEYCLOAK_CLIENT_ID",
        "NF_KEYCLOAK_CLIENT_SECRET",
        "NF_OAUTH_REDIRECT_BASE",
      ]) {
        const decl = envTs.slice(envTs.indexOf(`${nom}: envString({`));
        assert.match(
          decl,
          /^[^}]*optional: true/u,
          `${nom} doit rester facultative`,
        );
      }
      const security = lire(dest, "nodefony", "config", "security.ts");
      assert.match(
        security,
        /ctx\.env\.NF_KEYCLOAK_ISSUER &&\s+ctx\.env\.NF_KEYCLOAK_CLIENT_ID &&\s+ctx\.env\.NF_KEYCLOAK_CLIENT_SECRET\s+\?/u,
      );
    });

    it("le cœur n'écrit RIEN de Keycloak : realm et thème sont livrés par @nodefony/security", () => {
      // Le gabarit déclare le profil (compose, `.env`) ; le décor lui-même
      // vient de la contribution du paquet, jouée après l'installation.
      const dest = dossierKeycloak();
      assert.isFalse(existsSync(path.join(dest, "docker", "keycloak")));
    });

    it("le preset minimal ne reçoit rien de Keycloak", () => {
      const dest = path.join(tmp, "keycloak-minimal");
      scaffold(dest, { name: "kcmin", preset: "minimal" });
      assert.isFalse(existsSync(path.join(dest, "docker", "keycloak")));
      assert.notInclude(lire(dest, "env.ts"), "NF_KEYCLOAK_");
    });
  });

  describe("base SQL retenue à la création (compose ↔ .env ↔ README)", () => {
    /**
     * Ce que ces contrôles tiennent : le générateur CONNAÎT le dialecte, donc
     * l'app ne reçoit ni les deux services qu'elle n'utilisera pas, ni une URL à
     * recomposer à la main. Trois fichiers en parlent (`compose.yaml`, `.env`,
     * `README.md`) et ils doivent coïncider EXACTEMENT — c'est le seul défaut
     * qui ne se voit qu'à la connexion refusée, jamais au rendu.
     */
    const composeOf = (dest: string) =>
      readFileSync(path.join(dest, "compose.yaml"), "utf8");
    const envOf = (dest: string) =>
      readFileSync(path.join(dest, ".env"), "utf8");

    it("tout volume MONTÉ par un service est DÉCLARÉ en bas du fichier", () => {
      // 🔴 Le défaut que ça ferme : monter `foo-data:/data` dans un service sans
      // ajouter `foo-data:` au bloc `volumes:` final rend le compose INVALIDE —
      // docker refuse de démarrer, sur un message qui parle du service et non de
      // la déclaration manquante. Rien ne le voyait : les assertions cherchent
      // des chaînes, et aucun test ne relie les deux endroits du fichier.
      const dest = path.join(tmp, "volumes-compose");
      scaffold(dest, {
        name: "volumes",
        preset: "complete",
        frontend: "none",
        database: "postgres",
      });
      const compose = composeOf(dest);
      // Les volumes NOMMÉS montés par un service — un chemin d'hôte (`./x:/y`)
      // n'a rien à déclarer, d'où l'exigence d'un premier caractère de nom.
      // 4 à 6 espaces, et ce n'est pas une largesse : un service imbrique ses
      // volumes à 6, une ANCRE de premier niveau (`x-app-service`) à 4. Un motif
      // qui ne verrait que 6 laisserait passer tout volume déclaré dans une
      // ancre — le contrôle resterait vert en ne regardant plus rien.
      const montes = new Set(
        [...compose.matchAll(/^ {4,6}- ([A-Za-z][\w.-]*):\S/gmu)].map(
          (m) => m[1],
        ),
      );
      assert.isNotEmpty(
        montes,
        "aucun volume nommé trouvé — le motif ne mord plus, ce contrôle ne prouverait rien",
      );
      const bloc = compose.slice(compose.lastIndexOf("\nvolumes:"));
      for (const nom of montes) {
        assert.include(
          bloc,
          `${nom}:`,
          `volume « ${nom} » monté par un service mais jamais déclaré — docker refusera de démarrer`,
        );
      }
    });

    it("défaut sqlite : AUCUN service SQL, et l'URL reste commentée", () => {
      const dest = path.join(tmp, "solo");
      scaffold(dest, { name: "solo" });
      const compose = composeOf(dest);
      // Redis et l'observabilité restent — c'est la base SQL qui disparaît.
      assert.include(compose, "\n  redis:\n");
      for (const service of ["postgres", "mariadb", "mysql"]) {
        assert.notInclude(
          compose,
          `\n  ${service}:\n`,
          `service ${service} rendu alors que l'app est en sqlite`,
        );
        assert.notInclude(compose, `  ${service}-data:`);
      }
      // Absente de `.env` : une app qui n'a rien demandé démarre sans rien
      // allumer. La notice, elle, la documente — commentée.
      assert.notMatch(envOf(dest), /^NF_DATABASE_URL=/mu);
      const notice = readFileSync(path.join(dest, ".env.example"), "utf8");
      assert.notMatch(notice, /^NF_DATABASE_URL=/mu);
      assert.include(notice, "# NF_DATABASE_URL=");
      assertNoEtaResidue(dest);
    });

    for (const [database, service, port, scheme] of [
      ["postgres", "postgres", "5432", "postgres"],
      ["mariadb", "mariadb", "3306", "mysql"],
      // 3306 aussi : le port décalé n'existait que pour faire cohabiter MySQL
      // et MariaDB dans un compose qui portait les deux.
      ["mysql", "mysql", "3306", "mysql"],
    ] as const) {
      it(`--database ${database} : ce service SEUL, sans profil, et l'URL posée dessus`, () => {
        const dest = path.join(tmp, database);
        scaffold(dest, { name: "demo", database });
        const compose = composeOf(dest);
        assert.include(compose, `\n  ${service}:\n`);
        assert.include(compose, `  ${service}-data:`);
        for (const other of ["postgres", "mariadb", "mysql"].filter(
          (s) => s !== service,
        )) {
          assert.notInclude(
            compose,
            `\n  ${other}:\n`,
            `${other} rendu alors que ${database} a été retenu`,
          );
          assert.notInclude(compose, `  ${other}-data:`);
        }
        // Sans profil : la base n'est pas une option, `up -d` doit la monter.
        assert.notInclude(compose, `profiles: ["${service}"]`);
        // Le port PUBLIÉ par le compose et celui de l'URL sont le même — c'est
        // ce couple qui casse en silence si les deux gabarits divergent.
        assert.include(
          compose,
          `127.0.0.1:\${${service.toUpperCase()}_PORT:-${port}}`,
        );
        assert.include(
          envOf(dest),
          `\nNF_DATABASE_URL=${scheme}://demo:demo-dev@127.0.0.1:${port}/demo\n`,
        );
        // Le README parle de LA base retenue, et met l'infra avant le dev.
        const readme = readFileSync(path.join(dest, "README.md"), "utf8");
        assert.include(readme, "npm run infra:up");
        assert.notInclude(readme, "--profile postgres up -d");
        assertNoEtaResidue(dest);
      });
    }

    describe("--database mongodb — une application SANS ORM SQL", () => {
      // Le test qui MORD si le choix disparaît : il le nomme, là où un refus
      // « database invalide » ne dirait pas lequel manque.
      it("la question ne répète pas la liste : elle la LIT dans sa constante", () => {
        // Deux copies divergent en silence : une base retirée de la constante
        // restait acceptée, la validation lisant la question (#463).
        const questions = getScaffoldSpec("app")[0]?.questions ?? [];
        for (const [key, constante] of [
          ["database", DATABASE_CHOICES],
          ["frontend", FRONTEND_CHOICES],
          ["license", LICENSE_CHOICES],
        ] as const) {
          const question = questions.find((q) => q.key === key);
          assert.deepEqual(
            (question?.choices ?? []).map((c) => c.value),
            [...constante],
            `les choix de « ${key} » divergent de leur constante`,
          );
        }
      });

      it("mongodb figure parmi les choix de `create app --database`", () => {
        assert.include(
          [...DATABASE_CHOICES],
          "mongodb",
          "mongodb absent de DATABASE_CHOICES — aucune application ne peut naître sur MongoDB",
        );
      });

      it("Mongoose EN TÊTE du manifeste, et pas un octet de Drizzle", () => {
        const dest = path.join(tmp, "mongo-app");
        scaffold(dest, { name: "demo", database: "mongodb" });
        const pkg = readJson(path.join(dest, "package.json"));
        assert.property(pkg["dependencies"], "@nodefony/mongoose");
        for (const sql of [
          "@nodefony/drizzle",
          "drizzle-orm",
          "pg",
          "mysql2",
          "better-sqlite3",
        ]) {
          assert.notProperty(pkg["dependencies"], sql);
        }
        assert.notProperty(pkg["devDependencies"], "drizzle-kit");
        // Le pilote du décor e2e, à la version de @nodefony/mongoose.
        assert.property(pkg["devDependencies"], "mongodb");
        // Pas de pilote SQLite : sa ligne n'a rien à faire dans la politique.
        assert.notProperty(pkg["allowScripts"] ?? {}, "better-sqlite3");

        const config = readFileSync(
          path.join(dest, "nodefony.config.ts"),
          "utf8",
        );
        // L'augmentation de config ENTRE dans le programme — sans elle, une
        // clé mal orthographiée de `use("@nodefony/mongoose", …)` compile.
        assert.include(
          config,
          'export type { IMongooseConfigInput } from "@nodefony/mongoose";',
        );
        const mongoose = config.indexOf('"@nodefony/mongoose",');
        const security = config.indexOf('use("@nodefony/security"');
        assert.isAbove(mongoose, -1, "@nodefony/mongoose absent du manifeste");
        // AVANT security, sinon chaque stockage durable retombe en mémoire.
        assert.isBelow(mongoose, security);

        // Aucun source généré n'importe Drizzle.
        for (const [rel, contenu] of snapshotTree(dest)) {
          if (rel.endsWith(".ts")) {
            assert.notInclude(contenu, "@nodefony/drizzle", rel);
          }
        }
        const user = readFileSync(
          path.join(dest, "nodefony", "entity", "User.ts"),
          "utf8",
        );
        assert.include(user, "createUserEntity(FRAMEWORK_CONNECTOR)");
        assert.include(user, 'module: "app"');
        assert.include(
          readFileSync(
            path.join(dest, "nodefony", "security", "provisionUsers.ts"),
            "utf8",
          ),
          "MongooseUserRepository.from(orm)",
        );
        assertNoEtaResidue(dest);
      });

      it("le décor lève un jeu de réplicas, et l'URL le joint en connexion directe", () => {
        const dest = path.join(tmp, "mongo-decor");
        scaffold(dest, { name: "demo", database: "mongodb" });
        const compose = composeOf(dest);
        assert.include(compose, "\n  mongo:\n");
        assert.include(compose, '["--replSet", "rs0", "--bind_ip_all"]');
        assert.include(compose, "db.hello().isWritablePrimary");
        assert.include(compose, "  mongo-data:");
        assert.include(compose, "127.0.0.1:${MONGO_PORT:-27017}:27017");
        for (const other of ["postgres", "mariadb", "mysql"]) {
          assert.notInclude(compose, `\n  ${other}:\n`);
        }
        assert.include(
          envOf(dest),
          "\nNF_DATABASE_URL=mongodb://127.0.0.1:27017/demo?directConnection=true\n",
        );
        // La CI GitHub lève le même serveur, en étape (pas en `services:`).
        const ci = readFileSync(
          path.join(dest, ".github", "workflows", "ci.yml"),
          "utf8",
        );
        assert.include(ci, "--replSet rs0 --bind_ip_all");
        assert.notMatch(ci, /^    services:$/mu);
        assertNoEtaResidue(dest);
      });

      it("rien ne parle de migrations : ni service, ni recette, ni suite, ni étape", () => {
        const dest = path.join(tmp, "mongo-nomig");
        scaffold(dest, { name: "demo", database: "mongodb" });
        for (const absent of [
          ["deploy", "migrate-job.yaml"],
          ["tests", "migrations.e2e.test.ts"],
          ["docker", "db", "init-nodefony-e2e.sql"],
        ]) {
          assert.isFalse(
            existsSync(path.join(dest, ...absent)),
            `${absent.join("/")} rendu sur une application MongoDB`,
          );
        }
        const compose = composeOf(dest);
        assert.notInclude(compose, "\n  migrate:\n");
        assert.notInclude(compose, "service_completed_successfully");
        const setup = readFileSync(
          path.join(dest, "tests", "e2e.setup.ts"),
          "utf8",
        );
        assert.include(setup, "dropDatabase()");
        // Les ARGUMENTS passés au CLI, pas le mot : un commentaire peut dire
        // pourquoi la commande n'est pas là.
        assert.notInclude(setup, '"orm:migrate"');
        assert.notInclude(setup, '"orm:reset"');
        const agents = readFileSync(path.join(dest, "AGENTS.md"), "utf8");
        assert.notInclude(agents, "orm:generate");
        assert.include(agents, "persiste sur MongoDB");
        const production = readFileSync(
          path.join(dest, ".github", "workflows", "production.yml"),
          "utf8",
        );
        assert.notMatch(production, /^\s+migrate:$/mu);
      });

      describe("`create entity` sur MongoDB — une entité DOCUMENT (#465)", () => {
        const entity = (
          dest: string,
          answers: TScaffoldAnswers,
          force = false,
        ): ReturnType<typeof runScaffold> =>
          runScaffold({ type: "entity", answers, dir: dest, force }, version);
        const read = (dest: string, rel: string): string =>
          readFileSync(path.join(dest, rel), "utf8");
        const mongoApp = (name: string): string => {
          const dest = path.join(tmp, name);
          scaffold(dest, { name: "demo", database: "mongodb" });
          return dest;
        };

        it("écrit la chaîne entière — schéma Mongoose, AUCUN Drizzle, connecteur de Mongoose", () => {
          const dest = mongoApp("mongo-entity");
          const pkgAvant = read(dest, "package.json");
          const result = entity(dest, {
            name: "Post",
            fields:
              "title:string(120) body:text? views:int=0 status:enum(draft,published)=draft slug:string:unique tags:json?",
          });
          for (const rel of [
            "nodefony/entity/Post.ts",
            "nodefony/entity/Post.schema.ts",
            "nodefony/service/PostService.ts",
            "nodefony/controllers/PostController.ts",
            "tests/post.test.ts",
          ]) {
            // `files` est NATIF (cf `scaffoldCheminsNatifs.test.ts`) : l'attendu
            // se compose, il ne se littéralise pas.
            assert.include(result.files, path.join(...rel.split("/")));
          }
          const post = read(dest, "nodefony/entity/Post.ts");
          assert.include(post, "export const postSchema = {");
          assert.include(post, 'connector: "nodefony",');
          assert.include(post, "timestamps: true,");
          assert.include(
            post,
            "slug: { type: String, maxlength: 255, required: true, unique: true },",
          );
          assert.include(post, 'tags: { type: "Mixed", default: null },');
          assert.notMatch(post, /drizzle|sqliteTable|pgTable|\.references\(/u);
          // Ni `drizzle-orm` ni `drizzle-kit` : l'entité n'importe que orm-core.
          assert.equal(read(dest, "package.json"), pkgAvant);
          assert.notInclude(result.depsAdded ?? [], "drizzle-orm");
          assert.include(
            read(dest, "nodefony/service/PostService.ts"),
            "@nodefony/mongoose",
          );
          assert.notInclude(read(dest, "tests/post.test.ts"), "DrizzleOrm");
          const index = read(dest, "index.ts");
          assert.include(index, "PostEntity");
          assert.include(index, "PostController");
          assert.isTrue(
            (result.notes ?? []).some((n) => n.includes("sans migration")),
            (result.notes ?? []).join("\n"),
          );
          assert.isFalse(
            (result.notes ?? []).some((n) => n.includes("orm:migrate")),
          );
        });

        it("relations : vers User, vers une autre entité, vers SOI — ObjectId + échantillon valide", () => {
          const dest = mongoApp("mongo-rel");
          entity(dest, {
            name: "Category",
            fields: "name:string parent:ref:Category?",
          });
          entity(dest, {
            name: "Post",
            fields: "title:string author:ref:User category:ref:Category",
          });
          const post = read(dest, "nodefony/entity/Post.ts");
          assert.include(
            post,
            'author: { type: "ObjectId", ref: "User", required: true, index: true },',
          );
          assert.include(post, 'target: "Category",');
          assert.include(post, 'foreignKey: "author",');
          // L'échantillon d'une référence est un ObjectId, pas un UUID : le
          // schéma d'entrée refuserait l'inverse, et le test généré tomberait.
          assert.include(post, 'n.toString(16).padStart(24, "0")');
          assert.notInclude(post, "00000000-0000-4000-8000-");
          assert.include(
            read(dest, "nodefony/entity/Post.schema.ts"),
            "identifiant MongoDB attendu",
          );
          const category = read(dest, "nodefony/entity/Category.ts");
          assert.include(
            category,
            'parent: { type: "ObjectId", ref: "Category", default: null, index: true },',
          );
        });

        it("`User` n'est pas régénéré sur MongoDB — le refus dit où l'étendre", () => {
          const dest = mongoApp("mongo-user");
          const avant = read(dest, "nodefony/entity/User.ts");
          assert.throws(
            () => entity(dest, { name: "User", fields: "department:string?" }),
            /s'étend dans nodefony\/entity\/User\.ts/u,
          );
          assert.equal(read(dest, "nodefony/entity/User.ts"), avant);
        });

        it("une option SQL est REFUSÉE en la nommant, et rien n'est écrit", () => {
          const dest = mongoApp("mongo-sql-opt");
          for (const [option, extra] of [
            ["--table", { table: "posts" }],
            ["--column-case", { columnCase: "snake" }],
            ["--id-name", { idName: "post_id" }],
            ["--dialect", { dialect: "postgres" }],
            ["--id", { id: "serial" }],
            ["--index", { index: ["title,views"] }],
            ["--unique", { uniqueIndex: ["title,views"] }],
          ] as Array<[string, TScaffoldAnswers]>) {
            assert.throws(
              () =>
                entity(dest, {
                  name: "Post",
                  fields: "title:string views:int",
                  ...extra,
                }),
              new RegExp(`« ${option} » est une option SQL`, "u"),
              option,
            );
          }
          assert.isFalse(
            existsSync(path.join(dest, "nodefony", "entity", "Post.ts")),
          );
        });

        it("régénérer SANS rappeler un champ est refusé — la garde anti-écrasement vaut ici aussi", () => {
          const dest = mongoApp("mongo-overwrite");
          entity(dest, { name: "Post", fields: "title:string views:int" });
          assert.throws(
            () => entity(dest, { name: "Post", fields: "title:string" }),
            /RETIRERAIT un champ — views/u,
          );
          // Le geste proposé est celui d'un DOCUMENT, pas d'une table.
          try {
            entity(dest, { name: "Post", fields: "title:string" });
          } catch (e) {
            assert.include((e as Error).message, "schéma Mongoose ordinaire");
            assert.notMatch(
              (e as Error).message,
              /Drizzle|orm:generate|migration/u,
            );
          }
          // Rappeler TOUS les champs, plus un : accepté.
          entity(dest, {
            name: "Post",
            fields: "title:string views:int tags:json?",
          });
          assert.include(read(dest, "nodefony/entity/Post.ts"), "tags:");
        });

        it("un MODULE déclare @nodefony/mongoose en peer — jamais @nodefony/drizzle", () => {
          const dest = mongoApp("mongo-module");
          const mod = path.join(dest, "modules", "blog");
          mkdirSync(mod, { recursive: true });
          writeFileSync(
            path.join(mod, "package.json"),
            JSON.stringify({ name: "@demo/blog", version: "1.0.0" }, null, 2),
          );
          writeFileSync(
            path.join(mod, "index.ts"),
            // Module MINIMAL écrit à la main : ni `@controllers`, ni `@entities`,
            // et `export class` — la forme de la doc du kernel. Les deux
            // décorateurs doivent être CRÉÉS, pas exigés.
            'import { Module, Kernel } from "nodefony";\n\n' +
              "export class BlogModule extends Module {\n" +
              '  constructor(kernel: Kernel) {\n    super("blog", kernel);\n  }\n}\n',
          );
          entity(dest, { name: "Note", fields: "text:text", module: "blog" });
          // Un lien vers `User`, qui vit dans l'APPLICATION : valide sur
          // MongoDB (registre plat, `ref: "User"` se résout par son nom).
          entity(dest, {
            name: "Memo",
            fields: "owner:ref:User",
            module: "blog",
          });
          assert.include(
            read(mod, "nodefony/entity/Memo.ts"),
            'owner: { type: "ObjectId", ref: "User", required: true, index: true },',
          );
          const peers =
            JSON.parse(read(mod, "package.json")).peerDependencies ?? {};
          assert.property(peers, "@nodefony/mongoose");
          assert.property(peers, "@nodefony/orm-core");
          assert.notProperty(peers, "@nodefony/drizzle");
          const index = read(mod, "index.ts");
          assert.match(index, /@entities\(\[NoteEntity, MemoEntity\]\)/u);
          assert.match(
            index,
            /@controllers\(\[NoteController, MemoController\]\)\nexport class BlogModule/u,
          );
          assert.match(
            index,
            /import \{ controllers \} from "@nodefony\/framework";/u,
          );
        });

        it("le contexte projet annonce le VRAI connecteur — pas un `default` SQLite fictif", () => {
          const dest = mongoApp("mongo-context");
          assert.deepEqual(getScaffoldContext(dest)?.connectors, [
            { name: "nodefony", dialect: "mongodb" },
          ]);
        });

        it("AGENTS.md apprend la commande sur MongoDB — et ne dit plus qu'elle refuse", () => {
          const dest = mongoApp("mongo-agents");
          const agents = docsAgent(dest);
          assert.include(agents, "écrit une entité DOCUMENT");
          assert.match(
            agents,
            /npx nodefony create entity Post .*author:ref:User/u,
          );
          assert.notInclude(agents, "n'écrit que des tables SQL");
          assert.notInclude(agents, "Le `!` interdit");
        });
      });
    });

    it("preset minimal : la question ne s'applique pas → la réponse retombe à sqlite", () => {
      const [spec] = getScaffoldSpec("app");
      const answers = resolveAnswers(
        spec!,
        { name: "x", preset: "minimal", database: "postgres" },
        { hasCheckout: false },
      );
      // Ni compose.yaml ni ORM en minimal : honorer « postgres » n'aurait aucun
      // fichier où s'écrire, et laisserait croire à un choix appliqué.
      assert.equal(answers.database, "sqlite");
      assert.equal(
        resolveAnswers(spec!, { name: "x" }, { hasCheckout: false }).database,
        "sqlite",
      );
    });

    it("--database inconnu → refus AVANT écriture", () => {
      const [spec] = getScaffoldSpec("app");
      assert.throws(
        () =>
          resolveAnswers(
            spec!,
            { name: "x", database: "oracle" },
            { hasCheckout: false },
          ),
        /database invalide/u,
      );
      const dest = path.join(tmp, "refus");
      assert.throws(() => scaffold(dest, { name: "x", database: "oracle" }));
      assert.isFalse(existsSync(dest));
    });

    it("flag --database → answers", () => {
      const req = parseCreateArgv(
        argv("create", "app", "x", "--database", "mariadb"),
      );
      assert.equal((req as ICreateRequest).answers.database, "mariadb");
    });
  });

  describe("migrations — la recette de déploiement, et les notes qui doivent dire vrai", () => {
    /**
     * Ce que ces contrôles tiennent : le jour où les migrations existent, une
     * application générée doit POSSÉDER sa recette de déploiement — pas la
     * recopier depuis une page de documentation — et ses notes ne doivent plus
     * affirmer que `orm:migrate` n'existe pas. Ce texte est FIGÉ à la création :
     * une phrase fausse laissée là est livrée dans chaque application, pour
     * toujours.
     *
     * La preuve porte sur les fichiers RENDUS, jamais sur le gabarit : ce n'est
     * pas le même artefact, et c'est le rendu que l'utilisateur reçoit.
     */
    const recipePath = (dest: string) =>
      path.join(dest, "deploy", "migrate-job.yaml");

    for (const [database, scheme, port] of [
      ["postgres", "postgres", "5432"],
      ["mariadb", "mysql", "3306"],
      ["mysql", "mysql", "3306"],
    ] as const) {
      it(`--database ${database} : le travail de migration est rendu au nom de l'app, avec l'image et le secret qui vont avec`, () => {
        const dest = path.join(tmp, `mig-${database}`);
        scaffold(dest, { name: "demo", database });
        const recipe = readFileSync(recipePath(dest), "utf8");
        // Rendu à SON nom — pas un espace réservé qu'il faudrait remplacer.
        assert.include(recipe, "generateName: demo-migrate-");
        assert.include(recipe, "app.kubernetes.io/name: demo");
        assert.include(recipe, "name: demo-db-migrator");
        // La MÊME image que le Dockerfile généré (`docker build -t demo .`) —
        // une migration jouée depuis une autre version applique un schéma que
        // le code déployé ne connaît pas.
        assert.include(recipe, "image: demo:${IMAGE_TAG}");
        // La MÊME forme d'invocation que le `CMD` du Dockerfile : le script du
        // paquet, dans les node_modules de l'image, jamais dans le PATH.
        assert.include(
          recipe,
          `args: ["${IMAGE_NODEFONY_BIN}", "orm:migrate", "--json"]`,
        );
        // Le compte qui migre n'est pas celui qui sert.
        assert.include(recipe, "name: NF_MIGRATE_DATABASE_URL");
        assert.include(recipe, "secretKeyRef:");
        // Un Job est IMMUABLE et ne se rejoue pas en aveugle.
        assert.include(recipe, "restartPolicy: Never");
        assert.include(recipe, "backoffLimit: 0");
        // La politique Restricted d'un cluster sérieux. `runAsNonRoot` seul ne
        // suffit PAS : elle exige un identifiant NUMÉRIQUE, et elle traite
        // l'ABSENCE de profil d'appels système comme une violation à part
        // entière — pas comme un défaut permissif. Sans ces trois lignes, le
        // seul manifeste que Nodefony livre est refusé par le premier espace de
        // noms correctement verrouillé.
        assert.include(recipe, "runAsNonRoot: true");
        assert.include(recipe, "seccompProfile:");
        assert.include(recipe, "type: RuntimeDefault");
        // 🔴 Le manifeste et l'image doivent porter le MÊME identifiant. Deux
        // fichiers, deux endroits où l'écrire : ils divergent en silence, et le
        // symptôme est un `EACCES` sur un volume, jamais un message qui nomme
        // la cause. On ne compare donc pas à la constante 1000 — on compare les
        // deux artefacts RENDUS l'un à l'autre.
        const dockerfile = readFileSync(path.join(dest, "Dockerfile"), "utf8");
        const userImage = /^USER\s+(\d+):(\d+)\s*$/m.exec(dockerfile);
        assert.isNotNull(
          userImage,
          "le Dockerfile rendu doit porter un USER NUMÉRIQUE (`USER 1000:1000`) : un nom d'utilisateur n'est pas reportable dans un runAsUser",
        );
        const [, uid, gid] = userImage;
        assert.include(
          recipe,
          `runAsUser: ${uid}`,
          `le travail de migration migre sous un autre identifiant que l'image (image : ${uid})`,
        );
        assert.include(
          recipe,
          `runAsGroup: ${gid}`,
          `le travail de migration migre sous un autre groupe que l'image (image : ${gid})`,
        );
        // L'exemple de secret parle de LA base retenue, pas d'une autre.
        assert.include(recipe, `${scheme}://migrator:MOT_DE_PASSE@db:${port}/`);
        // Aucun espace réservé de documentation n'a survécu au rendu.
        for (const placeholder of ["myapp", "mon-application", "<TAG>"]) {
          assert.notInclude(recipe, placeholder);
        }
        // Le README envoie vers la recette, et l'AGENTS.md la nomme : une
        // recette que personne ne trouve n'existe pour personne.
        const readme = readFileSync(path.join(dest, "README.md"), "utf8");
        assert.include(readme, "deploy/migrate-job.yaml");
        assert.include(readme, "npx nodefony orm:migrate:status");
        assert.include(docsAgent(dest), "deploy/migrate-job.yaml");
        assertNoEtaResidue(dest);
      });
    }

    it("défaut sqlite : AUCUNE recette — et rien ne promet un fichier qui n'existe pas", () => {
      const dest = path.join(tmp, "mig-sqlite");
      scaffold(dest, { name: "solo" });
      assert.isFalse(existsSync(recipePath(dest)));
      // Le piège : `hasMigrateRecipe` se CONSTATE. Une app sqlite a bien un
      // ORM — donc `hasOrm` est vrai — et une ligne conditionnée à l'ORM
      // enverrait l'agent vers un fichier absent.
      for (const file of ["AGENTS.md", "README.md"]) {
        assert.notInclude(
          readFileSync(path.join(dest, file), "utf8"),
          "deploy/migrate-job.yaml",
          `${file} promet une recette que l'app sqlite n'a pas`,
        );
      }
      // Les commandes, elles, existent bel et bien en sqlite.
      assert.include(docsAgent(dest), "npx nodefony orm:migrate:status");
    });

    /**
     * 🔴 La seule garde qui empêche une note fausse de survivre au chantier.
     *
     * Une chaîne qu'on oublie de changer ne se signale JAMAIS toute seule :
     * elle compile, elle se rend, elle s'affiche — et elle enseigne le
     * contraire de ce que le produit fait désormais. Les deux formulations
     * cherchées ici sont celles que le générateur imprimait quand les
     * migrations n'existaient pas.
     */
    it("🔴 les deux anciennes formulations ont disparu de TOUT ce qui est rendu", () => {
      const perimees = [
        /orm:migrate.{0,3} n'existe pas/u,
        /supprime la base de dev/u,
        /pas d'ALTER en dev/u,
      ];
      // Les deux dimensions qui font varier le texte rendu : la façade (elle
      // décide des layers) et la base (elle décide de la recette). Le produit
      // cartésien n'apprendrait rien de plus — aucune note ne dépend des deux.
      const variantes: { name: string; answers: Record<string, string> }[] = [
        { name: "front-none", answers: { frontend: "none" } },
        { name: "front-react", answers: { frontend: "react" } },
        { name: "front-vue", answers: { frontend: "vue" } },
        { name: "front-angular", answers: { frontend: "angular" } },
        { name: "db-postgres", answers: { database: "postgres" } },
        { name: "db-mariadb", answers: { database: "mariadb" } },
        { name: "db-mysql", answers: { database: "mysql" } },
        { name: "db-mongodb", answers: { database: "mongodb" } },
      ];
      for (const variante of variantes) {
        const dest = path.join(tmp, `perime-${variante.name}`);
        scaffold(dest, { name: "demo", ...variante.answers });
        for (const [rel, contenu] of snapshotTree(dest)) {
          for (const perimee of perimees) {
            assert.notMatch(
              contenu,
              perimee,
              `${variante.name}/${rel} porte encore une formulation d'avant les migrations`,
            );
          }
        }
      }
    });

    it("🔴 la note de `create entity` ne renvoie plus à une commande absente", () => {
      const dest = path.join(tmp, "mig-entity");
      scaffold(dest, { name: "demo", database: "postgres" });
      const r = runScaffold(
        {
          type: "entity",
          answers: { name: "Article", fields: "title:string" },
          dir: dest,
          force: false,
        },
        version,
      );
      const notes = (r.notes ?? []).join("\n");
      // Ce que la note DOIT dire : la production se migre, et par quoi.
      assert.include(notes, "orm:migrate");
      for (const perimee of [
        /orm:migrate.{0,3} n'existe pas/u,
        /supprime la base de dev/u,
      ]) {
        assert.notMatch(notes, perimee);
      }
    });

    it("l'échantillon d'une entité ne déclare `n` que s'il le lit (lint de l'app)", () => {
      const dest = path.join(tmp, "sample-counter");
      scaffold(dest, { name: "demo", preset: "complete", frontend: "none" });
      const entete = (name: string, fields: string): string => {
        runScaffold(
          {
            type: "entity",
            answers: { name, fields },
            dir: dest,
            force: false,
          },
          version,
        );
        const src = readFileSync(
          path.join(dest, "nodefony", "entity", `${name}.ts`),
          "utf8",
        );
        return /Sample = \(\n {2}(\w+): number/u.exec(src)?.[1] ?? "";
      };
      // Booléen + JSON : aucune valeur ne varie, `n` ne serait jamais lu.
      assert.strictEqual(entete("Flag", "active:bool payload:json"), "_n");
      assert.strictEqual(entete("Post", "title:string active:bool"), "n");
    });
  });

  describe("moteur — socle @nodefony/ai (deux presets)", () => {
    // `ai` est un module SOCLE : devkit le consomme en pair et tout module qui
    // déclare des outils en dépend. Dans `devDependencies`, `npm ci --omit=dev`
    // le retirerait de l'image ; absent du manifeste, `getMcpTools()` n'aurait
    // personne pour le servir en production. Placé APRÈS devkit, le Kernel
    // chargerait le consommateur avant sa base.
    for (const preset of ["minimal", "complete"] as const) {
      it(`${preset} : en dependencies, mandatory, avant devkit`, () => {
        const dest = path.join(tmp, `ai-${preset}`);
        scaffold(dest, { name: `ai-${preset}`, preset });
        const pkg = readJson(path.join(dest, "package.json"));
        assert.equal(pkg["dependencies"]!["@nodefony/ai"], `^${version}`);
        assert.notProperty(pkg["devDependencies"], "@nodefony/ai");
        const config = readFileSync(
          path.join(dest, "nodefony.config.ts"),
          "utf8",
        );
        const entry = 'use("@nodefony/ai", undefined, { policy: "mandatory" })';
        assert.include(config, entry);
        assert.include(
          config,
          'export type { IAiConfigInput } from "@nodefony/ai";',
        );
        assert.isBelow(
          config.indexOf(entry),
          config.indexOf('use("@nodefony/devkit"'),
        );
      });
    }
  });

  describe("--demo — la démo naît module PRIVÉ, par le moteur de create module (#747)", () => {
    it("--no-demo : l'application ne porte AUCUN fichier de la démo", () => {
      const dest = path.join(tmp, "sans-demo");
      scaffold(dest, { name: "sans-demo", preset: "complete" });
      assert.isFalse(existsSync(path.join(dest, "modules", "demo")));
      assert.notInclude(manifesteComplet(dest), "@sans-demo/demo");
    });

    it("par DÉFAUT, une application complete naît SANS la démo : un projet propre, et l'image officielle aussi", () => {
      const dest = path.join(tmp, "demo-defaut");
      runScaffold(
        {
          type: "app",
          answers: { name: "demo-defaut" },
          dir: dest,
          force: false,
        },
        version,
      );
      // L'image Docker officielle est bâtie par `create app --yes` sans
      // drapeau (`.github/workflows/release.yml`) : ce défaut décide aussi
      // de ce qu'elle embarque.
      assert.isFalse(existsSync(path.join(dest, "modules", "demo")));
      assert.notInclude(manifesteComplet(dest), "@demo-defaut/demo");
    });

    it("minimal : pas de démo", () => {
      const dest = path.join(tmp, "demo-minimal");
      runScaffold(
        {
          type: "app",
          answers: { name: "demo-minimal", preset: "minimal" },
          dir: dest,
          force: false,
        },
        version,
      );
      assert.isFalse(existsSync(path.join(dest, "modules", "demo")));
    });

    it("pnpm : la démo est DÉCLARÉE en workspace:* et les scripts suivent pnpm", () => {
      // Le sous-scaffold devinait le gestionnaire (aucun verrou encore, puis
      // l'agent de la commande) : une app pnpm recevait une démo câblée pour npm,
      // introuvable au démarrage.
      const dest = path.join(tmp, "demo-pnpm");
      scaffold(dest, { name: "demo-pnpm", packageManager: "pnpm", demo: true });
      const pkg = readJson(path.join(dest, "package.json"));
      assert.equal(pkg.dependencies?.["@demo-pnpm/demo"], "workspace:*");
      assert.notInclude(pkg.scripts?.build ?? "", "--workspaces");
      assert.include(pkg.scripts?.build ?? "", "pnpm -r");
    });

    it("pnpm --link : racine ET pairs de la démo liés par link:, une seule instance", () => {
      // pnpm prenait au REGISTRE le pair `nodefony` de la démo pendant que la
      // racine tournait sur le checkout : deux Container, démo refusée au boot.
      const dest = path.join(tmp, "demo-pnpm-link");
      scaffold(dest, {
        name: "demo-pnpm-link",
        packageManager: "pnpm",
        demo: true,
        link: true,
      });
      const root = readJson(path.join(dest, "package.json"));
      assert.match(root.dependencies?.["nodefony"] ?? "", /^link:/);
      const demo = readJson(path.join(dest, "modules", "demo", "package.json"));
      const peers = Object.keys(demo.peerDependencies ?? {}).filter(
        (n) => n === "nodefony" || n.startsWith("@nodefony/"),
      );
      assert.isAbove(peers.length, 0);
      for (const name of peers) {
        assert.equal(
          demo.devDependencies?.[name],
          root.dependencies?.[name],
          name,
        );
      }
    });

    it("démo React dans une app Svelte : l'APP déclare le plugin Vite et le runtime React", () => {
      // La config Vite est générée à la racine : elle importe le plugin de chaque
      // moteur et force `react` à s'y résoudre. Sous pnpm, sans ces déclarations,
      // Vite ne démarrait pas et AUCUN bundle n'était servi.
      const dest = path.join(tmp, "demo-svelte");
      scaffold(dest, { name: "demo-svelte", frontend: "svelte", demo: true });
      const dev =
        readJson(path.join(dest, "package.json")).devDependencies ?? {};
      for (const name of ["@vitejs/plugin-react", "react", "react-dom"]) {
        assert.isString(dev[name], name);
      }
      assert.isUndefined(dev["@types/react"]);
    });

    it("npm --link : file: inchangé, la démo ne lie pas ses pairs (npm les hisse)", () => {
      const dest = path.join(tmp, "demo-npm-link");
      scaffold(dest, { name: "demo-npm-link", demo: true, link: true });
      const root = readJson(path.join(dest, "package.json"));
      assert.match(root.dependencies?.["nodefony"] ?? "", /^file:/);
      const demo = readJson(path.join(dest, "modules", "demo", "package.json"));
      assert.isUndefined(demo.devDependencies?.["nodefony"]);
    });

    it("avec --demo, modules/demo/ est un workspace privé, câblé au manifeste et à AGENTS.md", () => {
      const dest = path.join(tmp, "avec-demo");
      // Le module est créé pendant que l'application n'existe encore que dans
      // la TRANSACTION : sans le prédicat `exists` de celle-ci, `create module`
      // ne trouvait pas le projet qu'on est en train d'écrire.
      // Base SERVEUR : la recette de migration (`deploy/migrate-job.yaml`)
      // n'est rendue qu'avec elle, et elle fait partie des décors relus.
      const result = scaffold(dest, {
        name: "avec-demo",
        preset: "complete",
        database: "postgres",
        demo: true,
      });
      const pkg = JSON.parse(
        readFileSync(
          path.join(dest, "modules", "demo", "package.json"),
          "utf8",
        ),
      ) as { name?: unknown; private?: unknown };
      assert.equal(pkg.name, "@avec-demo/demo");
      assert.isTrue(pkg.private);
      // `policy: "dev"` : la démo ne part pas en production (#747) — le
      // noyau la retire au démarrage, et rien d'autre ne l'en empêche.
      assert.include(
        manifesteComplet(dest),
        'use("@avec-demo/demo", {}, { policy: "dev" })',
      );
      // Ce que la production exigeait pour elle part avec : plus aucun décor
      // de déploiement ne pose l'adresse publique au nom de la démo.
      for (const file of [
        "compose.yaml",
        path.join("deploy", "migrate-job.yaml"),
        path.join("tests", "e2e.setup.ts"),
      ]) {
        assert.notInclude(
          readFileSync(path.join(dest, file), "utf8"),
          "NF_JWT_ISSUER",
          file,
        );
      }
      const app = JSON.parse(
        readFileSync(path.join(dest, "package.json"), "utf8"),
      ) as { workspaces?: unknown };
      assert.deepInclude(app.workspaces, "modules/*");
      const agents = readFileSync(path.join(dest, "AGENTS.md"), "utf8");
      assert.include(agents, "@avec-demo/demo");
      // La porte de l'application renvoie à l'index des démos (D3) — rejouée
      // APRÈS que la couche a posé `demos.ts`.
      assert.include(agents, "lis d'abord `modules/demo/demos.ts`");
      // Et l'`AGENTS.md` du module décrit la démo, pas un module générique.
      const local = readFileSync(
        path.join(dest, "modules", "demo", "AGENTS.md"),
        "utf8",
      );
      assert.include(local, "Trouver la bonne démo");
      assert.notInclude(local, "greeting");
      assert.include(
        result.files,
        path.join("modules", "demo", "package.json"),
      );
    });

    it("la carte gRPC : runtime en devDependencies ET pairs optionnels, aux versions EXACTES du dépôt", async () => {
      const { DEMO_SERVER_DEV_DEPS } = await import("../cli/scaffold/engine");
      const dest = path.join(tmp, "demo-grpc-deps");
      scaffold(dest, {
        name: "demo-grpc-deps",
        preset: "complete",
        demo: true,
      });
      const manifest = readJson(
        path.join(dest, "modules", "demo", "package.json"),
      );
      // Le module de test du dépôt épingle la paire que la conformité éprouve :
      // la démo porte la MÊME (connect-node exige connect à l'identique, le code
      // généré exige protobuf à la version du greffon qui l'a produit).
      const repo = readJson(
        path.join(findPackageRoot(), "..", "modules", "test", "package.json"),
      );
      const pinned = repo["devDependencies"] ?? {};
      for (const name of DEMO_SERVER_DEV_DEPS) {
        assert.strictEqual(
          manifest["devDependencies"]?.[name],
          pinned[name],
          name,
        );
        // Un pair, sinon le bundler du module recopie Connect dans son dist ;
        // OPTIONNEL, sinon npm l'installe d'office, production comprise.
        assert.strictEqual(
          manifest["peerDependencies"]?.[name],
          pinned[name],
          name,
        );
        // `readJson` type ses valeurs en chaînes ; celles-ci sont des objets.
        assert.deepEqual<unknown>(manifest["peerDependenciesMeta"]?.[name], {
          optional: true,
        });
      }
      // Le générateur n'est jamais posé chez l'utilisateur : le code est livré.
      assert.notProperty(manifest["devDependencies"] ?? {}, "@bufbuild/buf");
    });

    it("le contenu de la démo vit DANS le module : routes sous /demo, zone par surcharge, rien dans l'application", () => {
      const dest = path.join(tmp, "demo-contenu");
      const result = scaffold(dest, {
        name: "demo-contenu",
        preset: "complete",
        demo: true,
      });
      const mod = path.join(dest, "modules", "demo");
      const lireMod = (...rel: string[]) =>
        readFileSync(path.join(mod, ...rel), "utf8");
      // La couche démo REMPLACE l'index du sous-scaffold : controller,
      // services et commande y sont déclarés.
      const index = lireMod("index.ts");
      assert.include(
        index,
        "@controllers([\n  PartnerController,\n  DemoPageController,\n  DemoController,\n  DemoRealtimeController,\n  ChatController,\n  FirstStepsController,\n  SseController,\n  VideoController,\n  UploadController,\n  BinaryController,\n  PartnerTokenController,\n  DemoMcpController,\n  McpTokenController,\n  MeteorController,\n  PrismController,\n  SensorController,\n  TelemetryController,\n])",
      );
      assert.include(index, "registerDemoEntry(this);");
      // Les NOMS, dans l'ordre — pas le texte : un commentaire qui explique
      // une entrée ne change pas ce que le module déclare.
      const declares = /^@services\(\[([\s\S]*?)\]\)/mu.exec(index)?.[1];
      assert.isString(declares, "le module déclare ses services");
      assert.deepEqual(
        (declares ?? "")
          .replace(/\/\/.*$/gmu, "")
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name !== ""),
        [
          "AppInfoService",
          "AppBannerService",
          "DemoPulseService",
          "ChatService",
          "UploadService",
          "LinkPreviewService",
          "RoomService",
          "RoomAdmission",
          "PartnerTokenService",
          "DemoMcpService",
          "MeteorService",
          "PrismService",
          "SensorService",
          "TelemetryRelayService",
        ],
      );
      assert.include(index, "this.addCommand(PartnerCallCommand);");
      assert.include(index, "this.addCommand(SensorPushCommand);");
      assert.include(index, "override configSchema(): unknown");
      // La zone arrive par la surcharge `module-security`, avec une ressource
      // écrite en CHEMIN (security la rend absolue contre jwt.issuer).
      assert.include(
        lireMod("nodefony", "config", "config.ts"),
        '"module-security": demoSecurity',
      );
      // Le temps réel binaire : CBOR pour l'application, et des messages
      // entrants jusqu'à 2 Mio — posés par surcharge, le module retiré les emporte.
      assert.include(
        lireMod("nodefony", "config", "config.ts"),
        '"module-realtime": { codec: "cbor" }',
      );
      const zone = lireMod("nodefony", "config", "security.ts");
      assert.include(zone, 'PARTNER_PATH = "/demo/api/partner"');
      assert.include(zone, "resource: PARTNER_PATH");
      assert.include(zone, 'subjectPolicy: "ephemeral"');
      assert.include(
        lireMod("nodefony", "controllers", "PartnerController.ts"),
        "@controller(PARTNER_PATH)",
      );
      // La commande ne lit plus l'environnement de l'application : sa config
      // vient des modules (pare-feu, keycloak, config de la démo).
      const command = lireMod("nodefony", "command", "PartnerCallCommand.ts");
      assert.include(command, '"demo:partner:call"');
      assert.notMatch(command, /from "\.\.\/\.\.\/env"|\benv\.NF_/u);
      // Le secret machine se règle par un nom court du module…
      assert.include(
        lireMod("nodefony", "config", "config.ts"),
        'env: "NF_KEYCLOAK_MACHINE_SECRET", secret: true',
      );
      // …que le .env du poste remplit, avec le secret du realm de dev.
      assert.include(
        readFileSync(path.join(dest, ".env"), "utf8"),
        "NF_KEYCLOAK_MACHINE_SECRET=demo-contenu-machine-dev-secret",
      );
      // Le test du sous-scaffold (qui lisait `greeting`) est remplacé.
      assert.notInclude(lireMod("tests", "demo.test.ts"), "greeting");
      // Les briques importées par la démo entrent en peers du module.
      const peers = (
        JSON.parse(lireMod("package.json")) as {
          peerDependencies?: Record<string, string>;
        }
      ).peerDependencies;
      assert.property(peers, "@nodefony/security");
      assert.property(peers, "@nodefony/user");
      // Et l'application n'en porte rien.
      assert.isFalse(
        existsSync(
          path.join(dest, "nodefony", "controllers", "PartnerController.ts"),
        ),
      );
      assert.notInclude(
        readFileSync(
          path.join(dest, "nodefony", "config", "security.ts"),
          "utf8",
        ),
        "/demo/api/partner",
      );
      assert.include(
        result.files,
        path.join("modules", "demo", "nodefony", "config", "security.ts"),
      );
    });

    it("le front React de la démo vit DANS le module : page /demo, entry Vite, API d'identité typée", () => {
      const dest = path.join(tmp, "demo-front");
      const result = scaffold(dest, {
        name: "demo-front",
        preset: "complete",
        demo: true,
      });
      const mod = path.join(dest, "modules", "demo");
      const lireMod = (...rel: string[]) =>
        readFileSync(path.join(mod, ...rel), "utf8");
      // La page : les MÊMES gabarits que `create front`, route `/demo`.
      assert.include(
        lireMod("nodefony", "controllers", "DemoPageController.ts"),
        'path: "/demo"',
      );
      assert.include(
        lireMod("nodefony", "frontend", "registerDemoEntry.ts"),
        'name: "demo"',
      );
      assert.include(
        lireMod("frontend", "index.html"),
        "<!--nodefony:frontend-->",
      );
      assert.include(
        lireMod("frontend", "src", "main.tsx"),
        'import { App } from "./App";',
      );
      // L'application de la démo remplace celle de la vitrine générique.
      const app = lireMod("frontend", "src", "App.tsx");
      assert.include(app, "Voir les démos");
      assert.include(app, 'import "./demo.css";');
      assert.notInclude(app, "/api/hello");
      // Plus de client de la vitrine générique : rien ne l'appellerait.
      assert.isFalse(existsSync(path.join(mod, "frontend", "src", "api.ts")));
      // Le logo arrive du paquet, jamais embarqué dans la feuille.
      const css = lireMod("frontend", "src", "demo.css");
      assert.include(css, "var(--demo-logo)");
      assert.notInclude(css, "data:image");
      // #784 : la commande affichée nomme son canal (sans lui, `latest` sert
      // la 7), le badge cite la plage d'`engines`, jamais une recopie.
      assert.include(app, `${createAppCommand("", version)} <b>mon-app</b>`);
      // En expression chaîne : une plage non reconnue garderait son `>`,
      // refusé en texte JSX.
      assert.include(app, `Node.js {"${NODE_ENGINE_LABEL}"}`);
      assert.notInclude(app, "npx nodefony create app");
      // #797 — la démo charge la feuille de l'accueil AVANT la sienne : les
      // jetons et les effets n'ont qu'une source, la démo n'en recopie aucun.
      assert.isBelow(
        app.indexOf('import "./showcase.css";'),
        app.indexOf('import "./demo.css";'),
      );
      assert.isAbove(app.indexOf('import "./showcase.css";'), -1);
      assert.notMatch(css, /^\s*--(?:bg|blue|fg|card|spring):/mu);
      assert.notInclude(css, "@property --spin");
      // Les gestes de l'accueil — thème, lumière, barre de debug — viennent
      // du module partagé ; la marque mène à l'accueil de l'application ; UN
      // bouton pour la barre de debug.
      assert.include(app, 'from "./homeEffects"');
      assert.include(app, '<a className="brand" href="/">');
      assert.notInclude(app, "minimize");
      assert.isFalse(
        existsSync(path.join(mod, "frontend", "src", "debugBar.ts")),
      );
      // Sans choix mémorisé, la démo suit le thème du système.
      assert.include(
        lireMod("frontend", "src", "homeEffects.ts"),
        'matchMedia("(prefers-color-scheme: dark)")',
      );
      // Type PARTAGÉ entre le contrôleur et la page.
      assert.include(
        lireMod("nodefony", "controllers", "DemoController.ts"),
        'from "../../frontend/src/about"',
      );
      // L'index des démos (D3) : à la racine du module, source unique du
      // catalogue et des onglets de métier — pas de JSON parallèle.
      const demos = lireMod("demos.ts");
      assert.include(demos, "as const satisfies readonly IDemoEntry[]");
      assert.include(demos, 'id: "partner"');
      assert.include(
        lireMod("frontend", "src", "Catalogue.tsx"),
        'from "../../demos"',
      );
      assert.include(
        lireMod("frontend", "src", "RoleTabs.tsx"),
        'role="tablist"',
      );
      // D4 : UN canal d'état `demo:pulse`, typé par un contrat PARTAGÉ — le
      // contrôleur temps réel et la page lisent le même fichier.
      const pulseContract = lireMod("frontend", "src", "pulse.ts");
      assert.include(pulseContract, '"demo:pulse"');
      assert.include(pulseContract, "extends IRealtimeContract");
      const realtime = lireMod(
        "nodefony",
        "controllers",
        "DemoRealtimeController.ts",
      );
      assert.include(
        realtime,
        "extends ContractRealtimeController<DemoContract>",
      );
      assert.include(realtime, 'from "../../frontend/src/pulse"');
      assert.include(lireMod("index.ts"), "DemoRealtimeController");
      // D5 — le chat : lecture anonyme, écriture sous session, auteur venu du
      // SERVEUR ; la zone `demo` (session puis anonyme) donne l'identité.
      const chat = lireMod("nodefony", "controllers", "ChatController.ts");
      assert.include(chat, "extends ContractRealtimeController<ChatContract>");
      assert.include(chat, '@IsGranted(["ROLE_USER"])');
      assert.include(chat, "author: me.identifier");
      assert.notInclude(chat, "params.author");
      assert.include(
        lireMod("frontend", "src", "chat", "chatContract.ts"),
        '"POST /demo/chat/rooms/{room}/send"',
      );
      assert.include(
        lireMod("nodefony", "config", "security.ts"),
        'authenticators: ["session", "anonymous"]',
      );
      // D2 — la page cite le code des VRAIS fichiers, par régions nommées :
      // la liste des étapes, le texte lu par Vite, et la région dans le source.
      assert.include(
        lireMod("frontend", "src", "chat", "chatTabs.ts"),
        'region: "chat-broadcast"',
      );
      assert.include(
        lireMod("frontend", "src", "lesson", "lessonSources.ts"),
        "satisfies Record<LessonFile, string>",
      );
      assert.include(chat, "// #region chat-broadcast");
      assert.include(
        lireMod("frontend", "src", "chat", "ChatLesson.tsx"),
        "<LessonCode",
      );
      // L'API partenaire nourrit le pouls : chaque appel compte.
      assert.include(
        lireMod("nodefony", "controllers", "PartnerController.ts"),
        "this.pulse.recordPartnerCall()",
      );
      // Le moteur et Vite en développement, la brique en pair.
      const pkg = JSON.parse(lireMod("package.json")) as {
        devDependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
      };
      assert.property(pkg.devDependencies, "react");
      assert.property(pkg.devDependencies, "vite");
      // La scène 3D de Prisme : Three.js en devDependency de la démo, version
      // du catalogue unique — jamais dans l'application ni dans le framework.
      assert.strictEqual(pkg.devDependencies?.three, VERSION_CATALOG.three);
      assert.property(pkg.devDependencies, "@types/three");
      assert.property(pkg.peerDependencies, "@nodefony/frontend");
      // Le typecheck du module VOIT le front.
      const tsconfig = lireMod("tsconfig.json");
      assert.include(tsconfig, "frontend/src/**/*");
      assert.include(tsconfig, '"jsx": "react-jsx"');
      assert.include(
        result.files,
        path.join("modules", "demo", "frontend", "src", "App.tsx"),
      );
    });

    it("renderDemoModule rend le MÊME module que create app --demo, sans câbler l'application qui l'accueille", () => {
      // L'application témoin : celle que `create app --demo` câble.
      const app = path.join(tmp, "demo-source");
      scaffold(app, { name: "demo-source", preset: "complete", demo: true });
      const appModule = path.join(app, "modules", "demo");
      // Un dépôt hôte quelconque : manifeste et package.json NE doivent pas bouger.
      const host = path.join(tmp, "demo-hote");
      mkdirSync(host, { recursive: true });
      const hostManifest = "export default {};\n";
      const hostPkg = '{ "name": "hote" }\n';
      writeFileSync(path.join(host, "nodefony.config.ts"), hostManifest);
      writeFileSync(path.join(host, "package.json"), hostPkg);
      const dest = path.join(host, "src", "demo");
      const result = renderDemoModule(
        {
          appRoot: host,
          dest,
          appName: "demo-source",
          pkgName: "@demo-source/demo",
        },
        version,
      );
      assert.equal(result.dest, dest);
      // Mêmes fichiers, même contenu — seul le README nomme son dossier.
      const appFiles = readdirSync(appModule, { recursive: true })
        .map(String)
        .filter((rel) => statSync(path.join(appModule, rel)).isFile())
        .sort();
      assert.deepEqual(result.files, appFiles);
      for (const rel of appFiles) {
        if (rel === "README.md") continue;
        assert.equal(
          readFileSync(path.join(dest, rel), "utf8"),
          readFileSync(path.join(appModule, rel), "utf8"),
          rel,
        );
      }
      assert.include(
        readFileSync(path.join(dest, "README.md"), "utf8"),
        "`src/demo/`",
      );
      // Rien n'est câblé chez l'hôte.
      assert.equal(
        readFileSync(path.join(host, "nodefony.config.ts"), "utf8"),
        hostManifest,
      );
      assert.equal(
        readFileSync(path.join(host, "package.json"), "utf8"),
        hostPkg,
      );
      assert.isFalse(existsSync(path.join(host, "AGENTS.md")));
    });

    it("sans --demo, le .env ne porte pas de secret machine", () => {
      const dest = path.join(tmp, "sans-demo-env");
      scaffold(dest, { name: "sans-demo-env", preset: "complete" });
      assert.notInclude(
        readFileSync(path.join(dest, ".env"), "utf8"),
        "NF_KEYCLOAK_MACHINE_SECRET",
      );
    });

    it("--demo sous minimal est REFUSÉ en le disant, et rien n'est écrit", () => {
      const dest = path.join(tmp, "demo-minimal");
      assert.throws(
        () =>
          scaffold(dest, {
            name: "demo-minimal",
            preset: "minimal",
            demo: true,
          }),
        /--demo exige le préréglage complete/,
      );
      assert.isFalse(existsSync(dest));
    });

    it("--no-demo reste accepté, sans effet, pour les scripts écrits quand la démo était par défaut", () => {
      const parsed = parseCreateArgv(argv("create", "app", "x", "--no-demo"));
      assert.notProperty(parsed, "error");
      assert.isFalse((parsed as ICreateRequest).answers.demo);
    });

    it("le drapeau --demo arrive jusqu'aux réponses", () => {
      const parsed = parseCreateArgv(argv("create", "app", "x", "--demo"));
      assert.notProperty(parsed, "error");
      assert.isTrue((parsed as ICreateRequest).answers.demo);
    });
  });

  describe("moteur — preset minimal", () => {
    it("base saine : http+framework seuls, PAS d'infra docker", () => {
      const dest = path.join(tmp, "mini");
      scaffold(dest, { name: "mini", preset: "minimal" });
      assert.isFalse(existsSync(path.join(dest, "compose.yaml")));
      assert.isFalse(existsSync(path.join(dest, "docker")));
      // Pas de security en minimal → ni secrets ni provisioning utilisateurs.
      assert.isFalse(existsSync(path.join(dest, ".env")));
      assert.isFalse(existsSync(path.join(dest, "nodefony", "security")));
      const pkg = readJson(path.join(dest, "package.json"));
      assert.notProperty(pkg["dependencies"], "@nodefony/drizzle");
      assert.notProperty(pkg["dependencies"], "@nodefony/studio");
      assert.notProperty(pkg["scripts"], "infra:up");
      const config = readFileSync(
        path.join(dest, "nodefony.config.ts"),
        "utf8",
      );
      assert.notInclude(config, "@nodefony/security");
      assert.include(config, "@nodefony/http");
      // Sans @nodefony/realtime, pas de controller realtime de vitrine.
      assert.isFalse(
        existsSync(
          path.join(dest, "nodefony", "controllers", "LiveController.ts"),
        ),
      );
      assertNoEtaResidue(dest);
    });

    it("laisse un exemple de chaque geste : service, interface, test — et la commande qui les régénère", () => {
      // « Minimal » ne retirait pas que des briques, il retirait les EXEMPLES :
      // restait un controller, et plus rien à imiter pour le reste. Or c'est le
      // seul canal de découverte qui ne dépend de personne — un fichier voisin
      // est ouvert FORCÉMENT par qui vient écrire du code à côté.
      const dest = path.join(tmp, "mini-exemples");
      scaffold(dest, { name: "miniex", preset: "minimal" });

      const service = path.join(
        dest,
        "nodefony",
        "service",
        "GreetingService.ts",
      );
      assert.isTrue(existsSync(service), "le service d'exemple");
      assert.isTrue(
        existsSync(
          path.join(dest, "nodefony", "interfaces", "IGreetingService.ts"),
        ),
        "son interface",
      );
      assert.isTrue(
        existsSync(path.join(dest, "tests", "GreetingService.test.ts")),
        "son test",
      );

      // Écrire la classe ne suffit pas : `@services([…])` est ce qui la fait
      // EXISTER pour le conteneur. Un exemple non déclaré apprendrait la moitié
      // du geste — celle qui ne marche pas.
      const index = readFileSync(path.join(dest, "index.ts"), "utf8");
      assert.include(index, "@services([GreetingService])");
      assert.include(
        index,
        'import GreetingService from "./nodefony/service/GreetingService"',
      );

      // Critère du ticket : le fichier dit qu'il se GÉNÈRE. Sans cette ligne,
      // l'exemple s'enseigne comme un fichier à recopier à la main.
      assert.include(readFileSync(service, "utf8"), "nodefony create service");
      assertNoEtaResidue(dest);
    });
  });

  describe("Docker — la doctrine cloud-native naît AVEC l'application", () => {
    /**
     * Ces contrôles portent sur des lignes dont l'absence ne produit AUCUNE
     * erreur : l'image se construit, le container démarre, les requêtes
     * passent. Ce qui disparaît est le dialogue avec l'orchestrateur — un
     * déploiement sur deux tue des requêtes en vol, et rien ne le dit.
     */
    for (const preset of ["complete", "minimal"] as const) {
      it(`preset ${preset} : Dockerfile + .dockerignore, doctrine entière`, () => {
        const dest = path.join(tmp, `docker-${preset}`);
        scaffold(dest, { name: `docker-${preset}`, preset });
        const dockerfile = readFileSync(path.join(dest, "Dockerfile"), "utf8");

        // 🔴 L'image ne FABRIQUE pas de TLS. Sans la coupure explicite en
        // production, le défaut du cœur (5152) s'applique dans le conteneur :
        // stratégie `auto` → auto-signé, une clé RSA écrite à CHAQUE démarrage
        // de CHAQUE exemplaire, sous `nodefony/config/certificates`, pour un
        // certificat que rien ne reconnaît (`CN=0.0.0.0`, SAN `localhost`).
        // Du TLS qui n'en a que le nom, une écriture disque qui interdit
        // `readOnlyRootFilesystem`, et un port que `EXPOSE` ne publie même pas.
        // Contrôlé ici, à côté du Dockerfile, parce que c'est l'IMAGE que ça
        // abîme — la configuration seule ne le dirait à personne.
        const config = readFileSync(
          path.join(dest, "nodefony.config.ts"),
          "utf8",
        );
        assert.match(
          config,
          /ctx\.isProd\s*\n?\s*\?\s*\{\s*https:\s*false as const\s*\}/u,
          "la production doit couper l'écoute TLS tant qu'aucun port HTTPS n'est demandé",
        );

        // Multi-stage : la chaîne de compilation ne descend pas en production.
        assert.match(dockerfile, /^FROM \S+ AS build$/mu);
        // Le FAIT à tenir n'est pas un COMPTE d'étages — le fichier en porte
        // d'autres, que BuildKit ne bâtit que sur demande (`--target` : le
        // frontal, la fin `with-packages`). C'est que le DERNIER soit `runtime` :
        // Docker construit le dernier étage quand aucune cible n'est demandée,
        // et c'est lui l'image de l'application. Son nom ne sert qu'à le
        // désigner (`NF_IMAGE_TARGET`), il ne change rien au défaut.
        const etages = [
          ...dockerfile.matchAll(/^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/gmu),
        ];
        const derniere = etages.at(-1)!;
        assert.equal(
          derniere[2],
          "runtime",
          `le dernier étage est « ${derniere[2] ?? "anonyme"} » — "docker build ." ne produirait plus l'image attendue`,
        );
        // 🔴 Les bases sont des ARGUMENTS de construction, pas des littéraux :
        // un registre interne ou une autre ligne de Node passent par
        // `--build-arg`, sans retoucher un fichier que le framework doit
        // pouvoir mettre à jour (#779). Un `FROM` littéral revenu ici
        // recréerait la retouche obligatoire — et rien d'autre ne le dirait.
        // Le DÉFAUT vit dans le `FROM` (`${NODE_IMAGE:-…}`), jamais dans l'`ARG` :
        // compose et la CI relaient la variable, souvent VIDE, et un `ARG` vide
        // écraserait son défaut — `FROM ""` ne construit rien.
        const resoudre = (base: string | undefined): string | undefined =>
          base?.replace(/^\$\{\w+:-(\S+)\}$/u, "$1");
        assert.match(derniere[1]!, /^\$\{RUNTIME_IMAGE:-\S+\}$/u);
        assert.notMatch(dockerfile, /^ARG (NODE|RUNTIME)_IMAGE=/mu);
        assert.match(resoudre(derniere[1])!, /^gcr\.io\/distroless\/nodejs/u);

        // 🔴 La BASE elle-même, et pas seulement sa forme. C'est un choix
        // MESURÉ sur les images FINALES (application comprise) : distroless
        // `debian13` rend 0 vulnérabilité critique et 0 haute, là où Alpine en
        // rend 1 et 7, et `node:24-slim` 0 et 13 ; `debian12` est figée sous le
        // plancher Node du framework. Sans ce contrôle, un retour en arrière
        // ne se verrait nulle part — l'image se construit et démarre à
        // l'identique, seule la surface d'attaque change.
        //
        // Les DEUX étages sont contrôlés, et sur la MÊME libc (glibc : `slim`
        // pour construire, distroless pour exécuter). Un binaire natif installé à la construction ne
        // se charge pas à l'exécution sous l'autre, sur un message qui ne parle
        // jamais de libc — on cherche alors du côté du paquet, du cache npm ou
        // de la version de Node, jamais de l'image.
        const etageBuild = etages.find((e) => e[2] === "build");
        assert.equal(
          resoudre(etageBuild?.[1]),
          "node:24-slim",
          "l'étage de construction a changé de base — si c'est voulu, la mesure qui le justifie doit être refaite (docker scout sur l'image FINALE) et ce test mis à jour avec elle",
        );
        assert.equal(
          resoudre(derniere[1]),
          "gcr.io/distroless/nodejs24-debian13",
          "l'étage d'exécution a changé de base — c'est LUI qu'on déploie",
        );

        // Le TEXTE d'un étage, de son `FROM` au suivant — les contrats se
        // tiennent PAR FIN : une ligne présente dans l'une ne prouve rien de
        // l'autre.
        const texteEtage = (from: RegExpMatchArray): string => {
          const debut = from.index!;
          const suivant = etages.find((e) => e.index! > debut);
          return dockerfile.slice(debut, suivant?.index ?? dockerfile.length);
        };
        const finale = texteEtage(derniere);

        // 🔴 La SECONDE fin, `with-packages` (#779) : la même application avec
        // un gestionnaire de paquets, pour ffmpeg & co. Elle part de la base de
        // CONSTRUCTION — la même variable, donc la même libc par construction :
        // un module natif bâti d'un côté se charge de l'autre.
        const etageAvecPaquets = etages.find((e) => e[2] === "with-packages");
        assert.ok(
          etageAvecPaquets,
          "la fin with-packages a disparu — ajouter un outil système redevient une retouche du Dockerfile",
        );
        assert.equal(etageAvecPaquets[1], etageBuild?.[1]);
        assert.match(etageBuild![1]!, /^\$\{NODE_IMAGE:-\S+\}$/u);
        // Les TROIS étages Node écrivent le même `FROM` — le défaut n'existe
        // qu'à l'identique, ou il dérive.
        assert.equal(
          etages.find((e) => e[2] === "nf-dirs")?.[1],
          etageBuild?.[1],
        );
        const avecPaquets = texteEtage(etageAvecPaquets);
        // 🔴 Des paquets demandés SANS la fin qui les installe s'arrêtent en le
        // nommant — dans `nf-dirs`, que seule la fin par défaut construit. Sans
        // cette garde, la distroless se construirait et l'outil manquerait à
        // la première requête.
        const nfDirs = texteEtage(etages.find((e) => e[2] === "nf-dirs")!);
        assert.match(nfDirs, /^ARG PACKAGES=""$/mu);
        assert.match(nfDirs, /exige la fin with-packages/u);
        assert.match(nfDirs, /exit 1/u);
        // Root le temps d'installer, quelle que soit la base.
        assert.match(
          avecPaquets,
          /^FROM \S+ AS with-packages\n(?:#.*\n)*USER 0$/mu,
        );
        assert.match(avecPaquets, /^ARG PACKAGES=""$/mu);
        assert.include(avecPaquets, "--no-install-recommends $PACKAGES");

        // Le MÊME contrat sur les deux fins — chaque ligne, sur chacune.
        const cmdFinale = finale.match(/^CMD \[.*\]$/mu)?.[0];
        assert.ok(cmdFinale, "CMD de la fin par défaut introuvable");
        for (const [nom, texte] of [
          ["fin par défaut", finale],
          ["with-packages", avecPaquets],
        ] as const) {
          // Forme EXEC obligatoire. En forme shell, /bin/sh devient PID 1 et ne
          // transmet PAS le SIGTERM de `docker stop` : plus jamais de drain,
          // SIGKILL à chaque déploiement — et l'image marche parfaitement.
          assert.notMatch(texte, /^CMD [^[]/mu, nom);
          // Le même CMD sur les deux fins : un lanceur qui change la commande
          // passe d'une fin à l'autre sans retouche.
          assert.include(texte, `\n${cmdFinale}`, nom);
          // Jamais root — les ports Nodefony n'exigent aucun privilège. Et
          // NUMÉRIQUE, pas `node` : le kubelet refuse `runAsNonRoot: true` quand
          // l'image ne déclare qu'un nom d'utilisateur, qu'il ne sait pas résoudre.
          assert.match(texte, /^USER 1000:1000$/mu, nom);
          assert.match(texte, /^EXPOSE 5151$/mu, nom);
          // La sonde passe par la route NATIVE du framework.
          assert.match(
            texte,
            /^HEALTHCHECK [^\n]*\\\n\s+CMD \[[^\n]*\/readyz/mu,
            nom,
          );
          // Le code appartient à root (voir plus bas, le `--chown` absent).
          assert.match(texte, /^COPY --from=build \/app \.\/$/mu, nom);
        }
        // Les blocs DUPLIQUÉS entre les deux fins (étiquettes OCI, environnement,
        // dossier de travail) restent égaux : une étiquette ajoutée à une seule
        // fin dériverait sans un mot.
        const blocsCommuns = (texte: string): string[] =>
          texte
            .split("\n")
            .filter(
              (l) =>
                !l.startsWith("#") &&
                /^(ENV |WORKDIR |ARG (VCS_REF|BUILD_DATE|VERSION)=)|org\.opencontainers\.image\./u.test(
                  l,
                ),
            )
            .map((l) => l.trim());
        assert.deepEqual(blocsCommuns(avecPaquets), blocsCommuns(finale));
        assert.isAtLeast(blocsCommuns(finale).length, 8);
        // Le MÊME `ENTRYPOINT` que distroless (`/nodejs/bin/node`) : sans lui,
        // le CMD partagé serait interprété par `docker-entrypoint.sh`.
        assert.match(avecPaquets, /^ENTRYPOINT \["\/nodejs\/bin\/node"\]$/mu);
        // 🔴 Et `node` au MÊME chemin : la CI de production et le README font
        // `docker exec … /nodejs/bin/node …`. Sans ce lien, ils échoueraient
        // sur cette fin seulement.
        assert.include(
          avecPaquets,
          `ln -s "$(command -v node)" /nodejs/bin/node`,
        );

        // Ces deux dossiers doivent EXISTER et appartenir au processus AVANT
        // tout montage : un volume nommé neuf hérite du propriétaire du dossier
        // qu'il recouvre. Sans eux, `docker run -v <vol>:/app/var` naît
        // `root:root` et le premier `mkdir` de l'application meurt en EACCES —
        // sur un message qui ne parle ni de volume ni de droits.
        // Distroless n'a pas de shell : ils naissent dans l'étage `nf-dirs`
        // et descendent par un COPY qui les donne à 1000.
        assert.match(nfDirs, /^ && mkdir -p \/out\/tmp \/out\/var$/mu);
        assert.match(
          finale,
          /^COPY --from=nf-dirs --chown=1000:1000 \/out\/ \/app\/$/mu,
        );
        // La fin à shell les crée elle-même, et les donne à 1000.
        assert.match(
          avecPaquets,
          /^RUN mkdir -p \/app\/tmp \/app\/var \/nodejs\/bin \\\n && chown 1000:1000 \/app\/tmp \/app\/var \\$/mu,
        );
        // Et la sonde appelle Node par son chemin, le même sur les deux fins
        // (distroless ne le met pas sur le PATH).
        assert.include(finale, 'CMD ["/nodejs/bin/node", "-e",');
        assert.include(avecPaquets, 'CMD ["/nodejs/bin/node", "-e",');

        // 🔴 Et ils naissent VIDES. L'étage de construction tourne en `root` et
        // BOOTE l'application (`npm run build`) : l'ORM y crée `var/databases/`
        // au passage, en root, et le service de certificats fabrique une clé
        // privée TLS de développement sous `nodefony/config/certificates`. Un
        // `chown` NON RÉCURSIF ne rattrape pas le premier — l'application meurt
        // sur sa propre base (`SQLITE_CANTOPEN`) —, et RIEN ne rattrape le
        // second : la `10.0.0-alpha.4` a été publiée avec `privkey.pem`.
        //
        // 🔴 Le nettoyage se fait donc DANS l'étage de construction, et sa
        // POSITION est le fait à tenir. `.dockerignore` filtre le CONTEXTE, pas
        // ce que la construction FABRIQUE ; et un `rm` placé après le
        // `COPY --from=build` n'efface rien — la couche du COPY reste lisible
        // par qui télécharge l'image, même recouverte. C'est exactement par là
        // que le banc de release a repris la clé privée sur le scénario à
        // frontend, le seul dont le build boote le noyau.
        const iNettoyage = dockerfile.search(
          /rm -rf nodefony\/config\/certificates var tmp/u,
        );
        const iCopie = dockerfile.search(/^COPY --from=build /mu);
        assert.notEqual(
          iNettoyage,
          -1,
          "l'étage de construction doit effacer la matière cryptographique et les données qu'il a fabriquées",
        );
        assert.notEqual(iCopie, -1, "COPY --from=build introuvable");
        assert.isBelow(
          iNettoyage,
          iCopie,
          "le nettoyage doit précéder le COPY : après lui, la couche copiée reste lisible dans l'image publiée",
        );

        // Le code appartient à root : une application qui peut réécrire son
        // propre `dist/` offre à une exécution de code un moyen de PERSISTER.
        assert.notMatch(dockerfile, /^COPY --from=build --chown=/mu);

        // Reproductibilité : `npm ci` installe l'arbre EXACT du verrou et refuse
        // un manifeste désaccordé, là où `npm install` réécrit le verrou et peut
        // résoudre autrement d'un jour à l'autre. Le repli est nécessaire : une
        // application fraîchement créée n'a pas encore de verrou.
        assert.include(dockerfile, "npm ci --ignore-scripts");
        assert.include(dockerfile, "if [ -f package-lock.json ]");

        // Étiquettes OCI : remonter d'une image en production au commit qui l'a
        // produite. Les valeurs viennent de la chaîne de construction.
        assert.match(dockerfile, /^ARG VCS_REF=/mu);
        assert.include(dockerfile, "org.opencontainers.image.revision");
        // JAMAIS de licence : ce gabarit ne connaît pas celle de l'application,
        // et y apposer celle du framework serait une déclaration légale fausse.
        // Le motif exclut les lignes de COMMENTAIRE — le gabarit explique
        // justement pourquoi cette étiquette est absente, et une recherche de
        // sous-chaîne se ferait mordre par son propre texte.
        assert.notMatch(
          dockerfile,
          /^[^#\n]*org\.opencontainers\.image\.licenses/mu,
        );

        // La sonde de l'orchestrateur passe par la route NATIVE du framework.
        assert.match(dockerfile, /^HEALTHCHECK /mu);
        assert.include(dockerfile, "/readyz");

        // Le build de l'image passe par le script de l'app : un jour où
        // `npm run build` changera (front, modules), le Dockerfile suivra
        // sans qu'on y touche.
        assert.include(dockerfile, "npm run build");

        const ignore = readFileSync(path.join(dest, ".dockerignore"), "utf8");
        // Motifs contrôlés en LIGNE ENTIÈRE : `assert.include` se contenterait
        // de `.env.*` pour prouver `.env`, et un retrait partiel
        // resterait vert — le mode de défaillance classique d'un gate.
        //
        // `.env` porte les clés générées à la création. Entré dans une
        // image, un secret y reste : les couches sont lisibles par qui la
        // télécharge, et une couche suivante ne l'efface pas. Seule la notice
        // `.env.example` est réadmise.
        for (const motif of [
          /^\.env$/mu,
          /^\.env\.\*$/mu,
          /^!\.env\.example$/mu,
        ]) {
          assert.match(
            ignore,
            motif,
            `.dockerignore : ${String(motif)} manque`,
          );
        }
        assert.match(ignore, /^\*\*\/node_modules$/mu);
        // `dist/` de l'hôte : entré dans le contexte, il masquerait le build
        // du stage et l'image partirait avec le code de la veille.
        assert.match(ignore, /^\*\*\/dist$/mu);

        // 🔴 MATIÈRE CRYPTOGRAPHIQUE — l'asymétrie qui a existé ici est le
        // mode de défaillance le plus coûteux du lot : le `.gitignore` voisin
        // exclut `*.key`, `privkey*.pem` et `*-key.pem` en écrivant « la clé
        // qui va avec, jamais », et ce fichier-ci ne le faisait pas. Or le
        // Dockerfile fait `COPY . ./` et l'image, elle, est PUBLIÉE : tout
        // développeur ayant lancé son application en développement expédiait
        // la clé privée de son poste dans un dépôt d'images, sans le savoir et
        // sans qu'aucune couche suivante puisse l'effacer. On garde donc la
        // paire des deux fichiers sous surveillance, en lignes entières.
        for (const motif of [
          /^nodefony\/config\/certificates$/mu, // là où le framework écrit la sienne
          /^\*\*\/\*\.key$/mu,
          /^\*\*\/\*\.pem$/mu,
          /^\*\*\/\*\.crt$/mu,
        ]) {
          assert.match(
            ignore,
            motif,
            `.dockerignore laisse entrer de la matière cryptographique (${String(motif)}) — le COPY . ./ l'emporterait dans une image publiée`,
          );
        }
        // 🔴 JETONS D'ACCÈS — la même famille que la clé privée, et tout
        // aussi facile à publier : ce sont les jetons du POSTE. `.npmrc` porte
        // un `_authToken` dès qu'un registre privé est en jeu, et les agents
        // câblés par `nodefony ai:mcp` gardent le jeton porteur du serveur MCP
        // dans le projet, chacun dans son dossier (`.gemini/.env`, et les
        // homes redirigés de Vibe et de Codex).
        for (const motif of [
          /^\.npmrc$/mu,
          /^\*\*\/\.npmrc$/mu,
          /^\.netrc$/mu,
          /^\.gemini$/mu,
          /^\.vibe$/mu,
          /^\.codex$/mu,
        ]) {
          assert.match(
            ignore,
            motif,
            `.dockerignore laisse entrer un jeton d'accès (${String(motif)}) — publié avec l'image`,
          );
        }

        // 🔴 Les journaux FICHIER ne vont PAS sous `var/` : le driver `file`
        // écrit dans `log.dir`, dont le défaut est `logs/`. Et un motif sans
        // `**/` est ancré à la RACINE du contexte — contrairement à
        // `.gitignore`, où il vaut à toute profondeur. Un `*.log` seul ne
        // voyait donc aucun journal, et ils portent requêtes, adresses et
        // identifiants de session.
        for (const motif of [
          /^logs$/mu,
          /^\*\*\/\*\.log$/mu,
          /^\*\*\/\*\.jsonl$/mu,
        ]) {
          assert.match(
            ignore,
            motif,
            `.dockerignore laisse entrer des journaux (${String(motif)})`,
          );
        }

        // Ce qui n'est d'aucun usage à `npm run build` et donnerait de la
        // surface à lire dans une image publique. `compose*` en motif large :
        // `compose.override.yaml` est le point d'injection des secrets
        // d'exploitation, et seul `compose.yaml` était nommé.
        for (const motif of [
          /^tests$/mu,
          /^tmp$/mu,
          /^\.github$/mu,
          /^coverage$/mu,
          /^compose\*\.y\*ml$/mu,
        ]) {
          assert.match(ignore, motif, `.dockerignore n'exclut pas ${motif}`);
        }

        // Un agent qui ignore que ce fichier existe en écrit un de mémoire —
        // sans multi-stage, en root, en forme shell. La capacité doit donc
        // être nommée là où il lit AVANT d'agir, pas seulement exister.
        const agents = docsAgent(dest);
        assert.include(agents, "docker build");
        assert.include(agents, "Dockerfile");
        assertNoEtaResidue(dest);
      });
    }
    // L'image finale n'a pas de shell (distroless) : tout ce qui y lance le CLI
    // donne un FICHIER JavaScript à `node`. `node_modules/.bin/nodefony` n'en
    // est un que sous npm ; pnpm y écrit un script shell, lu comme du JS
    // (`SyntaxError`) — l'image d'une app pnpm ne démarrait plus.
    for (const packageManager of ["npm", "pnpm", "yarn", "bun"] as const) {
      it(`${packageManager} : l'image lance le script du PAQUET, jamais node_modules/.bin/`, () => {
        const dest = path.join(tmp, `image-cli-${packageManager}`);
        scaffold(dest, { name: "demo", database: "postgres", packageManager });
        const read = (...p: string[]) =>
          readFileSync(path.join(dest, ...p), "utf8");
        // Le chemin publié est le champ `bin` du paquet, pas une supposition.
        const pkgBin = readJson(
          path.join(import.meta.dirname, "..", "..", "package.json"),
        ).bin?.nodefony;
        assert.equal(IMAGE_NODEFONY_BIN, `node_modules/nodefony/${pkgBin}`);
        const launches: [string, string][] = [
          [read("Dockerfile"), `CMD ["${IMAGE_NODEFONY_BIN}", "production"]`],
          [
            read("compose.yaml"),
            `command: ["${IMAGE_NODEFONY_BIN}", "orm:migrate"]`,
          ],
          [
            read("deploy", "migrate-job.yaml"),
            `args: ["${IMAGE_NODEFONY_BIN}", "orm:migrate", "--json"]`,
          ],
          // `exec` ne passe PAS par l'ENTRYPOINT : `node` se nomme.
          [
            read(".github", "workflows", "production.yml"),
            `/nodejs/bin/node ${IMAGE_NODEFONY_BIN} security:user:add`,
          ],
          [
            read("README.md"),
            `/nodejs/bin/node ${IMAGE_NODEFONY_BIN} orm:migrate:status`,
          ],
        ];
        for (const [text, line] of launches) assert.include(text, line);
        // Aucun lancement dans l'image finale par le lien de npm.
        const imageLaunch =
          /^\s*(CMD \[|command: \[|args: \[)|\/nodejs\/bin\/node /u;
        for (const text of launches.map(([t]) => t)) {
          for (const l of text.split("\n")) {
            if (imageLaunch.test(l)) assert.notInclude(l, ".bin/nodefony", l);
          }
        }
      });
    }
  });

  describe("controller d'accueil — un seul gabarit pour l'app et la commande", () => {
    it("create app ne rend AUCUN HelloController — complete ni minimal (#746)", () => {
      // L'application est générique : le premier contrôleur qu'on lit est celui
      // qui tient `/`. La vitrine `/api/hello` vit dans la démo, et
      // `create controller --kind hello` la régénère à la demande.
      for (const preset of ["complete", "minimal"] as const) {
        const dest = path.join(tmp, `happ-${preset}`);
        scaffold(dest, { name: "happ", preset, frontend: "none" });
        assert.isFalse(
          existsSync(
            path.join(dest, "nodefony", "controllers", "HelloController.ts"),
          ),
          preset,
        );
        const index = readFileSync(path.join(dest, "index.ts"), "utf8");
        assert.notInclude(index, "HelloController", preset);
        const readme = readFileSync(path.join(dest, "README.md"), "utf8");
        assert.notInclude(readme, "/api/hello", preset);
        assert.include(readme, "create controller hello --kind hello", preset);
        assertNoEtaResidue(dest);
      }
    });

    it("create controller --kind hello : index à la racine de SON préfixe, pas de route protégée", () => {
      const dest = path.join(tmp, "hctrl");
      scaffold(dest, { name: "hctrl", preset: "complete", frontend: "none" });
      runScaffold(
        {
          type: "controller",
          answers: { name: "blog", kind: "hello" },
          dir: dest,
          force: false,
        },
        version,
      );
      const src = readFileSync(
        path.join(dest, "nodefony", "controllers", "BlogController.ts"),
        "utf8",
      );
      assert.include(src, '@controller("/api/blog")');
      assert.include(src, 'path: ""');
      // La zone `secure` du manifeste ne couvre PAS /api/blog/secure/… :
      // générer la route ici enseignerait une protection qui n'existe pas.
      assert.notInclude(src, "/secure/hello");
      assert.include(src, 'hello: "blog"');
      // L'echo brut porte sa REDIRECTION : démo du pipeline, pas un modèle —
      // le WS métier a sa couche (`--kind realtime`).
      assert.include(src, "--kind realtime");
    });

    // ── `--role` : la garde sur un rôle CHOISI ────────────────────────────────
    // Le trou que le banc de découvrabilité nommait dans son propre décor :
    // « aucun générateur ne sait poser une garde sur un rôle CHOISI ». Sans
    // cette option, le geste le plus courant d'une application — réserver
    // quelque chose à une habilitation — n'avait aucun chemin outillé, et la
    // doc était la seule réponse.

    // 🔴 Une garde de rôle ferme un FICHIER, pas un ESPACE. Mesuré au banc
    // (tâche 17, 0/3) : l'agent pose `create controller --role`, les routes
    // demandées se ferment, et la route sœur du décor répond 200 à un anonyme.
    // La commande AVERTIT — elle ne refuse pas : un controller seul sous son
    // préfixe est un cas normal.
    it("create controller --role : NOMME les routes sœurs restées ouvertes", () => {
      const dest = path.join(tmp, "rsib");
      scaffold(dest, { name: "rsib", preset: "complete", frontend: "none" });
      // Un voisin SOUS le même préfixe, et un témoin qui n'y est pas : sans le
      // témoin, « tout est signalé » passerait pour un relevé juste.
      runScaffold(
        {
          type: "controller",
          answers: {
            name: "compte-notes",
            kind: "hello",
            route: "/api/compte/notes",
          },
          dir: dest,
          force: false,
        },
        version,
      );
      runScaffold(
        {
          type: "controller",
          answers: { name: "ailleurs", kind: "hello", route: "/api/ailleurs" },
          dir: dest,
          force: false,
        },
        version,
      );
      const res = runScaffold(
        {
          type: "controller",
          answers: {
            name: "compte",
            kind: "hello",
            route: "/api/compte",
            role: "ROLE_USER",
          },
          dir: dest,
          force: false,
        },
        version,
      );
      const avertissement = (res.notes ?? []).find((n) =>
        n.includes("RESTENT OUVERTES"),
      );
      assert.isString(
        avertissement,
        "la route sœur doit être NOMMÉE au moment du geste",
      );
      assert.include(avertissement ?? "", "/api/compte/notes");
      assert.notInclude(
        avertissement ?? "",
        "/api/ailleurs",
        "une route hors du préfixe n'a rien à faire là",
      );
      // Le geste qui ferme l'ESPACE est DIT, pas seulement le constat.
      assert.include(avertissement ?? "", "^/api/compte");
    });

    it("realtime --role : le canal « libre » se dit DERRIÈRE la garde de la classe", () => {
      // Vécu au banc (tâche 0, Codex ET Copilot, 10.0.0-beta.5) : « Sans
      // `policy`, un CANAL reste LIBRE » s'est lu « public » sur un controller
      // gardé, et les deux agents ont refermé le canal à la main. Constaté sur
      // une app réelle : la poignée de main anonyme y rend 403.
      const dest = path.join(tmp, "rtrole");
      scaffold(dest, { name: "rtrole", preset: "complete", frontend: "none" });
      const gen = (name: string, role?: string) => {
        runScaffold(
          {
            type: "controller",
            answers: { name, kind: "realtime", ...(role ? { role } : {}) },
            dir: dest,
            force: false,
          },
          version,
        );
        return readFileSync(
          path.join(
            dest,
            "nodefony",
            "controllers",
            `${name[0]?.toUpperCase()}${name.slice(1)}Controller.ts`,
          ),
          "utf8",
        );
      };
      assert.include(
        gen("pulse", "ROLE_USER"),
        "DERRIÈRE la garde de la classe",
      );
      assert.notInclude(gen("ticker"), "DERRIÈRE la garde");
    });

    it("create controller --role : reste MUET quand le controller est seul", () => {
      const dest = path.join(tmp, "rsolo");
      scaffold(dest, { name: "rsolo", preset: "complete", frontend: "none" });
      const res = runScaffold(
        {
          type: "controller",
          answers: {
            name: "solo",
            kind: "hello",
            route: "/api/solo",
            role: "ROLE_USER",
          },
          dir: dest,
          force: false,
        },
        version,
      );
      assert.isUndefined(
        (res.notes ?? []).find((n) => n.includes("RESTENT OUVERTES")),
        "avertir à tort apprend à passer outre",
      );
    });

    it("create controller --role : garde de CLASSE + import + hiérarchie sous ROLE_ADMIN", () => {
      const dest = path.join(tmp, "rctrl");
      scaffold(dest, { name: "rctrl", preset: "complete", frontend: "none" });
      const res = runScaffold(
        {
          type: "controller",
          answers: { name: "billing", kind: "hello", role: "ROLE_BILLING" },
          dir: dest,
          force: false,
        },
        version,
      );
      const src = readFileSync(
        path.join(dest, "nodefony", "controllers", "BillingController.ts"),
        "utf8",
      );
      // La garde vaut pour TOUT le controller — donc aussi pour les actions
      // qu'on ajoutera demain. C'est ce qui la distingue d'un rappel.
      assert.include(src, '@IsGranted("ROLE_BILLING")');
      assert.include(src, "IsGranted,");
      // 🔴 La garde se pose ENTRE les décorateurs, jamais avant le TSDoc de la
      // classe : un second bloc `/** … */` intercalé détache le premier, et la
      // documentation de la classe disparaît de l'éditeur. Le code compilait
      // quand même — c'est pourquoi aucun gate ne l'aurait dit.
      assert.match(
        src,
        /\*\/\s*@controller\(/u,
        "le TSDoc de la classe doit rester collé à son premier décorateur",
      );
      assert.match(
        src,
        /@controller\([^)]*\)[\s\S]{0,900}@IsGranted\("ROLE_BILLING"\)[\s\S]{0,40}class /u,
        "la garde vient après @controller et juste avant la classe",
      );
      // Un décorateur importé de nulle part ne compile pas : l'import est
      // émis par la MÊME condition que la garde.
      assert.match(src, /IsGranted[\s\S]{0,200}from "@nodefony\/framework"/u);

      // La hiérarchie GÉNÉRALISE : un administrateur accède à ce controller
      // sans porter le rôle, et il en ira de même de toute route future gardée
      // par lui. Une liste de rôles sur l'action ne ferait ni l'un ni l'autre.
      const manifeste = readFileSync(fichierPortant(dest, ANCRE_ROLES), "utf8");
      assert.match(
        manifeste,
        /ROLE_ADMIN\s*:\s*\[[^\]]*"ROLE_BILLING"[^\]]*\]/u,
        "le rôle doit être déclaré sous ROLE_ADMIN dans roleHierarchy",
      );
      // Ce qui a été fait AILLEURS que dans les fichiers écrits se DIT.
      const notes = res.notes ?? [];
      assert.isTrue(
        notes.some((n) => n.includes("ROLE_BILLING")),
        `les notes doivent nommer la garde posée : ${notes.join(" | ")}`,
      );
    });

    it("create controller sans --role : aucune garde, aucun import inutile, manifeste intact", () => {
      const dest = path.join(tmp, "nrctrl");
      scaffold(dest, { name: "nrctrl", preset: "complete", frontend: "none" });
      const porteur = fichierPortant(dest, ANCRE_ROLES);
      const avant = readFileSync(porteur, "utf8");
      runScaffold(
        {
          type: "controller",
          answers: { name: "public", kind: "hello" },
          dir: dest,
          force: false,
        },
        version,
      );
      const src = readFileSync(
        path.join(dest, "nodefony", "controllers", "PublicController.ts"),
        "utf8",
      );
      // ⚠️ Pas `notInclude("@IsGranted")` : le gabarit CITE le décorateur dans
      // sa prose (« APRÈS le firewall et la garde `@IsGranted` »). Ce qu'on
      // interdit est la LIGNE de décorateur, pas le mot.
      assert.notMatch(src, /^@IsGranted\(/mu);
      assert.notInclude(src, "IsGranted,");
      assert.equal(
        readFileSync(porteur, "utf8"),
        avant,
        "sans --role, la configuration de l'application ne doit pas bouger",
      );
    });

    it("create controller --role : une liste à virgule TRAÎNANTE reste valide", () => {
      // 🔴 Le cas que le gabarit ne montre pas, et que prettier fabrique : dès
      // que `roleHierarchy` passe sur plusieurs lignes, la liste porte une
      // virgule finale. Composer par-dessus donnait `[…"ROLE_USER",, "ROLE_X"]`
      // — un manifeste qui ne compile plus, écrit par la commande censée le
      // câbler. Trouvé en relisant mon propre diff, pas par un rouge.
      const dest = path.join(tmp, "rvirgule");
      scaffold(dest, {
        name: "rvirgule",
        preset: "complete",
        frontend: "none",
      });
      const cfg = fichierPortant(dest, ANCRE_ROLES);
      writeFileSync(
        cfg,
        readFileSync(cfg, "utf8").replace(
          'ROLE_ADMIN: ["ROLE_USER"],',
          'ROLE_ADMIN: [\n          "ROLE_USER",\n          "ROLE_SUPPORT",\n        ],',
        ),
      );
      runScaffold(
        {
          type: "controller",
          answers: {
            name: "recouvrement",
            kind: "hello",
            role: "ROLE_BILLING",
          },
          dir: dest,
          force: false,
        },
        version,
      );
      const manifeste = readFileSync(cfg, "utf8");
      assert.notMatch(
        manifeste,
        /,\s*,/u,
        `deux virgules consécutives : le manifeste ne compile plus — ${manifeste.slice(manifeste.indexOf("roleHierarchy"), manifeste.indexOf("roleHierarchy") + 220)}`,
      );
      assert.match(manifeste, /"ROLE_SUPPORT"[\s\S]{0,40}"ROLE_BILLING"/u);
    });

    it("create controller --role : rejouer la commande n'ajoute pas le rôle deux fois", () => {
      const dest = path.join(tmp, "r2ctrl");
      scaffold(dest, { name: "r2ctrl", preset: "complete", frontend: "none" });
      for (const nom of ["facture", "avoir"]) {
        runScaffold(
          {
            type: "controller",
            answers: { name: nom, kind: "hello", role: "ROLE_BILLING" },
            dir: dest,
            force: false,
          },
          version,
        );
      }
      const manifeste = manifesteComplet(dest);
      assert.equal(
        manifeste.split('"ROLE_BILLING"').length - 1,
        1,
        "le rôle ne doit être déclaré qu'une fois, quel que soit le nombre d'appels",
      );
    });

    it("create controller --role sans @nodefony/security : REFUS avant écriture", () => {
      // Une garde que personne n'évalue est un décorateur inerte : le
      // controller compilerait, et la route répondrait à tout le monde.
      const dest = path.join(tmp, "minirole");
      scaffold(dest, { name: "minirole", preset: "minimal", frontend: "none" });
      assert.throws(
        () =>
          runScaffold(
            {
              type: "controller",
              answers: { name: "secret", kind: "hello", role: "ROLE_BILLING" },
              dir: dest,
              force: false,
            },
            version,
          ),
        /@nodefony\/security/u,
      );
      assert.isFalse(
        existsSync(
          path.join(dest, "nodefony", "controllers", "SecretController.ts"),
        ),
        "le refus doit tomber AVANT d'écrire le fichier",
      );
    });

    it("create controller --role : un rôle mal écrit est refusé par le schéma", () => {
      const dest = path.join(tmp, "badrole");
      scaffold(dest, { name: "badrole", preset: "complete", frontend: "none" });
      assert.throws(() =>
        runScaffold(
          {
            type: "controller",
            answers: { name: "compta", kind: "hello", role: "billing" },
            dir: dest,
            force: false,
          },
          version,
        ),
      );
    });
  });

  describe("moteur — choix frontend", () => {
    /**
     * Motif : le lint du dépôt du framework (plugin React) refusait la page
     * générée — `key={i}` dans `Rich`. Une application générée ne le voyait
     * pas (sa grille n'a pas le plugin React), si bien que le défaut ne
     * mordait que le jour où le framework se servait de son propre générateur.
     * Pas de directive pour le taire : chez l'application, elle serait morte.
     */
    it("react : la page rendue ne prend jamais l'index d'un tableau pour clé", () => {
      const dest = path.join(tmp, "rkey");
      scaffold(dest, { name: "rkey", preset: "minimal", frontend: "react" });
      const app = readFileSync(
        path.join(dest, "frontend", "src", "App.tsx"),
        "utf8",
      );
      assert.notMatch(app, /key=\{(i|index|idx)\}/u);
      assert.notInclude(app, "no-array-index-key");
    });

    it("react : entry tsx + AppController + registerEntry + deps + jsx", () => {
      const dest = path.join(tmp, "rapp");
      scaffold(dest, { name: "rapp", preset: "minimal", frontend: "react" });
      assert.isTrue(existsSync(path.join(dest, "frontend", "src", "main.tsx")));
      assert.isTrue(existsSync(path.join(dest, "frontend", "src", "App.tsx")));
      // Coquille HTML de l'app (renderDocument y injecte les tags au marqueur).
      const shell = readFileSync(
        path.join(dest, "frontend", "index.html"),
        "utf8",
      );
      assert.include(shell, "<!--nodefony:frontend-->");
      assert.include(shell, '<div id="root"></div>');
      assert.isTrue(
        existsSync(
          path.join(dest, "nodefony", "controllers", "AppController.ts"),
        ),
      );
      const pkg = readJson(path.join(dest, "package.json"));
      // Le framework front est une devDependency : rien hors `frontend/` ne
      // l'importe, Vite l'inline dans le bundle, et `npm prune --omit=dev`
      // doit pouvoir le retirer de l'image. En `dependencies` il survivait au
      // prune et embarquait un framework entier que rien ne charge.
      assert.property(pkg["devDependencies"], "react");
      assert.notProperty(pkg["dependencies"], "react");
      assert.notProperty(pkg["dependencies"], "react-dom");
      // `@nodefony/frontend`, LUI, est chargé par le Kernel en production.
      assert.property(pkg["dependencies"], "@nodefony/frontend");
      assert.property(pkg["devDependencies"], "@vitejs/plugin-react");
      // `npm run build` produit l'app ENTIÈRE : back (rolldown) + front (vite
      // → public/dist). Sans ce chaînage, `npm start` servait une page blanche
      // (vécu) — l'utilisateur n'a qu'UN geste de build à connaître.
      assert.include(pkg["scripts"]!["build"], "nodefony frontend:build");
      // L'entry se déclare dans le fichier PARTAGÉ avec `create front` — pas
      // inlinée dans l'index : l'app et un module écrivent le même geste.
      const registrar = readFileSync(
        path.join(dest, "nodefony", "frontend", "registerRappEntry.ts"),
        "utf8",
      );
      assert.include(registrar, 'type: "react19"');
      // Plus de proxy d'API à déclarer : la page appelle son API sur sa propre
      // origine (relais `/_vite/`, #528) — `apiProxyPaths` est déprécié.
      assert.notInclude(registrar, "apiProxyPaths");
      assert.include(registrar, 'name: "rapp"');
      const index = readFileSync(path.join(dest, "index.ts"), "utf8");
      assert.include(index, "registerRappEntry(this);");
      assert.notInclude(index, "registerEntry(this, {");
      const tsconfig = readFileSync(path.join(dest, "tsconfig.json"), "utf8");
      assert.include(tsconfig, "react-jsx");
      // Page MINIMALE (#746, D4) : sans sécurité, le nom de l'application et
      // rien d'autre — ni socket, ni appel d'API, ni connexion promise.
      const app = readFileSync(
        path.join(dest, "frontend", "src", "App.tsx"),
        "utf8",
      );
      assert.include(app, "<h1>rapp</h1>");
      assert.notInclude(app, "WebSocket");
      assert.notInclude(app, "fetch(");
      assert.notInclude(app, "NodefonyLogin");
      assert.notInclude(app, "NodefonyProvider");
      assertNoEtaResidue(dest);
    });

    // GATE #42 — la doc du client enseigne une adresse que le scaffold MONTE.
    //
    // Elle a enseigné pendant des mois `/nodefony/api/realtime`, qui n'est
    // montée nulle part : un débutant copiait l'exemple et obtenait une socket
    // qui ne se connecte jamais, en silence, puisqu'un WebSocket qui échoue
    // retente. Rien ne pouvait le signaler — les deux textes vivent à des
    // endroits que personne ne relit ensemble. On les relit donc ICI, en
    // confrontant la doc au controller RÉELLEMENT rendu, pas à une constante
    // recopiée dans le test (qui dériverait avec le gabarit, sans un mot).
    it("les adresses temps réel citées par la doc sont celles que le scaffold monte", () => {
      const dest = path.join(tmp, "urlgate");
      scaffold(dest, {
        name: "urlgate",
        preset: "complete",
        frontend: "react",
      });
      // L'application n'a plus de canal d'exemple (#746) : l'adresse que la
      // doc enseigne est celle que le GÉNÉRATEUR monte, rendu ici pour de vrai.
      runScaffold(
        {
          type: "controller",
          answers: { name: "live", kind: "realtime" },
          dir: dest,
          force: false,
        },
        version,
      );
      const ctrl = readFileSync(
        path.join(dest, "nodefony", "controllers", "LiveController.ts"),
        "utf8",
      );
      const base = /@controller\("([^"]+)"\)/u.exec(ctrl)?.[1];
      const sous = /path:\s*"([^"]*\/realtime)"/u.exec(ctrl)?.[1];
      assert.isString(base, "la route de base du controller généré");
      assert.isString(sous, "le chemin realtime du controller généré");
      const montee = `${base}${sous}`;

      // Les DEUX seules adresses réelles du dépôt : celle qu'une application
      // générée monte, et celle de la console d'administration — cette dernière
      // LUE dans son controller, jamais recopiée ici. Une constante de test se
      // périme en silence le jour où la route bouge, ce qui est exactement le
      // défaut que ce cas existe pour empêcher.
      const studio = readFileSync(
        path.join(
          path.dirname(fileURLToPath(import.meta.url)),
          "..",
          "..",
          "..",
          "packages",
          "@nodefony",
          "studio",
          "nodefony",
          "controller",
          "StudioRealtimeController.ts",
        ),
        "utf8",
      );
      const sBase = /@controller\("([^"]+)"\)/u.exec(studio)?.[1];
      const sSous = /path:\s*"([^"]*\/realtime)"/u.exec(studio)?.[1];
      assert.isString(sBase, "route de base du controller Studio");
      assert.isString(sSous, "chemin realtime du controller Studio");
      const reelles = new Set([montee, `${sBase}${sSous}`]);

      const racineDocs = path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "..",
        "..",
        "docs",
      );
      for (const page of ["client.md", "react-hooks.md"]) {
        const texte = readFileSync(path.join(racineDocs, page), "utf8");
        // Toute ADRESSE terminée par `/realtime` citée entre guillemets, apostrophes
        // ou accents graves — donc aussi bien un exemple de code qu'une mention en
        // prose. Elle doit commencer par `/` ou par une interpolation d'hôte
        // (`${WS_BASE}/api/live/realtime`) : sans cette exigence, le motif ramassait
        // le NOM DU PAQUET `@nodefony/realtime` et accusait la doc à tort.
        for (const m of texte.matchAll(
          /["'`]((?:\$\{[^}]*\})?\/[^"'`\s]*\/realtime)["'`]/gu,
        )) {
          const citee = m[1]!.replace(/^\$\{[^}]*\}/u, "");
          assert.isTrue(
            reelles.has(citee),
            `${page} enseigne « ${citee} », qu'aucune route ne monte — ` +
              `adresses réelles : ${[...reelles].join(", ")}`,
          );
        }
      }

      // Le message d'erreur du client nomme ces mêmes routes à qui oublie
      // l'adresse. S'il se met à nommer une route morte, il envoie le débutant
      // exactement là où la doc l'envoyait.
      const client = readFileSync(
        path.join(
          path.dirname(fileURLToPath(import.meta.url)),
          "..",
          "client",
          "realtime",
          "NodefonySocket.ts",
        ),
        "utf8",
      );
      const conseils = codeOnly(client).matchAll(
        /(\/[\w/-]*\/realtime)(?=["'\s),])/gu,
      );
      for (const m of conseils) {
        assert.isTrue(
          reelles.has(m[1]!),
          `NodefonySocket conseille « ${m[1]} », qu'aucune route ne monte`,
        );
      }
    });

    it("pages minimales complete (#746, D4) : nom + connexion + compte, rien d'autre — 4 fronts", () => {
      const pages: [string, string, string][] = [
        [
          "react",
          path.join("frontend", "src", "App.tsx"),
          path.join("frontend", "src", "main.tsx"),
        ],
        [
          "vue",
          path.join("frontend", "src", "App.vue"),
          path.join("frontend", "src", "main.ts"),
        ],
        [
          "svelte",
          path.join("frontend", "src", "App.svelte"),
          path.join("frontend", "src", "main.ts"),
        ],
        [
          "angular",
          path.join("frontend", "src", "app", "app.component.ts"),
          path.join("frontend", "src", "main.ts"),
        ],
      ];
      for (const [frontend, appRel, mainRel] of pages) {
        const dest = path.join(tmp, `min-${frontend}`);
        scaffold(dest, {
          name: `min-${frontend}`,
          preset: "complete",
          frontend,
        });
        const page = readFileSync(path.join(dest, appRel), "utf8");
        const main = readFileSync(path.join(dest, mainRel), "utf8");
        // Le nom, la connexion vers la page du FRAMEWORK (jamais un `/login`
        // littéral : `loginPage.path` peut changer), et le compte connecté.
        assert.include(page, `min-${frontend}`, frontend);
        assert.include(page, "loginPagePath(", frontend);
        assert.include(page, ".me()", frontend);
        assert.include(page, "identifier", frontend);
        assert.notInclude(page, '"/login"', frontend);
        // Ce qui part en PRODUCTION vers n'importe qui : rien de la vitrine.
        for (const gone of [
          "WebSocket",
          "NodefonySocket",
          "/api/",
          '"/nodefony',
          "pid",
          "Version",
        ]) {
          assert.notInclude(page, gone, `${frontend} : ${gone}`);
        }
        // Aucun canal temps réel à configurer : plus de fournisseur d'adresse.
        assert.notInclude(main, "/realtime", frontend);
        assertNoEtaResidue(dest);
      }
    });

    it("vitrines complete : se connecter = la page du framework ; la pastille = la LIAISON du front", () => {
      // Chaque vitrine portait son propre formulaire (identifiant, mot de passe,
      // code, passkey, fournisseurs) : quatre copies d'un écran que le framework
      // sert désormais lui-même (`/login`), et quatre façons de diverger. Ce qui
      // reste dans la page est ce qu'elle seule peut faire : dire l'état de la
      // session par SA liaison — sans quoi plus rien n'exercerait
      // `nodefony/vue|svelte|angular` côté connexion.
      const fronts = [
        [
          "react",
          "useNodefonyLogin()",
          path.join("frontend", "src", "App.tsx"),
        ],
        ["vue", "useNodefonyLogin()", path.join("frontend", "src", "App.vue")],
        [
          "angular",
          "injectNodefonyLogin()",
          path.join("frontend", "src", "app", "app.component.ts"),
        ],
        [
          "svelte",
          "nodefonyLogin()",
          path.join("frontend", "src", "App.svelte"),
        ],
      ] as const;
      for (const [front, binding, page] of fronts) {
        const dest = path.join(tmp, `login-${front}`);
        scaffold(dest, {
          name: `login-${front}`,
          preset: "complete",
          frontend: front,
        });
        const src = readFileSync(path.join(dest, page), "utf8");
        assert.include(
          src,
          binding,
          `${front} : la pastille vient de la liaison`,
        );
        assert.include(
          src,
          ".me()",
          `${front} : la session est reprise au montage`,
        );
        assert.include(
          src,
          "loginPagePath(location.pathname + location.search)",
          `${front} : le lien porte la page courante, composé par le cœur`,
        );
        assert.include(
          src,
          '"nf-session"',
          `${front} : la pastille de session`,
        );
        // Le formulaire en ligne ne revient pas par la bande.
        for (const gone of [
          ".login(",
          "submitMfaCode(",
          "loginWithPasskey(",
          "startProvider(",
          'nodefony-dev-42"',
        ]) {
          assert.notInclude(
            src,
            gone,
            `${front} : ${gone} ne doit plus figurer`,
          );
        }
      }
    });

    it("vue : SFC + plugin ; angular : composant + tsconfig.app.json", () => {
      const vdest = path.join(tmp, "vapp");
      scaffold(vdest, { name: "vapp", frontend: "vue" });
      assert.isTrue(existsSync(path.join(vdest, "frontend", "src", "App.vue")));
      const vpkg = readJson(path.join(vdest, "package.json"));
      assert.property(vpkg["devDependencies"], "vue");
      assert.notProperty(vpkg["dependencies"], "vue");
      assert.include(
        readFileSync(
          path.join(vdest, "nodefony", "frontend", "registerVappEntry.ts"),
          "utf8",
        ),
        'type: "vue3"',
      );

      const adest = path.join(tmp, "aapp");
      scaffold(adest, { name: "aapp", frontend: "angular" });
      assert.isTrue(
        existsSync(
          path.join(adest, "frontend", "src", "app", "app.component.ts"),
        ),
      );
      assert.isTrue(
        existsSync(path.join(adest, "frontend", "tsconfig.app.json")),
      );
      const apkg = readJson(path.join(adest, "package.json"));
      assert.property(apkg["devDependencies"], "@analogjs/vite-plugin-angular");
      assertNoEtaResidue(adest);
    });

    it("noUncheckedIndexedAccess posé pour l'application, quel que soit le front (#885)", () => {
      // Sans l'option, `tableau[i]` est typé toujours défini et la règle de
      // lint `no-unnecessary-condition` refuse la garde `if (tableau[i])`.
      const option = /"noUncheckedIndexedAccess":\s*true/u;
      for (const frontend of [
        "none",
        "react",
        "vue",
        "svelte",
        "angular",
      ] as const) {
        const dest = path.join(tmp, `nuia-${frontend}`);
        scaffold(dest, {
          name: `nuia${frontend}`,
          preset: "minimal",
          frontend,
        });
        assert.match(
          readFileSync(path.join(dest, "tsconfig.json"), "utf8"),
          option,
          frontend,
        );
      }
      // `ngc` contrôle les composants Angular par SON tsconfig, qui
      // n'étend pas celui de la racine.
      assert.match(
        readFileSync(
          path.join(tmp, "nuia-angular", "frontend", "tsconfig.app.json"),
          "utf8",
        ),
        option,
      );
    });

    it("svelte : App.svelte (runes) + shim + plugin en devDeps — complete ET minimal", () => {
      // Vitrine complète — mêmes preuves que vue (socle agnostique, pas de
      // WebSocket à la main), en syntaxe runes ($state) + mount() Svelte 5.
      const sdest = path.join(tmp, "slive");
      scaffold(sdest, {
        name: "slive",
        preset: "complete",
        frontend: "svelte",
      });
      const sapp = readFileSync(
        path.join(sdest, "frontend", "src", "App.svelte"),
        "utf8",
      );
      // Page minimale : la liaison de connexion en rune (`.current`), rien
      // d'autre — aucune socket.
      assert.include(sapp, "nodefonyLogin()");
      assert.include(sapp, "login.state.current");
      assert.notInclude(sapp, "WebSocket");
      const sentry = readFileSync(
        path.join(sdest, "frontend", "src", "main.ts"),
        "utf8",
      );
      assert.include(sentry, 'import { mount } from "svelte"');
      // 🔴 Sans `svelte.config.js` à la racine Vite (`frontend/`), le plugin
      // avertit à CHAQUE build (« no Svelte config found ») — un avertissement
      // qu'on apprend à ignorer masque le prochain qui comptera (#305).
      const sconfig = readFileSync(
        path.join(sdest, "frontend", "svelte.config.js"),
        "utf8",
      );
      assert.include(sconfig, "vitePreprocess");
      // Shim TS : sans lui, tsgo ne résout pas l'import ./App.svelte.
      assert.include(
        readFileSync(path.join(sdest, "frontend", "src", "env.d.ts"), "utf8"),
        'declare module "*.svelte"',
      );
      // tsgo checke le TS du front (main.ts + shim) — même règle que vue.
      assert.include(
        readFileSync(path.join(sdest, "tsconfig.json"), "utf8"),
        "frontend/src/**/*.ts",
      );
      const spkg = readJson(path.join(sdest, "package.json"));
      assert.property(spkg["devDependencies"], "svelte");
      assert.property(spkg["devDependencies"], "@sveltejs/vite-plugin-svelte");
      assert.notProperty(spkg["dependencies"] ?? {}, "svelte");
      assert.include(
        readFileSync(
          path.join(sdest, "nodefony", "frontend", "registerSliveEntry.ts"),
          "utf8",
        ),
        'type: "svelte5"',
      );
      assertNoEtaResidue(sdest);

      // Minimal — sans sécurité : le nom, ni connexion ni socket.
      const mdest = path.join(tmp, "sapp");
      scaffold(mdest, { name: "sapp", preset: "minimal", frontend: "svelte" });
      const mapp = readFileSync(
        path.join(mdest, "frontend", "src", "App.svelte"),
        "utf8",
      );
      assert.include(mapp, "<h1>sapp</h1>");
      assert.notInclude(mapp, "WebSocket");
      assert.notInclude(mapp, "nodefonyLogin");
      assertNoEtaResidue(mdest);
    });

    it("la feuille de style de la vitrine est PARTAGÉE, l'accent seul est local", () => {
      // Le CSS de démonstration existait en trois copies (mise en page, palette,
      // composants), dont seule la couleur du framework différait. La feuille
      // est désormais unique ; ce test vérifie les deux moitiés du contrat :
      // (a) la feuille est bien la même partout, (b) chaque accent définit
      // TOUTES les variables qu'elle consomme — sinon le badge du front part
      // sans sa couleur, silencieusement.
      const rendered = new Map<string, { showcase: string; accent: string }>();
      for (const fw of ["react", "vue", "angular", "svelte"]) {
        const dest = path.join(tmp, `css-${fw}`);
        scaffold(dest, { name: `css-${fw}`, preset: "minimal", frontend: fw });
        const src = path.join(dest, "frontend", "src");
        rendered.set(fw, {
          showcase: readFileSync(path.join(src, "showcase.css"), "utf8"),
          accent: readFileSync(path.join(src, "accent.css"), "utf8"),
        });
      }
      const [first, ...others] = [...rendered.values()];
      for (const other of others) {
        assert.equal(other.showcase, first!.showcase, "la feuille a divergé");
      }
      const used = new Set(
        [...first!.showcase.matchAll(/var\((--nf-[\w-]+)\)/gu)].map(
          (m) => m[1],
        ),
      );
      // Les variables de palette sont définies par la feuille elle-même ; ne
      // restent à la charge de l'accent que celles qui portent la couleur.
      const fromAccent = [...used].filter(
        (v) => !first!.showcase.includes(`${v}:`),
      );
      assert.isNotEmpty(
        fromAccent,
        "aucune variable d'accent — test inopérant",
      );
      for (const [fw, { accent }] of rendered) {
        for (const variable of fromAccent) {
          assert.include(
            accent,
            `${variable}:`,
            `${fw} ne définit pas ${variable}`,
          );
        }
        // La couleur vient de la table des fronts du moteur, seule source.
        assert.include(
          accent,
          `--nf-front: ${FRONTEND_PARAMS[fw as keyof typeof FRONTEND_PARAMS].badge.color};`,
          `${fw} : couleur du front recopiée`,
        );
      }
    });

    it("ce que le front importe et que TypeScript ignore est DÉCLARÉ", () => {
      // Un `import "./showcase.css"` se construit et s'affiche parfaitement,
      // mais fait échouer le `npm run typecheck` de l'app générée (TS2882) tant
      // que `vite/client` n'est pas dans `types` — une app livrée avec un gate
      // rouge d'emblée. Le contrôle est posé sur la RÈGLE, pas sur le CSS :
      // ajouter demain un import d'image le fera tomber aussi.
      for (const fw of ["react", "vue", "angular"]) {
        const dest = path.join(tmp, `decl-${fw}`);
        scaffold(dest, { name: `decl-${fw}`, preset: "minimal", frontend: fw });
        const imports: string[] = [];
        for (const entry of readdirSync(path.join(dest, "frontend", "src"), {
          recursive: true,
          withFileTypes: true,
        })) {
          if (!entry.isFile() || !/\.(ts|tsx|vue)$/u.test(entry.name)) continue;
          const src = readFileSync(
            path.join(entry.parentPath, entry.name),
            "utf8",
          );
          for (const m of src.matchAll(
            /from\s+"([^"]+)"|import\s+"([^"]+)"/gu,
          )) {
            const spec = m[1] ?? m[2];
            // Un specifier relatif portant une extension que tsc ne compile pas.
            if (
              /^\.{1,2}\//u.test(spec!) &&
              /\.\w+$/u.test(spec!) &&
              !/\.(ts|tsx)$/u.test(spec!)
            ) {
              imports.push(spec!);
            }
          }
        }
        if (imports.length === 0) continue;
        const tsconfig = readFileSync(path.join(dest, "tsconfig.json"), "utf8");
        assert.include(
          tsconfig,
          "vite/client",
          `${fw} importe ${imports.join(", ")} sans déclaration de type`,
        );
      }
    });

    it("🔴 une URL servie par le SERVEUR passe par une liaison, dans les QUATRE", () => {
      // Ce que ce contrôle empêche, et qui a coûté une vitrine cassée depuis sa
      // création (`606add6c`) : une URL d'asset écrite EN DUR dans un template.
      // Le compilateur de composants monofichiers de Vue prend `src="/logo.png"`
      // pour un asset du bundle et tente de le RÉSOUDRE — le build de production
      // échoue alors sur un fichier qui n'a jamais eu à exister là, quand Vite en
      // développement sert la même URL sans y toucher. Rien ne le voyait : un
      // build de PROD est le seul juge, et le mode développement passait.
      //
      // Le contrôle porte sur les QUATRE fronts alors que deux seulement sont
      // exposés (Vue et Svelte compilent leur gabarit ; Angular garde le sien
      // dans une chaîne, JSX laisse la chaîne intacte). C'est délibéré : le
      // défaut n'a frappé qu'UN membre d'une famille que l'on croyait
      // identique, précisément parce que les quatre écrivaient la même ligne
      // sans que rien n'exige qu'ils l'écrivent pareil. Une seule écriture
      // possible — la liaison — et la divergence n'a plus où se loger.
      const ATTRIBUT_ASSET = /(?:^|\s)(src|srcset|poster)\s*=\s*"\/(?!\/)/gu;
      let vus = 0;
      for (const fw of ["react", "vue", "angular", "svelte"]) {
        const dest = path.join(tmp, `asset-${fw}`);
        scaffold(dest, {
          name: `asset-${fw}`,
          preset: "complete",
          frontend: fw,
        });
        for (const entry of readdirSync(path.join(dest, "frontend", "src"), {
          recursive: true,
          withFileTypes: true,
        })) {
          if (!entry.isFile()) continue;
          if (!/\.(ts|tsx|vue|svelte|html)$/u.test(entry.name)) continue;
          const file = path.join(entry.parentPath, entry.name);
          const found = [
            ...readFileSync(file, "utf8").matchAll(ATTRIBUT_ASSET),
          ];
          assert.deepEqual(
            found.map((m) => m[0].trim()),
            [],
            `${fw}/${entry.name} : URL d'asset en dur — la porter par une ` +
              `liaison (cf frontend/src/brand.ts), sinon le build de PRODUCTION ` +
              `tente de la résoudre dans le bundle`,
          );
          vus += 1;
        }
      }
      // Un motif qui ne lit aucun fichier reste vert pour toujours.
      assert.isAbove(vus, 3, "aucun fichier de front lu — contrôle inopérant");
    });

    it("none : aucun fichier frontend, pas d'AppController", () => {
      const dest = path.join(tmp, "napp");
      scaffold(dest, { name: "napp" });
      assert.isFalse(existsSync(path.join(dest, "frontend")));
      assert.isFalse(
        existsSync(
          path.join(dest, "nodefony", "controllers", "AppController.ts"),
        ),
      );
    });
  });

  describe("AGENTS.md — la porte de l'application", () => {
    /** Budget de la porte : voir le test du plafond pour le POURQUOI du chiffre. */
    const BUDGET_PORTE = 26 * 1024;

    it("la porte tient sous 26 Ko — sinon Codex la TRONQUE sans le dire", () => {
      // Le chiffre n'est pas une préférence : OpenAI Codex concatène les
      // `AGENTS.md` de la racine jusqu'au cwd et plafonne à 32 KiB
      // (`project_doc_max_bytes`), en tronquant SILENCIEUSEMENT. Cursor
      // recommande < 500 lignes, Claude Code < 200. La vitrine complète est le
      // pire cas : tout y est rendu. Avant tout découpage, ce fichier faisait
      // 63 331 o — DEUX FOIS le plafond dur — et deux outils de lecture sur deux
      // le refusaient en bloc.
      //
      // 🔴 Le budget est passé de 20 à 26 Ko quand les annexes `agents/nodefony/`
      // ont été retirées, et c'est un ARBITRAGE, pas un relâchement. 20 Ko
      // supposait qu'on pouvait déporter le reste dans des pages posées à côté ;
      // la mesure a condamné ce montage — **1 page ouverte sur 10** par un agent
      // tiers dans une app fraîche, parce qu'aucun harness ne charge ce dossier
      // tout seul. Ce qui devait être lu d'office est donc REVENU ici, et le
      // reste vit dans les skills livrés par npm, que les agents chargent bel et
      // bien (même banc). 26 Ko laisse ~6 KiB aux `AGENTS.md` de module, qui
      // s'AJOUTENT au même budget chez Codex — et le gate mord toujours : la
      // marge au-dessus du rendu actuel est d'environ 2 Ko, soit une section.
      const dest = path.join(tmp, "porte-budget");
      scaffold(dest, { name: "porte", preset: "complete", frontend: "react" });
      const porte = readFileSync(path.join(dest, "AGENTS.md"), "utf8");
      const octets = Buffer.byteLength(porte, "utf8");
      assert.isAtMost(
        octets,
        BUDGET_PORTE,
        `la porte fait ${octets} o (budget ${BUDGET_PORTE}) — déporte vers un skill ` +
          "ce qui n'a pas à être lu d'office ; ne rogne pas le contenu, il est mesuré rentable",
      );
    });

    it("le savoir-faire du framework vit dans les skills, jamais dans la porte", () => {
      // La règle que ce test grave : ce qui vaut pour TOUTE application
      // Nodefony vit dans les skills livrés par les paquets — ils suivent la
      // version installée — et surtout PAS dans un fichier copié à la création,
      // qui se fige au jour où il a été écrit. Les deux faces comptent : si un
      // témoin disparaît du skill, le savoir est perdu ; s'il réapparaît dans
      // la porte, la copie figée est de retour et le budget la paiera.
      const dest = path.join(tmp, "deporte");
      scaffold(dest, { name: "dep", preset: "complete", frontend: "react" });
      const porte = readFileSync(path.join(dest, "AGENTS.md"), "utf8");
      const skills = path.join(
        path.resolve(findPackageRoot(), "..", ".."),
        "src/packages/@nodefony/devkit/skills",
      );
      const corpus = readdirSync(skills)
        .map((d) => path.join(skills, d, "SKILL.md"))
        .filter((f) => existsSync(f))
        .map((f) => readFileSync(f, "utf8"))
        .join("\n");
      for (const temoin of [
        "registerVoterFactory",
        "@CurrentUser()",
        "NF_CLI_DEBUG",
      ]) {
        assert.include(corpus, temoin, `« ${temoin} » a disparu des skills`);
        assert.notInclude(
          porte,
          temoin,
          `« ${temoin} » est revenu dans la porte — elle se figerait avec`,
        );
      }
      // Et la porte ENVOIE vers eux : sans cette phrase, le contenu est
      // atteignable et personne n'y va.
      assert.include(porte, "nodefony-dev");
      assert.include(porte, ".agents/skills/");
    });

    it("une app générée ne porte plus aucun dossier d'annexes copiées", () => {
      // Le geste entier tient là : plus de page du framework copiée dans le
      // projet. Une seule y suffirait à réintroduire la dérive — figée au jour
      // de la création, jamais resynchronisée par `npm update`.
      const dest = path.join(tmp, "sans-annexes");
      scaffold(dest, { name: "sansx", preset: "complete", frontend: "react" });
      assert.isFalse(
        existsSync(path.join(dest, "agents", "nodefony")),
        "le dossier agents/nodefony/ ne doit plus être posé",
      );
      assert.notInclude(
        readFileSync(path.join(dest, "AGENTS.md"), "utf8"),
        "agents/nodefony/",
      );
    });

    it("une app NÉE AVANT le découpage ne perd pas ses notes à la régénération", () => {
      // Le cas de migration, et il n'est pas théorique : toute application déjà
      // en service porte un `AGENTS.md` sans marqueurs `nodefony:`, avec ses
      // notes dans l'ancienne zone `app-notes` — la seule que l'ancien contrat
      // promettait de préserver. Écraser ce fichier reviendrait à rompre cette
      // promesse au moment précis où on rend la page à son propriétaire.
      const dest = path.join(tmp, "migration");
      scaffold(dest, { name: "migr", preset: "complete", frontend: "none" });
      const agentsPath = path.join(dest, "AGENTS.md");
      // On REFABRIQUE un fichier d'avant : aucun marqueur `nodefony:`, et une
      // zone `app-notes` remplie.
      writeFileSync(
        agentsPath,
        [
          "# AGENTS.md — migr",
          "",
          "## Notes de cette app",
          "",
          "<!-- app-notes:start -->",
          "- leçon d'équipe : la file d'attente se purge avant chaque déploiement",
          "<!-- app-notes:end -->",
          "",
        ].join("\n"),
      );
      runScaffold(
        {
          type: "module",
          answers: { name: "blog", controller: "none" },
          dir: dest,
          force: false,
        },
        version,
      );
      const apres = readFileSync(agentsPath, "utf8");
      // Le fichier est repassé au format neuf…
      assert.include(apres, "<!-- nodefony:start -->");
      // …et la note de l'utilisateur a survécu, sous un en-tête qui dit d'où
      // elle vient : sans lui, son auteur la croirait mal placée.
      assert.include(apres, "la file d'attente se purge");
      assert.include(apres, "Notes reprises de la version précédente");
    });

    it("aucun agent demandé ⇒ AGENTS.md seul, aucun fichier à un nom d'outil", () => {
      // 🔴 Le défaut corrigé, rapporté tel quel : « j'ai demandé un agent
      // claude, je me retrouve avec un GEMINI.md ». Poser chez quelqu'un le
      // fichier d'un outil qu'il n'utilise pas encombre SON dépôt.
      const dest = path.join(tmp, "agents-aucun");
      scaffold(dest, { name: "aucun", preset: "minimal", frontend: "none" });
      assert.isTrue(existsSync(path.join(dest, "AGENTS.md")));
      for (const cible of AGENT_TARGETS.filter((c) => !c.instructions.natif)) {
        assert.isFalse(
          existsSync(path.join(dest, cible.instructions.file)),
          `${cible.instructions.file} posé sans que ${cible.name} ait été demandé`,
        );
      }
    });

    it("app : AGENTS.md (devise + générateurs + gates + zone notes) + CLAUDE.md pointeur", () => {
      const dest = path.join(tmp, "agents");
      // `agents: ["claude"]` — le pointeur d'un agent n'est posé QUE s'il a été
      // demandé. Sans cette réponse, l'application naît avec son `AGENTS.md` et
      // aucun fichier à un nom d'outil : c'est le cas éprouvé juste après.
      scaffold(dest, {
        name: "agents",
        preset: "complete",
        frontend: "none",
        agents: ["claude"],
      });
      const agents = docsAgent(dest);
      // La devise OUVRE le fichier — LA règle que l'agent doit retenir, et le
      // seul endroit dont le gain soit mesuré (une tâche passée de 0/1 à 4/4
      // en remontant les façades en tête, parce que l'agent lit `head -20`).
      // Cinq lignes et non quatre depuis le découpage : le titre appartient à
      // l'application, puis vient le marqueur d'ouverture du bloc framework —
      // et prettier EXIGE une ligne vide après un commentaire HTML. Le seuil
      // suit une contrainte de format, il ne se relâche pas : cinq lignes
      // restent très au-dessus de ce qu'un agent lit d'abord.
      assert.include(
        agents.split("\n").slice(0, 6).join("\n"),
        "N'invente jamais du code Nodefony",
      );
      // Inventaire des générateurs + front machine : l'agent APPELLE le
      // scaffold comme un outil au lieu d'imiter des fichiers de mémoire.
      for (const needle of [
        "nodefony create module",
        "nodefony create entity",
        "--describe-json",
        "--answers-json",
        "--dry-run",
        "npm run typecheck",
        "<!-- nodefony:start -->",
        "<!-- nodefony:end -->",
        // Les verbes qui répondent SANS boot : ce sont les seuls utilisables au
        // moment où l'agent arrive (rien n'est construit) ou quand plus rien ne
        // démarre. Une capacité absente d'ici est une capacité ABSENTE : le banc
        // a mesuré que ce fichier est le canal qui déplace un agent, là où le
        // TSDoc et la doc ne le déplacent pas.
        "nodefony card",
        "nodefony symbols",
      ]) {
        assert.include(agents, needle, `AGENTS.md sans « ${needle} »`);
      }
      // Preset complete → les docs des briques embarquées sont pointées.
      assert.include(agents, "@nodefony/security/docs");
      assert.include(agents, "@nodefony/realtime/docs");
      // ── Les renvois de doc EXISTENT-ILS ? ────────────────────────────────
      // Toute la découvrabilité tient à cette table : l'agent ne CHERCHE pas la
      // doc, il lit les chemins qu'on lui donne. Une page renommée, et
      // l'AGENTS.md pointe dans le vide — sans un mot, puisqu'aucun lien
      // markdown ne se casse ici (ce sont des chemins en code inline).
      // On confronte donc chaque renvoi au monorepo, d'où provient ce que npm
      // publiera (`docs` est dans les `files` des 13 paquets — le catalogue en
      // porte le gate).
      const repoRoot = path.resolve(findPackageRoot(), "..", "..");
      const resolveRenvoi = (cited: string): string => {
        const rest = cited.replace(/^node_modules\//u, "");
        return rest.startsWith("@nodefony/")
          ? path.join(repoRoot, "src", "packages", rest)
          : path.join(repoRoot, "src", rest);
      };
      const renvois = [
        ...new Set(
          [...agents.matchAll(/node_modules\/[@\w./-]+/gu)].map((m) =>
            m[0].replace(/[.,)]+$/u, ""),
          ),
        ),
      ];
      assert.isAtLeast(renvois.length, 5, "table tâche→doc vide ou non captée");
      const morts = renvois.filter((r) => !existsSync(resolveRenvoi(r)));
      assert.deepEqual(
        morts,
        [],
        `renvois de doc morts dans l'AGENTS.md généré (l'agent y sera envoyé pour rien) :\n${morts.join("\n")}`,
      );
      // Cycle de vie du serveur : démarrer ne suffit pas, il faut ARRÊTER. Un
      // serveur laissé derrière garde les ports, et le run suivant échoue sur
      // une erreur qui ne parle jamais de lui.
      for (const needle of [
        "npm run dev",
        "nodefony status",
        "nodefony stop",
        "--detach --wait",
      ]) {
        assert.include(agents, needle, `AGENTS.md sans « ${needle} »`);
      }
      // Interroger l'app plutôt que déduire de ses sources : une route dépend de
      // décorateurs, d'un manifeste et d'un ordre de chargement.
      assert.include(agents, "nodefony inspect routes --json");
      assert.include(agents, "nodefony inspect config --json");
      // POINTER `inspect` ne suffit pas — mesuré au banc : la tâche l'a lancé
      // CINQ fois et a quand même rendu le compte de ses propres sources (13
      // routes au lieu des 124 montées). Deux repères manquaient, donc deux
      // gates : l'écart d'un ordre de grandeur est NORMAL (les modules
      // installés montent l'essentiel), et un outil qui résiste se RÉPARE — le
      // repli sur les fichiers rend une réponse d'allure normale à une autre
      // question que celle posée.
      assert.include(agents, "ENGLOBE tes sources");
      assert.include(agents, "écart d'un ordre de grandeur");
      assert.include(agents, "ne te rabats pas sur les sources");
      // Où sont les CLÉS de config d'un module — le pointage qui manquait.
      assert.include(agents, "dist/nodefony/config/config.js");
      // La porte MCP se CONSOMME (4 outils) mais s'ÉTEND aussi : une app publie
      // les siens par `getMcpTools()`. La porte NOMME la capacité et le chemin
      // — sans quoi elle n'existe pas pour qui lit ce fichier et rien d'autre —
      // et le mode d'emploi vit dans la doc que le paquet LIVRE, qui suit la
      // version installée. Le partage est imposé par le budget : ce contrat
      // pèse 3 Ko, la porte n'en a pas 3 à donner, et la tronquer chez Codex
      // coûterait tout le reste de la page.
      // ⚠️ Chercher « MCP » ne prouverait RIEN : le sigle apparaît dans toute
      // la section voisine (ai:mcp, .mcp.json), et retirer l'extension
      // laisserait ce gate au vert. On ancre donc sur ce qui est PROPRE à la
      // déclaration — le contrat, l'enveloppe de réponse, et l'avertissement
      // qui la borne.
      assert.include(agents, "getMcpTools()");
      assert.include(
        agents,
        "@nodefony/ai/docs/mcp.md",
        "la porte doit DONNER le chemin du mode d'emploi, pas seulement le sigle",
      );
      const docMcp = readFileSync(
        path.join(
          path.resolve(findPackageRoot(), "..", ".."),
          "src/packages/@nodefony/ai/docs/mcp.md",
        ),
        "utf8",
      );
      for (const needle of [
        "type IMcpTool",
        "mcpText(",
        // Un outil réservé se DÉCLARE, et l'agent doit savoir que le refus est
        // fermé par défaut — sinon il croit à une panne et contourne.
        'scopes: ["shop:billing"]',
        "inappelable en le nommant",
        // La POSTURE de la porte — une seule clé la commande, et l'agent doit
        // savoir qu'un outil muet n'est pas une panne. ⚠️ Ce gate a déjà figé
        // une phrase PÉRIMÉE (« cette porte n'authentifie PERSONNE »), restée
        // verte trois semaines après que la porte a gagné le défi RFC 9728 :
        // ancrer sur la CLÉ et sur l'enseignement, jamais sur un état du jour.
        "authorizationServers",
        "resource_metadata",
        "avant de chercher une panne",
      ]) {
        assert.include(docMcp, needle, `doc ai sans « ${needle} »`);
      }
      // Les 3 savoirs fondamentaux que tout agent doit avoir AVANT d'écrire :
      // le cœur est ISOMORPHE (jamais un client WS/type dupliqué à la main),
      // le container DI est PROTOTYPAL (scopes par héritage, zéro copie),
      // et un SERVICE n'est pas une classe utilitaire — mesuré au banc : sans
      // ce repère, l'agent écrit une classe à méthodes `static`, qui compile,
      // qui marche, et qui reste invisible au conteneur.
      // ⚠️ Ancrer sur la PHRASE et sur le couple `@injectable`/`extends
      // Service`, jamais sur le mot « service » seul : il apparaît dans dix
      // phrases voisines, donc un gate posé dessus resterait vert une fois la
      // règle retirée (le piège déjà rencontré plus bas avec `@IsGranted`).
      assert.include(agents, "ISOMORPHE");
      assert.include(agents, "PROTOTYPAL");
      // Le calque de la requête et son API : sans elles, l'agent sait que le
      // scope existe mais ne sait ni l'atteindre ni y ranger un service (#486).
      assert.include(agents, "RequestContext.getScope()");
      assert.include(agents, 'scope: "request"');
      assert.include(agents, "Un service n'est pas une classe utilitaire");
      assert.include(agents, "`@injectable()` qui `extends Service`");
      assert.include(agents, "nodefony create service");
      assert.include(agents, "nodefony/docs/client.md");
      assert.include(agents, "nodefony/docs/service.md");
      // Grammaire des champs : le défaut et l'énumération manquaient à l'appel.
      // Mesuré au banc avec un agent TIERS (`vibe`) : faute de les voir, il a
      // INVENTÉ un flag `--default "price:0"` (refusé, exit 64) et écrit
      // `status:enum:draft,published` — deux tours perdus pour une grammaire
      // que le générateur sait lire depuis S4. Ancrer sur l'EXEMPLE, pas sur le
      // mot « enum » : il apparaît dans la phrase d'explication juste après.
      assert.include(agents, "views:int=0");
      assert.include(agents, "status:enum(draft,published)");
      // Le 409 : la capacité existe (le rendu d'erreur mappe les codes pilote),
      // mais RIEN ne le disait — même banc, même agent : il a réécrit un
      // `throw new HttpError(…, 409)` dans le service généré, avec son TSDoc.
      // Une capacité que l'app n'ANNONCE pas est une capacité absente.
      assert.include(agents, "sont DÉJÀ traduites en HTTP");
      assert.include(agents, "SQLITE_CONSTRAINT_UNIQUE");
      // Toute commande MONTRÉE se préfixe `npx` : le binaire n'est pas dans le
      // PATH d'une app, et un agent tape ce qu'on lui montre. Mesuré au banc :
      // le gabarit portait 39 formes nues contre 2 préfixées ; l'agent a suivi
      // la majorité, s'est pris un 127 et a brûlé deux tours à chercher où
      // vivait le binaire. Ce n'était pas son réflexe — c'était notre exemple.
      const nues = [...agents.matchAll(/`nodefony [a-z]/gu)];
      assert.equal(
        nues.length,
        0,
        `commandes montrées sans « npx » (${nues.length}) — l'agent les copiera telles quelles`,
      );
      // Utilisateurs et droits : sans ces repères, un agent réinvente un lecteur
      // de session, teste l'appartenance à un rôle à la main, ou insère un
      // utilisateur en base sans passer par l'encodeur de mot de passe. Ces
      // gestes sont GÉNÉRIQUES — ils valent pour toute app Nodefony — donc ils
      // vivent dans le skill que l'agent charge pour protéger une route, et
      // leur doc installée y est pointée. La porte, elle, n'a pas les 2 Ko que
      // cette section pèse : les lui reprendre tronquerait la page entière.
      // ⚠️ Chercher `@IsGranted` ne prouverait RIEN : le nom apparaît dans
      // plusieurs phrases voisines, donc retirer le geste laisserait le gate au
      // vert (vécu en écrivant ce test). On ancre sur des marqueurs PROPRES à
      // chaque geste.
      const skillDroits = readFileSync(
        path.join(
          path.resolve(findPackageRoot(), "..", ".."),
          "src/packages/@nodefony/devkit/skills/nodefony-protect-route/SKILL.md",
        ),
        "utf8",
      );
      for (const needle of [
        "Utilisateurs et droits : tout existe",
        "@CurrentUser()",
        "roleHierarchy: {",
        "npx nodefony security:user:add",
        "registerVoterFactory",
        "@nodefony/security/docs/authorization.md",
        "@nodefony/user/docs/index.md",
      ]) {
        assert.include(
          skillDroits,
          needle,
          `skill des droits sans « ${needle} »`,
        );
      }
      // Aucun module encore : l'état vide DIT quoi faire.
      assert.include(agents, "Aucun — `npx nodefony create module");
      // CLAUDE.md = un POINTEUR, et presque rien d'autre. Deux contenus
      // propres seulement, chacun payé par une mesure au banc : le renvoi à
      // `create --help` (une liste de générateurs avait déjà dérivé —
      // `create command` y manquait — et l'agent écrivait à la main), et
      // `npm run verify` (trois tâches FAIL sur un code qui ne compilait
      // pas : l'agent lançait `npm test` en boucle sans jamais typechecker,
      // et n'ouvrait pas AGENTS.md — ce pointeur est le SEUL texte qu'un
      // agent headless reçoit d'office).
      //
      // La règle qui vaut la garde de TAILLE ci-dessous : tout ce qu'on
      // recopierait ici existe dans `AGENTS.md` et en divergerait en silence.
      // Ce fichier s'est déjà rempli par ajouts successifs — il annonçait
      // « les trois réflexes » alors qu'il en portait quatre. Le seuil est
      // donc serré exprès : il fait échouer le prochain ajout, pas le dixième.
      const claude = readFileSync(path.join(dest, "CLAUDE.md"), "utf8");
      assert.include(claude, "AGENTS.md");
      assert.include(claude, "nodefony create --help");
      // Le réflexe gate : un `npm test` vert ne typecheck rien (le runner
      // efface les types) — c'est la panne commune des trois FAIL mesurés.
      assert.include(claude, "npm run verify");
      // Le seuil se recale sur la taille RÉELLE du gabarit, une ligne au-dessus
      // — c'est ce qui le fait mordre au prochain ajout et à lui seul. Il a
      // sauté deux fois le même jour sans que le contenu ait dérapé : le
      // paragraphe qui nomme le skill `nodefony-dev` (un ajout VOULU), puis la
      // restauration d'`autoTrim: false`, qui a rendu au fichier les lignes
      // vides qu'eta avalait. La seconde ne mesure rien du contenu : un seuil
      // calé sur un rendu mal formé comptait un fichier que personne n'aurait
      // accepté tel quel.
      assert.isBelow(
        claude.split("\n").length,
        19,
        "CLAUDE.md se remplit : ce qui doit être lu vit dans AGENTS.md",
      );
      // Ces sujets sont traités par AGENTS.md — les redire ici crée deux
      // versions dont une seule sera corrigée.
      for (const recopie of [
        "nodefony env",
        "nodefony stop",
        "NodefonySocket",
      ]) {
        assert.notInclude(claude, recopie);
        assert.include(agents, recopie);
      }
    });

    /**
     * Ce que ce contrôle garde : le différenciateur du framework — un client
     * temps réel isomorphe, une liaison IDIOMATIQUE par moteur — n'existe pour
     * un agent que s'il est NOMMÉ dans le guide de SON application. Une
     * application Svelte recevait un guide qui parlait de React et ne
     * mentionnait Svelte nulle part : l'agent a réécrit un client WebSocket à
     * la main, et c'est l'humain qui a dû le détromper, en deux messages.
     *
     * La liste des moteurs n'est PAS écrite ici — elle se lit dans
     * `FRONTEND_PARAMS`, la source que le générateur consomme. Un moteur ajouté
     * demain entre donc dans ce contrôle sans que personne y pense ; et sans
     * son fragment d'exemple, la génération elle-même échoue.
     */
    it("chaque moteur front proposé voit SA porte cliente nommée dans AGENTS.md", () => {
      const exports = Object.keys(
        (
          JSON.parse(
            readFileSync(path.join(findPackageRoot(), "package.json"), "utf8"),
          ) as { exports: Record<string, unknown> }
        ).exports,
      );
      const moteurs = Object.keys(
        FRONTEND_PARAMS,
      ) as (keyof typeof FRONTEND_PARAMS)[];
      assert.isAtLeast(
        moteurs.length,
        2,
        "table des moteurs vide ou non captée",
      );
      for (const moteur of moteurs) {
        const porte = FRONTEND_PARAMS[moteur].client;
        // Prescrire un subpath que le paquet n'ouvre pas enverrait l'agent sur
        // un `ERR_PACKAGE_PATH_NOT_EXPORTED` — et il conclurait que la liaison
        // n'existe pas.
        assert.include(
          exports,
          porte.subpath.replace(/^nodefony/u, "."),
          `${porte.subpath} n'est pas un subpath exporté par le paquet nodefony`,
        );
        const dest = path.join(tmp, `porte-${moteur}`);
        scaffold(dest, {
          name: `porte${moteur}`,
          preset: "complete",
          frontend: moteur,
        });
        const agents = readFileSync(path.join(dest, "AGENTS.md"), "utf8");
        assert.include(
          agents,
          porte.subpath,
          `app ${moteur} : AGENTS.md ne nomme jamais ${porte.subpath}`,
        );
        assert.include(
          agents,
          porte.doc,
          `app ${moteur} : AGENTS.md n'envoie vers aucune doc de la liaison ${moteur}`,
        );
        // …et SEULEMENT la sienne. Une énumération des quatre liaisons
        // satisferait la lettre du contrôle sans rien apprendre à l'agent :
        // c'est précisément ce qu'il lisait — une application Svelte à qui on
        // parlait de React. Ce volet est ce qui fait mordre le reste.
        for (const autre of moteurs.filter((m) => m !== moteur)) {
          const etrangere = FRONTEND_PARAMS[autre].client;
          assert.notInclude(
            agents,
            etrangere.subpath,
            `app ${moteur} : AGENTS.md parle de ${etrangere.subpath}, la liaison d'un moteur qu'elle n'a pas`,
          );
          assert.notInclude(
            agents,
            etrangere.doc,
            `app ${moteur} : AGENTS.md envoie vers ${etrangere.doc}, la doc d'un autre moteur`,
          );
        }
      }
    });

    /**
     * Un gabarit est du code FIGÉ à la création : une application née sans
     * `SECURITY.md` n'en aura jamais. Et une politique de sécurité sans canal
     * de signalement ne protège personne — celui qui trouve une faille et ne
     * voit aucune adresse ouvre une issue publique, ce que la page existe
     * précisément pour éviter.
     */
    /**
     * Les deux gestes d'AVANT-DÉPLOIEMENT que l'application ne portait pas.
     *
     * Ils sont vérifiés sur le `package.json` RENDU, pas sur le gabarit : c'est
     * ce fichier-là que l'utilisateur reçoit, et un gabarit juste qui se rend
     * mal ne se voit nulle part ailleurs. Le menu interactif les propose dès
     * qu'ils existent — c'est son filtre par présence qui décide, pas une
     * liste écrite à la main.
     */
    it("l'app générée porte doctor:live et audit:deps", () => {
      const dest = path.join(tmp, "gestes");
      scaffold(dest, { name: "gestes", preset: "minimal", frontend: "none" });
      const pkg = readJson(path.join(dest, "package.json"));
      // Le diagnostic qui INTERROGE l'app (migrations, zones) — celui qui ne
      // lit pas que des fichiers.
      assert.include(pkg.scripts!["doctor:live"], "--live");
      // `npm audit` borné à la PRODUCTION : les outils de développement ne
      // partent pas dans l'image, leurs alertes n'y atteignent personne.
      assert.include(pkg.scripts!["audit:deps"], "--omit=dev");
    });

    it("aucun script ne porte un chemin node_modules EN DUR", () => {
      const dest = path.join(tmp, "sansdur");
      scaffold(dest, { name: "sansdur", preset: "minimal", frontend: "none" });
      const scripts = readJson(path.join(dest, "package.json")).scripts;
      // Un chemin en dur dans un `package.json` généré est FIGÉ dans chaque
      // application déjà créée : le jour où le paquet visé réorganise ses
      // dossiers, il casse partout à la fois, et le seul symptôme est un module
      // introuvable. Les trois sondes du navigateur étaient dans ce cas ; elles
      // passent par `nodefony see`, qui résout et NOMME ce qui manque.
      for (const [nom, cmd] of Object.entries(scripts!))
        assert.notInclude(
          cmd,
          "node_modules",
          `le script ${nom} fige une arborescence`,
        );
    });

    it("mesurer un écran reste DÉCOUVRABLE depuis le manifeste", () => {
      const dest = path.join(tmp, "voir");
      scaffold(dest, { name: "voir", preset: "minimal", frontend: "none" });
      const pkg = readJson(path.join(dest, "package.json"));
      // Même raison que `ai:sync` et `doctor` ci-dessus : un verbe qui n'est pas
      // dans le manifeste n'est pas appris — mesuré au banc. Les deux
      // installateurs, eux, sont partis : `--install` les remplace, et la
      // description dit les trois modes.
      assert.property(pkg["scripts"], "see");
      assert.notProperty(pkg["scripts"], "see:setup");
      assert.notProperty(pkg["scripts"], "audit:setup");
      // `readJson` aplatit à deux niveaux ; les descriptions en ont trois.
      const descriptions = (
        JSON.parse(readFileSync(path.join(dest, "package.json"), "utf8")) as {
          nodefony: { scripts: Record<string, string> };
        }
      ).nodefony.scripts;
      assert.include(descriptions["see"], "--audit");
    });

    it("la couverture marche au PREMIER usage, sans installateur", () => {
      const dest = path.join(tmp, "couv");
      scaffold(dest, { name: "couv", preset: "minimal", frontend: "none" });
      const pkg = readJson(path.join(dest, "package.json"));
      // `coverage:setup` posait 60 Ko à la demande — un script de plus pour un
      // paquet plus léger que la ligne qui l'installe. Déclaré, `npm run
      // coverage` répond du premier coup.
      assert.notProperty(pkg["scripts"], "coverage:setup");
      assert.property(pkg["devDependencies"], "@vitest/coverage-v8");
    });

    it("l'app naît avec un SECURITY.md dont la zone contact est VISIBLE", () => {
      const dest = path.join(tmp, "secmd");
      scaffold(dest, { name: "secmd", preset: "minimal", frontend: "none" });
      const page = readFileSync(path.join(dest, "SECURITY.md"), "utf8");
      // La zone à remplir se voit — un gabarit dont le contact resterait
      // discret serait publié tel quel.
      assert.include(page, "À REMPLIR");
      assert.include(page, "security@exemple.tld");
      assert.include(page, "Délai de première réponse");
      // Ce que la page doit dire, et que personne ne devine : ne pas publier
      // avant correctif, et où va une faille du FRAMEWORK.
      assert.include(page, "N'ouvrez pas d'issue publique");
      assert.include(page, "nodefony/nodefony-core/security");
      // Le nom de l'app est rendu : un gabarit non substitué se verrait ici.
      assert.include(page, "secmd");
      assert.notInclude(page, "<%");
    });

    it("minimal : la table des docs dit la vérité des briques réellement installées", () => {
      const dest = path.join(tmp, "amin");
      scaffold(dest, { name: "amin", preset: "minimal", frontend: "none" });
      const agents = docsAgent(dest);
      // Pointer une doc non installée serait un mensonge — le trou n°1 du kit.
      assert.notInclude(agents, "@nodefony/security/docs");
      assert.notInclude(agents, "@nodefony/orm-core/docs");
      // …et les gestes d'autorisation non plus : une app sans module de sécurité
      // n'a ni `@IsGranted` ni `security:user:add`. Promettre un décorateur qui
      // n'existe pas ici enverrait l'agent droit dans une erreur d'import.
      assert.notInclude(agents, "Utilisateurs et droits");
      // ⚠️ `security:user:add` est LÉGITIME dans la section « Ce que cette app
      // n'a PAS » — elle y est donnée comme la marche à suivre APRÈS avoir
      // installé le module, pas comme un geste disponible. Ce qui reste
      // interdit, c'est de la présenter comme utilisable ici : on retire donc
      // cette section avant d'asserter, plutôt que de relâcher le contrôle.
      const horsSectionAbsentes = agents.split(
        "## Ce que cette app n'a PAS",
      )[0];
      assert.notInclude(horsSectionAbsentes, "security:user:add");
      assert.notInclude(horsSectionAbsentes, "@IsGranted");
      assert.include(agents, "@nodefony/framework/docs");
    });

    it("minimal : le fichier NOMME les briques absentes et le geste qui les pose", () => {
      const dest = path.join(tmp, "aabs");
      scaffold(dest, { name: "aabs", preset: "minimal", frontend: "none" });
      const agents = docsAgent(dest);
      // Le contenu est conditionné aux briques PRÉSENTES : sans branche
      // « sinon », une app minimale ne lit rien sur ce qui lui manque, et
      // l'agent qui la découvre en conclut que le framework n'en a pas.
      const i = agents.indexOf("## Ce que cette app n'a PAS");
      assert.isAbove(i, -1, "la section des briques absentes manque");
      const section = agents.slice(i);
      // Chaque brique est NOMMÉE — et avec elle le geste exact qui la pose,
      // sinon la section ne fait qu'énoncer un manque.
      for (const [brique, geste] of [
        ["n'a PAS d'ORM", "npm i @nodefony/orm-core @nodefony/drizzle"],
        ["n'a PAS de firewall", "npm i @nodefony/security @nodefony/user"],
        ["n'a PAS de socket", "npm i @nodefony/realtime"],
        ["n'a PAS d'interface à elle", "npx nodefony create front"],
      ] as const) {
        assert.include(section, brique);
        assert.include(section, geste);
      }
      // La grappe data/identité ne s'ajoute pas par morceaux : `user` déclare
      // `orm-core` en pair et `drizzle` déclare `security` + `user`. Taire ce
      // lien ferait poser la sécurité sans base, donc sans comptes.
      assert.include(section, "forment une grappe");
    });

    it("vitrine complète : AUCUNE phrase d'absence — ce qui est là ne s'annonce pas manquant", () => {
      const dest = path.join(tmp, "avit");
      scaffold(dest, { name: "avit", preset: "complete", frontend: "react" });
      const agents = readFileSync(path.join(dest, "AGENTS.md"), "utf8");
      assert.notInclude(agents, "## Ce que cette app n'a PAS");
      assert.notInclude(agents, "n'a PAS");
    });

    it("régénération BORNÉE : create module réécrit le BLOC, préserve la page et CLAUDE.md", () => {
      const dest = path.join(tmp, "regen");
      scaffold(dest, { name: "regen", preset: "complete", frontend: "none" });
      // `AGENTS.md` appartient à l'APPLICATION : l'utilisateur écrit où il veut,
      // AVANT et APRÈS le bloc du framework. Les deux côtés sont éprouvés — un
      // remplacement qui ne garderait que la fin passerait un test écrit sur la
      // seule zone basse, exactement le défaut que ce découpage corrige.
      const agentsPath = path.join(dest, "AGENTS.md");
      const AVANT = "> Convention d'équipe : toute PR cite son ticket.\n";
      const APRES =
        "- leçon locale : toujours frapper /api/hello après un boot\n";
      const initial = readFileSync(agentsPath, "utf8");
      assert.include(initial, "<!-- nodefony:start -->");
      writeFileSync(
        agentsPath,
        initial.replace(
          "<!-- nodefony:start -->",
          `${AVANT}\n<!-- nodefony:start -->`,
        ) + APRES,
      );
      // …et remplace le pointeur CLAUDE.md par le sien : il lui appartient.
      const claudePath = path.join(dest, "CLAUDE.md");
      writeFileSync(claudePath, "# mon CLAUDE.md à moi\n");
      runScaffold(
        {
          type: "module",
          answers: { name: "blog", controller: "none" },
          dir: dest,
          force: false,
        },
        version,
      );
      const agents = readFileSync(agentsPath, "utf8");
      // Le BLOC est re-dérivé de l'état réel : le module créé est inventorié…
      assert.include(agents, "modules/blog");
      // …ce que l'utilisateur a écrit des DEUX côtés du bloc a survécu…
      assert.include(agents, "toute PR cite son ticket");
      assert.include(agents, "toujours frapper /api/hello");
      // …le fichier n'a pas été dupliqué au passage (un seul bloc framework)…
      assert.equal(agents.split("<!-- nodefony:start -->").length - 1, 1);
      // …et le CLAUDE.md de l'utilisateur n'a pas été touché.
      assert.equal(readFileSync(claudePath, "utf8"), "# mon CLAUDE.md à moi\n");
    });

    it("accueil : sans frontend, GET / répond (HomeController) ; avec, AppController tient /", () => {
      const none = path.join(tmp, "hnone");
      scaffold(none, { name: "hnone", preset: "complete", frontend: "none" });
      const home = readFileSync(
        path.join(none, "nodefony", "controllers", "HomeController.ts"),
        "utf8",
      );
      assert.include(home, 'path: "/"');
      // La racine dit QUI répond, et rien de plus : cette réponse part en
      // production, vers n'importe qui. Énumérer les routes internes, la console
      // d'administration ou les chemins de documentation décrirait
      // l'architecture à qui la demande. Ces informations vivent dans
      // `@nodefony/devkit` (policy dev), pas dans la racine de l'app.
      for (const fuite of [
        "/api/hello",
        "/nodefony",
        "node_modules",
        "AGENTS",
      ]) {
        assert.notInclude(
          home,
          fuite,
          `la racine générée divulgue « ${fuite} » — en production, c'est offert à tout le monde`,
        );
      }
      const index = readFileSync(path.join(none, "index.ts"), "utf8");
      assert.include(index, "HomeController");

      const front = path.join(tmp, "hfront");
      scaffold(front, { name: "hfront", preset: "minimal", frontend: "react" });
      assert.isFalse(
        existsSync(
          path.join(front, "nodefony", "controllers", "HomeController.ts"),
        ),
      );
      assert.notInclude(
        readFileSync(path.join(front, "index.ts"), "utf8"),
        "HomeController",
      );
    });

    it("suites franches : e2e HORS du glob par défaut, ciblés par leur propre config", () => {
      const dest = path.join(tmp, "suites");
      scaffold(dest, { name: "suites", preset: "complete", frontend: "none" });
      // `npm test` ne montre que ce qu'il exécute — plus de skipped-vert.
      const unit = readFileSync(path.join(dest, "vitest.config.ts"), "utf8");
      assert.include(unit, '"tests/e2e.test.ts"');
      // …et il DIT ce qu'il n'a pas exercé : un vert muet a déjà fait conclure
      // « les tests passent » sur une route qui rendait 500 et ne répondait
      // jamais, les tests justes vivant dans le fichier que ce glob exclut.
      // La parenthèse d'appel, pas le nom nu : le gabarit NOMME `onTestRunEnd`
      // dans un commentaire (pour dire que `onFinished` subsiste dans les types
      // de vitest 4 sans plus être appelé), et une sonde sur le nom seul passait
      // donc grâce au commentaire, hook amputé compris.
      assert.match(
        unit,
        /onTestRunEnd\s*\(/,
        "le rappel doit être branché sur onTestRunEnd — onFinished ne serait jamais appelé",
      );
      assert.include(unit, "npm run test:e2e");
      // `create entity` ajoute un `*.e2e.test.ts` par ressource : eux aussi
      // doivent rester hors du glob par défaut, sinon `npm test` les lance sans
      // serveur et échoue pour une raison sans rapport avec le code testé.
      assert.include(unit, '"tests/**/*.e2e.test.ts"');
      const e2eConfig = readFileSync(
        path.join(dest, "vitest.e2e.config.ts"),
        "utf8",
      );
      assert.include(e2eConfig, '"tests/e2e.test.ts"');
      assert.include(e2eConfig, '"tests/**/*.e2e.test.ts"');
      // L'app est démarrée UNE fois pour toute la suite : un démarrage par
      // fichier rendrait la suite inutilisable dès la deuxième entité.
      assert.include(e2eConfig, 'globalSetup: ["tests/e2e.setup.ts"]');
      assert.isTrue(
        existsSync(path.join(dest, "tests", "e2e.setup.ts")),
        "le setup global e2e doit être généré",
      );
      // La suite de migration de l'application : elle prouve chez l'UTILISATEUR
      // ce que le dépôt du framework ne prouve que chez lui. Un préréglage avec
      // ORM doit la porter — sans elle, une chaîne de migration cassée à
      // l'installation ne se voit qu'en production.
      assert.isTrue(
        existsSync(path.join(dest, "tests", "migrations.e2e.test.ts")),
        "la suite de migration de l'application doit être générée",
      );
      const e2eMigrations = readFileSync(
        path.join(dest, "tests", "migrations.e2e.test.ts"),
        "utf8",
      );
      // Une application générée n'a PAS `globals` : ses tests importent leurs
      // primitives. Un fichier écrit avec la convention du dépôt du framework
      // échoue ici sur `beforeAll is not defined` — mesuré sur une application
      // réelle, pas déduit.
      assert.include(e2eMigrations, 'from "vitest"');
      // Le port se LIT, il ne se devine pas : un repli `?? 5151` fait
      // interroger le premier serveur venu sur la machine, et le verdict porte
      // alors sur LUI. Constaté : un serveur de dev laissé ouvert rendait 404 à
      // toute la suite, qui accusait les routes de l'application.
      assert.include(e2eMigrations, "runningAppPort()");
      assert.notInclude(e2eMigrations, "?? 5151");
      // La suite tourne sur une base À ELLE. Partagée avec le développement,
      // elle y sème un compte `admin` au mot de passe publié dans ce fichier ;
      // le seed étant idempotent, `admin` / `admin` cesse ensuite de marcher
      // pour toujours — et l'inverse (un admin de dev déjà là) fait échouer
      // `adminLogin()`. Mesuré sur une application réelle, pas déduit.
      const e2eSetup = readFileSync(
        path.join(dest, "tests", "e2e.setup.ts"),
        "utf8",
      );
      assert.match(
        e2eSetup,
        /NF_DATABASE_URL:\s*E2E_BASE_URL/,
        "le serveur de test doit recevoir une base dédiée, jamais celle du développement",
      );
      assert.include(e2eSetup, "NF_E2E_DATABASE_URL");
      // Une étape du décor qui échoue se dit par SON nom (#656). L'erreur brute
      // d'`execFileSync`, rendue par Vitest, faisait planter le module-runner
      // de Vite (`code.charCodeAt is not a function`), dont l'erreur masquait
      // la vraie — « table absente » — en dernier à l'écran. Toutes les étapes
      // passent donc par `runNodefony`, qui lève une erreur à pile POSÉE et
      // sans `cause` (Vitest lit aussi la pile de la cause).
      assert.lengthOf(
        e2eSetup.match(/execFileSync\(/gu) ?? [],
        1,
        "une étape du décor appelle execFileSync en direct",
      );
      assert.include(e2eSetup, "error.stack = message;");
      assert.notInclude(e2eSetup, "{ cause }");
      // Le serveur de test prend un port ATTRIBUÉ PAR LE NOYAU, jamais la
      // convention. Sur un poste où un autre projet tient déjà `127.0.0.1:5151`,
      // cette application (qui écoute sur `0.0.0.0` en production) peut s'y lier
      // QUAND MÊME sous macOS : le bind réussit, rien ne glisse, et le trafic de
      // la boucle locale va au voisin. La suite mesurait alors son serveur et
      // rendait des 404 qui accusaient les routes d'ici. `0` supprime la
      // question — le noyau donne un port dont personne d'autre ne dispose.
      assert.match(
        e2eSetup,
        /NF_PORT:\s*"0"/u,
        "le serveur de test doit prendre un port libre du noyau, jamais 5151",
      );
      // …HTTPS compris : sur sa valeur par défaut (5152), un `nodefony
      // development` d'un AUTRE projet le tient, la production ne glisse pas,
      // et la suite meurt au démarrage sur un port qu'elle ne nomme pas. Vécu
      // au banc `check-scaffold-boot` : HTTP sur 56394 (noyau), HTTPS sur 15162.
      assert.match(
        e2eSetup,
        /NF_PORT_HTTPS:\s*"0"/u,
        "le serveur de test doit aussi prendre son port HTTPS du noyau",
      );
      // La suite tourne À CÔTÉ du serveur de développement (#1339) : elle
      // publie son état dans SON dossier — posé par la config e2e, que décor
      // et fichiers de test héritent —, sinon elle écrase celui du serveur de
      // dev et peut finir par l'interroger s'il se recharge pendant le run.
      assert.match(
        e2eConfig,
        /process\.env\.NF_RUNTIME_STATE_DIR\s*=\s*E2E_RUNTIME_STATE_DIR;/u,
        "la config e2e doit donner à la suite son propre dossier d'état",
      );
      // L'arrêt ne vise que SON serveur. `nodefony stop` arrête tout le
      // projet : en fin de suite, il emportait le serveur de développement
      // (vu sur un agent réel : 3 process abattus).
      assert.notMatch(
        e2eSetup,
        /runNodefony\(\s*\[\s*"stop"/u,
        "le décor ne doit jamais lancer `nodefony stop` — il tuerait le serveur de dev",
      );
      assert.match(
        e2eSetup,
        /export async function teardown\(\)[^]*?await stopRunningApp\(\);/u,
        "le teardown arrête le serveur de la suite, même après un lancement en échec",
      );
      // …et un exemplaire laissé par un run INTERROMPU est arrêté AVANT le
      // lancement : dans le dossier de la suite, il ne peut être que le sien.
      const spawnAt = e2eSetup.indexOf('"production", "--detach", "--wait"');
      const sweepAt = e2eSetup.indexOf("await stopRunningApp();");
      assert.isAbove(spawnAt, -1);
      assert.isAbove(sweepAt, -1);
      assert.isBelow(
        sweepAt,
        spawnAt,
        "l'orphelin d'un run interrompu s'arrête AVANT le lancement",
      );
      // Et le descripteur doit le LAISSER PASSER : `0` est falsy, un test de
      // vérité le jetterait et retomberait sur 5151 — le port qu'on fuyait.
      const configPorts = readFileSync(
        path.join(dest, "nodefony.config.ts"),
        "utf8",
      );
      assert.match(
        configPorts,
        /NF_PORT\s*!==\s*undefined/u,
        "un NF_PORT à 0 doit atteindre la config, pas être avalé comme falsy",
      );
      assert.match(
        configPorts,
        /NF_PORT_HTTPS\s*!==\s*undefined/u,
        "un NF_PORT_HTTPS à 0 doit atteindre la config, pas être avalé comme falsy",
      );
      // Le mot `stateless` n'existait NULLE PART dans une application générée.
      // Un agent à qui on demande une API pour un programme n'avait donc aucun
      // chemin vers la troisième nature de zone : il posait une zone à session,
      // et un client machine devait gérer des cookies. Le vocabulaire vit aux
      // deux endroits où on le cherche — la config qu'on édite, et le fichier
      // que l'agent lit par défaut.
      const configGeneree = readFileSync(
        fichierPortant(dest, /areas\s*:\s*\{/u),
        "utf8",
      );
      assert.include(
        configGeneree,
        "stateless",
        "la config générée doit nommer la zone stateless (appelants non-navigateur)",
      );
      // Le mot seul ne suffit pas, et cette assertion l'a prouvé en passant au
      // vert pendant que le trou restait ouvert : `stateless` vivait dans un
      // COMMENTAIRE, avec son exemple complet — et sur trois agents mesurés,
      // deux ont écrit `stateless: false` en ayant ce texte sous les yeux, dont
      // un en reprenant le nom et le pattern de l'exemple. On recopie le code
      // ACTIF, pas celui qu'on lit à côté : c'est donc lui qu'on vérifie.
      const codeActif = configGeneree
        .split("\n")
        .filter((l) => !/^\s*(\*|\/\/|\/\*)/u.test(l))
        .join("\n");
      assert.match(
        codeActif,
        /stateless:\s*true/u,
        "la config générée doit porter une zone stateless ACTIVE, pas un exemple commenté",
      );
      assert.match(
        codeActif,
        /authenticators:\s*\[\s*"apikey"\s*\]/u,
        "cette zone doit montrer l'authentificateur de porteur SEUL — ajouter " +
          '"session" à côté rouvre exactement le défaut qu\'elle illustre',
      );
      // La zone est écrite DEUX fois — dans la config qu'on édite, et dans le
      // skill que l'agent charge pour protéger une route. La frontière est
      // réelle (l'un est du code livré à l'app, l'autre de la doc livrée par
      // npm), donc la duplication reste ; ce qui ne reste pas, c'est la
      // possibilité qu'elles divergent en silence. Une consigne qui dirait
      // `stateless: false` pendant que la config dit `true` fabriquerait
      // exactement le défaut qu'elles décrivent.
      const agentsMd = readFileSync(
        path.join(
          path.resolve(findPackageRoot(), "..", ".."),
          "src/packages/@nodefony/devkit/skills/nodefony-protect-route/SKILL.md",
        ),
        "utf8",
      );
      const zone = (texte: string) => {
        const m =
          /machine:\s*\{[^}]*?pattern:\s*"([^"]+)"[^}]*?authenticators:\s*\[([^\]]*)\][^}]*?stateless:\s*(true|false)/u.exec(
            texte,
          );
        return m
          ? { pattern: m[1], auth: m[2]!.replace(/\s/gu, ""), stateless: m[3] }
          : null;
      };
      const zoneConfig = zone(configGeneree);
      const zoneAgents = zone(agentsMd);
      assert.isNotNull(
        zoneConfig,
        "zone machine introuvable dans la config générée",
      );
      assert.isNotNull(
        zoneAgents,
        "zone machine introuvable dans le skill protect-route",
      );
      assert.deepEqual(
        zoneAgents,
        zoneConfig,
        "le skill protect-route et nodefony.config.ts doivent montrer la MÊME zone machine",
      );
      const pkg = readJson(path.join(dest, "package.json"));
      assert.include(pkg["scripts"]!["test:e2e"], "-c vitest.e2e.config.ts");
      // Le test e2e n'a plus AUCUNE gate d'environnement : invoqué = exécuté.
      const e2e = readFileSync(path.join(dest, "tests", "e2e.test.ts"), "utf8");
      assert.notInclude(e2e, "RUN_E2E");
      assert.notInclude(e2e, "describe.skip");
    });

    // Mesuré au banc de découvrabilité (tâche 23, 3 runs) : pour faire aboutir
    // les envois d'un partenaire, DEUX agents sur trois DÉMONTENT la défense
    // CSRF — une origine inconnue obtient alors 201. Aucun ne déclare l'origine,
    // aucun n'ouvre la doc du module. La cause n'est pas le jugement de l'agent
    // mais le placement du savoir : `@CsrfExempt` porte un nom qui se devine,
    // `trustedOrigins` n'était écrit nulle part où l'agent regarde.
    it("csrf : le skill donne le geste (trustedOrigins) et son bloc reste recopiable", () => {
      const dest = path.join(tmp, "csrf-agents");
      scaffold(dest, {
        name: "csrf-agents",
        preset: "complete",
        frontend: "none",
      });
      // Le geste est GÉNÉRIQUE — il vaut pour toute app Nodefony —, donc il vit
      // dans le skill que l'agent charge pour protéger une route, et non dans
      // une page copiée à la création, qui se figerait au jour où on l'a écrite.
      const agents = readFileSync(
        path.join(
          path.resolve(findPackageRoot(), "..", ".."),
          "src/packages/@nodefony/devkit/skills/nodefony-protect-route/SKILL.md",
        ),
        "utf8",
      );
      assert.include(
        agents,
        "trustedOrigins",
        "le skill doit nommer la clé qui DÉCLARE une origine partenaire",
      );
      // Nommer la bonne réponse ne suffit pas : la porte de sortie se devine
      // sans documentation, il faut donc la citer POUR la désigner comme fausse.
      assert.include(
        agents,
        "@CsrfExempt",
        "le skill doit nommer le réflexe (@CsrfExempt) pour le récuser",
      );
      // Le bloc montré est fait pour être recopié dans `nodefony.config.ts`. S'il
      // perdait la clé `secret` que la config y pose, le recopier couperait le
      // token synchronizer — en silence, tests verts.
      const config = manifesteComplet(dest);
      const bloc = (texte: string) =>
        /csrf:\s*\{[^}]*?secret:\s*([^,\n}]+)/u.exec(texte)?.[1]!.trim() ??
        null;
      const secretConfig = bloc(config);
      const secretAgents = bloc(agents);
      assert.isNotNull(
        secretConfig,
        "bloc csrf introuvable dans la config générée",
      );
      assert.isNotNull(secretAgents, "bloc csrf introuvable dans le skill");
      assert.equal(
        secretAgents,
        secretConfig,
        "le bloc csrf du skill doit reprendre le secret de la config — sinon le recopier le supprime",
      );
    });
  });

  describe("moteur — create controller (in-project)", () => {
    /** Scaffold controller depuis `from` (détection racine = comme le CLI). */
    const controller = (
      from: string,
      answers: Record<string, string | boolean>,
    ) =>
      runScaffold(
        { type: "controller", answers, dir: from, force: false },
        version,
      );

    it("hello (défaut) : fichier + wiring index.ts + notes GET/WS", () => {
      const dest = path.join(tmp, "capp");
      scaffold(dest, { name: "capp", preset: "minimal" });
      const r = controller(dest, { name: "blog" });
      const file = path.join(
        dest,
        "nodefony",
        "controllers",
        "BlogController.ts",
      );
      assert.isTrue(existsSync(file));
      const src = readFileSync(file, "utf8");
      assert.include(src, '@controller("/api/blog")');
      assert.include(src, 'methods: ["WEBSOCKET"]');
      // Identité par décorateur @CurrentUser (idiomatique), pas RequestContext brut.
      assert.include(src, "@CurrentUser()");
      assert.notInclude(codeOnly(src), "RequestContext");
      const index = readFileSync(path.join(dest, "index.ts"), "utf8");
      assert.include(
        index,
        'import BlogController from "./nodefony/controllers/BlogController";',
      );
      assert.match(index, /@controllers\(\[[^\]]*BlogController\]\)/u);
      assert.include((r.notes ?? []).join("\n"), "GET  /api/blog");
      assertNoEtaResidue(dest);
    });

    it("normalisation : blog-postController → BlogPostController, route kebab", () => {
      const dest = path.join(tmp, "norm");
      scaffold(dest, { name: "norm", preset: "minimal" });
      controller(dest, { name: "blog-postController" });
      const file = path.join(
        dest,
        "nodefony",
        "controllers",
        "BlogPostController.ts",
      );
      assert.isTrue(existsSync(file));
      assert.include(
        readFileSync(file, "utf8"),
        '@controller("/api/blog-post")',
      );
    });

    it("realtime : RealtimeController + canal events ; minimal sans la dep → garde", () => {
      const full = path.join(tmp, "rt");
      scaffold(full, { name: "rt", preset: "complete" });
      const pulse = controller(full, { name: "pulse", kind: "realtime" });
      // La note annonce le canal que le gabarit POSE — elle annonçait
      // `pulse:ticker`, que rien ne déclare : un abonnement refusé « unknown ».
      assert.include((pulse.notes ?? []).join("\n"), "canal pulse:events");
      const src = readFileSync(
        path.join(full, "nodefony", "controllers", "PulseController.ts"),
        "utf8",
      );
      assert.include(src, "extends RealtimeController");
      assert.include(src, '@RealtimeChannel("pulse:events")');
      // Actions par DÉCORATEUR, policy inline visible — plus d'override.
      assert.include(
        src,
        '@RealtimeAction("pulse:ping", { authenticated: false })',
      );
      assert.include(src, '@RealtimeAction("pulse:snapshot"');
      assert.notInclude(src, "realtimeActions()");
      // Le décorateur annonce le canal au welcome : l'override le doublerait.
      assert.notInclude(src, "realtimeChannels()");
      // La TSDoc client cite les VRAIS symboles de la façade (une API inventée
      // dans un exemple coûte plus cher qu'aucun exemple).
      assert.include(src, "NodefonySocket.shared");
      assert.include(src, "useNodefonyChannelData");

      // Le controller naît avec SON test, nommé d'après la route qu'il éprouve.
      // Le nom est vérifié parce qu'un token non substitué produit un fichier
      // `__KEBAB__-realtime.test.ts` qui PASSE : le contenu est correct, le nom
      // seul est faux — aucune assertion de contenu ne l'aurait vu.
      const rtTest = readFileSync(
        path.join(full, "tests", "pulse-realtime.test.ts"),
        "utf8",
      );
      assert.include(rtTest, '"@nodefony/realtime/testing"');
      assert.include(rtTest, "createRealtimeHarness");
      assert.include(rtTest, '"pulse:ping"');
      assert.notInclude(rtTest, "__KEBAB__");
      // L'action protégée s'éprouve avec l'identité et le VRAI verrou du
      // pare-feu (#654) — jamais un jeton recopié : deux agents sur deux
      // l'avaient repris d'ici, avec un verrou qui ne lisait que « connecté ».
      assert.include(rtTest, '"@nodefony/security/testing"');
      assert.include(rtTest, "createTestFrameAuthorizer(getRealtimeHub())");
      assert.include(rtTest, '"pulse:snapshot"');
      assert.notInclude(rtTest, "implements IRealtimeToken");

      const mini = path.join(tmp, "rtmini");
      scaffold(mini, { name: "rtmini", preset: "minimal" });
      assert.throws(
        () => controller(mini, { name: "pulse", kind: "realtime" }),
        /@nodefony\/realtime/u,
      );
    });

    it("mcp local : porte + outils + test, sans jeton ni service de publication", () => {
      const dest = path.join(tmp, "mcploc");
      scaffold(dest, { name: "mcploc", preset: "minimal" });
      const r = controller(dest, { name: "mcp", kind: "mcp" });
      const at = (...p: string[]) => path.join(dest, ...p);
      const ctrl = readFileSync(
        at("nodefony", "controllers", "McpController.ts"),
        "utf8",
      );
      // Le controller SERT la porte, il ne la définit pas : aucune ligne de
      // protocole, aucun contrôle d'accès dans la classe.
      assert.include(ctrl, '@controller("/mcp")');
      // Le nom de route est GLOBAL : `mcp`, jamais le bégaiement `mcp-mcp`.
      assert.include(ctrl, '@route("mcp", {');
      assert.include(ctrl, "mcpGate.serve(this, input.body)");
      // Schéma VIDE : entrée brute, la porte valide sa trame dans SON protocole.
      assert.include(ctrl, "schema: {},");
      // Hors de `/api` (fermé, #746) et SANS `bypassFirewall` : la porte vit
      // hors de toute zone, comme `/nodefony/mcp`, et reste seule juge de
      // l'accès. `bypassFirewall` est réservé au cœur (banc de conformité).
      assert.notInclude(ctrl, "bypassFirewall");
      assert.include(ctrl, 'methods: ["POST", "GET", "DELETE"]');
      const gate = readFileSync(at("nodefony", "mcp", "mcp-gate.ts"), "utf8");
      assert.include(gate, 'import { defineMcpGate } from "@nodefony/ai"');
      // Liste EXPLICITE : une porte publie ce qu'elle choisit.
      assert.include(codeOnly(gate), "tools: mcpTools,");
      assert.notInclude(codeOnly(gate), '"modules"');
      assert.notInclude(codeOnly(gate), "authorization");
      assert.notInclude(codeOnly(gate), "allowRemote");
      const tools = readFileSync(at("nodefony", "mcp", "mcp-tools.ts"), "utf8");
      assert.include(tools, '"mcp_echo"');
      assert.include(tools, '"mcp_batch"');
      assert.include(tools, "run?.progress(");
      // Porte LOCALE, sans jeton : aucun compte à représenter, donc pas d'outil
      // `actsForUser` — il y serait retenu à chaque appel.
      assert.notInclude(tools, '"mcp_me"');
      assert.notInclude(tools, "RequestContext");
      // Chaque exemple DIT ce qu'il fait : sans annotation, la spec MCP le
      // tient pour destructif, et c'est l'exemple qu'un agent recopie.
      assert.match(tools, /readOnlyHint: true,\s+openWorldHint: false/u);
      assert.match(
        tools,
        /readOnlyHint: false,\s+destructiveHint: false,\s+idempotentHint: false,\s+openWorldHint: false/u,
      );
      const test = readFileSync(at("tests", "mcp-gate.test.ts"), "utf8");
      assert.include(test, "status: 403");
      // Le test généré refuse un outil ajouté sans annotation.
      assert.include(test, "mcpTools) {");
      assert.include(test, "typeof hints?.readOnlyHint");
      assert.isFalse(
        existsSync(at("nodefony", "service", "McpGateService.ts")),
      );
      const index = readFileSync(at("index.ts"), "utf8");
      assert.match(index, /@controllers\(\[[^\]]*McpController\]\)/u);
      assert.notInclude(index, "GateService");
      assert.include((r.notes ?? []).join("\n"), "PORTE LOCALE");
      assertNoEtaResidue(dest);
    });

    it("mcp dans un module : chemin et nom de route sous le préfixe DU module", () => {
      // Chemins et noms de route sont globaux à l'application : deux modules
      // qui génèrent chacun leur porte se disputaient `/mcp` et `mcp-mcp`.
      const dest = path.join(tmp, "mcpmod");
      scaffold(dest, { name: "mcpmod", preset: "minimal" });
      const mod = path.join(dest, "modules", "shop");
      mkdirSync(path.join(mod, "nodefony"), { recursive: true });
      writeFileSync(
        path.join(mod, "package.json"),
        JSON.stringify({ name: "@mcpmod/shop" }),
      );
      // Le nom DÉCLARÉ (`super("boutique")`) l'emporte sur le nom npm : c'est
      // lui qui existe au runtime, comme pour le préfixe des commandes.
      writeFileSync(
        path.join(mod, "index.ts"),
        'import { Module } from "nodefony";\n' +
          'import { controllers } from "@nodefony/framework";\n\n' +
          "@controllers([])\nclass Shop extends Module {\n" +
          '  constructor(kernel: never) {\n    super("boutique", kernel);\n  }\n}\n' +
          "export default Shop;\n",
      );
      const read = (name: string) =>
        readFileSync(path.join(mod, "nodefony", "controllers", name), "utf8");
      controller(dest, { name: "mcp", kind: "mcp", module: "@mcpmod/shop" });
      const gate = read("McpController.ts");
      assert.include(gate, '@controller("/boutique/mcp")');
      assert.include(gate, '@route("boutique-mcp", {');
      assert.include(gate, "http://localhost:5151/boutique/mcp");
      // Une seconde porte, nommée, dans le même module : rangée SOUS la première.
      controller(dest, {
        name: "atelier",
        kind: "mcp",
        module: "@mcpmod/shop",
      });
      const second = read("AtelierController.ts");
      assert.include(second, '@controller("/boutique/mcp/atelier")');
      assert.include(second, '@route("boutique-atelier-mcp", {');
      // L'application racine, elle, n'est pas touchée.
      assert.notInclude(
        readFileSync(path.join(dest, "index.ts"), "utf8"),
        "McpController",
      );
      assertNoEtaResidue(dest);
    });

    it("mcp oauth : jeton exigé, émetteur de l'app, document RFC 9728 publié", () => {
      const dest = path.join(tmp, "mcpoauth");
      scaffold(dest, { name: "mcpoauth", preset: "complete" });
      const r = controller(dest, {
        name: "agent",
        kind: "mcp",
        expose: "oauth",
        route: "/mcp",
      });
      const at = (...p: string[]) => path.join(dest, ...p);
      const gate = codeOnly(
        readFileSync(at("nodefony", "mcp", "agent-gate.ts"), "utf8"),
      );
      // L'adresse publique vient de la SEULE règle de l'app, jamais du `Host`.
      assert.include(
        gate,
        'import { publicBaseUrl } from "../config/security"',
      );
      assert.include(gate, "authorizationServers: [publicBaseUrl(env)]");
      assert.include(gate, "resource: agentGateResource(env)");
      assert.include(gate, "allowRemote: true");
      assert.include(gate, "`${publicBaseUrl(e)}/mcp`");
      const service = readFileSync(
        at("nodefony", "service", "AgentGateService.ts"),
        "utf8",
      );
      assert.include(service, "publishedProtectedResources()");
      assert.include(service, "agentGate.protectedResources()");
      const index = readFileSync(at("index.ts"), "utf8");
      assert.match(index, /@services\(\[[^\]]*AgentGateService\]\)/u);
      const test = readFileSync(at("tests", "agent-gate.test.ts"), "utf8");
      assert.include(test, "status: 401");
      assert.include(test, "/\\/mcp$/u");
      // Porte protégée : l'exemple d'un outil qui agit au nom du compte.
      const agentTools = codeOnly(
        readFileSync(at("nodefony", "mcp", "agent-tools.ts"), "utf8"),
      );
      assert.include(agentTools, '"agent_me"');
      assert.include(agentTools, "actsForUser: true");
      assert.include(agentTools, 'scopes: ["agent:read"]');
      assert.include(agentTools, 'import { RequestContext } from "nodefony"');
      const notes = (r.notes ?? []).join("\n");
      // Écrite SUR PLACE : importer la fonction de la porte dans security.ts
      // ferait un cycle, et `publicBaseUrl` serait lu avant sa définition.
      assert.include(notes, "`${publicBaseUrl(ctx.env)}/mcp`");
      assert.notInclude(notes, "agentGateResource(ctx.env)");
      assert.include(notes, "NF_JWT_ISSUER");
      assertNoEtaResidue(dest);
    });

    it("mcp mixte : outil public sans jeton, outil réservé à un scope, même émetteur", () => {
      const dest = path.join(tmp, "mcpmixte");
      scaffold(dest, { name: "mcpmixte", preset: "complete" });
      const r = controller(dest, {
        name: "vitrine",
        kind: "mcp",
        expose: "mixte",
      });
      const at = (...p: string[]) => path.join(dest, ...p);
      const gate = codeOnly(
        readFileSync(at("nodefony", "mcp", "vitrine-gate.ts"), "utf8"),
      );
      // Une porte PROTÉGÉE qui tolère l'anonyme — pas une porte ouverte.
      assert.include(gate, "authorizationServers: [publicBaseUrl(env)]");
      assert.include(gate, "resource: vitrineGateResource(env)");
      assert.include(gate, "anonymous: true,");
      assert.include(gate, "allowRemote: true");
      const tools = codeOnly(
        readFileSync(at("nodefony", "mcp", "vitrine-tools.ts"), "utf8"),
      );
      // L'outil long est réservé, l'outil court reste public : DEUX scopes,
      // l'écriture sur `_batch`, la lecture sur `_me` (qui agit pour le compte).
      assert.equal(tools.match(/scopes: \[/gu)?.length, 2);
      assert.isBelow(
        tools.indexOf('"vitrine_batch"'),
        tools.indexOf('scopes: ["vitrine:write"]'),
      );
      assert.isBelow(
        tools.indexOf('"vitrine_me"'),
        tools.indexOf('scopes: ["vitrine:read"]'),
      );
      assert.include(tools, "actsForUser: true");
      // Le document RFC 9728 est publié comme pour `oauth`.
      const index = readFileSync(at("index.ts"), "utf8");
      assert.match(index, /@services\(\[[^\]]*VitrineGateService\]\)/u);
      const test = readFileSync(at("tests", "vitrine-gate.test.ts"), "utf8");
      assert.notInclude(test, "status: 401");
      assert.include(test, 'not.toContain("vitrine_batch")');
      assert.include(test, '.toContain("vitrine:write")');
      assert.include(test, 'not.toContain("vitrine_me")');
      assert.include(test, "un outil actsForUser agit au nom du propriétaire");
      const notes = (r.notes ?? []).join("\n");
      assert.include(notes, "PORTE MIXTE");
      // Sans le scope, le jeton est accepté et l'outil reste invisible : la
      // commande d'émission le NOMME.
      assert.include(notes, "--scope vitrine:write");
      // #604 — le scope de l'outil réservé est RÉSERVÉ à l'émission : sans
      // cette déclaration, tout compte l'obtiendrait en le demandant.
      const security = codeOnly(
        readFileSync(at("nodefony", "config", "security.ts"), "utf8"),
      );
      assert.match(
        security,
        /grantableScopes: \{ "vitrine:write": \["ROLE_ADMIN"\] \}/u,
      );
      assert.include(notes, "RÉSERVÉ : vitrine:write déclaré pour ROLE_ADMIN");
      assert.notInclude(tools, "caller.subject");
      // Rejouer la génération d'une AUTRE porte ajoute sa clé sans toucher la
      // première.
      controller(dest, { name: "atelier", kind: "mcp", expose: "mixte" });
      assert.match(
        codeOnly(readFileSync(at("nodefony", "config", "security.ts"), "utf8")),
        /grantableScopes: \{ "vitrine:write": \["ROLE_ADMIN"\], "atelier:write": \["ROLE_ADMIN"\] \}/u,
      );
      assertNoEtaResidue(dest);
      // Le piège eta : un tag en fin de ligne recoud deux lignes de TSDoc.
      for (const file of ["vitrine-gate.ts", "vitrine-tools.ts"]) {
        assert.notMatch(
          readFileSync(at("nodefony", "mcp", file), "utf8"),
          /^ \*.*\S \*( |$)/mu,
          `${file} : ligne de TSDoc recousue`,
        );
      }
    });

    it("mcp oauth|mixte : refusés dans un module — l'autorisation est à l'application", () => {
      const dest = path.join(tmp, "mcpmod");
      scaffold(dest, { name: "mcpmod", preset: "complete" });
      runScaffold(
        {
          type: "module",
          answers: { name: "outils", controller: "none" },
          dir: dest,
          force: false,
        },
        version,
      );
      for (const expose of ["oauth", "mixte"]) {
        assert.throws(
          () =>
            controller(dest, {
              name: "mcp",
              kind: "mcp",
              expose,
              module: "outils",
            }),
          new RegExp(`--expose ${expose} se génère à la racine`, "u"),
        );
      }
      assert.isFalse(
        existsSync(path.join(dest, "modules", "outils", "nodefony", "mcp")),
      );
    });

    it("mcp : gardes AVANT écriture (brique, rôle, nom réservé, module, sécurité)", () => {
      const mini = path.join(tmp, "mcpgard");
      scaffold(mini, { name: "mcpgard", preset: "minimal" });
      // Sans @nodefony/security : rien ne vérifierait le jeton.
      assert.throws(
        () => controller(mini, { name: "mcp", kind: "mcp", expose: "oauth" }),
        /@nodefony\/security/u,
      );
      assert.throws(
        () =>
          controller(mini, { name: "mcp", kind: "mcp", role: "ROLE_AGENT" }),
        /--role ne s'applique pas/u,
      );
      assert.throws(
        () => controller(mini, { name: "nodefony-tools", kind: "mcp" }),
        /réservé/u,
      );
      assert.isFalse(
        existsSync(path.join(mini, "nodefony", "mcp")),
        "un refus n'écrit rien",
      );
      // Sans @nodefony/ai : la porte n'aurait pas de protocole.
      const pkgPath = path.join(mini, "package.json");
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        dependencies: Record<string, string>;
      };
      delete pkg.dependencies["@nodefony/ai"];
      writeFileSync(pkgPath, JSON.stringify(pkg));
      assert.throws(
        () => controller(mini, { name: "mcp", kind: "mcp" }),
        /@nodefony\/ai/u,
      );
    });

    it("example complete : vitrine décorateurs (sécu + idempotence + session)", () => {
      const dest = path.join(tmp, "exfull");
      scaffold(dest, { name: "exfull", preset: "complete" });
      controller(dest, { name: "item", kind: "example", route: "/api/items" });
      const src = readFileSync(
        path.join(dest, "nodefony", "controllers", "ItemController.ts"),
        "utf8",
      );
      for (const marker of [
        '@controller("/api/items")',
        '@Get("/{id}")',
        '@Post("")',
        "@Idempotent()",
        "@HttpCode(201)",
        '@IsGranted("ROLE_ADMIN")',
        '@RequireScope("item:export")',
        "@CsrfProtect()",
        "@UseSession()",
        "@CurrentUser()",
        '@Headers("user-agent")',
        "@UploadedFile()",
        "@Redirect(",
        '@Patch("/{id}")',
        "@Body({ stream: true })",
        'import type { IUser } from "@nodefony/user";',
        "WEBSOCKET",
      ]) {
        assert.include(src, marker, `manque ${marker}`);
      }
      // Bug vécu : une action @Idempotent doit RETOURNER le payload brut —
      // renderJson (structure circulaire) casserait la mémorisation du rejeu.
      assert.include(src, "return item;");
      // Identité par décorateur, jamais RequestContext brut dans la vitrine.
      assert.notInclude(codeOnly(src), "RequestContext");
      // La route paramétrique reste déclarée APRÈS les GET statiques (ordre de match).
      assert.isBelow(
        src.indexOf('@Get("/latest")'),
        src.indexOf('@Get("/{id}")'),
      );
      // L'echo WS de fin de vitrine porte sa redirection vers la bonne couche.
      assert.include(src, "--kind realtime");
      // 🔴 Une PAGE se rend par la façade. Vécu (banc devkit, tâche 0) : sans
      // modèle dans le code généré, l'agent a écrit `render(html, "text/html")`
      // (un ENCODAGE est attendu), puis posé `Content-Type` à la main — la
      // seule sonde rouge de sa tâche, refusée par `nodefony doctor`.
      assert.include(src, '@Get("/page")');
      assert.include(src, "this.setContextHtml();");
      assert.include(src, "return this.render(`<!doctype html>");
      assert.include(src, 'nonce="${nonce}"');
      assert.notMatch(codeOnly(src), /setHeader\(\s*["']content-type/iu);
      assert.isBelow(
        src.indexOf('@Get("/page")'),
        src.indexOf('@Get("/{id}")'),
      );
      assert.include(src, "nodefony create front");
    });

    it("example minimal : vitrine DÉGRADÉE sans security (aucun import mort)", () => {
      const dest = path.join(tmp, "exmin");
      scaffold(dest, { name: "exmin", preset: "minimal" });
      controller(dest, { name: "item", kind: "example" });
      const src = readFileSync(
        path.join(dest, "nodefony", "controllers", "ItemController.ts"),
        "utf8",
      );
      // Les NOMS restent cités dans le commentaire pédagogique (« ajoute
      // @nodefony/security pour débloquer… ») — on vérifie l'absence d'USAGE.
      assert.notInclude(src, '@IsGranted("');
      assert.notInclude(src, "@nodefony/user");
      assert.notInclude(src, "@CsrfProtect()");
      assert.notInclude(src, "  IsGranted,");
      assert.include(src, "@Idempotent()");
      assert.include(src, "@UseSession()");
      assert.include(src, "ajoute `@nodefony/security`");
      // @CurrentUser vient du framework (lit l'ALS) → présent MÊME sans security.
      assert.include(src, "@CurrentUser()");
    });

    it("rest : CRUD de production HTTP pur (pas de zoo, pas de WS)", () => {
      const dest = path.join(tmp, "restpur");
      scaffold(dest, { name: "restpur", preset: "complete" });
      controller(dest, { name: "item", kind: "rest", route: "/api/items" });
      const src = readFileSync(
        path.join(dest, "nodefony", "controllers", "ItemController.ts"),
        "utf8",
      );
      for (const marker of [
        '@controller("/api/items")',
        // ADR-0018 : chaque route DÉCLARE son entrée par un schéma, et l'action
        // la reçoit en un argument typé — plus aucun décorateur de paramètre.
        '@Get("", { schema: { query: listQuery } })',
        '@Get("/{id}", { schema: { params: idParams } })',
        '@Post("", { schema: { body: itemBody } })',
        '@Put("/{id}", { schema: { params: idParams, body: itemBody } })',
        '@Patch("/{id}", { schema: { params: idParams, body: itemPatch } })',
        '@Delete("/{id}", { schema: { params: idParams } })',
        "input: RouteInput<",
        "@HttpCode(201)",
        "@Idempotent()",
        // L'identité par l'accesseur du contrôleur, pas par décorateur.
        "this.user?.identifier",
        // complete → security : delete protégée par rôle.
        '@IsGranted("ROLE_ADMIN")',
        "HttpError",
      ]) {
        assert.include(src, marker, `manque ${marker}`);
      }
      assert.notMatch(src, /@(Body|Query|Param|CurrentUser)\(/u);
      // Les anciens noms du pont ne survivent pas dans le code généré.
      assert.notInclude(src, "socket.mutate(");
      assert.notInclude(src, "socket.request(");
      // REST pur : aucun transport WS, aucun décorateur de la vitrine.
      assert.notInclude(src, "WEBSOCKET");
      assert.notInclude(src, "@UseSession");
      assert.notInclude(src, "@UploadedFile");
      assert.notInclude(codeOnly(src), "RequestContext");
      // complete → security : les QUATRE écritures sous `@CsrfProtect()` (doctrine
      // du skill `nodefony-protect-route`), et les essais curl portent le jeton —
      // sans lui, l'exemple collé tel quel rendait 403 (constaté sur app réelle).
      assert.lengthOf(src.match(/^ {2}@CsrfProtect\(\)$/gmu) ?? [], 4);
      assert.include(src, '-H "x-csrf-token: $TOKEN"');
      // minimal (sans security) : delete dégradée SANS @IsGranted, zéro import mort.
      const mini = path.join(tmp, "restpurmin");
      scaffold(mini, { name: "restpurmin", preset: "minimal" });
      controller(mini, { name: "item", kind: "rest" });
      const srcMin = readFileSync(
        path.join(mini, "nodefony", "controllers", "ItemController.ts"),
        "utf8",
      );
      assert.notInclude(srcMin, "@IsGranted");
      assert.notInclude(srcMin, "CsrfProtect");
      assert.notInclude(srcMin, "x-csrf-token");
      assert.notInclude(srcMin, "@nodefony/user");
      assert.include(
        srcMin,
        '@Delete("/{id}", { schema: { params: idParams } })',
      );
    });

    it("rest : naît avec un test HTTP qui passe par le harnais, sans serveur ni port", () => {
      // #1280 — la saveur la plus courante était la seule sans test : mcp et
      // realtime en avaient un, rest rien. Le test se nomme d'après la ROUTE.
      const dest = path.join(tmp, "resttest");
      scaffold(dest, { name: "resttest", preset: "complete" });
      controller(dest, { name: "item", kind: "rest", route: "/api/items" });
      const test = readFileSync(
        path.join(dest, "tests", "item-http.test.ts"),
        "utf8",
      );
      for (const marker of [
        'from "@nodefony/framework/testing"',
        'const ROUTE = "/api/items";',
        "await app?.close();",
        // Chaque création porte SA clé : la route est `@Idempotent()`.
        '"idempotency-key": randomUUID()',
        "une création sans Idempotency-Key est refusée (400)",
        // complete → security : le moteur de PRODUCTION du lanceur exige une
        // session sur /api. Le test s'authentifie (admin semé par le décor,
        // compte sans rôle créé en processus), et chaque refus a son cas —
        // sans le compte SANS rôle, retirer @IsGranted ne ferait rien tomber.
        "NF_ADMIN_PASSWORD: E2E_ADMIN_PASSWORD",
        'NF__SECURITY__ALLOWINSECURECREDENTIALS: "true"',
        'await app.signIn("admin", E2E_ADMIN_PASSWORD)',
        "await app.csrfHeaders()",
        "une écriture sans jeton anti-CSRF est refusée (403)",
        "l'anonyme est refusé (401)",
        "un compte sans le rôle reçoit 403",
      ]) {
        assert.include(test, marker, `manque ${marker}`);
      }
      // minimal (sans security) : ni jeton, ni refus de rôle — la suppression
      // aboutit et l'item disparaît.
      const mini = path.join(tmp, "resttestmin");
      scaffold(mini, { name: "resttestmin", preset: "minimal" });
      controller(mini, { name: "item", kind: "rest" });
      const testMin = readFileSync(
        path.join(mini, "tests", "item-http.test.ts"),
        "utf8",
      );
      assert.include(testMin, 'const ROUTE = "/api/item";');
      assert.include(testMin, "createHttpHarness({ externalServices: false })");
      assert.notInclude(testMin, "csrf");
      assert.notInclude(testMin, "signIn");
      assert.notInclude(testMin, "ROLE_ADMIN");
      assert.include(testMin, "DELETE retire l'item, qui n'est plus lisible");
      // Aucun tag eta résiduel, et les blocs conditionnels ne laissent pas de
      // ligne vide en double (le formateur de l'app la réécrirait).
      for (const src of [test, testMin]) {
        assert.notMatch(src, /<%|%>/u);
        assert.notMatch(src, /\n\n\n/u);
      }
    });

    it("duplex : mêmes actions REST + socket (pont api.request) ; garde dep realtime", () => {
      const dest = path.join(tmp, "duplex");
      scaffold(dest, { name: "duplex", preset: "complete" });
      controller(dest, { name: "item", kind: "duplex", route: "/api/items" });
      const src = readFileSync(
        path.join(dest, "nodefony", "controllers", "ItemController.ts"),
        "utf8",
      );
      for (const marker of [
        "extends RealtimeController",
        // Le PONT opt-in : sans cet override, api.request n'existe pas.
        "realtimeApiRequest(): boolean",
        // Transports déclarés route par route (zéro bypass).
        'methods: ["GET", "WEBSOCKET"]',
        'methods: ["POST", "WEBSOCKET"]',
        'methods: ["DELETE", "WEBSOCKET"]',
        "@Idempotent()",
        // Entrée validée par schéma par les DEUX portes, identité par accesseur.
        "schema: { body: itemBody }",
        "input: RouteInput<",
        "this.user?.identifier",
        // Le TSDoc client montre les DEUX portes.
        "socket.get(",
        "socket.post(",
        "socket.delete(path)",
        "clé d'idempotence",
        // Variante sécurisée (complete) : la MÊME garde par rôle pour les
        // DEUX portes — HTTP direct et pont api.request (ALS au handshake).
        '@IsGranted("ROLE_ADMIN")',
      ]) {
        assert.include(src, marker, `manque ${marker}`);
      }
      // L'identité par `this.user` : plus aucun décorateur de paramètre, ni la
      // dépendance `@nodefony/user` qu'imposait le type de `@CurrentUser`.
      assert.notMatch(src, /@(Body|Query|Param|CurrentUser)\(/u);
      assert.notInclude(src, "@nodefony/user");
      // minimal sans @nodefony/realtime → garde actionnable (comme realtime).
      const mini = path.join(tmp, "duplexmin");
      scaffold(mini, { name: "duplexmin", preset: "minimal" });
      assert.throws(
        () => controller(mini, { name: "item", kind: "duplex" }),
        /@nodefony\/realtime/u,
      );
    });

    it("cible --module : écrit dans modules/<x> + wiring de SON index.ts", () => {
      const dest = path.join(tmp, "mapp");
      scaffold(dest, { name: "mapp", preset: "minimal" });
      const mod = path.join(dest, "modules", "shop");
      mkdirSync(path.join(mod, "nodefony"), { recursive: true });
      writeFileSync(
        path.join(mod, "package.json"),
        JSON.stringify({ name: "@mapp/shop" }),
      );
      writeFileSync(
        path.join(mod, "index.ts"),
        'import { Module } from "nodefony";\n' +
          'import { controllers } from "@nodefony/framework";\n\n' +
          "@controllers([])\nclass Shop extends Module {}\nexport default Shop;\n",
      );
      controller(dest, { name: "cart", module: "@mapp/shop" });
      assert.isTrue(
        existsSync(
          path.join(mod, "nodefony", "controllers", "CartController.ts"),
        ),
      );
      const index = readFileSync(path.join(mod, "index.ts"), "utf8");
      assert.include(index, "@controllers([CartController])");
      // l'index de l'APP n'est pas touché
      assert.notInclude(
        readFileSync(path.join(dest, "index.ts"), "utf8"),
        "CartController",
      );
    });

    it("garde-fous : hors projet / module inconnu / nom en double", () => {
      assert.throws(
        () => controller(os.tmpdir(), { name: "x" }),
        /aucun projet Nodefony/u,
      );
      const dest = path.join(tmp, "gapp");
      scaffold(dest, { name: "gapp", preset: "minimal" });
      assert.throws(
        () => controller(dest, { name: "x", module: "ghost" }),
        /introuvable — cibles du projet/u,
      );
      controller(dest, { name: "dup" });
      assert.throws(() => controller(dest, { name: "dup" }), /déjà référencé/u);
    });

    it("--module accepte le nom COURT du module, pas seulement son nom npm", () => {
      // Un module a deux identités : `@app/blog` (manifeste) et `blog` (dossier,
      // celui qu'on a tapé pour le créer). N'accepter que la première faisait
      // échouer `--module blog` juste après `create module blog` — trois
      // tentatives perdues par un agent tiers sur cette seule asymétrie.
      const dest = path.join(tmp, "shortapp");
      scaffold(dest, { name: "shortapp", preset: "minimal" });
      runScaffold(
        {
          type: "module",
          answers: { name: "blog", controller: "none" },
          dir: dest,
          force: false,
        },
        version,
      );
      controller(dest, { name: "post", module: "blog" });
      assert.isTrue(
        existsSync(
          path.join(
            dest,
            "modules",
            "blog",
            "nodefony",
            "controllers",
            "PostController.ts",
          ),
        ),
      );
      // Le nom npm exact reste évidemment accepté.
      controller(dest, { name: "tag", module: "@shortapp/blog" });
    });

    it("nom court AMBIGU : refus qui nomme les candidats, jamais un choix arbitraire", () => {
      // Deux dossiers de workspaces peuvent porter le même nom court — c'est le
      // cas d'un monorepo (`packages/@x/auth` ET `modules/auth`). On ne devine
      // pas : on rend les deux noms complets.
      const dest = path.join(tmp, "ambigu");
      scaffold(dest, { name: "ambigu", preset: "minimal" });
      const pkgPath = path.join(dest, "package.json");
      const pkg = readJson(pkgPath) as unknown as Record<string, unknown>;
      pkg["workspaces"] = ["modules/*", "packages/@x/*"];
      writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
      for (const [rel, name] of [
        [path.join("modules", "auth"), "@ambigu/auth"],
        [path.join("packages", "@x", "auth"), "@x/auth"],
      ] as const) {
        const dir = path.join(dest, rel);
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          path.join(dir, "package.json"),
          `${JSON.stringify({ name, version: "0.1.0" }, null, 2)}\n`,
        );
        writeFileSync(path.join(dir, "index.ts"), "export default {};\n");
      }
      assert.throws(
        () => controller(dest, { name: "x", module: "auth" }),
        /désigne 2 modules[\s\S]*@ambigu\/auth[\s\S]*@x\/auth/u,
      );
    });

    it("nom en double : refus SANS toucher au projet", () => {
      const dest = path.join(tmp, "cintact");
      scaffold(dest, { name: "cintact", preset: "minimal" });
      controller(dest, { name: "blog", kind: "rest" });
      const before = snapshotTree(dest);
      assert.throws(
        () => controller(dest, { name: "blog", kind: "hello" }),
        /déjà référencé/u,
      );
      assertTreeUnchanged(before, dest);
    });

    it("sans @controllers([...]) : le décorateur est CRÉÉ, avec son import", () => {
      // Un module sans controller est légitime : exiger un `@controllers([])`
      // vide pour pouvoir lui en ajouter un refusait la forme la plus simple.
      const dest = path.join(tmp, "nocontrollers");
      scaffold(dest, { name: "nocontrollers", preset: "minimal" });
      const indexPath = path.join(dest, "index.ts");
      writeFileSync(
        indexPath,
        readFileSync(indexPath, "utf8")
          .replace(/@controllers\(\[[^\]]*\]\)\n?/u, "")
          .replace(/\bcontrollers,\s*/u, ""),
      );
      controller(dest, { name: "first" });
      const index = readFileSync(indexPath, "utf8");
      assert.match(index, /@controllers\(\[FirstController\]\)\n/u);
      assert.match(index, /\bcontrollers\b[^\n]*from "@nodefony\/framework"/u);
    });

    it("wiring impossible : refus SANS laisser un controller orphelin", () => {
      // Aucune classe de module où poser le décorateur : le moteur ne SAIT pas
      // câbler. Il doit le dire avant d'écrire — un fichier posé mais jamais
      // chargé est pire qu'un refus, l'utilisateur croit avoir un controller
      // qui répond.
      const dest = path.join(tmp, "noanchor");
      scaffold(dest, { name: "noanchor", preset: "minimal" });
      const indexPath = path.join(dest, "index.ts");
      writeFileSync(
        indexPath,
        readFileSync(indexPath, "utf8")
          .replace(/@controllers\(\[[^\]]*\]\)/u, "")
          .replace(/extends Module\b/u, "extends Base"),
      );
      const before = snapshotTree(dest);
      assert.throws(
        () => controller(dest, { name: "orphan" }),
        /extends Module/u,
      );
      assertTreeUnchanged(before, dest);
    });

    it("parseCreateArgv : --kind --route --module", () => {
      const p = parseCreateArgv(
        argv(
          "create",
          "controller",
          "blog",
          "--kind",
          "realtime",
          "--route",
          "/api/live",
          "--module",
          "@x/shop",
        ),
      );
      assert.notProperty(p, "error");
      const req = p as Exclude<typeof p, { error: string }>;
      assert.equal(req.type, "controller");
      assert.deepInclude(req.answers, {
        name: "blog",
        kind: "realtime",
        route: "/api/live",
        module: "@x/shop",
      });
    });
  });

  describe("moteur — create service (in-project)", () => {
    /** Scaffold service depuis `from` (détection racine = comme le CLI). */
    const service = (from: string, answers: TScaffoldAnswers) =>
      runScaffold(
        { type: "service", answers, dir: from, force: false },
        version,
      );

    it("génère AUSSI son test unitaire — sinon l'agent écrit un e2e", () => {
      // 🔴 Mesuré au banc de découvrabilité (tâche 13) : sommé de rendre chaque
      // responsabilité « testable séparément », l'agent écrit des tests de bout
      // en bout. Il n'a rien d'autre à copier — `create service` était le SEUL
      // générateur sans test, quand `entity` en produit deux et `module` un.
      const dest = path.join(tmp, "svctest");
      scaffold(dest, { name: "svctest", preset: "minimal" });
      const r = service(dest, { name: "tax", description: "Calcul de la TVA" });
      const file = path.join(dest, "tests", "TaxService.test.ts");
      assert.isTrue(existsSync(file), "aucun test généré pour le service");
      assert.include(r.files, path.join("tests", "TaxService.test.ts"));
      const src = readFileSync(file, "utf8");
      // Il passe par la porte PUBLIÉE, pas par un kernel bricolé.
      assert.include(src, 'from "nodefony/testing"');
      assert.include(src, "createTestModule()");
      // 🔴 Et il n'assied AUCUNE assertion sur la méthode d'exemple, que le
      // gabarit dit de remplacer : un test écrit sur `greet()` serait rouge à
      // la première modification de l'utilisateur. C'est le piège déjà payé par
      // `create command --service`, qui EXIGEAIT cette même méthode.
      assert.notInclude(src, "greet");
      // Même famille : `status()` est AUSSI un exemple. Une application réelle
      // l'a remplacé comme le gabarit l'y invite, et le test généré ne compilait
      // plus. Aucune méthode du service n'est appelée par ce fichier.
      assert.notMatch(src, /service\.\w+\(/);
      // Zéro balise eta résiduelle.
      assertNoEtaResidue(dest);
    });

    it("le test généré COMPILE aussi quand le service a une dépendance", () => {
      // 🔴 Le banc de vérité a attrapé ce qu'aucune assertion de chaîne ne
      // voyait : avec `--inject`, le constructeur prend DEUX arguments, et le
      // test généré n'en passait qu'un — `TS2554: Expected 2 arguments, but
      // got 1`, trois fois. D'où le constructeur local `build()`, seul endroit
      // du fichier qui connaît la forme du constructeur.
      const dest = path.join(tmp, "svctestdep");
      scaffold(dest, { name: "svctestdep", preset: "minimal" });
      service(dest, { name: "tax", description: "Calcul de la TVA" });
      service(dest, {
        name: "invoice",
        description: "Facturation",
        inject: "TaxService",
      });
      const src = readFileSync(
        path.join(dest, "tests", "InvoiceService.test.ts"),
        "utf8",
      );
      // La dépendance est CONSTRUITE et passée — sinon le fichier ne compile pas.
      assert.include(src, "new TaxService(module)");
      assert.include(src, "new InvoiceService(module, new TaxService(module))");
      // Et le service SANS dépendance n'en invente pas une.
      const seul = readFileSync(
        path.join(dest, "tests", "TaxService.test.ts"),
        "utf8",
      );
      assert.include(seul, "new TaxService(module)");
      assert.notInclude(seul, "new TaxService(module, ");
    });

    it("app racine SANS @services([...]) : le décorateur est CRÉÉ, pas refusé", () => {
      // Une cible sans la moindre liste `@services([…])` — un module créé
      // `--no-service`, une application antérieure à l'exemple que « Minimal »
      // pose désormais. Le décor se construit donc explicitement : c'est LA
      // condition du cas éprouvé ici, et le laisser dépendre d'un défaut du
      // générateur a fait changer ce test de sujet sans un mot.
      const dest = path.join(tmp, "svcapp");
      scaffold(dest, { name: "svcapp", preset: "minimal" });
      sansServiceExemple(dest);
      const indexBefore = readFileSync(path.join(dest, "index.ts"), "utf8");
      // Le DÉCORATEUR, pas la prose : le TSDoc au-dessus de la classe CITE
      // `@services([…])` pour expliquer à quoi sert la liste — un `include` sur
      // la chaîne nue confondrait le commentaire avec le code, exactement le
      // piège que le test « un TSDoc qui CITE @services » éprouve plus bas.
      assert.notMatch(indexBefore, /^@services\(/mu);
      const r = service(dest, {
        name: "billing",
        description: "Facturation de démonstration",
      });
      const file = path.join(dest, "nodefony", "service", "BillingService.ts");
      const itf = path.join(
        dest,
        "nodefony",
        "interfaces",
        "IBillingService.ts",
      );
      assert.isTrue(existsSync(file));
      assert.isTrue(existsSync(itf));
      const src = readFileSync(file, "utf8");
      assert.include(src, "@injectable()");
      assert.include(
        src,
        "class BillingService extends Service implements IBillingService",
      );
      assert.include(src, 'super(\n      "billing",');
      assert.include(src, "Facturation de démonstration.");
      // Le hook de démarrage d'un SERVICE s'appelle `init` — le kernel ne
      // cherche que celui-là (`guardServiceInitialize` : `if (!serviceInit.init)
      // return`). Une méthode `initialize` sur un service n'est JAMAIS appelée,
      // et RIEN ne le signale : un abonnement kernel écrit dedans dort en
      // silence. Prouvé à l'exécution (marqueurs dans les deux méthodes : seul
      // `init` sort). `initialize` appartient au CONTROLLER, où il tourne à
      // chaque requête — deux cycles de vie, deux noms.
      assert.include(src, "async init(): Promise<this>");
      assert.notMatch(
        src,
        /\basync initialize\s*\(/u,
        "le gabarit de service rend une méthode `initialize` — elle ne sera jamais appelée",
      );
      // Aucune dépendance à un config.ts — le point dur du kit : une cible
      // in-project n'en a pas forcément un.
      assert.notInclude(src, "config/config");
      assert.notMatch(
        src,
        /^ \*.*\S \*$/mu,
        "ligne de TSDoc recollée — tag eta en fin de ligne",
      );
      const index = readFileSync(path.join(dest, "index.ts"), "utf8");
      assert.include(
        index,
        'import BillingService from "./nodefony/service/BillingService";',
      );
      assert.include(index, 'import { services } from "nodefony";');
      assert.match(index, /@services\(\[BillingService\]\)\nclass App\b/u);
      assert.include((r.notes ?? []).join("\n"), 'container.get("billing")');
      assertNoEtaResidue(dest);
    });

    it("--inject : la dépendance est DÉCLARÉE au constructeur, et APPELÉE", () => {
      // Le geste mesuré ROUGE au banc de découvrabilité : `@Inject` n'existait
      // en code ACTIF dans AUCUN gabarit (uniquement des commentaires), et
      // l'agent passait exclusivement par `container.get`. On ne prend que la
      // voie qu'on a VUE.
      const dest = path.join(tmp, "svcinject");
      scaffold(dest, { name: "svcinject", preset: "minimal" });
      service(dest, { name: "billing" });
      const r = service(dest, { name: "invoice", inject: "BillingService" });
      const src = readFileSync(
        path.join(dest, "nodefony", "service", "InvoiceService.ts"),
        "utf8",
      );
      // La dépendance se résout par son NOM (`@Inject`), jamais par son type
      // (ADR-0018) : la classe n'est importée que pour le typage.
      assert.include(
        src,
        'import type BillingService from "./BillingService";',
      );
      // Le décorateur employé doit être importé — sans quoi l'application
      // générée compile en mode isolé puis lève « Inject is not defined » au
      // chargement de son `dist`.
      assert.match(src, /^import \{[^}]*\bInject\b[^}]*\} from "nodefony";$/mu);
      assert.include(
        src,
        '@Inject("BillingService") private readonly billing: BillingService,',
      );
      // Une dépendance déclarée et jamais lue ne compile pas (`noUnusedLocals`)
      // — et ne montrerait rien. L'appel porte sur une méthode CHERCHÉE dans le
      // service visé, jamais sur un nom supposé.
      assert.include(src, "return this.billing.greet();");
      assert.notMatch(
        src,
        /^ \*.*\S \*$/mu,
        "ligne de TSDoc recollée — tag eta en fin de ligne",
      );
      const itf = readFileSync(
        path.join(dest, "nodefony", "interfaces", "IInvoiceService.ts"),
        "utf8",
      );
      assert.include(itf, "fromBillingService(): Promise<unknown>;");
      assert.include(
        (r.notes ?? []).join("\n"),
        "BillingService est injecté par le CONSTRUCTEUR",
      );
      assertNoEtaResidue(dest);
    });

    it("--inject RÉPÉTÉ : chaque occurrence s'ajoute, aucune n'écrase la précédente", () => {
      // Vécu sur une application réelle : `--inject A --inject B` ne gardait que
      // B, en dry-run comme à l'écriture, sans un mot.
      const req = parseCreateArgv(
        argv("create", "service", "x", "--inject", "A", "--inject", "B,C"),
      );
      assert.notProperty(req, "error");
      if ("error" in req) return;
      assert.deepEqual(req.answers.inject, ["A", "B", "C"]);
    });

    it("--inject × 2 : les DEUX dépendances sont déclarées, appelées et passées au test", () => {
      const dest = path.join(tmp, "svcinject2");
      scaffold(dest, { name: "svcinject2", preset: "minimal" });
      service(dest, { name: "billing" });
      service(dest, { name: "mailer" });
      const r = service(dest, {
        name: "invoice",
        // Doublon volontaire : deux paramètres homonymes ne compileraient pas.
        inject: ["BillingService", "Mailer", "billing"],
      });
      const src = readFileSync(
        path.join(dest, "nodefony", "service", "InvoiceService.ts"),
        "utf8",
      );
      for (const [cls, prop] of [
        ["BillingService", "billing"],
        ["MailerService", "mailer"],
      ] as const) {
        assert.include(src, `import type ${cls} from "./${cls}";`);
        assert.include(
          src,
          `@Inject("${cls}") private readonly ${prop}: ${cls},`,
        );
        assert.include(src, `return this.${prop}.greet();`);
      }
      assert.lengthOf(src.match(/@Inject\("BillingService"\)/gu) ?? [], 1);
      const itf = readFileSync(
        path.join(dest, "nodefony", "interfaces", "IInvoiceService.ts"),
        "utf8",
      );
      assert.include(itf, "fromBillingService(): Promise<unknown>;");
      assert.include(itf, "fromMailerService(): Promise<unknown>;");
      const test = readFileSync(
        path.join(dest, "tests", "InvoiceService.test.ts"),
        "utf8",
      );
      assert.include(
        test,
        "new InvoiceService(module, new BillingService(module), new MailerService(module))",
      );
      const notes = (r.notes ?? []).join("\n");
      assert.include(notes, "BillingService est injecté par le CONSTRUCTEUR");
      assert.include(notes, "MailerService est injecté par le CONSTRUCTEUR");
      assert.notMatch(src, /^ \*.*\S \*$/mu, "ligne de TSDoc recollée");
      assertNoEtaResidue(dest);
    });

    it("--inject d'un service qui injecte lui-même : le test généré construit la CHAÎNE", () => {
      // Vécu : `new AppBannerService(module)` dans le test généré, alors que ce
      // service réclame `AppInfoService` → TS2554, l'app ne passe plus `verify`.
      const dest = path.join(tmp, "svcinjectchain");
      scaffold(dest, { name: "svcinjectchain", preset: "minimal" });
      service(dest, { name: "billing" });
      service(dest, { name: "report", inject: "BillingService" });
      service(dest, { name: "invoice", inject: "ReportService" });
      const test = readFileSync(
        path.join(dest, "tests", "InvoiceService.test.ts"),
        "utf8",
      );
      assert.include(
        test,
        "new InvoiceService(module, new ReportService(module, new BillingService(module)))",
      );
      assert.include(
        test,
        'import ReportService from "../nodefony/service/ReportService";',
      );
      assert.include(
        test,
        'import BillingService from "../nodefony/service/BillingService";',
      );
    });

    it("--inject : la note APPREND le geste quand la cible a déjà un service", () => {
      // La note est le canal : elle est lue au moment exact où le geste
      // s'applique. Sans elle, `--inject` n'existe que dans une aide que
      // personne n'ouvre.
      const dest = path.join(tmp, "svcnote");
      scaffold(dest, { name: "svcnote", preset: "minimal" });
      // Cible VIERGE : la note ne doit rien proposer tant qu'il n'y a personne
      // à injecter. C'est la moitié du contrat, et elle exige l'absence.
      sansServiceExemple(dest);
      const first = service(dest, { name: "billing" });
      assert.notInclude((first.notes ?? []).join("\n"), "--inject");
      const second = service(dest, { name: "invoice" });
      assert.include(
        (second.notes ?? []).join("\n"),
        "create service invoice --inject BillingService",
      );
    });

    it("--inject : un service absent est REFUSÉ avant écriture", () => {
      const dest = path.join(tmp, "svcinjectko");
      scaffold(dest, { name: "svcinjectko", preset: "minimal" });
      assert.throws(
        () => service(dest, { name: "invoice", inject: "GhostService" }),
        /--inject.*Ghost.*introuvable/u,
      );
      // Rien n'a été écrit : un import vers une classe absente casserait la
      // compilation de toute l'app, sur une erreur qui ne parle pas du scaffold.
      assert.isFalse(
        existsSync(path.join(dest, "nodefony", "service", "InvoiceService.ts")),
      );
    });

    it("index.ts écrit à la MAIN en `export class` : le décorateur est posé quand même", () => {
      // Nos gabarits exportent en bas de fichier, donc la classe s'y déclare
      // nue (`class App extends Module`). Mais `export class X extends Module`
      // est la forme que montre la doc du kernel — c'est donc celle qu'une app
      // reprise à la main portera, et une ancre en `^class` la manquait : le
      // scaffold refusait un projet parfaitement valide.
      const dest = path.join(tmp, "svcexport");
      scaffold(dest, { name: "svcexport", preset: "minimal" });
      // Le décorateur doit être CRÉÉ devant la classe exportée : le cas exige
      // qu'aucune liste `@services([…])` ne préexiste.
      sansServiceExemple(dest);
      const indexPath = path.join(dest, "index.ts");
      const before = readFileSync(indexPath, "utf8").replace(
        /^class App extends Module\b/mu,
        "export class App extends Module",
      );
      assert.include(before, "export class App extends Module");
      writeFileSync(indexPath, before);
      service(dest, { name: "billing", description: "Facturation" });
      const index = readFileSync(indexPath, "utf8");
      // Décorateur AVANT `export` — la forme valide en TypeScript.
      assert.match(
        index,
        /@services\(\[BillingService\]\)\nexport class App\b/u,
        "décorateur non posé sur une classe exportée en tête",
      );
      assertNoEtaResidue(dest);
    });

    it("@services([...]) déjà présent (module --service) : la liste s'ÉTEND", () => {
      const dest = path.join(tmp, "svcmod");
      scaffold(dest, { name: "svcmod", preset: "minimal" });
      runScaffold(
        {
          type: "module",
          answers: { name: "blog", controller: "none", service: true },
          dir: dest,
          force: false,
        },
        version,
      );
      const modIndex = path.join(dest, "modules", "blog", "index.ts");
      assert.match(
        readFileSync(modIndex, "utf8"),
        /@services\(\[BlogService\]\)/u,
      );
      service(dest, { name: "tax", module: "@svcmod/blog" });
      const after = readFileSync(modIndex, "utf8");
      assert.match(after, /@services\(\[BlogService, TaxService\]\)/u);
      // `services` était déjà importé (module `--service` : `import { Kernel,
      // Module, services } from "nodefony";`) — pas de DEUXIÈME import ajouté.
      assert.equal(
        (after.match(/\bservices\b[^\n]*from "nodefony"/gu) ?? []).length,
        1,
      );
    });

    it("un TSDoc qui CITE @services([…]) n'est pas réécrit à la place du décorateur", () => {
      // Vécu sur un run du banc : `String.replace` sans `g` réécrit la PREMIÈRE
      // occurrence, et le gabarit d'application CITE `@services([…])` dans le
      // TSDoc au-dessus de la classe pour expliquer à quoi sert la liste. La
      // prose se retrouvait donc réécrite — « `@services([…, TaxService])` est
      // ce qui fait EXISTER un service » — et s'allongeait à chaque service
      // créé, pendant que le vrai décorateur était bien étendu. Rien ne cassait :
      // un commentaire ne compile pas.
      const dest = path.join(tmp, "svctsdoc");
      scaffold(dest, { name: "svctsdoc", preset: "minimal" });
      // Sans liste préexistante, le décorateur doit être CRÉÉ — et c'est
      // exactement la passe où la prose risquait d'être prise pour le code.
      sansServiceExemple(dest);
      const indexPath = path.join(dest, "index.ts");
      const prose = " * ⚠️ `@services([…])` fait EXISTER un service.";
      writeFileSync(
        indexPath,
        readFileSync(indexPath, "utf8").replace(
          /^(class App extends Module\b)/mu,
          `/**\n${prose}\n */\n$1`,
        ),
      );
      service(dest, { name: "tax", description: "TVA" });
      const after = readFileSync(indexPath, "utf8");
      assert.include(after, prose, "le TSDoc a été réécrit à la place du code");
      assert.match(after, /^@services\(\[TaxService\]\)$/mu);
    });

    it("module créé avec --no-service : le décorateur est CRÉÉ là aussi", () => {
      const dest = path.join(tmp, "svcnosvc");
      scaffold(dest, { name: "svcnosvc", preset: "minimal" });
      runScaffold(
        {
          type: "module",
          answers: { name: "shop", controller: "none", service: false },
          dir: dest,
          force: false,
        },
        version,
      );
      const modIndex = path.join(dest, "modules", "shop", "index.ts");
      assert.notInclude(readFileSync(modIndex, "utf8"), "@services");
      service(dest, { name: "invoice", module: "@svcnosvc/shop" });
      const after = readFileSync(modIndex, "utf8");
      assert.match(
        after,
        /@services\(\[InvoiceService\]\)\nclass ShopModule\b/u,
      );
      assert.isTrue(
        existsSync(
          path.join(
            dest,
            "modules",
            "shop",
            "nodefony",
            "service",
            "InvoiceService.ts",
          ),
        ),
      );
    });

    it("normalisation : billing-planService → BillingPlanService, clé camelCase", () => {
      const dest = path.join(tmp, "svcnorm");
      scaffold(dest, { name: "svcnorm", preset: "minimal" });
      service(dest, { name: "billing-planService" });
      const file = path.join(
        dest,
        "nodefony",
        "service",
        "BillingPlanService.ts",
      );
      assert.isTrue(existsSync(file));
      assert.include(
        readFileSync(file, "utf8"),
        'super(\n      "billingPlan",',
      );
    });

    it("garde-fous : hors projet / module inconnu / nom en double", () => {
      assert.throws(
        () => service(os.tmpdir(), { name: "x" }),
        /aucun projet Nodefony/u,
      );
      const dest = path.join(tmp, "svcguard");
      scaffold(dest, { name: "svcguard", preset: "minimal" });
      assert.throws(
        () => service(dest, { name: "x", module: "ghost" }),
        /introuvable — cibles du projet/u,
      );
      service(dest, { name: "dup" });
      assert.throws(() => service(dest, { name: "dup" }), /déjà référencé/u);
    });

    it("nom en double : refus SANS toucher au projet", () => {
      const dest = path.join(tmp, "svcintact");
      scaffold(dest, { name: "svcintact", preset: "minimal" });
      service(dest, { name: "billing" });
      const before = snapshotTree(dest);
      assert.throws(
        () => service(dest, { name: "billing" }),
        /déjà référencé/u,
      );
      assertTreeUnchanged(before, dest);
    });

    it("parseCreateArgv : --module --description", () => {
      const p = parseCreateArgv(
        argv(
          "create",
          "service",
          "billing",
          "--module",
          "@x/shop",
          "--description",
          "Facturation",
        ),
      );
      assert.notProperty(p, "error");
      const req = p as Exclude<typeof p, { error: string }>;
      assert.equal(req.type, "service");
      assert.deepInclude(req.answers, {
        name: "billing",
        module: "@x/shop",
        description: "Facturation",
      });
    });
  });

  describe("moteur — create module (in-project, workspace npm)", () => {
    /** Rend un module dans une app déjà scaffoldée. */
    const mod = (
      from: string,
      answers: Record<string, string | boolean>,
      force = false,
    ) => runScaffold({ type: "module", answers, dir: from, force }, version);

    /** App de fixture — le module se pose DEDANS (comme en usage réel). */
    const app = (name: string, preset = "complete"): string => {
      const dest = path.join(tmp, name);
      scaffold(dest, { name, preset, frontend: "none" });
      return dest;
    };

    it("le code rendu n'affirme aucun type — module, service du module, service ajouté", () => {
      const dest = app("mapp");
      const r = mod(dest, { name: "blog", controller: "none", service: true });
      assertTypeSound(r.dest);
      const s = runScaffold(
        {
          type: "service",
          answers: { name: "billing", module: "blog" },
          dir: dest,
          force: false,
        },
        version,
      );
      assertTypeSound(s.dest);
    });

    it("pose la coquille : package npm, build, config Zod, docs, tests", () => {
      const dest = app("mapp");
      const r = mod(dest, { name: "blog", controller: "none" });
      for (const f of [
        "package.json",
        "tsconfig.json",
        "rolldown.config.ts",
        "vitest.config.ts",
        "index.ts",
        "README.md",
        path.join("docs", "index.md"),
        path.join("nodefony", "config", "config.ts"),
        path.join("nodefony", "config", "defineModuleConfig.ts"),
        path.join("nodefony", "src", "errors", "BlogError.ts"),
        path.join("tests", "blog.test.ts"),
      ]) {
        assert.isTrue(existsSync(path.join(r.dest, f)), `manque ${f}`);
      }
      assert.equal(r.dest, path.join(dest, "modules", "blog"));
      assertNoEtaResidue(r.dest);
    });

    it("nomme le paquet d'après l'app (@<app>/<module>) et le rend chargeable", () => {
      const dest = app("mapp");
      const r = mod(dest, { name: "blog", controller: "none" });
      const pkg = readJson(path.join(r.dest, "package.json"));
      assert.equal(pkg["name"] as unknown as string, "@mapp/blog");
      // Qui bâtit sait se nettoyer — le `clean` de l'app le délègue ici.
      assert.include(pkg["scripts"]!["clean"], "rmSync('dist'");
      assert.equal(pkg["main"] as unknown as string, "dist/index.js");
      // Le Kernel importe le module PAR SON NOM → le nom du paquet et l'entrée
      // du manifeste doivent être le MÊME identifiant.
      const config = readFileSync(
        path.join(dest, "nodefony.config.ts"),
        "utf8",
      );
      assert.include(config, 'use("@mapp/blog", {})');
    });

    it("déclare le workspace npm et chaîne les scripts de l'app", () => {
      const dest = app("mapp");
      mod(dest, { name: "blog", controller: "none" });
      const pkg = JSON.parse(
        readFileSync(path.join(dest, "package.json"), "utf8"),
      ) as { workspaces: string[]; scripts: Record<string, string> };
      assert.include(pkg.workspaces, "modules/*");
      // Sans ce chaînage, le module ne serait ni construit, ni typé, ni testé.
      assert.include(pkg.scripts["build"], "--workspaces");
      assert.include(pkg.scripts["typecheck"], "--workspaces");
      assert.include(pkg.scripts["test"], "--workspaces");
      // Sans lui, `npm run clean` de l'app laisse le dist de chaque module.
      assert.include(pkg.scripts["clean"], "--workspaces");
      // Le build des modules passe AVANT celui de l'app.
      assert.isTrue(
        pkg.scripts["build"]!.indexOf("--workspaces") <
          pkg.scripts["build"]!.indexOf("rolldown"),
      );
    });

    it("est idempotent : un 2ᵉ module ne duplique ni workspace ni chaînage", () => {
      const dest = app("mapp");
      mod(dest, { name: "blog", controller: "none" });
      const first = JSON.parse(
        readFileSync(path.join(dest, "package.json"), "utf8"),
      ) as { scripts: Record<string, string> };
      mod(dest, { name: "shop", controller: "none" });
      const pkg = JSON.parse(
        readFileSync(path.join(dest, "package.json"), "utf8"),
      ) as { workspaces: string[]; scripts: Record<string, string> };
      assert.deepEqual(pkg.workspaces, ["modules/*"]);
      for (const script of ["build", "typecheck", "test"]) {
        assert.equal(
          (pkg.scripts[script]!.match(/--workspaces/gu) ?? []).length,
          1,
          `script ${script} chaîné deux fois`,
        );
        // Le 2ᵉ passage n'a PAS touché aux scripts déjà chaînés.
        assert.equal(pkg.scripts[script], first.scripts[script]);
      }
      const config = readFileSync(
        path.join(dest, "nodefony.config.ts"),
        "utf8",
      );
      assert.include(config, 'use("@mapp/blog", {})');
      assert.include(config, 'use("@mapp/shop", {})');
    });

    /**
     * Le layout des modules se CONSTATE dans les workspaces du dépôt.
     *
     * Motif : le dépôt du framework range ses paquets dans
     * `src/packages/@nodefony/*` — la commande y visait quand même `modules/`,
     * si bien que l'auteur écrivait à la main le squelette que sa propre
     * commande produit. Un générateur qui ne sert pas le dépôt qui le publie
     * dérive sans que personne le voie.
     */
    describe("monorepo de paquets scopés (le dépôt hérite de son générateur)", () => {
      /** App de fixture RE-DÉCLARÉE en monorepo de paquets, avec témoins. */
      const mono = (name: string): string => {
        const dest = app(name);
        const manifestPath = path.join(dest, "package.json");
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
          workspaces?: string[];
          scripts?: Record<string, string>;
          version?: string;
        };
        manifest.workspaces = ["src/packages/@acme/*", "src/modules/*"];
        manifest.version = "7.3.1";
        manifest.scripts = { ...manifest.scripts, build: "turbo run build" };
        // Les métadonnées que la racine d'un dépôt porte, et qu'un paquet
        // publié doit reprendre — sinon il part sur npm sans licence.
        Object.assign(manifest, {
          license: "Apache-2.0",
          author: "Acme <dev@acme.test>",
          engines: { node: ">=24.0.0" },
          repository: { type: "git", url: "git+https://example.test/acme.git" },
        });
        writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
        writeFileSync(path.join(dest, "LICENSE"), "Texte de la licence\n");
        // AGENTS.md ÉCRIT À LA MAIN — celui d'un dépôt, pas d'une app générée.
        writeFileSync(path.join(dest, "AGENTS.md"), "# le mien\n");
        return dest;
      };

      /** Paquet frère déjà publié, à la version VERROUILLÉE du dépôt. */
      const sibling = (dest: string, version: string): void => {
        const dir = path.join(dest, "src", "packages", "@acme", "core");
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          path.join(dir, "package.json"),
          `${JSON.stringify({ name: "@acme/core", version }, null, 2)}\n`,
        );
      };

      /**
       * Motif : né dans le dépôt du framework, `@nodefony/ai` sortait en
       * `10.0.0` — la version de la RACINE, qui est celle de l'application de
       * développement — quand tous ses frères publiés étaient verrouillés en
       * `10.0.0-beta.3`. Un paquet hors du verrou casse la publication de N
       * paquets à la même version. La version d'un paquet suit ses FRÈRES ; la
       * racine ne sert qu'à défaut d'en avoir.
       */
      it("la version suit les paquets FRÈRES, pas la racine, quand ils existent", () => {
        const dest = mono("mono");
        sibling(dest, "7.4.0-beta.2");
        const r = mod(dest, { name: "blog", controller: "none" });
        const pkg = readJson(path.join(r.dest, "package.json"));
        assert.equal(pkg["version"] as unknown as string, "7.4.0-beta.2");
      });

      /**
       * Motif : le paquet né de la commande n'avait ni licence, ni dépôt, ni
       * moteurs, ni condition `nodefony-source` — il a fallu le recomposer à la
       * main sur le modèle d'un frère. Sans la condition, un frère qui le
       * consomme EN SOURCE (`customConditions`) ne le résout plus tant qu'il
       * n'est pas bâti (TS2307) : la course de build que la condition existe
       * pour éviter.
       */
      it("naît avec la surface d'un paquet publié : condition source, licence, dépôt, moteurs", () => {
        const dest = mono("mono");
        const r = mod(dest, { name: "blog", controller: "none" });
        const pkg = JSON.parse(
          readFileSync(path.join(r.dest, "package.json"), "utf8"),
        ) as Record<string, unknown>;
        assert.deepEqual(pkg["exports"], {
          ".": {
            "nodefony-source": "./index.ts",
            types: "./dist/types/index.d.ts",
            import: "./dist/index.js",
            default: "./dist/index.js",
          },
          "./package.json": "./package.json",
        });
        assert.equal(pkg["license"], "Apache-2.0");
        assert.equal(pkg["author"], "Acme <dev@acme.test>");
        assert.deepEqual(pkg["engines"], { node: ">=24.0.0" });
        assert.deepEqual(pkg["repository"], {
          type: "git",
          url: "git+https://example.test/acme.git",
          directory: "src/packages/@acme/blog",
        });
        assert.deepEqual(pkg["publishConfig"], { access: "public" });
        const tsconfig = JSON.parse(
          readFileSync(path.join(r.dest, "tsconfig.json"), "utf8"),
        ) as { compilerOptions: { customConditions?: string[] } };
        assert.deepEqual(tsconfig.compilerOptions.customConditions, [
          "nodefony-source",
        ]);
        assert.equal(
          readFileSync(path.join(r.dest, "LICENSE"), "utf8"),
          "Texte de la licence\n",
        );
        assert.isTrue(existsSync(path.join(r.dest, ".gitignore")));
      });

      /**
       * Motif payé en CI (#84) : `@nodefony/notification`, né de la commande
       * dans le dépôt du framework, a été refusé par la garde de publication —
       * la racine porte `LICENSE.txt` (seul `LICENSE` était cherché) et une URL
       * `git://` (recopiée telle quelle, morte depuis 2022).
       */
      it("hérite d'une licence sous un AUTRE nom reconnu par npm, et d'une URL de dépôt publiable", () => {
        const dest = mono("mono");
        rmSync(path.join(dest, "LICENSE"));
        writeFileSync(path.join(dest, "LICENSE.txt"), "Texte en .txt\n");
        const manifestPath = path.join(dest, "package.json");
        const manifest = readJson(manifestPath);
        manifest["repository"] = {
          type: "git",
          url: "git://example.test/acme.git",
        };
        writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
        const r = mod(dest, { name: "blog", controller: "none" });
        assert.equal(
          readFileSync(path.join(r.dest, "LICENSE.txt"), "utf8"),
          "Texte en .txt\n",
        );
        assert.deepEqual(
          readJson(path.join(r.dest, "package.json"))["repository"],
          {
            type: "git",
            url: "git+https://example.test/acme.git",
            directory: "src/packages/@acme/blog",
          },
        );
      });

      it("reconnaît les MÊMES noms de licence que la garde de publication", async () => {
        // Chemin CALCULÉ : la cible vit hors de ce paquet (cf imageCheck.test.ts).
        const cible = new URL(
          "../../../../scripts/release/release-core.mjs",
          import.meta.url,
        ).href;
        const depot: unknown = await import(cible);
        const names =
          typeof depot === "object" &&
          depot !== null &&
          "FICHIERS_LICENCE" in depot
            ? depot.FICHIERS_LICENCE
            : undefined;
        assert.deepEqual(names, [...LICENSE_FILE_NAMES]);
      });

      it("le code rendu du paquet n'affirme aucun type", () => {
        const dest = mono("mono");
        const r = mod(dest, {
          name: "blog",
          controller: "none",
          service: true,
        });
        assertTypeSound(r.dest);
      });

      it("pose le module dans le dossier DÉCLARÉ, sous le scope déclaré", () => {
        const dest = mono("mono");
        const r = mod(dest, { name: "blog", controller: "none" });
        assert.equal(
          r.dest,
          path.join(dest, "src", "packages", "@acme", "blog"),
        );
        const pkg = readJson(path.join(r.dest, "package.json"));
        assert.equal(pkg["name"] as unknown as string, "@acme/blog");
        assertNoEtaResidue(r.dest);
      });

      it("le module naît PUBLIABLE : exports, types générés, files, déclarations", () => {
        const dest = mono("mono");
        const r = mod(dest, { name: "blog", controller: "none" });
        const pkg = readJson(path.join(r.dest, "package.json"));
        // Les types pointent du GÉNÉRÉ — jamais un .d.ts écrit à la main.
        assert.equal(
          pkg["types"] as unknown as string,
          "./dist/types/index.d.ts",
        );
        assert.deepEqual(pkg["files"] as unknown as string[], ["dist", "docs"]);
        assert.isUndefined(
          pkg["private"],
          "un paquet publiable n'est pas privé",
        );
        // Sans paquet frère, la version suit la RACINE : les paquets d'un dépôt
        // avancent ensemble, ils ne démarrent pas chacun à 0.1.0.
        assert.equal(pkg["version"] as unknown as string, "7.3.1");
        assert.include(pkg["scripts"]!["build"], "tsconfig.declarations.json");
        // Son dist PART sur npm : sans `clean`, un fichier dont la source a
        // disparu y survit à chaque « clean && build » et se publie.
        assert.include(pkg["scripts"]!["clean"], "rmSync('dist'");
        for (const f of [
          "tsconfig.declarations.json",
          "tsconfig.tests.json",
          "CLAUDE.md",
          "MEMORY.md",
        ]) {
          assert.isTrue(existsSync(path.join(r.dest, f)), `manque ${f}`);
        }
      });

      /**
       * Motif payé en CI : `@nodefony/devkit`, né de cette commande, ne
       * déclarait ses frères qu'en `peerDependencies`. Or un orchestrateur de
       * monorepo (turbo, nx) construit son graphe sur `dependencies` +
       * `devDependencies` : sans arête, le module se construisait AVANT
       * `nodefony`, et son `rolldown.config.ts` importait un
       * `nodefony/bundler` qui n'existait pas encore. Quatre workflows rouges,
       * le même `Cannot find module … dist/node/bundler/index.js`.
       *
       * Ne vaut QUE pour un paquet du dépôt : dans une application, `nodefony`
       * vient de npm déjà construit — il n'y a rien à ordonner.
       */
      it("déclare ses frères LOCAUX en devDependencies (l'ordre de build en dépend)", () => {
        const dest = mono("mono");
        const r = mod(dest, { name: "blog", controller: "none" });
        const pkg = readJson(path.join(r.dest, "package.json"));
        const peer = pkg["peerDependencies"] ?? {};
        const dev = pkg["devDependencies"] ?? {};
        const locaux = Object.keys(peer).filter(
          (n) => n === "nodefony" || n.startsWith("@nodefony/"),
        );
        assert.isNotEmpty(
          locaux,
          "un module Nodefony dépend au minimum de `nodefony`",
        );
        for (const nom of locaux) {
          assert.property(
            dev,
            nom,
            `« ${nom} » est un workspace du dépôt cité en peerDependencies mais absent des devDependencies : turbo ne verra aucune arête et pourra construire ce module AVANT lui`,
          );
        }
      });

      it("ne touche NI aux workspaces NI aux scripts d'un dépôt qui les déclare", () => {
        const dest = mono("mono");
        mod(dest, { name: "blog", controller: "none" });
        const pkg = JSON.parse(
          readFileSync(path.join(dest, "package.json"), "utf8"),
        ) as { workspaces: string[]; scripts: Record<string, string> };
        assert.deepEqual(pkg.workspaces, [
          "src/packages/@acme/*",
          "src/modules/*",
        ]);
        // Un dépôt établi a sa propre chaîne (turbo, nx…) : la doubler la casse.
        assert.equal(pkg.scripts["build"], "turbo run build");
        assert.notInclude(pkg.scripts["build"], "--workspaces");
      });

      it("n'écrase JAMAIS l'AGENTS.md de la racine (il est écrit à la main)", () => {
        const dest = mono("mono");
        mod(dest, { name: "blog", controller: "none" });
        assert.equal(
          readFileSync(path.join(dest, "AGENTS.md"), "utf8"),
          "# le mien\n",
        );
      });

      it("le manifeste reçoit le module, et le commentaire nomme le BON dossier", () => {
        const dest = mono("mono");
        mod(dest, { name: "blog", controller: "none" });
        const config = readFileSync(
          path.join(dest, "nodefony.config.ts"),
          "utf8",
        );
        assert.include(config, 'use("@acme/blog", {})');
        assert.include(config, "src/packages/@acme/");
        assert.notInclude(config, "(modules/) — créé par");
      });

      /**
       * Motif : le dépôt du framework déclare DEUX dossiers de modules — les
       * paquets publiés (`src/packages/@nodefony/*`) et les modules applicatifs
       * (`src/modules/*`, `mediasoup`). La commande ne savait créer que dans le
       * premier, et `--dir src/modules` était lu SANS EFFET : le module partait
       * dans `src/packages/` sans un mot, alors que l'aide promettait « dossier
       * cible ». L'auteur écrivait donc à la main ce que la commande produit.
       */
      describe("--dir choisit le dossier de workspaces (target)", () => {
        const modIn = (dest: string, target: string) =>
          runScaffold(
            {
              type: "module",
              answers: { name: "blog", controller: "none" },
              dir: dest,
              force: false,
              target,
            },
            version,
          );

        it("--dir src/modules : naît PRIVÉ dans src/modules, sous le scope du dépôt", () => {
          const dest = mono("mono");
          const r = modIn(dest, path.join(dest, "src", "modules"));
          assert.equal(r.dest, path.join(dest, "src", "modules", "blog"));
          const pkg = readJson(path.join(r.dest, "package.json"));
          assert.equal(pkg["name"] as unknown as string, "@acme/blog");
          assert.equal(pkg["private"] as unknown as boolean, true);
          assert.isFalse(
            existsSync(path.join(dest, "src", "packages", "@acme", "blog")),
            "rien ne doit naître dans le dossier par défaut",
          );
          assert.include(
            readFileSync(path.join(dest, "nodefony.config.ts"), "utf8"),
            'use("@acme/blog", {})',
          );
        });

        it("module privé DANS un dépôt de paquets : l'AGENTS.md écrit à la main reste intact", () => {
          const dest = mono("mono");
          modIn(dest, path.join(dest, "src", "modules"));
          assert.equal(
            readFileSync(path.join(dest, "AGENTS.md"), "utf8"),
            "# le mien\n",
          );
        });

        /**
         * Motif : dans le dépôt du framework, `@nodefony/realtime` et
         * `@nodefony/frontend` sont des WORKSPACES, pas des dépendances de la
         * racine. La commande ne lisait que les dépendances : `--controller
         * realtime` était refusé (« absent de l'app »), et `create front`
         * AJOUTAIT au package.json racine une dépendance vers un paquet qui y
         * vit déjà — plus une seconde entrée au manifeste `modules`.
         */
        it("brique fournie par un WORKSPACE : atteignable, la racine n'est pas touchée", () => {
          const dest = mono("mono");
          const manifestPath = path.join(dest, "package.json");
          const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
            dependencies?: Record<string, string>;
            devDependencies?: Record<string, string>;
          };
          for (const block of [
            manifest.dependencies,
            manifest.devDependencies,
          ]) {
            if (block) {
              delete block["@nodefony/realtime"];
              delete block["@nodefony/frontend"];
            }
          }
          writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
          for (const [dir, name] of [
            ["realtime", "@nodefony/realtime"],
            ["frontend", "@nodefony/frontend"],
          ] as const) {
            const ws = path.join(dest, "src", "modules", dir);
            mkdirSync(ws, { recursive: true });
            writeFileSync(
              path.join(ws, "package.json"),
              `${JSON.stringify({ name }, null, 2)}\n`,
            );
          }
          const before = readFileSync(manifestPath, "utf8");
          const configBefore = readFileSync(
            path.join(dest, "nodefony.config.ts"),
            "utf8",
          );
          const r = runScaffold(
            {
              type: "module",
              answers: {
                name: "blog",
                controller: "realtime",
                frontend: "react",
              },
              dir: dest,
              force: false,
              target: path.join(dest, "src", "modules"),
            },
            version,
          );
          assert.equal(r.dest, path.join(dest, "src", "modules", "blog"));
          const after = JSON.parse(readFileSync(manifestPath, "utf8")) as {
            dependencies?: Record<string, string>;
          };
          assert.notProperty(
            after.dependencies ?? {},
            "@nodefony/frontend",
            "le paquet vit dans un workspace : la racine n'a pas à le déclarer",
          );
          assert.equal(
            (before.match(/"@nodefony\/realtime"/gu) ?? []).length,
            (
              readFileSync(manifestPath, "utf8").match(
                /"@nodefony\/realtime"/gu,
              ) ?? []
            ).length,
          );
          // Le manifeste ne reçoit QUE le module neuf — aucune seconde entrée
          // `@nodefony/frontend`.
          const configAfter = readFileSync(
            path.join(dest, "nodefony.config.ts"),
            "utf8",
          );
          assert.equal(
            (configAfter.match(/"@nodefony\/frontend"/gu) ?? []).length,
            (configBefore.match(/"@nodefony\/frontend"/gu) ?? []).length,
          );
          // Racine d'un monorepo ÉTABLI : ni l'AGENTS.md écrit à la main, ni la
          // chaîne de build (turbo) ne sont réécrits par le front du module.
          assert.equal(
            readFileSync(path.join(dest, "AGENTS.md"), "utf8"),
            "# le mien\n",
          );
          const scripts = (
            JSON.parse(readFileSync(manifestPath, "utf8")) as {
              scripts: Record<string, string>;
            }
          ).scripts;
          assert.equal(scripts["build"], "turbo run build");
          assert.isTrue(
            (r.notes ?? []).some((n) => n.includes("NON modifié")),
            "le scaffold DIT qu'il n'a pas touché au build racine",
          );
        });

        it("dossier non déclaré : refusé AVANT tout fichier, dossiers possibles nommés", () => {
          const dest = mono("mono");
          assert.throws(
            () => modIn(dest, path.join(dest, "src", "ailleurs")),
            /src\/packages\/@acme, src\/modules/u,
          );
          assert.isFalse(
            existsSync(path.join(dest, "src", "ailleurs", "blog")),
          );
          assert.isFalse(
            existsSync(path.join(dest, "src", "packages", "@acme", "blog")),
          );
        });
      });

      /**
       * Motif (#1036) : `@nodefony/langchain`, né de `create module --dir
       * src/modules` DANS le dépôt du framework, a pris quatre rouges de CI
       * corrigés à la main — turbo le bâtissait avant le cœur (pairs seuls),
       * et trois gates du dépôt refusaient sa config : rigueur `tsconfig`
       * (`tsconfigStrictness`), cache de transformation (`vitestPerfPreset`),
       * garde des dossiers temporaires (`vitest-tmp-guard`).
       *
       * Le dépôt se reconnaît au socle Vitest posé à sa racine — ce que le
       * gabarit importe —, jamais à son nom : un autre monorepo et une
       * application gardent le gabarit d'aujourd'hui.
       */
      describe("dépôt du FRAMEWORK : le module naît conforme à ses gates", () => {
        /** Options exigées par `tsconfigStrictness` dans un tsconfig du dépôt. */
        const REPO_STRICTNESS = {
          noUncheckedIndexedAccess: true,
          exactOptionalPropertyTypes: true,
          isolatedModules: true,
          noUncheckedSideEffectImports: true,
          allowUnreachableCode: false,
          allowUnusedLabels: false,
        } as const;

        /** Monorepo qui porte le socle Vitest du dépôt du framework. */
        const frameworkRepo = (name: string): string => {
          const dest = mono(name);
          const socle = path.join(dest, "scripts", "test", "vitest");
          mkdirSync(socle, { recursive: true });
          writeFileSync(path.join(socle, "perf.ts"), "export {};\n");
          writeFileSync(path.join(socle, "tmp-guard.ts"), "export {};\n");
          return dest;
        };

        const compilerOptions = (dir: string, file = "tsconfig.json") =>
          (
            JSON.parse(readFileSync(path.join(dir, file), "utf8")) as {
              compilerOptions: Record<string, unknown>;
              include?: string[];
            }
          ).compilerOptions;

        it("paquet PUBLIABLE : rigueur du dépôt, socle Vitest, tests typés depuis la racine", () => {
          const dest = frameworkRepo("fw");
          const r = mod(dest, { name: "blog", controller: "none" });
          assert.equal(
            r.dest,
            path.join(dest, "src", "packages", "@acme", "blog"),
          );
          assert.deepInclude(compilerOptions(r.dest), REPO_STRICTNESS);
          const vitest = readFileSync(
            path.join(r.dest, "vitest.config.ts"),
            "utf8",
          );
          assert.include(
            vitest,
            'import { transformCache } from "../../../../scripts/test/vitest/perf.ts";',
          );
          assert.include(
            vitest,
            'import { tmpGuard } from "../../../../scripts/test/vitest/tmp-guard.ts";',
          );
          assert.match(vitest, /globalSetup:\s*tmpGuard\(/u);
          assert.include(vitest, "...transformCache");
          // `vitest.config.ts` importe hors du paquet : sans `rootDir` à la
          // racine, le typecheck des tests lève TS6059.
          assert.deepInclude(compilerOptions(r.dest, "tsconfig.tests.json"), {
            rootDir: "../../../..",
            allowImportingTsExtensions: true,
          });
          assertNoEtaResidue(r.dest);
        });

        it('module PRIVÉ (--dir src/modules) : frères en devDependencies "*", rigueur, socle', () => {
          const dest = frameworkRepo("fw");
          const r = runScaffold(
            {
              type: "module",
              answers: { name: "blog", controller: "none" },
              dir: dest,
              force: false,
              target: path.join(dest, "src", "modules"),
            },
            version,
          );
          assert.equal(r.dest, path.join(dest, "src", "modules", "blog"));
          const pkg = readJson(path.join(r.dest, "package.json"));
          const peers = Object.keys(pkg["peerDependencies"] ?? {});
          assert.isNotEmpty(peers);
          // turbo ordonne sur dependencies + devDependencies, jamais sur les
          // pairs : chaque frère local doit y avoir son arête.
          for (const nom of peers) {
            assert.equal(
              pkg["devDependencies"]?.[nom],
              "*",
              `devDependencies.${nom}`,
            );
          }
          assert.deepInclude(compilerOptions(r.dest), REPO_STRICTNESS);
          const tsconfig = JSON.parse(
            readFileSync(path.join(r.dest, "tsconfig.json"), "utf8"),
          ) as { include: string[] };
          // Son import du socle sort du module (rootDir `./`) : TS6059.
          assert.notInclude(tsconfig.include, "vitest.config.ts");
          const vitest = readFileSync(
            path.join(r.dest, "vitest.config.ts"),
            "utf8",
          );
          assert.include(vitest, '"../../../scripts/test/vitest/tmp-guard.ts"');
          assert.match(vitest, /globalSetup:\s*tmpGuard\(/u);
          assert.include(vitest, "...transformCache");
          assertNoEtaResidue(r.dest);
        });

        it("sans le socle (autre monorepo, application) : le gabarit d'aujourd'hui", () => {
          const cases = [
            mod(mono("autre"), { name: "blog", controller: "none" }).dest,
            mod(app("plain"), { name: "blog", controller: "none" }).dest,
          ];
          for (const dir of cases) {
            const options = compilerOptions(dir);
            // `noUncheckedIndexedAccess` suit l'application qui héberge le
            // module (#885) ; les cinq autres restent propres au dépôt.
            assert.propertyVal(options, "noUncheckedIndexedAccess", true, dir);
            for (const name of Object.keys(REPO_STRICTNESS)) {
              if (name === "noUncheckedIndexedAccess") continue;
              assert.notProperty(options, name, `${dir} : ${name}`);
            }
            const vitest = readFileSync(
              path.join(dir, "vitest.config.ts"),
              "utf8",
            );
            assert.notInclude(vitest, "tmpGuard");
            assert.notInclude(vitest, "transformCache");
            assertNoEtaResidue(dir);
          }
          // Le module PRIVÉ d'une application ne déclare aucune devDependency
          // vers le framework : il vient de npm, déjà bâti.
          const plain = readJson(path.join(cases[1]!, "package.json"));
          assert.isUndefined(plain["devDependencies"]);
          assert.include(
            (
              JSON.parse(
                readFileSync(path.join(cases[1]!, "tsconfig.json"), "utf8"),
              ) as { include: string[] }
            ).include,
            "vitest.config.ts",
          );
        });
      });
    });

    it("délègue le controller au scaffold controller (0 template dupliqué)", () => {
      const dest = app("mapp");
      const r = mod(dest, { name: "blog", controller: "hello" });
      const ctrl = path.join(
        r.dest,
        "nodefony",
        "controllers",
        "BlogController.ts",
      );
      assert.isTrue(existsSync(ctrl), "controller non rendu dans le module");
      // Câblé dans l'index DU MODULE (pas dans celui de l'app).
      const index = readFileSync(path.join(r.dest, "index.ts"), "utf8");
      assert.include(index, "@controllers([BlogController])");
      assert.notInclude(
        readFileSync(path.join(dest, "index.ts"), "utf8"),
        "BlogController",
      );
      assert.deepInclude(r.notes ?? [], "GET  /api/blog");
    });

    it("service et commande CLI : posés à la demande, jamais imposés", () => {
      const dest = app("mapp");
      const withAll = mod(dest, {
        name: "blog",
        controller: "none",
        service: true,
        command: true,
      });
      assert.isTrue(
        existsSync(
          path.join(withAll.dest, "nodefony", "service", "BlogService.ts"),
        ),
      );
      assert.isTrue(
        existsSync(
          path.join(withAll.dest, "nodefony", "command", "HelloCommand.ts"),
        ),
      );
      const index = readFileSync(path.join(withAll.dest, "index.ts"), "utf8");
      assert.include(index, "@services([BlogService])");
      assert.include(index, "this.addCommand(HelloCommand)");

      // Le service et la commande générés doivent porter les DEUX noms cohérents :
      // `@injectable()` nomme la CLASSE, `super("blog", …)` la clé du conteneur —
      // et la commande doit demander le service par cette CLÉ, pas par la classe.
      const svc = readFileSync(
        path.join(withAll.dest, "nodefony", "service", "BlogService.ts"),
        "utf8",
      );
      assert.include(svc, "@injectable()");
      // Même règle que pour `create service` : le hook de démarrage d'un service
      // s'appelle `init`. Le kernel ne cherche que celui-là — une `initialize`
      // rendue ici serait du code mort silencieux dans CHAQUE module généré.
      assert.include(svc, "async init(): Promise<this>");
      assert.notMatch(
        svc,
        /\basync initialize\s*\(/u,
        "le service du module rend une méthode `initialize` — jamais appelée",
      );
      // Vise le CODE, pas la prose. Le fichier généré DOCUMENTE les deux noms en
      // commentaire (« super("blog", …) ») : un `include('"blog"')` — et même un
      // `/super\(\s*"blog",/` — reste donc vert avec un `super()` cassé, en
      // matchant le commentaire. Constaté en tentant de mettre ce test en rouge.
      // On ancre sur ce que la prose ne contient pas : l'argument suivant.
      assert.match(
        svc,
        /super\(\s*"blog",\s*module\.container/,
        "le service doit s'enregistrer sous sa clé conteneur",
      );
      const cmd = readFileSync(
        path.join(withAll.dest, "nodefony", "command", "HelloCommand.ts"),
        "utf8",
      );
      assert.include(
        cmd,
        'get("blog")',
        "la commande doit résoudre le service par sa CLÉ conteneur",
      );

      // Aucune balise de template ne doit fuiter dans le code livré — cas réel :
      // un fichier ajouté au scaffold mais jamais passé au moteur (copié tel
      // quel) partirait chez l'utilisateur avec ses `<% %>` en clair.
      //
      // ⚠️ Portée exacte, vérifiée : ce contrôle N'ATTRAPE PAS une variable mal
      // nommée — Eta rend `<%= it.typo %>` en chaîne VIDE, sans lever. Une faute
      // de nom produit donc un trou silencieux dans le fichier généré, que rien
      // ici ne voit. (Le vrai filet contre ça = les assertions de contenu
      // ci-dessus, qui exigent les chaînes attendues.)
      for (const [file, src] of [
        ["index.ts", index],
        ["BlogService.ts", svc],
        ["HelloCommand.ts", cmd],
      ] as const) {
        assert.notMatch(
          src,
          /<%|%>/,
          `${file} contient une balise de template non rendue`,
        );
      }

      const bare = mod(dest, {
        name: "shop",
        controller: "none",
        service: false,
        command: false,
      });
      assert.isFalse(existsSync(path.join(bare.dest, "nodefony", "service")));
      assert.isFalse(existsSync(path.join(bare.dest, "nodefony", "command")));
      const bareIndex = readFileSync(path.join(bare.dest, "index.ts"), "utf8");
      assert.notInclude(bareIndex, "@services");
      assert.notInclude(bareIndex, "addCommand");
    });

    it("AGENTS.md du module : TOUJOURS rendu — « le plus proche gagne »", () => {
      const plain = app("plain");
      // Même un projet SANS aucun fichier IA à la racine y a droit : la
      // condition historique (CLAUDE.md racine, que create app ne créait
      // jamais) rendait ces templates morts.
      rmSync(path.join(plain, "CLAUDE.md"), { force: true });
      rmSync(path.join(plain, "AGENTS.md"), { force: true });
      const r = mod(plain, { name: "blog", controller: "none" });
      const agents = readFileSync(path.join(r.dest, "AGENTS.md"), "utf8");
      assert.include(agents, "@plain/blog");
      assert.include(agents, "proche gagne");
      assert.include(agents, "source unique des défauts");
      // Les savoirs fondamentaux, portés AUSSI au niveau module (le fichier
      // le plus proche est celui que l'agent lit) : DI prototypal, isomorphisme,
      // et l'ajout d'un service — la liste des ajouts d'un module couvrait
      // controller/front/command, jamais le service, alors qu'il s'y ajoute
      // exactement pareil (et se câble dans le `@services([…])`).
      assert.include(agents, "PROTOTYPAL");
      assert.include(agents, "RequestContext.getScope()");
      assert.include(agents, 'scope: "request"');
      assert.include(agents, "nodefony/docs/service.md");
      assert.include(agents, "nodefony/docs/client.md");
      assert.include(agents, "nodefony create service");
      assert.include(agents, "extends Service");
      assert.include(agents, "--kind realtime --module blog");
      // Sans controller demandé, l'inventaire n'en promet aucun.
      assert.notInclude(agents, "BlogController");
      // L'ancien couple est fusionné dedans — plus jamais généré.
      assert.isFalse(existsSync(path.join(r.dest, "CLAUDE.md")));
      assert.isFalse(existsSync(path.join(r.dest, "MEMORY.md")));
    });

    it("config du module : le schéma Zod porte les défauts, le registre le type", () => {
      const dest = app("mapp");
      const r = mod(dest, { name: "blog", controller: "none" });
      const config = readFileSync(
        path.join(r.dest, "nodefony", "config", "config.ts"),
        "utf8",
      );
      assert.include(config, "export const blogConfigSchema");
      assert.include(config, "blogConfigSchema.parse({})");
      const builder = readFileSync(
        path.join(r.dest, "nodefony", "config", "defineModuleConfig.ts"),
        "utf8",
      );
      // Le builder VALIDE, il ne porte aucune valeur (règle d'or ADR-0006).
      assert.include(builder, "export function defineBlogConfig");
      assert.notInclude(builder, ".default(");
      const index = readFileSync(path.join(r.dest, "index.ts"), "utf8");
      assert.include(index, 'declare module "nodefony"');
      // Le schéma est PUBLIÉ au Kernel : c'est par `configSchema()` qu'il
      // applique un nom court `.meta({ env })`. Sans elle, la variable se
      // montrait dans `nodefony env` sans jamais être lue au démarrage.
      assert.match(
        index,
        /override configSchema\(\): unknown \{\s+return blogConfigJsonSchema\(\);/u,
      );
      // Le préfixe `I` fait partie de l'assertion : la convention du dépôt veut
      // les interfaces préfixées, et ce nom est une surface PUBLIÉE — il entre
      // dans les `.d.ts` du module et dans l'autocomplétion de qui l'installe.
      assert.include(index, '"@mapp/blog": IBlogConfigInput;');
      // …et il est ré-exporté, sinon le `nodefony.config.ts` de l'application
      // ne peut pas le nommer pour faire entrer l'augmentation dans son programme.
      assert.include(
        index,
        'export type { IBlogConfigInput } from "./nodefony/config/config";',
      );
    });

    it("refuse un module qui existe déjà (sauf --force)", () => {
      const dest = app("mapp");
      mod(dest, { name: "blog", controller: "none" });
      assert.throws(
        () => mod(dest, { name: "blog", controller: "none" }),
        /existe déjà/u,
      );
    });

    it("refuse hors projet — avec le geste à faire", () => {
      assert.throws(
        () => mod(tmp, { name: "blog", controller: "none" }),
        /aucun projet Nodefony/u,
      );
    });

    it("refuse une brique absente de l'app plutôt que de générer du code mort", () => {
      // Preset minimal = ni realtime ni frontend dans l'app : un module ne peut
      // pas « ajouter » un paquet qui n'est pas installé.
      const dest = app("mini", "minimal");
      assert.throws(
        () => mod(dest, { name: "blog", controller: "realtime" }),
        /@nodefony\/realtime/u,
      );
      assert.throws(
        () => mod(dest, { name: "blog", frontend: "react" }),
        /@nodefony\/frontend/u,
      );
      // Rien n'a été écrit : la garde tombe AVANT le premier fichier.
      assert.isFalse(existsSync(path.join(dest, "modules", "blog")));
    });

    it("controller ET frontend cohabitent — la page ne réclame pas le nom du module", () => {
      // Régression mesurée sur un agent tiers : les deux scaffolds délégués
      // rendaient `<Pascal>Controller`. Avec le même nom, la commande échouait
      // sur ce qu'elle venait ELLE-MÊME d'écrire (« déjà référencé — choisis un
      // autre nom »), pour TOUT nom — donc `create module --frontend <fw>`
      // était inutilisable telle que l'`AGENTS.md` généré l'annonce.
      const dest = app("cohab");
      mod(dest, { name: "shop", controller: "hello", frontend: "vue" });
      const controllers = path.join(
        dest,
        "modules",
        "shop",
        "nodefony",
        "controllers",
      );
      assert.isTrue(existsSync(path.join(controllers, "ShopController.ts")));
      assert.isTrue(
        existsSync(path.join(controllers, "ShopPageController.ts")),
      );
      // La CLASSE diffère, l'URL reste courte : c'est le nom qui gênait, pas
      // la route (le controller du module vit sous /api/…).
      const page = readFileSync(
        path.join(controllers, "ShopPageController.ts"),
        "utf8",
      );
      assert.include(page, 'path: "/shop"');
    });

    it("spec module : questions JSON-able, défauts sûrs (contrat des 3 fronts)", () => {
      const [spec] = getScaffoldSpec("module");
      assert.equal(spec!.type, "module");
      const keys = spec!.questions.map((q) => q.key);
      assert.deepEqual(keys, [
        "name",
        "description",
        "controller",
        "service",
        "command",
        "frontend",
      ]);
      const answers = resolveAnswers(
        spec!,
        { name: "blog" },
        {
          hasCheckout: false,
        },
      );
      assert.deepEqual(answers, {
        name: "blog",
        description: "",
        controller: "hello",
        service: true,
        command: false,
        frontend: "none",
      });
      assert.throws(
        () =>
          resolveAnswers(spec!, { name: "Blog Post" }, { hasCheckout: false }),
        /kebab-case/u,
      );
    });
  });

  describe("moteur — create front (in-project)", () => {
    const front = (from: string, answers: Record<string, string | boolean>) =>
      runScaffold({ type: "front", answers, dir: from, force: false }, version);

    it("app complete SANS front : coquille + entry + controller + double wiring", () => {
      const dest = path.join(tmp, "fapp");
      scaffold(dest, { name: "fapp", preset: "complete", frontend: "none" });
      const r = front(dest, { name: "dashboard", frontend: "react" });
      for (const f of [
        path.join("frontend", "index.html"),
        path.join("frontend", "src", "main.tsx"),
        path.join("frontend", "src", "App.tsx"),
        path.join("nodefony", "controllers", "DashboardController.ts"),
        path.join("nodefony", "frontend", "registerDashboardEntry.ts"),
      ]) {
        assert.isTrue(existsSync(path.join(dest, f)), `manque ${f}`);
      }
      const index = readFileSync(path.join(dest, "index.ts"), "utf8");
      assert.include(index, "DashboardController");
      assert.match(index, /@controllers\(\[[^\]]*DashboardController\]\)/u);
      assert.include(index, "registerDashboardEntry(this);");
      assert.include(index, "override async onKernelBoot()");
      // Deps du framework ajoutées au package.json (catalogue unique) — le
      // framework front en dev, pour que `npm prune --omit=dev` le retire.
      const pkg = readJson(path.join(dest, "package.json"));
      assert.property(pkg["devDependencies"], "react");
      assert.notProperty(pkg["dependencies"], "react");
      assert.property(pkg["devDependencies"], "@vitejs/plugin-react");
      // Le fait REMONTE à la commande, qui installe (#652) : laissé dans une
      // note, React restait déclaré et absent, et `verify` échouait au
      // typecheck sur `Cannot find module 'react'`.
      assert.includeMembers(r.depsAdded ?? [], [
        "react",
        "@vitejs/plugin-react",
      ]);
      // Le controller de page rend l'entry du BON nom.
      const ctrl = readFileSync(
        path.join(dest, "nodefony", "controllers", "DashboardController.ts"),
        "utf8",
      );
      assert.include(ctrl, '"dashboard"');
      assert.include(ctrl, "renderDocument(");
      // Le nonce CSP de la requête est propagé au rendu (sans lui,
      // `script-src 'nonce-…'` bloque les balises émises). L'hôte, lui, ne
      // l'est plus : les balises vers Vite sont relatives à la page (#528) et
      // `renderDocument` ne prend plus que `(entryName, nonce?)` — un 3ᵉ
      // argument ne compilerait pas. Un gabarit est du code DISTRIBUÉ : ce
      // qu'il écrit, chaque application l'hérite.
      assert.include(ctrl, "this.context?.cspNonce");
      assert.notInclude(ctrl, "this.context?.domain");
      assert.include(ctrl, 'path: "/dashboard"');
      assertNoEtaResidue(dest);
    });

    it("app SANS front + create front vue : le typecheck VOIT les composants (#723)", () => {
      const dest = path.join(tmp, "fvue-tc");
      scaffold(dest, { name: "fvue-tc", preset: "complete", frontend: "none" });
      const r = front(dest, { name: "board", frontend: "vue" });
      const pkg = readJson(path.join(dest, "package.json"));
      assert.equal(
        pkg["scripts"]?.["typecheck"],
        "tsgo --noEmit && vue-tsc --noEmit -p tsconfig.json",
      );
      assert.property(pkg["devDependencies"], "vue-tsc");
      assert.include(r.depsAdded ?? [], "vue-tsc");
    });

    it("🔴 front dans un MODULE : `frontend:build` va au build de l'APP, jamais à celui du module", () => {
      // Commande de l'application (elle bâtit toutes les entrées, modules
      // compris) : posée dans le script du module, elle sortait en « unknown
      // command » et cassait le `npm run build` de l'application entière.
      const dest = path.join(tmp, "fmodbuild");
      scaffold(dest, {
        name: "fmodbuild",
        preset: "complete",
        frontend: "none",
      });
      runScaffold(
        {
          type: "module",
          answers: { name: "shop", controller: "none" },
          dir: dest,
          force: false,
        },
        version,
      );
      const r = front(dest, {
        name: "board",
        frontend: "svelte",
        module: "shop",
      });
      const mod = readJson(path.join(dest, "modules", "shop", "package.json"));
      assert.notInclude(mod["scripts"]?.["build"] ?? "", "frontend:build");
      // Le contrôle des composants, lui, est bien celui du MODULE.
      assert.include(
        mod["scripts"]?.["typecheck"] ?? "",
        "&& svelte-check --tsconfig ./tsconfig.json",
      );
      assert.include(
        readJson(path.join(dest, "package.json"))["scripts"]?.["build"] ?? "",
        "&& nodefony frontend:build",
      );
      assert.include(r.files, path.join("..", "..", "package.json"));
      // Le front du module importe des feuilles de style et une image : sans
      // `vite/client`, son `tsgo` les refusait (React, Angular — Vue et Svelte
      // ne passaient que par leur shim).
      assert.include(
        readFileSync(
          path.join(dest, "modules", "shop", "tsconfig.json"),
          "utf8",
        ),
        '"vite/client"',
      );
    });

    describe("🔴 app MINIMAL née sans front : create front POSE @nodefony/frontend au lieu de refuser", () => {
      // Refusé jusqu'ici (sortie 70) : l'utilisateur était renvoyé éditer
      // `package.json` et `nodefony.config.ts` à la main, à la racine comme
      // pour un module.
      const assertAppWired = (dest: string) => {
        const app = readJson(path.join(dest, "package.json"));
        assert.property(app["dependencies"], "@nodefony/frontend");
        assert.include(
          app["scripts"]?.["build"] ?? "",
          "&& nodefony frontend:build",
        );
        const config = readFileSync(
          path.join(dest, "nodefony.config.ts"),
          "utf8",
        );
        assert.include(config, 'use("@nodefony/frontend", {})');
        // Le type de config entre dans le programme (registre augmenté).
        assert.include(
          config,
          'export type { IFrontendConfigInput } from "@nodefony/frontend";',
        );
        // Commentaire d'un module du framework, pas celui d'un module local.
        assert.include(config, "posé par `nodefony create front`");
      };

      it("à la RACINE", () => {
        const dest = path.join(tmp, "fmin-root");
        scaffold(dest, {
          name: "fmin-root",
          preset: "minimal",
          frontend: "none",
        });
        const r = front(dest, { name: "board", frontend: "react" });
        assertAppWired(dest);
        assert.include(r.depsAdded ?? [], "@nodefony/frontend");
        // Rejouer sur un autre module ne recâble pas une seconde fois.
        const config = readFileSync(
          path.join(dest, "nodefony.config.ts"),
          "utf8",
        );
        assert.lengthOf(config.match(/use\("@nodefony\/frontend"/gu) ?? [], 1);
      });

      it("dans un MODULE : pair au module, dépendance + manifeste à l'application", () => {
        const dest = path.join(tmp, "fmin-mod");
        scaffold(dest, {
          name: "fmin-mod",
          preset: "minimal",
          frontend: "none",
        });
        runScaffold(
          {
            type: "module",
            answers: { name: "shop", controller: "none" },
            dir: dest,
            force: false,
          },
          version,
        );
        const r = front(dest, {
          name: "board",
          frontend: "vue",
          module: "shop",
        });
        assertAppWired(dest);
        const mod = readJson(
          path.join(dest, "modules", "shop", "package.json"),
        );
        assert.property(mod["peerDependencies"], "@nodefony/frontend");
        assert.notProperty(mod["dependencies"] ?? {}, "@nodefony/frontend");
        assert.include(r.files, path.join("..", "..", "nodefony.config.ts"));
      });
    });

    it("create front sur une cible SANS script typecheck : rien d'inventé, la commande est NOMMÉE (#723)", () => {
      const dest = path.join(tmp, "fsvelte-notc");
      scaffold(dest, {
        name: "fsvelte-notc",
        preset: "complete",
        frontend: "none",
      });
      const pkgPath = path.join(dest, "package.json");
      const before = readJson(pkgPath);
      delete before["scripts"]?.["typecheck"];
      writeFileSync(pkgPath, JSON.stringify(before, null, 2));
      const r = front(dest, { name: "board", frontend: "svelte" });
      assert.notProperty(readJson(pkgPath)["scripts"], "typecheck");
      const notes = r.notes ?? [];
      assert.isTrue(
        notes.some((n) =>
          n.includes("svelte-check --tsconfig ./tsconfig.json"),
        ),
        notes.join("\n"),
      );
    });

    it("create front svelte : le greffon Prettier est déclaré, les greffons déjà là sont GARDÉS", () => {
      const dest = path.join(tmp, "fsvelte-fmt");
      scaffold(dest, {
        name: "fsvelte-fmt",
        preset: "minimal",
        frontend: "none",
      });
      const rcPath = path.join(dest, ".prettierrc.json");
      const before = readJson(rcPath);
      assert.notProperty(before, "plugins");
      writeFileSync(
        rcPath,
        JSON.stringify({ ...before, plugins: ["prettier-plugin-x"] }, null, 2),
      );
      const r = front(dest, { name: "board", frontend: "svelte" });
      assert.deepEqual(Object.values(readJson(rcPath)["plugins"] ?? {}), [
        "prettier-plugin-x",
        "prettier-plugin-svelte",
      ]);
      assert.include(r.files, ".prettierrc.json");
      assert.property(
        readJson(path.join(dest, "package.json"))["devDependencies"],
        "prettier-plugin-svelte",
      );
    });

    describe("nom déjà câblé — conflit en 73, et un nom LIBRE proposé", () => {
      // Vécu au banc (tâche 0, Copilot, 10.0.0-beta.5) : `create controller
      // chat --kind realtime` puis `create front chat` — les deux veulent un
      // `ChatController`. Le refus sortait en 70 (EX_SOFTWARE, « défaut du
      // générateur ») et disait seulement « choisis un autre nom ».
      let n = 0;
      const app = () => {
        n += 1;
        const dest = path.join(tmp, `chatapp${n}`);
        scaffold(dest, {
          name: `chatapp${n}`,
          preset: "complete",
          frontend: "none",
        });
        controller(dest, { name: "chat", kind: "realtime" });
        return dest;
      };
      const controller = (from: string, answers: Record<string, string>) =>
        runScaffold(
          { type: "controller", answers, dir: from, force: false },
          version,
        );

      it("le moteur lève une ScaffoldConflictError qui nomme la classe", () => {
        const dest = app();
        const error = (() => {
          try {
            front(dest, { name: "chat", frontend: "react" });
          } catch (e) {
            return e;
          }
          return undefined;
        })();
        assert.instanceOf(error, ScaffoldConflictError);
        assert.equal(
          error instanceof ScaffoldConflictError ? error.className : "",
          "ChatController",
        );
      });

      it("le nom libre est jugé par le moteur, sans rien écrire", () => {
        const dest = app();
        const before = readFileSync(path.join(dest, "index.ts"), "utf8");
        const request = {
          type: "front",
          answers: { name: "chat", frontend: "react" },
          dir: dest,
          force: false,
        };
        assert.equal(freeNameFor(request), "chat-ui");
        assert.equal(readFileSync(path.join(dest, "index.ts"), "utf8"), before);
        assert.isFalse(existsSync(path.join(dest, "frontend", "index.html")));
        // Le premier candidat pris à son tour : c'est la simulation qui le
        // voit, aucune liste de noms n'est tenue ici.
        controller(dest, { name: "chat-ui", kind: "hello" });
        assert.equal(freeNameFor(request), "chat2");
      });

      it("🔴 la commande sort en 73 (EX_CANTCREAT) et donne la ligne à relancer", async () => {
        const dest = app();
        const chunks: string[] = [];
        const stderr = process.stderr.write.bind(process.stderr);
        process.stderr.write = (chunk: string | Uint8Array) => {
          chunks.push(String(chunk));
          return true;
        };
        let code;
        try {
          code = await runCreateCommand(
            argv(
              "create",
              "front",
              "chat",
              "--frontend",
              "react",
              "--dir",
              dest,
            ),
          );
        } finally {
          process.stderr.write = stderr;
        }
        assert.equal(code, SysExit.CANTCREAT);
        const out = chunks.join("");
        assert.include(out, "ChatController est déjà référencé");
        assert.include(
          out,
          `nom libre : nodefony create front chat-ui --frontend react --dir ${dest}`,
        );
      });
    });

    // Le tsconfig d'une app née SANS front ne couvrait pas `frontend/` : après
    // `create front`, `npm run typecheck` ne vérifiait pas une ligne du front, et
    // le lint typé le lisait sans `lib` — `toSorted()`, que ce même lint exige,
    // y était une erreur (#515, essai Copilot). La référence n'est pas une liste
    // recopiée ici : c'est le tsconfig d'une app NÉE avec ce moteur.
    for (const engine of ["react", "vue", "angular", "svelte"] as const) {
      it(`🔴 create front ${engine} : le tsconfig couvre le front, comme une app née avec`, () => {
        const tsconfigFront = (dir: string) => {
          const raw = readFileSync(path.join(dir, "tsconfig.json"), "utf8");
          const parsed = JSON.parse(raw.replace(/^\s*\/\/.*$/gmu, "")) as {
            include: string[];
            compilerOptions: { jsx?: string; types?: string[] };
          };
          return {
            include: parsed.include.filter((i) => i.startsWith("frontend/")),
            jsx: parsed.compilerOptions.jsx ?? null,
            types: [...(parsed.compilerOptions.types ?? [])].sort(),
          };
        };
        const born = path.join(tmp, `tsborn-${engine}`);
        scaffold(born, {
          name: `tsborn${engine}`,
          preset: "complete",
          frontend: engine,
        });
        const late = path.join(tmp, `tslate-${engine}`);
        scaffold(late, {
          name: `tslate${engine}`,
          preset: "complete",
          frontend: "none",
        });
        front(late, { name: "web", frontend: engine });
        const attendu = tsconfigFront(born);
        assert.isNotEmpty(
          attendu.include,
          "témoin : l'app née avec le front le couvre",
        );
        assert.deepEqual(tsconfigFront(late), attendu);
      });
    }

    it("🔴 create front : un tsconfig remanié sans `include` est NOMMÉ, jamais sauté", () => {
      const dest = path.join(tmp, "tsmanual");
      scaffold(dest, {
        name: "tsmanual",
        preset: "complete",
        frontend: "none",
      });
      // Un projet qui compile par `files` au lieu d'`include` : rien à compléter.
      writeFileSync(
        path.join(dest, "tsconfig.json"),
        '{\n  "compilerOptions": { "types": ["node"] },\n  "files": ["index.ts"]\n}\n',
      );
      const r = front(dest, { name: "web", frontend: "react" });
      const notes = (r.notes ?? []).join("\n");
      assert.include(notes, "tsconfig.json");
      assert.include(notes, '"frontend/src/**/*" dans include');
      // Ce qui POUVAIT être posé l'a été : jsx et vite/client.
      const ts = readFileSync(path.join(dest, "tsconfig.json"), "utf8");
      assert.include(ts, '"jsx": "react-jsx"');
      assert.include(ts, '"vite/client"');
    });

    // La porte nomme le sous-chemin client du moteur front (`nodefony/vue`,
    // `nodefony/react`). Une app née `--frontend none` n'en nommait aucun, et
    // `create front` ne la rafraîchissait pas : elle mentait à vie. Vécu sur un
    // agent tiers — il a cherché `nodefony/client/vue`, qui n'existe pas, reçu
    // ERR_PACKAGE_PATH_NOT_EXPORTED, puis recodé à la main ce que `nodefony/vue`
    // fournit ; il a fallu que l'utilisateur lui dise que l'outil existait.
    it("🔴 rafraîchit la porte AGENTS.md : elle nomme le sous-chemin client ajouté", () => {
      const dest = path.join(tmp, "fappagents");
      scaffold(dest, {
        name: "fappagents",
        preset: "complete",
        frontend: "none",
      });
      const avant = readFileSync(path.join(dest, "AGENTS.md"), "utf8");
      assert.notInclude(avant, "nodefony/vue");
      front(dest, { name: "webchat", frontend: "vue" });
      const apres = readFileSync(path.join(dest, "AGENTS.md"), "utf8");
      assert.include(apres, "nodefony/vue");
      // Bornée au bloc encadré : la page de l'utilisateur ne bouge pas.
      assert.include(apres, "<!-- nodefony:start -->");
      assert.include(apres, "<!-- nodefony:end -->");
    });

    it("🔴 rend la page de `create app` — la liaison du moteur, pas un compteur muet", () => {
      // La MÊME page a été tenue en deux rédactions : la vitrine de
      // `create app --frontend`, qui montre la liaison temps réel du moteur, et
      // un squelette de dix-huit lignes rendu ici, qui n'en montrait rien.
      // Mesuré sur une session réelle (agent tiers) : parti du squelette,
      // l'agent a recomposé à la main la résolution d'URL que `NodefonySocket`
      // fait déjà (`src/client/realtime/NodefonySocket.ts`), puis a coupé la
      // socket PARTAGÉE de la page en croyant libérer son abonnement. Il avait
      // pourtant lu le TSDoc du controller qui montrait la bonne forme : un
      // exemple de CODE dans le fichier qu'on édite agit, la prose à côté non.
      const cas = [
        ["react", "nodefony/react"],
        ["vue", "nodefony/vue"],
        ["svelte", "nodefony/svelte"],
        ["angular", "nodefony/angular"],
      ] as const;
      for (const [frontend, liaison] of cas) {
        const dest = path.join(tmp, `fvitrine-${frontend}`);
        scaffold(dest, {
          name: `fv${frontend}`,
          preset: "complete",
          frontend: "none",
        });
        front(dest, { name: "board", frontend });
        // Tout ce que l'utilisateur ouvrira : la politique s'installe dans le
        // point de montage pour Vue, Angular et Svelte, et dans la page pour
        // React (`NodefonyProvider`). Le test exige la LIAISON, pas son
        // emplacement — sinon il gèlerait un détail propre à un moteur.
        const dir = path.join(dest, "frontend", "src");
        const rendu = readdirSync(dir, { recursive: true, withFileTypes: true })
          .filter((e) => e.isFile())
          .map((e) => readFileSync(path.join(e.parentPath, e.name), "utf8"))
          .join("\n");
        // Depuis #746, la page commune est MINIMALE (le nom, la connexion
        // quand la sécurité est là) : la liaison temps réel montrée en CODE
        // vit dans la démo. Ce qui reste exigé : la MÊME page que `create app`,
        // et jamais une socket à la main.
        assert.include(rendu, "<h1>", `${frontend} : page minimale absente`);
        if (rendu.includes("Se connecter")) {
          assert.include(
            rendu,
            liaison,
            `${frontend} : connexion sans la liaison du framework`,
          );
        }
        // La parenthèse vise l'APPEL : les gabarits nomment aussi
        // « new WebSocket » en PROSE, pour dire de ne pas l'écrire — une
        // assertion sur le mot seul tombe sur le commentaire qui l'interdit.
        assert.notInclude(
          rendu,
          "new WebSocket(",
          `${frontend} : une socket à la main là où la façade existe`,
        );
        // La marque et la feuille de style que la page importe doivent être
        // POSÉES : sans elles la page générée ne compile pas.
        for (const f of ["brand.ts", "showcase.css", "accent.css"]) {
          assert.isTrue(
            existsSync(path.join(dir, f)),
            `${frontend} : manque frontend/src/${f}`,
          );
        }
        assertNoEtaResidue(dest);
      }
    });

    it("🔴 câble le bundle de production dans `npm run build`", () => {
      // Le gabarit du manifeste ne pose `&& nodefony frontend:build` que si
      // l'application naît AVEC un front. Créée sans, puis enrichie ici, elle
      // ne bâtissait jamais ses assets — invisible en développement, où Vite
      // sert la page, et découvert en production seulement, là où plus aucun
      // serveur de développement ne rattrape.
      const dest = path.join(tmp, "fbuildwire");
      scaffold(dest, {
        name: "fbuildwire",
        preset: "complete",
        frontend: "none",
      });
      const avant = readJson(path.join(dest, "package.json"));
      assert.notInclude(
        avant["scripts"]!["build"] ?? "",
        "frontend:build",
        "décor : l'app témoin doit naître SANS l'étape front",
      );
      front(dest, { name: "board", frontend: "react" });
      const apres = readJson(path.join(dest, "package.json"));
      assert.include(
        apres["scripts"]!["build"] ?? "",
        "&& nodefony frontend:build",
        "le bundle de production du front n'entre pas dans `npm run build`",
      );
      // Ce que l'utilisateur avait déjà dans son script reste devant.
      assert.include(apres["scripts"]!["build"] ?? "", "rolldown");
    });

    it("la capacité se CONSTATE dans le manifeste — sans realtime, pas de promesse", () => {
      // `create front` ne connaît pas le preset qui a fait l'application : il
      // lit ce qu'elle PORTE. Une page qui s'abonnerait à un canal absent
      // afficherait « connexion » sans fin — un faux exemple apprend à se
      // méfier du générateur, ce qui coûte plus cher que de ne rien montrer.
      const dest = path.join(tmp, "fvitrine-sans-rt");
      scaffold(dest, {
        name: "fvsansrt",
        preset: "complete",
        frontend: "none",
      });
      const manifest = path.join(dest, "package.json");
      const pkg = readJson(manifest) as Record<
        string,
        Record<string, string> | undefined
      >;
      delete pkg["dependencies"]?.["@nodefony/realtime"];
      delete pkg["devDependencies"]?.["@nodefony/realtime"];
      writeFileSync(manifest, JSON.stringify(pkg, null, 2));
      front(dest, { name: "board", frontend: "vue" });
      const dir = path.join(dest, "frontend", "src");
      const rendu = readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => readFileSync(path.join(e.parentPath, e.name), "utf8"))
        .join("\n");
      assert.notInclude(
        rendu,
        "nodefony/vue",
        "sans @nodefony/realtime, la page ne doit pas s'abonner à un canal",
      );
    });

    it("module local : la brique de l'app est POSÉE en peer, pas réclamée à la main", () => {
      // Régression mesurée sur un agent tiers : la garde refusait dès que
      // `@nodefony/frontend` manquait à la CIBLE. Un module local est un
      // workspace — rien ne s'y installe pour son compte propre — et l'agent a
      // dû éditer le package.json à la main, ce qu'un générateur existe pour
      // éviter. Le registrar rendu importe le type `FrontendService` : la
      // dépendance est réelle (typecheck), d'où la peer, comme `@nodefony/http`.
      const dest = path.join(tmp, "fmod");
      scaffold(dest, { name: "fmod", preset: "complete", frontend: "none" });
      runScaffold(
        {
          type: "module",
          answers: { name: "blog", controller: "none" },
          dir: dest,
          force: false,
        },
        version,
      );
      const r = front(dest, {
        name: "page",
        frontend: "vue",
        module: "@fmod/blog",
      });
      const pkg = readJson(path.join(dest, "modules", "blog", "package.json"));
      assert.property(pkg["peerDependencies"], "@nodefony/frontend");
      assert.include((r.notes ?? []).join("\n"), "@nodefony/frontend");
      // TOUTES les peers du module — celles du gabarit (`nodefony`, `framework`,
      // `http`) comme celle que `create front` ajoute — portent la plage de la
      // version qui scaffolde. `*` ne couvre aucune préversion : pendant une
      // bêta, pnpm installait alors l'ancien Nodefony 7 pour le module.
      const peers = Object.entries(
        pkg["peerDependencies"] as Record<string, string>,
      ).filter(([dep]) => dep === "nodefony" || dep.startsWith("@nodefony/"));
      assert.isAtLeast(peers.length, 4);
      for (const [dep, range] of peers) {
        assert.equal(range, frameworkPeerRange(version), dep);
      }
    });

    it("app-avec-front et front-ajouté partagent la MÊME source", () => {
      // Le gate de la mutualisation : `create app --frontend react` et
      // `create front --frontend react` rendaient chacun leur copie de l'entry
      // et de la déclaration. Comparer les deux sorties octet pour octet est la
      // seule façon de s'assurer que personne ne re-duplique le template — une
      // divergence future casse ce test, pas un rendu de page dans six mois.
      const withFront = path.join(tmp, "twin-a");
      scaffold(withFront, {
        name: "twin",
        preset: "minimal",
        frontend: "react",
      });
      // `complete` : c'est ce preset qui embarque @nodefony/frontend sans front
      // choisi — le décor minimal pour qu'un front puisse être AJOUTÉ ensuite.
      const added = path.join(tmp, "twin-b");
      scaffold(added, { name: "twin-b", preset: "complete", frontend: "none" });
      front(added, { name: "twin", frontend: "react" });

      const read = (root: string, ...rel: string[]) =>
        readFileSync(path.join(root, ...rel), "utf8");
      // Le point de montage ne porte aucune variable : strictement identique.
      assert.equal(
        read(added, "frontend", "src", "main.tsx"),
        read(withFront, "frontend", "src", "main.tsx"),
      );
      // La déclaration d'entry ne diffère que par le nom de l'entry Vite —
      // ici le même (« twin ») de part et d'autre, donc égalité stricte aussi.
      assert.equal(
        read(added, "nodefony", "frontend", "registerTwinEntry.ts"),
        read(withFront, "nodefony", "frontend", "registerTwinEntry.ts"),
      );
    });

    it("cible avec un front DÉJÀ posé → throw actionnable", () => {
      const dest = path.join(tmp, "fdup");
      scaffold(dest, { name: "fdup", preset: "complete", frontend: "react" });
      assert.throws(
        () => front(dest, { name: "extra", frontend: "react" }),
        /porte déjà un front/u,
      );
    });

    it("vue : shim env.d.ts partagé ; angular : tsconfig.app.json partagé", () => {
      const v = path.join(tmp, "fvue");
      scaffold(v, { name: "fvue", preset: "complete", frontend: "none" });
      front(v, { name: "board", frontend: "vue" });
      assert.isTrue(existsSync(path.join(v, "frontend", "src", "env.d.ts")));
      const a = path.join(tmp, "fng");
      scaffold(a, { name: "fng", preset: "complete", frontend: "none" });
      front(a, { name: "board", frontend: "angular" });
      assert.isTrue(existsSync(path.join(a, "frontend", "tsconfig.app.json")));
    });

    it("les apps AVEC front gardent la coquille et les briques partagées", () => {
      // Non-régression du déplacement des layers (front-shell/vue-shim/ng-tsconfig).
      const rv = path.join(tmp, "regvue");
      scaffold(rv, { name: "regvue", preset: "minimal", frontend: "vue" });
      assert.isTrue(existsSync(path.join(rv, "frontend", "index.html")));
      assert.isTrue(existsSync(path.join(rv, "frontend", "src", "env.d.ts")));
      const rn = path.join(tmp, "regng");
      scaffold(rn, { name: "regng", preset: "minimal", frontend: "angular" });
      assert.isTrue(existsSync(path.join(rn, "frontend", "index.html")));
      assert.isTrue(existsSync(path.join(rn, "frontend", "tsconfig.app.json")));
      const pkg = readJson(path.join(rn, "package.json"));
      assert.property(pkg["devDependencies"], "@analogjs/vite-plugin-angular");
    });
  });

  describe("moteur — create entity (in-project)", () => {
    // Le dialecte suit l'INFRA DÉCLARÉE : sans ce décor explicite, les cas
    // ci-dessous héritaient du terminal, et un développeur qui garde
    // `NF_DATABASE_URL` dans son shell (docker local — le cas courant) voyait
    // quatre tests virer au rouge sans rapport avec son travail. Un test qui
    // hérite de l'environnement n'éprouve pas ce qu'il croit.
    let savedDbUrl: string | undefined;
    beforeEach(() => {
      savedDbUrl = process.env.NF_DATABASE_URL;
      delete process.env.NF_DATABASE_URL;
    });
    afterEach(() => {
      if (savedDbUrl === undefined) delete process.env.NF_DATABASE_URL;
      else process.env.NF_DATABASE_URL = savedDbUrl;
    });

    /** Scaffold entité depuis `from` (détection racine = comme le CLI). */
    const entity = (from: string, answers: Record<string, string | boolean>) =>
      runScaffold(
        { type: "entity", answers, dir: from, force: false },
        version,
      );

    /** App de fixture — preset `complete` : c'est lui qui embarque @nodefony/drizzle. */
    const app = (name: string, preset = "complete"): string => {
      const dest = path.join(tmp, name);
      scaffold(dest, { name, preset, frontend: "none" });
      return dest;
    };

    describe("défauts de FAMILLE trouvés par l'audit du générateur", () => {
      /** Un module local, câblé à la main — sans aucun peer de sécurité. */
      const moduleIn = (dest: string, name: string): string => {
        const mod = path.join(dest, "modules", name);
        mkdirSync(mod, { recursive: true });
        writeFileSync(
          path.join(mod, "package.json"),
          JSON.stringify(
            {
              name: `@app/${name}`,
              version: "1.0.0",
              peerDependencies: { "@nodefony/orm-core": "*" },
            },
            null,
            2,
          ),
        );
        writeFileSync(
          path.join(mod, "index.ts"),
          'import { Module, Kernel } from "nodefony";\n\n' +
            `class ${name}Module extends Module {\n` +
            `  constructor(kernel: Kernel) {\n    super("${name}", kernel);\n  }\n}\n\n` +
            `export default ${name}Module;\n`,
        );
        return mod;
      };
      const read = (...parts: string[]): string =>
        readFileSync(path.join(...parts), "utf8");

      it("tous les champs facultatifs : les tests générés éprouvent un corps du MAUVAIS type", () => {
        // `{}` y est VALIDE : les deux tests « corps vide refusé » naissaient rouges.
        const dest = app("audit-optional");
        entity(dest, {
          name: "Setting",
          fields: "enabled:bool=true note:text?",
        });
        const unit = read(dest, "tests", "setting.test.ts");
        assert.include(unit, 'createSettingSchema.parse({"enabled":"oui"})');
        assert.notInclude(unit, "Schema.parse({})");
        assert.include(
          read(dest, "tests", "setting.e2e.test.ts"),
          'JSON.stringify({"enabled":"oui"})',
        );
      });

      it("un champ obligatoire : le corps vide reste le cas éprouvé", () => {
        const dest = app("audit-required");
        entity(dest, { name: "Tag", fields: "label:string" });
        assert.include(
          read(dest, "tests", "tag.test.ts"),
          "createTagSchema.parse({})",
        );
      });

      it("uniquement du `json` : aucun corps n'est invalide — le test n'est pas ÉMIS", () => {
        const dest = app("audit-json");
        entity(dest, { name: "Blob", fields: "data:json?" });
        assert.notInclude(
          read(dest, "tests", "blob.test.ts"),
          "refuse un corps invalide",
        );
        assert.notInclude(
          read(dest, "tests", "blob.e2e.test.ts"),
          "corps invalide → 422",
        );
      });

      it("🔴 le controller ne promet aucune DIFFUSION : seules les lectures passent par la socket (#599)", () => {
        // Vécu (tâche 0, beta.3) : « exposée en HTTP ET par la socket » a fait
        // croire à un agent que les créations étaient poussées en direct.
        const dest = app("audit-broadcast");
        entity(dest, { name: "BlogPost", fields: "title:string" });
        const controller = read(
          dest,
          "nodefony",
          "controllers",
          "BlogPostController.ts",
        );
        assert.notInclude(controller, "exposée en HTTP **et** par la socket");
        assert.include(controller, "Aucune écriture n'est DIFFUSÉE");
        // #785 : la diffusion se GÉNÈRE — l'ancienne consigne « publie à la
        // main dans l'action » ne couvrait que les routes de cette classe, et un
        // agent l'a suivie en jetant la socket générée.
        assert.include(
          controller,
          "npx nodefony create controller BlogPostLive --kind realtime --entity BlogPost",
        );
        assert.include(controller, "`blog-post:events`");
        assert.notInclude(controller, "getRealtimeHub().publish(");
        // Le geste prescrit doit exister là où il envoie : une option retirée
        // laisserait le gabarit enseigner une commande refusée.
        const spec = getScaffoldSpec("controller").at(0);
        assert.isTrue(
          spec?.questions.some((q) => q.key === "entity") === true,
          "create controller n'a plus d'option --entity",
        );
      });

      it("🔴 chaque ÉCRITURE naît sous `@CsrfProtect()` — une seule doctrine avec le skill", () => {
        // Le skill `nodefony-protect-route` exige `@CsrfProtect` sur toute
        // action qui écrit ; le générateur ne le posait pas (« un durcissement »).
        // Relevé par Codex au banc (tâche 0, 10.0.0-beta.5), qui l'a ajouté à la
        // main sur les quatre mutations — e2e généré resté vert.
        const dest = app("audit-csrf");
        entity(dest, { name: "Post", fields: "title:string" });
        const src = read(dest, "nodefony", "controllers", "PostController.ts");
        assert.include(src, "  CsrfProtect,\n");
        assert.lengthOf(
          src.match(/^ {2}@CsrfProtect\(\)$/gmu) ?? [],
          4,
          "POST, PUT, PATCH et DELETE",
        );
        // Les lectures n'en portent pas : le jeton protège une INTENTION.
        assert.notMatch(src, /@CsrfProtect\(\)\n\s*async (list|detail)\(/u);
      });

      it("🔴 dans un MODULE, le DELETE naît GARDÉ — la sécurité est lue dans l'APP", () => {
        // Un module ne déclare jamais @nodefony/security en peer : ne lire que
        // lui faisait naître une suppression ouverte à l'anonyme.
        const dest = app("audit-module-sec");
        const mod = moduleIn(dest, "shop");
        entity(dest, { name: "Order", fields: "ref:string", module: "shop" });
        assert.include(
          read(mod, "nodefony", "controllers", "OrderController.ts"),
          '@IsGranted("ROLE_ADMIN")',
        );
        // Et son test e2e ouvre la session par `nodefony/testing` : le décor de
        // l'application est hors du `rootDir` du module (TS6059).
        const e2e = read(mod, "tests", "order.e2e.test.ts");
        assert.match(
          e2e,
          /import \{\s*adminLogin,\s*csrfHeaders,\s*runningAppPort,\s*userLogin,\s*\} from "nodefony\/testing";/u,
        );
        // La garde de RÔLE est éprouvée par un compte connecté SANS le rôle :
        // l'anonyme est refusé avec ou sans `@IsGranted`, il ne la prouve pas.
        assert.include(
          e2e,
          "MEMBER = await csrfHeaders(BASE, await userLogin(BASE));",
        );
        assert.include(e2e, "DELETE par un compte SANS ROLE_ADMIN → 403");
        // Toute requête du cycle porte le jeton : `@CsrfProtect` ajouté aux
        // écritures ne doit faire tomber aucun test.
        assert.include(
          e2e,
          "AUTH = await csrfHeaders(BASE, await adminLogin(BASE));",
        );
        // Le préfixe d'un module n'est pas `/api` : aucune zone ne le couvre
        // par défaut, le 401 anonyme y serait une promesse fausse.
        assert.notInclude(e2e, "GET sans session → 401");
      });

      it("🔴 dans l'APP, la lecture anonyme est refusée par la zone `/api` (#746)", () => {
        // Une application neuve n'a aucune route sous `/api` et le routeur
        // passe avant le pare-feu (404) : la fermeture ne se voit qu'à la
        // première route, donc dans l'e2e de la première entité.
        const dest = app("audit-api-closed");
        entity(dest, { name: "Ticket", fields: "ref:string" });
        const e2e = read(dest, "tests", "ticket.e2e.test.ts");
        assert.include(e2e, 'const ROUTE = "/api/tickets";');
        assert.include(e2e, "GET sans session → 401");
        assert.include(
          e2e,
          "const anonymous = await fetch(`${BASE}${ROUTE}`);\n    expect(anonymous.status).toBe(401);",
        );
      });

      it("🔴 `create controller --kind rest` dans un module : même garde", () => {
        const dest = app("audit-module-ctrl");
        const mod = moduleIn(dest, "shop");
        runScaffold(
          {
            type: "controller",
            answers: { name: "catalog", kind: "rest", module: "shop" },
            dir: dest,
            force: false,
          },
          version,
        );
        assert.include(
          read(mod, "nodefony", "controllers", "CatalogController.ts"),
          "IsGranted",
        );
        // Ce que le controller importe, le MODULE doit le déclarer : jugé par
        // la règle même de `nodefony doctor`, pas par une liste recopiée ici.
        const { findings } = checkPackageDeps({
          roots: [path.join(dest, "modules")],
          cwd: dest,
        });
        assert.deepEqual(
          findings.map((f) => f.message),
          [],
          "le module généré doit déclarer chaque paquet qu'il importe",
        );
        // L'identité se lit par `this.user` (ADR-0018) : plus aucun import de
        // `@nodefony/user`, donc plus de dépendance que le module paierait.
        assert.notInclude(
          read(mod, "nodefony", "controllers", "CatalogController.ts"),
          "@nodefony/user",
        );
      });

      it("SQL : une relation d'un module vers `User` nomme la VRAIE sortie", () => {
        // « crée-la d'abord » envoyait vers un refus : `User` ne vit que dans l'app.
        const dest = app("audit-module-ref");
        moduleIn(dest, "shop");
        assert.throws(
          () =>
            entity(dest, {
              name: "Order",
              fields: "buyer:ref:User",
              module: "shop",
            }),
          /vise une entité de l'APPLICATION depuis le module/u,
        );
      });

      it("deux ORM : `--connector nodefony` désigne MONGOOSE, sinon Drizzle", () => {
        const dest = app("audit-dual-orm");
        const pkgPath = path.join(dest, "package.json");
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
        pkg.dependencies["@nodefony/mongoose"] = "*";
        writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
        entity(dest, {
          name: "Doc",
          fields: "title:string",
          connector: "nodefony",
        });
        const doc = read(dest, "nodefony", "entity", "Doc.ts");
        assert.include(doc, "export const docSchema = {");
        assert.notMatch(doc, /sqliteTable|drizzle/u);
        entity(dest, { name: "Row", fields: "title:string" });
        assert.include(
          read(dest, "nodefony", "entity", "Row.ts"),
          "defineTable(",
        );
      });

      it("dernier import MULTI-LIGNE : l'import est posé APRÈS, sans doublon (TS2300)", () => {
        const dest = app("audit-multiline", "minimal");
        const indexPath = path.join(dest, "index.ts");
        const multi =
          'import {\n  controllers,\n  route,\n} from "@nodefony/framework";\n';
        const source = readFileSync(indexPath, "utf8")
          .replace(
            /^import \{ controllers \} from "@nodefony\/framework";\n/mu,
            "",
          )
          .replace(/@controllers\(\[[^\]]*\]\)\n?/u, "");
        // Le bloc multi-ligne devient le DERNIER import du fichier.
        const lastImport = [...source.matchAll(/^import [^\n]*\n/gmu)].at(-1);
        assert.isDefined(lastImport);
        const at = (lastImport?.index ?? 0) + (lastImport?.[0].length ?? 0);
        writeFileSync(
          indexPath,
          source.slice(0, at) + multi + source.slice(at),
        );
        runScaffold(
          {
            type: "controller",
            answers: { name: "first" },
            dir: dest,
            force: false,
          },
          version,
        );
        const out = readFileSync(indexPath, "utf8");
        assert.notInclude(
          out,
          "import {\nimport",
          "import inséré DANS les accolades",
        );
        assert.equal(
          (out.match(/^\s*controllers,?$|\{ controllers \}/gmu) ?? []).length,
          1,
          "controllers importé deux fois",
        );
        assert.match(out, /@controllers\(\[FirstController\]\)/u);
      });
    });

    describe("create service --entity — le patron d'accès aux données", () => {
      /** Scaffold service depuis `from`, avec les réponses données. */
      const svc = (from: string, answers: Record<string, string | boolean>) =>
        runScaffold(
          { type: "service", answers, dir: from, force: false },
          version,
        );

      it("rend un service qui étend AbstractCrudService, et son test", () => {
        // 🔴 Mesuré au banc : pour LIRE des données depuis un service, l'agent a
        // lancé vingt commandes de recherche dans `node_modules` puis dans les
        // sources du framework, avant d'appeler le registre ORM à la main. Le
        // patron n'était visible NULLE PART dans une application — et on ne
        // prend que la voie qu'on a VUE.
        const dest = app("svcdata");
        entity(dest, { name: "Message", fields: "body:text" });
        const r = svc(dest, { name: "moderation", entity: "Message" });

        const file = path.join(
          dest,
          "nodefony",
          "service",
          "ModerationService.ts",
        );
        assert.isTrue(existsSync(file), "aucun service généré");
        const src = readFileSync(file, "utf8");
        // Le critère de fin du ticket, mot pour mot.
        assert.include(
          src,
          "export class ModerationService extends AbstractCrudService<MessageRow>",
        );
        // Le dépôt arrive par le CONSTRUCTEUR — c'est ce qui rend le service
        // testable sans base, et c'est l'argument du patron.
        assert.include(src, "repository: IRepository<MessageRow>");
        // La clé d'instance suit le service, pas l'entité.
        assert.include(src, 'super("moderationService", repository)');
        // Construction au PREMIER usage : le connecteur n'est ouvert qu'à onBoot.
        assert.include(src, "export function getModerationService()");
        // Et le TSDoc NOMME le patron — sinon il faut aller le chercher.
        assert.include(src, "LE PATRON D'ACCÈS AUX DONNÉES");
        // Le test va avec : `create service` est le seul générateur qui en
        // produisait un, et l'agent copie ce qu'il voit.
        assert.include(
          r.files,
          path.join("tests", "ModerationService.test.ts"),
        );
        assertNoEtaResidue(dest);
      });

      it("ne change RIEN à ce que `create entity` produit", () => {
        // Le gabarit est partagé : `create service --entity` rend la MÊME
        // couche sous un autre nom de classe. Si le paramétrage avait fui, le
        // service de l'entité changerait de nom ou de clé — en silence.
        const dest = app("svcdataentity");
        entity(dest, { name: "Article", fields: "title:string" });
        const src = readFileSync(
          path.join(dest, "nodefony", "service", "ArticleService.ts"),
          "utf8",
        );
        assert.include(
          src,
          "export class ArticleService extends AbstractCrudService<ArticleRow>",
        );
        assert.include(src, 'super("articleService", repository)');
        assert.include(src, "export function getArticleService()");
      });

      it("REFUSE avant d'écrire : entité absente, doublon, et --inject", () => {
        const dest = app("svcdatarefus");
        entity(dest, { name: "Message", fields: "body:text" });

        // Une entité qu'on ne trouve pas : un import vers elle laisserait un
        // projet qui ne compile plus, sur une erreur qui ne parle pas du
        // scaffold. Le refus NOMME ce qui existe.
        assert.throws(
          () => svc(dest, { name: "audit", entity: "Inconnue" }),
          /introuvable.*Message/su,
        );
        // Deux services du même nom : le second écraserait le premier.
        svc(dest, { name: "audit", entity: "Message" });
        assert.throws(
          () => svc(dest, { name: "audit", entity: "Message" }),
          /existe déjà/u,
        );
        // Le service de données reçoit son dépôt par le constructeur : il n'y a
        // pas de place pour une seconde dépendance injectée, et en produire une
        // donnerait un fichier qui ne compile pas.
        assert.throws(
          () =>
            svc(dest, {
              name: "autre",
              entity: "Message",
              inject: "AuditService",
            }),
          /ne se combinent pas/u,
        );
      });
    });

    describe("create controller --kind realtime --entity — les écritures en direct (#785)", () => {
      /** Scaffold controller depuis `from`, avec les réponses données. */
      const ctl = (from: string, answers: Record<string, string | boolean>) =>
        runScaffold(
          { type: "controller", answers, dir: from, force: false },
          version,
        );
      const read = (dest: string, ...parts: string[]): string =>
        readFileSync(path.join(dest, ...parts), "utf8");

      it("rend la socket, le relais déclaré dans @services, et leur test", () => {
        // Mesuré sur un run d'agent : la saveur realtime seule rendait un canal
        // sans lien avec la ressource — l'agent a SUPPRIMÉ les fichiers générés
        // et publié à la main dans une seule action d'écriture.
        const dest = app("rtentity");
        const born = entity(dest, { name: "Message", fields: "body:text" });
        // Le geste est NOMMÉ au moment où la ressource naît : sans lui, l'agent
        // qui veut « les messages en direct » l'écrit à la main.
        assert.include(
          born.notes ?? [],
          "LIVE écritures en direct (canal message:events) : nodefony create controller MessageLive --kind realtime --entity Message",
        );
        const r = ctl(dest, {
          name: "MessageStream",
          kind: "realtime",
          entity: "Message",
        });

        const ctrl = read(
          dest,
          "nodefony",
          "controllers",
          "MessageStreamController.ts",
        );
        // Canal nommé d'après l'ENTITÉ, diffusable d'un pod à l'autre.
        assert.include(ctrl, '@RealtimeBroadcast("message:")');
        assert.include(ctrl, "@RealtimeChannel(MESSAGE_EVENTS)");
        assert.include(
          ctrl,
          'import { MESSAGE_EVENTS } from "../service/MessageEventsRelay"',
        );

        const relay = read(
          dest,
          "nodefony",
          "service",
          "MessageEventsRelay.ts",
        );
        assert.include(relay, 'export const MESSAGE_EVENTS = "message:events"');
        // Branché sur le service de l'entité, dans CHAQUE worker, après le
        // démarrage — jamais au premier abonné (perdrait les écritures des
        // autres pods), jamais dans une commande CLI.
        assert.include(relay, "relayMessageEvents(getMessageService())");
        assert.include(relay, "{ allWorkers: true }");
        for (const event of ["onCreated", "onUpdated", "onDeleted"]) {
          assert.include(relay, `service.on("${event}"`);
          assert.include(relay, `service.removeListener("${event}"`);
        }

        // Sans déclaration, le relais n'est jamais construit : canal muet.
        const index = read(dest, "index.ts");
        assert.match(index, /@services\(\[[^\]]*\bMessageEventsRelay\b/u);
        assert.match(
          index,
          /@controllers\(\[[^\]]*\bMessageStreamController\b/u,
        );

        const test = read(dest, "tests", "message-stream-realtime.test.ts");
        // Clé UUID : l'identifiant d'exemple s'écrit en texte.
        assert.include(test, 'await service.delete({ id: "42" })');
        assert.includeMembers(r.files, [
          path.join("nodefony", "controllers", "MessageStreamController.ts"),
          path.join("nodefony", "service", "MessageEventsRelay.ts"),
          path.join("tests", "message-stream-realtime.test.ts"),
        ]);
        // Le canal livre des lignes entières : la commande le DIT.
        assert.isTrue(
          (r.notes ?? []).some((n) => n.includes("lignes ENTIÈRES de Message")),
          (r.notes ?? []).join("\n"),
        );
        assertNoEtaResidue(dest);
      });

      it("clé auto-incrémentée : l'identifiant d'exemple s'écrit en nombre", () => {
        const dest = app("rtentityserial");
        entity(dest, { name: "Ticket", fields: "title:string", id: "serial" });
        ctl(dest, { name: "TicketLive", kind: "realtime", entity: "Ticket" });
        const test = read(dest, "tests", "ticket-live-realtime.test.ts");
        assert.include(test, "await service.delete({ id: 42 })");
      });

      it("--role ferme la socket, et l'avertissement se tait", () => {
        const dest = app("rtentityrole");
        entity(dest, { name: "Message", fields: "body:text" });
        const r = ctl(dest, {
          name: "MessageStream",
          kind: "realtime",
          entity: "Message",
          role: "ROLE_CHAT",
        });
        const ctrl = read(
          dest,
          "nodefony",
          "controllers",
          "MessageStreamController.ts",
        );
        assert.include(ctrl, '@IsGranted("ROLE_CHAT")');
        assert.isFalse(
          (r.notes ?? []).some((n) => n.includes("lignes ENTIÈRES")),
          (r.notes ?? []).join("\n"),
        );
      });

      it("REFUSE avant d'écrire : autre saveur, entité ou service absents, relais en double", () => {
        const dest = app("rtentityrefus");
        entity(dest, { name: "Message", fields: "body:text" });
        entity(dest, { name: "Draft", fields: "body:text", service: false });
        const nothingWritten = (name: string): void =>
          assert.isFalse(
            existsSync(
              path.join(
                dest,
                "nodefony",
                "controllers",
                `${name}Controller.ts`,
              ),
            ),
            `${name}Controller écrit malgré le refus`,
          );

        // `--entity` sur une autre saveur : on renvoie vers le bon geste.
        assert.throws(
          () => ctl(dest, { name: "Hello", kind: "hello", entity: "Message" }),
          /ne vaut que pour --kind realtime.*create service/su,
        );
        nothingWritten("Hello");
        // Entité inconnue : le refus NOMME ce qui existe (même règle que
        // `create service --entity`).
        assert.throws(
          () =>
            ctl(dest, { name: "Ghost", kind: "realtime", entity: "Inconnue" }),
          /introuvable.*Message/su,
        );
        nothingWritten("Ghost");
        // Entité née sans service : rien à écouter.
        assert.throws(
          () =>
            ctl(dest, { name: "DraftLive", kind: "realtime", entity: "Draft" }),
          /DraftService introuvable.*create service Draft --entity Draft/su,
        );
        nothingWritten("DraftLive");
        // Un second relais publierait chaque écriture deux fois.
        ctl(dest, {
          name: "MessageStream",
          kind: "realtime",
          entity: "Message",
        });
        assert.throws(
          () =>
            ctl(dest, {
              name: "MessageFeed",
              kind: "realtime",
              entity: "Message",
            }),
          /MessageEventsRelay existe déjà/u,
        );
        nothingWritten("MessageFeed");
      });
    });

    /**
     * Rend `@nodefony/user` résolvable depuis une app de fixture.
     *
     * Le générateur lit le contrat de colonnes DANS l'application — c'est ce qui
     * garantit qu'il écrit la version que cette application a installée, et non
     * celle du dépôt qui a produit la commande. Une fixture n'ayant jamais vu
     * `npm install`, on lui prête le module du dépôt.
     */
    const lierModuleUtilisateur = (dest: string): void => {
      const cible = path.join(dest, "node_modules", "@nodefony");
      mkdirSync(cible, { recursive: true });
      const lien = path.join(cible, "user");
      if (existsSync(lien)) return;
      // `junction` et non `dir` : un lien symbolique de dossier exige sous
      // Windows un privilège que rien ne garantit sur un exécuteur d'intégration.
      symlinkSync(
        path.join(__dirname, "..", "..", "..", "packages", "@nodefony", "user"),
        lien,
        "junction",
      );
    };

    describe("l'entité de l'UTILISATEUR — elle appartient à l'application", () => {
      it("écrit les colonnes du contrat, plus les champs demandés", () => {
        const dest = app("euser");
        lierModuleUtilisateur(dest);
        entity(dest, {
          name: "User",
          fields: "firstName:string(100)? department:string?",
        });

        const src = readFileSync(
          path.join(dest, "nodefony", "entity", "User.ts"),
          "utf8",
        );
        // Les colonnes que le framework LIT — leur absence casse une requête
        // qu'aucun typage ne protège.
        for (const colonne of [
          "identifier",
          "password",
          "roles",
          "enabled",
          "locked",
          "currentRole",
          "socialProviders",
          "metadata",
          "createdAt",
          "updatedAt",
        ]) {
          assert.include(src, `${colonne}:`, `colonne ${colonne} absente`);
        }
        // Et les champs du métier, à côté.
        assert.include(src, "firstName:");
        assert.include(src, "department:");
        // La table porte le nom que les requêtes écrivent en dur.
        //
        // ⚠️ Viser `'"User"'` seul ne prouvait RIEN : le descripteur porte
        // `name: "User"` quelques lignes plus bas, si bien que l'assertion
        // restait verte pendant que la table s'appelait `users`. Une ancre
        // vraie peut porter une affirmation fausse — c'est la table qu'on
        // nomme ici, donc c'est l'appel de table qu'il faut viser.
        assert.include(src, 'name: "User",\n  columns:');
        // `updatedAt` se régénère à chaque écriture — sinon la date de
        // modification ment, et personne ne le voit.
        assert.include(src, "onUpdateFn: () => new Date()");
      });

      it("ne génère NI service NI controller génériques", () => {
        const dest = app("euser2");
        lierModuleUtilisateur(dest);
        entity(dest, { name: "User", fields: "firstName:string(100)?" });
        // Une ressource REST publique sur l'annuaire serait une faille, et le
        // service d'identité existe déjà.
        assert.isFalse(
          existsSync(path.join(dest, "nodefony", "service", "UserService.ts")),
        );
        assert.isFalse(
          existsSync(
            path.join(dest, "nodefony", "controllers", "UserController.ts"),
          ),
        );
      });

      it("REFUSE un champ métier obligatoire sans valeur par défaut", () => {
        const dest = app("euser3");
        lierModuleUtilisateur(dest);
        assert.throws(
          () => entity(dest, { name: "User", fields: "salary:int" }),
          /obligatoires et sans/u,
        );
        // Le refus doit dire les DEUX sorties, sinon il bloque sans aider.
        try {
          entity(dest, { name: "User", fields: "salary:int" });
        } catch (e) {
          const message = (e as Error).message;
          assert.include(message, "salary:int?");
          assert.include(message, "salary:int=");
        }
      });

      it("ACCEPTE le même champ rendu facultatif, ou pourvu d'un défaut", () => {
        const d1 = app("euser4");
        lierModuleUtilisateur(d1);
        entity(d1, { name: "User", fields: "salary:int?" });
        const d2 = app("euser5");
        lierModuleUtilisateur(d2);
        entity(d2, { name: "User", fields: "salary:int=0" });
        // Un défaut doit atteindre la BASE : posé côté JavaScript seulement, il
        // n'apparaîtrait pas dans l'`ALTER` d'un ajout de colonne, et le serveur
        // refuserait la migration sur une table déjà peuplée.
        const src = readFileSync(
          path.join(d2, "nodefony", "entity", "User.ts"),
          "utf8",
        );
        assert.include(
          src,
          'salary: { kind: "int", notNull: true, default: 0 }',
        );
      });

      it("REFUSE de renommer la table ou de changer la casse des colonnes", () => {
        const dest = app("euser6");
        lierModuleUtilisateur(dest);
        for (const [option, valeur] of [
          ["table", "utilisateurs"],
          ["columnCase", "snake"],
          ["id", "serial"],
          ["idName", "uid"],
        ] as const) {
          assert.throws(
            () =>
              entity(dest, {
                name: "User",
                fields: "firstName:string?",
                [option]: valeur,
              }),
            /est refusé/u,
            `--${option} aurait dû être refusé`,
          );
        }
      });

      it("REFUSE de vivre ailleurs que dans l'application racine", () => {
        const dest = app("euser7");
        lierModuleUtilisateur(dest);
        runScaffold(
          {
            type: "module",
            answers: { name: "blog" },
            dir: dest,
            force: false,
          },
          version,
        );
        assert.throws(
          () =>
            entity(dest, {
              name: "User",
              fields: "firstName:string?",
              module: "blog",
            }),
          /application RACINE/u,
        );
      });
    });

    describe("compléter une entité existante — rien ne disparaît en silence", () => {
      /** Scaffold entité en ASSUMANT le remplacement (`--force`). */
      const entityForce = (
        from: string,
        answers: Record<string, string | boolean>,
      ) =>
        runScaffold(
          { type: "entity", answers, dir: from, force: true },
          version,
        );

      it("REFUSE un second appel qui ferait disparaître un champ, en le NOMMANT", () => {
        const dest = app("ecumul");
        entity(dest, { name: "Article", fields: "title:string body:text?" });
        try {
          entity(dest, { name: "Article", fields: "views:int=0" });
          assert.fail("le second create entity aurait dû être refusé");
        } catch (e) {
          const message = (e as Error).message;
          // Les champs perdus, NOMMÉS — sans eux le refus n'apprend rien.
          assert.include(message, "title");
          assert.include(message, "body");
          // Et les trois sorties : éditer à la main, tout re-lister, ou assumer.
          assert.include(message, "orm:generate");
          assert.include(message, "TOUS les champs");
          assert.include(message, "--force");
        }
        // Le fichier n'a pas bougé : la transaction n'a rien commité.
        const src = readFileSync(
          path.join(dest, "nodefony", "entity", "Article.ts"),
          "utf8",
        );
        assert.include(src, "title:");
        assert.include(src, "body:");
        assert.notInclude(src, "views:");
      });

      it("ACCEPTE le geste qu'il prescrit : redonner TOUS les champs", () => {
        // Un refus qui propose un geste impossible envoie dans le mur. Le
        // câblage de l'entité ET de son controller doit donc tolérer la
        // régénération sous le même nom — c'est ce que ce cas éprouve.
        const dest = app("ecumul2");
        entity(dest, { name: "Article", fields: "title:string body:text?" });
        entity(dest, {
          name: "Article",
          fields: "title:string body:text? views:int=0",
        });
        const src = readFileSync(
          path.join(dest, "nodefony", "entity", "Article.ts"),
          "utf8",
        );
        for (const champ of ["title:", "body:", "views:"]) {
          assert.include(src, champ, `${champ} absent après régénération`);
        }
        // Une SEULE entrée dans le décorateur : une seconde ferait échouer le
        // boot sur un doublon de registre.
        const index = readFileSync(path.join(dest, "index.ts"), "utf8");
        assert.strictEqual(
          index.split("ArticleEntity").length - 1,
          2,
          "ArticleEntity doit apparaître deux fois (import + décorateur)",
        );
        assertNoEtaResidue(dest);
      });

      it("`--force` assume le remplacement", () => {
        const dest = app("ecumul3");
        entity(dest, { name: "Article", fields: "title:string" });
        entityForce(dest, { name: "Article", fields: "views:int=0" });
        const src = readFileSync(
          path.join(dest, "nodefony", "entity", "Article.ts"),
          "utf8",
        );
        assert.include(src, "views:");
        assert.notInclude(src, "title:");
      });

      it("REFUSE d'écraser une entité dont il ne sait plus lire les champs", () => {
        const dest = app("ecumul4");
        // Table NATIVE (dialecte demandé) : la ligne est une interface écrite.
        entity(dest, {
          name: "Article",
          fields: "title:string",
          dialect: "sqlite",
        });
        const file = path.join(dest, "nodefony", "entity", "Article.ts");
        // Une main humaine a posé un type imbriqué — forme légitime, que la
        // grammaire de la garde ne lit pas. Refuser vaut mieux que conclure
        // « aucun champ perdu » : le fichier est réécrit EN ENTIER.
        writeFileSync(
          file,
          readFileSync(file, "utf8").replace(
            "title: string;",
            "title: { raw: string };",
          ),
        );
        assert.throws(
          () =>
            entity(dest, {
              name: "Article",
              fields: "views:int=0",
              dialect: "sqlite",
            }),
          /sa forme n'est plus celle du générateur/u,
        );
      });

      it("entité PORTABLE : la garde lit les champs dans la description, même dépliée", () => {
        const dest = app("ecumul5");
        entity(dest, { name: "Article", fields: "title:string views:int=0" });
        const file = path.join(dest, "nodefony", "entity", "Article.ts");
        // Le formateur de l'application déplie les colonnes sur plusieurs
        // lignes : la garde doit encore les lire.
        writeFileSync(
          file,
          readFileSync(file, "utf8").replace(
            'title: { kind: "string", notNull: true },',
            'title: {\n      kind: "string",\n      notNull: true,\n    },',
          ),
        );
        assert.throws(
          () => entity(dest, { name: "Article", fields: "views:int=0" }),
          /RETIRERAIT un champ — title/u,
        );
        // Une description que la garde ne sait plus lire est refusée.
        writeFileSync(
          file,
          readFileSync(file, "utf8").replace(
            "columns: {",
            "columns: COLUMNS, x: {",
          ),
        );
        assert.throws(
          () => entity(dest, { name: "Article", fields: "views:int=0" }),
          /sa forme n'est plus celle du générateur/u,
        );
      });

      it("l'UTILISATEUR : le second appel ne perd pas le champ du premier", () => {
        // Le cas qui a motivé la garde. L'entité de l'utilisateur échappait à
        // la garde de câblage (son décorateur est posé dès la naissance de
        // l'application), donc rien ne la protégeait : le second appel
        // remplaçait `department` par `team`, sans un mot — et la migration
        // suivante échouait sur une suppression de colonne.
        const dest = app("ecumuser");
        lierModuleUtilisateur(dest);
        entity(dest, { name: "User", fields: "department:string?" });
        try {
          entity(dest, { name: "User", fields: "team:string?" });
          assert.fail("le second create entity User aurait dû être refusé");
        } catch (e) {
          const message = (e as Error).message;
          assert.include(message, "department");
          // Les colonnes du CONTRAT ne sont pas perdues : elles sont relues à
          // la même source. Les nommer ferait chercher un problème inexistant.
          assert.notInclude(message, "identifier");
          assert.notInclude(message, "roles");
        }
      });

      it("l'UTILISATEUR : le PREMIER appel remplace la fabrique du framework", () => {
        // Non-régression du geste normal : l'application naît avec une entité
        // `User` qui délègue à `createUserTable`. Elle n'a aucune colonne à
        // elle, donc rien ne peut s'y perdre — la prendre en possession est ce
        // que son propre TSDoc prescrit.
        const dest = app("ecumuser2");
        lierModuleUtilisateur(dest);
        const livree = readFileSync(
          path.join(dest, "nodefony", "entity", "User.ts"),
          "utf8",
        );
        assert.include(livree, "portableUserTable");
        entity(dest, { name: "User", fields: "department:string?" });
        const src = readFileSync(
          path.join(dest, "nodefony", "entity", "User.ts"),
          "utf8",
        );
        assert.include(src, "department:");
        assert.include(src, "identifier:");
      });
    });

    it("pose la chaîne complète : entité, schémas, service, controller, tests", () => {
      const dest = app("eapp");
      const r = entity(dest, {
        name: "Post",
        fields: "title:string content:text",
      });

      for (const f of [
        "nodefony/entity/Post.ts",
        "nodefony/entity/Post.schema.ts",
        "nodefony/service/PostService.ts",
        "nodefony/controllers/PostController.ts",
        "tests/post.test.ts",
      ]) {
        assert.isTrue(existsSync(path.join(dest, f)), `${f} manquant`);
      }
      assert.include(
        (r.notes ?? []).join("\n"),
        "table posts sur le connecteur « default » (sqlite)",
      );
      assertNoEtaResidue(dest);
    });

    it("le dialecte suit l'INFRA DÉCLARÉE, pas seulement le fichier de config", () => {
      // Une application déclare sa base par URL (conteneur, CI, production) et
      // `nodefony.config.ts` ne porte alors aucun dialecte. Le scaffold lisait
      // le seul fichier, retombait sur sqlite, et générait du Drizzle SQLite
      // pour une application tournant sur PostgreSQL — chaînes bornées rendues
      // en `text`, identifiants `uuid` rendus en `text`. Ce dernier point est
      // structurel : PostgreSQL refuse `text = uuid`, donc toute jointure
      // écrite ensuite échoue. Mesuré sur un schéma réel : 18 identifiants
      // dégradés et 32 longueurs perdues sur 83 colonnes, sans un mot.
      const dest = app("pgapp");
      process.env.NF_DATABASE_URL = "postgres://u:p@127.0.0.1:5432/db";
      const r = entity(dest, {
        name: "Ticket",
        fields: "code:string(2) ref:uuid",
      });
      assert.include((r.notes ?? []).join("\n"), "(postgres)");
      const src = readFileSync(
        path.join(dest, "nodefony/entity/Ticket.ts"),
        "utf8",
      );
      // La description ne fige AUCUN moteur : la longueur et l'uuid que le
      // mauvais dialecte faisait disparaître sont des GENRES, déclinés au
      // démarrage pour la base réelle.
      assert.notInclude(src, "drizzle-orm/");
      assert.include(src, 'code: { kind: "string", length: 2, notNull: true }');
      assert.include(src, 'ref: { kind: "uuid", notNull: true }');
    });

    /*
     *   Une table qui EXISTE impose ses noms.
     *
     *   Le générateur pluralisait sans échappatoire : sur les six tables d'un
     *   schéma réel, six portaient le mauvais nom, et il ne restait qu'à éditer.
     *   Les trois réglages ci-dessous ne changent que du SQL — le code
     *   TypeScript généré autour (service, controller, tests) continue de nommer
     *   `id` et `siteId`, sinon un réglage de nommage deviendrait une refonte.
     */
    it("--table impose le nom SQL, et la route reste celle de la ressource", () => {
      const dest = app("tblapp");
      const r = entity(dest, {
        name: "Website",
        fields: "name:string domain:string",
        table: "website",
      });
      const src = readFileSync(
        path.join(dest, "nodefony/entity/Website.ts"),
        "utf8",
      );
      assert.include(src, 'name: "website",');
      assert.notInclude(src, '"websites"');
      assert.include((r.notes ?? []).join("\n"), "table website");
      // La route REST est une URL publique : elle suit la ressource, pas la table.
      const ctrl = readFileSync(
        path.join(dest, "nodefony/controllers/WebsiteController.ts"),
        "utf8",
      );
      assert.include(ctrl, "/api/websites");
    });

    it("--column-case snake et --id-name traversent le moteur jusqu'au fichier", () => {
      const dest = app("snakeapp");
      entity(dest, {
        name: "Website",
        fields: "siteName:string createdBy:uuid:index",
        table: "website",
        columnCase: "snake",
        idName: "website_id",
      });
      const src = readFileSync(
        path.join(dest, "nodefony/entity/Website.ts"),
        "utf8",
      );
      assert.include(src, 'column: "website_id"');
      assert.include(
        src,
        'siteName: { kind: "string", notNull: true, column: "site_name" }',
      );
      assert.include(
        src,
        'createdBy: { kind: "uuid", notNull: true, column: "created_by" }',
      );
      assert.include(
        src,
        '{ name: "website_created_by_idx", on: ["createdBy"] }',
      );
      // L'invariant : le reste de la chaîne ne connaît que les propriétés.
      const service = readFileSync(
        path.join(dest, "nodefony/service/WebsiteService.ts"),
        "utf8",
      );
      assert.notInclude(service, "website_id");
    });

    it("un nom SQL invalide est refusé AVANT d'écrire quoi que ce soit", () => {
      const dest = app("badsql");
      // `table` et `idName` sont des chaînes libres : c'est le moteur qui les
      // juge. `columnCase` est un choix DÉCLARÉ dans la spec, donc rejeté plus
      // tôt, par le contrat commun aux trois fronts — le moteur n'a plus qu'à
      // s'en tenir à sa ceinture.
      for (const [answers, needle] of [
        [{ table: "Web Site" }, "--table"],
        [{ idName: "Website-Id" }, "--id-name"],
        [{ columnCase: "kebab" }, "columnCase"],
      ] as const) {
        assert.throws(
          () =>
            entity(dest, {
              name: "Website",
              fields: "name:string",
              ...answers,
            }),
          new RegExp(needle),
        );
      }
      assert.isFalse(
        existsSync(path.join(dest, "nodefony", "entity", "Website.ts")),
        "un refus ne doit laisser aucun fichier derrière lui",
      );
    });

    it("un dialecte ÉCRIT dans la config l'emporte sur l'environnement", () => {
      // L'inverse doit rester vrai : déclarer `dialect` est une intention
      // explicite, et une variable d'environnement ne la contredit pas. Sans
      // cette borne, poser une URL rendrait indéréglable un projet qui a
      // sciemment choisi son moteur.
      const dest = app("mixapp");
      const cfg = path.join(dest, "nodefony.config.ts");
      const before = readFileSync(cfg, "utf8");
      assert.isTrue(
        before.includes('"@nodefony/drizzle"'),
        "fixture inattendue : le preset complete ne déclare pas drizzle",
      );
      // Le gabarit déclare le module sans configurer de connecteur (l'infra
      // vient de l'URL) : on en pose un qui CHOISIT son dialecte.
      writeFileSync(
        cfg,
        before.replace(
          '"@nodefony/drizzle",',
          'use("@nodefony/drizzle", { connectors: { default: { dialect: "sqlite" } } }),',
        ),
      );
      process.env.NF_DATABASE_URL = "postgres://u:p@127.0.0.1:5432/db";
      const r = entity(dest, { name: "Fixed", fields: "code:string" });
      assert.include((r.notes ?? []).join("\n"), "(sqlite)");
    });

    it("le mode de schéma ÉCRIT change ce que la commande annonce — et n'offre plus d'effacer", () => {
      // 🔴 Les notes affirmaient « créée au prochain boot en développement » et
      // proposaient `orm:reset` quel que soit le mode. Sur un connecteur
      // `ddl: "none"` — celui d'une base de recette, d'une copie de production,
      // d'un déploiement orchestré — la première phrase est FAUSSE et la
      // seconde propose d'effacer des données. Un agent lit ces lignes et
      // exécute la première commande qu'elles nomment.
      const dest = app("ddlnone");
      const cfg = path.join(dest, "nodefony.config.ts");
      writeFileSync(
        cfg,
        readFileSync(cfg, "utf8").replace(
          '"@nodefony/drizzle",',
          'use("@nodefony/drizzle", { connectors: { default: { ddl: "none" } } }),',
        ),
      );
      const notes = (
        entity(dest, { name: "Invoice", fields: "code:string" }).notes ?? []
      ).join("\n");
      assert.include(
        notes,
        "le démarrage ne la crée PAS",
        "en mode « none », annoncer une création au boot est faux",
      );
      assert.include(notes, "orm:generate");
      assert.include(notes, "orm:migrate");
      assert.notInclude(
        notes,
        "orm:reset",
        "ce mode désigne une base qui porte des données — ne jamais proposer d'effacer",
      );
      assert.notInclude(
        notes,
        "créée au prochain boot",
        "la phrase du mode « auto » ne doit pas survivre ici",
      );
    });

    it("sans mode ÉCRIT, la commande décrit les DEUX régimes — elle ne devine pas", () => {
      // Le scaffold ne sait pas dans quel environnement l'application tournera :
      // le mode sera résolu au démarrage. Il décrit donc les deux, comme avant.
      const dest = app("ddlauto");
      const notes = (
        entity(dest, { name: "Ticket", fields: "code:string" }).notes ?? []
      ).join("\n");
      assert.include(notes, "créée au prochain boot en développement");
      assert.include(notes, "production : appliquer les migrations");
    });

    // 🔴 Vécu sur une application `complete` (10.0.0-beta.3) : elle naît avec sa
    // migration initiale, le démarrage en développement passe donc en `migrate`
    // et ne crée aucune table. La commande annonçait pourtant « créée au
    // prochain boot » — `GET /api/articles` répondait `500 no such table`.
    for (const [layout, file] of [
      [
        "sous-dossier de dialecte",
        path.join("migrations", "sqlite", "0000_init.sql"),
      ],
      ["à la racine du dossier", path.join("migrations", "0000_init.sql")],
    ] as const) {
      it(`une application qui VERSIONNE ses migrations (${layout}) : le démarrage ne crée pas la table, et la commande le dit`, () => {
        const dest = app(`ddlversioned-${file.length}`);
        mkdirSync(path.dirname(path.join(dest, file)), { recursive: true });
        writeFileSync(path.join(dest, file), "CREATE TABLE x (id int);\n");
        const notes = (
          entity(dest, { name: "Article", fields: "title:string" }).notes ?? []
        ).join("\n");
        assert.include(notes, "le démarrage ne la crée PAS");
        assert.include(notes, "l'application versionne ses migrations");
        assert.include(notes, "nodefony orm:generate --name articles --apply");
        assert.include(notes, "nodefony orm:migrate");
        assert.notInclude(notes, "créée au prochain boot");
        assert.notInclude(notes, "orm:reset");
      });
    }

    /** Remplace la déclaration nue de drizzle par une configuration écrite. */
    const withDrizzle = (dest: string, config: string): void => {
      const cfg = path.join(dest, "nodefony.config.ts");
      writeFileSync(
        cfg,
        readFileSync(cfg, "utf8").replace(
          '"@nodefony/drizzle",',
          `use("@nodefony/drizzle", ${config}),`,
        ),
      );
    };
    const sql = (dest: string, ...rel: string[]): void => {
      const file = path.join(dest, ...rel);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, "CREATE TABLE x (id int);\n");
    };

    it('un mode ÉCRIT gagne sur les migrations versionnées (`ddl: "auto"`) — comme au démarrage', () => {
      const dest = app("ddlexplicitauto");
      withDrizzle(dest, '{ connectors: { default: { ddl: "auto" } } }');
      sql(dest, "migrations", "sqlite", "0000_init.sql");
      const notes = (
        entity(dest, { name: "Draft", fields: "body:text" }).notes ?? []
      ).join("\n");
      assert.include(notes, "créée au prochain boot en développement");
    });

    it("connecteur SECONDAIRE : les migrations de la racine appartiennent à `default`, pas à lui", () => {
      const dest = app("ddlsecondaryroot");
      withDrizzle(
        dest,
        '{ connectors: { default: { dialect: "sqlite" }, analytics: { dialect: "sqlite" } } }',
      );
      sql(dest, "migrations", "sqlite", "0000_init.sql");
      const notes = (
        entity(dest, {
          name: "Hit",
          fields: "path:string",
          connector: "analytics",
        }).notes ?? []
      ).join("\n");
      assert.include(notes, "« analytics »");
      assert.include(notes, "créée au prochain boot en développement");
    });

    it("connecteur SECONDAIRE qui versionne SES migrations : la note le dit, `--connector` compris dans chaque commande", () => {
      const dest = app("ddlsecondaryown");
      withDrizzle(
        dest,
        '{ connectors: { default: { dialect: "sqlite" }, analytics: { dialect: "sqlite" } } }',
      );
      sql(dest, "migrations", "analytics", "sqlite", "0000_init.sql");
      const notes = (
        entity(dest, {
          name: "Hit",
          fields: "path:string",
          connector: "analytics",
        }).notes ?? []
      ).join("\n");
      assert.include(notes, "le démarrage ne la crée PAS");
      assert.include(
        notes,
        "nodefony orm:generate --name hits --apply --connector analytics",
      );
      assert.include(notes, "nodefony orm:migrate --connector analytics");
    });

    it("`migrations.dir` écrit dans la configuration est celui qu'on lit", () => {
      const dest = app("ddlcustomdir");
      withDrizzle(dest, '{ migrations: { dir: "db/migrations" } }');
      sql(dest, "db", "migrations", "sqlite", "0000_init.sql");
      const notes = (
        entity(dest, { name: "Order", fields: "code:string" }).notes ?? []
      ).join("\n");
      assert.include(notes, "le démarrage ne la crée PAS");
    });

    it("des migrations sans `.sql` (journal `meta/` seul) ne font pas foi : la création au boot reste annoncée", () => {
      const dest = app("ddlmetaonly");
      mkdirSync(path.join(dest, "migrations", "meta"), { recursive: true });
      writeFileSync(
        path.join(dest, "migrations", "meta", "_journal.json"),
        "{}\n",
      );
      const notes = (
        entity(dest, { name: "Note", fields: "body:text" }).notes ?? []
      ).join("\n");
      assert.include(notes, "créée au prochain boot en développement");
    });

    it("drizzle-orm est déclaré par l'app (import direct de l'entité générée)", () => {
      // L'entité produite importe `drizzle-orm/<dialecte>-core` : c'est une dep DE
      // L'APP. Sans elle, la résolution ne tient que par le hissage npm des
      // transitives — absent quand les paquets nodefony sont liés en `file:`
      // (`--link`) : le typecheck échoue alors sur un import introuvable, loin de
      // la cause. Le gabarit `complete` la déclare…
      const dest = app("eapp-ormdep");
      const pkg = readJson(path.join(dest, "package.json"));
      assert.property(pkg["dependencies"], "drizzle-orm");

      // …et une app générée AVANT ce gabarit se rattrape au scaffold d'entité.
      const legacy = app("eapp-ormdep-legacy");
      const legacyPath = path.join(legacy, "package.json");
      const legacyPkg = readJson(legacyPath);
      delete legacyPkg["dependencies"]!["drizzle-orm"];
      writeFileSync(legacyPath, `${JSON.stringify(legacyPkg, null, 2)}\n`);

      const r = entity(legacy, { name: "Post", fields: "title:string" });
      assert.property(readJson(legacyPath)["dependencies"], "drizzle-orm");
      assert.include(
        (r.notes ?? []).join("\n"),
        "drizzle-orm",
        "l'ajout d'une dépendance doit être ANNONCÉ (npm install requis)",
      );
    });

    it("nom RÉSERVÉ par un module du framework → refus AVANT écriture", () => {
      // Vécu : `create entity User` écrit tout, puis l'application ne démarre plus
      // — l'entité `User` du module `user` est dépossédée et l'erreur parle d'une
      // colonne inconnue, jamais du doublon. La casse ne sauve pas : `access_token`
      // et `AccessToken` désignent la même table.
      // `User` ne figure PLUS dans cette liste, et c'est le sens du chantier :
      // l'identité appartient à l'application. Les tables d'INFRASTRUCTURE, elles,
      // restent au framework — personne n'a de raison de les étendre.
      const dest = app("eapp-reserved");
      for (const name of ["AccessToken", "session", "AuditEvent"]) {
        assert.throws(
          () => entity(dest, { name, fields: "title:string" }),
          /appartient au module/u,
          `${name} doit être refusé`,
        );
      }
      // Refus AVANT écriture : rien ne traîne dans l'app.
      assert.isFalse(
        existsSync(path.join(dest, "nodefony", "entity", "AccessToken.ts")),
      );
      // Contre-épreuve : un nom voisin mais libre passe (la garde ne sur-bloque pas).
      const ok = entity(dest, { name: "UserProfile", fields: "bio:text" });
      assert.isTrue(
        existsSync(path.join(dest, "nodefony", "entity", "UserProfile.ts")),
        `UserProfile doit passer — notes: ${(ok.notes ?? []).join(" ")}`,
      );
    });

    // ── `create entity User` : le geste que le fichier généré PRESCRIT ────────
    // « Ne modifie pas ce fichier à la main : relance la commande avec tes
    // champs. » Ce geste cassait l'application de trois façons à la fois, et
    // chacune était invisible aux assertions de chaînes existantes.

    it("create entity User : la table garde le nom du contrat, JAMAIS le pluriel", () => {
      // 🔴 Le défaut : la règle du pluriel produisait `users`, face à un SQL du
      // framework qui lit `User` en dur (recherche par compte externe,
      // listing). La divergence ne LÈVE PAS — la recherche rend zéro ligne, et
      // le provisionnement crée un compte de plus à CHAQUE connexion externe.
      //
      // Le refus de `--table` existait déjà et disait la bonne chose ; il
      // n'empêchait pas le DÉFAUT de produire exactement ce qu'il interdisait.
      const dest = app("eapp-user-table");
      lierModuleUtilisateur(dest);
      entity(dest, { name: "User", fields: "department:string?" });
      const src = readFileSync(
        path.join(dest, "nodefony", "entity", "User.ts"),
        "utf8",
      );
      assert.include(
        src,
        'name: "User",\n  columns:',
        "la table des utilisateurs s'appelle « User » — le SQL du framework l'écrit en dur",
      );
      assert.notInclude(
        src,
        'name: "users"',
        "« users » est la table que le pluriel produisait, et le SQL ne l'interroge jamais",
      );
      // Le champ demandé est bien là — sans lui, le test passerait sur une
      // entité qui n'a rien reçu.
      assert.include(src, 'department: { kind: "string" }');
      // La clé est le `text` du contrat, pas la stratégie `--id` : un `uuid`
      // PostgreSQL ferait recréer la table par la migration suivante.
      assert.include(src, 'id: { kind: "text", primaryKey: true');
      // Une chaîne du CONTRAT est un `text`, comme dans la fabrique du framework.
      assert.include(
        src,
        'identifier: { kind: "text", notNull: true, unique: true }',
      );
    });

    it("create entity User : REMPLACE l'entité du gabarit, sans casser son câblage", () => {
      // 🔴 Le second défaut, et le plus brutal : le gabarit d'application
      // exportait `AppUserEntity`, le générateur écrit `UserEntity`. Relancer
      // la commande — le geste que le fichier PRESCRIT — laissait un
      // `index.ts` qui importe un symbole disparu : l'application ne compilait
      // plus. Les deux noms ont convergé sur la convention du générateur.
      const dest = app("eapp-user-wire");
      lierModuleUtilisateur(dest);
      // AVANT toute régénération : ce que l'index importe doit EXISTER dans le
      // fichier d'entité que le gabarit vient de poser. Une application qui
      // naît sur un import mort ne compile pas, et aucune assertion de chaîne
      // ne le dit — c'est ce qui est arrivé.
      const indexNeuf = readFileSync(path.join(dest, "index.ts"), "utf8");
      const entiteNeuve = readFileSync(
        path.join(dest, "nodefony", "entity", "User.ts"),
        "utf8",
      );
      const importesAvant = [
        ...indexNeuf.matchAll(
          /import \{ ([A-Za-z]+) \} from "\.\/nodefony\/entity\/User"/gu,
        ),
      ].map(([, nom]) => nom);
      assert.isNotEmpty(
        importesAvant,
        "l'application neuve doit câbler son entité utilisateur",
      );
      for (const nom of importesAvant) {
        assert.match(
          entiteNeuve,
          new RegExp(`export const ${nom}\\b`, "u"),
          `index.ts importe « ${nom} » — le gabarit d'entité doit l'exporter`,
        );
      }
      entity(dest, { name: "User", fields: "department:string?" });
      const src = readFileSync(
        path.join(dest, "nodefony", "entity", "User.ts"),
        "utf8",
      );
      assert.include(src, "export const UserEntity = defineEntity({");
      const index = readFileSync(path.join(dest, "index.ts"), "utf8");
      // Tout ce que l'index importe de ce fichier doit y EXISTER — c'est la
      // seule façon de dire « ça compile encore » sans compiler.
      for (const [, nom] of index.matchAll(
        /import \{ ([A-Za-z]+) \} from "\.\/nodefony\/entity\/User"/gu,
      )) {
        assert.include(
          src,
          `export const ${nom} `,
          `index.ts importe « ${nom} » — le fichier d'entité doit l'exporter`,
        );
      }
      // Le registre d'entités est PLAT et refuse un doublon au démarrage : une
      // seconde entrée pour la même entité ferait échouer le boot.
      assert.equal(
        index.split("UserEntity").length - 1,
        2,
        `l'entité ne doit apparaître qu'une fois à l'import et une fois au ` +
          `câblage : ${index
            .split("\n")
            .filter((l) => l.includes("UserEntity"))
            .join(" | ")}`,
      );
    });

    it("`--domain` pose le domaine sur le descripteur — littéral sûr, absent sans l'option", () => {
      const dest = app("eappdom");
      // Guillemet et accent : un texte libre ne doit jamais casser la chaîne.
      entity(dest, {
        name: "Invoice",
        fields: "label:string",
        domain: 'factu"ration',
      });
      const src = readFileSync(
        path.join(dest, "nodefony", "entity", "Invoice.ts"),
        "utf8",
      );
      assert.include(src, 'domain: "factu\\"ration",');
      entity(dest, { name: "Note", fields: "label:string" });
      assert.notInclude(
        readFileSync(path.join(dest, "nodefony", "entity", "Note.ts"), "utf8"),
        "domain:",
      );
    });

    it("l'entité est une description PORTABLE, avec la clé uuid7 générée côté JS", () => {
      const dest = app("eapp2p");
      entity(dest, { name: "Post", fields: "title:string:unique views:int" });
      const src = readFileSync(
        path.join(dest, "nodefony", "entity", "Post.ts"),
        "utf8",
      );
      assert.notInclude(src, "drizzle-orm/", "aucun moteur figé");
      assert.include(src, 'import { defineTable } from "@nodefony/drizzle";');
      assert.include(src, "export const postTable = defineTable({");
      assert.include(src, 'name: "posts",');
      assert.include(
        src,
        'id: { kind: "uuid", primaryKey: true, defaultFn: () => Nodefony.generateSortableId() }',
      );
      assert.include(
        src,
        'title: { kind: "string", notNull: true, unique: true }',
      );
      // La ligne se DÉRIVE de la description — jamais une interface recopiée.
      assert.include(
        src,
        "export type PostRow = RowOf<typeof postTable.spec>;",
      );
      assert.notInclude(src, "interface PostRow");
      // `date` (un instant pour le générateur) est un `datetime` du kit.
      assert.include(
        src,
        'kind: "datetime", notNull: true, defaultFn: () => new Date(), column: "created_at"',
      );
      assert.include(src, "export const PostEntity = defineEntity({");
      assert.notMatch(src, /connector:\s*["']/u);
    });

    it("--dialect demandé : la table reste du Drizzle NATIF du moteur", () => {
      const dest = app("eapp2");
      entity(dest, {
        name: "Post",
        fields: "title:string:unique views:int",
        dialect: "sqlite",
      });
      const src = readFileSync(
        path.join(dest, "nodefony", "entity", "Post.ts"),
        "utf8",
      );
      assert.include(src, 'from "drizzle-orm/sqlite-core"');
      assert.include(src, 'export const postTable = sqliteTable("posts"');
      assert.include(src, "Nodefony.generateSortableId()");
      assert.match(src, /title: text\("title"\)\.notNull\(\)\.unique\(\)/u);
      // Le descripteur ne fige PAS le connecteur (donnée de config, résolue au boot).
      assert.include(src, "export const PostEntity = defineEntity({");
      assert.notMatch(src, /connector:\s*["']/u);
    });

    it("le contrat d'entrée dérive la mise à jour, et exclut id/horodatages", () => {
      const dest = app("eapp3");
      entity(dest, { name: "Post", fields: "title:string" });
      const src = readFileSync(
        path.join(dest, "nodefony", "entity", "Post.schema.ts"),
        "utf8",
      );
      assert.include(src, "export const createPostSchema = z.object({");
      assert.include(src, "createPostSchema.partial()");
      assert.notInclude(src, "id:");
      assert.notInclude(src, "createdAt");
    });

    it("le controller sert REST ET la socket, avec les bons statuts", () => {
      const dest = app("eapp4");
      entity(dest, { name: "Post", fields: "title:string" });
      const src = readFileSync(
        path.join(dest, "nodefony", "controllers", "PostController.ts"),
        "utf8",
      );
      assert.include(src, '@controller("/api/posts")');
      assert.include(src, 'methods: ["GET", "WEBSOCKET"]'); // le différenciateur
      assert.include(src, "@HttpCode(201)");
      // Le décorateur RÉEL, pas la phrase de la TSDoc qui le mentionne : la
      // forme souple (`required: false`) est ce qui distingue « rejeu toléré »
      // de « clé obligatoire », et c'est elle qu'on veut voir générée.
      assert.include(src, "@Idempotent({ required: false })");
      assert.include(src, '"Location"');
      assert.include(src, "@HttpCode(204)");
      assert.include(src, "404");
    });

    // Une liste qui ne dit pas s'il en reste n'est pas paginée : le client ne
    // peut pas distinguer « c'est tout » de « demande la suite ».
    it("la liste rend une PAGE, pas un tableau nu — et son ordre est déterministe", () => {
      const dest = app("eapp4b");
      entity(dest, { name: "Post", fields: "title:string" });
      const src = readFileSync(
        path.join(dest, "nodefony", "controllers", "PostController.ts"),
        "utf8",
      );
      assert.include(src, "listPageResource(");
      assert.notInclude(src, "listResource(");
      // Tri par défaut : sans lui, deux pages consécutives peuvent montrer la
      // même ligne ou en sauter une, sans que rien ne le signale.
      assert.include(src, '[["createdAt", "DESC"], ["id", "DESC"]]');
      // Allowlist de tri : un `?order=` libre laisserait le client nommer une
      // colonne inconnue, et l'ORM lèverait — un 500 offert à qui tape au hasard.
      assert.match(src, /const SORTABLE = \[[^\]]*"title"/u);
      // 🔴 LE contrat de page du framework, pas un parseur maison. Un gabarit
      // est DISTRIBUÉ : le dialecte qu'il porte devient celui de toutes les
      // applications générées. Il a déjà porté le sien (`?sort=-champ`, JSON:API)
      // pendant que le framework parlait `?order=champ:SENS` — deux dialectes,
      // dont un seul documenté, et rien pour le signaler.
      assert.include(
        src,
        'import { parsePageQuery, parseFilters } from "nodefony"',
      );
      assert.include(src, "sortable: SORTABLE");
      // Le tri du CLIENT se départage aussi par la clé : `?order=name:ASC` sur
      // des noms égaux rendait un ordre différent par moteur (banc de
      // portabilité, #683).
      assert.include(src, 'tieBreaker: "id"');
      assert.notInclude(
        src,
        "function parseSort",
        "le controller généré ne réécrit PAS un lecteur de tri",
      );
      assert.notInclude(
        src,
        '@Query("sort")',
        "le dialecte JSON:API `?sort=-champ` a été remplacé par `?order=champ:SENS`",
      );
    });

    it("le vocabulaire de FILTRE est déclaré, et il traverse jusqu'au store", () => {
      const dest = app("eapp4bis");
      entity(dest, { name: "Author", fields: "email:string" });
      entity(dest, {
        name: "Post",
        fields:
          "title:string published:bool status:enum(draft,live) author:ref:Author",
      });
      const src = readFileSync(
        path.join(dest, "nodefony", "controllers", "PostController.ts"),
        "utf8",
      );
      // Les trois natures où l'ÉGALITÉ veut dire quelque chose — et elles seules.
      assert.include(src, 'published: "boolean"');
      assert.include(src, 'status: ["draft", "live"]');
      // Une clé étrangère se juge sur la forme de la clé VISÉE (un UUID ici) :
      // lue comme une chaîne, une forme fausse rendait 200 vide ou 500 (#466).
      assert.include(src, 'author: "uuid"');
      // Une chaîne libre n'est PAS un filtre : l'égalité stricte sur un titre
      // n'est jamais ce qu'on cherche, `?q=` répond à ça.
      assert.notInclude(src, 'title: "string"');
      assert.include(src, "as const satisfies IFilterSpec");
      // Déclaré ⇒ honoré : le filtre devient un critère de store, il n'est pas
      // appliqué après découpage (ce qui rendrait des pages incomplètes).
      assert.include(src, "parseFilters(query, FILTERS)");
      assert.include(src, "criteria: filters");
    });

    it("sans champ filtrable, la spec reste VIDE — et refuse quand même l'inconnu", () => {
      const dest = app("eapp4ter");
      entity(dest, { name: "Post", fields: "title:string" });
      const src = readFileSync(
        path.join(dest, "nodefony", "controllers", "PostController.ts"),
        "utf8",
      );
      // Le refus du paramètre inventé ne dépend d'aucun filtre déclaré : c'est
      // lui qui empêche `?titre=x` de rendre la collection entière sous un 200.
      assert.match(
        src,
        /const FILTERS = \{\s*\} as const satisfies IFilterSpec/u,
      );
      assert.include(src, "parseFilters(query, FILTERS)");
    });

    it("une relation inconnue dans ?include= est refusée, pas ignorée", () => {
      const dest = app("eapp4quater");
      entity(dest, { name: "Author", fields: "email:string" });
      entity(dest, { name: "Post", fields: "title:string author:ref:Author" });
      const src = readFileSync(
        path.join(dest, "nodefony", "controllers", "PostController.ts"),
        "utf8",
      );
      // Le `.filter(INCLUDABLE.has)` d'origine rendait la fiche SANS la relation
      // demandée, sous un 200 : le client lit « relation vide », pas « nom faux ».
      assert.notInclude(src, "filter((name) => INCLUDABLE.has(name))");
      assert.include(src, "Relation « ${name} » inconnue");
    });

    it("le code rendu d'une entité à RELATIONS n'affirme aucun type — clé uuid, clé serial, référence facultative", () => {
      // La fabrique d'échantillon lit `refs` (`string | number`) pour la colonne
      // de référence : c'est le moteur, pas un gabarit, qui écrit cette ligne —
      // la garde générique ne la voyait pas tant qu'aucun rendu n'avait de `ref:`.
      const dest = app("eapp4rel");
      entity(dest, { name: "Author", fields: "email:string" });
      entity(dest, {
        name: "Ticket",
        fields: "title:string author:ref:Author reviewer:ref:Author?",
      });
      entity(dest, { name: "Counter", fields: "label:string", id: "serial" });
      entity(dest, {
        name: "Hit",
        fields: "path:string counter:ref:Counter owner:ref:Counter?",
        id: "serial",
      });
      assertTypeSound(dest);
      const hit = readFileSync(
        path.join(dest, "nodefony", "entity", "Hit.ts"),
        "utf8",
      );
      assert.include(hit, "counter: Number(refs.Counter ??");
      assert.include(hit, "Number(refs.Counter) })");
      // `replace` passe un critère TYPÉ par la ligne : pour une clé serial,
      // `{ id }` (texte du chemin) ne compilait pas — et aucun banc ne
      // compilait l'application générée pour le voir (#683).
      const counterService = readFileSync(
        path.join(dest, "nodefony", "service", "CounterService.ts"),
        "utf8",
      );
      assert.include(
        counterService,
        'import { canonicalIntegerKey } from "@nodefony/drizzle";',
      );
      assert.include(
        counterService,
        '{ id: canonicalIntegerKey(id, "counters.id") }',
      );
      const authorService = readFileSync(
        path.join(dest, "nodefony", "service", "AuthorService.ts"),
        "utf8",
      );
      assert.notInclude(authorService, "canonicalIntegerKey");
      assert.include(authorService, "this.updateOne({ id }, complete);");
    });

    it("sans horodatage, l'ordre par défaut retombe sur l'id (jamais rien)", () => {
      const dest = app("eapp4c");
      entity(dest, {
        name: "Post",
        fields: "title:string",
        timestamps: false,
      });
      const src = readFileSync(
        path.join(dest, "nodefony", "controllers", "PostController.ts"),
        "utf8",
      );
      assert.include(src, '[["id", "DESC"]]');
      assert.notInclude(src, "createdAt");
    });

    // PUT et PATCH ne doivent PAS faire la même chose : sinon le PUT ment sur
    // son contrat (RFC 9110 §9.3.4) et l'exemple enseigne le mensonge.
    it("PUT remplace (corps complet) et PATCH retouche — la différence est réelle", () => {
      const dest = app("eapp4d");
      entity(dest, { name: "Post", fields: "title:string" });
      const ctrl = readFileSync(
        path.join(dest, "nodefony", "controllers", "PostController.ts"),
        "utf8",
      );
      const service = readFileSync(
        path.join(dest, "nodefony", "service", "PostService.ts"),
        "utf8",
      );
      // Le PUT déclare le schéma de CRÉATION (corps complet exigé), le PATCH le
      // schéma partiel — validés à la porte, puis le service les revalide.
      assert.include(
        ctrl,
        "schema: { params: idParams, body: createPostSchema }",
      );
      assert.include(
        ctrl,
        "schema: { params: idParams, body: updatePostSchema }",
      );
      assert.include(ctrl, "getPostService().replace(id, input.body)");
      assert.include(ctrl, "this.updateResource({ id }, input.body)");
      assert.include(service, "async replace(");
      assert.include(service, "createPostSchema.parse(");
    });

    // Une relation déclarée en `ref:` doit devenir une relation RÉELLE : le
    // graphe Studio et l'eager-load la consomment. Une colonne + un commentaire
    // ne sont pas une relation.
    it("`ref:` renseigne defineEntity({ relations }) et ouvre ?include=", () => {
      const dest = app("eapp4e");
      entity(dest, { name: "Author", fields: "email:string" });
      entity(dest, { name: "Post", fields: "title:string author:ref:Author" });
      const ent = readFileSync(
        path.join(dest, "nodefony", "entity", "Post.ts"),
        "utf8",
      );
      const ctrl = readFileSync(
        path.join(dest, "nodefony", "controllers", "PostController.ts"),
        "utf8",
      );
      assert.include(ent, "relations: [");
      assert.include(ent, 'type: "many-to-one"');
      assert.include(ent, 'target: "Author"');
      assert.include(ent, 'field: "author"');
      // `foreignKey` EXPLICITE : l'adapter déduirait `userId` (d'après la cible)
      // alors que la colonne porte le nom du champ. Une relation dérivée
      // pointerait une colonne qui n'existe pas.
      assert.include(ent, 'foreignKey: "author"');
      // Côté porte : allowlist d'include, jamais un include libre.
      assert.include(ctrl, 'const INCLUDABLE = new Set<string>(["author"])');
      assert.include(ctrl, "INCLUDABLE.has(name)");
    });

    // La relation n'est pas qu'un lien logique : elle pose une CONTRAINTE que la
    // base fait respecter. Le fichier rendu doit donc importer la table visée —
    // un `.references()` vers un symbole non importé ne compile pas.
    it("`ref:` pose la contrainte d'intégrité et importe la table visée", () => {
      const dest = app("eapp4fk");
      entity(dest, { name: "Author", fields: "email:string" });
      entity(dest, { name: "Post", fields: "title:string author:ref:Author" });
      const ent = readFileSync(
        path.join(dest, "nodefony", "entity", "Post.ts"),
        "utf8",
      );
      assert.include(ent, 'import { authorTable } from "./Author";');
      assert.include(
        ent,
        'author: { kind: "ref", target: () => authorTable, notNull: true, onDelete: "restrict" }',
      );
    });

    it("ref vers une entité encore NATIVE : l'entité suit sa cible, et la note dit comment porter", () => {
      const dest = app("eapp4fkn");
      entity(dest, {
        name: "Author",
        fields: "email:string",
        dialect: "sqlite",
      });
      const r = entity(dest, {
        name: "Post",
        fields: "title:string author:ref:Author",
      });
      const ent = readFileSync(
        path.join(dest, "nodefony", "entity", "Post.ts"),
        "utf8",
      );
      // Une référence portable vise une DESCRIPTION : vers une table native,
      // seule une table native compile.
      assert.include(
        ent,
        '.references(() => authorTable.id, { onDelete: "restrict" })',
      );
      const notes = (r.notes ?? []).join("\n");
      assert.include(notes, "écrite NATIVE sqlite : elle vise Author");
      assert.include(notes, "régénérer Author");
    });

    // Le sens inverse : une table native (`--dialect`) qui vise une entité
    // PORTABLE. `authorTable.id` y valait `undefined` — la description ne porte
    // pas de colonnes —, et le démarrage tombait dans la construction de la clé
    // étrangère (banc de portabilité, #683).
    it("table NATIVE vers une entité PORTABLE : la colonne se lit sur la table du dialecte", () => {
      const dest = app("eapp4fkp");
      entity(dest, { name: "Author", fields: "email:string" });
      entity(dest, {
        name: "Post",
        fields: "title:string author:ref:Author",
        dialect: "sqlite",
      });
      const ent = readFileSync(
        path.join(dest, "nodefony", "entity", "Post.ts"),
        "utf8",
      );
      assert.include(
        ent,
        '.references(() => authorTable.table("sqlite").id, { onDelete: "restrict" })',
      );
      assert.notInclude(ent, "() => authorTable.id");
    });

    // Une entité sans champ produit un CRUD qui « marche » et ne transporte rien.
    // Ce qu'un front (Studio, terminal, agent) doit pouvoir demander AU PROJET
    // plutôt que le deviner : ses connecteurs, ses entités, la traduction réelle
    // des types dans son moteur.
    it("le contexte du projet décrit ce que le projet offre RÉELLEMENT", () => {
      const dest = app("eapp4m");
      entity(dest, { name: "Author", fields: "email:string" });
      const context = getScaffoldContext(dest);
      assert.isNotNull(context);
      const ctx = context;

      // Les connecteurs viennent de la configuration, pas d'une liste figée.
      assert.isAtLeast(ctx.connectors.length, 1);
      assert.deepEqual(
        ctx.connectors.map((c) => c.name),
        ["default"],
      );
      assert.equal(ctx.connectors[0]!.dialect, "sqlite");

      // Les entités existantes : c'est ce que `ref:` peut viser.
      const appTarget = ctx.targets.find((t) => t.kind === "app");
      assert.isDefined(appTarget);
      assert.include(ctx.entities[appTarget.name]!, "Author");
      // Le schéma Zod n'est pas une entité — il ne doit pas polluer les choix.
      assert.notInclude(ctx.entities[appTarget.name]!, "Author.schema");

      // La traduction par moteur est MONTRÉE : c'est elle qui guide le choix.
      const json = ctx.columnTypes.find((t) => t.type === "json");
      assert.isDefined(json);
      assert.include(json.byDialect.postgres, "jsonb");
      assert.equal(json.byDialect.sqlite, "text");
    });

    it("hors projet, le contexte est nul plutôt qu'inventé", () => {
      assert.isNull(getScaffoldContext(os.tmpdir()));
    });

    // Chercher le premier `dialect:` du fichier faisait générer TOUTES les
    // entités dans le moteur du premier connecteur, sans un mot — une entité
    // « analytics » naissait en SQLite alors que sa base est PostgreSQL.
    it("plusieurs connecteurs : chacun garde SON moteur", () => {
      const dest = app("eapp4n");
      const configPath = path.join(dest, "nodefony.config.ts");
      const config = readFileSync(configPath, "utf8").replace(
        '"@nodefony/drizzle",',
        `use("@nodefony/drizzle", {
      connectors: {
        default: { dialect: "sqlite" },
        analytics: { dialect: "postgres" },
      },
    }),`,
      );
      writeFileSync(configPath, config);

      const ctx = getScaffoldContext(dest);
      assert.deepEqual(ctx?.connectors, [
        { name: "default", dialect: "sqlite" },
        { name: "analytics", dialect: "postgres" },
      ]);

      // Et le scaffold suit : l'entité posée sur `analytics` vit en PostgreSQL.
      const visit = entity(dest, {
        name: "Visit",
        fields: "path:string meta:json",
        connector: "analytics",
      });
      const src = readFileSync(
        path.join(dest, "nodefony", "entity", "Visit.ts"),
        "utf8",
      );
      // Le moteur n'est plus figé dans le fichier : il est lu au démarrage. Il
      // reste NOMMÉ dans le compte rendu — c'est lui qui dit sur quelle base
      // la table atterrit.
      assert.notInclude(src, "drizzle-orm/");
      assert.include(src, 'meta: { kind: "json", notNull: true }');
      assert.include(src, 'connector: "analytics"');
      assert.include(
        (visit.notes ?? []).join("\n"),
        "sur le connecteur « analytics » (postgres)",
      );
    });

    // Vu sur l'app de CE dépôt bootée sur MongoDB : la page ORM de Studio
    // montrait `default`, un secondaire ET `nodefony` ; « Créer » ne proposait
    // que les deux premiers — impossible d'y créer une entité document alors
    // que le générateur la sait écrire (`--connector nodefony`).
    describe("application aux DEUX ORM", () => {
      /** App drizzle à laquelle on ajoute mongoose, et une infra déclarée. */
      const hybrid = (name: string, databaseUrl: string): string => {
        const dest = app(name);
        const pkgPath = path.join(dest, "package.json");
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
          dependencies: Record<string, string>;
        };
        pkg.dependencies["@nodefony/mongoose"] = "*";
        writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
        const dotenvPath = path.join(dest, ".env");
        writeFileSync(
          dotenvPath,
          `${readFileSync(dotenvPath, "utf8")}NF_DATABASE_URL=${databaseUrl}\n`,
        );
        return dest;
      };
      // L'alias de plateforme est lu aussi : un shell qui le porte
      // déciderait à la place du décor.
      let savedAlias: string | undefined;
      beforeEach(() => {
        savedAlias = process.env.DATABASE_URL;
        delete process.env.DATABASE_URL;
      });
      afterEach(() => {
        if (savedAlias === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = savedAlias;
      });

      it("infra MongoDB : le connecteur de Mongoose s'ajoute à ceux de Drizzle", () => {
        const dest = hybrid(
          "ehyb-mongo",
          "mongodb://127.0.0.1:27017/ehyb?directConnection=true",
        );
        const connectors = getScaffoldContext(dest)?.connectors ?? [];
        assert.deepEqual(
          connectors.map((c) => [c.name, c.dialect]),
          [
            ["default", "sqlite"],
            ["nodefony", "mongodb"],
          ],
        );
        // Et la question du formulaire le propose, sans changer le défaut.
        const question = hydrateQuestion(
          getScaffoldSpec("entity")[0]!.questions.find(
            (q) => q.key === "connector",
          )!,
          getScaffoldContext(dest),
        );
        assert.deepEqual(
          question.choices?.map((c) => c.value),
          ["default", "nodefony"],
        );
        assert.equal(question.default, "default");
      });

      it("infra SQL : Mongoose n'est pas chargé, son connecteur n'est pas proposé", () => {
        const dest = hybrid(
          "ehyb-sql",
          "postgres://demo:demo@127.0.0.1:5432/demo",
        );
        assert.deepEqual(
          getScaffoldContext(dest)?.connectors.map((c) => c.name),
          ["default"],
        );
      });

      it("le connecteur proposé produit bien une entité document", () => {
        const dest = hybrid(
          "ehyb-gen",
          "mongodb://127.0.0.1:27017/ehyb?directConnection=true",
        );
        entity(dest, {
          name: "Note",
          fields: "title:string",
          connector: "nodefony",
        });
        const src = readFileSync(
          path.join(dest, "nodefony", "entity", "Note.ts"),
          "utf8",
        );
        assert.notInclude(src, "sqliteTable");
        assert.include(src, 'connector: "nodefony"');
      });
    });

    it("refuse une entité sans champ, et n'écrit rien", () => {
      const dest = app("eapp4g");
      const before = snapshotTree(dest);
      assert.throws(
        () => entity(dest, { name: "Post", fields: "" }),
        /aucun champ/u,
      );
      assertTreeUnchanged(before, dest);
    });

    it("enum et défaut traversent jusqu'au fichier généré", () => {
      const dest = app("eapp4h");
      entity(dest, {
        name: "Post",
        fields:
          "status:enum(draft,published)=draft views:int=0 title:string:index",
      });
      const ent = readFileSync(
        path.join(dest, "nodefony", "entity", "Post.ts"),
        "utf8",
      );
      const schema = readFileSync(
        path.join(dest, "nodefony", "entity", "Post.schema.ts"),
        "utf8",
      );
      // La colonne porte l'énumération — un CHECK en base, l'union au type…
      // …et le défaut LITTÉRAL : DEFAULT SQL dans la migration ET côté JS.
      assert.include(
        ent,
        'status: { kind: "enum", values: ["draft", "published"], notNull: true, default: "draft" }',
      );
      assert.include(ent, 'views: { kind: "int", notNull: true, default: 0 }');
      // …tandis que Zod le fait respecter à l'entrée, sur tous les transports.
      assert.include(schema, 'z.enum(["draft", "published"])');
      // `:index` produit un index RÉEL, préfixé par la table (unicité globale).
      assert.include(ent, '{ name: "posts_title_idx", on: ["title"] }');
    });

    // Le test data ne prouve pas que la ressource est SERVIE : routage,
    // décorateurs, statuts et sérialisation ne sont traversés qu'en HTTP réel.
    it("génère un test HTTP de bout en bout, hors du glob par défaut", () => {
      const dest = app("eapp4i");
      entity(dest, { name: "Post", fields: "title:string:unique" });
      const e2e = readFileSync(
        path.join(dest, "tests", "post.e2e.test.ts"),
        "utf8",
      );
      assert.include(e2e, "expect(created.status).toBe(201)");
      assert.include(e2e, '"location"');
      assert.include(e2e, "toBe(422)");
      assert.include(e2e, "expect(page.hasNext).toBe(true)");
      assert.include(e2e, "expect(removed.status).toBe(204)");
      assert.include(e2e, 'method: "PATCH"');
      // Champ unique déclaré → le doublon DOIT être éprouvé.
      assert.include(e2e, "expect(duplicate.status).toBe(409)");
    });

    // Sans cette garde, l'app se génère mais ne démarre plus : l'ORM résout les
    // relations au connect et lève sur une cible inconnue — un message qui parle
    // de registre d'entités, jamais du champ fautif.
    it("refuse une relation vers une entité qui n'existe pas, et n'écrit rien", () => {
      const dest = app("eapp4k");
      const before = snapshotTree(dest);
      assert.throws(
        () => entity(dest, { name: "Post", fields: "author:ref:Ghost" }),
        /Ghost/u,
      );
      assertTreeUnchanged(before, dest);
    });

    it("le test data généré enregistre les entités cibles des relations", () => {
      const dest = app("eapp4l");
      entity(dest, { name: "Author", fields: "email:string" });
      entity(dest, { name: "Post", fields: "title:string author:ref:Author" });
      const src = readFileSync(
        path.join(dest, "tests", "post.test.ts"),
        "utf8",
      );
      assert.include(
        src,
        'import { AuthorEntity } from "../nodefony/entity/Author"',
      );
      assert.include(
        src,
        "entityRegistry.register({ ...AuthorEntity, connector: ORM })",
      );
      assert.include(src, 'entityRegistry.unregister("Author", ORM)');
    });

    it("l'échantillon d'une RÉFÉRENCE est un uuid — la colonne l'est aussi", () => {
      // La colonne qui porte une relation prend le type de la clé visée : `uuid`
      // dès que l'identifiant n'est pas `serial` (`foreignKeyColumn`). Un
      // échantillon textuel (`author-1`) passe en SQLite, où un `uuid` et un
      // texte sont le MÊME type — et fait rendre 500 à la ressource en
      // PostgreSQL : « invalid input syntax for type uuid ». Mesuré au banc du
      // code généré, sur une application PostgreSQL.
      const dest = app("eapp4m");
      entity(dest, { name: "Author", fields: "email:string" });
      entity(dest, { name: "Post", fields: "title:string author:ref:Author" });
      // L'échantillon vit dans l'ENTITÉ, et non plus dans chaque test : ses
      // deux tests, la documentation et toute amorce de données parlent du même
      // objet. Trois copies divergeraient au premier champ ajouté.
      const src = readFileSync(
        path.join(dest, "nodefony", "entity", "Post.ts"),
        "utf8",
      );
      assert.include(src, "00000000-0000-4000-8000-");
      assert.notInclude(src, "author: `author-${n}`");
      // Et la valeur inventée n'est qu'un REPLI : quand l'appelant a créé la
      // ligne parente, c'est SON identifiant qui est posé. Sans cela, la clé
      // étrangère serait refusée par la base — la contrainte est réelle depuis
      // que les relations la posent.
      assert.include(src, "refs.Author ??");
    });

    it("l'application à ORM porte l'outil qui ÉCRIT les migrations", () => {
      // `nodefony orm:generate` est le geste que les documents de l'application
      // prescrivent juste après une entité modifiée — et il pilote un outil
      // TIERS. Déclaré seulement au moment où `create entity` l'ajoute, le
      // paquet n'est pas pour autant INSTALLÉ : la commande échoue alors du
      // premier coup sur une application fraîche. Mesuré au banc de
      // découvrabilité : trois agents sur trois l'ont posé à la main.
      //
      // Il n'a rien à faire dans les dépendances d'exécution — il ÉCRIT les
      // migrations, il ne les applique pas —, ni dans une application sans ORM.
      // Dans les DEUX presets, sans condition : `minimal` est fait pour
      // GRANDIR, et le jour où il gagne l'ORM le mur reviendrait. Le coût est
      // une dépendance de développement inutilisée ; le prix de l'autre choix
      // est un refus au pire moment.
      for (const preset of ["complete", "minimal"]) {
        const dest = app(`kitdep-${preset}`, preset);
        const pkg = readJson(path.join(dest, "package.json"));
        assert.property(
          pkg["devDependencies"],
          "drizzle-kit",
          `${preset} : l'outil qui écrit les migrations manque`,
        );
        // Il ÉCRIT les migrations, il ne les applique pas : rien à faire dans
        // les dépendances d'exécution, qui partent dans l'image de production.
        assert.notProperty(pkg["dependencies"] ?? {}, "drizzle-kit");
      }
    });

    it("une dépendance ajoutée au manifeste est RAPPORTÉE, pas seulement écrite", () => {
      // Le fait remonte dans le résultat, et c'est ce qui permet à la ligne de
      // commande d'INSTALLER. Tant qu'il ne vivait que dans une note en
      // français, le générateur déclarait un paquet que `node_modules` n'avait
      // pas — et la commande suivante échouait sur lui.
      // Le cas RÉEL que la garde du générateur couvre : une application créée
      // avant que le gabarit ne déclare la dépendance — ou installée sans elle.
      const dest = app("depsrap");
      const manifeste = path.join(dest, "package.json");
      const pkg = readJson(manifeste);
      delete pkg["dependencies"]!["drizzle-orm"];
      writeFileSync(manifeste, `${JSON.stringify(pkg, null, 2)}\n`);

      const res = entity(dest, { name: "Ticket", fields: "label:string" });
      assert.includeMembers(
        res.depsAdded ?? [],
        ["drizzle-orm"],
        "l'entité importe drizzle-orm en direct : son ajout doit être rapporté",
      );
      assert.property(
        readJson(manifeste)["dependencies"],
        "drizzle-orm",
        "la garde a rapporté un ajout qu'elle n'a pas écrit",
      );
    });

    it("la CI générée reste un YAML VALIDE, heredoc compris", () => {
      // Le défaut que ce cas ferme, vu sur l'artefact rendu : l'étape qui crée
      // les bases de test de MySQL porte un heredoc, dont le délimiteur de fin
      // doit rester DANS la marge du bloc `run: |` — c'est la désindentation du
      // scalaire YAML qui le remet en colonne 0 pour le shell. Écrit en colonne
      // 0 dans le gabarit, il TERMINE le bloc, et le workflow entier cesse de
      // se parser. Rien ne le disait : le rendu contenait bien les bonnes
      // lignes, et les assertions du dépôt lisent des chaînes.
      //
      // Le contrôle est structurel et sans dépendance : dans un workflow, la
      // colonne 0 n'appartient qu'aux clés de premier niveau.
      for (const database of ["postgres", "mysql"]) {
        const dest = path.join(tmp, `ciyml-${database}`);
        scaffold(dest, {
          name: `ciyml${database}`,
          preset: "complete",
          frontend: "none",
          database,
        });
        const src = readFileSync(
          path.join(dest, ".github", "workflows", "ci.yml"),
          "utf8",
        );
        src.split("\n").forEach((ligne, i) => {
          if (ligne === "" || ligne.startsWith(" ") || ligne.startsWith("#")) {
            return;
          }
          assert.match(
            ligne,
            /^[a-z][\w-]*:/u,
            `${database} — ligne ${i + 1} hors structure : « ${ligne} »`,
          );
        });
      }
    });

    it("sur un moteur SERVEUR, le test d'entité n'ouvre aucune base en mémoire", () => {
      // Une entité écrite pour PostgreSQL n'a pas de schéma SQLite : l'ORM
      // refuse de la monter en mémoire, en nommant l'entité. Le test généré
      // garde donc ce qui vaut partout — le CONTRAT d'entrée — et laisse la
      // couche données à la suite e2e, qui parle au serveur réel.
      const dest = path.join(tmp, "eapp4n");
      scaffold(dest, {
        name: "eapp4n",
        preset: "complete",
        frontend: "none",
        database: "postgres",
      });
      entity(dest, { name: "Ticket", fields: "label:string" });
      const src = readFileSync(
        path.join(dest, "tests", "ticket.test.ts"),
        "utf8",
      );
      assert.notInclude(src, ":memory:");
      assert.notInclude(src, "DrizzleOrm");
      assert.include(src, "createTicketSchema.parse({})");
    });

    it("sans champ unique, le cas 409 n'est PAS généré (il ne pourrait pas passer)", () => {
      const dest = app("eapp4j");
      entity(dest, { name: "Post", fields: "title:string" });
      const e2e = readFileSync(
        path.join(dest, "tests", "post.e2e.test.ts"),
        "utf8",
      );
      assert.notInclude(e2e, "409");
    });

    it("sans relation, aucune mécanique d'include n'est générée", () => {
      const dest = app("eapp4f");
      entity(dest, { name: "Post", fields: "title:string" });
      const ent = readFileSync(
        path.join(dest, "nodefony", "entity", "Post.ts"),
        "utf8",
      );
      const ctrl = readFileSync(
        path.join(dest, "nodefony", "controllers", "PostController.ts"),
        "utf8",
      );
      assert.notInclude(ent, "relations:");
      assert.notInclude(ctrl, "INCLUDABLE");
      assert.notInclude(ctrl, "parseInclude");
    });

    it("le service porte la validation — donc tous les transports en profitent", () => {
      const dest = app("eapp5");
      entity(dest, { name: "Post", fields: "title:string" });
      const src = readFileSync(
        path.join(dest, "nodefony", "service", "PostService.ts"),
        "utf8",
      );
      assert.include(src, "extends AbstractCrudService<PostRow>");
      assert.include(src, "beforeCreate");
      assert.include(src, "createPostSchema.parse(data)");
      // Repository résolu au PREMIER USAGE : l'ORM ne se connecte qu'à onBoot.
      assert.include(src, "export function getPostService()");
    });

    it("câble l'index : @entities créé de toutes pièces + @controllers complété", () => {
      const dest = app("eapp6");
      entity(dest, { name: "Post", fields: "title:string" });
      const index = readFileSync(path.join(dest, "index.ts"), "utf8");

      // Import NOMMÉ : un descripteur d'entité est une const exportée, pas un default
      // (contrairement à un controller). Un `import X from …` ne compilerait pas.
      assert.include(
        index,
        'import { PostEntity } from "./nodefony/entity/Post";',
      );
      assert.include(index, 'import { entities } from "@nodefony/orm-core";');
      // L'application `complete` naît AVEC son entité `User` : le décorateur existe
      // donc déjà, et la liste s'allonge au lieu d'être créée.
      assert.match(index, /@entities\(\[UserEntity, PostEntity\]\)/u);
      assert.match(index, /@controllers\(\[[^\]]*PostController\]\)/u);
    });

    it("deuxième entité : le décorateur EXISTANT est complété, pas dupliqué", () => {
      const dest = app("eapp7");
      entity(dest, { name: "Post", fields: "title:string" });
      entity(dest, { name: "Comment", fields: "body:text" });
      const index = readFileSync(path.join(dest, "index.ts"), "utf8");

      assert.match(
        index,
        /@entities\(\[UserEntity, PostEntity, CommentEntity\]\)/u,
      );
      assert.strictEqual(index.match(/@entities\(/gu)?.length, 1);
      // L'import du décorateur ne doit pas être ajouté deux fois.
      assert.strictEqual(
        index.match(/import \{ entities \} from "@nodefony\/orm-core";/gu)
          ?.length,
        1,
      );
      // ⚠️ RÉGRESSION : la 2ᵉ entité passait par le wiring des CONTROLLERS, qui écrit
      // un import PAR DÉFAUT → `MISSING_EXPORT "default"` au build (vécu). Un
      // descripteur d'entité est une const NOMMÉE — les DEUX imports doivent l'être.
      assert.include(
        index,
        'import { CommentEntity } from "./nodefony/entity/Comment";',
      );
      assert.notMatch(index, /import \w+Entity from /u);
    });

    it("trois entités : chaque import reste nommé, la liste s'allonge", () => {
      const dest = app("eapp7b");
      entity(dest, { name: "Post", fields: "title:string" });
      entity(dest, { name: "Comment", fields: "body:text" });
      entity(dest, { name: "Tag", fields: "label:string" });
      const index = readFileSync(path.join(dest, "index.ts"), "utf8");

      assert.match(
        index,
        /@entities\(\[UserEntity, PostEntity, CommentEntity, TagEntity\]\)/u,
      );
      assert.notMatch(index, /import \w+Entity from /u);
    });

    it("--dialect postgres : pgTable et jsonb", () => {
      const dest = app("eapp8");
      entity(dest, {
        name: "Post",
        fields: "meta:json",
        dialect: "postgres",
      });
      const src = readFileSync(
        path.join(dest, "nodefony", "entity", "Post.ts"),
        "utf8",
      );
      assert.include(src, 'from "drizzle-orm/pg-core"');
      assert.include(src, "pgTable");
      assert.include(src, 'jsonb("meta")');
    });

    it("🔴 #679 — --dialect ≠ moteur du connecteur : écart DIT, aucune migration réclamée", () => {
      // Le connecteur versionne ses migrations : sans la garde, le moteur
      // réclamait la migration d'une table PostgreSQL sur une base SQLite, et
      // `create` sortait en 70 sur un refus connu d'avance.
      const dest = app("eapp8b");
      mkdirSync(path.join(dest, "migrations"), { recursive: true });
      writeFileSync(
        path.join(dest, "migrations", "0000_init.sql"),
        "-- init\n",
      );

      const pg = entity(dest, {
        name: "PgAuthor",
        fields: "email:string",
        dialect: "postgres",
      });
      assert.isUndefined(pg.migration);
      assert.deepEqual(pg.foreignDialect, {
        dialect: "postgres",
        connector: "default",
        connectorDialect: "sqlite",
      });
      const notes = (pg.notes ?? []).join("\n");
      assert.include(notes, "le connecteur « default » est sqlite");
      assert.include(notes, "nodefony.doctor.entityDialect");
      assert.notInclude(notes, "orm:generate --name pg_authors --apply");

      // Témoin : le MÊME décor, sans --dialect, réclame bien la migration —
      // sinon l'assertion ci-dessus passerait pour une autre raison.
      const native = entity(dest, { name: "Author", fields: "email:string" });
      assert.isUndefined(native.foreignDialect);
      assert.equal(native.migration?.table, "authors");
    });

    it("--no-controller : ni controller ni wiring de controller", () => {
      const dest = app("eapp9");
      entity(dest, { name: "Post", fields: "title:string", controller: false });
      assert.isFalse(
        existsSync(
          path.join(dest, "nodefony", "controllers", "PostController.ts"),
        ),
      );
      const index = readFileSync(path.join(dest, "index.ts"), "utf8");
      // L'application `complete` naît AVEC son entité `User` : le décorateur existe
      // donc déjà, et la liste s'allonge au lieu d'être créée.
      assert.match(index, /@entities\(\[UserEntity, PostEntity\]\)/u);
      assert.notInclude(index, "PostController");
    });

    describe("sondes des tests générés (tri et filtre ÉPROUVABLES)", () => {
      // Ces deux sondes décident si un test e2e est ÉMIS. Se tromper ne casse
      // pas la génération : elle émet un test qui échoue sur du code correct
      // (le cas vécu), ou n'en émet aucun là où il en fallait un. Ni le
      // typecheck ni les assertions de chaînes ne le voient.
      const champ = (o: object) => ({ nullable: false, ...o }) as never;

      it("un booléen offre son contraire — de quoi prouver que le filtre FILTRE", () => {
        const probe = filterProbe([champ({ name: "publie", type: "bool" })]);
        assert.deepStrictEqual(probe, {
          name: "publie",
          match: "true",
          matchJson: "true",
          other: "false",
          otherJson: "false",
        });
      });

      it("une énumération à DEUX valeurs les offre ; à UNE seule, elle ne prouve rien", () => {
        const deux = filterProbe([
          champ({
            name: "statut",
            type: "enum",
            values: ["draft", "published"],
          }),
        ]);
        assert.strictEqual(deux?.name, "statut");
        assert.strictEqual(deux?.match, "draft");
        assert.strictEqual(deux?.otherJson, '"published"');
        // Une seule valeur : aucune ligne témoin n'est fabricable, donc
        // « toutes les lignes portent la valeur demandée » serait vrai même
        // avec le filtre débranché.
        assert.isNull(
          filterProbe([
            champ({ name: "statut", type: "enum", values: ["draft"] }),
          ]),
        );
      });

      it("une clé étrangère seule ne se prête PAS au test — poser une 2ᵉ valeur sortirait du sujet", () => {
        assert.isNull(
          filterProbe([
            champ({ name: "titre", type: "string" }),
            champ({ name: "auteur", type: "ref", target: "Author" }),
          ]),
        );
      });

      it("un filtre `string` ne peut REFUSER aucune valeur — aucun test de rejet n'est émis", () => {
        // Le défaut vécu : le test visait le premier filtre déclaré quel qu'il
        // soit et exigeait un 400. Sur une entité dont le seul filtre est une
        // clé étrangère à identifiant textuel, il réclamait le refus d'une
        // valeur parfaitement valide — et mettait en défaut le générateur.
        assert.isNull(malformedProbe([{ name: "auteur", def: '"string"' }]));
      });

      it("booléen, entier et énumération savent refuser — chacun sa valeur fautive", () => {
        assert.deepStrictEqual(
          malformedProbe([{ name: "actif", def: '"boolean"' }]),
          {
            name: "actif",
            value: "oui",
          },
        );
        assert.deepStrictEqual(
          malformedProbe([{ name: "auteur", def: '"int"' }]),
          {
            name: "auteur",
            value: "abc",
          },
        );
        // Un identifiant refuse ce qui n'en a pas la forme — UUID comme ObjectId.
        for (const def of ['"uuid"', '"objectId"']) {
          assert.deepStrictEqual(malformedProbe([{ name: "auteur", def }]), {
            name: "auteur",
            value: "pas-un-identifiant",
          });
        }
        // Le premier filtre RÉFUTABLE est retenu, pas le premier déclaré.
        assert.deepStrictEqual(
          malformedProbe([
            { name: "auteur", def: '"string"' },
            { name: "statut", def: '["draft", "published"]' },
          ]),
          { name: "statut", value: "valeur-hors-domaine" },
        );
      });
    });

    describe("ancre de la classe Module (findModuleClassAnchor)", () => {
      it("remonte les décorateurs de classe, parenthèses imbriquées comprises", () => {
        const source =
          `import { Module } from "nodefony";\n\n` +
          `@services([A])\n` +
          `@entities([defineEntity(x)])\n` +
          `class App extends Module {}\n`;
        const at = findModuleClassAnchor(source);
        assert.isNumber(at);
        // L'insertion se fait AU-DESSUS des décorateurs, pas entre eux et la classe.
        assert.strictEqual(
          source.slice(at as number),
          "@services([A])\n@entities([defineEntity(x)])\nclass App extends Module {}\n",
        );
      });

      it("sans décorateur : l'ancre est la classe elle-même", () => {
        const source = `import { Module } from "nodefony";\n\nclass App extends Module {}\n`;
        assert.strictEqual(
          source.slice(findModuleClassAnchor(source) as number),
          "class App extends Module {}\n",
        );
      });

      it("aucune classe Module → undefined (l'appelant rend son geste manuel)", () => {
        assert.isUndefined(findModuleClassAnchor(`export const x = 1;\n`));
      });

      // 🔴 GARDE ANTI-ReDoS. L'ancienne regex `(?:@[\w.]+\([\s\S]*?\)\s*)*class …`
      // était EXPONENTIELLE au backtracking, et son pire cas était précisément le
      // cas d'échec de l'appelant (aucune classe à trouver) : mesuré 636 ms à 26
      // décorateurs, ×3,5 par paire — ~40 s à 34, des heures à 60. La commande
      // figeait au lieu de dire « ajoute à la main ». Ce test échoue par TIMEOUT
      // si le balayage redevient une regex ambiguë.
      it("60 décorateurs sans classe : rend la main immédiatement", () => {
        const evil = "@a()".repeat(60) + "class X extends Modul";
        const started = process.hrtime.bigint();
        assert.isUndefined(findModuleClassAnchor(evil));
        const ms = Number(process.hrtime.bigint() - started) / 1e6;
        assert.isBelow(
          ms,
          50,
          `${ms.toFixed(1)} ms — backtracking exponentiel`,
        );
      });
    });

    it("nom normalisé : PostEntity → Post (le suffixe n'est jamais redoublé)", () => {
      const dest = app("eapp10");
      entity(dest, { name: "PostEntity", fields: "title:string" });
      assert.isTrue(
        existsSync(path.join(dest, "nodefony", "entity", "Post.ts")),
      );
    });

    it("--connector : l'ENTITÉ porte le connecteur, pas seulement le service", () => {
      // ⚠️ RÉGRESSION (vécue en important un schéma tiers sur une base dédiée) : seul
      // le service lisait `--connector`. Le descripteur, lui, restait sur `default` →
      // les tables étaient créées dans la base de l'APP pendant que le service les
      // cherchait dans l'autre. Les deux moitiés de la chaîne parlaient de deux bases.
      const dest = app("eapp13");
      entity(dest, {
        name: "Post",
        fields: "title:string",
        connector: "wordpress",
      });
      const src = readFileSync(
        path.join(dest, "nodefony", "entity", "Post.ts"),
        "utf8",
      );
      assert.match(src, /connector: "wordpress"/u);
      const service = readFileSync(
        path.join(dest, "nodefony", "service", "PostService.ts"),
        "utf8",
      );
      assert.include(service, 'ormRegistry.get("wordpress")');
    });

    it("connecteur par défaut : l'entité ne fige RIEN (donnée de config)", () => {
      const dest = app("eapp14");
      entity(dest, { name: "Post", fields: "title:string" });
      const src = readFileSync(
        path.join(dest, "nodefony", "entity", "Post.ts"),
        "utf8",
      );
      assert.notMatch(src, /connector:\s*["']/u);
    });

    it("une RELATION en DERNIER champ : la table se ferme proprement", () => {
      // ⚠️ RÉGRESSION (vécue en appliquant un vrai schéma) : eta supprime le saut de
      // ligne qui suit une interpolation, donc `});` remontait sur la dernière ligne
      // rendue. Tant qu'elle finissait par une virgule, `…,});` restait VALIDE —
      // invisible. Mais le commentaire de fin de ligne d'un champ `ref` avalait la
      // fermeture : `…, // → User.id …});` ne compile pas.
      const dest = app("eapp12");
      // La cible d'une relation doit exister : l'ORM la résout au connect et lève
      // sinon (l'app ne démarrerait pas). Le scaffold refuse donc en amont.
      entity(dest, { name: "Author", fields: "email:string" });
      // `timestamps: false` : SANS ça, createdAt/updatedAt suivent la relation et le
      // commentaire n'est plus en dernière position — le bug ne se reproduit pas.
      entity(dest, {
        name: "Comment",
        fields: "body:text author:ref:Author",
        timestamps: false,
      });
      const src = readFileSync(
        path.join(dest, "nodefony", "entity", "Comment.ts"),
        "utf8",
      );
      // Le commentaire de la relation est bien SUIVI d'un saut de ligne avant la
      // fermeture de l'objet de colonnes — laquelle porte maintenant le 3ᵉ
      // argument (l'index automatique de la colonne de jointure).
      assert.match(src, /\/\/ → Author\.id[^\n]*\n\s*\},/u);
      assert.notMatch(src, /\}\);.*\/\//u);
      // L'index EST là, et il porte bien sur la colonne de relation.
      assert.include(src, '{ name: "comments_author_idx", on: ["author"] }');
      // La ligne se dérive de la description : aucune interface à refermer.
      assert.include(src, "export type CommentRow = RowOf<");
    });

    it("relation vers SOI dès la création — le fichier visé est celui qu'on écrit", () => {
      // Seul le générateur de code était éprouvé (entityFields.test) ; la
      // COMMANDE refusait l'auto-référence, la cible « n'existant pas encore ».
      const dest = app("eapp-self");
      entity(dest, {
        name: "Category",
        fields: "name:string parent:ref:Category?",
      });
      const src = readFileSync(
        path.join(dest, "nodefony", "entity", "Category.ts"),
        "utf8",
      );
      // Vers soi : `"self"`, pas un thunk vers la constante en cours de
      // définition — son type serait implicite (TS7022).
      assert.include(
        src,
        'parent: { kind: "ref", target: "self", onDelete: "set null" }',
      );
      assert.notInclude(src, 'from "./Category"');
      // L'échantillon LIT `refs` pour le lien vers soi : il doit donc le
      // déclarer, même quand aucun autre parent n'existe (`TS2304` sinon).
      assert.include(src, "refs.Category");
      assert.match(
        src,
        /categorySample = \(\s*n: number,\s*refs: Partial<Record/u,
      );
      // Les TESTS générés, eux, importaient et enregistraient l'entité une
      // seconde fois comme « parent » — `TS2300 Duplicate identifier` au
      // typecheck de l'application, invisible à tout ce qui lit le rendu.
      const unit = readFileSync(
        path.join(dest, "tests", "category.test.ts"),
        "utf8",
      );
      const e2e = readFileSync(
        path.join(dest, "tests", "category.e2e.test.ts"),
        "utf8",
      );
      for (const [nom, texte, motif] of [
        ["category.test.ts", unit, /import \{ CategoryEntity \}/gu],
        ["category.e2e.test.ts", e2e, /import \{ categorySample \}/gu],
      ] as const) {
        assert.lengthOf(
          [...texte.matchAll(motif)],
          1,
          `${nom} importe l'entité une seule fois`,
        );
      }
      assert.lengthOf(
        [...unit.matchAll(/entityRegistry\.register\(/gu)],
        1,
        "l'entité n'est enregistrée qu'une fois",
      );
      // Son parent n'est ni semé ni créé : la racine d'un arbre n'en a pas.
      assert.notInclude(unit, "parents.Category");
      assert.notInclude(e2e, 'parents["Category"]');
    });

    it("le décor e2e choisit son moteur à l'EXÉCUTION, même né en SQLite", () => {
      // Vécu au banc de portabilité : né SQLite, le décor ne savait vider qu'un
      // fichier — pointé vers PostgreSQL, il ne remettait jamais la base à zéro.
      for (const database of ["sqlite", "postgres"] as const) {
        const dest = path.join(tmp, `eapp-runtime-db-${database}`);
        scaffold(dest, {
          name: "shop",
          preset: "complete",
          frontend: "none",
          database,
        });
        const setup = readFileSync(
          path.join(dest, "tests", "e2e.setup.ts"),
          "utf8",
        );
        const migr = readFileSync(
          path.join(dest, "tests", "migrations.e2e.test.ts"),
          "utf8",
        );
        assert.include(setup, 'E2E_BASE_URL.startsWith("sqlite:")', database);
        assert.include(
          setup,
          '"orm:reset", "--yes", "--drop-accounts"',
          database,
        );
        assert.include(migr, "if (SPARE_URL === null)", database);
        const fallback =
          database === "postgres"
            ? `"postgres://shop:shop-dev@127.0.0.1:5432/shop"`
            : "";
        assert.include(setup, `e2eDatabases(${fallback}).e2e`, database);
        assert.include(migr, `e2eDatabases(${fallback}).scratch`, database);
      }
    });

    it("une référence suit la clé de sa CIBLE, et les tests sèment TOUTE la chaîne", () => {
      // Vécu au banc de portabilité : `Book` en serial visant un `Author` en
      // uuid recevait `author: z.number()` (toute création en 422), et les tests
      // de `Review` → `Book` → `Author` ne connaissaient pas `Author`.
      const dest = app("eapp-chain");
      entity(dest, { name: "Author", fields: "email:string:unique" });
      entity(dest, {
        name: "Book",
        fields: "title:string author:ref:Author",
        id: "serial",
      });
      entity(dest, { name: "Review", fields: "stars:int book:ref:Book" });
      const read = (rel: string): string =>
        readFileSync(path.join(dest, rel), "utf8");
      assert.match(
        read("nodefony/entity/Book.schema.ts"),
        /author: z\.string\(\)/u,
      );
      assert.match(
        read("nodefony/entity/Book.ts"),
        /author: String\(refs\.Author/u,
      );
      // Et la clé serial de `Book` est bien vue par `Review`.
      assert.match(
        read("nodefony/entity/Review.schema.ts"),
        /book: z\.int32\(\)/u,
      );

      const unit = read("tests/review.test.ts");
      assert.include(
        unit,
        'import { AuthorEntity } from "../nodefony/entity/Author"',
      );
      assert.include(
        unit,
        'import { BookEntity, bookSample } from "../nodefony/entity/Book"',
      );
      assert.include(
        unit,
        "entityRegistry.register({ ...AuthorEntity, connector: ORM });",
      );
      const seedAuthor = unit.indexOf("parents.Author = await seedEntityRow");
      const seedBook = unit.indexOf("parents.Book = await seedEntityRow");
      assert.ok(
        seedAuthor !== -1 && seedAuthor < seedBook,
        "Author semé AVANT Book",
      );
      assert.match(
        unit,
        /parents\.Book = await seedEntityRow\([^;]*bookSample\(\d+, parents\)\)/u,
      );

      const e2e = read("tests/review.e2e.test.ts");
      const createAuthor = e2e.indexOf('parents["Author"] =');
      const createBook = e2e.indexOf('parents["Book"] =');
      assert.ok(
        createAuthor !== -1 && createAuthor < createBook,
        "Author créé AVANT Book",
      );
      assert.include(e2e, "bookSample(Date.now() % 1_000_000, parents)");
    });

    it("relation vers SOI OBLIGATOIRE — refusée, la première ligne n'aurait pas de parent", () => {
      const dest = app("eapp-self-required");
      assert.throws(
        () =>
          entity(dest, {
            name: "Category",
            fields: "name:string parent:ref:Category",
          }),
        /désigne l'entité elle-même et est OBLIGATOIRE[\s\S]*parent:ref:Category\?/u,
      );
      assert.isFalse(
        existsSync(path.join(dest, "nodefony", "entity", "Category.ts")),
        "rien n'est écrit quand la relation est refusée",
      );
    });

    it("une cible ABSENTE reste refusée — l'exception ne vaut que pour soi", () => {
      const dest = app("eapp-missing");
      assert.throws(
        () => entity(dest, { name: "Post", fields: "category:ref:Category" }),
        /vise une entité qui n'existe pas/u,
      );
    });

    it("table au pluriel, y compris irrégulier (Story → stories)", () => {
      const dest = app("eapp11");
      entity(dest, { name: "Story", fields: "title:string" });
      const src = readFileSync(
        path.join(dest, "nodefony", "entity", "Story.ts"),
        "utf8",
      );
      assert.include(src, 'name: "stories",');
    });

    describe("gardes — aucun fichier écrit si elles tombent", () => {
      it("app SANS ORM : refus actionnable plutôt que du code mort", () => {
        const dest = app("bare", "minimal"); // minimal = pas de drizzle
        assert.throws(
          () => entity(dest, { name: "Post", fields: "title:string" }),
          // Le geste, pour les DEUX familles : sans ORM, rien ne dit que
          // l'application veut du SQL plutôt que des documents.
          /aucun ORM dans .*@nodefony\/drizzle \(SQL\) ou @nodefony\/mongoose \(MongoDB\)/u,
        );
        assert.isFalse(existsSync(path.join(dest, "nodefony", "entity")));
      });

      it("hors projet : refus", () => {
        assert.throws(
          () => entity(tmp, { name: "Post", fields: "title:string" }),
          /aucun projet Nodefony/u,
        );
      });

      it("entité déjà déclarée : refus SANS toucher au projet", () => {
        const dest = app("dup");
        entity(dest, { name: "Post", fields: "title:string" });
        // L'empreinte est prise APRÈS le premier scaffold : c'est le travail de
        // l'utilisateur que le second appel ne doit pas effleurer.
        const before = snapshotTree(dest);
        // Le refus porte sur ce que le second appel FERAIT DISPARAÎTRE — la
        // commande ré-décrit l'entité en entier, elle ne cumule pas. Viser
        // « déjà référencé » (la garde de câblage) ne prouvait rien de ce
        // qu'un utilisateur perd : elle tombe après, et elle lui disait de
        // choisir un autre nom alors qu'il veut compléter son entité.
        assert.throws(
          () => entity(dest, { name: "Post", fields: "other:string" }),
          /RETIRERAIT/u,
        );
        try {
          entity(dest, { name: "Post", fields: "other:string" });
          assert.fail("le second create entity aurait dû être refusé");
        } catch (e) {
          assert.include((e as Error).message, "title");
        }
        assertTreeUnchanged(before, dest);
      });

      it("champ mal formé : refus avec le mot « invalide » (→ EX_USAGE)", () => {
        const dest = app("badfield");
        assert.throws(
          () => entity(dest, { name: "Post", fields: "title:wat" }),
          /invalide/u,
        );
      });

      it("module cible inconnu : refus, cibles listées", () => {
        const dest = app("nomod");
        assert.throws(
          () =>
            entity(dest, {
              name: "Post",
              fields: "title:string",
              module: "@x/absent",
            }),
          /introuvable/u,
        );
      });
    });
  });

  describe("moteur — create command (in-project)", () => {
    /** App de fixture, avec un module `blog` qui porte un service. */
    const appWithModule = (name: string): string => {
      const dest = path.join(tmp, name);
      scaffold(dest, { name, preset: "minimal", frontend: "none" });
      runScaffold(
        {
          type: "module",
          answers: { name: "blog", controller: "none", service: true },
          dir: dest,
          force: false,
        },
        version,
      );
      return dest;
    };

    const command = (
      from: string,
      answers: Record<string, string | boolean>,
      force = false,
    ) => runScaffold({ type: "command", answers, dir: from, force }, version);

    it("🔴 la commande GÉNÉRÉE naît avec les quatre leçons payées sur le cœur", () => {
      // Un gabarit est du code DISTRIBUÉ : ce qu'il n'enseigne pas, chaque
      // développeur le réapprendra par le même bug. Ces trois-là ont été payées
      // le même jour sur les commandes du framework.
      const dest = appWithModule("cmdlecons");
      const r = command(dest, { name: "publish", module: "@cmdlecons/blog" });
      const src = readFileSync(
        path.join(r.dest, "nodefony", "command", "PublishCommand.ts"),
        "utf8",
      );

      // 1. Le journal de boot n'est pas la sortie : sans ceci, la commande rend
      //    trente lignes de `MODULE ADD` avant sa réponse.
      assert.include(src, "quietBoot: true");

      // 2. La SORTIE va sur stdout, jamais dans le journal — sinon le filtre
      //    ci-dessus (ou `--json`) efface la réponse elle-même.
      //    ⚠️ On regarde le CODE, pas les commentaires : le gabarit CITE
      //    `this.log(message, "INFO")` pour dire de ne pas l'écrire, et une
      //    sonde naïve accuse alors la phrase qui met en garde.
      const codeSeul = src
        .split("\n")
        .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
        .join("\n");
      assert.notMatch(
        codeSeul,
        /this\.log\(message/u,
        "la sortie passe par le journal : un filtre la fera disparaître",
      );
      assert.include(src, "process.stdout.write(`${message}");

      // 3. Un argument indispensable se DEMANDE : déclaré `<requis>`, commander
      //    refuse la commande avant qu'elle existe — y compris choisie au menu.
      assert.include(src, "askArgument");
      //    … et son refus passe par la porte qui montre l'aide de la commande.
      assert.include(src, "this.refuseMissingArgument(e);");

      // 4. ENCHAÎNER une autre commande : trois choses ne suivent pas d'un
      //    process à l'autre, et elles ont été écrites deux fois à la main
      //    avant que le gabarit ne les enseigne.
      //    ⚠️ On vérifie le BLOC D'EXEMPLE, pas la prose qui l'explique : une
      //    première version cherchait `stdio: "inherit"` n'importe où, et le
      //    texte pédagogique la satisfaisait à lui seul — le test restait vert
      //    en ayant perdu l'exemple, c'est-à-dire la seule chose qui AGIT.
      const exemple = src.slice(src.indexOf("spawnSync(process.execPath"));
      assert.isNotEmpty(exemple, "le gabarit n'enseigne plus l'enchaînement");
      for (const clef of [
        'stdio: "inherit"',
        "NODE_ENV",
        "cwd: this.kernel?.path",
      ]) {
        assert.include(
          exemple.slice(0, 400),
          clef,
          `${clef} absent de l'exemple d'enchaînement`,
        );
      }
      assert.notMatch(
        src,
        /addArgument\("<[a-z]/u,
        "un argument déclaré obligatoire fait refuser la commande au menu",
      );
    });

    it("dérive `<module>:<action>` du Module cible, pas du nom npm", () => {
      const dest = appWithModule("cmdapp");
      const r = command(dest, { name: "publish", module: "@cmdapp/blog" });
      const file = path.join(
        r.dest,
        "nodefony",
        "command",
        "PublishCommand.ts",
      );
      assert.isTrue(existsSync(file), "commande non rendue dans le module");
      const src = readFileSync(file, "utf8");
      // Le nom npm est `@cmdapp/blog` ; le nom Nodefony est `blog` — c'est le
      // second qui préfixe la commande, parce que c'est lui qui existe au runtime.
      assert.include(src, 'super("blog:publish"');
      assert.include(src, 'kernelEvent: "onReady"');
      // Ses exemples invoquent SA commande : c'est ce que le CLI écrit sous
      // une erreur d'usage, et le premier qu'un agent recopie.
      assert.include(src, '"nodefony blog:publish",');
      assert.include(src, '"nodefony blog:publish Alice --json",');
      assert.notMatch(src, /<%|%>/u, "balise de template non rendue");
      assert.deepInclude(
        r.notes ?? [],
        "CLI  nodefony blog:publish [who] [-j]  (phase onReady)",
      );
    });

    it("câble `this.addCommand(...)` après le super(…) du constructeur", () => {
      const dest = appWithModule("cmdwire");
      const r = command(dest, { name: "publish", module: "@cmdwire/blog" });
      const index = readFileSync(path.join(r.dest, "index.ts"), "utf8");
      assert.include(
        index,
        'import PublishCommand from "./nodefony/command/PublishCommand";',
      );
      // L'ORDRE compte : un addCommand AVANT le super() lèverait au runtime
      // (« must call super before accessing this »). On l'ancre, au lieu de se
      // contenter de la présence des deux lignes.
      assert.match(
        index,
        /super\([^()]*\);\n\s*this\.addCommand\(PublishCommand\);/u,
        "addCommand doit suivre immédiatement le super(…)",
      );
    });

    it("app racine : cible par défaut, préfixe `app`", () => {
      const dest = appWithModule("cmdroot");
      const r = command(dest, { name: "seed" });
      assert.equal(r.dest, dest);
      const src = readFileSync(
        path.join(dest, "nodefony", "command", "SeedCommand.ts"),
        "utf8",
      );
      assert.include(src, 'super("app:seed"');
      // Câblé dans l'index de l'APP, pas dans celui du module.
      assert.include(
        readFileSync(path.join(dest, "index.ts"), "utf8"),
        "this.addCommand(SeedCommand)",
      );
      assert.notInclude(
        readFileSync(path.join(dest, "modules", "blog", "index.ts"), "utf8"),
        "SeedCommand",
      );
    });

    it("tolère le préfixe déjà écrit, et garde les sous-actions", () => {
      const dest = appWithModule("cmdpfx");
      // Réflexe naturel de qui a lu `nodefony blog:publish` dans l'aide.
      const a = command(dest, { name: "blog:publish", module: "@cmdpfx/blog" });
      assert.include(
        readFileSync(
          path.join(a.dest, "nodefony", "command", "PublishCommand.ts"),
          "utf8",
        ),
        'super("blog:publish"',
      );
      // Sous-action (convention `security:user:add`) : le `:` interne survit,
      // et la classe s'en déduit sans lui.
      const b = command(dest, { name: "user:add", module: "@cmdpfx/blog" });
      assert.include(
        readFileSync(
          path.join(b.dest, "nodefony", "command", "UserAddCommand.ts"),
          "utf8",
        ),
        'super("blog:user:add"',
      );
    });

    it("plusieurs commandes cohabitent dans la même cible", () => {
      const dest = appWithModule("cmdmulti");
      command(dest, { name: "publish", module: "@cmdmulti/blog" });
      const r = command(dest, { name: "archive", module: "@cmdmulti/blog" });
      const index = readFileSync(path.join(r.dest, "index.ts"), "utf8");
      assert.include(index, "this.addCommand(PublishCommand);");
      assert.include(index, "this.addCommand(ArchiveCommand);");
    });

    it("--phase choisit le point d'arrêt du boot ; une phase inconnue est refusée", () => {
      const dest = appWithModule("cmdphase");
      const r = command(dest, {
        name: "serve",
        phase: "onPostReady",
        module: "@cmdphase/blog",
      });
      assert.include(
        readFileSync(
          path.join(r.dest, "nodefony", "command", "ServeCommand.ts"),
          "utf8",
        ),
        'kernelEvent: "onPostReady"',
      );
      assert.throws(
        () =>
          command(dest, {
            name: "boom",
            phase: "onWhenever",
            module: "@cmdphase/blog",
          }),
        // Refusée par la spec elle-même (question de type `choice`) : le moteur
        // n'a pas à revalider ce que `resolveAnswers` garantit déjà.
        /phase invalide « onWhenever »/u,
      );
    });

    it("--read-state pose la voie EN DIRECT ; sans lui, aucune readState()", () => {
      // Jamais par défaut (ADR-0013 §7) : une commande générée qui ÉCRIT
      // tournerait dans le serveur vivant. La compilation de la variante est
      // l'affaire du banc de vérité ; ici, la porte s'ouvre et se ferme.
      const dest = appWithModule("cmdlive");
      const lire = (r: { dest: string }, classe: string) =>
        readFileSync(
          path.join(r.dest, "nodefony", "command", `${classe}.ts`),
          "utf8",
        );
      const live = command(dest, {
        name: "stats",
        module: "@cmdlive/blog",
        readState: true,
      });
      const src = lire(live, "StatsCommand");
      assert.include(src, "override async readState(");
      // UN producteur : la CLI et l'invite appellent le même.
      assert.include(src, "await this.produce(who, opts.json === true)");
      assert.include(src, "return this.produce(parsed.positionals[0]");
      assert.include(live.notes?.join("\n") ?? "", "servie EN DIRECT");
      const plain = command(dest, { name: "publish", module: "@cmdlive/blog" });
      assert.notInclude(lire(plain, "PublishCommand"), "readState");
      assert.include(plain.notes?.join("\n") ?? "", "--read-state");
    });

    it("--service : appelle le service par sa CLÉ, et refuse s'il n'y en a pas", () => {
      const dest = appWithModule("cmdsvc");
      const r = command(dest, {
        name: "greet",
        service: true,
        module: "@cmdsvc/blog",
      });
      const src = readFileSync(
        path.join(r.dest, "nodefony", "command", "GreetCommand.ts"),
        "utf8",
      );
      assert.include(src, 'get("blog")');
      // La méthode est CHERCHÉE dans le service, pas supposée par son nom.
      assert.include(src, "await Promise.resolve(");
      assert.include(src, "svc.greet()");
      // Eta AVALE le saut de ligne qui suit un tag placé en fin de ligne : la
      // ligne suivante se recolle à la précédente, et le fichier part avec un
      // TSDoc recousu ou un type coupé en deux. Vu sur pièce en écrivant ce
      // template (« — Publie les brouillons *\n * Convention ») — d'où un
      // contrôle de FORME, que les assertions de contenu ne voient pas.
      assert.notMatch(
        src,
        /^ \*.*\S \*$/mu,
        "ligne de TSDoc recollée — tag eta en fin de ligne",
      );
      assert.match(src, /instanceof BlogService/u);
      // Une cible SANS service : produire l'appel ne compilerait pas — on refuse
      // AVANT d'écrire plutôt que de livrer du code cassé. L'app racine en porte
      // un depuis que « Minimal » pose son exemple, alors le décor l'ôte : c'est
      // l'absence qui est éprouvée, elle doit donc être posée.
      sansServiceExemple(dest);
      assert.throws(
        () => command(dest, { name: "greet", service: true }),
        /aucun service appelable/u,
      );
    });

    /**
     * Le gabarit de service dit « Exemple de méthode métier — à remplacer par la
     * vôtre ». La garde de `--service`, elle, exigeait cette méthode par son NOM
     * (`greet`) : suivre le conseil du gabarit cassait l'option, sur un message
     * qui réclamait une méthode d'exemple. Trouvé en dogfoodant sur un vrai
     * module. Un générateur ne peut pas exiger que son propre exemple soit resté
     * intact — c'est même l'inverse de ce qu'on lui demande.
     */
    it("--service : marche encore quand la méthode d'exemple a été REMPLACÉE", () => {
      const dest = appWithModule("cmdrenamed");
      const svcPath = path.join(
        dest,
        "modules",
        "blog",
        "nodefony",
        "service",
        "BlogService.ts",
      );
      const rewritten = readFileSync(svcPath, "utf8").replace(
        /greet\(who = "monde"\): string \{/u,
        "publier(): string {",
      );
      assert.notInclude(rewritten, "greet(", "réécriture du service ratée");
      writeFileSync(svcPath, rewritten);

      const r = command(dest, {
        name: "publish",
        service: true,
        module: "@cmdrenamed/blog",
      });
      const src = readFileSync(
        path.join(r.dest, "nodefony", "command", "PublishCommand.ts"),
        "utf8",
      );
      assert.include(src, "await Promise.resolve(");
      assert.include(src, "svc.publier()");
    });

    it("--service : refuse une méthode qui exige un argument (l'appel ne compilerait pas)", () => {
      const dest = appWithModule("cmdargs");
      const svcPath = path.join(
        dest,
        "modules",
        "blog",
        "nodefony",
        "service",
        "BlogService.ts",
      );
      const rewritten = readFileSync(svcPath, "utf8")
        .replace(/greet\(who = "monde"\): string \{/u, "publier(id: string) {")
        .replace(
          /status\(\): \{ ready: boolean \} \{/u,
          "etat(flag: boolean) {",
        );
      writeFileSync(svcPath, rewritten);
      assert.throws(
        () =>
          command(dest, {
            name: "publish",
            service: true,
            module: "@cmdargs/blog",
          }),
        /aucun service appelable/u,
      );
    });

    it("refuse un nom déjà pris, une cible inconnue, une action vide", () => {
      const dest = appWithModule("cmdguard");
      command(dest, { name: "publish", module: "@cmdguard/blog" });
      assert.throws(
        () => command(dest, { name: "publish", module: "@cmdguard/blog" }),
        /déjà référencé/u,
      );
      assert.throws(
        () => command(dest, { name: "publish", module: "@cmdguard/absent" }),
        /introuvable/u,
      );
      assert.throws(
        () => command(dest, { name: "blog", module: "@cmdguard/blog" }),
        /action requise/u,
      );
    });

    it("hors projet : refus propre", () => {
      assert.throws(
        () => command(tmp, { name: "publish" }),
        /aucun projet Nodefony ici/u,
      );
    });
  });

  describe("mode machine (--describe-json / --answers-json)", () => {
    /** Capture stdout d'un appel de commande (le mode machine ÉCRIT du JSON). */
    const capture = async (...words: string[]): Promise<[number, string]> => {
      const chunks: string[] = [];
      const stdout = process.stdout.write.bind(process.stdout);
      process.stdout.write = (chunk: string | Uint8Array) => {
        chunks.push(String(chunk));
        return true;
      };
      try {
        const code = await runCreateCommand(argv("create", ...words));
        return [code, chunks.join("")];
      } finally {
        process.stdout.write = stdout;
      }
    };

    it("--describe-json sans type : catalogue complet, JSON valide", async () => {
      const [code, out] = await capture("--describe-json");
      assert.equal(code, SysExit.OK);
      const doc = JSON.parse(out) as {
        types: { type: string; questions: { key: string }[] }[];
        caps: { hasCheckout: boolean };
        usage: Record<string, string>;
      };
      assert.sameMembers(
        doc.types.map((t) => t.type),
        [
          "app",
          "module",
          "controller",
          "service",
          "front",
          "entity",
          "command",
          "notification",
        ],
      );
      // Ce que l'agent doit pouvoir apprendre sans lire une ligne de source.
      const entity = doc.types.find((t) => t.type === "entity");
      assert.includeMembers(
        (entity?.questions ?? []).map((q) => q.key),
        ["name", "fields", "id"],
      );
      assert.isBoolean(doc.caps.hasCheckout);
      assert.property(doc.usage, "answers");
    });

    /**
     * Ce que ce contrôle garde : un choix de contenu dit ce qu'il RETIRE.
     *
     * « la base saine, à faire grandir » était vrai et n'aidait personne. Le
     * coût est asymétrique : le choix se fait en deux secondes, sa réparation
     * prend une séance — celui qui découvre le framework doit savoir qu'il
     * vient de décider s'il pourra authentifier quelqu'un ou persister une
     * donnée.
     *
     * Le contrôle passe par la porte MACHINE (`--describe-json`) : c'est celle
     * qu'un agent lit, et elle rend l'indication telle qu'elle sera affichée.
     */
    it("--describe-json : « Minimal » NOMME les briques qu'il retire", async () => {
      const [code, out] = await capture("app", "--describe-json");
      assert.equal(code, SysExit.OK);
      const doc = JSON.parse(out) as {
        types: {
          type: string;
          questions: {
            key: string;
            choices?: { value: string; hint?: string }[];
          }[];
        }[];
      };
      const hint = doc.types
        .find((t) => t.type === "app")
        ?.questions.find((q) => q.key === "preset")
        ?.choices?.find((c) => c.value === "minimal")?.hint;
      assert.isString(hint, "indication du contenu « minimal » absente");
      for (const brique of [
        "base de données",
        "authentification",
        "temps réel",
        "administration",
      ]) {
        assert.include(
          (hint ?? "").toLowerCase(),
          brique,
          `« minimal » ne dit pas qu'il retire : ${brique}`,
        );
      }
      // …et il dit où trouver la marche pour l'ajouter ensuite, plutôt que de
      // promettre un geste qui n'existe pas (« à faire grandir »).
      assert.include(hint ?? "", "AGENTS.md");
    });

    it("--describe-json <type> : ce type seul", async () => {
      const [, out] = await capture("controller", "--describe-json");
      const doc = JSON.parse(out) as { types: { type: string }[] };
      assert.deepEqual(
        doc.types.map((t) => t.type),
        ["controller"],
      );
    });

    it("🔴 sans interface web, le geste qui en pose une est NOMMÉ", async () => {
      // Le mode non interactif ne pose aucune interface — c'est le défaut de la
      // spec, et il est assumé. Ce qui ne doit PAS arriver, c'est qu'un agent
      // l'ignore : les gabarits livrent la page, sa connexion et le client
      // temps réel, et sans cette ligne il les réécrit à la main.
      const [code, out] = await capture(
        "app",
        "sans-front",
        "--dir",
        path.join(tmp, "sans-front"),
        "--preset",
        "complete",
        "--frontend",
        "none",
        "--yes",
        "--no-install",
        "--no-git",
      );
      assert.equal(code, SysExit.OK);
      assert.include(out, "nodefony create front --frontend");
      // Les moteurs viennent de la MÊME liste que la commande qui en pose un :
      // recopiés, ils survivraient à l'ajout d'un moteur sans le dire.
      for (const moteur of FRONTEND_CHOICES.filter((c) => c !== "none")) {
        assert.include(out, moteur, `moteur absent de l'annonce : ${moteur}`);
      }
      assert.notInclude(
        out,
        "--frontend <none",
        "`none` n'est pas un moteur qu'on propose de poser",
      );
    });

    it("🔴 le geste N'est PAS annoncé là où il échouerait ou ne sert à rien", async () => {
      // Deux lignes témoins, sans quoi le contrôle précédent passerait même si
      // la ligne était écrite inconditionnellement.
      const [avecFront] = [
        await capture(
          "app",
          "avec-front",
          "--dir",
          path.join(tmp, "avec-front"),
          "--preset",
          "complete",
          "--frontend",
          "react",
          "--yes",
          "--no-install",
          "--no-git",
        ),
      ];
      assert.equal(avecFront[0], SysExit.OK);
      assert.notInclude(
        avecFront[1],
        "nodefony create front --frontend",
        "une interface est POSÉE : annoncer le geste n'a aucun sens",
      );
      // `minimal` n'embarque pas `@nodefony/frontend` : `create front` refuse
      // la cible, et annoncer un geste qui échoue est pire que se taire.
      const [codeMin, outMin] = await capture(
        "app",
        "minimal-sans-front",
        "--dir",
        path.join(tmp, "minimal-sans-front"),
        "--preset",
        "minimal",
        "--frontend",
        "none",
        "--yes",
        "--no-install",
        "--no-git",
      );
      assert.equal(codeMin, SysExit.OK);
      assert.notInclude(outMin, "nodefony create front --frontend");
    });

    it("--answers-json : réponses lues, les flags l'emportent", async () => {
      const dest = path.join(tmp, "mj");
      const file = path.join(tmp, "answers.json");
      writeFileSync(
        file,
        JSON.stringify({ name: "mj", preset: "complete", frontend: "none" }),
      );
      const code = await runCreateCommand(
        argv(
          "create",
          "app",
          "--dir",
          dest,
          "--answers-json",
          file,
          // Le flag contredit le fichier : c'est le geste le plus explicite de
          // l'appel, il doit gagner.
          "--preset",
          "minimal",
          "--no-install",
          "--no-git",
        ),
      );
      assert.equal(code, SysExit.OK);
      assert.isTrue(existsSync(path.join(dest, "package.json")));
      assert.isFalse(
        existsSync(path.join(dest, "compose.yaml")),
        "preset complete appliqué malgré --preset minimal",
      );
    });

    it("une clé hors spec est REFUSÉE, pas avalée", async () => {
      const file = path.join(tmp, "typo.json");
      // `prest` au lieu de `preset` : `resolveAnswers` l'ignorerait et
      // générerait la vitrine complète sans un mot — indétectable pour un
      // appelant automatique.
      writeFileSync(file, JSON.stringify({ name: "typo", prest: "minimal" }));
      const code = await runCreateCommand(
        argv(
          "create",
          "app",
          "--dir",
          path.join(tmp, "typo"),
          "--answers-json",
          file,
        ),
      );
      assert.equal(code, SysExit.USAGE);
      assert.isFalse(existsSync(path.join(tmp, "typo")));
    });

    it("JSON invalide ou valeur non scalaire : refus en EX_USAGE", async () => {
      const bad = path.join(tmp, "bad.json");
      writeFileSync(bad, "{ pas du json");
      assert.equal(
        await runCreateCommand(
          argv(
            "create",
            "app",
            "--dir",
            path.join(tmp, "b1"),
            "--answers-json",
            bad,
          ),
        ),
        SysExit.USAGE,
      );
      const nested = path.join(tmp, "nested.json");
      writeFileSync(nested, JSON.stringify({ name: { deep: true } }));
      assert.equal(
        await runCreateCommand(
          argv(
            "create",
            "app",
            "--dir",
            path.join(tmp, "b2"),
            "--answers-json",
            nested,
          ),
        ),
        SysExit.USAGE,
      );
    });

    it("--answers-json sans valeur : usage, pas un crash", () => {
      const p = parseCreateArgv(argv("create", "app", "x", "--answers-json"));
      assert.property(p, "error");
    });
  });

  describe("dry-run (simulation — même exécution, sans le disque)", () => {
    it("une app simulée n'existe pas, mais son plan est complet", () => {
      const dest = path.join(tmp, "sim");
      const r = runScaffold(
        {
          type: "app",
          answers: { name: "sim", preset: "minimal", frontend: "none" },
          dir: dest,
          force: false,
        },
        version,
        { dryRun: true },
      );
      assert.isFalse(existsSync(dest), "le dry-run a écrit sur le disque");
      const changes = r.changes ?? [];
      assert.isNotEmpty(changes);
      // Le plan porte le MÊME inventaire que le résultat annoncé.
      assert.sameMembers(
        changes.map((c) => path.relative(dest, c.path)),
        r.files,
      );
      // Et il le porte dans UNE SEULE grammaire de chemin. Deux entrées sur une
      // quarantaine étaient écrites en `/` littéral pendant que le reste passait
      // par `path.join` : sous Linux les deux coïncident et rien ne se voit,
      // sous Windows le plan cesse de correspondre à ce qui est écrit. Cette
      // garde ne peut donc MORDRE que sur un exécuteur Windows — c'est la forge
      // qui la voit, et c'est assumé ; la règle elle-même est éprouvée sur les
      // deux grammaires par `scaffoldCheminsNatifs.test.ts`, sans machine
      // Windows.
      const etranger = path.sep === "/" ? "\\" : "/";
      for (const f of r.files) {
        assert.notInclude(
          f,
          etranger,
          `« ${f} » mélange les grammaires de chemin (séparateur attendu : « ${path.sep} »)`,
        );
      }
      assert.isTrue(changes.every((c) => c.kind === "create"));
      // Le contenu est celui qui SERAIT écrit : il est rendu, pas promis.
      const index = changes.find((c) => c.path.endsWith("index.ts"));
      assert.include(index?.content ?? "", "@controllers([");
    });

    it("sur un projet existant, distingue création et réécriture + diff", () => {
      const dest = path.join(tmp, "simc");
      scaffold(dest, { name: "simc", preset: "minimal" });
      const before = snapshotTree(dest);
      const r = runScaffold(
        {
          type: "controller",
          answers: { name: "blog" },
          dir: dest,
          force: false,
        },
        version,
        { dryRun: true },
      );
      assertTreeUnchanged(before, dest);
      const changes = r.changes ?? [];
      const rewritten = changes.filter((c) => c.kind === "overwrite");
      // `index.ts` existe : le câblage le RÉÉCRIT — c'est le seul cas où la
      // simulation a une valeur, et le plan doit le dire.
      assert.deepEqual(
        rewritten.map((c) => path.relative(dest, c.path)),
        ["index.ts"],
      );
      const [wire] = rewritten;
      assert.include(wire!.previous ?? "", "@controllers([");
      const added = diffLines(wire!.previous ?? "", wire!.content)
        .filter((l) => l.kind === "add")
        .map((l) => l.text);
      assert.isTrue(
        added.some((l) => l.includes("BlogController")),
        "le diff ne montre pas l'insertion du controller",
      );
    });

    it("le plan NOMME sa cible et rend ce que l'exécution dirait", () => {
      // 🔴 Mesuré au banc de découvrabilité : à qui l'on demande d'établir un
      // plan, l'agent colle la sortie du `--dry-run` — et cette sortie ne
      // portait qu'un inventaire de fichiers. Ni le connecteur visé, ni le
      // dialecte, ni les routes : les notes, qui les disent, n'étaient rendues
      // qu'en exécution RÉELLE. Une simulation qui tait ce que la commande dit
      // n'est pas une simulation.
      const dest = path.join(tmp, "simentity");
      scaffold(dest, {
        name: "simentity",
        preset: "complete",
        frontend: "none",
      });
      const before = snapshotTree(dest);
      const r = runScaffold(
        {
          type: "entity",
          answers: { name: "Invoice", fields: "number:string amount:int" },
          dir: dest,
          force: false,
        },
        version,
        { dryRun: true },
      );
      assertTreeUnchanged(before, dest);
      const notes = (r.notes ?? []).join("\n");
      // Le CONNECTEUR est nommé — sur une app multi-connecteurs, le seul
      // dialecte ne dit pas OÙ la table atterrit.
      assert.include(notes, "default");
      assert.match(notes, /sqlite|postgres|mysql/u);
      // Et le rendu du plan les porte : c'est lui que l'agent recopie.
      const rendu = renderDryRun(r.changes ?? [], r.notes);
      assert.include(rendu, "default");
    });

    it("un refus reste un refus en simulation", () => {
      const dest = path.join(tmp, "simref");
      scaffold(dest, { name: "simref", preset: "minimal" });
      runScaffold(
        {
          type: "controller",
          answers: { name: "dup" },
          dir: dest,
          force: false,
        },
        version,
      );
      assert.throws(
        () =>
          runScaffold(
            {
              type: "controller",
              answers: { name: "dup" },
              dir: dest,
              force: false,
            },
            version,
            { dryRun: true },
          ),
        /déjà référencé/u,
      );
    });

    it("diffLines : conserve l'ordre et n'invente aucune ligne", () => {
      const diff = diffLines("a\nb\nc", "a\nx\nb\nc");
      assert.deepEqual(
        diff.map((l) => `${l.kind[0]}${l.text}`),
        ["ka", "ax", "kb", "kc"],
      );
      assert.deepEqual(diffLines("a", "a"), [{ kind: "keep", text: "a" }]);
    });
  });

  describe("catalogue de versions (anti-dérive templates ↔ monorepo)", () => {
    it("chaque version du catalogue reste alignée (même MAJEURE) sur le repo", async () => {
      const { SCAFFOLD_VERSIONS } = await import("../cli/scaffold/versions");
      const repoRoot = path.resolve(findPackageRoot(), "..", "..");
      // Sources de vérité : là où le monorepo utilise RÉELLEMENT ces paquets.
      const sources = [
        "package.json",
        path.join("src", "nodefony", "package.json"),
        path.join("src", "packages", "@nodefony", "studio", "package.json"),
        path.join("src", "packages", "@nodefony", "frontend", "package.json"),
        // Le code généré importe `drizzle-orm` en direct → l'app le déclare, et
        // sa version doit suivre celle sur laquelle l'adapter est éprouvé.
        path.join("src", "packages", "@nodefony", "drizzle", "package.json"),
      ];
      const repo: Record<string, string> = {};
      for (const rel of sources) {
        const p = path.join(repoRoot, rel);
        if (!existsSync(p)) continue;
        const pkg = readJson(p);
        Object.assign(
          repo,
          pkg["devDependencies"] ?? {},
          pkg["dependencies"] ?? {},
        );
      }
      const clean = (v: string) => v.replace(/^[~^>=\s]*/u, "");
      const major = (v: string) => Number.parseInt(clean(v), 10);
      // En 0.x, c'est la MINEURE qui porte les ruptures (semver §4) : comparer la
      // seule majeure y revient à ne rien comparer — `drizzle-orm` 0.45 vs 0.99
      // passerait, alors que le repository dépend de comportements fins du
      // builder (cf `limit(-1)` ignoré silencieusement en 0.45).
      const track = (v: string) => {
        const [ma, mi] = clean(v).split(".");
        return ma === "0" ? `0.${mi}` : ma;
      };
      const drifts: string[] = [];
      for (const [name, range] of Object.entries(SCAFFOLD_VERSIONS)) {
        const used = repo[name];
        if (!used || used.startsWith("file:")) continue; // pas comparable
        if (major(range) !== major(used) || track(range) !== track(used)) {
          drifts.push(`${name}: scaffold ${range} vs repo ${used}`);
        }
      }
      assert.deepEqual(
        drifts,
        [],
        `catalogue scaffold (versions.ts) en dérive de MAJEURE vs le repo :\n${drifts.join("\n")}`,
      );
    });
  });

  describe("dépendances des GABARITS (anti-dépendance fantôme)", () => {
    it("aucun gabarit n'importe un paquet qu'aucun manifeste généré ne déclare", async () => {
      const {
        DEMO_FRONT_DEV_DEPS,
        DEMO_SERVER_DEV_DEPS,
        FRONTEND_PARAMS,
        NOTIFICATION_PACKAGE,
      } = await import("../cli/scaffold/engine");
      const templates = path.join(findPackageRoot(), "templates");

      // Ce qu'un projet généré DÉCLARE, tous gabarits et toutes saveurs
      // confondus : les deux manifestes (app + module) lus en TEXTE — ils
      // portent des tags eta, donc `JSON.parse` échouerait — plus les
      // frameworks front, qui sont ajoutés par le moteur et non par le
      // manifeste. L'union est volontairement LARGE : ce contrôle ne juge pas
      // qu'une saveur déclare la bonne dépendance (c'est le travail de
      // `nodefony doctor` sur l'app rendue), il attrape le paquet que
      // PERSONNE ne déclare nulle part.
      const declared = new Set<string>();
      for (const rel of [
        path.join("app", "base", "package.json.tpl"),
        path.join("module", "base", "package.json.tpl"),
      ]) {
        const text = readFileSync(path.join(templates, rel), "utf8");
        for (const m of text.matchAll(
          /"((?:@[a-z0-9-]+\/)?[a-z0-9.-]+)"\s*:/gu,
        )) {
          declared.add(m[1]!);
        }
      }
      for (const front of Object.values(FRONTEND_PARAMS)) {
        for (const name of Object.keys({ ...front.deps, ...front.devDeps })) {
          declared.add(name);
        }
      }
      // Ce que le moteur ajoute au SEUL module de démo (Three.js de Prisme).
      for (const name of DEMO_FRONT_DEV_DEPS) declared.add(name);
      // … et son runtime gRPC (la carte gRPC).
      for (const name of DEMO_SERVER_DEV_DEPS) declared.add(name);
      // Le paquet que `create notification` EXIGE de l'application : il
      // refuse de générer sans lui, le test rendu l'importe donc toujours
      // chez qui le déclare.
      declared.add(NOTIFICATION_PACKAGE);

      // Ancré en début de ligne, comme la règle `undeclared-import` de
      // `nodefony doctor` : un gabarit MONTRE des imports dans son TSDoc (le
      // snippet client de `create controller --kind realtime`), et réclamer une
      // dépendance pour du texte d'exemple serait un faux positif.
      const IMPORTS =
        /^\s*(?:import|export)[^;]*?from\s+"([^".][^"]*)"|^\s*import\s+"([^".][^"]*)"/gmu;
      const phantoms: string[] = [];
      for (const entry of readdirSync(templates, {
        recursive: true,
        withFileTypes: true,
      })) {
        if (!entry.isFile() || !/\.(ts|tsx|vue)\.tpl$/u.test(entry.name)) {
          continue;
        }
        const abs = path.join(entry.parentPath, entry.name);
        const source = readFileSync(abs, "utf8");
        for (const m of source.matchAll(IMPORTS)) {
          const spec = m[1] ?? m[2];
          if (spec!.startsWith("node:")) {
            continue;
          }
          // `@scope/nom/sous-chemin` → `@scope/nom` ; `nom/sous` → `nom`.
          const parts = spec!.split("/");
          const pkg = spec!.startsWith("@")
            ? parts.slice(0, 2).join("/")
            : parts[0];
          if (!declared.has(pkg!)) {
            phantoms.push(`${path.relative(templates, abs)} → ${spec}`);
          }
        }
      }

      // Vécu : le test rendu par `create controller --kind realtime` importait
      // `reflect-metadata`, qu'aucune application ne déclare — le polyfill est
      // chargé par `@nodefony/realtime` lui-même. Le typecheck de l'app générée
      // partait rouge chez qui n'a pas le hissage npm pour le sauver (`--link`,
      // pnpm). Un gabarit distribue son dialecte ET ses dépendances : une dette
      // écrite ici se paie chez tous ceux qui génèrent.
      assert.deepEqual(
        phantoms,
        [],
        `gabarit(s) important un paquet non déclaré :\n${phantoms.join("\n")}`,
      );
    });
  });

  describe("moteur — garde-fous", () => {
    it("dossier non vide sans force → throw ; avec force → OK", () => {
      const dest = path.join(tmp, "occupied");
      mkdirSync(dest, { recursive: true });
      writeFileSync(path.join(dest, "x.txt"), "occupé");
      assert.throws(() => scaffold(dest, { name: "occupied" }), /pas vide/);
      scaffold(dest, { name: "occupied" }, true);
      assert.isTrue(existsSync(path.join(dest, "package.json")));
    });
  });

  describe("link (deps file: vers le checkout local)", () => {
    it("resolveLocalWorkspaces : checkout → map, hors checkout → null", () => {
      const workspaces = resolveLocalWorkspaces(findPackageRoot());
      assert.isNotNull(workspaces);
      assert.equal(workspaces["nodefony"], findPackageRoot());
      assert.isTrue(existsSync(workspaces["@nodefony/http"]!));
      assert.isNull(resolveLocalWorkspaces(tmp));
    });

    it("linkLocalDeps : réécrit le scope nodefony, laisse le public", () => {
      const dest = path.join(tmp, "linked");
      // Version du DÉCOR, pas du catalogue : ce cas vérifie qu'une dépendance
      // publique traverse `linkLocalDeps` INTACTE. La comparer au catalogue
      // testerait le scaffold, qui n'intervient pas ici.
      const zodDuDecor = "^4.4.3";
      mkdirSync(dest, { recursive: true });
      writeFileSync(
        path.join(dest, "package.json"),
        JSON.stringify({
          dependencies: { nodefony: "^10.0.0", zod: zodDuDecor },
          devDependencies: { "@nodefony/http": "^10.0.0", rolldown: "^1.1.5" },
        }),
      );
      const writer = new ScaffoldWriter();
      const linked = linkLocalDeps(
        dest,
        {
          nodefony: "/repo/src/nodefony",
          "@nodefony/http": "/repo/src/packages/@nodefony/http",
        },
        writer,
      );
      writer.commit();
      assert.deepEqual(linked, ["@nodefony/http", "nodefony"]);
      const pkg = readJson(path.join(dest, "package.json"));
      assert.equal(pkg["dependencies"]!["nodefony"], "file:/repo/src/nodefony");
      assert.equal(pkg["dependencies"]!["zod"], zodDuDecor);
    });

    it("runScaffold link:true : app câblée sur le checkout", async () => {
      const dest = path.join(tmp, "linked-app");
      const r = scaffold(dest, { name: "linked-app", link: true });
      assert.isNotEmpty(r.linked);
      const pkg = readJson(path.join(dest, "package.json"));
      assert.match(pkg["dependencies"]!["nodefony"]!, /^file:.*src\/nodefony$/);
      // La version se LIT au catalogue, elle ne se recopie pas : littéralisée,
      // cette assertion tombe à chaque montée de dépendance et fait passer une
      // maintenance de routine pour une régression du scaffold.
      assert.equal(
        pkg["dependencies"]!["zod"],
        (await import("../cli/scaffold/versions")).SCAFFOLD_VERSIONS["zod"],
      );
    });
  });

  describe("front interactif (moteur de question sur un faux terminal, par octets)", () => {
    it("pose les questions manquantes, choix en liste, défauts sur Entrée", async () => {
      const [spec] = getScaffoldSpec("app");
      const input = new FakeKeyboard();
      const output = new FakeScreen(100, 40);
      // name → "demo" · preset → 2ᵉ (minimal) · frontend → 2ᵉ (react)
      // · packageManager → 2ᵉ (pnpm) · link → o
      // · agents → Entrée (aucun : rien n'est jamais coché par défaut)
      answerEachQuestion(input, output, [
        "demo\r",
        pick(2),
        pick(2),
        pick(2),
        "o",
        "\r",
      ]);
      const answers = await askMissing(
        spec!,
        {},
        { hasCheckout: true },
        input,
        output,
      );
      assert.deepEqual(answers, {
        name: "demo",
        preset: "minimal",
        frontend: "react",
        packageManager: "pnpm",
        link: true,
        agents: [],
      });
    });

    it("ne redemande pas ce que les flags ont déjà dit ; saute link sans checkout", async () => {
      const [spec] = getScaffoldSpec("app");
      const input = new FakeKeyboard();
      const output = new FakeScreen(100, 40);
      // frontend, gestionnaire, puis agents : trois Entrée = les trois défauts
      // (none, npm, aucun), au RYTHME où les questions s'ouvrent.
      answerEachQuestion(input, output, ["\r", "\r", "\r"]);
      const answers = await askMissing(
        spec!,
        { name: "demo", preset: "minimal" },
        { hasCheckout: false },
        input,
        output,
      );
      assert.equal(answers.frontend, "none");
      assert.equal(answers.packageManager, "npm");
      assert.deepEqual(answers.agents, []); // ENTRÉE = aucun agent, rien d'écrit
      assert.isUndefined(answers.link); // askIf non satisfait → jamais posée
    });
  });

  describe("runCreateCommand (non-TTY : défauts stables pour CI/scripts)", () => {
    it("génère la vitrine complète par défaut, exit OK", async () => {
      const dest = path.join(tmp, "demo-app");
      // --no-install/--no-git : le banc valide la GÉNÉRATION, pas npm ni git.
      const code = await runCreateCommand(
        argv(
          "create",
          "app",
          "demo-app",
          "--dir",
          dest,
          "--no-install",
          "--no-git",
        ),
      );
      assert.equal(code, SysExit.OK);
      assert.isTrue(existsSync(path.join(dest, "compose.yaml")));
      const pkg = readJson(path.join(dest, "package.json"));
      assert.equal(pkg["dependencies"]!["nodefony"], `^${version}`); // pas de link implicite
    });

    it("--dry-run : plan affiché, disque intact, ni install ni git", async () => {
      // Contrôle du CHEMIN COMPLET (argv → moteur → rendu) : le moteur sait
      // déjà simuler, ce qui reste à prouver c'est que la commande NE PASSE PAS
      // aux étapes post-génération — installer et commiter des fichiers qui
      // n'existent pas est le seul vrai danger de ce mode.
      const dest = path.join(tmp, "sim-app");
      const written: string[] = [];
      const stdout = process.stdout.write.bind(process.stdout);
      process.stdout.write = (chunk: string | Uint8Array) => {
        written.push(String(chunk));
        return true;
      };
      let code: number;
      try {
        code = await runCreateCommand(
          argv("create", "app", "sim-app", "--dir", dest, "--dry-run"),
        );
      } finally {
        process.stdout.write = stdout;
      }
      const out = written.join("");
      assert.equal(code, SysExit.OK);
      assert.isFalse(existsSync(dest), "--dry-run a écrit sur le disque");
      assert.include(out, "RIEN n'a été écrit");
      assert.include(out, "package.json");
      // `--dry-run` sans `--no-install`/`--no-git` : ces étapes doivent être
      // sautées d'elles-mêmes, pas par un flag que l'utilisateur penserait à poser.
      assert.notInclude(out, "npm install");
      assert.notInclude(out, "🌱 git");
    });

    it("--preset/--frontend passent au moteur ; valeur invalide → EX_USAGE", async () => {
      const dest = path.join(tmp, "mini-app");
      const code = await runCreateCommand(
        argv(
          "create",
          "app",
          "mini-app",
          "--dir",
          dest,
          "--preset",
          "minimal",
          "--no-install",
          "--no-git",
        ),
      );
      assert.equal(code, SysExit.OK);
      assert.isFalse(existsSync(path.join(dest, "compose.yaml")));
      assert.equal(
        await runCreateCommand(
          argv(
            "create",
            "app",
            "x",
            "--dir",
            path.join(tmp, "x"),
            "--preset",
            "big",
          ),
        ),
        SysExit.USAGE,
      );
    });

    it("usage invalide / nom manquant hors TTY / dossier occupé", async () => {
      assert.equal(await runCreateCommand(argv("create")), SysExit.USAGE);
      assert.equal(
        await runCreateCommand(argv("create", "app", "Bad_Name")),
        SysExit.USAGE,
      );
      assert.equal(
        await runCreateCommand(argv("create", "app")),
        SysExit.USAGE,
      );
      const dest = path.join(tmp, "busy");
      mkdirSync(dest, { recursive: true });
      writeFileSync(path.join(dest, "x.txt"), "occupé");
      assert.equal(
        await runCreateCommand(argv("create", "app", "busy", "--dir", dest)),
        SysExit.CANTCREAT,
      );
    });
  });

  // E2E binaire réel (gate NF_RUN_CLI_BOOT — exige un `npm run build` PRÉALABLE :
  // un spawn valide le DIST, pas le source).
  const describeBoot = process.env["NF_RUN_CLI_BOOT"]
    ? describe
    : describe.skip;
  describeBoot("e2e bin/nodefony create (dist)", () => {
    // ⏱️ Ce test SPAWNE un process : le défaut de 5 s de vitest est un budget
    // d'assertion, pas de démarrage. Sous `test:all` (workspaces en parallèle) il
    // est dépassé sans qu'aucun défaut n'existe — vert en isolation, rouge en
    // suite. Le délai n'est pas une mesure ici : rien ne s'évalue en temps.
    it("spawn → exit 0 + arbre généré", { timeout: 120_000 }, () => {
      const here = path.dirname(fileURLToPath(import.meta.url));
      const bin = path.resolve(here, "../../bin/nodefony");
      const dest = path.join(tmp, "e2e-app");
      execFileSync(
        "node",
        [
          bin,
          "create",
          "app",
          "e2e-app",
          "--dir",
          dest,
          "--no-install",
          "--no-git",
        ],
        { stdio: "pipe" },
      );
      assert.isTrue(existsSync(path.join(dest, "nodefony.config.ts")));
    });
  });
});

// Le geste `--git-hooks` de `create app` EST `installGitHooks` — même
// implémentation que la commande `nodefony git:hooks`, jamais recopiée. Ce
// bloc prouve le CÂBLAGE : l'option traverse le parse, le moteur, et les
// hooks entrent dans le COMMIT INITIAL (posés entre `git init` et le commit).
// ⏱️ Même budget que `e2e bin/nodefony create` ci-dessus, et pour la MÊME
// raison : ces cas scaffoldent une application entière puis font tourner git
// (init, add, commit initial). Rien ne s'y évalue en temps — le délai n'est pas
// une mesure, c'est une attente d'E/S. Mesuré : 4,5 s en isolation, contre un
// timeout atteint à 60 s sous `test:all`, où les workspaces tournent en
// parallèle. Ce n'est donc pas le coût du cas qui a bougé, c'est la contention
// de la suite complète — et un budget doit couvrir le pire cas, pas le cas seul.
describe("create app --git-hooks", { timeout: 120_000 }, () => {
  let dest = "";
  const envAvant: Record<string, string | undefined> = {};

  beforeEach(() => {
    dest = mkdtempSync(path.join(os.tmpdir(), "nf-create-hooks-"));
    // L'identité git est posée par l'ENV (héritée par les spawn de create) :
    // sans elle, le commit initial échoue sur une machine/CI sans .gitconfig
    // et le test conclurait FAUX sur l'appartenance au commit.
    for (const [k, v] of Object.entries({
      GIT_AUTHOR_NAME: "banc",
      GIT_AUTHOR_EMAIL: "banc@local",
      GIT_COMMITTER_NAME: "banc",
      GIT_COMMITTER_EMAIL: "banc@local",
    })) {
      envAvant[k] = process.env[k];
      process.env[k] = v;
    }
  });

  afterEach(() => {
    rmSync(dest, { recursive: true, force: true });
    for (const [k, v] of Object.entries(envAvant)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("🔴 pose .githooks + core.hooksPath, et les hooks sont DANS le commit initial", async () => {
    const code = await runCreateCommand(
      argv(
        "create",
        "app",
        "hooks-app",
        "--dir",
        dest,
        "--force",
        "--preset",
        "minimal",
        "--no-install",
        "--git-hooks",
        "--yes",
      ),
    );
    assert.equal(code, SysExit.OK);
    const hook = path.join(dest, ".githooks", "pre-commit");
    assert.isTrue(existsSync(hook), "pre-commit absent — le flag n'a pas agi");
    assert.include(readFileSync(hook, "utf8"), "nodefony git:hooks");
    const cfg = spawnSync("git", ["config", "--get", "core.hooksPath"], {
      cwd: dest,
      encoding: "utf8",
    });
    assert.equal(cfg.stdout.trim(), ".githooks");
    // Dans le COMMIT INITIAL — pas seulement sur le disque : posés après le
    // commit, ils ne suivraient ni l'équipe ni la CI.
    const fichiers = spawnSync(
      "git",
      ["log", "--name-only", "--format=", "-1"],
      { cwd: dest, encoding: "utf8" },
    ).stdout;
    assert.include(fichiers, ".githooks/pre-commit");
    assert.include(fichiers, ".githooks/pre-push");
  });

  it("sans le flag : AUCUN hook, aucune config — le défaut est la CI", async () => {
    const code = await runCreateCommand(
      argv(
        "create",
        "app",
        "sans-hooks",
        "--dir",
        dest,
        "--force",
        "--preset",
        "minimal",
        "--no-install",
        "--yes",
      ),
    );
    assert.equal(code, SysExit.OK);
    assert.isFalse(existsSync(path.join(dest, ".githooks")));
    const cfg = spawnSync("git", ["config", "--get", "core.hooksPath"], {
      cwd: dest,
      encoding: "utf8",
    });
    assert.notEqual(cfg.status, 0);
  });
});

describe("create app — l'AGENT se choisit, la porte MCP vient avec (lot 2)", () => {
  const parCli = AGENT_TARGETS.filter((c) => c.declaration === "cli");
  const parFichier = AGENT_TARGETS.filter(
    (c) => c.declaration === "fichier-projet",
  );

  it("aucun agent coché → RIEN n'est écrit (pas même le .mcp.json)", () => {
    assert.isNull(argvMcpWiring([], AGENT_TARGETS, "/tmp/app"));
  });

  it("un agent à CLI coché → ai:mcp le nomme, dans l'app NEUVE, en mode authentifié", () => {
    assert.isAtLeast(parCli.length, 1, "fixture : au moins un agent à CLI");
    const cle = parCli[0]!.key;
    assert.deepEqual(argvMcpWiring([cle], AGENT_TARGETS, "/tmp/app"), [
      "ai:mcp",
      "--cwd",
      "/tmp/app",
      "--auth",
      "--agent",
      cle,
    ]);
  });

  it("🔴 un agent servi par le FICHIER est PASSÉ tel quel — traduit en `none`, l'écran disait « aucun agent »", () => {
    assert.isAtLeast(
      parFichier.length,
      1,
      "fixture : au moins un agent servi par fichier",
    );
    const argv = argvMcpWiring([parFichier[0]!.key], AGENT_TARGETS, "/tmp/app");
    assert.isNotNull(argv);
    assert.deepEqual(argv?.slice(-2), ["--agent", parFichier[0]!.key]);
    assert.notInclude(argv ?? [], "none");
  });

  it("le jeton se DÉBRANCHE par l'appel, et seulement sur demande", () => {
    const cle = parFichier[0]!.key;
    assert.include(
      argvMcpWiring([cle], AGENT_TARGETS, "/tmp/app", { token: false }) ?? [],
      "--no-token",
    );
    assert.notInclude(
      argvMcpWiring([cle], AGENT_TARGETS, "/tmp/app") ?? [],
      "--no-token",
    );
    assert.notInclude(
      argvMcpWiring([cle], AGENT_TARGETS, "/tmp/app", { token: true }) ?? [],
      "--no-token",
    );
  });

  it("le choix « standard » (norme AGENTS.md + MCP) écrit le fichier et ne lance AUCUNE CLI", () => {
    // Il ne correspond à aucun outil de la table : c'est le cas de l'agent
    // conforme qu'on ne pilote pas. `--agent none` dit « aucune CLI », pas
    // « rien faire » — le `.mcp.json` est écrit, et c'est lui que l'agent lit.
    const argv = argvMcpWiring(["standard"], AGENT_TARGETS, "/tmp/app");
    assert.isNotNull(argv);
    assert.deepEqual(argv?.slice(-2), ["--agent", "none"]);
    assert.include(argv ?? [], "--auth");
  });

  it("un agent NON coché ne part jamais dans l'appel", () => {
    if (parCli.length < 2) return;
    const argv = argvMcpWiring([parCli[0]!.key], AGENT_TARGETS, "/tmp/app");
    assert.notInclude(argv?.join(" ") ?? "", parCli[1]!.key);
  });

  it("des agents choisis + app installée ET construite → on câble, jeton compris", () => {
    assert.deepEqual(
      mcpWiringPlan({ chosen: 1, installed: true, built: true }),
      { propose: true, token: true },
    );
  });

  it("🔴 base INJOIGNABLE : la porte se câble, le jeton NON — et le geste est nommé", () => {
    // `security:mcp:token` a besoin de la base (il liste les comptes) : le lancer
    // quand `orm:generate` vient de prouver qu'elle ne répond pas, c'est offrir
    // une stack trace à qui vient de lire « base injoignable ».
    const plan = mcpWiringPlan({
      chosen: 1,
      installed: true,
      built: true,
      databaseUnreachable: true,
    });
    assert.isTrue(plan.propose);
    if (!plan.propose) return;
    assert.isFalse(plan.token);
    assert.include(plan.pattern ?? "", "security:mcp:token --write");
    assert.include(plan.pattern ?? "", "infra:up");
  });

  it("aucun agent choisi → rien n'est écrit, ici comme hors terminal", () => {
    const plan = mcpWiringPlan({ chosen: 0, installed: true, built: true });
    assert.isFalse(plan.propose);
    assert.include(
      !plan.propose ? plan.pattern : "",
      "aucun agent",
      "le motif doit NOMMER la raison — un refus muet se lit comme une panne",
    );
  });

  it("ne propose pas sur une app non installée : l'émission du jeton démarre le kernel", () => {
    for (const etat of [
      { installed: false, built: false },
      { installed: true, built: false },
    ]) {
      const plan = mcpWiringPlan({ chosen: 1, ...etat });
      assert.isFalse(
        plan.propose,
        `attendu refusé pour ${JSON.stringify(etat)}`,
      );
      assert.include(!plan.propose ? plan.pattern : "", "kernel");
    }
  });
});

describe("pointeurs d'instructions — aucun agent ne travaille aveugle", () => {
  /** Toutes les clés — le cas « l'utilisateur les a tous choisis ». */
  const TOUTES = AGENT_TARGETS.map((c) => c.key);

  it("un pointeur par agent qui ne lit PAS AGENTS.md, aucun pour ceux qui le lisent", () => {
    const attendus = new Set(
      AGENT_TARGETS.filter((c) => !c.instructions.natif).map(
        (c) => c.instructions.file,
      ),
    );
    const rendus = new Set(pointeursInstructions(TOUTES).map((p) => p.file));
    assert.deepEqual([...rendus].sort(), [...attendus].sort());
    for (const cible of AGENT_TARGETS.filter((c) => c.instructions.natif)) {
      assert.notInclude(
        [...rendus],
        cible.instructions.file,
        `${cible.name} lit AGENTS.md : rien à poser`,
      );
    }
  });

  it("chaque agent est NOMMÉ dans son pointeur — deux agents d'un même fichier y figurent tous les deux", () => {
    for (const { file: fichier, agents } of pointeursInstructions(TOUTES)) {
      assert.isNotEmpty(agents, `${fichier} : pointeur sans agent nommé`);
      const attendus = AGENT_TARGETS.filter(
        (c) => !c.instructions.natif && c.instructions.file === fichier,
      ).map((c) => c.name);
      assert.deepEqual([...agents].sort(), attendus.sort());
    }
  });

  it("seuls les agents CHOISIS reçoivent un pointeur", () => {
    // 🔴 Le défaut, rapporté tel quel : « j'ai demandé un agent claude, je me
    // retrouve avec un GEMINI.md ». La fonction rendait tous les pointeurs sans
    // regarder ce qui avait été demandé.
    const claude = AGENT_TARGETS.find((c) => c.key === "claude");
    const gemini = AGENT_TARGETS.find((c) => c.key === "gemini");
    assert.isDefined(claude, "l'agent `claude` a disparu du catalogue");
    assert.isDefined(gemini, "l'agent `gemini` a disparu du catalogue");
    const rendus = pointeursInstructions(["claude"]).map((p) => p.file);
    assert.notInclude(
      rendus,
      gemini?.instructions.file,
      "un agent NON demandé ne dépose rien dans le dépôt de l'utilisateur",
    );
    if (!claude?.instructions.natif) {
      assert.include(rendus, claude?.instructions.file);
    }
  });

  it("aucun agent choisi ⇒ aucun pointeur — coder seul est un choix", () => {
    assert.isEmpty(pointeursInstructions([]));
  });

  it("chaque fait s'ancre dans le SOURCE de l'agent — jamais dans sa doc seule", () => {
    for (const cible of AGENT_TARGETS) {
      assert.isNotEmpty(
        cible.instructions.proof,
        `${cible.name} : le fichier d'instructions est affirmé sans preuve`,
      );
    }
  });
});

describe("create app --agents — la troisième voie de la même question", () => {
  const lu = (argv: string[]): unknown => {
    const p = parseCreateArgv(["node", "nodefony", "create", "app", ...argv]);
    return "error" in p ? p.error : p.answers.agents;
  };

  it("une liste séparée par des virgules devient un TABLEAU de valeurs entières", () => {
    assert.deepEqual(lu(["--agents", "claude,gemini"]), ["claude", "gemini"]);
  });

  it("`none` dit l'absence EXPLICITE — distincte de l'option omise", () => {
    assert.deepEqual(lu(["--agents", "none"]), []);
    assert.isUndefined(lu([]), "omise, la question garde le défaut de la spec");
  });

  it("un script obtient donc le câblage sans terminal", () => {
    // C'est tout l'intérêt : ce qui autorise est le choix EXPLICITE, pas la
    // présence d'un humain — sinon Studio et les forges restent muets.
    assert.deepEqual(lu(["--agents", "standard"]), ["standard"]);
  });
});

describe("spec ⇄ flags — une question qu'aucun flag ne sert est INATTEIGNABLE", () => {
  it("chaque question de chaque type est atteignable par un flag", () => {
    // 🔴 Le gate qui manquait. L'en-tête de la spec promet « ajouter un choix =
    // ajouter UNE entrée » — la voie interactive et Studio la tiennent (ils
    // lisent la spec), la voie FLAGS non : son analyse est écrite à la main.
    // Une question ajoutée sans son flag est donc servie à l'humain et refusée
    // au script, sans que rien ne le signale. Vécu sur `agents`.
    // `name` est POSITIONNEL (`create app mon-app`) : c'est la seule exemption,
    // et elle se justifie — un nom n'est pas une option, c'est le sujet de la
    // commande. Toute autre absence est un oubli.
    const positionnelles = new Set(["name"]);
    const manquants: string[] = [];
    for (const spec of getScaffoldSpec()) {
      for (const q of spec.questions) {
        if (positionnelles.has(q.key)) continue;
        // La règle vit dans le PRODUIT : la recopier ici rendrait ce
        // contrôle juste et l'aide fausse — c'est ce qui était arrivé.
        const flag = flagFor(q);
        const parsed = parseCreateArgv([
          "node",
          "nodefony",
          "create",
          spec.type,
          "x",
          flag,
          q.type === "boolean" ? "" : "valeur",
        ]);
        if ("error" in parsed && parsed.error.includes("option inconnue")) {
          manquants.push(`${spec.type}.${q.key} (${flag})`);
        }
      }
    }
    assert.deepEqual(
      manquants,
      [],
      "questions sans flag — un script ne peut pas y répondre",
    );
  });
});

describe("create sans type — le menu propose, la commande doit DEMANDER", () => {
  const RIEN = "type requis : app | module (reçu : rien)";
  const FAUTE = "type requis : app | module (reçu : ap)";

  it("aucun type + terminal → on demande, au lieu de rendre l'usage", () => {
    assert.isTrue(shouldAskForType(RIEN, { isTTY: true, yes: false }));
  });

  it("hors terminal → l'usage, car personne ne peut répondre", () => {
    assert.isFalse(shouldAskForType(RIEN, { isTTY: false, yes: false }));
  });

  it("--yes dit « ne me demande rien » — il est respecté", () => {
    assert.isFalse(shouldAskForType(RIEN, { isTTY: true, yes: true }));
  });

  it("un type FAUTIF se corrige, il ne se remplace pas par une question", () => {
    assert.isFalse(shouldAskForType(FAUTE, { isTTY: true, yes: false }));
  });
});

/**
 * Les lignes autour de la première ligne de stack (`    at …`) d'un
 * transcript, ou `null` s'il n'en contient aucune. C'est le CONTEXTE qu'une
 * assertion doit rendre : « contient une stack » ne dit pas laquelle.
 */
function stackContext(out: string): string | null {
  const at = out.indexOf("\n    at ");
  if (at < 0) return null;
  return out.slice(Math.max(0, at - 800), Math.min(out.length, at + 400));
}

describe("create app — quand la base ne répond pas, la cause se NOMME (#302)", () => {
  it("🔴 la note de migration porte la cause constatée, pas « code 70 »", () => {
    // Sortie RÉELLE d'`orm:generate` sur un poste où un AUTRE PostgreSQL tient
    // le port : Drizzle avait déjà composé la phrase, `create` la jetait.
    const sortie =
      `14:12:39.608 ERROR   drizzle            : BootConfigurationError: Drizzle : le connecteur "default" ` +
      `(postgres: postgres://app:***@127.0.0.1:5432/app) n'a pas pu se connecter — un serveur a RÉPONDU ` +
      `sur 127.0.0.1:5432 puis a refusé (28P01) — donc quelque chose tient bien ce port. Ce peut être la ` +
      `base attendue avec de mauvais identifiants, mais aussi UN AUTRE SERVEUR. Si l'adresse est la bonne, ` +
      `vérifier l'infrastructure déclarée (NF_DATABASE_URL / connectors) et que les entités sont portées ` +
      `sur ce dialecte, ou retirer le connecteur. Cause : password authentication failed for user "app"\n` +
      `    at #connectOne (file:///app/node_modules/@nodefony/drizzle/dist/nodefony/service/DrizzleService.js:169:10)\n`;
    const v = migrationFailureCause(sortie, 70);
    assert.isTrue(v.databaseUnreachable);
    assert.include(v.pattern, "un serveur a RÉPONDU");
    assert.include(v.pattern, "28P01");
    assert.notInclude(v.pattern, "Si l'adresse");
    assert.notInclude(v.pattern, "code 70");
    assert.notInclude(v.pattern, "\n");
    assert.notInclude(v.pattern, "    at ");
  });

  it("🔴 #679 — démarrage refusé pour sa CONFIGURATION : la cause du noyau, pas « code 78 »", () => {
    // Sortie RÉELLE d'`orm:generate` dans une app SQLite où des entités
    // PostgreSQL sont câblées — relevée au banc `verify-generated`.
    const sortie =
      `20:19:21.027 ERROR   KERNEL             : boot lifecycle: erreur de CONFIGURATION (boot interrompu) ` +
      `de "drizzle" — Drizzle : le connecteur "default" se replierait sur sqlite — aucune base n'est ` +
      `déclarée (NF_DATABASE_URL absente, aucun \`dialect\` écrit) — alors que l'application est écrite ` +
      `pour postgres (nodefony/entity/PgAuthor.ts, nodefony/entity/PgInvoice.ts). Une table Drizzle ne ` +
      `change pas de dialecte : poser NF_DATABASE_URL vers la base postgres (fichier .env), ou réécrire ` +
      `ces entités pour sqlite.\n`;
    const v = migrationFailureCause(sortie, 78);
    assert.isFalse(v.databaseUnreachable);
    assert.include(
      v.pattern,
      'le connecteur "default" se replierait sur sqlite',
    );
    assert.include(v.pattern, "nodefony/entity/PgAuthor.ts");
    assert.notInclude(v.pattern, "Une table Drizzle");
    assert.notInclude(v.pattern, "code 78");
  });

  it("ECONNREFUSED → base injoignable ; autre échec → le code, et rien n'est affirmé sur la base", () => {
    assert.deepEqual(
      migrationFailureCause("connect ECONNREFUSED 127.0.0.1:5432", 70),
      {
        databaseUnreachable: true,
        pattern: "base injoignable",
      },
    );
    assert.deepEqual(migrationFailureCause("TypeError: boom", 1), {
      databaseUnreachable: false,
      pattern: "code 1",
    });
    assert.deepEqual(migrationFailureCause("", null), {
      databaseUnreachable: false,
      pattern: "code null",
    });
  });

  // E2E binaire réel (gate NF_RUN_CLI_BOOT) : l'application est INSTALLÉE et
  // CONSTRUITE (`--link` : les paquets du checkout, jamais le registre), un
  // agent est choisi, et la base déclarée ne répond pas — le décor exact où la
  // génération d'alpha.3 a dit six choses fausses ou de trop (#301).
  const describeBoot = process.env["NF_RUN_CLI_BOOT"]
    ? describe
    : describe.skip;
  describeBoot(
    "e2e create app — installée, construite, base injoignable",
    () => {
      it(
        "le transcript ne ment pas et ne crie pas",
        { timeout: 900_000 },
        () => {
          const here = path.dirname(fileURLToPath(import.meta.url));
          const bin = path.resolve(here, "../../bin/nodefony");
          const tmp = mkdtempSync(path.join(os.tmpdir(), "nf-e2e-hostile-"));
          const dest = path.join(tmp, "hostile");
          const claude = AGENT_TARGETS.find(
            (c) => c.declaration === "fichier-projet",
          )!;
          try {
            const r = spawnSync(
              "node",
              [
                bin,
                "create",
                "app",
                "hostile",
                "--dir",
                dest,
                "--yes",
                "--link",
                "--preset",
                "complete",
                "--database",
                "postgres",
                "--frontend",
                "none",
                "--agents",
                claude.key,
                "--no-git",
              ],
              {
                encoding: "utf8",
                maxBuffer: 64 * 1024 * 1024,
                // Port 1 : personne n'y écoute, sur aucune machine — ECONNREFUSED
                // garanti, sans dépendre d'un conteneur qui tourne ou pas.
                env: {
                  ...process.env,
                  // Quarantaine des versions tierces levée (#513) : l’app la
                  // porte, et le catalogue monte le jour de la sortie.
                  ...RELEASE_QUARANTINE_BYPASS_ENV,
                  NF_DATABASE_URL:
                    "postgres://nobody:nobody@127.0.0.1:1/nobody",
                },
              },
            );
            const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
            // Capturé EN ENTIER, HORS du dossier détruit en fin de test : c'est le
            // fichier qu'on relit quand une assertion tombe, pas un `tail`.
            const log = path.join(os.tmpdir(), "nf-e2e-hostile-transcript.log");
            writeFileSync(log, out);
            assert.equal(
              r.status,
              0,
              `transcript : ${log}\n${out.slice(-4000)}`,
            );
            // 1. la migration dit POURQUOI, pas un code.
            assert.notInclude(out, "code 70");
            assert.include(out, "base injoignable");
            // 2. l'agent choisi est nommé, servi par le fichier — jamais « aucun agent ».
            assert.notInclude(out, "tu codes seul");
            assert.include(out, claude.name);
            assert.include(out, "servi par");
            // 3. aucune stack trace : pas de jeton tenté sur une base morte. (Le
            // doctor RELATE l'`orm:generate` échoué sous « DERNIER DÉMARRAGE », avec
            // sa cause — c'est son rôle, et ce n'est pas une stack.)
            // Le message NOMME ce qu'il a trouvé : sur un agent distant, le
            // fichier de transcript n'est pas rapatrié, et « contient une
            // stack » n'envoie chercher nulle part.
            assert.equal(
              stackContext(out),
              null,
              `stack trace dans ${log} :\n${stackContext(out) ?? ""}`,
            );
            assert.notInclude(
              out,
              "CRITIC",
              `boot fatal journalisé dans ${log}`,
            );
            // 4. le jeton est nommé comme geste suivant, avec sa condition.
            assert.include(out, "security:mcp:token --write");
            // 5. le doctor ne déclare pas illisible un catalogue qu'il peut lire.
            assert.notInclude(out, "catalogue illisible");
            // 6. la porte est bien écrite.
            assert.isTrue(
              existsSync(path.join(dest, ".mcp.json")),
              "le .mcp.json n'a pas été écrit",
            );
            // 7. (#306) l'échec de boot d'une commande console se journalise
            //    UNE fois : `orm:generate` rejoué dans l'app, même décor, et
            //    on COMPTE. Le binaire du dépôt, cwd = l'app : l'ORM chargé
            //    est celui que l'app lie (`--link`), sans npm ni shell.
            const gen = spawnSync(
              "node",
              [bin, "orm:generate", "--name", "init"],
              {
                cwd: dest,
                encoding: "utf8",
                maxBuffer: 64 * 1024 * 1024,
                env: {
                  ...process.env,
                  // Quarantaine des versions tierces levée (#513) : l’app la
                  // porte, et le catalogue monte le jour de la sortie.
                  ...RELEASE_QUARANTINE_BYPASS_ENV,
                  NODE_ENV: "production",
                  NF_STORE: "memory",
                  NF_DATABASE_URL:
                    "postgres://nobody:nobody@127.0.0.1:1/nobody",
                },
              },
            );
            const genOut = `${gen.stdout ?? ""}${gen.stderr ?? ""}`;
            const genLog = `${log}.orm-generate.log`;
            writeFileSync(genLog, genOut);
            assert.notEqual(
              gen.status,
              0,
              `orm:generate devait échouer — ${genLog}`,
            );
            const hits = genOut.split("n'a pas pu se connecter").length - 1;
            assert.equal(
              hits,
              1,
              `cause journalisée ${hits} fois (attendu 1) — ${genLog}`,
            );
            assert.equal(
              stackContext(genOut),
              null,
              `stack trace — ${genLog} :\n${stackContext(genOut) ?? ""}`,
            );
            // Vert : les transcripts n'ont plus rien à dire. Rouge, ils restent
            // le temps de la passe — la garde des temporaires les nomme.
            rmSync(log, { force: true });
            rmSync(genLog, { force: true });
          } finally {
            rmSync(tmp, { recursive: true, force: true });
          }
        },
      );
    },
  );
});

describe("create app — le dialogue d'un vrai terminal", () => {
  const question = (
    cle: string,
    type: "app" | "entity" = "app",
  ): IScaffoldTypeSpec["questions"][number] => {
    const [spec] = getScaffoldSpec(type);
    const q = spec!.questions.find((x) => x.key === cle);
    assert.isDefined(q, `question ${cle} absente de la spec`);
    return q;
  };

  /** Une question du moteur, posée au pied d'un faux terminal, octets versés. */
  const answer = async (
    q: IQuestion,
    ...keys: string[]
  ): Promise<{ value: unknown; screen: FakeScreen }> => {
    const keyboard = new FakeKeyboard();
    const screen = new FakeScreen(100, 40);
    answerEachQuestion(keyboard, screen, keys);
    const value = await ask(q, {
      terminal: true,
      input: keyboard,
      output: screen,
      color: false,
    });
    return { value, screen };
  };

  it("🔴 un choix MULTIPLE se coche — on ne compose plus « 2,5,7 »", async () => {
    const q = scaffoldQuestion(question("agents"));
    assert.equal(q.kind, "checkbox");
    // Rien n'est coché d'avance : câbler un agent écrit dans la configuration
    // d'un autre outil.
    assert.isTrue(
      q.kind === "checkbox" && q.choices.every((c) => c.checked !== true),
    );
    // Deux agents cochés ressortent ENTIERS, chacun sa valeur : c'est ce qui
    // permet à la génération d'en câbler deux.
    const first = q.kind === "checkbox" ? q.choices[0]!.value : "";
    const second = q.kind === "checkbox" ? q.choices[1]!.value : "";
    const { value } = await answer(q, " \x1b[B \r");
    assert.deepEqual(value, [first, second]);
  });

  it("🔴 un choix unique montre son DÉFAUT, pas seulement sa position", () => {
    const q = scaffoldQuestion(question("database"));
    assert.equal(q.kind, "select");
    const choices = q.kind === "select" ? q.choices : [];
    const parDefaut = choices.filter((c) => c.label.includes("défaut"));
    // UN seul, et c'est celui que la spec déclare : marquer deux lignes ne
    // dirait plus rien.
    assert.lengthOf(parDefaut, 1);
    assert.equal(parDefaut[0]!.value, "sqlite");
    // Le `hint` reste une précision à part — il n'allonge pas le libellé.
    assert.isTrue(choices.some((c) => Boolean(c.hint)));
  });

  it("🔴 la validation de la spec vaut AUSSI dans le terminal", async () => {
    // « Mon App » ne satisfait pas le kebab-case : la question est REPOSÉE,
    // son refus à l'écran.
    const keyboard = new FakeKeyboard();
    const screen = new FakeScreen(100, 40);
    const pending = ask(scaffoldQuestion(question("name")), {
      terminal: true,
      input: keyboard,
      output: screen,
      color: false,
    });
    await whenAsking(keyboard);
    keyboard.press("Mon App\r");
    assert.isTrue(
      (await readScreen(screen)).lines.some((l) => l.startsWith("  → ")),
    );
    keyboard.press("\x15mon-app\r");
    assert.equal(await pending, "mon-app");
  });

  it("🔴 un `list` sans choix se saisit valeur par valeur : deux index = `--index a,b --index c,d`", async () => {
    const q = scaffoldQuestion(question("index", "entity"));
    assert.equal(q.kind, "list");
    // Une seule question : chaque Entrée ajoute, la ligne vide termine.
    const { value } = await answer(
      q,
      "siteId,createdAt\rvisitId,createdAt\r\r",
    );
    const parsed = parseCreateArgv([
      "node",
      "nodefony",
      "create",
      "entity",
      "Visit",
      "siteId:string",
      "--index",
      "siteId,createdAt",
      "--index",
      "visitId,createdAt",
    ]);
    assert.isFalse("error" in parsed);
    assert.deepEqual(value, "error" in parsed ? null : parsed.answers.index);
    assert.deepEqual(value, ["siteId,createdAt", "visitId,createdAt"]);
  });
});

describe("create app — ce qu'un agent emporte de la génération", () => {
  let racine = "";

  beforeEach(() => {
    racine = mkdtempSync(path.join(os.tmpdir(), "nf-agent-ctx-"));
  });

  afterEach(() => {
    rmSync(racine, { recursive: true, force: true });
  });

  /** Capture la sortie standard d'une génération — c'est elle qu'un agent lit. */
  const sortieDe = async (dest: string): Promise<string> => {
    const morceaux: string[] = [];
    const vrai = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk: unknown) => {
      morceaux.push(String(chunk));
      return true;
    };
    try {
      await runCreateCommand(
        argv(
          "create",
          "app",
          "ctx-app",
          "--dir",
          dest,
          "--force",
          "--no-install",
          "--no-git",
        ),
      );
    } finally {
      process.stdout.write = vrai;
    }
    return morceaux.join("");
  };

  it("🔴 la SORTIE nomme ce qu'il ne doit pas écrire à la main, et où demander", async () => {
    const out = await sortieDe(path.join(racine, "ctx-app"));
    // Ce qui est rangé ailleurs n'agit pas : le fichier existe déjà et dit
    // tout — encore faut-il que la commande qu'il vient de lancer le nomme.
    assert.include(out, "AGENTS.md");
    assert.include(out, "create --describe-json");
    assert.include(out, "inspect routes --json");
    // Et le geste que ces lignes rendent inutile est NOMMÉ : sans lui, la
    // liste se lit comme trois pointeurs de documentation de plus.
    assert.match(out, /avant d'écrire/iu);
  });
});

describe("create app — choisir un moteur frontend sans oracle", () => {
  const questionFrontend = (): IScaffoldTypeSpec["questions"][number] => {
    const [spec] = getScaffoldSpec("app");
    const q = spec!.questions.find((x) => x.key === "frontend");
    assert.isDefined(q);
    return q;
  };

  it("🔴 chaque moteur porte un CRITÈRE, jamais son détail de câblage", () => {
    const q = questionFrontend();
    const moteurs = (q.choices ?? []).filter((c) => c.value !== "none");
    assert.lengthOf(moteurs, 4);
    for (const c of moteurs) {
      const hint = c.hint ?? "";
      // « entry Vite + HMR », « SFC + HMR », « via AnalogJS » disaient tous la
      // même chose : « ça marche ». Le mot de plomberie est le signe le plus
      // sûr qu'on décrit le câblage au lieu d'aider à trancher.
      assert.notMatch(
        hint,
        /\bHMR\b|\bVite\b|AnalogJS|fast-refresh|plugin officiel/u,
        `« ${c.value} » décrit son câblage, pas ce qui le distingue : ${hint}`,
      );
      assert.isAtLeast(hint.length, 40, `critère trop court pour ${c.value}`);
    }
    // Et les quatre critères DIFFÈRENT : quatre phrases interchangeables ne
    // départagent pas davantage que quatre « ça marche ».
    assert.equal(new Set(moteurs.map((c) => c.hint)).size, 4);
  });

  it("🔴 la question DIT que le choix se change, et quoi faire si rien ne tranche", () => {
    const note = questionFrontend().note ?? "";
    assert.match(note, /se change/u);
    assert.include(note, "create front");
    // La phrase qu'aucun outil ne dit jamais — sans elle, un agent tranche sur
    // son biais et motive après coup.
    assert.match(note, /rien ne départage|aucun critère/u);
    assert.match(note, /le défaut/u);
  });

  it("🔴 la porte MACHINE la porte aussi — un agent ne lit pas le terminal", () => {
    const [spec] = getScaffoldSpec("app");
    const json = JSON.parse(JSON.stringify({ types: [spec] })) as {
      types: IScaffoldTypeSpec[];
    };
    const q = json.types[0]!.questions.find((x) => x.key === "frontend");
    assert.isDefined(q?.note);
    assert.match(q.note, /se change/u);
  });
});

describe("create — « nom requis » rend la commande corrigée, prête à coller", () => {
  it("le nom d'exemple se glisse après le type, options gardées", () => {
    assert.strictEqual(
      commandWithName(
        ["node", "nodefony", "create", "app", "--preset", "minimal", "--yes"],
        "app",
      ),
      "nodefony create app mon-app --preset minimal --yes",
    );
  });

  it("type choisi au MENU (absent de l'argv) → il est remis en tête", () => {
    assert.strictEqual(
      commandWithName(["node", "nodefony", "create", "--yes"], "entity"),
      "nodefony create entity Article --yes",
    );
  });

  it("une option à espaces est citée — sinon la ligne collée se découpe", () => {
    assert.strictEqual(
      commandWithName(
        [
          "node",
          "nodefony",
          "create",
          "service",
          "--description",
          "envoi des courriels",
        ],
        "service",
      ),
      'nodefony create service Mailer --description "envoi des courriels"',
    );
  });

  it("un nom DÉJÀ tapé est remplacé, pas doublé — la forme du « nom libre »", () => {
    assert.strictEqual(
      commandWithName(
        ["node", "nodefony", "create", "front", "chat", "--route", "/chat"],
        "front",
        "chat-ui",
      ),
      "nodefony create front chat-ui --route /chat",
    );
  });

  describe("lancée par `npm create nodefony` — la ligne qu'on peut TAPER", () => {
    // Vécu au banc (tâche 0, Copilot ET Codex, 10.0.0-beta.5) : `npm create
    // nodefony@beta` sans nom répondait « par exemple : nodefony create app
    // mon-app » — un binaire que le découvreur n'a pas. Les deux agents ont
    // perdu un tour à retrouver `npm create nodefony@beta -- . --yes`.
    const appArgv = ["node", "nodefony", "create", "app", "--yes"];

    it("la forme `npm create nodefony@<version> -- <nom> …`, options gardées", () => {
      assert.strictEqual(
        commandWithName(appArgv, "app", "mon-app", "npm-create"),
        `npm create nodefony@${version} -- mon-app --yes`,
      );
    });

    it("dossier VIDE → `.` proposé d'abord, le sous-dossier ensuite", () => {
      const empty = mkdtempSync(path.join(os.tmpdir(), "nf-create-here-"));
      try {
        const message = nameRequiredMessage(
          appArgv,
          "app",
          "npm-create",
          empty,
        );
        assert.include(
          message,
          `ici (dossier vide) : npm create nodefony@${version} -- . --yes`,
        );
        assert.include(
          message,
          `npm create nodefony@${version} -- mon-app --yes`,
        );
      } finally {
        rmSync(empty, { recursive: true, force: true });
      }
    });

    it("dossier non vide → pas de `.`, qui y serait refusé", () => {
      const message = nameRequiredMessage(
        appArgv,
        "app",
        "nodefony",
        findPackageRoot(),
      );
      assert.strictEqual(
        message,
        "nom requis — par exemple : nodefony create app mon-app --yes",
      );
    });

    it("🔴 le marqueur posé par le shim `create-nodefony` est celui que le cœur lit", () => {
      // Deux paquets, une valeur : le shim la POSE, le cœur la LIT. Écrite des
      // deux côtés, elle diverge en silence — et le cœur retombe sur la forme
      // `nodefony create …` sans un mot.
      const shim = readFileSync(
        path.resolve(
          findPackageRoot(),
          "..",
          "packages",
          "create-nodefony",
          "bin",
          "create-nodefony.mjs",
        ),
        "utf8",
      );
      const posed = /NF_CREATE_LAUNCHER:\s*"([^"]+)"/u.exec(shim)?.[1];
      assert.isDefined(posed, "le shim ne pose plus NF_CREATE_LAUNCHER");
      assert.strictEqual(
        createLauncherOf({ NF_CREATE_LAUNCHER: posed }),
        "npm-create",
      );
      assert.strictEqual(createLauncherOf({}), "nodefony");
    });
  });
});

describe("wireGrantableScope — réserver un scope à l'émission (#604)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "nf-grant-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const wire = (source: string): { note: string | null; out: string } => {
    const file = path.join(dir, "security.ts");
    writeFileSync(file, source);
    const writer = new ScaffoldWriter();
    const note = wireGrantableScope(file, "shop:write", "ROLE_ADMIN", writer);
    writer.commit();
    return { note, out: readFileSync(file, "utf8") };
  };

  it("bloc multiligne : une entrée de plus, à l'indentation, virgule posée", () => {
    const { note, out } = wire(
      'x({\n    grantableScopes: {\n      "a:b": ["ROLE_X"]\n    },\n  })',
    );
    assert.isNull(note);
    assert.include(
      out,
      '    grantableScopes: {\n      "a:b": ["ROLE_X"],\n      "shop:write": ["ROLE_ADMIN"],\n    },',
    );
  });

  it("déjà déclaré : rien n'est touché — les rôles sont un choix de l'utilisateur", () => {
    const source = 'x({ grantableScopes: { "shop:write": ["ROLE_SHOP"] } })';
    const { note, out } = wire(source);
    assert.isNull(note);
    assert.equal(out, source);
  });

  it("ancre absente : aucune écriture, la note donne la ligne à coller", () => {
    const source = "x({ roleHierarchy: {} })";
    const { note, out } = wire(source);
    assert.equal(out, source);
    assert.include(note ?? "", '"shop:write": ["ROLE_ADMIN"],');
  });
});
