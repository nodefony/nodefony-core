/**
 * `doctor --live --env production` — les briques DURABLES rangées là où rien
 * ne dure.
 *
 * Un serveur de production démarré sans infrastructure déclarée
 * (`NF_DATABASE_URL` oublié) range ses comptes, jetons, passkeys, audit,
 * webhooks et notifications en `memory` — perdus au redémarrage, jamais
 * partagés entre exemplaires — ou, à défaut, sur un SQLite local qui disparaît
 * avec son conteneur. Le démarrage ne le refuse pas, et c'est voulu : un banc
 * éphémère ou une instance unique sur volume persistant sont des usages
 * légitimes. Le refus appartient au contrôle qu'on lance AVANT de déployer.
 *
 * 🔴 **Rien n'est deviné : la décision du serveur est REJOUÉE.** Le run de
 * `doctor` n'ouvre aucune connexion, donc ses propres briques sont en `memory`
 * — c'est voulu, et ce n'est pas la réponse. On lit chez un boot console visant
 * l'environnement ce que chaque brique a CONFIGURÉ et les backends
 * ENREGISTRÉS (`inspect stores`), puis on rejoue les MÊMES fonctions que le
 * serveur (`resolveAutoStore`, `resolveExplicitStore`) avec le verdict d'un
 * serveur — connexions permises — et l'infra de l'environnement visé. Jamais
 * une seconde logique de choix.
 *
 * Deux sévérités, et une seule accuse :
 * - une brique durable en `memory` → MANQUEMENT (sortie non nulle) ;
 * - une brique sur le SQLite local PAR DÉFAUT (rien de déclaré) → CONSTAT :
 *   personne n'a fait ce choix, et c'est aussi la signature d'un
 *   `NF_DATABASE_URL` oublié. Un SQLite DÉCLARÉ (`NF_DATABASE_URL=sqlite:…`)
 *   est un choix : rien n'est dit.
 */
import {
  AUTO_STORE,
  resolveAutoStore,
  resolveExplicitStore,
  sqliteFilenameFromUrl,
  type IAutoStoreResolution,
  type IInfra,
} from "../../config/infra";
import { engineModeOf } from "../../runtime/engineEnvironment";
import { inspectTarget, NO_TARGET, type ITargetBootInput } from "./gating";
import type { IExecution } from "./report";

/** Ce que le boot cible dit d'UNE brique — la part utile au rejeu. */
export interface IStoreRow {
  /** Identifiant de la brique (`tokens`, `audit`…). */
  brick: string;
  /** Nature de la donnée — seule `durable` est contrôlée. */
  nature: string;
  /** Valeur configurée : `auto` ou un backend nommé. */
  configured: string;
  /** Backends enregistrés pour la brique dans l'environnement visé. */
  available: string[];
  /** Où la valeur se règle (`security.tokenStore.store`, `NF_USER_STORE`). */
  configPath: string | null;
}

/** Ce qu'un boot console visant un environnement a rendu de ses stores. */
export type ITargetStores =
  | { ok: true; stores: IStoreRow[] }
  | { ok: false; reason: string; short: string; unlock?: string };

/** Un constat sur le rangement des briques durables. */
export interface IStoreFinding {
  /** `store-volatile` accuse ; `store-local-default` informe. */
  kind: "store-volatile" | "store-local-default";
  /** Les briques concernées, dans l'ordre du registre. */
  bricks: string[];
  /** Ce qui se passera là-bas, et pourquoi. */
  message: string;
  /** Le geste qui règle le constat. */
  action: string;
}

/** Ce que le contrôle a besoin de savoir — tout est injecté. */
export interface IStoresCheckInput {
  /** L'environnement visé, ou `null` sans `--env`. */
  targetEnv: string | null;
  /** Les stores de l'environnement visé — le VERDICT d'un boot. */
  readStores: (env: string) => Promise<ITargetStores>;
  /**
   * L'infra de l'environnement visé (`resolveInfra` sur l'environnement que
   * reçoit le boot cible). Peut lever sur une URL au scheme non supporté.
   */
  readInfra: (env: string) => IInfra;
}

/** Le résultat du contrôle : les constats, et ce qui a pu être regardé. */
export interface IStoresCheckResult {
  findings: IStoreFinding[];
  execution: IExecution;
}

/** L'état d'exécution quand la cible n'est pas un déploiement. */
const DEVELOPMENT_TARGET: IExecution = {
  ran: false,
  reason:
    "la cible est un environnement de développement : la mémoire y est un " +
    "rangement légitime, seul un déploiement exige des données durables",
  short: "cible de développement",
  notApplicable: true,
};

/**
 * Rejoue, pour une brique, la décision qu'aurait prise un SERVEUR.
 *
 * @param row - la brique telle que le boot cible l'a décrite.
 * @param infra - l'infra de l'environnement visé.
 * @returns le backend qu'un serveur ouvrirait, et sa raison.
 */
function replayServerDecision(
  row: IStoreRow,
  infra: IInfra,
): IAutoStoreResolution {
  return row.configured === AUTO_STORE
    ? resolveAutoStore("durable", infra, row.available, "memory", true)
    : resolveExplicitStore(row.configured, row.available, true);
}

/**
 * Le geste qui sort une brique de la mémoire — il dépend de la CAUSE.
 *
 * Conseiller « déclare `NF_DATABASE_URL` » à qui a écrit `memory` en dur, ou
 * à qui force tout en mémoire par `NF_STORE`, enverrait corriger ce qui ne
 * l'est pas.
 */
function volatileRemedy(row: IStoreRow, infra: IInfra): string {
  if (row.configured !== AUTO_STORE) {
    return (
      `remplacer "${row.configured}" par "auto" dans ` +
      `${row.configPath ?? "le store de la brique"}, puis déclarer NF_DATABASE_URL`
    );
  }
  if (infra.forceStore) {
    return `retirer NF_STORE=${infra.forceStore} de l'environnement visé (réglage de banc de charge)`;
  }
  if (infra.database) {
    return (
      `charger le moteur de NF_DATABASE_URL (${infra.database.family === "mongo" ? "@nodefony/mongoose" : "@nodefony/drizzle"}) ` +
      `dans nodefony.config.ts`
    );
  }
  return row.available.some((s) => s === "drizzle" || s === "mongoose")
    ? "déclarer NF_DATABASE_URL"
    : "déclarer NF_DATABASE_URL et charger un moteur durable (@nodefony/drizzle)";
}

/**
 * Nomme des briques et leur valeur configurée, en une phrase.
 *
 * Une valeur commune se dit une fois : sept fois `"auto"` noierait le nom des
 * briques, qui est ce qu'on cherche.
 */
function describeBricks(rows: readonly IStoreRow[]): string {
  const names = rows.map((r) => `« ${r.brick} »`).join(", ");
  const first = rows[0]?.configured;
  if (rows.every((r) => r.configured === first)) {
    return rows.length > 1
      ? `les briques ${names} (configurées "${first}")`
      : `la brique ${names} (${rows[0]?.configPath ?? "store"} = "${first}")`;
  }
  return rows
    .map(
      (r) => `« ${r.brick} » (${r.configPath ?? "store"} = "${r.configured}")`,
    )
    .join(", ");
}

/**
 * Les constats sur les briques DURABLES d'un environnement visé.
 *
 * Fonction PURE : mêmes lignes, même infra, mêmes constats. Les briques qui
 * partagent la même cause sont rassemblées en UN constat — elles appellent le
 * même geste, et le compte de manquements doit dire combien de choses il y a
 * à corriger, pas combien de briques en souffrent.
 *
 * @param rows - les briques décrites par le boot cible.
 * @param infra - l'infra de l'environnement visé.
 * @param target - le nom de l'environnement visé, pour la phrase.
 * @returns les constats, `store-volatile` d'abord.
 */
export function durableStoreFindings(
  rows: readonly IStoreRow[],
  infra: IInfra,
  target: string,
): IStoreFinding[] {
  /** Une cause = une sévérité + un geste ; ses briques, et la raison du serveur. */
  const causes = new Map<
    string,
    {
      kind: IStoreFinding["kind"];
      action: string;
      reason: string;
      store: string;
      rows: IStoreRow[];
    }
  >();
  for (const row of rows) {
    if (row.nature !== "durable") continue;
    const decision = replayServerDecision(row, infra);
    let kind: IStoreFinding["kind"];
    let action: string;
    if (decision.store === "memory") {
      kind = "store-volatile";
      action = volatileRemedy(row, infra);
    } else if (
      // Une base DÉCLARÉE peut être volatile elle aussi : `sqlite::memory:`
      // résout `drizzle`, et le rejeu seul le dirait durable.
      row.configured === AUTO_STORE &&
      decision.store === "drizzle" &&
      infra.database?.dialect === "sqlite" &&
      sqliteFilenameFromUrl(infra.database.url) === ":memory:"
    ) {
      kind = "store-volatile";
      decision.reason = `NF_DATABASE_URL désigne une base SQLite EN MÉMOIRE`;
      action =
        "pointer NF_DATABASE_URL vers un fichier (sqlite:///chemin/persistant.db) " +
        "ou vers une base réseau";
    } else if (decision.localDefault) {
      kind = "store-local-default";
      action =
        "déclarer NF_DATABASE_URL — sqlite:///chemin/persistant.db pour " +
        "garder SQLite (ce constat se tait alors), une base réseau pour " +
        "plusieurs exemplaires";
    } else {
      continue;
    }
    const key = `${kind}\u0000${action}`;
    const cause = causes.get(key);
    if (cause) cause.rows.push(row);
    else
      causes.set(key, {
        kind,
        action,
        reason: decision.reason,
        store: decision.store,
        rows: [row],
      });
  }

  const findings: IStoreFinding[] = [];
  for (const cause of causes.values()) {
    const who = describeBricks(cause.rows);
    const plural = cause.rows.length > 1;
    findings.push({
      kind: cause.kind,
      bricks: cause.rows.map((r) => r.brick),
      action: cause.action,
      message:
        cause.kind === "store-volatile"
          ? `${who} ${plural ? "seraient rangées" : "serait rangée"} en MÉMOIRE ` +
            `en ${target} (${cause.reason}) : tout y est perdu au redémarrage, ` +
            `et deux exemplaires ne partagent rien`
          : `${who} ${plural ? "tomberaient" : "tomberait"} en ${target} sur ` +
            `${cause.store === "drizzle" ? "le SQLite local" : `le moteur local « ${cause.store} »`} ` +
            `PAR DÉFAUT — rien n'est déclaré. Valable pour UN exemplaire sur un ` +
            `volume persistant ; dans un conteneur, la base disparaît avec lui, ` +
            `et deux exemplaires ne voient pas les mêmes données`,
    });
  }
  // Ce qui accuse d'abord : c'est ce qui fait échouer la commande.
  return findings.sort(
    (a, b) =>
      Number(a.kind !== "store-volatile") - Number(b.kind !== "store-volatile"),
  );
}

/**
 * Le contrôle complet : la cible, le boot, le rejeu.
 *
 * Ne lève jamais — doctrine de tout l'étage 2 : un boot cible impossible ou
 * une infra illisible devient un état d'exécution lisible, jamais une
 * exception qui emporterait le rapport.
 *
 * @param input - l'environnement visé et ses deux lectures, injectées.
 * @returns les constats, et ce qui a pu être regardé.
 */
export async function checkTargetStores(
  input: IStoresCheckInput,
): Promise<IStoresCheckResult> {
  const target = input.targetEnv;
  if (!target) return { findings: [], execution: NO_TARGET };
  // Le collapse du Kernel, APPELÉ : tout ce qui n'est pas « dev » tourne comme
  // la production — `staging` compris.
  if (engineModeOf(target) !== "production")
    return { findings: [], execution: DEVELOPMENT_TARGET };

  let infra: IInfra;
  try {
    infra = input.readInfra(target);
  } catch (e) {
    return {
      findings: [],
      execution: {
        ran: false,
        reason:
          `l'infra déclarée pour ${target} est illisible — ` +
          (e instanceof Error ? e.message : String(e)),
        short: "infra illisible",
      },
    };
  }
  const there = await input.readStores(target);
  if (!there.ok)
    return {
      findings: [],
      execution: {
        ran: false,
        reason: there.reason,
        short: there.short,
        ...(there.unlock ? { unlock: there.unlock } : {}),
      },
    };
  return {
    findings: durableStoreFindings(there.stores, infra, target),
    execution: { ran: true },
  };
}

/** Un champ lu dans un objet de forme inconnue, ou `undefined`. */
function readField(row: object, key: string): unknown {
  const value: unknown = Reflect.get(row, key);
  return value;
}

/**
 * Une ligne de `inspect stores`, sans rien affirmer de sa forme.
 *
 * @returns la brique, ou `null` si la ligne ne porte pas l'essentiel.
 */
function toStoreRow(row: unknown): IStoreRow | null {
  if (typeof row !== "object" || row === null) return null;
  const brick = readField(row, "brick");
  const nature = readField(row, "nature");
  const configured = readField(row, "configured");
  const available = readField(row, "available");
  const configPath = readField(row, "configPath");
  if (
    typeof brick !== "string" ||
    typeof nature !== "string" ||
    typeof configured !== "string" ||
    !Array.isArray(available)
  )
    return null;
  return {
    brick,
    nature,
    configured,
    available: available.filter((s): s is string => typeof s === "string"),
    configPath: typeof configPath === "string" ? configPath : null,
  };
}

/**
 * Demande à un boot console visant `env` où ses briques rangent leurs données.
 *
 * `nodefony inspect stores --json` : le producteur que la console
 * d'administration lit déjà (`kernel/stores`), dans un processus À PART
 * ({@link inspectTarget}).
 *
 * @param input - de quoi relancer le binaire courant.
 * @returns la lecture, à injecter dans {@link checkTargetStores}.
 */
export function readTargetStores(
  input: ITargetBootInput,
): (env: string) => Promise<ITargetStores> {
  return async (env: string) => {
    const read = await inspectTarget(input, env, "stores");
    if (!read.ok) return read;
    const stores =
      typeof read.data === "object" && read.data !== null
        ? readField(read.data, "stores")
        : undefined;
    if (!Array.isArray(stores))
      return {
        ok: false,
        reason:
          `le démarrage visant ${env} a répondu sans liste de stores — ` +
          `format inattendu, rien ne peut en être conclu`,
        short: "réponse illisible",
      };
    return {
      ok: true,
      stores: stores.map(toStoreRow).filter((r): r is IStoreRow => r !== null),
    };
  };
}
