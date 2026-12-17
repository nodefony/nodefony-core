import type { PackageManagerName } from "../../Cli";
import type { IAppContributionContext } from "../contributions";
import {
  packageManagerFromField,
  resolvePackageManager,
} from "../packageManager";
import { arrayEntryComments, parseJsoncObject } from "../jsonc";
import {
  renderAppDockerfile,
  renderAppLintBase,
  renderAppOxlintrc,
  type IAppIgnorePattern,
} from "./engine";
import { versionOf } from "./versions";
import {
  dependencyNames,
  manifestString,
  parsePackageManifest,
} from "./packageManifest";

/** Chemin du `Dockerfile` dans l'application, en `/` (il voyage). */
export const APP_DOCKERFILE_PATH = "Dockerfile";

/**
 * Chemin de la grille de lint de l'APPLICATION, en `/` (il voyage) : la
 * semence qui étend la grille livrée et porte ses propres exclusions.
 */
export const APP_OXLINTRC_PATH = ".oxlintrc.json";

/**
 * Chemin de la grille de lint LIVRÉE par le paquet `nodefony`, en `/` (il
 * voyage) : copie suivie que `nodefony upgrade` rafraîchit.
 */
export const APP_LINT_BASE_PATH = "nodefony.oxlintrc.json";

/**
 * La grille de l'application est-elle encore sous l'ANCIENNE forme — la grille
 * entière, qui n'étend pas la grille livrée ?
 *
 * Illisible, elle n'est ni l'une ni l'autre : on n'y touche pas.
 *
 * @param text - contenu de `.oxlintrc.json`
 * @returns `true` si elle se lit et n'étend pas `nodefony.oxlintrc.json`
 */
function isLegacyAppLintGrid(text: string): boolean {
  const grid = parseJsoncObject(text);
  if (grid === null) return false;
  const extended = Array.isArray(grid.extends) ? grid.extends : [];
  return !extended.some(
    (entry) =>
      typeof entry === "string" &&
      entry.replace(/^\.\//u, "") === APP_LINT_BASE_PATH,
  );
}

/**
 * Les exclusions qu'une application a AJOUTÉES à une grille de l'ancienne
 * forme — celles que le framework ne livre pas. La semence proposée les
 * reprend : la retouche la plus courante (écarter du code généré) passe sans
 * rien recopier — avec le commentaire qui dit POURQUOI, sans lequel personne
 * n'ose plus retirer le motif (#1312).
 *
 * @param text - contenu de `.oxlintrc.json`, ou `null` s'il est absent
 * @returns les motifs propres à l'application, dans leur ordre, et leurs commentaires
 */
function addedIgnorePatterns(text: string | null): IAppIgnorePattern[] {
  if (text === null || !isLegacyAppLintGrid(text)) return [];
  const grid = parseJsoncObject(text);
  const framework = parseJsoncObject(renderAppOxlintrc());
  const own = new Set(stringList(framework?.ignorePatterns));
  const comments = arrayEntryComments(text, "ignorePatterns");
  return stringList(grid?.ignorePatterns)
    .filter((p) => !own.has(p))
    .map((pattern) => ({ pattern, comments: comments.get(pattern) ?? [] }));
}

/** Les chaînes d'une valeur JSON, si c'est un tableau. */
function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
}

/**
 * L'application lint-elle avec oxlint ? Constaté dans SON manifeste, jamais
 * supposé : une application qui a choisi un autre linter n'a que faire de la
 * grille, et la lui poser serait du bruit à expliquer.
 *
 * @param context - contexte de la contribution
 * @returns `true` si `oxlint` est déclaré dans un bloc de dépendances
 */
export function appUsesOxlint(
  context: Pick<IAppContributionContext, "read">,
): boolean {
  const text = context.read("package.json");
  if (text === null) return false;
  try {
    return dependencyNames(parsePackageManifest(text, "package.json")).has(
      "oxlint",
    );
  } catch {
    // Manifeste illisible : rien ne dit que l'application lint avec oxlint.
    return false;
  }
}

/**
 * Le gestionnaire de paquets d'une application déjà créée : le champ
 * `packageManager` de son `package.json`, sinon le verrou présent.
 *
 * Ni l'agent de l'invocation ni un défaut : `npx nodefony upgrade` lancé dans
 * une application bun dirait `npm`, et la copie suivie, intacte, serait
 * remplacée par un `Dockerfile` qui installe avec le mauvais outil.
 *
 * @param context - contexte de la contribution
 * @returns le gestionnaire constaté, ou `null` si rien ne le dit
 */
export function appPackageManager(
  context: Pick<IAppContributionContext, "appRoot" | "read">,
): PackageManagerName | null {
  const text = context.read("package.json");
  if (text !== null) {
    try {
      const declared = packageManagerFromField(
        manifestString(
          parsePackageManifest(text, "package.json"),
          "packageManager",
        ),
      );
      if (declared !== null) return declared;
    } catch {
      // Manifeste illisible : le verrou tranche.
    }
  }
  const resolved = resolvePackageManager({
    dir: context.appRoot,
    userAgent: undefined,
  });
  return resolved.source === "lockfile" ? resolved.name : null;
}

/**
 * Contribution du paquet `nodefony` à une application (`nodefony.contribute`) :
 * son `Dockerfile` et sa grille de lint livrée `nodefony.oxlintrc.json`, en
 * COPIES SUIVIES — plus `.oxlintrc.json`, la grille de l'APPLICATION, une
 * semence qui étend la grille livrée.
 *
 * La grille livrée n'a aucune place pour ce qui est propre à l'application :
 * une exclusion ajoutée en aurait fait une copie retouchée, que plus aucune
 * montée ne rafraîchit (#1283). D'où le découpage : les règles du framework
 * suivent le paquet, les exclusions et règles de l'application restent à elle.
 * Une application d'avant le découpage, dont `.oxlintrc.json` est la grille
 * entière, est migrée par `--update` si sa grille est intacte ; retouchée, elle
 * reçoit la semence À CÔTÉ, ses exclusions déjà reprises.
 *
 * Posés par `create app`, ils étaient des semences que plus rien ne
 * rafraîchissait : un piège corrigé dans le gabarit n'atteignait aucune
 * application existante (vécu : `consistent-return` relâché dans la grille,
 * jamais arrivé dans une application montée de version). Suivis, ils sont
 * remplacés par `scaffold:sync --update` (et donc `nodefony upgrade`) tant que
 * l'application ne les a pas retouchés ; une copie retouchée est rapportée
 * `modified`, gardée, et la nouvelle livraison posée À CÔTÉ
 * (`<fichier>.nodefony-new`). Une copie identique à la livraison s'inscrit au
 * registre d'elle-même — c'est le cas d'une application qui vient d'être créée.
 *
 * Le `tsconfig.json`, lui, n'est PAS suivi : une option de compilation ajoutée
 * change les types, et la remplacer au détour d'une montée de version casserait
 * le typecheck de code qui compilait.
 *
 * Chaque fichier n'est posé que si l'application dit en avoir l'usage —
 * gestionnaire constaté pour le `Dockerfile` (un outil deviné remplacerait une
 * copie intacte par une fausse), `oxlint` déclaré pour la grille.
 *
 * @param context - contexte fourni par `runAppContributions`
 */
export function contribute(context: IAppContributionContext): void {
  const manager = appPackageManager(context);
  if (manager !== null) {
    context.write(
      APP_DOCKERFILE_PATH,
      renderAppDockerfile(context.appName, manager),
      { tracked: true },
    );
  }
  if (appUsesOxlint(context)) {
    // La grille cite des règles qu'un oxlint plus ancien ne connaît pas : il
    // refuserait TOUTE la grille (« Rule … not found »), lint mort (#1282).
    context.write(APP_LINT_BASE_PATH, renderAppLintBase(), {
      tracked: true,
      requires: { package: "oxlint", range: versionOf("oxlint") },
    });
    // La grille de l'application ÉTEND la grille livrée : posée sans elle
    // (retenue sous le plancher d'oxlint), elle désignerait un fichier absent,
    // et oxlint refuserait tout. L'ancienne grille reste alors en place.
    context.write(
      APP_OXLINTRC_PATH,
      renderAppOxlintrc(addedIgnorePatterns(context.read(APP_OXLINTRC_PATH))),
      { supersedes: isLegacyAppLintGrid, dependsOn: APP_LINT_BASE_PATH },
    );
  }
}
