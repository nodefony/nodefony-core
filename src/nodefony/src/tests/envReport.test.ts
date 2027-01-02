import { describe, it } from "vitest";
import { assert } from "vitest";
import {
  buildEnvReport,
  envCompletionItems,
  narrowEnvReport,
} from "../cli/envReport";
import { parseEnvArgv } from "../cli/env";
import { renderEnvReport } from "../cli/envRender";
import { envFileOrder } from "../runtime/loadEnv";
import type { NamedEnvVarMeta } from "../config/defineEnv";

/**
 * Le rapport d'environnement — calcul PUR, donc éprouvable sans écrire un seul
 * fichier.
 *
 * Ce qui est réellement testé ici n'est pas « la fonction rend un objet », mais
 * les trois affirmations sur lesquelles un utilisateur va se fier pour corriger
 * sa configuration : d'où vient une valeur, ce qui est masqué, et ce qui n'a
 * aucun effet. Se tromper sur l'une des trois est pire que de ne rien afficher —
 * on croit alors le rapport et on cherche ailleurs.
 */

const meta = (
  name: string,
  over: Partial<NamedEnvVarMeta> = {},
): NamedEnvVarMeta => ({
  name,
  kind: "string",
  optional: false,
  ...over,
});

describe("rapport d'environnement (nodefony env)", () => {
  it("l'ordre affiché EST celui qui est appliqué (une seule source)", () => {
    // Si ces deux listes divergeaient, la commande décrirait un chargement que
    // le framework n'applique pas. Un seul fichier, quel que soit le mode.
    assert.deepEqual(envFileOrder({ runtimeEnv: "development" }), [".env"]);
    assert.deepEqual(
      envFileOrder({ runtimeEnv: "production", appEnv: "staging" }),
      [".env"],
    );
  });

  // Le chargeur n'a plus qu'un niveau, mais le calcul reste général : une liste
  // ordonnée de sources. Ce cas l'éprouve sur deux.
  it("attribue la valeur au PREMIER fichier qui la porte, et masque les autres", () => {
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: { NF_PORT: "5152" },
      files: [
        { source: ".env.local", vars: { NF_PORT: "5152" } },
        { source: ".env", vars: { NF_PORT: "3000" } },
      ],
      catalog: [meta("NF_PORT", { kind: "number" })],
    });
    const port = report.vars[0];
    assert.equal(port!.origin, ".env.local");
    assert.equal(port!.value, "5152");
    // Le piège n°1 : la variable EST écrite dans `.env`, et n'a aucun effet.
    assert.deepEqual(port!.shadowed, [{ source: ".env", value: "3000" }]);
  });

  it("le shell gagne, et le fichier qui le contredit est signalé masqué", () => {
    const report = buildEnvReport({
      runtimeEnv: "development",
      // Valeur effective ≠ celle du fichier → c'est le shell qui l'a posée.
      processEnv: { NF_PORT: "9999" },
      files: [{ source: ".env", vars: { NF_PORT: "5152" } }],
      catalog: [meta("NF_PORT", { kind: "number" })],
    });
    assert.equal(report.vars[0]!.origin, "process.env");
    assert.deepEqual(report.vars[0]!.shadowed, [
      { source: ".env", value: "5152" },
    ]);
  });

  it("une variable requise absente est nommée comme telle", () => {
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: {},
      files: [],
      catalog: [
        meta("NF_DATABASE_URL"),
        meta("NF_LOG_DRIVER", { default: "stdout" }),
        meta("NF_OPTIONAL", { optional: true }),
      ],
    });
    const missing = report.vars.filter((v) => v.missing).map((v) => v.name);
    // Un défaut ou l'optionnalité suffisent à ne PAS être manquante.
    assert.deepEqual(missing, ["NF_DATABASE_URL"]);
    assert.isTrue(report.vars[0]!.required);
    assert.isFalse(report.vars[1]!.required);
    assert.isFalse(report.vars[2]!.required);
  });

  it("ne rend JAMAIS la valeur d'un secret, sans mentir sur sa présence", () => {
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: { NF_TOTP_KEY: "s3cr3t-en-clair" },
      files: [{ source: ".env", vars: { NF_TOTP_KEY: "s3cr3t-en-clair" } }],
      catalog: [meta("NF_TOTP_KEY")],
    });
    const v = report.vars[0];
    assert.isTrue(v!.secret);
    assert.notInclude(JSON.stringify(report), "s3cr3t-en-clair");
    // Masquée, mais on voit qu'elle est là, d'où elle vient et sa longueur.
    assert.include(String(v!.value), "15 car.");
    assert.equal(v!.origin, ".env");
  });

  it("le mot de passe d'une URL ne sort par AUCUN chemin, l'hôte reste lisible", () => {
    const pw = "FAUX-MDP";
    const url = (host: string): string =>
      `postgres://app:${pw}@${host}/boutique`;
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: {
        NF_DATABASE_URL: url("effective"),
        NF_PARTNER_URL: url("nom-neutre"),
        NF__DRIZZLE__CONNECTORS__DEFAULT__URL: url("surcharge"),
        NF_LOKI_URL: url("module"),
      },
      files: [{ source: ".env", vars: { NF_DATABASE_URL: url("ecartee") } }],
      catalog: [
        meta("NF_DATABASE_URL", { placement: "secrets" }),
        meta("NF_PARTNER_URL"),
        meta("NF_OTHER_URL", { default: url("defaut") }),
      ],
      moduleSettings: [
        {
          env: "NF_LOKI_URL",
          path: ["url"],
          kind: "string",
          secret: false,
          module: "@app/x",
          default: url("defaut-module"),
        },
      ],
    });
    const json = JSON.stringify(report);
    const screen = renderEnvReport(report, { projectRoot: null, width: 200 });
    assert.notInclude(json, pw);
    assert.notInclude(screen, pw);
    // Masquer l'adresse entière ferait perdre ce qu'on vient chercher.
    for (const host of [
      "effective",
      "nom-neutre",
      "surcharge",
      "module",
      "ecartee",
      "defaut",
      "defaut-module",
    ]) {
      assert.include(json, `postgres://app:***@${host}/boutique`);
    }
  });

  it("un secret ÉCARTÉ ou par défaut est masqué comme l'effectif", () => {
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: { NF_TOTP_KEY: "effective-77" },
      files: [{ source: ".env", vars: { NF_TOTP_KEY: "ecartee-77" } }],
      catalog: [
        meta("NF_TOTP_KEY"),
        meta("NF_CSRF_SECRET", { default: "defaut-77" }),
      ],
    });
    assert.notInclude(JSON.stringify(report), "-77");
    assert.include(report.vars[0]!.shadowed[0]!.value, "10 car.");
  });

  it("rangée aux secrets sans adresse reconnaissable : masquée en entier", () => {
    const values = {
      // Le secret d'un webhook est son CHEMIN, aucune règle d'URL ne le voit.
      NF_HOOK_URL: "https://hooks.example/services/FAUX-MDP",
      NF_PAIR: "compte:FAUX-MDP",
      // Un `/` non encodé coupe l'autorité de l'URL.
      NF_DATABASE_URL: "postgres://app:FAUX/MDP@db/x",
    };
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: values,
      files: [],
      catalog: Object.keys(values).map((n) =>
        meta(n, { placement: "secrets" }),
      ),
    });
    for (const v of report.vars) assert.match(v.value ?? "", /^•+ \(/u, v.name);
  });

  it("distingue une surcharge NF__ d'une variable déclarée", () => {
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: {
        NF_PORT: "5152",
        NF__HTTP__SERVERS__HTTPS__PORT: "8443",
        NF__SECURITY__JWT__SECRET: "abc",
      },
      files: [],
      catalog: [meta("NF_PORT", { kind: "number" })],
    });
    // `NF__…` ne passe PAS par env.ts : il vise directement une clé de module.
    // Le confondre avec une variable déclarée est l'erreur que la commande évite.
    assert.deepEqual(
      report.overrides.map((o) => `${o.module}.${o.path.join(".")}`),
      ["http.servers.https.port", "security.jwt.secret"],
    );
    assert.equal(report.overrides[0]!.value, "8443");
    // Un chemin qui porte un secret est masqué comme une variable secrète.
    assert.notInclude(JSON.stringify(report.overrides[1]), "abc");
    // Et surtout : elles ne polluent pas la liste des variables INCONNUES.
    assert.deepEqual(report.unknown, []);
  });

  it("nomme les NF_ inconnues et suggère la bonne orthographe", () => {
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: { NF_PROT: "5152", PATH: "/usr/bin", HOME: "/home/x" },
      files: [{ source: ".env", vars: { NF_PROT: "5152" } }],
      catalog: [meta("NF_PORT", { kind: "number" })],
    });
    // Une faute de frappe sur une variable d'env est INVISIBLE au démarrage : la
    // valeur est ignorée et le défaut s'applique en silence. C'est le seul
    // endroit qui peut la montrer.
    assert.deepEqual(
      report.unknown.map((u) => [u.name, u.suggestion, u.origin]),
      [["NF_PROT", "NF_PORT", ".env"]],
    );
    // Le reste de l'environnement système n'est pas listé — il noierait le signal.
    assert.notInclude(
      report.unknown.map((u) => u.name),
      "PATH",
    );
  });

  it("une NF_ hors catalogue se dit NON DÉCLARÉE, jamais « lue par personne »", () => {
    // Le rapport ne voit que les déclarations de l'application : un script du
    // projet ou la CI peuvent la lire sans rien déclarer (vécu :
    // NF_DOCKERHUB_TOKEN, lue par l'outillage de publication du dépôt).
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: { NF_DOCKERHUB_TOKEN: "x" },
      files: [],
      catalog: [meta("NF_PORT", { kind: "number" })],
    });
    const text = renderEnvReport(report, { projectRoot: null, width: 200 });
    assert.notInclude(text, "lue par personne");
    assert.match(text, /NF_DOCKERHUB_TOKEN\s.*non déclarée/u);
    assert.include(text, "outil hors de l'application");
  });

  it("n'accuse PAS l'utilisateur des variables que le framework pose lui-même", () => {
    // Vécu, et mesuré par le banc de découvrabilité : `nodefony env` rangeait
    // `NF_CLI_DELEGATED` — posée par SON PROPRE lanceur au moment où il passe la
    // main au CLI du projet — parmi les « inconnues », avec une suggestion de
    // faute de frappe. La tâche du banc qui exige « 0 variable inconnue » était
    // donc en échec quoi que l'agent écrive ; et tout utilisateur ayant un
    // `nodefony` installé localement voyait la même accusation.
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: {
        NF_CLI_DELEGATED: "1",
        NF_MODE_START: "development",
        NF_MCP_TOKEN: "jeton",
        NF_PROT: "5152",
      },
      files: [],
      catalog: [meta("NF_PORT", { kind: "number" })],
    });
    // Seule la vraie faute de frappe reste accusée.
    assert.deepEqual(
      report.unknown.map((u) => u.name),
      ["NF_PROT"],
    );
    // Et les réservées ne DISPARAISSENT pas : les taire ferait chercher
    // ailleurs pourquoi l'environnement réel ne ressemble pas au rapport.
    assert.deepEqual(
      report.reserved.map((r) => r.name),
      ["NF_CLI_DELEGATED", "NF_MCP_TOKEN", "NF_MODE_START"],
    );
    // Chacune DIT qui la pose — sinon la section n'est qu'une liste de noms.
    assert.isNotEmpty(report.reserved[0]!.role);
    // Une variable réservée ABSENTE de l'environnement n'est pas inventée.
    assert.notInclude(
      report.reserved.map((r) => r.name),
      "NF_CLUSTER",
    );
  });

  it("ne réclame pas la déclaration d'un `<KEY>_FILE` (secret monté)", () => {
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: { NF_TOTP_KEY_FILE: "/run/secrets/totp" },
      files: [],
      catalog: [meta("NF_TOTP_KEY")],
    });
    // La convention `<KEY>_FILE` porte la MÊME variable, montée par Docker ou
    // Kubernetes : la signaler « inconnue » enverrait corriger ce qui est juste.
    assert.deepEqual(report.unknown, []);
  });

  it("sans catalogue, la cascade reste exacte et le manque est DIT", () => {
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: { NF_PORT: "5152" },
      files: [{ source: ".env", vars: { NF_PORT: "5152" } }],
      catalog: null,
    });
    assert.isFalse(report.catalogAvailable);
    assert.deepEqual(report.vars, []);
    assert.equal(report.levels[1]!.source, ".env");
    assert.isTrue(report.levels[1]!.exists);
    // Un rapport partiel qui ne dit pas qu'il est partiel se lit comme complet.
    assert.match(report.notes.join(" "), /catalogue des variables illisible/u);
  });

  it("un réglage lu par un MODULE n'est pas accusé de faute de frappe", () => {
    // Vécu : `NF_REDIS_HOST` (lue par le module redis) était rendue « sans
    // effet — vouliez-vous dire NF_REDIS_URL ? », et `NF_REDIS_PASSWORD`
    // « vouliez-vous dire NF_ADMIN_PASSWORD ? ». Le rapport mentait. Elles
    // arrivent désormais du SCHÉMA du module (`.meta({ env })`).
    const shortcut = (env: string, field: string, secret = false) => ({
      env,
      path: ["globalOptions", field],
      kind: "string",
      secret,
      module: "@nodefony/redis",
    });
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: {
        NF_REDIS_HOST: "localhost",
        NF_REDIS_PASSWORD: "secret-redis",
        NF_REDSI_PORT: "6379",
      },
      files: [],
      catalog: [meta("NF_REDIS_URL", { optional: true })],
      moduleSettings: [
        shortcut("NF_REDIS_HOST", "host"),
        shortcut("NF_REDIS_PORT", "port"),
        shortcut("NF_REDIS_PASSWORD", "password", true),
      ],
    });
    assert.deepEqual(
      report.unknown.map((u) => u.name),
      ["NF_REDSI_PORT"],
    );
    // La faute de frappe vise le réglage du MODULE, pas une variable d'app.
    assert.equal(report.unknown[0]!.suggestion, "NF_REDIS_PORT");
    const password = report.settings.find(
      (s) => s.name === "NF_REDIS_PASSWORD",
    );
    assert.equal(password?.module, "@nodefony/redis");
    assert.notInclude(password!.value!, "secret-redis");
    // Un réglage non posé est RENDU (null), pas tu : on voit ce qu'on peut poser.
    assert.isNull(
      report.settings.find((s) => s.name === "NF_REDIS_PORT")!.value,
    );
  });

  it("un réglage de module monté en FICHIER n'est ni inconnu ni absent", () => {
    const report = buildEnvReport({
      runtimeEnv: "production",
      processEnv: { NF_REDIS_PASSWORD_FILE: "/run/secrets/redis" },
      files: [],
      catalog: [],
      moduleSettings: [
        {
          env: "NF_REDIS_PASSWORD",
          path: ["globalOptions", "password"],
          kind: "string",
          secret: true,
          module: "@nodefony/redis",
        },
      ],
    });
    assert.deepEqual(report.unknown, []);
    // On dit OÙ est le secret, jamais ce qu'il contient.
    assert.equal(report.settings[0]!.value, "fichier /run/secrets/redis");
  });

  it("un module déclaré SOUS CONDITION ne présente pas ses réglages comme actifs", () => {
    // `use("@nodefony/redis", …, { when })` : posée, la variable ne règle rien
    // si la condition est fausse au démarrage — le rapport doit le dire.
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: { NF_REDIS_HOST: "redis.internal", NF_REDIS_PORT: "6380" },
      files: [],
      catalog: [],
      moduleSettings: [
        {
          env: "NF_REDIS_HOST",
          path: ["globalOptions", "socket", "host"],
          kind: "string",
          secret: false,
          module: "@nodefony/redis",
          condition: "when",
        },
        {
          env: "NF_REDIS_PORT",
          path: ["globalOptions", "socket", "port"],
          kind: "integer",
          secret: false,
          module: "@nodefony/redis",
          condition: "when",
        },
        {
          env: "NF_DEVKIT_X",
          path: ["x"],
          kind: "string",
          secret: false,
          module: "@nodefony/devkit",
          condition: "dev",
        },
        {
          env: "NF_DOCS_REPO_URL",
          path: ["repo", "url"],
          kind: "string",
          secret: false,
          module: "@nodefony/documentation",
        },
      ],
    });
    const by = (n: string) => report.settings.find((s) => s.name === n)!;
    // Deux variables posées du même module conditionnel : la note n'est dite
    // qu'une fois.
    assert.equal(by("NF_REDIS_HOST").condition, "when");
    assert.equal(by("NF_DEVKIT_X").condition, "dev");
    assert.notProperty(by("NF_DOCS_REPO_URL"), "condition");
    const text = renderEnvReport(report, { projectRoot: null, width: 160 });
    assert.include(text, "@nodefony/redis · chargé sous condition");
    assert.equal(
      text.split("condition `when` du manifeste est fausse").length - 1,
      1,
    );
    assert.include(text, "@nodefony/devkit · développement seulement");
    assert.notInclude(text, "@nodefony/documentation · ");
  });

  it("le rendu aligne ses colonnes et coupe une valeur trop longue", () => {
    const longUrl = `https://${"x".repeat(80)}.example/realms/app`;
    const report = buildEnvReport({
      runtimeEnv: "development",
      processEnv: { NF_ISSUER: longUrl, NF_A: "court" },
      files: [{ source: ".env", vars: { NF_ISSUER: longUrl, NF_A: "court" } }],
      catalog: [meta("NF_ISSUER"), meta("NF_A")],
    });
    const text = renderEnvReport(report, { projectRoot: null, width: 100 });
    // La valeur entière n'est jamais rendue : elle repousserait la provenance.
    assert.notInclude(text, longUrl);
    assert.include(text, "…");
    // La provenance commence à la MÊME colonne sur les deux lignes.
    const rows = text
      .split("\n")
      .filter((l) => /^ {4}\S {2}NF_(ISSUER|A) /u.test(l));
    assert.lengthOf(rows, 2);
    const cols = rows.map((l) => l.lastIndexOf(".env"));
    assert.equal(cols[0], cols[1]);
  });
});

describe("nodefony env <nom> et Tab après env (#538)", () => {
  const report = () =>
    buildEnvReport({
      runtimeEnv: "development",
      processEnv: { NF_PORT: "5152", NF_PROT: "1", NF_API_KEY: "sk-secret-42" },
      files: [{ source: ".env", vars: { NF_PORT: "5152" } }],
      catalog: [
        meta("NF_PORT", { kind: "number" }),
        meta("NF_DATABASE_URL"),
        meta("NF_LOG_DRIVER", { default: "stdout" }),
        meta("NF_API_KEY"),
      ],
    });

  it("le rapport réduit à UNE variable : la cascade reste, le reste part", () => {
    const full = report();
    const one = narrowEnvReport(full, "NF_PORT");
    assert.deepEqual(
      one.vars.map((v) => v.name),
      ["NF_PORT"],
    );
    assert.deepEqual(one.unknown, []);
    assert.deepEqual(one.levels, full.levels);
    // Le rapport d'origine n'est pas touché.
    assert.isAbove(full.vars.length, 1);
    assert.deepEqual(full.notes, one.notes);
  });

  it("un nom que rien ne porte le DIT, avec le nom proche", () => {
    const one = narrowEnvReport(report(), "NF_PORTT");
    assert.deepEqual(one.vars, []);
    assert.include(one.notes.at(-1) ?? "", "NF_PORTT : ni déclarée");
    assert.include(one.notes.at(-1) ?? "", "vouliez-vous dire NF_PORT ?");
    // Une variable posée hors catalogue se trouve, elle.
    assert.deepEqual(
      narrowEnvReport(report(), "NF_PROT").unknown.map((u) => u.name),
      ["NF_PROT"],
    );
  });

  it("Tab : posée, absente, requise, sur son défaut, non déclarée — triées, jamais la valeur", () => {
    const items = envCompletionItems(report());
    assert.deepEqual(items, [
      { label: "NF_API_KEY", detail: "posée" },
      { label: "NF_DATABASE_URL", detail: "absente — requise" },
      { label: "NF_LOG_DRIVER", detail: "absente — défaut" },
      { label: "NF_PORT", detail: "posée" },
      { label: "NF_PROT", detail: "posée · non déclarée" },
    ]);
    assert.notInclude(JSON.stringify(items), "sk-secret-42");
    assert.notInclude(JSON.stringify(items), "5152");
  });

  it("le parseur prend UN nom ; deux, ou un nom avec --example, sont refusés", () => {
    const one = parseEnvArgv(["env", "NF_PORT", "--json"]);
    assert.isFalse("error" in one);
    if (!("error" in one)) {
      assert.equal(one.name, "NF_PORT");
      assert.isTrue(one.json);
    }
    const none = parseEnvArgv(["env"]);
    assert.isFalse("error" in none);
    if (!("error" in none)) assert.isNull(none.name);
    assert.deepEqual(parseEnvArgv(["env", "NF_A", "NF_B"]), {
      error: "un seul nom de variable — « NF_B » en trop",
    });
    assert.isTrue("error" in parseEnvArgv(["env", "NF_A", "--example"]));
    // La valeur de --env n'est pas un nom.
    const target = parseEnvArgv(["env", "--env", "production"]);
    assert.isFalse("error" in target);
    if (!("error" in target)) assert.isNull(target.name);
  });
});
