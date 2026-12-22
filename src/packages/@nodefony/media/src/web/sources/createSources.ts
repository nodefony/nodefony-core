/**
 * Le registre des sources (ADR `0034-media-contrat.md`, D26) : il ouvre, retrouve,
 * liste et ferme. Il ne connaît aucun type : chaque pilote apporte le sien.
 *
 * Rien ne tourne ici, ni minuteur ni relevé : le registre ne prévient que
 * quand une source s'ouvre ou se ferme.
 */
import { SourceError, isSourceError } from "./types";
import type {
  IAnySourceDriver,
  IConsoleSource,
  ISourceOffer,
  ISources,
  SourceDrivers,
  SourceRefusal,
  SourcesHost,
} from "./types";

interface IOpening {
  readonly id: string;
  readonly type: string;
  readonly cancel: () => void;
}
/** Une étagère vue du registre : `never` là où la demande entre, `unknown` là où elle sort. */
interface IAnyShelf {
  readonly label: string;
  readonly room: () => number | null;
  readonly offers:
    ((signal: AbortSignal) => Promise<readonly ISourceOffer<unknown>[]>) | null;
  readonly prepare: () => Promise<void>;
  readonly holder: (ask: never) => IConsoleSource | null;
  readonly open: (ask: never, signal?: AbortSignal) => Promise<IConsoleSource>;
}
interface IAnySources {
  readonly types: Readonly<Record<string, IAnyShelf>>;
  readonly list: readonly IConsoleSource[];
  readonly opening: readonly IOpening[];
  readonly hold: (source: IConsoleSource, who: string) => () => void;
  readonly holders: (source: IConsoleSource) => readonly string[];
  readonly onChange: (run: () => void) => () => void;
  readonly close: () => Promise<void>;
}

const aborted = (): SourceError =>
  new SourceError("aborted", "ouverture annulée");

/**
 * Les refus que le navigateur nomme (W3C Media Capture and Streams,
 * `getUserMedia` ; HTML, `play()`). `AbortError` n'y est pas : il dit
 * une panne du matériel, pas une annulation.
 */
const NAMED: ReadonlyMap<string, SourceRefusal> = new Map([
  ["NotAllowedError", "denied"],
  ["SecurityError", "denied"],
  ["NotFoundError", "missing"],
  ["OverconstrainedError", "missing"],
  ["NotSupportedError", "unsupported"],
]);

const nameOf = (e: unknown): string =>
  typeof e === "object" &&
  e !== null &&
  "name" in e &&
  typeof e.name === "string"
    ? e.name
    : "";
/** Toute panne d'un pilote devient une erreur à code (D11) ; l'origine reste dans `cause`. */
const refusalOf = (e: unknown): SourceError =>
  isSourceError(e)
    ? e
    : e instanceof Error
      ? new SourceError(NAMED.get(nameOf(e)) ?? "failed", e.message, {
          cause: e,
        })
      : new SourceError(NAMED.get(nameOf(e)) ?? "failed", "source refusée", {
          cause: e,
        });

/** Ferme une source qu'on n'a pas gardée, quoi qu'elle réponde. */
const giveBack = async (source: IConsoleSource): Promise<void> => {
  try {
    await source.close();
  } catch {
    // Fautive jusqu'au bout : la demande échoue déjà, avec sa cause.
  }
};

/**
 * Ouvre le registre des types `drivers`. Les demandes et les sources sont
 * typées par les pilotes : `sources.types.tv.open(…)`.
 */
export function createSources<const D extends SourceDrivers>(
  host: SourcesHost,
  drivers: D,
): ISources<D>;
export function createSources(
  host: SourcesHost,
  drivers: SourceDrivers,
): IAnySources {
  let list: readonly IConsoleSource[] = [];
  let opening: readonly IOpening[] = [];
  /** Ce que `close()` attend : ouvertures à défaire, places à rendre. */
  const pending = new Set<Promise<unknown>>();
  const watchers = new Set<() => void>();
  const holds = new WeakMap<IConsoleSource, readonly { who: string }[]>();
  let serial = 0;
  let closed = false;

  const tell = (): void => {
    for (const run of watchers)
      try {
        run();
      } catch (e) {
        // La faute d'un écran n'arrête ni une ouverture ni les autres : elle sort à part.
        queueMicrotask(() => {
          throw e;
        });
      }
  };
  const track = (work: Promise<unknown>): void => {
    const settled = work.then(
      () => undefined,
      () => undefined,
    );
    pending.add(settled);
    void settled.then(() => pending.delete(settled));
  };

  const shelfOf = (type: string, driver: IAnySourceDriver): IAnyShelf => {
    /** Les demandes tenues ; `null` : la source s'ouvre encore. */
    const held = new Map<string, IConsoleSource | null>();

    return {
      label: driver.label,
      room: driver.room,
      offers: driver.offers,
      prepare: driver.prepare,
      holder(ask) {
        const key = driver.keyOf(ask);
        return key === null ? null : (held.get(key) ?? null);
      },
      // Pas `async` avant le pilote : son appel au navigateur se fait DANS le geste.
      open(ask, signal) {
        if (closed || signal?.aborted === true)
          return Promise.reject(aborted());
        /** La demande que tient cette source ; `load` la change (`rekey`). */
        let key: string | null;
        try {
          key = driver.keyOf(ask);
          if (key !== null && held.has(key))
            throw new SourceError("busy", `« ${driver.label} » : déjà ouverte`);
          const room = driver.room();
          if (room !== null && room <= 0)
            throw new SourceError(
              "limit",
              `« ${driver.label} » : plus de place`,
            );
        } catch (e) {
          return Promise.reject(refusalOf(e));
        }
        const id = `${type}:${String(++serial)}`;
        const stop = new AbortController();
        /** Ouverte, et pas encore fermée. */
        let live: IConsoleSource | null = null;
        const cancel = (): void => {
          // Une source ARRIVÉE ne s'annule plus : elle se ferme.
          if (opening.includes(entry)) stop.abort();
        };
        const entry: IOpening = { id, type, cancel };
        const settle = (): void => {
          opening = opening.filter((o) => o !== entry);
          signal?.removeEventListener("abort", cancel);
        };
        /** Les demandes réservées par un chargement en cours. */
        const reserved = new Set<{ readonly key: string | null }>();
        /** Rend une demande, si cette source ne la montre ni ne la charge. */
        const drop = (k: string | null): void => {
          if (k === null || k === key) return;
          for (const r of reserved) if (r.key === k) return;
          held.delete(k);
        };
        const free = (): void => {
          for (const k of [key, ...[...reserved].map((r) => r.key)])
            if (k !== null) held.delete(k);
          key = null;
          reserved.clear();
        };
        const adopt = (source: IConsoleSource): void => {
          const off = source.onChange((fact) => {
            if (fact !== "state" || source.state.phase !== "closed") return;
            off();
            live = null;
            list = list.filter((s) => s !== source);
            // La demande est libre tout de suite ; la PLACE, c'est `room` qui la dit.
            free();
            // Idempotent : sa promesse dit quand tout est rendu. Au tour suivant,
            // car la source prévient peut-être depuis son propre `close`.
            track(Promise.resolve().then(() => source.close()));
            tell();
          });
          live = source;
          list = [...list, source];
          if (key !== null) held.set(key, source);
          tell();
        };
        signal?.addEventListener("abort", cancel, { once: true });
        if (key !== null) held.set(key, null);
        opening = [...opening, entry];
        let asked: Promise<IConsoleSource>;
        try {
          asked = driver.open(ask, {
            id,
            type,
            context: host.context,
            element: host.element,
            input: host.input,
            signal: stop.signal,
            rekey(next) {
              const source = live;
              if (source === null) return () => undefined;
              // À soi-même, on ne se la refuse pas : zapper 5, 7, puis 5 encore.
              if (next !== null && held.has(next) && held.get(next) !== source)
                throw new SourceError(
                  "busy",
                  `« ${driver.label} » : déjà ouverte`,
                );
              const mine = { key: next };
              reserved.add(mine);
              if (next !== null) held.set(next, source);
              tell();
              return (loaded) => {
                // Déjà conclue, ou source fermée : tout est rendu.
                if (!reserved.delete(mine)) return;
                const left = loaded ? key : next;
                if (loaded) key = next;
                drop(left);
                tell();
              };
            },
          });
        } catch (e) {
          asked = Promise.reject(refusalOf(e));
        }
        const work = (async (): Promise<IConsoleSource> => {
          try {
            const source = await asked;
            // Déjà rendue pour une autre demande : la fermer couperait l'autre.
            const twice = list.includes(source);
            if (
              stop.signal.aborted ||
              twice ||
              source.type !== type ||
              source.state.phase === "closed"
            ) {
              // Trop tard, ou fautive : elle rend tout AVANT que la demande échoue.
              if (!twice) await giveBack(source);
              throw new SourceError(
                "failed",
                `« ${driver.label} » : source inutilisable`,
              );
            }
            settle();
            try {
              adopt(source);
            } catch (e) {
              // Elle refuse d'être suivie : elle rend tout, comme une fautive.
              await giveBack(source);
              throw e;
            }
            return source;
          } catch (e) {
            const late = stop.signal.aborted;
            settle();
            free();
            tell();
            throw late ? aborted() : refusalOf(e);
          }
        })();
        track(work);
        tell();
        return work;
      },
    };
  };

  const types: Readonly<Record<string, IAnyShelf>> = Object.fromEntries(
    Object.entries(drivers).map(([type, driver]) => [
      type,
      shelfOf(type, driver),
    ]),
  );

  return {
    types,
    get list() {
      return list;
    },
    get opening() {
      return opening;
    },
    hold(source, who) {
      const mine = { who };
      holds.set(source, [...(holds.get(source) ?? []), mine]);
      tell();
      return () => {
        const now = holds.get(source) ?? [];
        if (!now.includes(mine)) return;
        holds.set(
          source,
          now.filter((h) => h !== mine),
        );
        tell();
      };
    },
    holders: (source) => (holds.get(source) ?? []).map((h) => h.who),
    onChange(run) {
      watchers.add(run);
      return () => {
        watchers.delete(run);
      };
    },
    async close() {
      closed = true;
      for (const o of opening) o.cancel();
      // `async` : une source dont `close` LÈVE n'empêche pas de fermer les autres.
      const leaving = list.map(async (s) => s.close());
      await Promise.allSettled([...leaving, ...pending]);
      // Les places suivies pendant la fermeture elle-même.
      await Promise.allSettled(pending);
      watchers.clear();
    },
  };
}
