#!/usr/bin/env node
/**
 * Auto-contrôle des blocs de code mal fermés (`fences.mjs`).
 *
 * Le premier cas est le défaut CONSTATÉ sur `observabilite.md` (#558), avant
 * puis après le passage de prettier ; les suivants sont les formes saines qui
 * ne doivent jamais sonner.
 *
 * ```bash
 * node .claude/skills/nodefony-documentation/scripts/fences.selftest.mjs
 * ```
 */
import { fenceDefects } from "./fences.mjs";

let rouges = 0;
const cas = (nom, obtenu, attendu) => {
  const ok = JSON.stringify(obtenu) === JSON.stringify(attendu);
  if (!ok) rouges += 1;
  console.log(
    `  ${ok ? "✅" : "❌"} ${nom}${ok ? "" : ` — attendu ${JSON.stringify(attendu)}, obtenu ${JSON.stringify(obtenu)}`}`,
  );
};
const lignes = (src) => fenceDefects(src).map((d) => d.line);
const T = "```";

console.log("━━ les défauts");
cas(
  "clôture collée, telle qu'écrite",
  lignes(
    `${T}mermaid\nflowchart LR\n  A["ring + drivers"]${T}\n\nTexte\n\n${T}mermaid\nB\n${T}\n`,
  ),
  [3],
);
cas(
  "clôture collée, après prettier (bloc ouvert sur quatre)",
  lignes(
    `${T}\`mermaid\nflowchart LR\n  A["ring + drivers"]${T}\n\n${T}mermaid\nB\n${T}\n${T}\`\n`,
  ),
  [3],
);
cas("bloc jamais refermé", lignes(`Texte\n\n${T}ts\nconst a = 1;\n`), [3]);

console.log("━━ les formes saines");
cas("bloc fermé seul sur sa ligne", lignes(`${T}ts\nconst a = 1;\n${T}\n`), []);
cas(
  "quatre accents qui citent un bloc de trois",
  lignes(`${T}\`md\n${T}ts\nconst a = 1;\n${T}\n${T}\`\n`),
  [],
);
cas("code en ligne sur une seule ligne", lignes(`Voir ${T}ts${T} ici.\n`), []);
cas(
  "clôture indentée dans une liste",
  lignes(`- a\n\n  ${T}bash\n  ls\n  ${T}\n`),
  [],
);
cas(
  "un @example de TSDoc cité dans un bloc",
  lignes(
    `${T}\`ts\n/**\n * @example\n * ${T}ts\n * f();\n * ${T}\n */\n${T}\`\n`,
  ),
  [],
);
cas("bloc en tildes", lignes("~~~\na```\n~~~\n"), []);

console.log(
  rouges ? `\n❌ ${rouges} cas rouge(s)` : "\n✅ tous les cas passent",
);
process.exit(rouges ? 1 : 0);
