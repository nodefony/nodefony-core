import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";

/**
 * Ce que ces tests prouvent : les skills publiés décrivent une application
 * QUELCONQUE, et pas ce dépôt.
 *
 * Le défaut visé n'est pas théorique — il est arrivé, et un humain l'a attrapé à
 * l'œil : une sonde distribuée lisait l'attribut de thème d'une bibliothèque que
 * seule la console d'administration emploie, et devinait une route de connexion
 * qui n'existe que chez elle. Rien ne l'aurait signalé : le fichier part sur npm
 * tel quel, sans compilation ni exécution, et un lecteur pressé y voit du code
 * qui « marche » — il marche, ici, chez nous.
 *
 * D'où un contrôle qui porte sur le CONTENU de ce qu'on publie, avec deux
 * familles de motifs interdits, chacune payée par une panne réelle :
 *  1. le VOCABULAIRE DU DÉPÔT — chemins de nos sources, routes de Studio,
 *     bibliothèque de composants : dans une app, ils désignent le vide ;
 *  2. les OUTILS ABSENTS DE WINDOWS — `grep`, tubes, substitutions, ligne
 *     continuée : « dans les grosses boîtes ils n'ont que ça pour dev », et une
 *     commande qui n'y passe pas rend le skill inutilisable, pas juste gênant.
 */
const SKILLS = path.join(import.meta.dirname, "..", "skills");

/** Les skills publiés, lus sur le disque : la liste ne se tient pas à la main. */
const skills = readdirSync(SKILLS, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name);

/**
 * Tout ce qui est publié et destiné à être LU ou EXÉCUTÉ dans une application :
 * le `SKILL.md`, les `references/*.md` chargées à la demande, et les scripts
 * que le skill fait lancer. Les références sont contrôlées comme le SKILL.md :
 * elles partent sur npm au même titre, et c'est dans le DÉTAIL qu'un
 * vocabulaire de dépôt se glisse le plus volontiers.
 *
 * @param nom - le dossier du skill.
 * @returns les chemins absolus des fichiers à contrôler.
 */
function fichiersDe(nom: string): string[] {
  const base = path.join(SKILLS, nom);
  const out = [path.join(base, "SKILL.md")];
  const references = path.join(base, "references");
  if (existsSync(references)) {
    for (const e of readdirSync(references, { withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith(".md"))
        out.push(path.join(references, e.name));
    }
  }
  const scripts = path.join(base, "scripts");
  if (!existsSync(scripts)) return out;
  const parcourir = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) parcourir(p);
      else if (p.endsWith(".mjs") || p.endsWith(".js")) out.push(p);
    }
  };
  parcourir(scripts);
  return out;
}

/**
 * Ce qu'un skill publié ne doit jamais contenir.
 *
 * Chaque motif est accompagné de ce qu'il faut faire à la place : un test qui
 * dit seulement « interdit » se fait contourner par le premier qui le croise.
 */
const INTERDITS: { motif: RegExp; pourquoi: string }[] = [
  {
    motif: /src\/packages\/@nodefony/u,
    pourquoi:
      "chemin des sources de ce dépôt — dans une app, le paquet vit sous node_modules/",
  },
  {
    motif: /\.claude\/skills/u,
    pourquoi:
      "les skills du dépôt sont un autre public ; un skill publié ne pointe pas vers eux",
  },
  {
    motif: /mantine|data-bs-theme/iu,
    pourquoi:
      "bibliothèque de composants de la console d'administration — lire le color-scheme CALCULÉ, ou laisser l'utilisateur sonder son propre attribut",
  },
  {
    motif: /\/nodefony\/(login|supervision|documentation)/u,
    pourquoi:
      "route de la console d'administration — une application n'a pas ces écrans (le chemin de connexion se DEMANDE, il ne se devine pas)",
  },
];

/**
 * Ce qu'une commande d'un skill publié ne doit jamais employer.
 *
 * Restreint aux blocs de code : la prose peut parler de `grep` sans que
 * personne n'ait à l'exécuter.
 */
const NON_PORTABLE: { motif: RegExp; pourquoi: string }[] = [
  { motif: /\|\s*grep\b/u, pourquoi: "`grep` n'existe pas dans cmd.exe" },
  {
    motif: /\$\([^)]+\)/u,
    pourquoi:
      "substitution de commande : ni cmd.exe ni PowerShell ne la lisent",
  },
  {
    motif: /\\\n/u,
    pourquoi:
      "ligne continuée par `\\` : le continuateur est ` (PowerShell) ou ^ (cmd)",
  },
  {
    motif: /&&|\|\|/u,
    pourquoi:
      "enchaînement `&&` / `||` : Windows PowerShell 5.1 — le shell PRÉINSTALLÉ, " +
      "et le seul autorisé dans bien des parcs — le refuse comme erreur de syntaxe " +
      "(« is not a valid statement separator in this version »). Écrire une commande par ligne",
  },
];

/**
 * Les blocs de code d'un markdown destinés à être TAPÉS DANS UN TERMINAL.
 *
 * La portabilité ne s'exige que là. Un bloc `ts` contient légitimement `&&` —
 * c'est l'opérateur du langage, pas un enchaînement de commandes ; l'y refuser
 * interdirait d'écrire du code correct dans un skill dont c'est justement le
 * sujet. Le langage du bloc dit qui doit lire : le shell, ou un compilateur.
 *
 * Un bloc SANS étiquette est traité comme du shell — la convention du dépôt, et
 * le choix prudent : une commande non étiquetée reste contrôlée.
 */
const LANGAGES_SHELL = new Set(["", "bash", "sh", "shell", "console", "zsh"]);

function blocsDeCode(src: string): string {
  return [...src.matchAll(/```([a-z]*)\n([\s\S]*?)```/gu)]
    .filter((m) => LANGAGES_SHELL.has(m[1] ?? ""))
    .map((m) => m[2])
    .join("\n");
}

/** Le paquet `nodefony` tel que ce dépôt le publie : son `package.json` et ses barrels. */
const NODEFONY = path.join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "nodefony",
);

/**
 * Les chemins de types (`"types"`) d'une entrée d'`exports`, à toute profondeur
 * de conditions (`browser` → `import` → `types`).
 *
 * @param entree - la valeur d'une clé d'`exports`.
 * @returns les chemins `.d.ts` déclarés.
 */
function typesDe(entree: unknown): string[] {
  if (typeof entree !== "object" || entree === null) return [];
  const out: string[] = [];
  for (const [cle, valeur] of Object.entries(entree)) {
    if (cle === "types" && typeof valeur === "string") out.push(valeur);
    else out.push(...typesDe(valeur));
  }
  return out;
}

/**
 * Le barrel SOURCE qui produit un `.d.ts` publié : `dist/types/x.d.ts` vient
 * de `src/x.ts`, `dist/client/types/src/x.d.ts` de `src/x.ts`.
 *
 * @param types - chemin `.d.ts` relatif au paquet.
 * @returns le chemin source relatif au paquet, ou `null` hors de ces deux formes.
 */
function barrelDe(types: string): string | null {
  const ts = types.replace(/\.d\.ts$/u, ".ts");
  if (ts.startsWith("./dist/client/types/"))
    return ts.slice("./dist/client/types/".length);
  if (ts.startsWith("./dist/types/"))
    return `src/${ts.slice("./dist/types/".length)}`;
  return null;
}

/**
 * Les noms qu'un barrel exporte : listes `export { a, b as c }` et
 * déclarations `export function|class|const|interface|type|enum X`.
 * Les barrels du paquet n'emploient pas `export *` — sans quoi cette
 * lecture ne suffirait plus, et le test le dirait par un nom introuvable.
 *
 * @param src - le texte du barrel.
 * @returns l'ensemble des noms exportés.
 */
function nomsExportes(src: string): Set<string> {
  const noms = new Set<string>();
  const sansCommentaires = src
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/\/\/[^\n]*/gu, "");
  for (const [, liste] of sansCommentaires.matchAll(
    /export\s+(?:type\s+)?\{([^}]*)\}/gu,
  )) {
    for (const brut of (liste ?? "").split(",")) {
      const morceau = brut.trim().replace(/^type\s+/u, "");
      if (morceau === "") continue;
      const nom = morceau
        .split(/\s+as\s+/u)
        .at(-1)
        ?.trim();
      if (nom !== undefined && nom !== "") noms.add(nom);
    }
  }
  for (const [, nom] of sansCommentaires.matchAll(
    /export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gu,
  )) {
    if (nom !== undefined) noms.add(nom);
  }
  return noms;
}

/**
 * Les entrées publiques du paquet `nodefony`, chacune avec les noms qu'elle
 * exporte — `null` quand l'entrée est un fichier servi tel quel (`login.css`),
 * dont aucun nom ne s'importe.
 */
const ENTREES_NODEFONY: Map<string, Set<string> | null> = (() => {
  const pkg: unknown = JSON.parse(
    readFileSync(path.join(NODEFONY, "package.json"), "utf8"),
  );
  const exportsDecl =
    typeof pkg === "object" && pkg !== null
      ? Reflect.get(pkg, "exports")
      : null;
  const out = new Map<string, Set<string> | null>();
  if (typeof exportsDecl !== "object" || exportsDecl === null) return out;
  for (const [cle, valeur] of Object.entries(exportsDecl)) {
    const specificateur = cle === "." ? "nodefony" : `nodefony/${cle.slice(2)}`;
    const barrels = typesDe(valeur)
      .map(barrelDe)
      .filter((b): b is string => b !== null);
    if (barrels.length === 0) {
      out.set(specificateur, null);
      continue;
    }
    const noms = new Set<string>();
    for (const b of barrels) {
      for (const n of nomsExportes(
        readFileSync(path.join(NODEFONY, b), "utf8"),
      ))
        noms.add(n);
    }
    out.set(specificateur, noms);
  }
  return out;
})();

/**
 * Ce qu'un import vers `nodefony` dans un bloc de code a de FAUX : entrée
 * absente d'`exports`, import par défaut (le paquet n'en a aucun), nom que
 * l'entrée n'exporte pas.
 *
 * @param src - le markdown d'un skill.
 * @returns un message par défaut trouvé, et le nombre d'imports examinés.
 */
function importsFaux(src: string): { fautes: string[]; vus: number } {
  const fautes: string[] = [];
  let vus = 0;
  const code = [...src.matchAll(/```[^\n]*\n([\s\S]*?)```/gu)]
    .map((m) => m[1] ?? "")
    .join("\n");
  for (const [, clause, spec] of code.matchAll(
    /import\s+(?:type\s+)?([^;'"]*?)\s+from\s+["'](nodefony(?:\/[^"']*)?)["']/gu,
  )) {
    if (clause === undefined || spec === undefined) continue;
    vus++;
    const noms = ENTREES_NODEFONY.get(spec);
    if (noms === undefined) {
      fautes.push(`« ${spec} » n'est pas une entrée du paquet (exports)`);
      continue;
    }
    const accolade = clause.indexOf("{");
    const avant = (accolade === -1 ? clause : clause.slice(0, accolade))
      .replace(/,\s*$/u, "")
      .trim();
    if (avant !== "" && !avant.startsWith("* as ")) {
      fautes.push(
        `import par défaut « ${avant} » depuis ${spec} : aucun export par défaut`,
      );
    }
    if (accolade === -1 || noms === null) continue;
    const liste = clause.slice(accolade + 1, clause.lastIndexOf("}"));
    for (const brut of liste.split(",")) {
      const nom = brut
        .trim()
        .replace(/^type\s+/u, "")
        .split(/\s+as\s+/u)[0]
        ?.trim();
      if (nom === undefined || nom === "") continue;
      if (!noms.has(nom))
        fautes.push(`« ${nom} » n'est pas exporté par ${spec}`);
    }
  }
  for (const [, spec] of code.matchAll(
    /import\s*\(?\s*["'](nodefony(?:\/[^"']*)?)["']/gu,
  )) {
    if (spec === undefined) continue;
    vus++;
    if (!ENTREES_NODEFONY.has(spec))
      fautes.push(`« ${spec} » n'est pas une entrée du paquet (exports)`);
  }
  return { fautes, vus };
}

describe("skills publiés", () => {
  it("il y en a, et chacun a son SKILL.md", () => {
    expect(skills.length).toBeGreaterThan(0);
    for (const nom of skills) {
      expect(
        existsSync(path.join(SKILLS, nom, "SKILL.md")),
        `${nom} n'a pas de SKILL.md`,
      ).toBe(true);
    }
  });

  it("porte le préfixe `nodefony-` — le dossier d'accueil est PARTAGÉ", () => {
    // Les pointeurs atterrissent dans le `.agents/skills/` de l'application,
    // c'est-à-dire là où l'utilisateur écrit AUSSI les siens. Sans namespace,
    // son `add-crud` métier et le nôtre se disputent un nom, et c'est `ai:sync`
    // qui écraserait le sien à la synchronisation suivante.
    for (const nom of skills) {
      expect(nom.startsWith("nodefony-"), `${nom} n'est pas préfixé`).toBe(
        true,
      );
    }
  });

  it("chaque skill livré est cité dans la table d'aiguillage de nodefony-dev", () => {
    // La chaîne de découverte d'un agent : AGENTS.md → nodefony-dev → la table
    // « Passer la main » → le spécialiste. Un skill absent de la table n'est
    // atteint que par qui connaît déjà son nom : livré, et introuvable — vécu
    // pour gRPC et la mise en production, absents de la table sans un mot.
    const dev = readFileSync(
      path.join(SKILLS, "nodefony-dev", "SKILL.md"),
      "utf8",
    );
    const table = dev
      .split("\n")
      .filter((ligne) => ligne.startsWith("| "))
      .join("\n");
    const absents = skills.filter(
      (nom) => nom !== "nodefony-dev" && !table.includes(`\`${nom}\``),
    );
    expect(absents).toEqual([]);
  });

  it("le nom du dossier est celui du frontmatter", () => {
    // Un écart fait ÉCARTER le skill par la découverte de `ai:sync` — en
    // silence : il ne serait tout simplement jamais posé dans l'application.
    for (const nom of skills) {
      const src = readFileSync(path.join(SKILLS, nom, "SKILL.md"), "utf8");
      expect(/^name:[ \t]*(\S.*)$/mu.exec(src)?.[1]?.trim(), nom).toBe(nom);
    }
  });

  it("ne parle ni de ce dépôt ni de la console d'administration", () => {
    for (const nom of skills) {
      for (const fichier of fichiersDe(nom)) {
        const src = readFileSync(fichier, "utf8");
        for (const { motif, pourquoi } of INTERDITS) {
          expect(
            motif.test(src),
            `${path.relative(SKILLS, fichier)} contient ${motif} — ${pourquoi}`,
          ).toBe(false);
        }
      }
    }
  });

  it("chaque page INSTALLÉE qu'un skill cite existe dans le paquet qui la publie", () => {
    // Un skill renvoie à la doc de la version installée (`node_modules/…/docs/x.md`)
    // plutôt que d'en garder une copie. Le prix : une page renommée laisse un renvoi
    // vers le vide, que rien d'autre ne signale. Le paquet `nodefony` vit sous
    // `src/nodefony`, les autres sous `src/packages/@nodefony/<nom>`.
    const repo = path.join(import.meta.dirname, "..", "..", "..", "..", "..");
    const cite =
      /node_modules\/(@nodefony\/[\w-]+|nodefony)\/((?:docs|skills)\/[\w./-]+\.md)/g;
    let vus = 0;
    for (const nom of skills) {
      for (const fichier of fichiersDe(nom)) {
        for (const [, paquet, page] of readFileSync(fichier, "utf8").matchAll(
          cite,
        )) {
          if (paquet === undefined || page === undefined) continue;
          const racine =
            paquet === "nodefony"
              ? path.join(repo, "src", "nodefony")
              : path.join(repo, "src", "packages", ...paquet.split("/"));
          vus++;
          expect(
            existsSync(path.join(racine, ...page.split("/"))),
            `${path.relative(SKILLS, fichier)} cite ${paquet}/${page}, absente du paquet`,
          ).toBe(true);
        }
      }
    }
    expect(vus).toBeGreaterThan(0);
  });

  it("n'importe de `nodefony` que des entrées et des noms que le paquet publie", () => {
    // Un agent COPIE les blocs de code d'un skill. Une entrée inventée
    // (`nodefony/client/react`, `nodefony/realtime`), un nom renommé depuis, un
    // import par défaut : le bloc compile dans la tête de qui l'a écrit, et
    // casse dans l'application qui le recopie — sans que rien, ici, le voie.
    // La source est le `package.json` du paquet et les barrels que ses
    // `exports` désignent : la même que celle que l'installeur résout.
    const fautes: string[] = [];
    let vus = 0;
    for (const nom of skills) {
      for (const fichier of fichiersDe(nom).filter((f) => f.endsWith(".md"))) {
        const r = importsFaux(readFileSync(fichier, "utf8"));
        vus += r.vus;
        for (const f of r.fautes)
          fautes.push(`${path.relative(SKILLS, fichier)} : ${f}`);
      }
    }
    expect(ENTREES_NODEFONY.get("nodefony/client")?.has("NodefonySocket")).toBe(
      true,
    );
    expect(vus).toBeGreaterThan(0);
    expect(fautes).toEqual([]);
  });

  it("n'emploie que des commandes qui passent aussi sous Windows", () => {
    for (const nom of skills) {
      for (const fichier of fichiersDe(nom).filter((f) => f.endsWith(".md"))) {
        const src = blocsDeCode(readFileSync(fichier, "utf8"));
        for (const { motif, pourquoi } of NON_PORTABLE) {
          expect(
            motif.test(src),
            `${path.relative(SKILLS, fichier)} — ${pourquoi}`,
          ).toBe(false);
        }
      }
    }
  });

  it("copie un DOSSIER avec `/.` — sinon la seconde copie imbrique", () => {
    // Sans le `/.`, `docker cp dossier cible` crée `cible/dossier` quand la
    // cible existe déjà : on relance alors la version précédente du script en
    // croyant l'avoir mise à jour, sans le moindre message. Vécu.
    //
    // La règle ne vaut QUE pour un dossier : `docker cp fichier.js cible/x.js`
    // remplace proprement, et lui imposer un `/.` produirait une commande qui
    // ne marche pas. On reconnaît un fichier à son extension.
    const copieDeFichier = /docker cp \S+\.[a-z0-9]{1,5}\s/iu;
    for (const nom of skills) {
      for (const fichier of fichiersDe(nom).filter((f) => f.endsWith(".md"))) {
        const src = readFileSync(fichier, "utf8");
        for (const ligne of src.split("\n")) {
          if (!ligne.includes("docker cp")) continue;
          if (copieDeFichier.test(ligne)) continue;
          expect(
            /docker cp \S+\/\.\s/u.test(ligne),
            `${path.relative(SKILLS, fichier)} : ${ligne.trim()}`,
          ).toBe(true);
        }
      }
    }
  });
});
