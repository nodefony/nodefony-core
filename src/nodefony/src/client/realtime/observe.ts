/**
 * observe — **socle agnostique des liaisons de vue** du client temps réel.
 *
 * Souscrire à un canal, tenir une dernière valeur, borner un journal, filtrer par
 * sévérité, se désabonner proprement : rien de tout cela n'appartient à React, à
 * Vue, à Angular ni à Svelte. Ce qui leur appartient — la SEULE chose qu'une
 * liaison a le droit de contenir — c'est la traduction *rappel + libération →
 * réactivité locale* : un `useState`, un `ref`, un `signal`, une rune.
 *
 * Chaque fonction de ce module a donc la même forme, et c'est tout le contrat :
 *
 * ```
 * observeX(client, …arguments, emit) → dispose
 * ```
 *
 * `emit` est appelé avec la valeur courante ; `dispose` coupe tout. Une liaison
 * s'écrit alors en trois lignes dans n'importe quel framework, et les onze règles
 * qui vivaient dans les hooks React — précédence de la socket fournie, cycle de
 * connexion, appariement `on`↔`subscribe`, format coalescé du journal, tailles
 * d'anneau, canal par défaut — n'existent qu'ICI.
 *
 * Pourquoi ce module existe : sans lui, porter les douze hooks vers trois autres
 * fronts donnait **quatre implémentations de la même règle**, qui divergent en
 * silence. Le dépôt l'a déjà payé — `"__state__"` était recopié en dur dans les
 * trois gabarits, et la convention de cadence avait été fabriquée à la main trois
 * fois côté navigateur avant d'être centralisée.
 *
 * Zéro dépendance à un framework de vue, zéro DOM : ce fichier tourne dans un
 * test Node comme dans un bundle navigateur.
 *
 * @module nodefony/client
 */
import { NodefonySocket } from "./NodefonySocket";
import type {
  RealtimeState,
  RealtimeIdentity,
  RealtimeReconnectInfo,
  NodefonyNotice,
  MessageStats,
} from "./NodefonySocket";
import type {
  BindAdaptiveOptions,
  AdaptiveChannelBinding,
} from "./AdaptiveRate";
import { socketSnapshot, type SocketSnapshot } from "./snapshot";
import { PLATFORM_CHANNELS } from "../../realtime/platformChannels";
import type {
  ActionsMap,
  EventNames,
  EventsMap,
} from "../../realtime/RealtimeEventMap";
import { isPlainObject } from "../../runtime/isPlainObject";
import type { IPresenceSnapshot } from "../../realtime/presenceView";
import type {
  NodefonyKernelIdentity,
  NodefonyKernelEvent,
  NodefonyKernelState,
  INodefonyKernel,
} from "../INodefonyKernel";

/** Rappel d'une liaison de vue : reçoit la valeur courante. */
export type Emit<T> = (value: T) => void;

/** Libération d'une souscription. Idempotente chez tous les observateurs de ce module. */
export type Dispose = () => void;

/**
 * Socket sur laquelle un observateur travaille. Volontairement le client
 * NON paramétré : une liaison de vue ne connaît pas les cartes d'événements
 * typées de l'application.
 */
export type ObservableClient = NodefonySocket;

/**
 * Socket qui ÉCOUTE la carte `L` — n'importe quel paramétrage de
 * {@link NodefonySocket}, dont celui que rend `NodefonySocket.fromContract<C>()`.
 *
 * C'est la forme qu'acceptent les liaisons (React, Vue, Svelte, Angular) quand
 * la socket est passée en premier argument : la carte d'écoute se lit dans le
 * TYPE de la socket, et le nom du canal comme la charge s'en déduisent — aucun
 * générique écrit à la main, aucune carte recopiée.
 */
export type ChannelSocket<L extends EventsMap> = NodefonySocket<
  EventsMap,
  L,
  ActionsMap
>;

/**
 * Charge reçue sur le canal `K` d'une socket qui écoute `L` — telle que la
 * socket la livre à `on(K, …)` (lue par `Jsonify` sous un contrat). Un nom
 * absent de la carte, possible seulement sur une socket non paramétrée, reste
 * `unknown`.
 */
export type ChannelPayload<
  L extends EventsMap,
  K extends string,
> = K extends keyof L ? L[K] : unknown;

/** Gestionnaire d'un message de canal, tel que le reçoit une liaison. */
export type ChannelHandler = (payload: unknown) => void;

/**
 * Le gestionnaire d'un hook de canal, à sa place d'argument. Les liaisons
 * décodent deux formes (socket en tête, ou nom seul) : une valeur qui n'est pas
 * une fonction à cette place est un appel mal formé, nommé ici plutôt qu'à la
 * première trame reçue.
 *
 * @param value - l'argument reçu à la place du gestionnaire.
 * @param caller - le hook appelant, cité dans l'erreur.
 * @returns le gestionnaire.
 * @throws TypeError si `value` n'est pas une fonction.
 */
export function requireChannelHandler(
  value: unknown,
  caller: string,
): ChannelHandler {
  if (!isChannelHandler(value)) {
    throw new TypeError(`${caller} : gestionnaire de message attendu.`);
  }
  return value;
}

/** Toute fonction peut recevoir une charge `unknown` : le test suffit. */
function isChannelHandler(value: unknown): value is ChannelHandler {
  return typeof value === "function";
}

/* ────────────────────────── connexion partagée ────────────────────────── */

/** Options de {@link connectShared} — le noyau, la socket déjà construite, ou l'adresse. */
export interface ConnectSharedOptions {
  /**
   * Le noyau client de l'application — la voie COMPOSÉE. La socket est celle
   * qu'il a composée (`kernel.get("realtime")`), et son cycle lui appartient :
   * c'est lui qui l'ouvre (`connectOnBoot`, `setIdentity`), jamais la liaison.
   *
   * Fourni, il l'emporte sur `client` et sur `url`. Un noyau composé SANS
   * socket (`realtime: false`) laisse la place à `client`, puis à `url`.
   */
  kernel?: INodefonyKernel | null | undefined;
  /**
   * Adresse du serveur temps réel — la voie SIMPLE. La socket partagée de cette
   * URL est fabriquée (ou réutilisée) et connectée par {@link SharedConnection.start}.
   */
  url?: string | undefined;
  /**
   * Socket déjà construite — la voie AVANCÉE, quand l'application possède son
   * cycle de connexion (c'est le cas de la console d'administration, qui
   * re-négocie la socket sur changement d'identité).
   *
   * Fournie, elle l'emporte sur `url` et son cycle n'est **pas** touché : ni
   * `connect`, ni `disconnect`.
   */
  client?: ObservableClient | undefined;
}

/** Résultat de {@link connectShared} : la socket, à qui elle appartient, et comment la démarrer. */
export interface SharedConnection {
  /** La socket à donner aux observateurs. */
  socket: ObservableClient;
  /**
   * `true` si c'est nous qui l'avons obtenue depuis l'URL — donc à nous de la
   * connecter. `false` si l'application l'a fournie : son cycle lui appartient.
   */
  owned: boolean;
  /**
   * Ouvre la connexion si elle nous appartient, sinon ne fait rien. Idempotente
   * (`connect()` est un no-op si la socket est déjà connectée ou en cours), et
   * le rejet est avalé : la reconnexion automatique prend le relais, et l'état
   * reste lisible par {@link observeState}.
   */
  start(): void;
  /**
   * Tient la socket si elle nous appartient — ouverte au premier détenteur,
   * fermée quand le dernier relâche ({@link NodefonySocket.hold}) — et rend la
   * fonction qui relâche. Socket fournie (noyau, `client`) : son cycle reste à
   * l'application, la fonction rendue ne fait rien.
   */
  hold(): () => void;
}

/**
 * Cause d'une page sans socket alors qu'un noyau est fourni — reprise TELLE
 * QUELLE par chaque liaison, pour que l'erreur dise la même chose partout.
 */
export const KERNEL_WITHOUT_SOCKET =
  "le noyau fourni n'a composé aucune socket temps réel (realtime: false) — " +
  "lui en composer une, ou donner `client` ou `url`.";

/**
 * Vrai quand un noyau est fourni sans socket temps réel, et que ni `client`
 * ni `url` n'en donnent une : aucune socket ne se résout.
 *
 * Les liaisons de vue posent alors le noyau SEUL — ses liaisons propres
 * (état, identité) n'ont pas besoin de socket — et ne lèvent qu'à l'accès à
 * la socket. {@link connectShared}, lui, lève : on lui demande une socket.
 *
 * @param opts - les options qu'on passerait à {@link connectShared}.
 * @returns `true` si aucune socket ne se résout à cause du noyau.
 */
export function kernelWithoutSocket(opts: ConnectSharedOptions): boolean {
  return (
    !!opts.kernel && !opts.kernel.get("realtime") && !opts.client && !opts.url
  );
}

/**
 * Résout la socket partagée d'une adresse — ou adopte celle qu'on lui donne —
 * et rend de quoi la démarrer sans jamais la couper.
 *
 * Trois règles tiennent dans cette fonction, et c'est pour cela qu'elle existe :
 *
 * 1. **`kernel` l'emporte sur `client`, qui l'emporte sur `url`** ; une
 *    socket fournie — directement ou par le noyau — appartient à l'application.
 * 2. **`connect()` est idempotent et son rejet est avalé** — le double montage
 *    du mode strict de React n'ouvre pas deux sockets, et un serveur absent au
 *    premier essai ne remonte pas une erreur non gérée.
 * 3. **Jamais de `disconnect()` au démontage.** La connexion appartient à la
 *    PAGE, pas au composant : couper ici tranche les requêtes en vol des autres
 *    consommateurs de la même socket partagée. C'est une régression déjà vécue.
 *
 * Recopiée dans une quatrième liaison, la règle 3 se perd — elle est en creux
 * (« ne pas faire »), donc invisible à la relecture.
 *
 * @example La voie simple, dans n'importe quel framework :
 * ```ts
 * const live = connectShared({ url: "/api/live/realtime" });
 * live.start();
 * observeChannelData(live.socket, "live:events", (e) => setDernier(e));
 * ```
 *
 * @throws si aucune socket ne se résout — ni noyau qui en porte une, ni
 *   `client`, ni `url` : l'adresse dépend de l'application, le framework n'en
 *   devine aucune.
 */
/** Relâchement d'une socket qui ne nous appartient pas : rien à rendre. */
const noRelease = (): void => {};

export function connectShared(opts: ConnectSharedOptions): SharedConnection {
  if (kernelWithoutSocket(opts)) {
    throw new Error(`connectShared : ${KERNEL_WITHOUT_SOCKET}`);
  }
  const provided = opts.kernel?.get("realtime") ?? opts.client;
  if (provided) {
    // Fournie : son cycle appartient à l'application — ni ouverture ni tenue.
    return {
      socket: provided,
      owned: false,
      start(): void {},
      hold: () => noRelease,
    };
  }
  const socket = NodefonySocket.shared({ url: opts.url });
  return {
    socket,
    owned: true,
    start(): void {
      void socket.connect().catch(() => {
        /* la reconnexion automatique prend le relais ; l'état est lisible par `observeState` */
      });
    },
    hold: () => socket.hold(),
  };
}

/* ─────────────────────────── état & identité ─────────────────────────── */

/**
 * Observe l'état de la connexion. `emit` reçoit l'état courant **immédiatement**,
 * puis à chaque transition — une liaison n'a donc rien à initialiser à part.
 */
export function observeState(
  client: ObservableClient,
  emit: Emit<RealtimeState>,
): Dispose {
  emit(client.state);
  return client.onState(emit);
}

/**
 * Observe l'identité résolue par le serveur au welcome (`null` tant qu'aucun
 * welcome n'est arrivé, et après un `disconnect()` volontaire). `emit` reçoit la
 * valeur courante immédiatement, puis à chaque (re)welcome.
 *
 * Brique du gating d'écran : `authenticated: false` → écran de connexion, sans
 * route `/auth/me`.
 */
export function observeIdentity(
  client: ObservableClient,
  emit: Emit<RealtimeIdentity | null>,
): Dispose {
  emit(client.identity);
  return client.onIdentity(emit);
}

/**
 * Observe les **tentatives de reconnexion** programmées par le back-off :
 * numéro d'essai, délai retenu, échéance absolue. De quoi rendre un compte à
 * rebours plutôt qu'un « déconnecté » muet.
 *
 * Contrairement aux autres observateurs, rien n'est émis à la souscription : une
 * tentative est un ÉVÉNEMENT, pas un état — il n'y a pas de « valeur courante »
 * à rejouer, et en inventer une afficherait un compte à rebours périmé.
 */
export function observeReconnect(
  client: ObservableClient,
  emit: Emit<RealtimeReconnectInfo>,
): Dispose {
  return client.onReconnect(emit);
}

/* ────────────────────────────── noyau client ──────────────────────────── */

/**
 * Branche un même handler sur plusieurs événements du noyau, et rend la
 * libération — idempotente, et sans effet sur un noyau terminé (`off` y est
 * inerte, `terminate()` ayant déjà tout retiré).
 */
function onKernel(
  kernel: INodefonyKernel,
  events: readonly NodefonyKernelEvent[],
  handler: () => void,
): Dispose {
  for (const event of events) kernel.on(event, handler);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const event of events) kernel.off(event, handler);
  };
}

/** Les transitions du cycle de vie du noyau, dans leur ordre. */
const KERNEL_LIFECYCLE: readonly NodefonyKernelEvent[] = [
  "onBoot",
  "onReady",
  "onTerminate",
];

/**
 * Observe l'état du noyau client (`created` → `booting` → `ready` →
 * `terminated`). `emit` reçoit l'état courant **immédiatement**, puis à chaque
 * transition.
 */
export function observeKernelState(
  kernel: INodefonyKernel,
  emit: Emit<NodefonyKernelState>,
): Dispose {
  emit(kernel.state);
  return onKernel(kernel, KERNEL_LIFECYCLE, () => emit(kernel.state));
}

/**
 * Observe l'identité DÉCLARÉE au noyau par l'application (`setIdentity`) —
 * `null` hors session. `emit` reçoit la valeur courante immédiatement, puis à
 * chaque changement de COMPTE.
 *
 * Suit la clé, pas le profil : un `setIdentity` à clé inchangée (profil
 * rafraîchi) ne réveille personne — c'est la règle d'identité du noyau
 * (ADR-0007 D9), et un profil affiché vit dans le magasin de l'application.
 * À ne pas confondre avec {@link observeIdentity}, qui rend l'identité RÉSOLUE
 * par le serveur au welcome de la socket.
 */
export function observeKernelIdentity(
  kernel: INodefonyKernel,
  emit: Emit<NodefonyKernelIdentity | null>,
): Dispose {
  emit(kernel.identity);
  return onKernel(kernel, ["onIdentityChange"], () => emit(kernel.identity));
}

/* ────────────────────────────── canaux ────────────────────────────────── */

/**
 * Observe un canal pub/sub : `emit` est appelé pour chaque message reçu.
 *
 * L'appariement `on`↔`subscribe` et `dispose`↔`unsubscribe` n'est pas réécrit
 * ici : c'est {@link NodefonySocket.channel} qui l'encapsule, et le rejouer
 * mettrait la même règle deux fois dans le cœur. L'abonnement serveur est
 * ref-compté (N observateurs du même canal = un seul abonnement réseau) et
 * rejoué à chaque reconnexion.
 */
export function observeChannel<L extends EventsMap, K extends EventNames<L>>(
  client: ChannelSocket<L>,
  channel: K,
  emit: Emit<ChannelPayload<L, K>>,
): Dispose;
export function observeChannel(
  client: ObservableClient,
  channel: string,
  emit: Emit<unknown>,
): Dispose {
  const handle = client.channel(channel);
  handle.on((payload: unknown) => emit(payload));
  handle.open();
  // `close()` libère les handlers posés par ce handle ET relâche l'abonnement.
  return () => handle.close();
}

/**
 * Observe la **dernière valeur** reçue sur un canal — le cas le plus courant
 * (dernière mesure d'un flux d'état). `emit` reçoit `initial` immédiatement,
 * puis chaque nouvelle valeur : dernier arrivé gagne.
 */
export function observeChannelData<
  L extends EventsMap,
  K extends EventNames<L>,
>(
  client: ChannelSocket<L>,
  channel: K,
  emit: Emit<ChannelPayload<L, K> | null>,
  initial?: ChannelPayload<L, K> | null,
): Dispose;
export function observeChannelData(
  client: ObservableClient,
  channel: string,
  emit: Emit<unknown>,
  initial: unknown = null,
): Dispose {
  emit(initial);
  return observeChannel(client, channel, emit);
}

/**
 * Observe la **présence** d'un canal (ADR-0025) : demande le canal, suit ses trames
 * `realtime:presence`, et `emit` reçoit l'instantané courant tout de suite
 * (`ready: false` avant la première liste), puis à chaque changement.
 *
 * L'écoute est posée AVANT la demande : la liste servie à l'acquittement ne peut pas
 * arriver sur une vue absente. `dispose` rend le canal (ref-compté) et l'écoute.
 */
export function observePresence(
  client: ObservableClient,
  channel: string,
  emit: Emit<IPresenceSnapshot>,
): Dispose {
  const off = client.onPresence(channel, emit);
  client.subscribe(channel);
  emit(client.presence(channel));
  return () => {
    off();
    client.unsubscribe(channel);
  };
}

/**
 * Observe les **statistiques** d'un canal (débit, série du VU-mètre, total),
 * rafraîchies par l'échantillonneur du client une fois par seconde. `emit`
 * reçoit l'instantané courant immédiatement, puis à chaque échantillon.
 *
 * L'instantané est un objet recréé à chaque lecture : une liaison qui exige une
 * référence stable (le store externe de React) ne doit pas s'y brancher
 * directement — c'est pourquoi le hook correspondant tient un état local.
 */
export function observeChannelStats(
  client: ObservableClient,
  channel: string,
  emit: Emit<MessageStats | null>,
): Dispose {
  const read = (): MessageStats | null =>
    client.getChannelStats(channel) ?? null;
  emit(read());
  return client.onStats(() => emit(read()));
}

/**
 * Clé de **re-liaison** d'un canal en cadence adaptative.
 *
 * Trois valeurs, et trois seulement, doivent défaire puis refaire l'abonnement :
 * le canal de base, la cadence désirée et l'interrupteur adaptatif. Ni le
 * gestionnaire, ni le reste des réglages — leur identité change à chaque rendu
 * dans la plupart des frameworks, et re-lier à chaque rendu couperait le flux en
 * boucle.
 *
 * Chaque liaison a besoin de cette clé sous une forme différente (liste de
 * dépendances React, source d'un `watch` Vue, `$effect` Svelte) ; ce qui doit
 * rester commun, c'est **ce qu'elle contient**.
 */
export function adaptiveRebindKey(
  base: string,
  desiredMs: number,
  enabled = true,
): string {
  return `${base}|${desiredMs}|${enabled ? 1 : 0}`;
}

/** Options de {@link observeAdaptiveChannel} — la cadence désirée est passée à part. */
export type AdaptiveObserveOptions = Omit<BindAdaptiveOptions, "intervalMs">;

/**
 * Observe un canal d'ÉTAT en **cadence adaptative** (AIMD piloté par le client) :
 * la cadence recule sous famine et remonte quand c'est sain, sans changement
 * serveur. `emit` reçoit chaque frame à travers les changements de cadence.
 *
 * Réservé aux canaux latest-wins : décimer un canal d'événements perd des
 * messages.
 *
 * @param desiredMs - cadence souhaitée (ms).
 * @param options - réglages AIMD ; `onRate` reste disponible pour afficher la
 *   cadence effective dans un badge.
 * @returns la poignée du binding (cadence courante, canal effectif, `dispose`).
 */
export function observeAdaptiveChannel<
  L extends EventsMap,
  K extends EventNames<L>,
>(
  client: ChannelSocket<L>,
  base: K,
  emit: Emit<ChannelPayload<L, K>>,
  desiredMs: number,
  options?: AdaptiveObserveOptions,
): AdaptiveChannelBinding;
export function observeAdaptiveChannel(
  client: ObservableClient,
  base: string,
  emit: Emit<unknown>,
  desiredMs: number,
  options: AdaptiveObserveOptions = {},
): AdaptiveChannelBinding {
  return client.adaptiveChannel(base, (...args: unknown[]) => emit(args[0]), {
    ...options,
    intervalMs: desiredMs,
  });
}

/* ────────────────────── auto-observation de la socket ─────────────────── */

// L'instantané et sa description vivent dans `snapshot.ts` (sans cycle avec
// `NodefonySocket`) ; ils restent publiés d'ici, comme avant.
export {
  socketSnapshot,
  describeSocket,
  describeCodec,
  describePresence,
  describePresenceVersion,
  describeLosses,
  describeState,
  shortenIds,
} from "./snapshot";
export type {
  SocketSnapshot,
  SocketDetailRow,
  SocketPresenceStatus,
  IPresenceReader,
} from "./snapshot";

/**
 * Observe l'instantané : `emit` reçoit la valeur courante immédiatement, puis à
 * chaque échantillon du client (une fois par seconde), à chaque changement
 * d'état et à chaque accueil qui change l'identité — les seuls moments où il
 * peut avoir bougé de façon visible.
 *
 * L'horloge est celle de l'échantillonneur DÉJÀ en place ; une liaison qui
 * poserait son propre `setInterval` ajouterait un second réveil par seconde
 * pour la même mesure.
 */
export function observeSnapshot(
  client: ObservableClient,
  emit: Emit<SocketSnapshot>,
): Dispose {
  const pousser = (): void => emit(socketSnapshot(client));
  pousser();
  const offStats = client.onStats(pousser);
  const offState = client.onState(pousser);
  // L'identité arrive avec l'accueil, APRÈS le passage à « connecté » : sans
  // cet écouteur, l'instantané la montrerait absente jusqu'au prochain
  // échantillon — et il n'y en a pas sur une socket qui se tait.
  const offIdentity = client.onIdentity(pousser);
  return () => {
    offStats();
    offState();
    offIdentity();
  };
}

/* ─────────────────────────── journal & notices ────────────────────────── */

/** Options de {@link observeSyslog}. */
export interface ObserveSyslogOptions {
  /** Taille max de l'anneau (les plus anciennes lignes sont évincées). Défaut 500. */
  max?: number | undefined;
  /** Ne garder que ces sévérités (ex. `["ERROR", "CRITIC"]`). Toutes par défaut. */
  severities?: string[] | undefined;
  /** Canal source. Défaut : le canal de journaux de la plateforme. */
  channel?: string | undefined;
}

/** Taille par défaut de l'anneau du journal. */
const SYSLOG_RING_DEFAULT = 500;

/** Taille par défaut de l'anneau des notices. */
const NOTICE_RING_DEFAULT = 50;

/**
 * Observe le **journal du serveur** : anneau borné, filtre de sévérité, et
 * surtout le format **coalescé** du canal (`{ logs: Pdu[], dropped }`) autant que
 * l'entrée unique. `emit` reçoit le tableau complet à chaque changement — une
 * nouvelle référence, directement affichable.
 *
 * Le format coalescé est du **protocole serveur** : le décoder dans une liaison
 * de vue, c'est le redécoder dans les trois suivantes. C'est la pire des règles
 * qui vivaient côté React.
 *
 * Le canal par défaut vient de la table des canaux de plateforme — jamais d'une
 * chaîne écrite en clair, que le prochain renommage laisserait derrière lui.
 */
export function observeSyslog(
  client: ObservableClient,
  emit: Emit<unknown[]>,
  opts: ObserveSyslogOptions = {},
): Dispose {
  const {
    max = SYSLOG_RING_DEFAULT,
    severities,
    channel = PLATFORM_CHANNELS.syslog,
  } = opts;
  let entries: unknown[] = [];
  emit(entries);
  return observeChannel(client, channel, (payload) => {
    const incoming: unknown[] =
      isPlainObject(payload) && Array.isArray(payload.logs)
        ? payload.logs
        : [payload];
    // Une entrée sans sévérité textuelle (`null` compris) ne passe pas un
    // filtre de sévérité — avant, un `null` dans le lot levait un TypeError.
    const kept = severities
      ? incoming.filter(
          (entry) =>
            isPlainObject(entry) &&
            typeof entry.severity === "string" &&
            severities.includes(entry.severity),
        )
      : incoming;
    if (kept.length === 0) return;
    const next = entries.concat(kept);
    entries = next.length > max ? next.slice(-max) : next;
    emit(entries);
  });
}

/**
 * Observe les **notices normalisées** du client : criticités qui cassent le temps
 * réel (codes de fermeture RFC 6455 interprétés), erreurs poussées par le
 * serveur, rétablissement de connexion. `emit` est appelé pour CHAQUE notice —
 * de quoi brancher un centre de notifications.
 *
 * À monter **une seule fois** par page, sans quoi les notifications se dupliquent.
 */
export function observeNotices(
  client: ObservableClient,
  emit: Emit<NodefonyNotice>,
): Dispose {
  return client.onNotice(emit);
}

/** Options de {@link observeNoticeLog}. */
export interface ObserveNoticeLogOptions {
  /** Taille max de l'anneau (les plus anciennes notices sont évincées). Défaut 50. */
  max?: number | undefined;
  /** Ne garder que ces sources (ex. `["realtime"]`). Toutes par défaut. */
  sources?: NodefonyNotice["source"][] | undefined;
}

/**
 * Observe un **historique borné** des dernières notices, filtrable par source :
 * un journal léger des incidents temps réel, distinct des notifications
 * éphémères. `emit` reçoit le tableau complet à chaque changement.
 */
export function observeNoticeLog(
  client: ObservableClient,
  emit: Emit<NodefonyNotice[]>,
  opts: ObserveNoticeLogOptions = {},
): Dispose {
  const { max = NOTICE_RING_DEFAULT, sources } = opts;
  let notices: NodefonyNotice[] = [];
  emit(notices);
  return observeNotices(client, (notice) => {
    if (sources && !sources.includes(notice.source)) return;
    const next = notices.concat(notice);
    notices = next.length > max ? next.slice(-max) : next;
    emit(notices);
  });
}
