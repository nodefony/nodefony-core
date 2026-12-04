/**
 * Moteur `defineConfig` — builder unique de la config d'application (back-only, D1).
 *
 * `nodefony.config.ts` exporte `default defineConfig(obj | (ctx) => obj)`. Le
 * builder porte TOUS les défauts (deep-merge user sur {@link defaultAppConfig}),
 * valide (Zod) au resolve, et retourne un DESCRIPTEUR que le Kernel résout au boot
 * avec le contexte d'environnement (`ctx`). La forme fonction permet de différencier
 * la config par environnement sans fichier `config.<env>.ts` parallèle (D3).
 *
 * @example
 * ```ts
 * // nodefony.config.ts
 * import { defineConfig } from "nodefony";
 * export default defineConfig((ctx) => ({
 *   domain: ctx.isProd ? "0.0.0.0" : "127.0.0.1",
 *   servers: { http: { port: 8080 } },
 *   modules: ["@nodefony/http", "@nodefony/framework"],
 * }));
 * ```
 */
import { extend } from "../Tools";
import { DEFAULT_LOCALE, canonicalLocale } from "../runtime/locale";
import { defaultAppConfig } from "./defaults";
import { validateAppConfig } from "./schema";
import {
  parseNfEnvOverrides,
  applyResolvedPath,
  pathLooksSecret,
  resolveFailureHint,
} from "./envOverride";
import type {
  AppConfigInput,
  ConfigContext,
  ConfigInput,
  ResolvedAppConfig,
} from "./types";

/** Segment réservé adressant la config de l'APPLICATION (vs un module). */
const APP_SEGMENT = "app";

/**
 * Rapport d'application des overrides `NF__APP__*` — surfacé par le Kernel une
 * fois son logger prêt (le merge tourne dans `resolve()`, AVANT le logger).
 */
export interface AppEnvOverrideReport {
  /** Overrides appliqués (chemin + drapeau secret pour la rédaction au log). */
  readonly applied: ReadonlyArray<{ path: string[]; secret: boolean }>;
  /** Avertissements : chemins `NF__APP__*` non résolus (« did you mean »), valeurs normalisées. */
  readonly warnings: string[];
  /** Valeurs inexploitables écartées au profit du défaut (journal ERROR, jamais un refus au boot). */
  readonly errors: string[];
}

/**
 * Clé non-énumérable où le rapport d'override app est rangé sur la config résolue.
 *
 * `Symbol.for` et non `Symbol` : le rapport est POSÉ par l'instance du module qui
 * résout la config, et LU par celle qui exécute le Kernel. Ces deux instances ne
 * sont pas toujours la même (cf `CONFIG_DESCRIPTOR`) ; un symbole privé ferait
 * alors disparaître le rapport en silence, et les overrides `NF__APP__*`
 * appliqués ne seraient plus journalisés — on croirait n'avoir rien surchargé.
 */
const APP_ENV_REPORT: unique symbol = Symbol.for(
  "nodefony.appEnvOverrideReport",
) as typeof APP_ENV_REPORT;

/**
 * Applique les overrides `NF__APP__<CHEMIN…>` sur la config APP **fusionnée**,
 * AVANT sa validation Zod (fail-closed : une valeur invalide sera rejetée par
 * `validateAppConfig`). Pur (ne loggue pas) : renvoie un rapport que le Kernel
 * surface. `app` n'est pas un nom de module → 0 collision avec `NF__<MODULE>__*`.
 *
 * N'altère QUE des chemins déjà présents (= champs ayant un défaut framework, cf
 * `defaultAppConfig`) ; un champ opt-in SANS défaut (`domainCheck`, `domainAlias`)
 * doit être déclaré par l'app pour devenir surchargeable — sinon WARNING + « did
 * you mean ». Le schéma app étant non-strict, on ne crée jamais de clé fantôme.
 *
 * @param merged - config app fusionnée (mutée en place).
 * @param env - source d'environnement (typiquement `process.env`).
 * @returns le rapport (appliqués + warnings).
 */
export function applyAppEnvOverrides(
  merged: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
): AppEnvOverrideReport {
  const applied: Array<{ path: string[]; secret: boolean }> = [];
  const warnings: string[] = [];
  for (const ov of parseNfEnvOverrides(env)) {
    if (ov.moduleSeg !== APP_SEGMENT) continue;
    if (applyResolvedPath(merged, ov.path, ov.value)) {
      applied.push({ path: ov.path, secret: pathLooksSecret(ov.path) });
    } else {
      warnings.push(
        `Override env app ignoré : chemin "${ov.path.join(".")}" inconnu (${ov.envKey})` +
          resolveFailureHint(merged, ov.path),
      );
    }
  }
  return { applied, warnings, errors: [] };
}

/**
 * Ramène la clé `locale` d'une config app fusionnée à une étiquette BCP 47 canonique.
 *
 * Jamais un refus au démarrage : l'ancienne forme (`fr_FR`) est lue `fr-FR` avec
 * un avertissement ; une valeur qui n'est pas une étiquette est écartée au profit de
 * {@link DEFAULT_LOCALE}, avec une erreur. Pur : les messages vont au rapport.
 *
 * @param merged - config app fusionnée (mutée en place)
 * @param report - rapport surfacé par le Kernel une fois son logger prêt
 */
export function normalizeAppLocale(
  merged: { locale?: string },
  report: AppEnvOverrideReport,
): void {
  if (!("locale" in merged)) return;
  const value = merged.locale;
  const canonical = canonicalLocale(value);
  if (canonical === value) return;
  if (canonical !== null) {
    merged.locale = canonical;
    report.warnings.push(
      `Config app : locale ${JSON.stringify(value)} lue "${canonical}" (étiquette BCP 47) — écrire "${canonical}" dans la configuration.`,
    );
    return;
  }
  merged.locale = DEFAULT_LOCALE;
  report.errors.push(
    `Config app : locale ${JSON.stringify(value)} n'est pas une étiquette BCP 47 — ignorée, "${DEFAULT_LOCALE}" utilisée.`,
  );
}

/**
 * Lit le rapport d'override `NF__APP__*` rangé sur une config résolue (clé
 * non-énumérable). `null` si absent (config legacy / pas un descripteur).
 *
 * @param config - config app résolue par {@link defineConfig}.
 * @returns le rapport, ou `null`.
 */
export function readAppEnvOverrideReport(
  config: unknown,
): AppEnvOverrideReport | null {
  if (config && typeof config === "object" && APP_ENV_REPORT in config) {
    return (config as { [APP_ENV_REPORT]?: AppEnvOverrideReport })[
      APP_ENV_REPORT
    ] as AppEnvOverrideReport;
  }
  return null;
}

/**
 * Marque (brand) d'un descripteur de config. Non exportée → un objet quelconque
 * ne peut pas se faire passer pour un descripteur, et le type public
 * {@link AppConfigDescriptor} reste propre.
 *
 * 🔴 `Symbol.for` — REGISTRE GLOBAL — et surtout PAS `Symbol()`. La marque est
 * posée par le module qui évalue `nodefony.config` et RELUE par celui qui
 * exécute le Kernel, et rien ne garantit que ce soit la même instance : un lien
 * global (`npm link`, un binaire de développement lié vers le dépôt), deux
 * versions dans un arbre npm, un monorepo, suffisent à en charger deux. Avec un
 * symbole privé, la relecture échoue alors SANS ERREUR : le Kernel prend le
 * descripteur pour une configuration historique, applique `defaultAppConfig`
 * dont `modules` est vide, ne monte aucun module, n'ouvre aucun serveur, et sort
 * en 69 — en accusant une configuration parfaitement juste.
 *
 * Le cas qui l'impose : un binaire `nodefony` lié vers un autre dossier fait
 * échouer `nodefony dev` là où `npm run dev` réussit, sur la MÊME application —
 * et la recherche part dans la configuration, qui est saine.
 * Le registre global est partagé par tout le process : c'est ce qui rend la
 * marque lisible d'une instance à l'autre.
 */
/**
 * Nom de la marque, dans le registre GLOBAL de symboles.
 *
 * Exporté parce qu'un second lecteur en a besoin sans pouvoir lire le symbole
 * lui-même : la garde de dualité (`isForeignDescriptor`) cherche une marque à
 * ce NOM mais d'identité étrangère — importer notre symbole ne lui servirait à
 * rien, puisque c'est précisément celui qui ne correspond pas. Elle recopiait
 * donc le littéral, et un renommage l'aurait rendue aveugle sans un mot.
 */
export const CONFIG_DESCRIPTOR_KEY = "nodefony.configDescriptor";

const CONFIG_DESCRIPTOR: unique symbol = Symbol.for(
  CONFIG_DESCRIPTOR_KEY,
) as typeof CONFIG_DESCRIPTOR;

/** Descripteur brandé réellement produit (forme interne). */
interface BrandedDescriptor {
  readonly [CONFIG_DESCRIPTOR]: true;
  resolve(ctx: ConfigContext): ResolvedAppConfig;
}

/**
 * Descripteur de config retourné par {@link defineConfig}. Opaque : le Kernel
 * appelle `resolve(ctx)` au boot pour obtenir la config fusionnée + validée.
 */
export interface AppConfigDescriptor {
  /**
   * Résout la config finale : applique le contexte d'env (forme fonction),
   * deep-merge sous les défauts framework, valide (Zod). Lève si invalide.
   *
   * @param ctx - contexte d'environnement (env, appEnv, isProd…).
   * @returns la config app résolue et validée.
   */
  resolve(ctx: ConfigContext): ResolvedAppConfig;
}

/**
 * Deep-merge la config user sous les défauts framework, puis valide.
 *
 * Réutilise `extend(true, {}, …)` — le merge profond standard du framework (cf
 * `Module.readOverrideModuleConfig`, `Syslog`) : 1 seule sémantique de merge
 * partout. Cible `{}` fraîche → ne mute NI les défauts NI l'input. Coût négligeable
 * (boot unique, ~µs ; ce n'est pas un hot path — cf retrait de `extend` du pipeline
 * per-requête, commit 02c32c2, hors sujet ici).
 *
 * @param userInput - config écrite par l'app (déjà résolue si forme fonction).
 * @returns config fusionnée + validée.
 */
function mergeAndValidate(userInput: AppConfigInput): ResolvedAppConfig {
  const merged = extend(
    true,
    {},
    defaultAppConfig,
    userInput,
  ) as ResolvedAppConfig;
  // Override env `NF__APP__*` ENTRE le merge et la validation → la valeur surchargée
  // est validée par le Zod app (fail-closed). Le rapport est rangé hors énumération
  // pour que le Kernel le surface (warnings « did you mean ») une fois son logger prêt.
  const report = applyAppEnvOverrides(
    merged as Record<string, unknown>,
    process.env,
  );
  normalizeAppLocale(merged, report);
  validateAppConfig(merged);
  Object.defineProperty(merged, APP_ENV_REPORT, {
    value: report,
    enumerable: false,
    configurable: true,
  });
  return merged;
}

/**
 * Builder unique de la config d'application.
 *
 * @typeParam E - forme du catalogue d'env typé (inféré de `defineEnv`, Lot 2) →
 *   `ctx.env` typé + auto-complété dans la forme fonction.
 * @param input - objet de config, ou fonction `(ctx) => objet` pour le par-env.
 * @returns un descripteur résolvable par le Kernel au boot.
 */
export function defineConfig<E = Record<string, unknown>>(
  input: ConfigInput<E>,
): AppConfigDescriptor {
  const descriptor: BrandedDescriptor = {
    [CONFIG_DESCRIPTOR]: true,
    resolve(ctx: ConfigContext): ResolvedAppConfig {
      const userInput: AppConfigInput =
        typeof input === "function" ? input(ctx as ConfigContext<E>) : input;
      return mergeAndValidate(userInput);
    },
  };
  return descriptor;
}

/**
 * Garde de type : `value` est-il un descripteur produit par {@link defineConfig} ?
 * Utilisé par le Kernel (`loadApp`, Lot 4) pour distinguer une app moderne
 * (`export default defineConfig(…)`) d'une config objet legacy.
 *
 * @param value - valeur à tester (typiquement l'export `default` de l'app).
 * @returns `true` si c'est un descripteur de config.
 */
export function isConfigDescriptor(
  value: unknown,
): value is AppConfigDescriptor {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { [CONFIG_DESCRIPTOR]?: unknown })[CONFIG_DESCRIPTOR] === true
  );
}
