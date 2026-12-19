/**
 * `INodefonyKernel` — contrat du kernel client isomorphe de Nodefony (ADR-0007).
 *
 * Le `NodefonyKernel` est le chef d'orchestre de la couche **INFRA** d'une app front
 * (composition des services techniques, lifecycle navigateur, observabilité,
 * cycle d'identité). Il ne possède JAMAIS le rendu, le routing ni l'état métier
 * (React/Vue/Angular + stores restent maîtres de la vue) — clause anti-dérive
 * ADR-0007 D1.
 *
 * Ce fichier EST la spécification : toute évolution de surface passe par un
 * nouvel ADR. Il est réexporté par `nodefony/client` depuis que la console
 * d'administration l'exerce (ADR-0007 D11.4) ; `src/tests/clientSurfaceExercised.test.ts`
 * garde que toute interface publiée reste exercée.
 *
 * @module nodefony/client
 */
import type Syslog from "../syslog/Syslog";
import type {
  NodefonySocket,
  NodefonySocketOptions,
} from "./realtime/NodefonySocket";

/**
 * États du kernel client, ordonnés et non régressifs (symétrie nominale avec les
 * lifecycle flags du Kernel serveur — `booted`/`ready`/… — sans en singer la
 * sémantique process).
 */
export type NodefonyKernelState =
  "created" | "booting" | "ready" | "terminated";

/**
 * Événements émis par le kernel client.
 *
 * Mêmes noms nominaux que les hooks du Kernel serveur quand le sens est le même
 * (`onBoot`/`onReady`/`onTerminate`) ; les événements propres au navigateur
 * (`onIdentityChange`, `onVisibility`, `onOnline`) n'ont volontairement pas
 * d'équivalent back.
 *
 * - `onBoot` — composition faite (`boot()` appelé).
 * - `onReady` — services connectés (socket ouverte, ou opt-out realtime).
 * - `onIdentityChange` — l'identité runtime a changé (login/logout/bascule de
 *   compte). Le kernel a DÉJÀ re-négocié la socket quand l'app reçoit cet
 *   événement (anti-élévation de privilège, ADR-0007 D9) : il ne reste à
 *   l'application qu'à purger ses propres caches scopés.
 * - `onVisibility` — `document.visibilitychange`.
 * - `onOnline` — bascule `online`/`offline` du navigateur.
 * - `onTerminate` — page en cours de déchargement (`pagehide`, best-effort).
 */
export type NodefonyKernelEvent = keyof NodefonyKernelEvents;

/**
 * Carte FERMÉE des événements du noyau : nom → arguments reçus par le handler.
 *
 * Ces six noms sont RÉSERVÉS au noyau : il est seul à les émettre. Une
 * application les écoute (`kernel.on`), elle ne les publie jamais — un faux
 * `onTerminate` ou un faux `onIdentityChange` tromperait tous ceux qui s'y
 * fient pour libérer leurs ressources ou purger leurs caches. `kernel.fire` le
 * refuse au compilateur, et lève à l'exécution pour le code non typé.
 */
export interface NodefonyKernelEvents {
  /** Composition faite, `boot()` appelé. */
  onBoot: [kernel: INodefonyKernel];
  /** Services connectés (socket ouverte, ou opt-out realtime). */
  onReady: [kernel: INodefonyKernel];
  /** L'identité a changé ; la socket a DÉJÀ été re-négociée (D9). */
  onIdentityChange: [
    identity: NodefonyKernelIdentity | null,
    previous: NodefonyKernelIdentity | null,
  ];
  /** `true` quand la page est de nouveau à l'écran. */
  onVisibility: [visible: boolean];
  /** `true` quand le navigateur repasse en ligne. */
  onOnline: [online: boolean];
  /** Page en cours de déchargement — dernier événement du noyau. */
  onTerminate: [kernel: INodefonyKernel];
}

/**
 * Registre OUVERT des événements de l'APPLICATION sur le bus du noyau : nom →
 * tuple des arguments.
 *
 * Vide par défaut, complété par **augmentation de module** — la même mécanique
 * que {@link NodefonyKernelServices}. Un nom déjà pris par le noyau
 * ({@link NodefonyKernelEvents}) y est ignoré : ni émissible ni retypable.
 *
 * @example
 * ```typescript
 * declare module "nodefony/client" {
 *   interface NodefonyAppEvents {
 *     onCartChange: [count: number];
 *   }
 * }
 * kernel.on("onCartChange", (count) => badge.update(count)); // count: number
 * kernel.fire("onCartChange", 3);
 * ```
 */
export interface NodefonyAppEvents {}

/** Nom d'un événement d'application — tout nom déclaré hors de ceux du noyau. */
export type NodefonyAppEvent = Exclude<
  keyof NodefonyAppEvents,
  NodefonyKernelEvent
>;

/** Tout nom qui circule sur le bus du noyau : réservé au noyau, ou d'application. */
export type NodefonyBusEvent = NodefonyKernelEvent | NodefonyAppEvent;

/** Arguments que reçoit le handler d'un événement du bus. */
export type NodefonyEventArgs<K extends NodefonyBusEvent> = Extract<
  K extends NodefonyKernelEvent
    ? NodefonyKernelEvents[K]
    : K extends keyof NodefonyAppEvents
      ? NodefonyAppEvents[K]
      : never,
  readonly unknown[]
>;

/** Handler d'un événement du bus, typé par son nom. */
export type NodefonyEventHandler<K extends NodefonyBusEvent> = (
  ...args: NodefonyEventArgs<K>
) => void;

/**
 * Identité runtime déclarée par l'application au kernel.
 *
 * `key` est une **clé stable de compte** — et elle seule décide d'un « vrai
 * changement » au sens ADR-0007 D9. Ce n'est pas un détail de forme : la garde
 * qui protège contre l'élévation de privilège compare des clés, jamais des
 * objets. Un profil rafraîchi (mêmes droits, nouvel objet) ne doit PAS couper la
 * socket ; une bascule de compte le doit toujours.
 *
 * `data` reste à l'usage de l'application (profil, rôles, ce qu'elle veut
 * retrouver dans le handler) — le kernel ne l'interprète jamais.
 */
export interface NodefonyKernelIdentity {
  /** Clé stable du compte — l'unique critère du re-handshake (D9). */
  readonly key: string;
  /** Charge libre, opaque au kernel. */
  readonly data?: unknown;
}

/**
 * Registre TYPÉ des services techniques portés par le kernel client.
 *
 * Extensible par **augmentation de module** (même mécanique que le registre de
 * config `NodefonyModuleConfig` back, ADR-0006) : un module/une app déclare ses
 * services sans jamais modifier ce contrat.
 *
 * `realtime` est typé sur la **classe** `NodefonySocket`, pas sur l'interface
 * `IRealtimeSocket` : c'est la correction du premier défaut relevé par #41. Le
 * consommateur publié du registre est `NodefonyProvider`, dont la prop `client`
 * exige la classe ; et `IRealtimeSocket` n'a ni `connect`, ni `disconnect`, ni
 * `state`, ni `identity` — le contrat ne savait donc pas exprimer le
 * re-handshake de sa propre décision D9. Un registre nomme des services
 * composés, pas des abstractions : l'affaiblir n'achetait rien et imposait une
 * conversion de type forcée à chaque lecture.
 *
 * @example
 * ```typescript
 * declare module "nodefony/client" {
 *   interface NodefonyKernelServices {
 *     api?: MyApiClient;
 *   }
 * }
 * ```
 */
export interface NodefonyKernelServices {
  /** La socket Nodefony de l'app (multiplexage de canaux, isomorphe). */
  realtime?: NodefonySocket;
}

/**
 * Points d'entrée OPTIONNELS par lesquels le noyau client prévient un service
 * composé de son démarrage et de son arrêt.
 *
 * Le contrat est **structurel** : aucun héritage n'est demandé, aucune méthode
 * n'est obligatoire. Le noyau regarde, au moment d'appeler, si le service porte
 * la méthode ; un service qui n'en déclare aucune ne coûte rien. Le vocabulaire
 * est celui du noyau serveur et de `Service` quand le sens est le même :
 * `onBoot` / `onTerminate` pour les étapes du cycle, `clean()` pour la
 * libération — si bien qu'un `Service` du cœur composé tel quel est libéré
 * sans rien écrire.
 *
 * Le cycle, tel que {@link INodefonyKernel.boot} et
 * {@link INodefonyKernel.terminate} le déroulent :
 *
 * 1. **Démarrage** — après l'événement `onBoot` du noyau, chaque service reçoit
 *    `onBoot(kernel)` dans l'ordre de son ENREGISTREMENT, et le noyau ATTEND
 *    qu'il ait fini avant de passer au suivant puis d'ouvrir la socket : quand
 *    `onReady` est émis, les services sont prêts. Un service enregistré après
 *    cette étape reçoit son `onBoot` aussitôt, sans être attendu.
 * 2. **Arrêt** — après l'événement `onTerminate` du noyau, en ordre INVERSE :
 *    `onTerminate(kernel)` pour chaque service qui a reçu `onBoot`, puis
 *    `clean()` pour CHAQUE service enregistré, démarré ou non — il peut tenir
 *    une ressource depuis sa construction. Rien n'est attendu : sur `pagehide`,
 *    le navigateur n'accorde aucun délai. Un `onTerminate` asynchrone retarde
 *    seulement le `clean()` de SON service, jamais celui des autres.
 * 3. **Remplacement** — `set()` d'une autre instance sous un nom déjà pris
 *    arrête l'ancienne (`onTerminate` si elle était démarrée, puis `clean()`)
 *    et démarre la nouvelle si le noyau a déjà démarré ses services.
 *
 * Un point d'entrée qui lève, ou dont la promesse est rejetée, est journalisé
 * en `ERROR` dans {@link INodefonyKernel.syslog}, en nommant le service et le
 * point d'entrée ; les autres services sont appelés quand même.
 *
 * La socket `realtime` n'entre PAS dans ce cycle : partagée par URL avec
 * d'autres consommateurs (la barre de debug), elle est connectée et déconnectée
 * par le noyau lui-même, et jamais libérée par lui.
 *
 * @example
 * ```typescript
 * class Cart implements INodefonyKernelService {
 *   #timer: ReturnType<typeof setInterval> | null = null;
 *   onBoot(kernel: INodefonyKernel): void {
 *     this.#timer = setInterval(() => this.refresh(kernel), 30_000);
 *   }
 *   refresh(kernel: INodefonyKernel): void {
 *     kernel.syslog.log("panier rafraîchi", "DEBUG");
 *   }
 *   clean(): void {
 *     if (this.#timer !== null) clearInterval(this.#timer);
 *     this.#timer = null;
 *   }
 * }
 * kernel.set("cart", new Cart());
 * ```
 */
export interface INodefonyKernelService {
  /**
   * Le noyau démarre — le service ouvre ce dont il a besoin. Attendu par le
   * noyau avant `onReady` : un travail long se lance sans être rendu.
   */
  onBoot?(kernel: INodefonyKernel): void | Promise<void>;
  /**
   * Le noyau s'arrête — dernier mot du service (vider un tampon, prévenir le
   * serveur). Best-effort : jamais attendu par le noyau.
   */
  onTerminate?(kernel: INodefonyKernel): void | Promise<void>;
  /** Libère les ressources du service (minuteurs, écouteurs, connexions). */
  clean?(): void | Promise<void>;
}

/**
 * Options de `new NodefonyKernel()`.
 *
 * Tout est facultatif : un kernel sans option est légal et ne compose rien —
 * l'opt-in est strict (ADR-0007 D7), le kernel compose, il n'impose pas.
 */
export interface NodefonyKernelOptions {
  /**
   * Nom du kernel — sert de `msgid` dans les journaux client.
   *
   * @defaultValue `"CLIENT KERNEL"`
   */
  name?: string;
  /**
   * La socket de l'application. Trois formes, par DX décroissante :
   * une instance déjà composée, les options d'une socket partagée
   * (`NodefonySocket.shared`), ou `false`/absent pour ne pas en avoir.
   */
  realtime?: NodefonySocket | NodefonySocketOptions | false;
  /**
   * Ponter les événements du navigateur (`visibilitychange`, `online`/`offline`,
   * `pagehide`) sur les événements du kernel.
   *
   * @defaultValue `true` quand un document est présent
   */
  browserEvents?: boolean;
  /**
   * Ouvrir la socket au `boot()`.
   *
   * À passer `false` quand la socket est **authentifiée** : c'est alors le login
   * qui l'ouvre, par `setIdentity()`, et ouvrir au démarrage produirait une
   * connexion anonyme qui n'a rien à faire là. Le cas s'est présenté au premier
   * portage réel — la console d'administration n'ouvre sa socket qu'une fois
   * l'utilisateur connu.
   *
   * @defaultValue `true`
   */
  connectOnBoot?: boolean;
  /**
   * Annoncer le kernel dans la console du navigateur au `boot()`.
   *
   * Trois états, et le défaut s'adapte tout seul :
   *
   * - **en développement** (`import.meta.env.DEV` posé par le bundler) — un badge
   *   sur une ligne, puis un groupe REPLIÉ avec les services composés, l'adresse
   *   et l'état de la socket, l'identité courante ;
   * - **partout ailleurs** — le badge seul. Savoir que le noyau tourne suffit à
   *   diagnostiquer ; le reste est du bruit dans la console de l'utilisateur ;
   * - `false` — rien du tout.
   *
   * `true` force le détail quel que soit le mode. L'absence de preuve de
   * développement est traitée comme la production : se taire à tort ne coûte
   * qu'une ligne, parler à tort pollue la console de tout le monde.
   *
   * @defaultValue le mode détecté
   */
  banner?: boolean;
}

/**
 * Contrat du kernel client isomorphe (ADR-0007 D2 — surface v1, volontairement
 * minimale : chaque méthode publiée est une promesse SemVer).
 *
 * Construit par `new NodefonyKernel()` — jamais un singleton de module
 * (testabilité, HMR-safe). Chaque primitive du Core reste utilisable NUE sans
 * kernel (opt-in strict, ADR-0007 D7).
 */
export interface INodefonyKernel {
  // ── Composition — registre de services nommés, typé par augmentation ──────
  /** Récupère un service enregistré (ou `undefined` s'il n'est pas composé). */
  get<K extends keyof NodefonyKernelServices>(
    name: K,
  ): NodefonyKernelServices[K] | undefined;
  /**
   * Enregistre un service sous son nom contractuel. S'il déclare les points
   * d'entrée de {@link INodefonyKernelService}, le noyau l'intègre à son cycle
   * — démarré aussitôt si les services le sont déjà ; une autre instance
   * remplacée sous le même nom est arrêtée puis libérée.
   */
  set<K extends keyof NodefonyKernelServices>(
    name: K,
    svc: NodefonyKernelServices[K],
  ): void;
  /** Teste la présence d'un service (nom libre, y compris hors contrat). */
  has(name: string): boolean;

  // ── Lifecycle (ADR-0007 D5) ────────────────────────────────────────────────
  /**
   * Démarre le noyau (idempotent) : émet `onBoot`, appelle `onBoot` de chaque
   * service dans l'ordre d'enregistrement en l'attendant
   * ({@link INodefonyKernelService}), connecte la socket, puis émet `onReady`.
   */
  boot(): Promise<void>;
  /**
   * Arrête le noyau (idempotent, best-effort sur `pagehide`) : émet
   * `onTerminate`, appelle `onTerminate` puis `clean()` des services en ordre
   * inverse sans les attendre, et déconnecte la socket.
   */
  terminate(): Promise<void>;
  /** État courant du kernel — jamais régressif. */
  readonly state: NodefonyKernelState;

  // ── Identité (ADR-0007 D9) ─────────────────────────────────────────────────
  /**
   * Déclare l'identité runtime courante — c'est l'application qui la connaît
   * (login, logout, bascule de compte), le kernel qui en tire les conséquences.
   *
   * Sur un **vrai** changement de clé, et lui seul, le kernel re-négocie la
   * socket puis émet `onIdentityChange`. Sans cette porte d'entrée, D9 resterait
   * une intention : le kernel n'a aucun moyen d'apprendre qu'un login a eu lieu.
   */
  setIdentity(identity: NodefonyKernelIdentity | null): void;
  /** Identité runtime courante, telle que l'application l'a déclarée. */
  readonly identity: NodefonyKernelIdentity | null;

  // ── Événements ─────────────────────────────────────────────────────────────
  /**
   * Abonne un handler à un événement du bus — du noyau ou de l'application
   * (API `Event` du Core, chaînable). Les arguments sont typés par le nom.
   */
  on<K extends NodefonyBusEvent>(
    event: K,
    handler: NodefonyEventHandler<K>,
  ): this;
  /**
   * Retire un handler abonné par `on` (chaînable).
   *
   * Sans effet sur un kernel terminé : `terminate()` a déjà retiré tous les
   * handlers, et un composant démonté APRÈS le `pagehide` doit pouvoir se
   * désabonner sans lever. C'est ce membre qui permet à une liaison de vue de
   * suivre l'état ou l'identité du kernel sans fuir un handler par montage.
   */
  off<K extends NodefonyBusEvent>(
    event: K,
    handler: NodefonyEventHandler<K>,
  ): this;
  /**
   * Publie un événement d'APPLICATION sur le bus du noyau, de façon synchrone.
   *
   * Les noms du noyau ({@link NodefonyKernelEvents}) sont refusés : au
   * compilateur, et à l'exécution par une `TypeError` — seul le noyau dit qu'il
   * démarre, change d'identité ou se termine. Sans effet sur un noyau terminé.
   *
   * @returns `true` si au moins un handler a reçu l'événement
   * @throws TypeError Si le nom est réservé au noyau
   */
  fire<K extends NodefonyAppEvent>(
    event: K,
    ...args: NodefonyEventArgs<K>
  ): boolean;

  // ── Observabilité (ADR-0007 D8) ────────────────────────────────────────────
  /**
   * Journal client de série (`Pdu` isomorphes — corrélables au back par
   * `requestId`).
   *
   * L'ADR-0007 nommait ce membre `log`. Le nom ne pouvait pas tenir : tout
   * `Service` Nodefony porte déjà `log(...)` comme **méthode d'écriture**, et le
   * kernel client en est un — une propriété du même nom masquait le geste
   * d'écriture de toute la lignée. `syslog` est le nom que le framework donne
   * partout ailleurs à ce même objet (`Service.syslog`, `kernel.syslog`) :
   * l'isomorphisme, c'est le même modèle mental des deux côtés du fil.
   */
  readonly syslog: Syslog;
}
