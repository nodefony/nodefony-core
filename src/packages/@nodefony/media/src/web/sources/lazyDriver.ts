import { settleOnAbort } from "./settleOnAbort";
import { SourceError } from "./types";
import type { IConsoleSource, ISourceDriver, ISourceHost } from "./types";

type Open<Ask, Live> = (ask: Ask, host: ISourceHost) => Promise<Live>;

/**
 * Ce qu'il faut à {@link lazyDriver} pour faire un pilote dont le code se
 * charge à la demande.
 */
export interface ILazyDriver<Ask, Live extends IConsoleSource> extends Pick<
  ISourceDriver<Ask, Live>,
  "label"
> {
  /** Absent : toujours une source neuve. */
  readonly keyOf?: ISourceDriver<Ask, Live>["keyOf"] | undefined;
  /** Absent : sans limite connue. */
  readonly room?: ISourceDriver<Ask, Live>["room"] | undefined;
  /** Absent : rien à proposer. */
  readonly offers?: ISourceDriver<Ask, Live>["offers"] | undefined;
  /** Absent : la liste d'`offers` ne change pas d'elle-même. */
  readonly onOffers?: ((run: () => void) => () => void) | undefined;
  /** Charge le code du type (`import()`) et rend de quoi ouvrir. */
  readonly load: () => Promise<ISourceDriver<Ask, Live>["open"]>;
}

/**
 * Un pilote dont le code se charge à la demande : une console qui n'ouvre
 * aucune source de ce type n'en paie que ces quelques lignes. `prepare()`
 * charge ; ensuite `open` appelle le type dans le geste, sans rien attendre.
 */
export function lazyDriver<Ask, Live extends IConsoleSource>(
  spec: ILazyDriver<Ask, Live>,
): ISourceDriver<Ask, Live> {
  let ready: Open<Ask, Live> | null = null;
  let loading: Promise<Open<Ask, Live>> | null = null;
  const load = async (): Promise<Open<Ask, Live>> => {
    try {
      return (ready = await spec.load());
    } catch (e) {
      // Réseau coupé : la prochaine demande réessaie.
      loading = null;
      throw new SourceError("network", `« ${spec.label} » : code non chargé`, {
        cause: e,
      });
    }
  };
  return {
    label: spec.label,
    keyOf: spec.keyOf ?? (() => null),
    room: spec.room ?? (() => null),
    offers: spec.offers ?? null,
    onOffers: spec.onOffers,
    async prepare() {
      await (loading ??= load());
    },
    open(ask, host) {
      if (ready !== null) return ready(ask, host);
      return settleOnAbort(
        (loading ??= load()),
        host.signal,
        () => undefined,
      ).then((open) => open(ask, host));
    },
  };
}
