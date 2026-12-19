/**
 * Suite de bout en bout de la garde des dépendances — écrite pour la faire
 * ÉCHOUER, jamais pour l'accompagner.
 *
 * Ce que ces cas gardent : les quatre façons dont `check-deps-latest` rendait un
 * vert sans avoir rien pu voir. Chacune a été constatée sur le dépôt avant
 * correction ; aucune n'avait d'instance vivante, ce qui est précisément ce qui
 * les rendait invisibles — un contrôle ne se juge pas sur les défauts qu'il
 * trouve, mais sur ceux qu'il laisserait passer.
 *
 * Le décor est un dépôt FABRIQUÉ (dossier jetable, `git init`, manifestes et
 * verrou écrits à la main) et un registre INJOIGNABLE : c'est le pire cas, celui
 * où la garde était le plus tentée d'absoudre. Le script n'y accède que par ses
 * deux points d'injection `NF_DEPS_ROOT` et `NF_DEPS_REGISTRY`.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "check-deps-latest.mjs",
);

let base;

/** Monte un dépôt jetable ; `fichiers` est une carte chemin → contenu. */
function decor(nom, fichiers) {
  const dir = path.join(base, nom);
  for (const [rel, contenu] of Object.entries(fichiers)) {
    const cible = path.join(dir, rel);
    fs.mkdirSync(path.dirname(cible), { recursive: true });
    fs.writeFileSync(cible, contenu);
  }
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["add", "-A"], { cwd: dir });
  return dir;
}

/** Lance la garde sur un décor. Le registre est injoignable À DESSEIN. */
function lancer(dir, args = []) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      NF_DEPS_ROOT: dir,
      // Port réservé par la norme : la connexion échoue tout de suite, sans
      // dépendre d'un serveur à démarrer ni d'un délai d'attente.
      NF_DEPS_REGISTRY: "http://127.0.0.1:9",
    },
  });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

const manifeste = (extra) =>
  JSON.stringify({ name: "faux", version: "1.0.0", ...extra }, null, 2);

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "nf-deps-gate-"));
});
afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe("la garde des dépendances mord là où elle était muette", () => {
  it("DÉDOUBLÉ — une version exacte dominée par une plage fait deux copies", () => {
    // `^4.4.3` et `4.6.1` se concilient sur le papier : 4.6.1 satisfait les deux.
    // Mais le verrou porte DÉJÀ deux exemplaires possédés — npm ne redescend pas
    // une copie posée. L'ancienne règle rendait « conciliable », donc vert.
    const dir = decor("dedouble", {
      "package.json": manifeste({ dependencies: { zod: "^4.4.3" } }),
      "pkg/a/package.json": manifeste({ dependencies: { zod: "4.6.1" } }),
      "package-lock.json": JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "node_modules/zod": { version: "4.7.0" },
          "pkg/a/node_modules/zod": { version: "4.6.1" },
        },
      }),
    });
    const r = lancer(dir, ["--gate"]);
    expect(r.out + r.err).toContain("DÉDOUBLÉ");
    expect(r.code).toBe(1);
  });

  it("une copie rangée sous un TIERS ne nous est pas imputée", () => {
    // Le contre-cas, et il compte autant : un contrôle qui crie sur du sain
    // finit désarmé. `chromium-bidi` embarque sa propre copie, ce n'est pas
    // notre arbre qui est dédoublé.
    const dir = decor("tiers", {
      "package.json": manifeste({ dependencies: { zod: "^4.4.3" } }),
      "pkg/a/package.json": manifeste({ dependencies: { zod: "^4.5.0" } }),
      "package-lock.json": JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "node_modules/zod": { version: "4.7.0" },
          "node_modules/chromium-bidi/node_modules/zod": { version: "3.25.76" },
        },
      }),
    });
    const r = lancer(dir, ["--gate"]);
    expect(r.out + r.err).not.toContain("DÉDOUBLÉ");
    expect(r.code).toBe(0);
  });

  it("--json ne désarme plus --gate, et le document porte le verdict", () => {
    // Le trou : la sortie JSON s'imprimait puis quittait en 0 AVANT le calcul du
    // verdict. `--json --gate` absolvait donc n'importe quoi.
    const dir = decor("json", {
      "package.json": manifeste({ dependencies: { truc: "^3.0.0" } }),
      "pkg/a/package.json": manifeste({ dependencies: { truc: "^4.0.0" } }),
    });
    const lisible = lancer(dir, ["--gate"]);
    expect(lisible.code).toBe(1);

    const r = lancer(dir, ["--json", "--gate"]);
    expect(r.code).toBe(1);
    const doc = JSON.parse(r.out);
    expect(doc.divergent.map((d) => d.severity)).toContain("INCONCILIABLE");
  });

  it("la disjonction est prouvée SANS registre — hors ligne ne veut pas dire absous", () => {
    // Registre injoignable et paquet absent du verrou : aucune candidate. La
    // garde rendait alors « on ne conclut à rien », donc verte — plus clémente
    // hors ligne qu'en ligne, l'inverse de ce qu'elle promet.
    const dir = decor("horsligne", {
      "package.json": manifeste({ dependencies: { truc: ">=1.0.0 <2.0.0" } }),
      "pkg/a/package.json": manifeste({
        dependencies: { truc: ">=2.0.0 <3.0.0" },
      }),
    });
    const r = lancer(dir, ["--gate"]);
    expect(r.out + r.err).toContain("INCONCILIABLE");
    expect(r.code).toBe(1);
  });

  it("un manifeste illisible est NOMMÉ et rend la garde rouge", () => {
    // Il était avalé par un `catch` muet, tout en restant compté dans le nombre
    // de manifestes annoncé : le périmètre était amputé sans que rien le dise.
    const dir = decor("illisible", {
      "package.json": manifeste({ dependencies: { truc: "^1.0.0" } }),
      "pkg/a/package.json": "{ ceci n'est pas du JSON",
    });
    const r = lancer(dir, ["--gate"]);
    expect(r.err).toContain("illisible");
    expect(r.err).toContain(path.join("pkg", "a", "package.json"));
    expect(r.code).toBe(1);
  });

  it("un GABARIT de scaffold non-JSON reste toléré", () => {
    // La contrepartie : ces fichiers portent des jetons d'interpolation à la
    // place des valeurs, et c'est normal.
    const dir = decor("gabarit", {
      "package.json": manifeste({ dependencies: { truc: "^1.0.0" } }),
      "src/cli/scaffold/package.json": '{ "name": "{{ it.nom }}" ',
    });
    const r = lancer(dir, ["--gate"]);
    expect(r.code).toBe(0);
  });

  it("une entrée du catalogue suivie d'un commentaire n'est plus perdue", () => {
    // La regex exigeait une fin de ligne nue : un commentaire faisait disparaître
    // l'entrée du contrôle, sans un mot. Ici `truc` doit entrer en collision avec
    // la racine — s'il est perdu, la garde reste verte et le test tombe.
    const dir = decor("catalogue", {
      "package.json": manifeste({ dependencies: { truc: "^3.0.0" } }),
      "src/nodefony/src/cli/scaffold/versions.ts":
        'export const SCAFFOLD_VERSIONS = {\n  "truc": "^4.0.0", // épinglé exprès\n};\n',
    });
    const r = lancer(dir, ["--gate"]);
    expect(r.out + r.err).toContain("INCONCILIABLE");
    expect(r.code).toBe(1);
  });

  it("une entrée du catalogue mise en commentaire n'est PAS récoltée", () => {
    // `//truc: "^9"` devenait un paquet nommé `//truc`, que le registre ne
    // connaît évidemment pas.
    const dir = decor("commentee", {
      "package.json": manifeste({ dependencies: { truc: "^3.0.0" } }),
      "src/nodefony/src/cli/scaffold/versions.ts":
        'export const SCAFFOLD_VERSIONS = {\n  //"truc": "^4.0.0",\n};\n',
    });
    const r = lancer(dir, ["--gate"]);
    expect(r.out + r.err).not.toContain("//truc");
    expect(r.code).toBe(0);
  });

  it("un overrides qui contredit une dépendance directe est vu", () => {
    // `npm install` refuserait l'arbre (EOVERRIDE) ; la garde ne lisait pas ce
    // champ, donc ne voyait rien.
    const dir = decor("overrides", {
      "package.json": manifeste({
        dependencies: { truc: "^3.0.0" },
        overrides: { truc: "^4.0.0" },
      }),
    });
    const r = lancer(dir, ["--gate"]);
    expect(r.out + r.err).toContain("INCONCILIABLE");
    expect(r.code).toBe(1);
  });
});

/**
 * Un faux registre qui PORTE des dates de publication — le décor que la garde
 * de quarantaine exige, et qu'un registre injoignable ne peut pas fournir.
 *
 * @param paquets - nom → { version → âge en heures }.
 * @returns l'adresse du registre et sa fermeture.
 */
async function registreDate(paquets) {
  const { createServer } = await import("node:http");
  const now = Date.now();
  const server = createServer((req, res) => {
    const nom = decodeURIComponent((req.url ?? "/").slice(1));
    const ages = paquets[nom];
    if (!ages) {
      res.writeHead(404).end();
      return;
    }
    const versions = Object.keys(ages);
    const plusHaute = versions.at(-1);
    const time = Object.fromEntries(
      versions.map((v) => [
        v,
        new Date(now - ages[v] * 3_600_000).toISOString(),
      ]),
    );
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        name: nom,
        "dist-tags": { latest: plusHaute },
        versions: Object.fromEntries(versions.map((v) => [v, { version: v }])),
        modified: time[plusHaute],
        time,
      }),
    );
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((ok) => server.close(ok)),
  };
}

/** `lancer`, mais ASYNCHRONE : le faux registre vit dans CE processus. */
async function lancerAvecRegistre(dir, registry, args = []) {
  const { spawn } = await import("node:child_process");
  return new Promise((ok) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: { ...process.env, NF_DEPS_ROOT: dir, NF_DEPS_REGISTRY: registry },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    child.on("close", (code) => ok({ code, out, err }));
  });
}

const CATALOGUE = (entrees) =>
  "export const SCAFFOLD_VERSIONS: Record<string, string> = {\n" +
  entrees.map(([n, v]) => `  "${n}": "${v}",\n`).join("") +
  "};\n";

describe("la quarantaine d'une application générée", () => {
  it("un plancher du CATALOGUE publié il y a moins de 3 jours rougit la garde de PUBLICATION, et le plancher à poser est calculé", async () => {
    const reg = await registreDate({ truc: { "1.1.0": 240, "1.2.0": 5 } });
    try {
      const dir = decor("quarantaine-catalogue", {
        "package.json": manifeste({ devDependencies: { truc: "1.2.0" } }),
        "src/nodefony/src/cli/scaffold/versions.ts": CATALOGUE([
          ["truc", "^1.2.0"],
        ]),
      });
      const r = await lancerAvecRegistre(dir, reg.url, ["--gate", "--release"]);
      expect(r.err).toContain("sous quarantaine");
      expect(r.err).toContain("truc ^1.2.0");
      expect(r.err).toContain("poser ^1.1.0");
      expect(r.code).toBe(1);
    } finally {
      await reg.close();
    }
  });

  it("un pin EXACT du catalogue se solde par une plage, conciliable avec le pin du dépôt", async () => {
    const reg = await registreDate({ truc: { "1.1.0": 240, "1.2.0": 5 } });
    try {
      const dir = decor("quarantaine-exact", {
        "package.json": manifeste({ devDependencies: { truc: "1.2.0" } }),
        "src/nodefony/src/cli/scaffold/versions.ts": CATALOGUE([
          ["truc", "1.2.0"],
        ]),
      });
      const r = await lancerAvecRegistre(dir, reg.url, ["--gate", "--release"]);
      expect(r.err).toContain("poser ^1.1.0");
      expect(r.code).toBe(1);
    } finally {
      await reg.close();
    }
  });

  it("un plancher ANCIEN passe, même si l'amont vient de publier plus haut", async () => {
    const reg = await registreDate({ truc: { "1.1.0": 240, "1.2.0": 5 } });
    try {
      const dir = decor("quarantaine-ancien", {
        "package.json": manifeste({ devDependencies: { truc: "1.2.0" } }),
        "src/nodefony/src/cli/scaffold/versions.ts": CATALOGUE([
          ["truc", "^1.1.0"],
        ]),
      });
      const r = await lancerAvecRegistre(dir, reg.url, ["--gate"]);
      expect(r.out + r.err).not.toContain("sous quarantaine");
      expect(r.code).toBe(0);
    } finally {
      await reg.close();
    }
  });

  it("la dépendance d'un paquet PUBLIÉ est nommée sans rougir — un devDependencies du dépôt n'est rien", async () => {
    const reg = await registreDate({ truc: { "1.1.0": 240, "1.2.0": 5 } });
    try {
      const dir = decor("quarantaine-publie", {
        "package.json": manifeste({
          private: true,
          devDependencies: { truc: "1.2.0" },
        }),
        "pkg/a/package.json": manifeste({
          name: "a",
          dependencies: { truc: "1.2.0" },
        }),
        "src/nodefony/src/cli/scaffold/versions.ts": CATALOGUE([]),
      });
      const r = await lancerAvecRegistre(dir, reg.url, ["--gate"]);
      expect(r.out).toContain("paquets PUBLIÉS sous quarantaine");
      expect(r.out).toContain("pkg/a/package.json");
      expect(r.out).not.toContain("faux"); // la racine privée n'est pas citée
      expect(r.code).toBe(0);
    } finally {
      await reg.close();
    }
  });

  it("sur dev (`--gate` seul), un plancher du catalogue en quarantaine est NOMMÉ sans rougir", async () => {
    const reg = await registreDate({ truc: { "1.1.0": 240, "1.2.0": 5 } });
    try {
      const dir = decor("quarantaine-dev", {
        "package.json": manifeste({ devDependencies: { truc: "1.2.0" } }),
        "src/nodefony/src/cli/scaffold/versions.ts": CATALOGUE([
          ["truc", "^1.2.0"],
        ]),
      });
      const r = await lancerAvecRegistre(dir, reg.url, ["--gate"]);
      expect(r.out).toContain("catalogue du scaffold sous quarantaine");
      expect(r.out).toContain("truc ^1.2.0");
      expect(r.code).toBe(0);
    } finally {
      await reg.close();
    }
  });

  it("à la PUBLICATION, la dépendance d'un paquet publié en quarantaine rougit aussi", async () => {
    const reg = await registreDate({ truc: { "1.1.0": 240, "1.2.0": 5 } });
    try {
      const dir = decor("quarantaine-publie-release", {
        "package.json": manifeste({
          private: true,
          devDependencies: { truc: "1.2.0" },
        }),
        "pkg/a/package.json": manifeste({
          name: "a",
          dependencies: { truc: "1.2.0" },
        }),
        "src/nodefony/src/cli/scaffold/versions.ts": CATALOGUE([]),
      });
      const r = await lancerAvecRegistre(dir, reg.url, ["--gate", "--release"]);
      expect(r.err).toContain("garde de publication");
      expect(r.err).toContain("pkg/a/package.json");
      expect(r.code).toBe(1);
    } finally {
      await reg.close();
    }
  });
});

describe("la ligne de commande ne lance rien qu'on n'a pas demandé", () => {
  // Le décor porte un défaut que l'inventaire signalerait : s'il apparaît dans
  // la sortie, c'est que l'inventaire a TOURNÉ.
  const fautif = () =>
    decor("cli", {
      "package.json": manifeste({
        dependencies: { truc: "^3.0.0" },
        overrides: { truc: "^4.0.0" },
      }),
    });

  it("--help sert l'aide sans lancer l'inventaire", () => {
    const r = lancer(fautif(), ["--help"]);
    expect(r.out).toContain("--gate");
    expect(r.out + r.err).not.toContain("INCONCILIABLE");
    expect(r.code).toBe(0);
  });

  it("une option mal tapée est refusée au lieu d'être ignorée", () => {
    // `--gat` pour `--gate` : ignorée, elle rendait l'inventaire SANS la garde,
    // donc un code 0 sur un arbre qui ne s'installe pas.
    const r = lancer(fautif(), ["--gat"]);
    expect(r.err).toContain("--gat");
    expect(r.out + r.err).not.toContain("INCONCILIABLE");
    expect(r.code).toBe(64);
  });
});
