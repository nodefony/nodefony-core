#!/usr/bin/env node
/**
 * Auto-contrôle de la parité d'une traduction (`translation-parity.mjs`).
 *
 * Chaque cas est une dérive qu'une traduction peut subir sans que son texte ait
 * l'air faux : une section sautée, un bloc de code perdu ou changé de langage,
 * une ancre vers le code oubliée. La forme fidèle doit passer, sous d'autres
 * titres.
 *
 * ```bash
 * node .claude/skills/nodefony-documentation/scripts/translation-parity.selftest.mjs
 * ```
 */
import {
  documentShape,
  translationParityDefects,
} from "./translation-parity.mjs";

let failures = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(
    `  ${ok ? "✅" : "❌"} ${name}${ok ? "" : ` — attendu ${JSON.stringify(expected)}, obtenu ${JSON.stringify(actual)}`}`,
  );
};

const source = [
  "---",
  "title: Source",
  "---",
  "",
  "# Page",
  "",
  "## Lexique",
  "",
  "Voir `src/a/b.ts#Foo` et `src/a/c.ts#Bar.baz`.",
  "",
  "## 🚀 Démarrage rapide",
  "",
  "```bash",
  "npm create nodefony mon-app",
  "```",
  "",
  "```ts",
  "// ## pas un titre : du code",
  "const x = 1;",
  "```",
  "",
  "## Pièges",
  "",
  "```ts ignore",
  "import { y } from './gen';",
  "```",
].join("\n");

const faithful = source
  .replace("## Lexique", "## Glossary")
  .replace("Voir", "See")
  .replace("## 🚀 Démarrage rapide", "## 🚀 Quick start")
  .replace("## Pièges", "## Pitfalls")
  .replace("mon-app", "my-app");

console.log("━━ la forme d'une page");
check(
  "titres hors code, blocs dans l'ordre, ancres triées",
  documentShape(source),
  {
    h2: 3,
    fences: ["bash", "ts", "ts ignore"],
    anchors: ["src/a/b.ts#Foo", "src/a/c.ts#Bar.baz"],
  },
);

console.log("━━ la parité");
check(
  "une traduction fidèle passe, sous d'autres titres",
  translationParityDefects(faithful, source),
  [],
);
check(
  "une section sautée est signalée",
  translationParityDefects(faithful.replace("## Pitfalls\n", ""), source)
    .length,
  1,
);
check(
  "un bloc qui change de langage est signalé",
  translationParityDefects(faithful.replace("```ts ignore", "```ts"), source)
    .length,
  1,
);
check(
  "un bloc perdu est signalé",
  translationParityDefects(
    faithful.replace("```bash\nnpm create nodefony my-app\n```\n", ""),
    source,
  ).length,
  1,
);
check(
  "une ancre oubliée est signalée",
  translationParityDefects(
    faithful.replace(" et `src/a/c.ts#Bar.baz`", ""),
    source,
  ),
  ["traduction : ancre(s) de la source absente(s) : src/a/c.ts#Bar.baz"],
);

console.log(
  failures ? `\n❌ ${failures} cas rouge(s)` : "\n✅ tous les cas passent",
);
process.exit(failures ? 1 : 0);
