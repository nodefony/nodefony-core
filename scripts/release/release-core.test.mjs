/**
 * Suite du cœur de release — écrite pour FAIRE ÉCHOUER le script, pas pour
 * l'accompagner.
 *
 * Une release ne se répète pas : la version est brûlée dès le premier
 * `publish`, et npm n'ouvre le retrait que 72 heures. Ces fonctions n'auront
 * donc jamais de seconde chance en production. Chaque cas ci-dessous vient soit
 * d'une clause de spécification (semver 2.0.0, Conventional Commits 1.0.0, Keep
 * a Changelog), soit d'un mode de défaillance qui a réellement coûté cher dans
 * l'écosystème npm — publication partielle, secret embarqué, tag `latest`
 * déplacé, métadonnée qui fait refuser la publication au pire moment.
 *
 * Les cas marqués « PIÈGE » sont ceux où une implémentation naïve passe : ce
 * sont eux qui font le travail.
 */
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import semver from "semver";
import { npmChannelOf } from "../../src/nodefony/src/cli/installCommand.ts";
import {
  readWorkspaceManifests,
  releasableWorkspaces,
} from "../lib/workspaces.mjs";
import {
  EXCLUS_DE_LA_DEPRECIATION,
  PAQUETS_HISTORIQUES,
  depreciationsAFaire,
  canauxEnArriere,
  versionDeReference,
  imageVersionFromInspect,
  latestsRestesEnArriere,
  lireDistTags,
  lireVueNpm,
  referenceDeCompat,
  canalDeVersion,
  verdictCompat,
  paquetsNonServis,
  planDeReprise,
  verdictPaquetsNeufs,
  verdictVersionsOccupees,
  verdictPublieurDeConfiance,
  validerOtp,
  estRefusOtp,
  trierPourRecalage,
  messageDeDepreciation,
  refusDePublicationHorsBranche,
  avisDeBranche,
  planDePromotion,
  refusDepuisPublication,
  refusDeMaintenance,
  clotMaintenance,
  estJalonDeCorrectif,
  verdictDeBranchePublication,
  verdictDeSynchro,
  verdictCiDuCommit,
  WORKFLOWS_NON_BLOQUANTS,
  MAX_BUFFER_GIT,
  analyserCommits,
  perimetrePublie,
  auditerMetadonnees,
  ciblesDeTypes,
  couvertParFiles,
  LONGUEUR_MIN_DESCRIPTION,
  FICHIERS_LICENCE,
  comparerVersions,
  detecterContenuSuspect,
  detecterSuspects,
  detecterSuspectsImage,
  EXTENSIONS_INSPECTEES,
  phasesDeLaPasse,
  fusionnerChangelog,
  ordreTopologique,
  paquetsNonEstampilles,
  versionFigee,
  verrouNonEstampille,
  pairsTropLarges,
  alignerReferencesInternes,
  referencesFigees,
  rendreChangelog,
  validerVersion,
  versionDeLaPageMan,
} from "./release-core.mjs";

// ═══════════════════════════════════════════════════════════════════════════
describe("validerVersion — semver 2.0.0, clause par clause", () => {
  it.each([
    ["10.0.0", null, null],
    ["0.0.0", null, null],
    ["1.0.0-alpha", "alpha", null],
    ["1.0.0-alpha.1", "alpha.1", null],
    ["1.0.0-0.3.7", "0.3.7", null],
    ["1.0.0-x.7.z.92", "x.7.z.92", null],
    ["1.0.0-alpha-beta", "alpha-beta", null],
    // Clause 10 : les métadonnées de build sont VALIDES. Une regex sans le `+`
    // les refuse à tort — et refuser une version légitime bloque la release.
    ["1.0.0+20130313144700", null, "20130313144700"],
    ["1.0.0-beta+exp.sha.5114f85", "beta", "exp.sha.5114f85"],
    ["1.0.0+21AF26D3--117B344092BD", null, "21AF26D3--117B344092BD"],
  ])("accepte %s", (v, prerelease, build) => {
    expect(validerVersion(v)).toEqual({ ok: true, prerelease, build });
  });

  it.each([
    // Clause 2 : « MUST NOT contain leading zeroes ». PIÈGE : un `\d+` naïf
    // accepte, et l'on publie une version que npm classera autrement.
    ["01.2.3", "zéro en tête sur le majeur"],
    ["1.02.3", "zéro en tête sur le mineur"],
    ["1.2.03", "zéro en tête sur le patch"],
    // Clause 9 : « Numeric identifiers MUST NOT include leading zeroes ».
    ["1.0.0-01", "identifiant numérique de pré-release à zéro en tête"],
    ["1.0.0-alpha.01", "idem, en seconde position"],
    ["1.0", "trois composants exigés"],
    ["1", "trois composants exigés"],
    ["1.2.3.4", "quatre composants"],
    ["", "chaîne vide"],
    ["v1.0.0", "le « v » ne fait pas partie de la version — il est au TAG"],
    ["1.0.0-", "pré-release vide"],
    ["1.0.0+", "métadonnées vides"],
    ["1.0.0-alpha_beta", "underscore hors de [0-9A-Za-z-]"],
    ["1.0.0-alpha..1", "identifiant vide entre deux points"],
    ["10.0.0 ", "espace en fin — PIÈGE : un trim implicite le masquerait"],
    [" 10.0.0", "espace en tête"],
    ["latest", "un tag npm n'est pas une version"],
  ])("refuse %s (%s)", (v) => {
    expect(validerVersion(v).ok).toBe(false);
  });

  it("refuse ce qui n'est pas une chaîne, sans lever", () => {
    for (const v of [null, undefined, 10, {}, [], NaN]) {
      expect(validerVersion(v).ok).toBe(false);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("comparerVersions — les planchers npm et Node", () => {
  it("ordonne correctement", () => {
    expect(comparerVersions("11.5.1", "11.5.1")).toBe(0);
    expect(comparerVersions("11.5.0", "11.5.1")).toBeLessThan(0);
    expect(comparerVersions("11.6.0", "11.5.1")).toBeGreaterThan(0);
    // PIÈGE : une comparaison de chaînes rendrait "9" > "11".
    expect(comparerVersions("9.9.9", "11.0.0")).toBeLessThan(0);
    // PIÈGE : "10" vs "9" en lexicographique s'inverse aussi.
    expect(comparerVersions("10.0.0", "9.0.0")).toBeGreaterThan(0);
  });

  it("tolère les formes courtes et les suffixes", () => {
    expect(comparerVersions("22", "22.0.0")).toBe(0);
    expect(comparerVersions("22.14", "22.14.0")).toBe(0);
    // Node rend parfois `22.14.0-nightly…` — le plancher doit rester lisible.
    expect(comparerVersions("22.14.0-nightly", "22.14.0")).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("ordreTopologique — la parade au lot partiel", () => {
  const p = (nom, deps = {}, peers = {}) => ({
    nom,
    pkg: { dependencies: deps, peerDependencies: peers },
  });

  it("publie une dépendance AVANT celui qui en dépend", () => {
    const { ordre, cycles } = ordreTopologique([
      p("@x/haut", { "@x/milieu": "*" }),
      p("@x/milieu", { "@x/bas": "*" }),
      p("@x/bas"),
    ]);
    expect(cycles).toEqual([]);
    expect(ordre.indexOf("@x/bas")).toBeLessThan(ordre.indexOf("@x/milieu"));
    expect(ordre.indexOf("@x/milieu")).toBeLessThan(ordre.indexOf("@x/haut"));
  });

  it("lit les peerDependencies — PIÈGE : c'est ainsi que ce dépôt les déclare", () => {
    // Une implémentation qui ne regarde que `dependencies` rend ici un ordre
    // arbitraire, sans rien signaler : le lot partiel devient possible alors
    // que le graphe était parfaitement connu.
    const { ordre } = ordreTopologique([
      p("@x/framework", {}, { "@x/http": "*" }),
      p("@x/http"),
    ]);
    expect(ordre).toEqual(["@x/http", "@x/framework"]);
  });

  it("rend TOUS les paquets, même sans aucune relation", () => {
    const { ordre } = ordreTopologique([p("a"), p("b"), p("c")]);
    expect(ordre.sort()).toEqual(["a", "b", "c"]);
  });

  it("signale un cycle au lieu de boucler ou de mentir", () => {
    const { ordre, cycles } = ordreTopologique([
      p("@x/a", { "@x/b": "*" }),
      p("@x/b", { "@x/a": "*" }),
    ]);
    expect(cycles.length).toBeGreaterThan(0);
    expect(ordre).toHaveLength(2); // aucun paquet perdu
  });

  it("ignore l'auto-référence et les dépendances EXTERNES", () => {
    const { ordre, cycles } = ordreTopologique([
      p("@x/a", { "@x/a": "*", vitest: "^4", react: "19" }),
    ]);
    expect(cycles).toEqual([]);
    expect(ordre).toEqual(["@x/a"]);
  });

  it("ne perd aucun paquet dans un graphe en diamant", () => {
    const { ordre } = ordreTopologique([
      p("d", { b: "*", c: "*" }),
      p("b", { a: "*" }),
      p("c", { a: "*" }),
      p("a"),
    ]);
    expect(new Set(ordre)).toEqual(new Set(["a", "b", "c", "d"]));
    expect(ordre.indexOf("a")).toBe(0);
    expect(ordre.indexOf("d")).toBe(3);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("auditerMetadonnees — ce qui fait refuser la publication le jour J", () => {
  const BON = "github.com/org/depot";
  const ok = {
    nom: "@x/a",
    location: "src/a",
    pkg: {
      repository: {
        type: "git",
        url: `git+https://${BON}.git`,
        directory: "src/a",
      },
      publishConfig: { access: "public" },
      files: ["dist"],
      license: "Apache-2.0",
      // Une description RÉELLE, pas un remplissage : le décor doit satisfaire
      // le gate pour la même raison qu'un vrai paquet — sinon « conforme » ne
      // veut plus rien dire.
      description:
        "Un paquet de démonstration qui décrit ce qu'il fait en une phrase",
      keywords: ["demo", "typescript"],
      homepage: "https://example.org/",
    },
  };
  const audit = (paquets, existe = () => true) =>
    auditerMetadonnees(paquets, { depotAttendu: BON, existe });

  // ── Ce que npm INDEXE, et qu'une version publiée fige ────────────────────
  it("REFUSE une description trop courte pour dire ce que le paquet fait", () => {
    const { bloquants } = audit([
      { ...ok, pkg: { ...ok.pkg, description: "nodefony http" } },
    ]);
    expect(bloquants).toHaveLength(1);
    expect(bloquants[0]).toContain("13 caractère(s)");
    expect(bloquants[0]).toContain("nodefony http");
  });

  it("REFUSE une description absente comme une description vide", () => {
    const sans = { ...ok, pkg: { ...ok.pkg } };
    delete sans.pkg.description;
    expect(audit([sans]).bloquants).toHaveLength(1);
    expect(
      audit([{ ...ok, pkg: { ...ok.pkg, description: "   " } }]).bloquants,
    ).toHaveLength(1);
  });

  it("compte la longueur APRÈS trim — des espaces ne font pas une phrase", () => {
    const bourre = " ".repeat(60) + "http";
    expect(bourre.length).toBeGreaterThan(LONGUEUR_MIN_DESCRIPTION);
    expect(
      audit([{ ...ok, pkg: { ...ok.pkg, description: bourre } }]).bloquants,
    ).toHaveLength(1);
  });

  it("AVERTIT sans bloquer sur `javascript` et sur des mots-clés vides", () => {
    const kwJs = audit([
      { ...ok, pkg: { ...ok.pkg, keywords: ["nodefony", "javascript"] } },
    ]);
    expect(kwJs.bloquants).toHaveLength(0);
    expect(kwJs.avertissements.join()).toContain("javascript");

    const kwVides = audit([{ ...ok, pkg: { ...ok.pkg, keywords: [] } }]);
    expect(kwVides.bloquants).toHaveLength(0);
    expect(kwVides.avertissements.join()).toContain("keywords");
  });

  it("AVERTIT sans bloquer sur une `homepage` absente", () => {
    const sans = { ...ok, pkg: { ...ok.pkg } };
    delete sans.pkg.homepage;
    const r = audit([sans]);
    expect(r.bloquants).toHaveLength(0);
    expect(r.avertissements.join()).toContain("homepage");
  });

  it("laisse passer un paquet conforme", () => {
    expect(audit([ok]).bloquants).toEqual([]);
  });

  // ── Les types publiés doivent VOYAGER dans le tarball ───────────────────
  it("REFUSE des types qui pointent la SOURCE, absente d'un tarball `files: [dist]`", () => {
    const { bloquants } = audit([
      {
        ...ok,
        pkg: {
          ...ok.pkg,
          exports: {
            ".": { types: "./index.ts", import: "./dist/index.js" },
          },
        },
      },
    ]);
    expect(bloquants).toHaveLength(1);
    expect(bloquants[0]).toContain("./index.ts");
    expect(bloquants[0]).toContain("TS7016");
  });

  it("laisse la condition `nodefony-source` pointer la source : seul `types` est lu", () => {
    const pkg = {
      ...ok.pkg,
      types: "./dist/types/index.d.ts",
      exports: {
        ".": {
          "nodefony-source": "./index.ts",
          types: "./dist/types/index.d.ts",
          import: "./dist/index.js",
        },
      },
    };
    expect(audit([{ ...ok, pkg }]).bloquants).toEqual([]);
  });

  it("lit `types` à la racine ET dans les conditions imbriquées", () => {
    expect(
      ciblesDeTypes({
        types: "./a.d.ts",
        exports: {
          ".": { import: { types: "./b.d.ts", default: "./b.js" } },
          "./c": { types: "./a.d.ts" },
        },
      }).sort(),
    ).toEqual(["./a.d.ts", "./b.d.ts"]);
  });

  it("`files` couvre un dossier, un fichier et un motif — pas un préfixe de nom", () => {
    expect(couvertParFiles("./dist/types/index.d.ts", ["dist"])).toBe(true);
    expect(couvertParFiles("./dist/types/index.d.ts", ["./dist/"])).toBe(true);
    expect(couvertParFiles("./index.d.ts", ["index.d.ts"])).toBe(true);
    // `dist` ne couvre pas `dist-old/…` : un préfixe de NOM n'est pas un dossier.
    expect(couvertParFiles("./dist-old/index.d.ts", ["dist"])).toBe(false);
    expect(couvertParFiles("./index.ts", ["dist", "docs"])).toBe(false);
    expect(couvertParFiles("migrations/a/x.sql", ["migrations/*/*.sql"])).toBe(
      true,
    );
    expect(
      couvertParFiles("migrations/a/b/x.sql", ["migrations/*/*.sql"]),
    ).toBe(false);
  });

  // ── La licence doit VOYAGER : le champ ET le texte ──────────────────────
  // Le défaut réel qui a motivé cette garde : quinze paquets déclaraient
  // `license` (ou pas) sans qu'aucun tarball ne porte le texte, le seul fichier
  // du dépôt vivant à la racine du monorepo — hors de tout paquet.
  it("bloque un paquet sans champ `license`", () => {
    const { license: _license, ...sansLicence } = ok.pkg;
    const r = audit([{ ...ok, pkg: sansLicence }]);
    expect(r.bloquants.join()).toMatch(/champ `license` absent/);
  });

  it("bloque un paquet dont le dossier ne porte AUCUN texte de licence", () => {
    const r = audit([ok], () => false);
    expect(r.bloquants.join()).toMatch(/aucun texte de licence dans le paquet/);
  });

  it("accepte n'importe lequel des noms que npm inclut d'office", () => {
    for (const nom of FICHIERS_LICENCE) {
      // `src/a` doit exister aussi : c'est le `repository.directory` déclaré,
      // gardé par la même injection.
      const r = audit(
        [ok],
        (chemin) => chemin === "src/a" || chemin === `src/a/${nom}`,
      );
      expect(r.bloquants).toEqual([]);
    }
  });

  it("refuse un fichier de licence au nom que npm n'inclut PAS d'office", () => {
    // `COPYING` est un nom courant côté GNU — npm ne le connaît pas, et le
    // fichier ne partirait dans le tarball que s'il figurait dans `files`.
    const r = audit([ok], (chemin) => chemin === "src/a/COPYING");
    expect(r.bloquants.join()).toMatch(/aucun texte de licence/);
  });

  it("AVERTIT sans bloquer quand `location` n'est pas fournie — on ne conclut pas au vert sur ce qu'on ne peut pas voir", () => {
    const { location: _location, ...sansLocation } = ok;
    const r = audit([sansLocation]);
    expect(r.bloquants).toEqual([]);
    expect(r.avertissements.join()).toMatch(
      /`location` non fournie.*NON vérifiée/,
    );
  });

  it("bloque un repository absent, vide, ou objet vide", () => {
    for (const repository of [undefined, "", {}, null]) {
      const r = audit([{ ...ok, pkg: { ...ok.pkg, repository } }]);
      expect(r.bloquants.join()).toMatch(/repository. absent ou vide/);
    }
  });

  it("bloque le MAUVAIS dépôt — la cause première d'ENEEDAUTH", () => {
    const r = audit([
      {
        ...ok,
        pkg: {
          ...ok.pkg,
          repository: { url: "git+https://github.com/org/AUTRE.git" },
        },
      },
    ]);
    expect(r.bloquants.join()).toMatch(/attendu github\.com\/org\/depot/);
  });

  it("bloque le protocole git:// — mort depuis 2022", () => {
    const r = audit([
      { ...ok, pkg: { ...ok.pkg, repository: { url: `git://${BON}.git` } } },
    ]);
    expect(r.bloquants.join()).toMatch(/git:\/\/ mort/);
  });

  it("bloque un repository.directory qui n'existe pas", () => {
    // Le verdict d'existence est INJECTÉ : on éprouve l'absence sans la
    // fabriquer sur le disque.
    const r = audit([ok], (d) => d !== "src/a");
    expect(r.bloquants.join()).toMatch(/directory .* n'existe pas/);
  });

  it("n'exige un directory que s'il est DÉCLARÉ", () => {
    const sansDir = {
      ...ok,
      pkg: { ...ok.pkg, repository: { url: `git+https://${BON}.git` } },
    };
    // `existe` est l'injection COMMUNE à plusieurs gardes : un `() => false`
    // global fait aussi manquer le texte de licence, ce qui est correct et sans
    // rapport. L'assertion porte donc sur ce que ce cas éprouve, et sur lui
    // seul — sinon elle échouerait pour un motif qu'elle ne teste pas.
    expect(
      audit([sansDir], () => false).bloquants.filter((b) =>
        b.includes("directory"),
      ),
    ).toEqual([]);
  });

  it("bloque un paquet SCOPÉ sans publishConfig.access public", () => {
    for (const publishConfig of [undefined, {}, { access: "restricted" }]) {
      const r = audit([{ ...ok, pkg: { ...ok.pkg, publishConfig } }]);
      expect(r.bloquants.join()).toMatch(/publishConfig\.access/);
    }
  });

  it("n'exige pas access sur un paquet NON scopé — PIÈGE : `nodefony` n'a pas de scope", () => {
    const nu = {
      nom: "nodefony",
      pkg: { ...ok.pkg, publishConfig: undefined },
    };
    expect(audit([nu]).bloquants).toEqual([]);
  });

  it("bloque un `files` absent ou vide — sans allowlist, tout le dossier part", () => {
    for (const files of [undefined, [], null, "dist"]) {
      const r = audit([{ ...ok, pkg: { ...ok.pkg, files } }]);
      expect(r.bloquants.join()).toMatch(/files. absent/);
    }
  });

  it("AVERTIT sans bloquer sur un script de cycle de vie, en le disant INERTE", () => {
    const r = audit([
      { ...ok, pkg: { ...ok.pkg, scripts: { prepack: "npm run build" } } },
    ]);
    expect(r.bloquants).toEqual([]);
    // Le libellé porte le FAIT, pas la peur : le pack passe `--ignore-scripts`,
    // donc le hook ne tourne pas. Annoncer qu'il « s'exécutera » envoyait
    // chercher une cause là où il n'y a rien — et laissait croire à un filet.
    expect(r.avertissements.join()).toMatch(/prepack.*INERTE/);
    expect(r.avertissements.join()).not.toMatch(/PENDANT le pack/);
  });

  it("accumule les défauts de PLUSIEURS paquets — un rapport partiel ferait relancer N fois", () => {
    const r = audit([
      { nom: "@x/a", pkg: {} },
      { nom: "@x/b", pkg: {} },
    ]);
    expect(r.bloquants.filter((b) => b.startsWith("@x/a"))).not.toHaveLength(0);
    expect(r.bloquants.filter((b) => b.startsWith("@x/b"))).not.toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("referencesFigees — le lockstep dépareillé", () => {
  it("ne signale rien quand la convention `*` est respectée", () => {
    expect(
      referencesFigees(
        [
          { nom: "a", pkg: { peerDependencies: { b: "*" } } },
          { nom: "b", pkg: {} },
        ],
        "10.0.0",
      ),
    ).toEqual([]);
  });

  it("signale une référence figée sur une AUTRE version", () => {
    const f = referencesFigees(
      [
        { nom: "a", pkg: { dependencies: { b: "9.1.0" } } },
        { nom: "b", pkg: {} },
      ],
      "10.0.0",
    );
    expect(f).toHaveLength(1);
  });

  it("ignore les dépendances EXTERNES, quelle que soit leur plage", () => {
    expect(
      referencesFigees(
        [{ nom: "a", pkg: { dependencies: { react: "^19.0.0" } } }],
        "10.0.0",
      ),
    ).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("alignerReferencesInternes — le lockstep, APPLIQUÉ", () => {
  const noms = new Set(["nodefony", "@nodefony/http"]);

  it("réécrit une référence interne épinglée sur la version publiée", () => {
    const brut = JSON.stringify(
      { name: "create-nodefony", dependencies: { nodefony: "10.0.0" } },
      null,
      2,
    );
    const r = alignerReferencesInternes(brut, noms, "10.0.0-alpha.1");
    expect(JSON.parse(r.contenu).dependencies.nodefony).toBe("10.0.0-alpha.1");
    expect(r.alignees).toEqual(["nodefony@10.0.0 → 10.0.0-alpha.1"]);
    expect(r.introuvables).toEqual([]);
  });

  // L'étoile ÉTAIT la convention du dépôt, et ce test l'exigeait. Le registre a
  // tranché : `*` accepte tout, donc npm sert `latest` — la 7.0.2. Un pair
  // interne se borne désormais.
  it("borne l'étoile d'un pair interne sur ^version", () => {
    const brut = JSON.stringify(
      { name: "@nodefony/framework", peerDependencies: { nodefony: "*" } },
      null,
      2,
    );
    const r = alignerReferencesInternes(brut, noms, "10.0.0-alpha.1");
    expect(JSON.parse(r.contenu).peerDependencies.nodefony).toBe(
      "^10.0.0-alpha.1",
    );
    expect(r.alignees).toEqual(["nodefony@* → ^10.0.0-alpha.1"]);
  });

  it("ne touche AUCUNE dépendance externe, même portant la version publiée", () => {
    const brut = JSON.stringify(
      { name: "x", dependencies: { react: "10.0.0", zod: "^3.0.0" } },
      null,
      2,
    );
    expect(
      alignerReferencesInternes(brut, noms, "10.0.0-alpha.1").contenu,
    ).toBe(brut);
  });

  it("ne reformate pas le fichier — ce diff est ce que l'auteur relit", () => {
    const brut =
      '{\n  "name": "create-nodefony",\n  "zzz": 1,\n  "dependencies": { "nodefony": "10.0.0" }\n}\n';
    const { contenu } = alignerReferencesInternes(brut, noms, "10.0.0-alpha.1");
    expect(contenu).toBe(
      '{\n  "name": "create-nodefony",\n  "zzz": 1,\n  "dependencies": { "nodefony": "10.0.0-alpha.1" }\n}\n',
    );
  });

  // Ce test attendait le pair en version EXACTE : il encodait l'accident d'un
  // remplacement global, où le premier champ traité imposait sa cible au second.
  it("aligne une référence déclarée dans DEUX champs, chacun sur SA cible", () => {
    const brut = JSON.stringify(
      {
        dependencies: { "@nodefony/http": "9.0.0" },
        peerDependencies: { "@nodefony/http": "9.0.0" },
      },
      null,
      2,
    );
    const r = alignerReferencesInternes(brut, noms, "10.0.0-alpha.1");
    const pkg = JSON.parse(r.contenu);
    expect(pkg.dependencies["@nodefony/http"]).toBe("10.0.0-alpha.1");
    expect(pkg.peerDependencies["@nodefony/http"]).toBe("^10.0.0-alpha.1");
  });

  it("aligne une dépendance de dev interne même absente des pairs", () => {
    // Vécu : `realtime` gardait drizzle, orm-core et security en `^beta.6` à la
    // beta.7 — seules les dépendances de dev doublées d'un pair montaient.
    const brut = JSON.stringify(
      {
        name: "@nodefony/realtime",
        peerDependencies: { nodefony: "^10.0.0-beta.6" },
        devDependencies: {
          nodefony: "^10.0.0-beta.6",
          "@nodefony/http": "^10.0.0-beta.6",
          vitest: "^4.0.0",
        },
      },
      null,
      2,
    );
    const r = alignerReferencesInternes(brut, noms, "10.0.0-beta.7");
    const pkg = JSON.parse(r.contenu);
    expect(pkg.peerDependencies.nodefony).toBe("^10.0.0-beta.7");
    expect(pkg.devDependencies.nodefony).toBe("^10.0.0-beta.7");
    expect(pkg.devDependencies["@nodefony/http"]).toBe("^10.0.0-beta.7");
    expect(pkg.devDependencies.vitest).toBe("^4.0.0");
    expect(r.introuvables).toEqual([]);
  });

  it("SIGNALE la plage qu'il n'a pas su retrouver dans le TEXTE, au lieu de la taire", () => {
    // Le manifeste parsé et son texte peuvent diverger (échappement unicode).
    // Un remplacement muet publierait la référence d'origine — donc un paquet
    // qui pointe une version absente du registre.
    const brut = '{"dependencies":{"\\u006eodefony":"10.0.0"}}';
    const r = alignerReferencesInternes(brut, noms, "10.0.0-alpha.1");
    expect(r.contenu).toBe(brut);
    expect(r.alignees).toEqual([]);
    expect(r.introuvables).toEqual(["nodefony@10.0.0"]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("analyserCommits — Conventional Commits 1.0.0 → Common Changelog", () => {
  it("range dans les QUATRE catégories fermées de la spec", () => {
    const { groupes, horsConvention, ecartes } = analyserCommits([
      "feat: une nouveauté",
      "fix: une correction",
      "perf: plus rapide",
      "revert: on retire",
    ]);
    expect(horsConvention).toBe(0);
    expect(ecartes).toBe(0);
    expect([...groupes.keys()].sort()).toEqual([
      "Added",
      "Changed",
      "Fixed",
      "Removed",
    ]);
  });

  it("🔴 ÉCARTE les types sans effet pour l'utilisateur, sans les confondre avec du hors-convention", () => {
    // « skip no-op changes » : docs/ci/chore/test/build/style ne produisent
    // AUCUNE entrée. Les compter comme « hors convention » enverrait l'auteur
    // chercher des messages mal écrits qui n'existent pas.
    const r = analyserCommits([
      "docs: une page",
      "ci: un job",
      "chore: du ménage",
      "test: un cas",
      "build: un bundler",
      "style: des espaces",
      "pas du tout conventionnel",
    ]);
    expect(r.ecartes).toBe(6);
    expect(r.horsConvention).toBe(1);
    expect(r.groupes.size).toBe(0);
  });

  it("porte la RÉFÉRENCE de commit — normative (« must reference relevant commits »)", () => {
    const { groupes } = analyserCommits([
      { sha: "abc1234", message: "fix(http): le pipeline" },
    ]);
    expect(groupes.get("Fixed")[0]).toEqual({
      portee: "http",
      texte: "le pipeline",
      sha: "abc1234",
      rupture: false,
    });
  });

  it("accepte encore un simple tableau de chaînes — référence alors VIDE, jamais inventée", () => {
    const { groupes } = analyserCommits(["fix: x"]);
    expect(groupes.get("Fixed")[0].sha).toBe("");
  });

  it("détecte une rupture signalée par `!` (règle 1)", () => {
    const { ruptures, groupes } = analyserCommits([
      "feat!: la signature change",
    ]);
    expect(ruptures).toEqual([
      { portee: "", texte: "la signature change", sha: "" },
    ]);
    // PIÈGE : la rupture doit AUSSI marquer son entrée de catégorie, sinon le
    // rendu ne saurait pas la préfixer ni la remonter.
    expect(groupes.get("Added")[0].rupture).toBe(true);
  });

  it("détecte `!` APRÈS une portée", () => {
    const { ruptures } = analyserCommits(["feat(api)!: x"]);
    expect(ruptures[0].portee).toBe("api");
  });

  it("🔴 détecte une rupture annoncée en PIED — le cas qu'un parseur de sujets rate", () => {
    const { ruptures } = analyserCommits([
      "feat: ajoute un réglage\n\nBREAKING CHANGE: l'ancien réglage disparaît",
    ]);
    expect(ruptures[0].texte).toBe("l'ancien réglage disparaît");
  });

  it("quand `!` ET pied coexistent, le PIED donne la description", () => {
    const { ruptures } = analyserCommits([
      "feat!: sujet court\n\nBREAKING CHANGE: la vraie description",
    ]);
    expect(ruptures[0].texte).toBe("la vraie description");
  });

  it("refuse un pied en MINUSCULES — la spec exige les majuscules", () => {
    const { ruptures } = analyserCommits(["feat: x\n\nbreaking change: y"]);
    expect(ruptures).toHaveLength(0);
  });

  it("survit à une portée vide `feat(): x` sans planter", () => {
    expect(() => analyserCommits(["feat(): x"])).not.toThrow();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("rendreChangelog — Common Changelog, clause par clause", () => {
  const base = { version: "10.0.0", date: "2026-08-25" };
  const rendu = (groupes) =>
    rendreChangelog({ ...base, ruptures: [], groupes: new Map(groupes) });

  it("🔴 titre NORMATIF `## VERSION - DATE` — ni crochets, ni tiret cadratin", () => {
    // « ## 1.0.1 - 2019-08-24 ». Keep a Changelog écrit `## [1.0.1] — …` ;
    // un lecteur automatique de Common Changelog ne reconnaîtrait pas cette forme.
    expect(rendu([]).split("\n")[0]).toBe("## 10.0.0 - 2026-08-25");
  });

  it("date en ISO 8601, telle qu'on la lui donne", () => {
    expect(rendu([])).toMatch(/^## 10\.0\.0 - \d{4}-\d{2}-\d{2}$/m);
  });

  it("se déclare BROUILLON, et rappelle que la FORMULATION reste à écrire", () => {
    const s = rendu([]);
    expect(s).toMatch(/BROUILLON/);
    expect(s).toMatch(/IMPÉRATIF/);
  });

  it("🔴 respecte l'ORDRE normatif Changed → Added → Removed → Fixed", () => {
    const s = rendu([
      ["Fixed", [{ portee: "", texte: "f", sha: "1" }]],
      ["Removed", [{ portee: "", texte: "r", sha: "2" }]],
      ["Added", [{ portee: "", texte: "a", sha: "3" }]],
      ["Changed", [{ portee: "", texte: "c", sha: "4" }]],
    ]);
    const rang = (t) => s.indexOf(`### ${t}`);
    expect(rang("Changed")).toBeLessThan(rang("Added"));
    expect(rang("Added")).toBeLessThan(rang("Removed"));
    expect(rang("Removed")).toBeLessThan(rang("Fixed"));
  });

  it("🔴 préfixe une rupture par `**Breaking:** `", () => {
    const s = rendu([
      [
        "Added",
        [{ portee: "", texte: "ça casse", sha: "abc1234", rupture: true }],
      ],
    ]);
    expect(s).toMatch(/^- \*\*Breaking:\*\* ça casse \(abc1234\)$/m);
  });

  it("🔴 pour un sous-système : `**<portée> (breaking):** `", () => {
    const s = rendu([
      [
        "Changed",
        [{ portee: "http", texte: "x", sha: "abc1234", rupture: true }],
      ],
    ]);
    expect(s).toMatch(/^- \*\*http \(breaking\):\*\* x \(abc1234\)$/m);
  });

  it("🔴 remonte les ruptures EN TÊTE de leur catégorie", () => {
    const s = rendu([
      [
        "Added",
        [
          { portee: "a", texte: "banale", sha: "1", rupture: false },
          { portee: "z", texte: "cassante", sha: "2", rupture: true },
        ],
      ],
    ]);
    // « should be listed before other changes (per category) » — et ce, MÊME
    // quand le tri par portée les placerait dans l'autre ordre (a < z).
    expect(s.indexOf("cassante")).toBeLessThan(s.indexOf("banale"));
  });

  it("écrit la référence entre parenthèses, en FIN de ligne", () => {
    const s = rendu([["Fixed", [{ portee: "", texte: "x", sha: "deadbee" }]]]);
    expect(s).toMatch(/^- x \(deadbee\)$/m);
  });

  it("PIÈGE : sans référence connue, n'écrit pas de parenthèses VIDES", () => {
    const s = rendu([["Fixed", [{ portee: "", texte: "x", sha: "" }]]]);
    expect(s).toMatch(/^- x$/m);
    expect(s).not.toMatch(/\(\)/);
  });

  it("PIÈGE : une entrée tient sur UNE ligne — jamais de retour dans le texte rendu", () => {
    const s = rendu([
      ["Added", [{ portee: "http", texte: "une nouveauté", sha: "abc1234" }]],
    ]);
    const puces = s.split("\n").filter((l) => l.startsWith("- "));
    expect(puces).toHaveLength(1);
    expect(puces[0]).toBe("- **http:** une nouveauté (abc1234)");
  });

  it("n'écrit AUCUNE catégorie vide", () => {
    const s = rendu([["Added", []]]);
    expect(s).not.toMatch(/### /);
  });

  it("n'écrit jamais de section « Unreleased » — rejetée par la spec", () => {
    expect(
      rendu([["Added", [{ portee: "", texte: "x", sha: "1" }]]]),
    ).not.toMatch(/Unreleased/i);
  });

  it("un titre de catégorie n'est suivi QUE d'une liste non numérotée", () => {
    const s = rendu([["Added", [{ portee: "", texte: "x", sha: "1" }]]]);
    const lignes = s.split("\n");
    const i = lignes.indexOf("### Added");
    expect(lignes[i + 1]).toBe("");
    expect(lignes[i + 2].startsWith("- ")).toBe(true);
  });

  it("ne mute pas les tableaux qu'on lui passe", () => {
    const entrees = [
      { portee: "z", texte: "z", sha: "1" },
      { portee: "a", texte: "a", sha: "2" },
    ];
    rendu([["Added", entrees]]);
    expect(entrees[0].portee).toBe("z"); // le tri est fait sur une copie
  });
});

describe("fusionnerChangelog — antéchronologique, et jamais destructeur", () => {
  it("crée le fichier avec son en-tête quand il n'existe pas", () => {
    const r = fusionnerChangelog("", "## [10.0.0] — d\n", "10.0.0");
    expect(r.contenu).toMatch(/^# Changelog/);
    expect(r.contenu).toMatch(/## \[10\.0\.0\]/);
  });

  it("place la nouvelle version AVANT les anciennes", () => {
    const ancien = "# Changelog\n\nblabla\n\n## [9.0.0] — x\n\n- vieux\n";
    const r = fusionnerChangelog(ancien, "## [10.0.0] — y\n", "10.0.0");
    expect(r.contenu.indexOf("## [10.0.0]")).toBeLessThan(
      r.contenu.indexOf("## [9.0.0]"),
    );
  });

  it("🔴 CONSERVE le contenu des versions précédentes", () => {
    const ancien =
      "# Changelog\n\n## [9.0.0] — x\n\n- une entrée réécrite à la main\n";
    const r = fusionnerChangelog(ancien, "## [10.0.0] — y\n", "10.0.0");
    expect(r.contenu).toMatch(/une entrée réécrite à la main/);
  });

  it("REFUSE d'écraser une section déjà présente", () => {
    const ancien = "# Changelog\n\n## [10.0.0] — x\n\n- relu à la main\n";
    const r = fusionnerChangelog(ancien, "## [10.0.0] — y\n", "10.0.0");
    expect(r.erreur).toMatch(/déjà une section/);
    expect(r.contenu).toBeUndefined();
  });

  it("PIÈGE — les points de la version ne sont pas des jokers de regex", () => {
    // Sans échappement, « 10.0.0 » filtrerait aussi « 10X0Y0 » : on refuserait
    // d'écrire une section au motif d'une autre qui n'existe pas.
    const ancien = "# Changelog\n\n## [10X0Y0] — x\n";
    const r = fusionnerChangelog(ancien, "## [10.0.0] — y\n", "10.0.0");
    expect(r.erreur).toBeUndefined();
  });

  it("ne confond pas une version PRÉFIXE — 1.0.0 ne vaut pas 11.0.0", () => {
    const ancien = "# Changelog\n\n## [11.0.0] — x\n";
    expect(fusionnerChangelog(ancien, "s", "1.0.0").erreur).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("detecterSuspects — un secret publié est public pour toujours", () => {
  it.each([
    "paquet/.env",
    "paquet/.env.production",
    "paquet/.npmrc",
    "paquet/.netrc",
    "paquet/id_rsa",
    "paquet/id_ed25519",
    "paquet/dist/serveur.pem",
    "paquet/cert.p12",
    "paquet/tls/prod.key",
    "paquet/secrets.json",
    "paquet/secret.yaml",
    "paquet/.git/config",
  ])("signale %s", (f) => {
    expect(detecterSuspects([f])).toEqual([f]);
  });

  it.each([
    "paquet/dist/index.js",
    "paquet/docs/environment.md",
    "paquet/dist/keys.js",
    "paquet/dist/keyboard.js",
    "paquet/docs/secrets-guide.md",
    "paquet/dist/env.js",
    "paquet/README.md",
    "paquet/dist/.gitkeep",
  ])("PIÈGE — ne signale PAS %s", (f) => {
    // Une alerte sur un fichier légitime apprend à ignorer les alertes ; c'est
    // ainsi qu'on finit par ne plus voir la vraie.
    expect(detecterSuspects([f])).toEqual([]);
  });

  it("rend TOUS les suspects d'une liste mêlée", () => {
    const r = detecterSuspects([
      "p/dist/a.js",
      "p/.env",
      "p/dist/b.js",
      "p/id_rsa",
    ]);
    expect(r).toEqual(["p/.env", "p/id_rsa"]);
  });

  it("rend une liste vide sur un tarball sain", () => {
    expect(detecterSuspects(["p/dist/index.js", "p/package.json"])).toEqual([]);
  });
});

describe("detecterSuspectsImage — la même règle, sur une image publiée", () => {
  it.each([
    "app/nodefony/config/certificates/server/privkey.pem",
    "app/nodefony/config/certificates/server/cert.pem",
    "app/tls/serveur.key",
    "app/.env",
    "app/.env.local",
    "app/.env.production",
    "app/.npmrc",
    "root/.ssh/id_rsa",
    "etc/ssl/private/serveur.key",
    "etc/ssl/certs/glisse-ici.key",
    // 🔴 Les DEUX secrets les plus probables d'une application Nodefony, et le
    // contrôle les laissait passer tous les deux.
    //
    // Le trousseau JWT : une clé privée Ed25519, écrite par `JwtKeystore` sous
    // `var/keys/` dès que l'application n'est pas en production — donc à
    // l'étage de construction, qui n'a pas `NODE_ENV`. Son nom ne porte
    // AUCUNE des extensions surveillées.
    "app/var/keys/keyset.json",
    // Le jeton porteur du serveur MCP, que `nodefony ai:mcp` pose dans le
    // dossier de l'agent (`agentTargets.ts:268`). C'est un `.env` NU, et la
    // tolérance accordée au `.env` de l'application le couvrait — elle valait
    // pour N'IMPORTE QUEL dossier, à n'importe quelle profondeur.
    "app/.gemini/.env",
    "app/.vibe/.env",
    "app/.codex/.env",
  ])("refuse %s", (f) => {
    expect(detecterSuspectsImage([f])).toEqual([f]);
  });

  it.each([
    // Données de test d'une dépendance : ce n'est pas notre fuite, et le
    // signaler apprendrait à ignorer l'alerte.
    "app/node_modules/selfsigned/test/fixture.pem",
    "usr/local/lib/node_modules/npm/.npmrc",
    // La NOTICE : commitée, jamais chargée, aucune valeur. Le `.env` du
    // poste, lui, porte les secrets et est refusé ci-dessus.
    "app/.env.example",
    // Autorités de certification de l'image de base — publiques par nature.
    "etc/ssl/cert.pem",
    "etc/ssl1.1/cert.pem",
    "etc/ssl/certs/ca-cert-GLOBALTRUST.crt",
    "usr/share/ca-certificates/mozilla/Amazon_Root_CA_1.crt",
    // Pièges de nom déjà couverts par la règle des tarballs.
    "app/src/keyboard.js",
    "app/docs/environment.md",
  ])("PIÈGE — ne refuse PAS %s", (f) => {
    expect(detecterSuspectsImage([f])).toEqual([]);
  });

  it("rend l'inventaire RÉEL de l'image 10.0.0-alpha.4 fautive", () => {
    // Les cinq fichiers constatés dans l'image publiée le 2026-09-09, plus le
    // `.env` qui l'accompagnait — légitime à l'époque, refusé depuis l'ADR-0014
    // (le `.env` porte les valeurs du POSTE : il n'entre jamais dans une image).
    expect(
      detecterSuspectsImage([
        "app/index.js",
        "app/.env",
        "app/nodefony/config/certificates/ca/nodefony-root-ca.crt.pem",
        "app/nodefony/config/certificates/server/cert.pem",
        "app/nodefony/config/certificates/server/fullchain.pem",
        "app/nodefony/config/certificates/server/privkey.pem",
        "app/nodefony/config/certificates/server/publickey.pem",
      ]),
    ).toHaveLength(6);
  });
});

describe("verrouNonEstampille — le verrou suit l'estampille", () => {
  const paquets = [
    { nom: "nodefony", location: "src/nodefony" },
    { nom: "@nodefony/http", location: "src/packages/@nodefony/http" },
  ];
  const verrou = (a, b) => ({
    packages: {
      "": { name: "racine" },
      "src/nodefony": { version: a },
      "src/packages/@nodefony/http": { version: b },
    },
  });

  it("verrou régénéré → rien à redire", () => {
    expect(
      verrouNonEstampille(verrou("10.0.2", "10.0.2"), paquets, "10.0.2"),
    ).toEqual([]);
  });

  it("verrou resté sur la version d'avant (le cas de la 10.0.1) → chaque paquet nommé avec la version du verrou", () => {
    expect(
      verrouNonEstampille(verrou("10.0.0", "10.0.0"), paquets, "10.0.1"),
    ).toEqual(["nodefony@10.0.0", "@nodefony/http@10.0.0"]);
  });

  it("paquet ABSENT du verrou → signalé, jamais tenu pour aligné", () => {
    expect(
      verrouNonEstampille(
        { packages: { "src/nodefony": { version: "10.0.1" } } },
        paquets,
        "10.0.1",
      ),
    ).toEqual(["@nodefony/http@(absent du verrou)"]);
  });

  it("location écrite à la Windows → cherchée en `/`, comme le verrou l'écrit", () => {
    const win = [
      { nom: "@nodefony/http", location: "src\\packages\\@nodefony\\http" },
    ];
    expect(
      verrouNonEstampille(verrou("10.0.1", "10.0.1"), win, "10.0.1"),
    ).toEqual([]);
  });
});

describe("paquetsNonEstampilles — la garde du mode PUBLICATION", () => {
  const lot = (...versions) =>
    versions.map((v, i) => ({ nom: `p${i}`, pkg: { version: v } }));

  it("ne signale rien quand tout le lot porte la version du tag", () => {
    expect(paquetsNonEstampilles(lot("10.0.0", "10.0.0"), "10.0.0")).toEqual(
      [],
    );
  });

  it("nomme CHAQUE paquet en retard, avec la version qu'il porte", () => {
    expect(
      paquetsNonEstampilles(lot("10.0.0", "9.9.9", "10.0.1"), "10.0.0"),
    ).toEqual(["p1@9.9.9", "p2@10.0.1"]);
  });

  it("PIÈGE : une version ABSENTE est un écart, pas un passe-droit", () => {
    // Un `package.json` sans champ `version` publierait sous une version que
    // personne n'a choisie. Une comparaison naïve `!==` le voit ; un test de
    // vérité (`p.pkg.version && …`) le laisserait passer en silence.
    expect(paquetsNonEstampilles([{ nom: "p", pkg: {} }], "10.0.0")).toEqual([
      "p@(version absente)",
    ]);
  });

  it("PIÈGE : ne compare pas en semver — `10.0` n'est pas `10.0.0`", () => {
    // Le tag exige une chaîne EXACTE. Tolérer les équivalents sémantiques
    // publierait un lot dont les manifestes ne disent pas tous la même chose.
    expect(paquetsNonEstampilles(lot("10.0"), "10.0.0")).toEqual(["p0@10.0"]);
  });

  it("survit à un paquet dont le manifeste manque entièrement", () => {
    expect(paquetsNonEstampilles([{ nom: "p" }], "10.0.0")).toEqual([
      "p@(version absente)",
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("MAX_BUFFER_GIT — le plafond confronté au journal RÉEL", () => {
  // ═════════════════════════════════════════════════════════════════════════
  // Ce n'est pas une constante à relire : c'est une limite qui a déjà mordu.
  // `execSync` plafonne à 1 Mio et sort en `ENOBUFS` ; le journal complet de ce
  // dépôt en pèse plus de trois, et la release le lit ENTIER faute de tag `v*`
  // antérieur. Le défaut a été trouvé à la répétition — il attendait la
  // publication réelle, après quarante minutes d'épreuve.

  const journalComplet = () => {
    // `--first-parent` : un historique importé par fusion (#1258) apporte sa
    // propre racine ; celle du dépôt est au bout des premiers parents.
    const racine = execSync(
      "git rev-list --first-parent --max-parents=0 HEAD",
      { encoding: "utf8" },
    ).trim();
    return execSync(`git log ${racine}..HEAD --no-merges --format=%h%B`, {
      encoding: "utf8",
      maxBuffer: MAX_BUFFER_GIT,
    }).length;
  };

  it("dépasse le défaut de Node, qui est la cause du défaut vécu", () => {
    expect(MAX_BUFFER_GIT).toBeGreaterThan(1024 * 1024);
  });

  it("laisse au journal du dépôt une marge d'au moins 4×", () => {
    // Le journal grandit à chaque commit. Exiger une MARGE, et non le simple
    // fait de tenir aujourd'hui, laisse le temps de relever le plafond avant
    // qu'une publication ne tombe dessus.
    expect(journalComplet() * 4).toBeLessThan(MAX_BUFFER_GIT);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("phasesDeLaPasse — ce que la passe fait vraiment", () => {
  it("sans drapeau : répétition seule, aucune écriture", () => {
    expect(phasesDeLaPasse({})).toEqual({
      repetition: true,
      estampiller: false,
      changelog: false,
      empaqueter: false,
      publier: false,
    });
  });

  it("--write : estampille et écrit le changelog, ne publie pas", () => {
    const p = phasesDeLaPasse({ ecrire: true });
    expect(p.repetition).toBe(false);
    expect(p.estampiller).toBe(true);
    expect(p.changelog).toBe(true);
    expect(p.publier).toBe(false);
  });

  // PIÈGE — le défaut qui a rendu `--publish` INERTE : la passe sortait en
  // répétition dès que `--write` manquait, avec un code de sortie 0. Sur la
  // seule commande irréversible du dépôt, « rien n'a été publié » se lisait
  // exactement comme « tout est publié ».
  it("--publish SEUL publie — publier n'implique pas écrire", () => {
    const p = phasesDeLaPasse({ publier: true });
    expect(p.repetition).toBe(false);
    expect(p.publier).toBe(true);
    expect(p.empaqueter).toBe(true);
  });

  // Ce que la publication ne doit JAMAIS faire : ce qui part doit être
  // exactement ce qui a été commité et relu.
  it("--publish SEUL n'écrit RIEN — ni version, ni changelog", () => {
    const p = phasesDeLaPasse({ publier: true });
    expect(p.estampiller).toBe(false);
    expect(p.changelog).toBe(false);
  });

  // Le message de la répétition propose `--pack` seul : il doit empaqueter.
  it("--pack SEUL empaquette sans écrire ni publier", () => {
    const p = phasesDeLaPasse({ pack: true });
    expect(p.repetition).toBe(false);
    expect(p.empaqueter).toBe(true);
    expect(p.estampiller).toBe(false);
    expect(p.publier).toBe(false);
  });

  it("--write --publish : estampille ET publie", () => {
    const p = phasesDeLaPasse({ ecrire: true, publier: true });
    expect(p.estampiller).toBe(true);
    expect(p.publier).toBe(true);
    expect(p.empaqueter).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("pairs internes — la plage `*` installe le PASSÉ", () => {
  // PIÈGE — mesuré sur l'alpha.1 publiée : dans un dossier vide,
  // `npm i @nodefony/http@10.0.0-alpha.1` installait `nodefony@7.0.2` et
  // quatorze `*-bundle@7.0.2`, parce que `*` accepte tout et que npm prend
  // alors `latest`. Aucun test ne pouvait le voir : une app générée épingle le
  // cœur, ce qui contraint le pair, et l'épreuve d'installation vierge ne passe
  // que par là.
  it("aligne un pair interne en `*` sur ^version", () => {
    const brut = JSON.stringify(
      { name: "@nodefony/http", peerDependencies: { nodefony: "*" } },
      null,
      2,
    );
    const r = alignerReferencesInternes(brut, ["nodefony"], "10.0.0-alpha.2");
    expect(JSON.parse(r.contenu).peerDependencies.nodefony).toBe(
      "^10.0.0-alpha.2",
    );
    expect(r.alignees).toContain("nodefony@* → ^10.0.0-alpha.2");
  });

  // Une DÉPENDANCE réelle reste verrouillée par le lockstep : c'est ce qui a
  // évité l'`ETARGET` de la porte d'entrée.
  it("garde la version EXACTE pour une dependency interne", () => {
    const brut = JSON.stringify(
      { name: "create-nodefony", dependencies: { nodefony: "10.0.0" } },
      null,
      2,
    );
    const r = alignerReferencesInternes(brut, ["nodefony"], "10.0.0-alpha.2");
    expect(JSON.parse(r.contenu).dependencies.nodefony).toBe("10.0.0-alpha.2");
  });

  it("ne touche pas un pair EXTERNE en `*`", () => {
    const brut = JSON.stringify(
      { name: "@nodefony/http", peerDependencies: { zod: "*" } },
      null,
      2,
    );
    const r = alignerReferencesInternes(brut, ["nodefony"], "10.0.0-alpha.2");
    expect(JSON.parse(r.contenu).peerDependencies.zod).toBe("*");
    expect(r.alignees).toEqual([]);
  });

  it("est idempotent — un pair déjà en ^version ne bouge pas", () => {
    const brut = JSON.stringify(
      {
        name: "@nodefony/http",
        peerDependencies: { nodefony: "^10.0.0-alpha.2" },
      },
      null,
      2,
    );
    const r = alignerReferencesInternes(brut, ["nodefony"], "10.0.0-alpha.2");
    expect(r.alignees).toEqual([]);
    expect(r.contenu).toBe(brut);
  });
});

describe("pairsTropLarges — la garde qui REFUSE de republier le défaut", () => {
  it("nomme un pair interne resté en `*`", () => {
    const paquets = [
      { nom: "nodefony", pkg: {} },
      { nom: "@nodefony/http", pkg: { peerDependencies: { nodefony: "*" } } },
    ];
    expect(pairsTropLarges(paquets)).toEqual([
      "@nodefony/http → nodefony@* (peerDependencies)",
    ]);
  });

  it("laisse passer un pair EXTERNE en `*` — on ne possède pas sa cadence", () => {
    const paquets = [
      { nom: "@nodefony/http", pkg: { peerDependencies: { zod: "*" } } },
    ];
    expect(pairsTropLarges(paquets)).toEqual([]);
  });

  it("laisse passer un pair interne borné", () => {
    const paquets = [
      { nom: "nodefony", pkg: {} },
      {
        nom: "@nodefony/http",
        pkg: { peerDependencies: { nodefony: "^10.0.0-alpha.2" } },
      },
    ];
    expect(pairsTropLarges(paquets)).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("versionDeLaPageMan — un artefact GÉNÉRÉ qui embarque la version", () => {
  // PIÈGE — vécu : `man/nodefony.1` est générée puis COMMITÉE, et l'estampillage
  // ne la régénérait pas. Elle annonçait « nodefony 10.0.0 » alors que le lot
  // partait en 10.0.0-alpha.1 — et elle est PARTIE ainsi dans le tarball. Le
  // gate de fraîcheur du cœur était rouge sur les trois plateformes, sans
  // rapport apparent avec la release.
  it("lit la version, échappements roff compris", () => {
    const page =
      '.TH NODEFONY 1 "" "nodefony 10.0.0\\-alpha.1" "Nodefony Manual"\n.SH NAME\n';
    expect(versionDeLaPageMan(page)).toBe("10.0.0-alpha.1");
  });

  it("lit une version stable", () => {
    expect(
      versionDeLaPageMan(
        '.TH NODEFONY 1 "" "nodefony 10.0.0" "Nodefony Manual"',
      ),
    ).toBe("10.0.0");
  });

  // Rendre `null` plutôt que de deviner : une page dont on ne sait pas lire la
  // version ne doit pas se faire passer pour une page à jour.
  it("rend null sur une page qu'on ne sait pas lire", () => {
    expect(versionDeLaPageMan(".SH NAME\nnodefony\n")).toBeNull();
    expect(versionDeLaPageMan("")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// GATE DE DÉPÔT — les manifestes RÉELS, lus SUR LE DISQUE.
//
// Les blocs ci-dessus éprouvent le raisonnement ; celui-ci éprouve l'ÉTAT. Il y
// a vingt-six workspaces : un paquet neuf, ou un manifeste édité à la main,
// réintroduit `*` sans que personne le voie — et le défaut ne se manifeste
// qu'après publication, chez celui qui installe.
//
// 🔴 Les manifestes se lisent SUR LE DISQUE, jamais par `npm query .workspace`.
// Mesuré : `*` réintroduit dans `@nodefony/http/package.json`, prouvé par
// `git diff`, et `npm query` continuait de rendre `^10.0.0-alpha.1` — il rend
// l'arbre INSTALLÉ, pas les fichiers. Le gate passait au vert sur un dépôt
// saboté : il mesurait autre chose que ce qu'il annonçait.
describe("GATE dépôt — aucun pair interne non borné chez les publiables", () => {
  const RACINE = path.resolve(import.meta.dirname, "../..");
  const manifestes = readWorkspaceManifests(RACINE).map((w) => w.manifest);

  const publiables = manifestes
    .filter((m) => !m.private)
    .map((m) => ({ nom: m.name, pkg: m }));

  const DECIDES = [
    "@nodefony/ai",
    "@nodefony/devkit",
    "@nodefony/documentation",
    "@nodefony/drizzle",
    "@nodefony/framework",
    "@nodefony/frontend",
    "@nodefony/http",
    "@nodefony/media",
    "@nodefony/mongoose",
    "@nodefony/notification",
    "@nodefony/orm-core",
    "@nodefony/realtime",
    "@nodefony/redis",
    "@nodefony/security",
    "@nodefony/studio",
    "@nodefony/user",
    "create-nodefony",
    "nodefony",
  ];

  it("le dépôt publie EXACTEMENT les paquets décidés", () => {
    // La chaîne CALCULE ses publiables (tout workspace non `private`) ; cette
    // liste-ci est la DÉCISION, écrite exprès en face. Un module né sans
    // `private: true` partirait sur npm à la release suivante : c'est ici qu'il
    // se voit, et par son nom. Un compte nu ne disait ni lequel était entré, ni
    // qu'un échange (un sorti, un entré) laissait le total inchangé.
    // Un paquet qui naît ou qui sort de la surface publiée = une ligne ici, et
    // sa première publication se fait depuis le poste (`verdictPaquetsNeufs`).
    expect(publiables.map((p) => p.nom).sort()).toEqual(DECIDES);
  });

  // Les fichiers ne sont pas ce que la chaîne lit : `pack-all` et `release.mjs`
  // passent par l'arbre INSTALLÉ (`npm query`). Les deux doivent dire la même
  // chose, sinon le lot partirait amputé ou grossi sans un mot.
  // Délai explicite : `releasableWorkspaces` lance un VRAI `npm query` — 0,9 s
  // sous Linux, 13,6 s mesurées sous Windows (`npm.cmd` + arbre de 1 500
  // paquets), au-delà des 5 s par défaut de vitest — et 71 s sur la forge
  // Windows, en parallèle de dts-deps sur un runner chargé : 60 s ont rougi un
  // commit sain. Le délai borne une panne, il ne règle rien : un `npm query`
  // bloqué échoue toujours, en le nommant.
  it(
    "la porte de release emporte ces mêmes paquets",
    { timeout: 180_000 },
    () => {
      expect(
        releasableWorkspaces(RACINE)
          .map((w) => w.name)
          .sort(),
      ).toEqual(DECIDES);
    },
  );

  it("aucun pair interne en `*` — sinon npm sert `latest`, c'est-à-dire la 7.x", () => {
    expect(pairsTropLarges(publiables)).toEqual([]);
  });

  it("les pairs internes sont bornés sur la version du lot", () => {
    const version = publiables.find((p) => p.nom === "nodefony").pkg.version;
    const noms = new Set(publiables.map((p) => p.nom));
    const mauvais = [];
    for (const p of publiables) {
      for (const [dep, plage] of Object.entries(p.pkg.peerDependencies ?? {})) {
        if (noms.has(dep) && plage !== `^${version}`) {
          mauvais.push(`${p.nom} → ${dep}@${plage} (attendu ^${version})`);
        }
      }
    }
    expect(mauvais).toEqual([]);
  });

  it("la page de manuel PUBLIÉE annonce la version du cœur", () => {
    const coeur = publiables.find((p) => p.nom === "nodefony");
    const page = readFileSync(
      path.join(RACINE, "src/nodefony/man/nodefony.1"),
      "utf8",
    );
    expect(versionDeLaPageMan(page)).toBe(coeur.pkg.version);
  });
});

describe("dépréciation des paquets historiques", () => {
  const DEPOT = "https://github.com/nodefony/nodefony-core";
  const RACINE = path.resolve(import.meta.dirname, "../..");

  it("aucun paquet n'est à la fois déprécié et exclu — la table se contredirait", () => {
    const exclus = new Set(EXCLUS_DE_LA_DEPRECIATION.map((e) => e.nom));
    expect(PAQUETS_HISTORIQUES.filter((e) => exclus.has(e.nom))).toEqual([]);
  });

  it("PIÈGE — `nodefony` n'est JAMAIS dans la table : le déprécier déprécierait la 10", () => {
    expect(PAQUETS_HISTORIQUES.map((e) => e.nom)).not.toContain("nodefony");
    expect(PAQUETS_HISTORIQUES.map((e) => e.nom)).not.toContain(
      "nodefony-client",
    );
  });

  it("aucun doublon — npm deprecate écraserait le message précédent en silence", () => {
    const noms = PAQUETS_HISTORIQUES.map((e) => e.nom);
    expect(noms).toHaveLength(new Set(noms).size);
  });

  it("chaque message NOMME son successeur quand il y en a un", () => {
    for (const e of PAQUETS_HISTORIQUES.filter((x) => x.successeur)) {
      expect(messageDeDepreciation(e, DEPOT)).toContain(e.successeur);
    }
  });

  it("PIÈGE — un message ne promet JAMAIS `npm install` : le successeur peut n'exister qu'en préversion", () => {
    for (const e of PAQUETS_HISTORIQUES) {
      const m = messageDeDepreciation(e, DEPOT);
      expect(m).not.toMatch(/npm\s+(install|i)\b/);
      expect(m).toContain(DEPOT);
    }
  });

  it("une nature inconnue LÈVE plutôt que de rendre un message vague", () => {
    expect(() =>
      messageDeDepreciation({ nom: "x", nature: "inventée" }, DEPOT),
    ).toThrow(/nature inconnue/);
  });

  it("le plan de release et la table du code nomment les MÊMES paquets", () => {
    // Duplication rendue inévitable par la frontière doc/code : le plan doit
    // rester lisible seul (nature, motif), le script doit rester exécutable
    // seul. La règle du dépôt est alors de COMPARER les deux sorties — deux
    // copies divergent en silence, chacune passant ses propres relectures.
    const plan = readFileSync(
      path.join(RACINE, "docs/release/nodefony-10.md"),
      "utf8",
    );
    const section = plan.split("### 7.3ter")[1]?.split("\n### ")[0] ?? "";
    const dansLePlan = new Set(
      [...section.matchAll(/^\|\s*`([^`]+)`\s*\(/gm)].map((m) => m[1]),
    );
    const dansLeCode = new Set(PAQUETS_HISTORIQUES.map((e) => e.nom));
    expect([...dansLePlan].sort()).toEqual([...dansLeCode].sort());
  });
});

describe("branche de publication", () => {
  it("laisse passer un commit qui appartient à la branche", () => {
    expect(
      refusDePublicationHorsBranche({
        branche: "main",
        brancheTrouvee: true,
        contenue: true,
      }),
    ).toBeNull();
  });

  it("REFUSE un tag posé hors de la branche de publication", () => {
    const refus = refusDePublicationHorsBranche({
      branche: "main",
      brancheTrouvee: true,
      contenue: false,
    });
    expect(refus).toMatch(/n'appartient PAS à « main »/);
    // Le message doit NOMMER le geste : un refus qui laisse chercher se
    // contourne, et c'est exactement ainsi que la garde de préparation avait
    // été désarmée d'un `--branch dev`.
    expect(refus).toMatch(/Fusionner dans main/);
  });

  it("PIÈGE — une branche INTROUVABLE refuse, elle ne se désarme pas", () => {
    // Le cas de la forge : `actions/checkout` superficiel ne rapporte que le
    // tag. Rendre `null` ici laisserait publier n'importe quoi dès que la
    // référence manque — c'est-à-dire précisément là où l'on ne sait rien.
    const refus = refusDePublicationHorsBranche({
      branche: "main",
      brancheTrouvee: false,
      contenue: false,
    });
    expect(refus).toMatch(/introuvable/);
    expect(refus).toMatch(/fetch-depth: 0/);
  });
});

describe("avis de branche — ce que la RÉPÉTITION doit dire avant d'estampiller", () => {
  it("se tait quand le commit appartient déjà à la branche de publication", () => {
    expect(
      avisDeBranche({
        branche: "main",
        branchePublication: "main",
        brancheTrouvee: true,
        contenue: true,
      }),
    ).toBeNull();
  });

  it("AVERTIT depuis la branche de développement, et nomme le geste exact", () => {
    // Le cas vécu : la répétition depuis `dev` imprimait « ✓ gardes … branche
    // dev » et un rapport tout vert. La contrainte de branche ne se découvrait
    // qu'au `--publish`, c'est-à-dire après avoir estampillé quinze manifestes.
    const avis = avisDeBranche({
      branche: "dev",
      branchePublication: "main",
      brancheTrouvee: true,
      contenue: false,
      avance: 100,
    });
    expect(avis).toMatch(/n'appartient pas encore à « main »/);
    expect(avis).toMatch(/100 commits d'avance/);
    // Un avertissement qui laisse chercher se contourne : il DOIT porter la
    // commande, et dire que le tag se pose sur la branche de publication.
    expect(avis).toMatch(/--branch dev --write/);
    expect(avis).toMatch(/--promouvoir/);
    expect(avis).toMatch(/le tag doit être posé SUR main/);
  });

  it("reste un AVIS, jamais un refus — préparer hors de main est légitime", () => {
    // La distinction porte tout le correctif : `main` n'avance qu'aux
    // publications, donc préparer depuis `dev` est le cas NORMAL. Transformer
    // cet avis en garde casserait l'usage courant du dépôt.
    const avis = avisDeBranche({
      branche: "dev",
      branchePublication: "main",
      brancheTrouvee: true,
      contenue: false,
    });
    expect(avis).toMatch(/reste légitime/);
    expect(avis).toMatch(/--branch dev/);
  });

  it("PIÈGE — sur la branche de publication ELLE-MÊME, il se tait", () => {
    // L'appartenance se constate contre la référence DISTANTE, en retard tant
    // qu'on n'a pas poussé : au moment de l'estampillage on vient d'avancer
    // `main` en local, donc `contenue` est FAUX alors que tout est en ordre.
    // Sans ce cas, le script imprimait « HEAD « main » n'appartient PAS à
    // « main » (101 commits d'avance) » — absurde, et un avis absurde
    // décrédibilise les avis justes du même script.
    expect(
      avisDeBranche({
        branche: "main",
        branchePublication: "main",
        brancheTrouvee: true,
        contenue: false,
        avance: 101,
      }),
    ).toBeNull();
  });

  it("PIÈGE — sans la référence, il ne DEVINE pas : il renvoie au refus", () => {
    const avis = avisDeBranche({
      branche: "dev",
      branchePublication: "main",
      brancheTrouvee: false,
      contenue: false,
    });
    expect(avis).toMatch(/introuvable/);
    expect(avis).toMatch(/REFUSERA/);
    expect(avis).toMatch(/git fetch origin main/);
  });

  it("depuis release/x.y.x, il prescrit la PROMOTION d'ici — jamais « git checkout main » (revue #796, G4)", () => {
    // Suivre l'ancien conseil sautait la poussée de la branche de maintenance :
    // l'estampille n'atteignait pas origin/release/10.0.x.
    const avis = avisDeBranche({
      branche: "release/10.0.x",
      branchePublication: "main",
      brancheTrouvee: true,
      contenue: false,
      avance: 10,
    });
    expect(avis).not.toMatch(/checkout/);
    expect(avis).toMatch(/--branch release\/10\.0\.x --write/);
    expect(avis).toMatch(/pousse release\/10\.0\.x:main en avance rapide/);
  });

  it("sur un HEAD détaché, l'avis ne prétend pas connaître de branche", () => {
    const avis = avisDeBranche({
      branche: null,
      branchePublication: "main",
      brancheTrouvee: true,
      contenue: false,
    });
    expect(avis).toMatch(/\(HEAD détaché\)/);
    expect(avis).not.toMatch(/« null »/);
    expect(avis).toMatch(/git switch/);
  });
});

describe("lecture d'une vue npm — la forme change avec la question posée", () => {
  it("PIÈGE — `npm view <nom> versions --json` rend un TABLEAU DE CHAÎNES", () => {
    // Le défaut vécu sur la 10.0.0-alpha.5 : la lecture ne gardait que les
    // ENTRÉES OBJET, donc cette forme rendait `null`, et l'attente de
    // propagation concluait « aucun paquet servi » à chaque tour — 32 tours,
    // 302 s, la limite entière, pendant que les quinze étaient servis.
    const vue = lireVueNpm(JSON.stringify(["9.0.0", "10.0.0-alpha.5"]));
    expect(vue).not.toBeNull();
    expect(vue.versions).toContain("10.0.0-alpha.5");
    expect(paquetsNonServis("10.0.0-alpha.5", { nodefony: vue })).toEqual([]);
    expect(paquetsNonServis("10.0.0-alpha.6", { nodefony: vue })).toEqual([
      "nodefony",
    ]);
  });

  it("garde la forme OBJET, et le tableau d'objets qu'npm enveloppe", () => {
    const objet = lireVueNpm(
      JSON.stringify({ "dist-tags": { latest: "7.0.2" }, versions: ["7.0.2"] }),
    );
    expect(objet.latest).toBe("7.0.2");
    expect(objet.versions).toEqual(["7.0.2"]);
    const enveloppe = lireVueNpm(
      JSON.stringify([
        { "dist-tags": { latest: "1.0.0" }, versions: ["1.0.0"] },
      ]),
    );
    expect(enveloppe.latest).toBe("1.0.0");
  });
});

describe("verdict de la CI du commit — on ne publie pas sur un rouge", () => {
  const run = (nom, statut, conclusion = null, id = nom) => ({
    nom,
    statut,
    conclusion,
    id,
  });

  it("VERT quand tout est terminé et réussi", () => {
    const v = verdictCiDuCommit({
      runs: [
        run("nodefony-core", "completed", "success"),
        run("CodeQL", "completed", "success"),
      ],
      moiMeme: "release",
    });
    expect(v.verdict).toBe("vert");
  });

  it("ROUGE, en NOMMANT le workflow fautif et sa conclusion", () => {
    const v = verdictCiDuCommit({
      runs: [
        run("nodefony-core", "completed", "failure"),
        run("CodeQL", "completed", "success"),
      ],
      moiMeme: "release",
    });
    expect(v.verdict).toBe("rouge");
    expect(v.motif).toMatch(/nodefony-core — failure/);
    // Le motif doit dire POURQUOI c'est fatal ici et pas ailleurs.
    expect(v.motif).toMatch(/ne se reprend jamais/);
  });

  it("ATTENDRE tant qu'une exécution court — jamais un vert par impatience", () => {
    const v = verdictCiDuCommit({
      runs: [
        run("nodefony-core", "completed", "success"),
        run("Preuves e2e autonomes", "in_progress"),
      ],
      moiMeme: "release",
    });
    expect(v.verdict).toBe("attendre");
    expect(v.enCours.map((r) => r.nom)).toEqual(["Preuves e2e autonomes"]);
  });

  it("ne s'attend JAMAIS elle-même — sinon la garde se bloque sur son propre run", () => {
    const v = verdictCiDuCommit({
      runs: [
        run("Release (publication npm)", "in_progress", null, "42"),
        run("nodefony-core", "completed", "success"),
      ],
      moiMeme: "42",
    });
    expect(v.verdict).toBe("vert");
  });

  it("PIÈGE — zéro exécution ne vaut pas VERT : la garde ne se désarme pas", () => {
    // Une garde qui passe quand elle ne sait rien ne garde rien. Le cas arrive
    // si l'on tague un commit que la branche n'a jamais porté.
    const v = verdictCiDuCommit({ runs: [], moiMeme: "release" });
    expect(v.verdict).toBe("rouge");
    expect(v.motif).toMatch(/aucune exécution de CI/);
  });

  it("PIÈGE INVERSE — « rien vu » n'est pas « rien », tant que la patience dure", () => {
    // Une exécution met quelques secondes à devenir interrogeable par
    // `head_sha`. Le juge appelé dans cette fenêtre lit une liste vide sur un
    // commit dont les chaînes EXISTENT — et condamnait. Vécu sur la vitrine de
    // la 10.0.0-alpha.8 : commit poussé à 22:04:51, ses deux chaînes créées à
    // 22:04:54, refus à 22:05:10, et les deux ont fini VERTES.
    const v = verdictCiDuCommit({
      runs: [],
      moiMeme: "release",
      patienceEpuisee: false,
    });
    expect(v.verdict).toBe("attendre");
    expect(v.enCours).toEqual([]);
  });

  it("la patience est BORNÉE — passé le délai, une liste vide redevient rouge", () => {
    // Sans cette borne, un commit que la branche n'a jamais porté ferait
    // attendre jusqu'au délai d'abandon au lieu d'être nommé pour ce qu'il est.
    const v = verdictCiDuCommit({
      runs: [],
      moiMeme: "release",
      patienceEpuisee: true,
    });
    expect(v.verdict).toBe("rouge");
  });

  it("le DÉFAUT est la garde la plus sévère — un appelant muet obtient le rouge", () => {
    // Le paramètre est injecté ; s'il venait à être oublié par un appelant, le
    // défaut ne doit pas relâcher la garde. C'est la même asymétrie que partout
    // ici : ne jamais échouer du côté permissif.
    expect(verdictCiDuCommit({ runs: [], moiMeme: "x" }).verdict).toBe("rouge");
  });

  it("`cancelled` et `timed_out` sont ROUGES — ils ne disent pas que le code va bien", () => {
    for (const conclusion of ["cancelled", "timed_out"]) {
      const v = verdictCiDuCommit({
        runs: [run("nodefony-core", "completed", conclusion)],
        moiMeme: "release",
      });
      expect(v.verdict, conclusion).toBe("rouge");
    }
  });

  it("un `cancelled` DOUBLÉ par une exécution du même workflow qui a conclu ne compte plus", () => {
    // Vécu sur la vitrine de la 10.0.0-alpha.8 : le même commit poussé sur une
    // branche de répétition (CI annulée) puis sur `main` (CI verte).
    const v = verdictCiDuCommit({
      runs: [
        run("CI", "completed", "cancelled", "1"),
        run("CI", "completed", "success", "2"),
        run("Production", "completed", "success", "3"),
      ],
      moiMeme: "release",
    });
    expect(v.verdict).toBe("vert");
    expect(v.juges.map((r) => r.id)).toEqual(["2", "3"]);
  });

  it("un `cancelled` dont le jumeau TOURNE encore fait attendre, pas refuser", () => {
    // Vécu à la 10.0.0-beta.3 : le même commit poussé sur `dev` puis sur
    // `main`, le run de `dev` annulé pour libérer les machines macOS. La garde
    // jugeait pendant que celui de `main` tournait encore, et refusait sur le
    // `cancelled` — alors que le jumeau allait conclure vert.
    const v = verdictCiDuCommit({
      runs: [
        run("nodefony-core", "completed", "cancelled", "1"),
        run("nodefony-core", "in_progress", null, "2"),
      ],
      moiMeme: "release",
    });
    expect(v.verdict).toBe("attendre");
    expect(v.enCours.map((r) => r.id)).toEqual(["2"]);
  });

  it("un `cancelled` SEUL de son workflow reste rouge, même si d'autres workflows sont verts", () => {
    const v = verdictCiDuCommit({
      runs: [
        run("CI", "completed", "cancelled", "1"),
        run("Production", "completed", "success", "2"),
      ],
      moiMeme: "release",
    });
    expect(v.verdict).toBe("rouge");
    expect(v.motif).toMatch(/CI — cancelled/);
  });

  it("un `failure` n'est JAMAIS doublé — un rejeu vert ne l'efface pas", () => {
    const v = verdictCiDuCommit({
      runs: [
        run("CI", "completed", "failure", "1"),
        run("CI", "completed", "success", "2"),
      ],
      moiMeme: "release",
    });
    expect(v.verdict).toBe("rouge");
  });

  it("`skipped` et `neutral` sont VERTS — des filtres de chemin n'ont rien vu passer", () => {
    const v = verdictCiDuCommit({
      runs: [
        run("Code généré (3 systèmes)", "completed", "skipped"),
        run("nodefony-core", "completed", "neutral"),
      ],
      moiMeme: "release",
    });
    expect(v.verdict).toBe("vert");
  });

  it("les EXCLUSIONS ne bloquent pas, même rouges — et chacune porte son motif", () => {
    const v = verdictCiDuCommit({
      runs: [
        run("nodefony-core", "completed", "success"),
        run("Tenue dans la durée (soak RSS)", "completed", "failure"),
        run("Site — documentation et mesures", "in_progress"),
      ],
      moiMeme: "release",
    });
    expect(v.verdict).toBe("vert");
    // Une exclusion sans motif se recopie sans qu'on sache si elle tient encore.
    for (const e of WORKFLOWS_NON_BLOQUANTS) {
      expect(e.motif, e.nom).toBeTruthy();
    }
  });

  it("le banc de code généré BLOQUE — son interblocage a été levé, pas admis", () => {
    // Il a été exclu tant qu'il installait l'application générée DEPUIS le
    // registre : sur un commit d'estampillage, `^10.0.0-alpha.N` n'existe pas
    // encore, et l'exiger vert bloquait TOUTE publication. On avait fini par
    // lire son rouge comme une fatalité de calendrier — c'est exactement ainsi
    // qu'un gate cesse de garder quoi que ce soit.
    //
    // La dépendance au registre a été coupée (`check-scaffold-format.mjs` câble
    // ses variantes sur le checkout local), et le workflow constaté VERT sur le
    // commit d'estampille de la 10.0.0-alpha.8, alors absente de npm. Son rouge
    // redevient donc un vrai rouge : il parle du code généré, pas du calendrier.
    const v = verdictCiDuCommit({
      runs: [
        run("nodefony-core", "completed", "success"),
        run("Code généré (3 systèmes)", "completed", "failure"),
      ],
      moiMeme: "release",
    });
    expect(v.verdict).toBe("rouge");
  });

  it("un workflow NEUF bloque par défaut — la liste est d'EXCLUSIONS, pas d'inclusions", () => {
    // C'est ce qui distingue cette garde d'une liste « des workflows qui
    // comptent » : celle-là laisse passer en silence tout ce qu'on ajoute.
    const v = verdictCiDuCommit({
      runs: [
        run("nodefony-core", "completed", "success"),
        run("Un banc ajouté demain", "completed", "failure"),
      ],
      moiMeme: "release",
    });
    expect(v.verdict).toBe("rouge");
    expect(v.motif).toMatch(/Un banc ajouté demain/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Le dist-tag `latest` — la règle asymétrique, et ce qu'elle protège
// ═══════════════════════════════════════════════════════════════════════════
//
// npm pose `latest` à la PREMIÈRE publication d'un paquet, quel que soit
// `--tag`, et ne le déplace plus. Un paquet né en préversion sert donc sa toute
// première alpha à qui écrit `npm i <paquet>` sans nommer de canal. Constaté
// sur les quatorze paquets de la `10.0.0-alpha.2`.
//
// L'erreur SYMÉTRIQUE coûte infiniment plus cher : recaler un `latest` STABLE
// servirait une préversion à tout `npm i` de la terre, et aucune fenêtre de
// retrait ne rattrape des installations déjà parties.
const estPreversion = (v) => v.includes("-");

describe("lireDistTags", () => {
  it("🔴 PIÈGE — déplie l'enveloppe RÉELLE de `npm view <nom> dist-tags --json`", () => {
    // Forme recopiée du registre : un TABLEAU. `.latest` dessus vaut undefined,
    // et le constat d'après publication restait muet.
    const brut = JSON.stringify([
      {
        alpha: "10.0.0-alpha.9",
        latest: "10.0.0-beta.8",
        beta: "10.0.0-beta.8",
      },
    ]);
    expect(JSON.parse(brut).latest).toBeUndefined();
    expect(lireDistTags(brut)).toEqual({
      alpha: "10.0.0-alpha.9",
      latest: "10.0.0-beta.8",
      beta: "10.0.0-beta.8",
    });
  });

  it("lit aussi la forme nue, et rend null sur une sortie illisible", () => {
    expect(lireDistTags(JSON.stringify({ latest: "7.0.2" }))).toEqual({
      latest: "7.0.2",
    });
    expect(lireDistTags("npm ERR! E404")).toBeNull();
    expect(lireDistTags("")).toBeNull();
  });
});

describe("imageVersionFromInspect", () => {
  const config = (version) => ({
    architecture: "amd64",
    os: "linux",
    config: {
      Labels:
        version === undefined
          ? {}
          : { "org.opencontainers.image.version": version },
    },
  });

  it("lit la version d'un index multi-plateforme (table plateforme → configuration)", () => {
    expect(
      imageVersionFromInspect({
        "linux/amd64": config("10.0.0-beta.9"),
        "linux/arm64": config("10.0.0-beta.9"),
      }),
    ).toBe("10.0.0-beta.9");
  });

  it("lit la version d'une image seule", () => {
    expect(imageVersionFromInspect(config("10.0.0"))).toBe("10.0.0");
  });

  it("rend null quand aucune variante ne porte l'étiquette", () => {
    expect(imageVersionFromInspect({ "linux/amd64": config() })).toBeNull();
    expect(imageVersionFromInspect(null)).toBeNull();
  });

  it("refuse un index dont les variantes divergent, plutôt que trancher au hasard", () => {
    expect(() =>
      imageVersionFromInspect({
        "linux/amd64": config("10.0.0"),
        "linux/arm64": config("10.0.0-beta.9"),
      }),
    ).toThrow(/incohérent/);
  });

  it("à la stable, ses canaux de préversion lus dans le registre sont recalés sur elle", () => {
    const distTags = {
      latest: "10.0.0",
      beta: imageVersionFromInspect({ "linux/amd64": config("10.0.0-beta.9") }),
      alpha: imageVersionFromInspect({
        "linux/amd64": config("10.0.0-beta.9"),
      }),
    };
    expect(
      canauxEnArriere([{ nom: "nodefony/nodefony", distTags }], (a, b) =>
        semver.gt(a, b),
      ).map((c) => `${c.tag}→${c.vers}`),
    ).toEqual(["alpha→10.0.0", "beta→10.0.0"]);
  });
});

describe("versionDeReference", () => {
  const gt = (a, b) => semver.gt(a, b);

  it("au passage à la stable, prend la dernière préversion publiée, pas le latest historique", () => {
    // Vécu 10.0.0 : latest = 7.0.2 (publiée à la main), beta = 10.0.0-beta.9 (forge).
    expect(
      versionDeReference(
        { latest: "7.0.2", beta: "10.0.0-beta.9", alpha: "10.0.0-beta.9" },
        gt,
      ),
    ).toBe("10.0.0-beta.9");
  });

  it("prend latest quand c'est lui le plus récent", () => {
    expect(
      versionDeReference({ latest: "10.0.1", beta: "10.0.0-beta.9" }, gt),
    ).toBe("10.0.1");
  });

  it("rend null pour un paquet sans version", () => {
    expect(versionDeReference({}, gt)).toBeNull();
    expect(versionDeReference(null, gt)).toBeNull();
  });
});

describe("canauxEnArriere", () => {
  const plusRecente = (a, b) => semver.gt(a, b);

  it("🔴 recale `alpha` resté derrière `beta` — le cas réel du banc #785", () => {
    // `npx nodefony@alpha new` créait une app en alpha.9 pendant que la beta
    // était à la beta.8 : la précédence semver met beta.8 AU-DESSUS d'alpha.9.
    expect(
      canauxEnArriere(
        [
          {
            nom: "@nodefony/devkit",
            distTags: {
              alpha: "10.0.0-alpha.9",
              beta: "10.0.0-beta.8",
              latest: "10.0.0-beta.8",
            },
          },
        ],
        plusRecente,
      ),
    ).toEqual([
      {
        nom: "@nodefony/devkit",
        tag: "alpha",
        de: "10.0.0-alpha.9",
        vers: "10.0.0-beta.8",
        devant: "beta",
      },
    ]);
  });

  it("une étiquette hors des canaux et un `latest` stable plus VIEUX ne jouent pas", () => {
    // `nodefony` réel : `beta.0` hérité en 4.0.0-beta.0, `latest` en 7.0.2.
    // Seul `alpha` est en retard, et il se recale sur `beta`, pas sur `latest`.
    expect(
      canauxEnArriere(
        [
          {
            nom: "nodefony",
            distTags: {
              "beta.0": "4.0.0-beta.0",
              latest: "7.0.2",
              alpha: "10.0.0-alpha.9",
              beta: "10.0.0-beta.8",
            },
          },
        ],
        plusRecente,
      ),
    ).toEqual([
      {
        nom: "nodefony",
        tag: "alpha",
        de: "10.0.0-alpha.9",
        vers: "10.0.0-beta.8",
        devant: "beta",
      },
    ]);
  });

  it("la stable sortie, les préversions la rejoignent ; à jour, rien à faire", () => {
    expect(
      canauxEnArriere(
        [
          {
            nom: "a",
            distTags: {
              alpha: "10.0.0-alpha.9",
              beta: "10.0.0-beta.8",
              latest: "10.0.0",
            },
          },
          {
            nom: "b",
            distTags: { alpha: "10.1.0-alpha.1", beta: "10.0.0-beta.8" },
          },
          { nom: "c", distTags: null },
        ],
        plusRecente,
      ).map((r) => `${r.nom}:${r.tag}→${r.vers}`),
    ).toEqual(["a:alpha→10.0.0", "a:beta→10.0.0"]);
  });
});

describe("latestsRestesEnArriere", () => {
  it("recale un latest resté sur une préversion périmée", () => {
    expect(
      latestsRestesEnArriere(
        [
          {
            nom: "@nodefony/http",
            latest: "10.0.0-alpha.1",
            publiee: "10.0.0-alpha.2",
          },
        ],
        estPreversion,
      ),
    ).toEqual([
      { nom: "@nodefony/http", de: "10.0.0-alpha.1", vers: "10.0.0-alpha.2" },
    ]);
  });

  it("🔴 PIÈGE — un latest STABLE est INTOUCHABLE, même en retard", () => {
    // Le cas réel : `nodefony` porte `latest = 7.0.2` pendant que la 10 sort en
    // alpha. Une implémentation naïve — « latest ≠ version publiée, donc à
    // recaler » — servirait la préversion à tous les installeurs de la 7.
    expect(
      latestsRestesEnArriere(
        [{ nom: "nodefony", latest: "7.0.2", publiee: "10.0.0-alpha.2" }],
        estPreversion,
      ),
    ).toEqual([]);
  });

  it("ne propose rien quand latest est déjà à jour, ou inconnu", () => {
    expect(
      latestsRestesEnArriere(
        [
          { nom: "a", latest: "10.0.0-alpha.2", publiee: "10.0.0-alpha.2" },
          { nom: "b", latest: null, publiee: "10.0.0-alpha.2" },
        ],
        estPreversion,
      ),
    ).toEqual([]);
  });
});

describe("trierPourRecalage", () => {
  it("écarte le paquet dont la version visée est ABSENTE du registre", () => {
    // Le dépôt est estampillé en alpha.3 par `--write`, mais rien n'est publié :
    // `npm dist-tag add …@10.0.0-alpha.3 latest` échouerait sur un message de npm
    // qui ne nomme pas la cause. On le dit AVANT de toucher au registre.
    const { aRecaler, absentes } = trierPourRecalage(
      [
        {
          nom: "@nodefony/http",
          latest: "10.0.0-alpha.1",
          publiee: "10.0.0-alpha.3",
          versions: ["10.0.0-alpha.1", "10.0.0-alpha.2"],
        },
      ],
      estPreversion,
    );
    expect(aRecaler).toEqual([]);
    expect(absentes).toEqual([
      { nom: "@nodefony/http", vers: "10.0.0-alpha.3" },
    ]);
  });

  it("🔴 PIÈGE — la garde d'absence ne DÉSARME pas la règle du latest stable", () => {
    // Les deux règles se composent : une version bien présente au registre ne
    // rend pas pour autant un `latest` stable recalable.
    const { aRecaler, absentes } = trierPourRecalage(
      [
        {
          nom: "nodefony",
          latest: "7.0.2",
          publiee: "10.0.0-alpha.2",
          versions: ["7.0.2", "10.0.0-alpha.2"],
        },
      ],
      estPreversion,
    );
    expect(aRecaler).toEqual([]);
    expect(absentes).toEqual([]);
  });

  it("sans liste de versions, ne bloque rien — la garde ne s'invente pas un refus", () => {
    const { aRecaler, absentes } = trierPourRecalage(
      [
        {
          nom: "@nodefony/http",
          latest: "10.0.0-alpha.1",
          publiee: "10.0.0-alpha.2",
        },
      ],
      estPreversion,
    );
    expect(aRecaler).toHaveLength(1);
    expect(absentes).toEqual([]);
  });
});

describe("estRefusOtp — reconnaître un code expiré au milieu d'un lot", () => {
  it("🔴 les trois formes que npm emploie sont reconnues", () => {
    expect(estRefusOtp("npm error code EOTP")).toBe(true);
    expect(estRefusOtp("This operation requires a one-time password")).toBe(
      true,
    );
    expect(estRefusOtp("npm ERR! Invalid one-time password")).toBe(true);
  });

  it("🔴 un refus SANS rapport ne doit pas déclencher de nouvelle saisie", () => {
    // Redemander un code sur un 403 ou un 404 ferait taper l'opérateur pour
    // rien, puis échouerait pareil — en lui laissant croire au second facteur.
    expect(
      estRefusOtp("npm error 403 Forbidden - you do not have permission"),
    ).toBe(false);
    expect(estRefusOtp("npm error code E404 Not found")).toBe(false);
    expect(estRefusOtp("")).toBe(false);
    expect(estRefusOtp(null)).toBe(false);
  });
});

describe("validerOtp — six chiffres, ou l'on nomme la confusion", () => {
  it("un code d'application passe, blancs de bord compris", () => {
    expect(validerOtp("123456")).toEqual({ ok: true, code: "123456" });
    expect(validerOtp("  654321 ")).toEqual({ ok: true, code: "654321" });
  });

  it("🔴 le NOM d'une clé de sécurité est refusé, et la raison le NOMME", () => {
    // Le piège vécu : une clé ne produit AUCUN code — npm valide par le
    // navigateur —, mais on lui donne souvent un nom, parfois numérique. Envoyé
    // en `--otp`, il fait échouer npm sur un message qui ne parle ni de clé ni
    // d'application.
    const r = validerOtp("MacBook-2024");
    expect(r.ok).toBe(false);
    expect(r.raison).toMatch(/clé de sécurité/u);
  });

  it("un nombre de chiffres INATTENDU passe, mais prévient", () => {
    const r = validerOtp("12345678");
    expect(r.ok).toBe(true);
    expect(r.alerte).toMatch(/npm en attend 6/u);
  });

  it("une saisie vide est refusée — l'appelant en fait un choix explicite", () => {
    expect(validerOtp("").ok).toBe(false);
    expect(validerOtp("   ").ok).toBe(false);
    expect(validerOtp(null).ok).toBe(false);
  });
});

describe("planDeReprise — un lot interrompu se reprend à la MÊME version", () => {
  const ordre = ["nodefony", "@nodefony/http", "@nodefony/framework"];
  const locales = {
    nodefony: "sha512-A",
    "@nodefony/http": "sha512-B",
    "@nodefony/framework": "sha512-C",
  };

  it("rien en ligne : tout est à publier, dans l'ordre", () => {
    expect(planDeReprise(ordre, locales, {})).toEqual({
      aPublier: ordre,
      dejaEnLigne: [],
      divergents: [],
    });
  });

  it("lot coupé après le premier : on saute celui qui est en ligne À L'IDENTIQUE", () => {
    const plan = planDeReprise(ordre, locales, {
      nodefony: "sha512-A",
      "@nodefony/http": null,
    });
    expect(plan.dejaEnLigne).toEqual(["nodefony"]);
    expect(plan.aPublier).toEqual(["@nodefony/http", "@nodefony/framework"]);
    expect(plan.divergents).toEqual([]);
  });

  it("PIÈGE — même version, AUTRE contenu : divergent, jamais sauté", () => {
    // Le cas d'une version réellement brûlée : reprendre à côté publierait un
    // lot dont un paquet n'est pas celui qu'on a vérifié.
    const plan = planDeReprise(ordre, locales, { nodefony: "sha512-AUTRE" });
    expect(plan.divergents).toEqual(["nodefony"]);
    expect(plan.dejaEnLigne).toEqual([]);
  });

  it("PIÈGE — empreinte locale inconnue : divergent, on ne saute pas sur un doute", () => {
    const plan = planDeReprise(["x"], {}, { x: "sha512-A" });
    expect(plan.divergents).toEqual(["x"]);
  });

  it("tout déjà en ligne à l'identique : relancer ne publie rien", () => {
    const plan = planDeReprise(ordre, locales, { ...locales });
    expect(plan.aPublier).toEqual([]);
    expect(plan.dejaEnLigne).toEqual(ordre);
  });
});

// Vécu : `@nodefony/ai`, module neuf du lot. Le publieur de confiance ne se
// déclare que sur un paquet qui EXISTE ; lancé de la forge, le lot serait parti
// dans l'ordre et aurait cassé sur lui, ceux d'avant déjà en ligne.
describe("verdictPublieurDeConfiance — un paquet né du poste se signale AVANT le tag", () => {
  const FORGE = "GitHub Actions <npm-oidc-no-reply@github.com>";

  it("rien à dire quand la forge a publié chaque paquet du canal", () => {
    expect(
      verdictPublieurDeConfiance([
        { nom: "nodefony", auteur: FORGE },
        { nom: "@nodefony/http", auteur: FORGE },
      ]),
    ).toBeNull();
  });

  it("🔴 nomme le paquet dont la dernière version vient du poste — le cas de @nodefony/ai", () => {
    const v = verdictPublieurDeConfiance([
      { nom: "nodefony", auteur: FORGE },
      { nom: "@nodefony/ai", auteur: "ccamensuli <ccamensuli@gmail.com>" },
    ]);
    expect(v?.fatal).toBe(false);
    expect(v?.message).toContain("@nodefony/ai");
    expect(v?.message).not.toContain("• nodefony —");
    expect(v?.message).toContain("Trusted Publisher");
  });

  // Vécu (#985) : déclaré le 29 nov. sur `@nodefony/notification`, « Pending
  // validation » jusqu'au 1er déc. — la 10.1.0 est prévue fin décembre. npm
  // fait EXPIRER une déclaration que la forge n'a pas validée sous 2 jours ;
  // l'expirée ne se modifie plus. La déclarer « à l'avance » ne sert à rien.
  it("🔴 dit qu'une déclaration non validée expire sous 2 jours — la poser juste avant le tag", () => {
    const v = verdictPublieurDeConfiance([
      { nom: "@nodefony/notification", auteur: "mainteneur <m@example.org>" },
    ]);
    expect(v?.message).toContain("2 jours");
    expect(v?.message).toContain("expirée");
    expect(v?.message).toContain("npm trust list");
  });

  it("un paquet sans version sur le canal n'est pas un suspect", () => {
    expect(
      verdictPublieurDeConfiance([{ nom: "@nodefony/neuf", auteur: null }]),
    ).toBeNull();
  });
});

describe("verdictVersionsOccupees — une reprise passe la répétition", () => {
  it("rien à dire quand la version est libre partout", () => {
    expect(
      verdictVersionsOccupees([], { publier: false, total: 16 }),
    ).toBeNull();
  });

  it("🔴 un lot PARTIELLEMENT en ligne n'arrête pas la répétition — c'est une reprise", () => {
    // Vécu (10.0.0-beta.4) : trois paquets en ligne, le quatrième refusé ; la
    // répétition du job relancé refusait les trois, et la forge ne pouvait plus
    // reprendre. Le plan de reprise, lui, compare les empreintes plus loin.
    const v = verdictVersionsOccupees(
      ["nodefony@10.0.0-beta.4", "@nodefony/http@10.0.0-beta.4"],
      { publier: false, total: 16 },
    );
    expect(v?.fatal).toBe(false);
    expect(v?.message).toContain("reprise");
    expect(v?.message).toContain("nodefony@10.0.0-beta.4");
  });

  it("un lot ENTIÈREMENT en ligne est refusé en répétition — version suivante", () => {
    const deja = ["a@1.0.0", "b@1.0.0"];
    const v = verdictVersionsOccupees(deja, { publier: false, total: 2 });
    expect(v?.fatal).toBe(true);
    expect(v?.message).toContain("version suivante");
  });

  it("en publication, une version occupée n'est jamais fatale ici — le plan de reprise juge", () => {
    const v = verdictVersionsOccupees(["a@1.0.0", "b@1.0.0"], {
      publier: true,
      total: 2,
    });
    expect(v?.fatal).toBe(false);
  });
});

describe("verdictPaquetsNeufs — un paquet ne NAÎT pas de la forge", () => {
  it("rien à dire quand tous les paquets existent", () => {
    expect(
      verdictPaquetsNeufs([], { forge: true, publier: true, canal: "beta" }),
    ).toBeNull();
  });

  it("🔴 sur la forge, un paquet jamais publié REFUSE tout — même en répétition", () => {
    for (const publier of [true, false]) {
      const v = verdictPaquetsNeufs(["@nodefony/ai"], {
        forge: true,
        publier,
        canal: "beta",
      });
      expect(v?.fatal).toBe(true);
      expect(v?.message).toContain("@nodefony/ai");
      // Le geste à faire est donné, avec le canal : sans `--tag`, une
      // préversion partirait sous `latest`.
      expect(v?.message).toContain("--tag beta");
      expect(v?.message).toContain("Trusted Publisher");
    }
  });

  it("depuis le poste, une publication les fait naître : rappel, jamais refus", () => {
    const v = verdictPaquetsNeufs(["@nodefony/ai"], {
      forge: false,
      publier: true,
      canal: "beta",
    });
    expect(v?.fatal).toBe(false);
    expect(v?.message).toContain("naîtront");
    expect(v?.message).toContain("Trusted Publisher");
  });

  it("depuis le poste, une répétition prévient que la forge refusera", () => {
    const v = verdictPaquetsNeufs(["@nodefony/a", "@nodefony/b"], {
      forge: false,
      publier: false,
      canal: "beta",
    });
    expect(v?.fatal).toBe(false);
    expect(v?.message).toContain("la forge ne pourra pas");
    expect(v?.message).toMatch(/@nodefony\/a[\s\S]*@nodefony\/b/u);
  });
});

describe("paquetsNonServis — ce que le registre ne sert pas ENCORE", () => {
  it("un paquet dont la version est là n'est pas attendu", () => {
    expect(
      paquetsNonServis("10.0.0-alpha.4", {
        nodefony: { versions: ["10.0.0-alpha.3", "10.0.0-alpha.4"] },
      }),
    ).toEqual([]);
  });

  it("🔴 un paquet ENCORE INTROUVABLE est attendu — c'est le cas vécu", () => {
    // `npm view` ne rend rien tant que le registre n'a pas propagé : le lecteur
    // rend `null`, et ce null ne doit surtout pas passer pour « servi ».
    expect(
      paquetsNonServis("10.0.0-alpha.4", {
        nodefony: null,
        "@nodefony/http": { versions: ["10.0.0-alpha.4"] },
      }),
    ).toEqual(["nodefony"]);
  });

  it("🔴 un paquet CONNU mais sans la version visée est attendu", () => {
    // La propagation est indépendante par paquet : le document existe déjà,
    // la version n'y est pas encore.
    expect(
      paquetsNonServis("10.0.0-alpha.4", {
        "@nodefony/drizzle": { versions: ["10.0.0-alpha.3"] },
      }),
    ).toEqual(["@nodefony/drizzle"]);
  });

  it("l'ordre reçu est conservé, et un lot vide n'attend rien", () => {
    expect(
      paquetsNonServis("1.0.0", {
        a: null,
        b: { versions: ["1.0.0"] },
        c: null,
      }),
    ).toEqual(["a", "c"]);
    expect(paquetsNonServis("1.0.0", {})).toEqual([]);
    expect(paquetsNonServis("1.0.0", null)).toEqual([]);
  });
});

describe("lireVueNpm", () => {
  it("🔴 PIÈGE — npm ENVELOPPE sa réponse dans un tableau", () => {
    // Le faux vert vécu : lire `doc["dist-tags"]` sur cette forme rend
    // `undefined`, et le mode a annoncé « rien à recaler » sur quatorze paquets
    // qui l'étaient tous. C'est la forme RÉELLE d'un `npm view @nodefony/http
    // dist-tags versions --json`, recopiée telle quelle.
    expect(
      lireVueNpm(
        JSON.stringify([
          {
            "dist-tags": { alpha: "10.0.0-alpha.2", latest: "10.0.0-alpha.1" },
            versions: ["10.0.0-alpha.1", "10.0.0-alpha.2"],
          },
        ]),
      ),
    ).toEqual({
      latest: "10.0.0-alpha.1",
      distTags: { alpha: "10.0.0-alpha.2", latest: "10.0.0-alpha.1" },
      versions: ["10.0.0-alpha.1", "10.0.0-alpha.2"],
    });
  });

  it("lit aussi la forme NUE, quand npm n'enveloppe pas", () => {
    expect(
      lireVueNpm(
        JSON.stringify({
          "dist-tags": { latest: "7.0.2" },
          versions: ["7.0.2"],
        }),
      ),
    ).toEqual({
      latest: "7.0.2",
      distTags: { latest: "7.0.2" },
      versions: ["7.0.2"],
    });
  });

  it("une version UNIQUE arrive en chaîne, pas en tableau", () => {
    expect(
      lireVueNpm(
        JSON.stringify({ "dist-tags": { latest: "1.0.0" }, versions: "1.0.0" }),
      ).versions,
    ).toEqual(["1.0.0"]);
  });

  it("une sortie illisible ou vide rend null — jamais un état inventé", () => {
    // Rendre un objet aux champs nuls ferait passer le paquet pour « à jour ».
    // `null` force l'appelant à le NOMMER comme illisible.
    expect(lireVueNpm("")).toBeNull();
    expect(lireVueNpm("pas du json")).toBeNull();
    expect(lireVueNpm("[]")).toBeNull();
  });
});

describe("referenceDeCompat", () => {
  // Forme RÉELLE d'un `npm view nodefony dist-tags time --json` : enveloppée,
  // et `latest` sur l'ancien framework JS — le canal se lit, il ne se suppose pas.
  const reel = JSON.stringify([
    {
      "dist-tags": {
        "beta.0": "4.0.0-beta.0",
        latest: "7.0.2",
        alpha: "10.0.0-alpha.9",
        beta: "10.0.0-beta.5",
      },
      time: {
        "4.0.0-beta.0": "2019-01-01T00:00:00.000Z",
        "7.0.2": "2025-01-03T14:38:54.407Z",
        "10.0.0-alpha.9": "2026-09-25T01:14:01.047Z",
        "10.0.0-beta.5": "2026-10-25T12:48:30.954Z",
      },
    },
  ]);

  it("une pré-version se compare à ce que sert SON canal", () => {
    expect(referenceDeCompat(reel, "10.0.0-beta.6")).toEqual({
      canal: "beta",
      version: "10.0.0-beta.5",
    });
    expect(referenceDeCompat(reel, "10.0.0-alpha.10")).toEqual({
      canal: "alpha",
      version: "10.0.0-alpha.9",
    });
  });

  it("🔴 la première stable d'une majeure ne se compare PAS à `latest` d'une autre majeure", () => {
    // `latest` = 7.0.2 : sans la garde de majeure, la 10.0.0 chercherait
    // `@nodefony/realtime@7.0.2`, qui n'existe pas — et bloquerait la release.
    expect(referenceDeCompat(reel, "10.0.0")).toEqual({
      canal: "beta",
      version: "10.0.0-beta.5",
    });
  });

  it("départage par la date de publication, jamais par la précédence des pré-versions", () => {
    const rcPlusAncienne = JSON.stringify({
      "dist-tags": {
        latest: "7.0.2",
        rc: "10.0.0-rc.1",
        beta: "10.0.0-beta.9",
      },
      time: {
        "10.0.0-rc.1": "2026-11-01T00:00:00.000Z",
        "10.0.0-beta.9": "2026-11-05T00:00:00.000Z",
      },
    });
    expect(referenceDeCompat(rcPlusAncienne, "10.0.0")).toEqual({
      canal: "beta",
      version: "10.0.0-beta.9",
    });
  });

  it("aucune version de la majeure en ligne, ou sortie illisible : null — jamais une version inventée", () => {
    expect(referenceDeCompat(reel, "11.0.0-alpha.0")).toBeNull();
    expect(referenceDeCompat("", "10.0.0-beta.6")).toBeNull();
    expect(referenceDeCompat("[]", "10.0.0-beta.6")).toBeNull();
    expect(referenceDeCompat(reel, "10.0")).toBeNull();
  });
});

describe("verdictCompat", () => {
  it("vert : passe", () => {
    expect(verdictCompat("10.0.0-beta.5", true).code).toBe(0);
    expect(verdictCompat("10.0.0", true).code).toBe(0);
  });

  it("rupture face à une PRÉ-VERSION : acceptée, mais annoncée pour le changelog", () => {
    const v = verdictCompat("10.0.0-beta.5", false);
    expect(v.code).toBe(0);
    expect(v.message).toMatch(/RUPTURE/);
    expect(v.message).toMatch(/changelog/);
  });

  it("🔴 rupture face à une version STABLE : bloque", () => {
    const v = verdictCompat("10.0.0", false);
    expect(v.code).toBe(1);
    expect(v.message).toMatch(/STABLE/);
  });
});

describe("canalDeVersion", () => {
  it("une pré-version sert son identifiant, une stable sert latest", () => {
    expect(canalDeVersion("10.0.0-beta.5")).toBe("beta");
    expect(canalDeVersion("10.0.0-alpha.9")).toBe("alpha");
    expect(canalDeVersion("10.0.0-rc")).toBe("rc");
    expect(canalDeVersion("10.0.0")).toBe("latest");
  });

  it("une version invalide rend null", () => {
    expect(canalDeVersion("10.0")).toBeNull();
  });

  it("🔴 rend le MÊME canal que la règle du cœur (`npmChannelOf`) — deux copies, une frontière de paquet", () => {
    for (const v of [
      "10.0.0-beta.8",
      "10.0.0-alpha.12",
      "10.0.0-rc",
      "10.0.0-rc.1+build.7",
      "10.1.0",
      "10.0",
      "v10.0.0",
    ])
      expect(canalDeVersion(v), v).toBe(npmChannelOf(v));
  });
});

describe("depreciationsAFaire", () => {
  const attendu = "Nodefony 10 : ce paquet devient @nodefony/http";

  it("écarte ce qui porte DÉJÀ le bon message — c'est ce qui rend le mode rejouable", () => {
    // Sans ce filtre, la répétition rejoue sa liste à l'aveugle et ne peut
    // jamais dire « plus rien à faire » : l'opérateur qui la relance six mois
    // plus tard ne sait pas s'il regarde du travail ou un souvenir.
    expect(
      depreciationsAFaire([
        { nom: "@nodefony/http-bundle", message: attendu, attendu },
      ]),
    ).toEqual([]);
  });

  it("nomme le paquet jamais déprécié", () => {
    expect(
      depreciationsAFaire([
        { nom: "@nodefony/http-bundle", message: null, attendu },
      ]),
    ).toEqual([{ nom: "@nodefony/http-bundle", motif: "jamais dépréciée" }]);
  });

  it("🔴 PIÈGE — un message PÉRIMÉ n'est pas une dépréciation en place", () => {
    // Le cas qu'une simple présence/absence rate : le paquet EST déprécié, mais
    // vers un successeur qui a été renommé depuis. L'utilisateur est envoyé
    // vers un paquet qui n'existe pas, et rien ne le signale.
    expect(
      depreciationsAFaire([
        {
          nom: "@nodefony/http-bundle",
          message: "Nodefony 9 : voir @nodefony/http-old",
          attendu,
        },
      ]),
    ).toEqual([{ nom: "@nodefony/http-bundle", motif: "message PÉRIMÉ" }]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("perimetrePublie — ce qui atteint un installeur", () => {
  const publie = perimetrePublie([
    {
      location: "src/packages/@nodefony/http",
      pkg: { files: ["dist", "docs"] },
    },
    { location: "src\\nodefony", pkg: { files: ["dist", "templates"] } },
  ]);

  it("garde les sources compilées, `files`, et ce que npm emporte d'office", () => {
    for (const f of [
      "src/packages/@nodefony/http/nodefony/service/http-kernel.ts",
      "src/packages/@nodefony/http/index.ts",
      "src/packages/@nodefony/http/docs/index.md",
      "src/packages/@nodefony/http/package.json",
      "src/packages/@nodefony/http/README.md",
      "src/nodefony/templates/app/env.ts.eta",
    ]) {
      expect(publie(f), f).toBe(true);
    }
  });

  it("écarte tests, réglages de build, notes d'agent et tout ce qui est hors paquet", () => {
    for (const f of [
      ".claude/skills/nodefony-session/scripts/session-resume.mjs",
      "scripts/release/release-core.mjs",
      "package.json",
      "src/packages/@nodefony/http/tests/integration/memory.test.ts",
      "src/packages/@nodefony/http/nodefony/src/x.test.ts",
      "src/packages/@nodefony/http/rolldown.config.ts",
      "src/packages/@nodefony/http/tsconfig.declarations.json",
      "src/packages/@nodefony/http/MEMORY.md",
      "src/packages/@nodefony/http-bundle/index.ts",
    ]) {
      expect(publie(f), f).toBe(false);
    }
  });
});

describe("analyserCommits — périmètre publié (#275)", () => {
  const publie = perimetrePublie([
    { location: "src/packages/@nodefony/http", pkg: { files: ["dist"] } },
  ]);

  it("🔴 ÉCARTE un feat qui ne touche que l'outillage du dépôt, et le COMPTE", () => {
    const { groupes, ecartes } = analyserCommits(
      [
        {
          sha: "a1",
          message: "feat(pilotage): reprise de session",
          fichiers: [
            ".claude/skills/nodefony-session/scripts/session-resume.mjs",
          ],
        },
      ],
      { publie },
    );
    expect(groupes.size).toBe(0);
    expect(ecartes).toBe(1);
  });

  it("GARDE un commit mixte : un seul fichier publié suffit", () => {
    const { groupes, ecartes } = analyserCommits(
      [
        {
          sha: "b2",
          message: "fix(http): en-tête perdu",
          fichiers: [
            ".claude/skills/x/SKILL.md",
            "src/packages/@nodefony/http/nodefony/service/http-kernel.ts",
            "scripts/release/release.mjs",
          ],
        },
      ],
      { publie },
    );
    expect(ecartes).toBe(0);
    expect(groupes.get("Fixed")).toEqual([
      { portee: "http", texte: "en-tête perdu", sha: "b2", rupture: false },
    ]);
  });

  it("GARDE dans le doute : sans liste de fichiers, ou sans prédicat", () => {
    const sansFichiers = analyserCommits([{ sha: "c3", message: "feat: x" }], {
      publie,
    });
    const sansPredicat = analyserCommits([
      { sha: "d4", message: "feat: y", fichiers: [".claude/a.md"] },
    ]);
    expect(sansFichiers.ecartes).toBe(0);
    expect(sansPredicat.ecartes).toBe(0);
  });
});

describe("detecterContenuSuspect — ce que le CONTENU publié ne doit pas porter", () => {
  const RACINES = ["/Users/build/nodefony-core", "/Users/build"];

  it("refuse une carte de sources, même sans lire son contenu", () => {
    expect(detecterContenuSuspect("p/dist/index.js.map", null)).toEqual([
      "carte de sources publiée",
    ]);
  });

  it.each([
    "//# sourceMappingURL=index.js.map",
    "//@ sourceMappingURL=data:application/json;base64,e30=",
    "/*# sourceMappingURL=style.css.map */",
  ])("refuse la référence « %s »", (ligne) => {
    expect(
      detecterContenuSuspect("p/dist/a.js", `export {};\n${ligne}\n`),
    ).toContain("référence sourceMappingURL");
  });

  it("refuse un chemin absolu de la machine de build", () => {
    const m = detecterContenuSuspect(
      "p/dist/a.js",
      'const f = "/Users/build/nodefony-core/src/a.ts";',
      RACINES,
    );
    expect(m).toContain("chemin de build « /Users/build/nodefony-core »");
  });

  it.each([
    ["contrôle bidi U+202E", "a‮b"],
    ["isolat bidi U+2066", "a⁦b"],
    ["espace sans chasse U+200B", "a​b"],
    ["balise Unicode U+E0041", "a\u{E0041}b"],
    ["BOM au milieu U+FEFF", "a﻿b"],
  ])("refuse dans un .md : %s", (_, texte) => {
    expect(detecterContenuSuspect("p/AGENTS.md", texte)[0]).toMatch(
      /caractère invisible/,
    );
    expect(
      detecterContenuSuspect("p/templates/app/AGENTS.md.tpl", texte)[0],
    ).toMatch(/caractère invisible/);
  });

  it("tolère ce qui compose un emoji, et le BOM de tête", () => {
    expect(detecterContenuSuspect("p/docs/a.md", "## 🧑‍⚖️ Titre")).toEqual([]);
    expect(detecterContenuSuspect("p/docs/a.md", "﻿# Titre")).toEqual([]);
  });

  it("n'inspecte pas l'invisible dans le JS (bibliothèques embarquées)", () => {
    expect(detecterContenuSuspect("p/dist/katex.js", 'x="‪"')).toEqual([]);
  });

  it("contrôle positif : un fichier ordinaire passe", () => {
    expect(
      detecterContenuSuspect("p/dist/a.js", "export const a = 1;\n", RACINES),
    ).toEqual([]);
  });

  it("les extensions inspectées couvrent le code, la doc et les gabarits", () => {
    for (const f of ["a.js", "a.mjs", "a.d.ts", "a.md", "x.ts.tpl", "a.json"])
      expect(EXTENSIONS_INSPECTEES.test(f), f).toBe(true);
    for (const f of ["a.png", "a.woff2", "a.node"])
      expect(EXTENSIONS_INSPECTEES.test(f), f).toBe(false);
  });
});

describe("promotion — un seul push, jamais deux fois le même commit", () => {
  it("depuis une branche longue, pousse AUSSI cette branche — sinon l'estampille n'atteint jamais origin", () => {
    // En travail par PR, aucune poussée ordinaire n'atteint plus une branche
    // longue : la 10.0.2 serait partie d'une origin/release/10.0.x en 10.0.0.
    expect(
      planDePromotion({
        branche: "release/10.0.x",
        branchePublication: "main",
      }),
    ).toEqual({ refspecs: ["release/10.0.x:main", "release/10.0.x"] });
    expect(
      planDePromotion({ branche: "dev", branchePublication: "main" }),
    ).toEqual({ refspecs: ["dev:main", "dev"] });
  });

  it("refuse d'estampiller ou de promouvoir DEPUIS main — aucune CI ne s'y déclenche", () => {
    const refus = refusDepuisPublication({
      branche: "main",
      branchePublication: "main",
    });
    expect(refus).toMatch(/aucune CI/u);
    expect(refus).toMatch(/--branch/u);
    for (const branche of ["dev", "release/10.0.x", null])
      expect(
        refusDepuisPublication({ branche, branchePublication: "main" }),
      ).toBeNull();
  });

  it("depuis la branche de publication, la pousse telle quelle", () => {
    expect(
      planDePromotion({ branche: "main", branchePublication: "main" }),
    ).toEqual({ refspecs: ["main"] });
  });

  it("release.mjs ne pousse qu'UNE fois — deux push rejoueraient la CI sur le même sha", () => {
    // Deux `push` (dev, puis dev:main) faisaient tourner toute la CI deux fois
    // sur le même sha. Le compte se lit dans la source : c'est le geste, pas le
    // plan, qui coûte.
    const source = readFileSync(
      path.join(import.meta.dirname, "release.mjs"),
      "utf8",
    );
    const pushes = source.match(/git\(\s*"push"/g) ?? [];
    expect(pushes).toHaveLength(1);
  });
});

describe("refusDeMaintenance — une release/x.y.x vivante (D9, #796)", () => {
  const m = (extra) => ({
    nom: "release/10.0.x",
    fusionnee: true,
    nonPublies: 0,
    ...extra,
  });

  it("refuse de publier depuis dev tant qu'un correctif publiable attend sur release/x.y.x", () => {
    const refus = refusDeMaintenance({
      branche: "dev",
      maintenance: [m({ nonPublies: 3, fusionnee: false })],
    });
    expect(refus).toContain("release/10.0.x porte 3 commit(s) publiable(s)");
    expect(refus).toContain("D9");
  });

  it("refuse une fusion arrière oubliée, avec le geste", () => {
    const refus = refusDeMaintenance({
      branche: "dev",
      maintenance: [m({ fusionnee: false })],
    });
    expect(refus).toContain("fusion arrière due");
    expect(refus).toContain("commit de FUSION");
  });

  it("laisse passer une maintenance publiée et fusionnée, ou absente", () => {
    expect(
      refusDeMaintenance({ branche: "dev", maintenance: [m()] }),
    ).toBeNull();
    expect(refusDeMaintenance({ branche: "dev", maintenance: [] })).toBeNull();
  });

  it("ne s'applique pas à une publication depuis la maintenance elle-même", () => {
    expect(
      refusDeMaintenance({
        branche: "release/10.0.x",
        maintenance: [m({ nonPublies: 2, fusionnee: false })],
      }),
    ).toBeNull();
  });

  it("se tait sur un HEAD détaché : la branche est inconnue", () => {
    expect(
      refusDeMaintenance({
        branche: null,
        maintenance: [m({ nonPublies: 1 })],
      }),
    ).toBeNull();
  });
});

describe("verdictDeSynchro — estampiller ce qu'origin porte (#796, bloquants 1 et 2)", () => {
  const e = (extra) => ({
    branche: "release/10.0.x",
    ecrire: true,
    horsLigne: false,
    fetchOk: true,
    suivie: true,
    avance: 0,
    retard: 0,
    arbrePropre: true,
    ...extra,
  });

  it("se tait quand la branche est à jour, ou seulement en avance", () => {
    expect(verdictDeSynchro(e()).geste).toBe("rien");
    expect(verdictDeSynchro(e({ avance: 2 })).geste).toBe("rien");
  });

  it("RATTRAPE seule un retard pur, arbre propre, à l'estampille — et le dit", () => {
    const v = verdictDeSynchro(e({ retard: 3 }));
    expect(v.geste).toBe("avancer");
    expect(v.texte).toContain("3 commits de retard");
    expect(v.texte).toContain("git merge --ff-only origin/release/10.0.x");
  });

  it("PIÈGE : arbre sale → refus nommé, jamais une avance rapide qui échouerait", () => {
    const v = verdictDeSynchro(e({ retard: 1, arbrePropre: false }));
    expect(v.geste).toBe("refus");
    expect(v.texte).toContain("git merge --ff-only origin/release/10.0.x");
    expect(v.texte).toContain("jamais stash");
  });

  it("en répétition, un retard n'est qu'un avis — rien ne bouge", () => {
    const v = verdictDeSynchro(e({ retard: 1, ecrire: false }));
    expect(v.geste).toBe("avis");
  });

  it("refuse des branches DIVERGÉES, avec fusion et jamais rebase", () => {
    const v = verdictDeSynchro(e({ retard: 2, avance: 1 }));
    expect(v.geste).toBe("refus");
    expect(v.texte).toContain("DIVERGÉ");
    expect(v.texte).toContain("git merge origin/release/10.0.x");
    expect(v.texte).toContain("JAMAIS rebase");
  });

  it("refuse d'estampiller sur un fetch échoué — le D9 lirait un état d'un autre jour", () => {
    const v = verdictDeSynchro(e({ fetchOk: false }));
    expect(v.geste).toBe("refus");
    expect(v.texte).toContain("git fetch origin --prune");
    expect(verdictDeSynchro(e({ fetchOk: false, ecrire: false })).geste).toBe(
      "avis",
    );
  });

  it("--offline : répétition permise (avis), estampille refusée", () => {
    expect(verdictDeSynchro(e({ horsLigne: true, ecrire: false })).geste).toBe(
      "avis",
    );
    const v = verdictDeSynchro(e({ horsLigne: true }));
    expect(v.geste).toBe("refus");
    expect(v.texte).toContain("retirer --offline");
  });

  it("une branche absente d'origin est un avis, jamais un refus", () => {
    expect(verdictDeSynchro(e({ suivie: false })).geste).toBe("avis");
  });

  it("se tait sur un HEAD détaché : la forge publie un TAG", () => {
    expect(verdictDeSynchro(e({ branche: null, fetchOk: false })).geste).toBe(
      "rien",
    );
  });
});

describe("verdictDeBranchePublication — main en avance sur la branche d'où l'on publie (#796, bloquant 4)", () => {
  const e = (extra) => ({
    branche: "release/10.0.x",
    branchePublication: "main",
    ecrire: true,
    retard: 0,
    versionPublication: "10.0.1",
    arbrePropre: true,
    ...extra,
  });

  it("se tait sans retard, sur la branche de publication elle-même, ou HEAD détaché", () => {
    expect(verdictDeBranchePublication(e()).geste).toBe("rien");
    expect(
      verdictDeBranchePublication(e({ branche: "main", retard: 3 })).geste,
    ).toBe("rien");
    expect(
      verdictDeBranchePublication(e({ branche: null, retard: 3 })).geste,
    ).toBe("rien");
  });

  it("INTÈGRE seul le commit d'accueil poussé sur main, à l'estampille, arbre propre", () => {
    const v = verdictDeBranchePublication(e({ retard: 1 }));
    expect(v.geste).toBe("fusionner");
    expect(v.texte).toContain("git merge origin/main");
    expect(v.texte).toContain(
      "release/10.0.x:main redevient une avance rapide",
    );
  });

  it("vaut aussi depuis dev : la règle porte sur la branche de publication, pas sur la maintenance", () => {
    expect(
      verdictDeBranchePublication(
        e({ branche: "dev", retard: 1, versionPublication: "10.0.1" }),
      ).geste,
    ).toBe("fusionner");
  });

  it("en répétition, ou arbre sale : un AVIS qui dit que l'estampille s'en charge", () => {
    const r = verdictDeBranchePublication(e({ retard: 2, ecrire: false }));
    expect(r.geste).toBe("avis");
    expect(r.texte).toContain("l'estampille (--write) les intègre");
    const sale = verdictDeBranchePublication(
      e({ retard: 2, arbrePropre: false }),
    );
    expect(sale.geste).toBe("avis");
    expect(sale.texte).toContain("jamais stash");
  });

  it("REFUSE quand main porte déjà la mineure suivante — maintenance close (D8), même hors écriture sévère", () => {
    const v = verdictDeBranchePublication(
      e({ retard: 40, versionPublication: "10.1.0-alpha.1" }),
    );
    expect(v.geste).toBe("refus");
    expect(v.texte).toContain("CLOSE (D8)");
    expect(v.texte).toContain("git push origin --delete release/10.0.x");
    expect(
      verdictDeBranchePublication(
        e({ retard: 40, versionPublication: "10.1.0", ecrire: false }),
      ).geste,
    ).toBe("avis");
  });

  it("une version de main illisible ne clôt rien — l'intégration reste le geste", () => {
    expect(
      verdictDeBranchePublication(e({ retard: 1, versionPublication: null }))
        .geste,
    ).toBe("fusionner");
  });
});

describe("clotMaintenance — une version dépasse-t-elle la ligne x.y ? (#796, bloquant 3)", () => {
  it("une préversion de la mineure suivante clôt déjà la ligne", () => {
    expect(clotMaintenance("10.1.0-alpha.1", "release/10.0.x")).toBe(true);
    expect(clotMaintenance("10.1.0", "10.0.x")).toBe(true);
    expect(clotMaintenance("11.0.0", "10.9.2")).toBe(true);
  });

  it("PIÈGE : un correctif de la même ligne, ou une version plus ancienne, ne clôt rien", () => {
    expect(clotMaintenance("10.0.3", "release/10.0.x")).toBe(false);
    expect(clotMaintenance("10.0.0", "10.0.x")).toBe(false);
    expect(clotMaintenance("9.9.0", "10.0.x")).toBe(false);
  });

  it("une entrée illisible ne clôt rien (jamais un refus inventé)", () => {
    expect(clotMaintenance("", "10.0.x")).toBe(false);
    expect(clotMaintenance("10.1.0", "outillage-agents")).toBe(false);
  });

  it("reconnaît les jalons de correctif, et eux seuls", () => {
    expect(estJalonDeCorrectif("10.0.x")).toBe(true);
    expect(estJalonDeCorrectif("10.0.2")).toBe(true);
    expect(estJalonDeCorrectif("10.1.0")).toBe(false);
    expect(estJalonDeCorrectif("outillage-agents")).toBe(false);
  });
});

describe("refusDeMaintenance — un LOT de correctifs ouvert (#796, bloquant 3)", () => {
  const propre = [{ nom: "release/10.0.x", fusionnee: true, nonPublies: 0 }];

  it("refuse une préversion 10.1 tant que le lot 10.0.x a des tickets ouverts", () => {
    const refus = refusDeMaintenance({
      branche: "dev",
      maintenance: propre,
      version: "10.1.0-alpha.1",
      lots: [{ titre: "10.0.x", ouverts: 5 }],
    });
    expect(refus).toContain("le lot 10.0.x a 5 ticket(s) ouvert(s)");
    expect(refus).toContain("déplacer ses tickets vers le jalon de 10.1.0");
  });

  it("laisse passer un lot soldé, un lot d'une ligne non close, ou des lots non lus", () => {
    const base = { branche: "dev", maintenance: propre, version: "10.1.0" };
    expect(
      refusDeMaintenance({ ...base, lots: [{ titre: "10.0.x", ouverts: 0 }] }),
    ).toBeNull();
    expect(
      refusDeMaintenance({ ...base, lots: [{ titre: "10.1.1", ouverts: 3 }] }),
    ).toBeNull();
    expect(refusDeMaintenance({ ...base, lots: null })).toBeNull();
  });

  it("🔴 ne LIT les jalons que si le motif est jugé — rien sur un tag ni sur une maintenance (#856)", () => {
    let lectures = 0;
    const lire = () => {
      lectures += 1;
      return [{ titre: "10.0.x", ouverts: 5 }];
    };
    // Le tag, dans le job de publication : tête détachée, aucun jeton GitHub.
    expect(
      refusDeMaintenance({
        branche: null,
        maintenance: propre,
        version: "10.0.3",
        lots: lire,
      }),
    ).toBeNull();
    // Publier un correctif depuis sa branche de maintenance.
    expect(
      refusDeMaintenance({
        branche: "release/10.0.x",
        maintenance: propre,
        version: "10.0.3",
        lots: lire,
      }),
    ).toBeNull();
    // Sans version, le motif 3 n'est pas jugé non plus.
    expect(
      refusDeMaintenance({ branche: "dev", maintenance: propre, lots: lire }),
    ).toBeNull();
    expect(lectures).toBe(0);
    // Depuis dev, vers la mineure : la lecture a lieu, et le refus tombe.
    expect(
      refusDeMaintenance({
        branche: "dev",
        maintenance: propre,
        version: "10.1.0",
        lots: lire,
      }),
    ).toContain("le lot 10.0.x a 5 ticket(s) ouvert(s)");
    expect(lectures).toBe(1);
  });

  it("le remède d'un correctif en attente ne propose plus d'annuler des commits (la garde les compte)", () => {
    const refus = refusDeMaintenance({
      branche: "dev",
      maintenance: [{ nom: "release/10.0.x", fusionnee: false, nonPublies: 2 }],
    });
    expect(refus).not.toContain("annuler");
    expect(refus).toContain("supprimer origin/release/10.0.x (D8)");
  });
});

describe("release.mjs — chaque constat de synchro est APPLIQUÉ en entier (#796, revue N2)", () => {
  const source = readFileSync(
    path.join(import.meta.dirname, "release.mjs"),
    "utf8",
  );

  it("aucun appel de constaterSynchro hors d'appliquerSynchro — la promotion ignorait « avancer »", () => {
    const calls = [...source.matchAll(/constaterSynchro\(/g)].length;
    const applied = [
      ...source.matchAll(/appliquerSynchro\(constaterSynchro\(/g),
    ].length;
    // La définition est une flèche (`const constaterSynchro = (…) =>`) : tout
    // `constaterSynchro(` est un appel.
    expect(applied).toBeGreaterThanOrEqual(2);
    expect(calls).toBe(applied);
  });

  it("la promotion signale ce que le rattrapage apporte APRÈS la relecture du CHANGELOG (revue #796, N2)", () => {
    expect(source).toMatch(
      /appliquerSynchro\(constaterSynchro\(true\), true\)/,
    );
    expect(source).toMatch(/arrivés APRÈS la relecture du CHANGELOG/);
  });

  it("appliquerSynchro traite chaque geste que verdictDeSynchro peut rendre", () => {
    const gestes = new Set();
    for (const ecrire of [true, false])
      for (const horsLigne of [true, false])
        for (const fetchOk of [true, false])
          for (const suivie of [true, false])
            for (const [avance, retard] of [
              [0, 0],
              [1, 0],
              [0, 1],
              [1, 1],
            ])
              for (const arbrePropre of [true, false])
                gestes.add(
                  verdictDeSynchro({
                    branche: "release/10.0.x",
                    ecrire,
                    horsLigne,
                    fetchOk,
                    suivie,
                    avance,
                    retard,
                    arbrePropre,
                  }).geste,
                );
    gestes.delete("rien");
    const body = /const appliquerSynchro = [\s\S]*?\n};/.exec(source)?.[0];
    expect(body, "appliquerSynchro introuvable dans release.mjs").toBeTruthy();
    for (const g of gestes) expect(body).toContain(`"${g}"`);
  });
});

describe("analyserCommits — plusieurs changements dans un squash (#796, revue N1)", () => {
  // Le cas vécu : #805 squashée sous « chore(pilotage) » portait deux `fix`
  // publiés — ils sortaient du brouillon 10.0.1, comptés parmi les écartés.
  const squash = {
    sha: "abc1234",
    message:
      "chore(pilotage): ouvrir une branche et une PR avant tout code (#805)\n\n" +
      "- fix(cli): nommer le caractère invisible d'un nom refusé\n" +
      "- fix(doctor): la vitrine n'est pas un frère\n" +
      "- chore(pilotage): outillage\n\nRefs #796\nSquash-Of: #805",
    fichiers: ["src/nodefony/src/cli/scaffold/engine.ts"],
  };

  it("chaque en-tête du corps dont le type a une section devient une entrée", () => {
    const { groupes, ecartes } = analyserCommits([squash]);
    expect(ecartes).toBe(0);
    expect(groupes.get("Fixed")?.map((e) => e.portee)).toEqual([
      "cli",
      "doctor",
    ]);
    expect(groupes.get("Fixed")?.[0]?.sha).toBe("abc1234");
  });

  it("le périmètre publié juge toujours le COMMIT entier", () => {
    const { groupes, ecartes } = analyserCommits(
      [{ ...squash, fichiers: [".claude/skills/x.mjs"] }],
      { publie: (f) => f.startsWith("src/") },
    );
    expect(ecartes).toBe(1);
    expect(groupes.size).toBe(0);
  });

  it("une rupture du corps (`!`) survit au squash, et un pied BREAKING CHANGE sous un sujet chore n'est jamais perdu", () => {
    const r1 = analyserCommits([
      "chore(x): titre (#9)\n\n- feat(http)!: retirer y\n\nSquash-Of: #9",
    ]);
    expect(r1.ruptures).toEqual([
      { portee: "http", texte: "retirer y", sha: "" },
    ]);
    const r2 = analyserCommits([
      "chore(x): titre (#9)\n\nBREAKING CHANGE: le défaut s'inverse",
    ]);
    expect(r2.ruptures.map((r) => r.texte)).toEqual(["le défaut s'inverse"]);
  });

  it("la puce `* ` du squash par défaut de GitHub n'est PAS lue — elle recopie tout, sans tri (revue #796, R1)", () => {
    const { groupes } = analyserCommits([
      "fix(scaffold): réparer l'accueil (#799)\n\n* fix(scaffold): ouvrir la branche (#797)\n\n* feat(pilotage): outillage (#796)",
    ]);
    expect([...groupes.values()].flat().map((e) => e.texte)).toEqual([
      "réparer l'accueil (#799)",
    ]);
  });

  it("un squash par défaut de GitHub est SIGNALÉ, pas lu en silence (revue #796, R1)", () => {
    const r = analyserCommits([
      {
        sha: "aaa",
        message: "fix(scaffold): x (#799)\n\n* fix(login): y (#801)",
      },
      { sha: "bbb", message: "fix(http): z\n\n- fix(http): z" },
    ]);
    expect(r.squashNonTries).toEqual(["aaa"]);
    // Sujet `chore` écarté, mais le corps porte un correctif publié : signalé.
    expect(
      analyserCommits([
        {
          sha: "ccc",
          message:
            "chore(deps): monter (#804)\n\n* fix(deps): rendre à Vite son rolldown",
        },
      ]).squashNonTries,
    ).toEqual(["ccc"]);
  });

  it("chaque pied décrit son VOISIN — jamais par position (revue #796, N4)", () => {
    const r = analyserCommits([
      "chore(x): t (#1)\n\n- fix(cli): a\n- feat(http)!: b\n  BREAKING CHANGE: b casse\n- refactor(orm)!: c\n  BREAKING CHANGE: c casse\n\nSquash-Of: #1",
    ]);
    expect(r.ruptures).toEqual([
      { portee: "http", texte: "b casse", sha: "" },
      { portee: "orm", texte: "c casse", sha: "" },
    ]);
    const marques = [...r.groupes.values()]
      .flat()
      .filter((e) => e.rupture)
      .map((e) => e.portee);
    expect(marques.sort()).toEqual(["http", "orm"]);
  });

  it("les cas qui déjouaient l'appariement par position (revue #796, N4 — 3ᵉ revue)", () => {
    const ruptures = (corps) =>
      analyserCommits([
        `chore(x): t (#1)\n\n${corps}\n\nSquash-Of: #1`,
      ]).ruptures.map((r) => `${r.portee}:${r.texte}`);
    // Type SANS section marqué « ! » : rupture sur LUI, jamais sur le voisin.
    expect(ruptures("- chore(deps)!: monter node 24\n- feat(http): x")).toEqual(
      ["deps:monter node 24"],
    );
    // « ! » sans pied avant un pied : chacun le sien.
    expect(
      ruptures(
        "- docs(http)!: page\n- fix(orm)!: c\n  BREAKING CHANGE: c casse",
      ),
    ).toEqual(["http:page", "orm:c casse"]);
    // Deux commits au même sujet, pieds différents : deux ruptures.
    expect(
      ruptures(
        "- feat(a)!: x\n  BREAKING CHANGE: a1\n- feat(a)!: x\n  BREAKING CHANGE: a2\n- fix(orm): y",
      ),
    ).toEqual(["a:a1", "a:a2"]);
    // Deux pieds d'un même commit : deux ruptures, même portée.
    expect(
      ruptures(
        "- feat(http)!: x\n  BREAKING CHANGE: un\n  BREAKING CHANGE: deux",
      ),
    ).toEqual(["http:un", "http:deux"]);
    // Le titre de PR (« … (#N) ») n'est pas un changement : pas de doublon.
    const { groupes } = analyserCommits([
      "fix(http): z (#5)\n\n- fix(http): z\n\nSquash-Of: #5",
    ]);
    expect(groupes.get("Fixed")).toHaveLength(1);
  });

  it("un en-tête répété (sujet = unique commit de la PR) n'entre qu'une fois", () => {
    const { groupes } = analyserCommits([
      "fix(http): libérer le scope\n\n- fix(http): libérer le scope",
    ]);
    expect(groupes.get("Fixed")).toHaveLength(1);
  });
});

describe("analyserCommits — le squash se DÉCLARE (trailer Squash-Of), jamais ne se devine (#796, 4ᵉ revue)", () => {
  const ruptures = (msg) =>
    analyserCommits([msg]).ruptures.map((r) => `${r.portee}:${r.texte}`);

  it("R-A — un commit ordinaire « (#N) » dont le corps a une puce « - mot: » garde SON entrée", () => {
    const { groupes } = analyserCommits([
      "fix(http): rendre la reconnexion SSE fiable (#559)\n\n- retry: 0 du serveur ignoré\n- core: détail",
    ]);
    expect([...groupes.values()].flat().map((e) => e.portee)).toEqual(["http"]);
  });

  it("R-B — le « ! » du TITRE d'un squash est une rupture écrite", () => {
    const r = analyserCommits([
      "feat(http)!: retirer y (#9)\n\n- fix(cli): a\n\nSquash-Of: #9",
    ]);
    expect(r.ruptures.map((x) => `${x.portee}:${x.texte}`)).toEqual([
      "http:retirer y (#9)",
    ]);
    expect(
      [...r.groupes.values()].flat().filter((e) => e.rupture),
    ).toHaveLength(1);
  });

  it("une rupture d'un type SANS section s'ÉCRIT, sous « Changed »", () => {
    const { groupes } = analyserCommits([
      "build(engines)!: relever le plancher Node",
    ]);
    expect(groupes.get("Changed")?.[0]).toMatchObject({
      portee: "engines",
      rupture: true,
    });
  });

  it("un pied sans voisin, ou en colonne 0 dans un squash, décrit le TITRE — jamais perdu", () => {
    expect(
      ruptures(
        "chore(x): t (#1)\n\n  BREAKING CHANGE: orphelin\n\nSquash-Of: #1",
      ),
    ).toEqual(["x:orphelin"]);
    expect(
      ruptures(
        "chore(x): t (#1)\n\n- fix(a): b\n\nBREAKING CHANGE: global\nSquash-Of: #1",
      ),
    ).toEqual(["x:global"]);
  });
});

describe("versionFigee — la version qu'un dist a gravée au build", () => {
  it("lit la version du module émis pour un import de package.json", () => {
    const emis =
      '// package.json\nvar version = "10.0.2";\nvar engines = { "node": ">=24" };\nexport { engines, version };\n';
    expect(versionFigee(emis)).toBe("10.0.2");
  });

  it("lit une variable renommée par le bundler (version$1)", () => {
    expect(versionFigee('var version$1 = "10.0.3-beta.1";')).toBe(
      "10.0.3-beta.1",
    );
  });

  it("rend null quand le module ne fige aucune version", () => {
    expect(versionFigee('var name = "nodefony";\nexport { name };')).toBeNull();
    expect(versionFigee('var versionCode = "3";')).toBeNull();
  });
});
