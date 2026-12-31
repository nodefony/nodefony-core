/**
 * Où vivent les skills de ce dépôt — la SEULE liste, lue par la fiche
 * (`skills-doc.mjs`) et par le banc de déclenchement (`trigger-bench.mjs`).
 *
 * Les skills du DÉPÔT (`.claude/skills/`) servent à développer le framework ; ceux
 * des PAQUETS (`src/packages/@nodefony/<m>/skills/`) partent sur npm, dans les
 * applications, où personne ne peut plus les corriger. Deux listes divergeaient :
 * le banc lisait tous les paquets, la fiche seulement `devkit` — un skill livré par
 * un autre module n'avait ni fiche ni contrôle, et le nommer passait pour un renvoi mort.
 *
 * @usage import { packagedSkillDirs, skillRoots, findSkill } from "../lib/skill-dirs.mjs"
 */
import { existsSync, readdirSync } from "node:fs";
import { posix } from "node:path";

/** Les skills du dépôt. */
export const SKILLS_DIR = ".claude/skills";

const PACKAGES_DIR = "src/packages/@nodefony";

/**
 * Les dossiers `skills/` portés par un paquet, dans l'ordre alphabétique des paquets.
 *
 * @returns {string[]} chemins depuis la racine du dépôt, en `/`.
 */
export function packagedSkillDirs() {
  if (!existsSync(PACKAGES_DIR)) return [];
  return readdirSync(PACKAGES_DIR)
    .sort()
    .map((pkg) => posix.join(PACKAGES_DIR, pkg, "skills"))
    .filter((dir) => existsSync(dir));
}

/**
 * Toutes les racines, dépôt d'abord.
 *
 * @returns {{dir: string, packaged: boolean}[]} `packaged` : livré par npm.
 */
export function skillRoots() {
  return [
    { dir: SKILLS_DIR, packaged: false },
    ...packagedSkillDirs().map((dir) => ({ dir, packaged: true })),
  ];
}

/**
 * Le dossier d'un skill, cherché dans toutes les racines.
 *
 * @param {string} name - nom du skill.
 * @returns {string | null} son dossier, ou `null` si aucun skill ne porte ce nom.
 */
export function findSkill(name) {
  for (const { dir } of skillRoots()) {
    const candidate = posix.join(dir, name);
    if (existsSync(posix.join(candidate, "SKILL.md"))) return candidate;
  }
  return null;
}
