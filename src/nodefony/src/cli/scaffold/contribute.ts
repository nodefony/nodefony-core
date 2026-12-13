import type { PackageManagerName } from "../../Cli";
import type { IAppContributionContext } from "../contributions";
import {
  packageManagerFromField,
  resolvePackageManager,
} from "../packageManager";
import { renderAppDockerfile, renderAppOxlintrc } from "./engine";
import { versionOf } from "./versions";
import {
  dependencyNames,
  manifestString,
  parsePackageManifest,
} from "./packageManifest";

/** Chemin du `Dockerfile` dans l'application, en `/` (il voyage). */
export const APP_DOCKERFILE_PATH = "Dockerfile";

/** Chemin de la grille de lint dans l'application, en `/` (il voyage). */
export const APP_OXLINTRC_PATH = ".oxlintrc.json";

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
 * son `Dockerfile` et sa grille de lint `.oxlintrc.json`, en COPIES SUIVIES.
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
    context.write(APP_OXLINTRC_PATH, renderAppOxlintrc(), {
      tracked: true,
      requires: { package: "oxlint", range: versionOf("oxlint") },
    });
  }
}
