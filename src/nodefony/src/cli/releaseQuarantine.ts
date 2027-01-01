/**
 * Quarantaine des versions tierces d'une application générée : un délai COURT
 * avant d'adopter une version tout juste publiée.
 *
 * Un paquet piégé (compte de mainteneur volé, vers npm) est presque toujours
 * retiré en moins de 48 h. Une application qui se crée dans cette fenêtre
 * l'embarque, et son verrou le fige ensuite. Trois jours suffisent à sortir de
 * la fenêtre, sans repousser les montées de version : Nodefony s'emploie avec
 * des composants récents, et la quarantaine ne fige rien d'autre que la
 * résolution d'une installation sans verrou (`npm ci` et les installations
 * figées ne la consultent pas).
 *
 * Les paquets du framework sont exemptés, et eux seuls : une application créée
 * le jour d'une publication de Nodefony réclame cette version précise, et ne
 * s'installerait pas. L'exemption ne couvre pas leurs dépendances tierces.
 *
 * Une règle, trois formats : npm la lit dans `.npmrc` (en JOURS), pnpm dans
 * `pnpm-workspace.yaml` (en MINUTES), bun dans `bunfig.toml` (en SECONDES).
 * yarn 1 n'a aucune option : rien ne s'écrit. Le format exact a été éprouvé
 * sur chaque outil (npm 11.21, pnpm 12.29, bun 1.4.5) : une version du jour
 * refusée, la précédente retenue par une plage, l'exemption effective.
 */
import type { PackageManagerName } from "../Cli";

/** Délai de quarantaine, en jours — une seule constante, déclinée par outil. */
export const RELEASE_QUARANTINE_DAYS = 3;

/**
 * Paquets publiés du framework, au nom exact.
 *
 * bun n'accepte que des NOMS dans son exemption (un motif `@nodefony/*`
 * n'exempte rien, constaté sur bun 1.4.5) : la liste doit être complète. Elle
 * est confrontée aux paquets réellement publiés par le dépôt
 * (`releaseQuarantine.test.ts`), sans quoi un paquet ajouté demain casserait
 * la création d'une application bun le jour de sa première publication.
 */
export const NODEFONY_PUBLISHED_PACKAGES: readonly string[] = [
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

/** Exemption en MOTIFS, pour npm et pnpm, qui comprennent `@scope/*`. */
export const RELEASE_QUARANTINE_EXEMPT_PATTERNS: readonly string[] = [
  "nodefony",
  "@nodefony/*",
  "create-nodefony",
];

/** La quarantaine dans les unités de chaque outil, pour les gabarits. */
export interface IReleaseQuarantineSettings {
  /** npm : `min-release-age`, en jours. */
  readonly days: number;
  /** pnpm : `minimumReleaseAge`, en minutes. */
  readonly minutes: number;
  /** bun : `minimumReleaseAge`, en secondes. */
  readonly seconds: number;
  /** npm et pnpm : motifs exemptés. */
  readonly patterns: readonly string[];
  /** bun : noms exemptés, un par paquet publié. */
  readonly names: readonly string[];
}

/**
 * Rend la quarantaine dans les unités de chaque gestionnaire.
 *
 * @returns les valeurs que les gabarits `.npmrc`, `pnpm-workspace.yaml` et
 *   `bunfig.toml` écrivent
 */
export function releaseQuarantineSettings(): IReleaseQuarantineSettings {
  return {
    days: RELEASE_QUARANTINE_DAYS,
    minutes: RELEASE_QUARANTINE_DAYS * 24 * 60,
    seconds: RELEASE_QUARANTINE_DAYS * 24 * 60 * 60,
    patterns: RELEASE_QUARANTINE_EXEMPT_PATTERNS,
    names: NODEFONY_PUBLISHED_PACKAGES,
  };
}

/**
 * Variables qui LÈVENT la quarantaine de npm et de pnpm, pour un décor de test
 * qui installe le jour d'une montée du catalogue.
 *
 * ⚠️ Chaque outil a SA variable : `npm_config_minimum_release_age` n'agit pas
 * sur pnpm. bun n'en a aucune : voir {@link releaseQuarantineBypassArgs}.
 */
export const RELEASE_QUARANTINE_BYPASS_ENV: Readonly<Record<string, string>> = {
  npm_config_min_release_age: "0",
  PNPM_CONFIG_MINIMUM_RELEASE_AGE: "0",
};

/**
 * Arguments d'installation qui lèvent la quarantaine, pour l'outil qui n'a
 * pas de variable d'environnement.
 *
 * @param name - gestionnaire de l'installation
 * @returns les arguments à ajouter à `install` (vide hors bun)
 */
export function releaseQuarantineBypassArgs(
  name: PackageManagerName,
): readonly string[] {
  return name === "bun" ? ["--minimum-release-age=0"] : [];
}

/** Première version de npm qui lit `min-release-age`. */
const NPM_QUARANTINE_SINCE: readonly [number, number] = [11, 10];
/** Première version de npm qui lit `min-release-age-exclude`. */
const NPM_EXCLUDE_SINCE: readonly [number, number] = [11, 17];

/**
 * Dit si le npm qui installe ignore l'exemption que l'application déclare.
 *
 * De npm 11.10 à 11.16, la quarantaine s'applique mais
 * `min-release-age-exclude` est ignoré (bissecté sur les tarballs) : une
 * installation le jour d'une publication de Nodefony réclame une version que
 * la quarantaine cache, et échoue. La version se CONSTATE dans l'agent
 * (`npm_config_user_agent`) ; sans lui, on ne juge pas.
 *
 * @param userAgent - `npm_config_user_agent` du processus, s'il existe
 * @param npmrc - contenu du `.npmrc` de l'application, ou `null`
 * @returns la phrase à signaler, ou `null` quand rien n'est à dire
 */
export function npmQuarantineFinding(
  userAgent: string | undefined,
  npmrc: string | null,
): string | null {
  if (npmrc === null || !/^\s*min-release-age-exclude/mu.test(npmrc)) {
    return null;
  }
  const match = /^npm\/(\d+)\.(\d+)\./u.exec(userAgent ?? "");
  if (match === null) return null;
  const version: readonly [number, number] = [
    Number(match[1]),
    Number(match[2]),
  ];
  const atLeast = (floor: readonly [number, number]): boolean =>
    version[0] > floor[0] ||
    (version[0] === floor[0] && version[1] >= floor[1]);
  if (!atLeast(NPM_QUARANTINE_SINCE) || atLeast(NPM_EXCLUDE_SINCE)) {
    return null;
  }
  return (
    `npm ${version[0]}.${version[1]} applique la quarantaine de .npmrc mais ` +
    `ignore son exemption (min-release-age-exclude) : une installation le jour ` +
    `d'une publication de Nodefony échouera faute de trouver la version ` +
    `demandée. → npm install -g npm@^${NPM_EXCLUDE_SINCE[0]}.${NPM_EXCLUDE_SINCE[1]}`
  );
}
