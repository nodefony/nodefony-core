/**
 * `NodefonyKernel` — implémentation du kernel client isomorphe (ADR-0007).
 *
 * Le pendant navigateur du `Kernel` serveur : il compose les services techniques
 * d'une application front, porte son cycle de vie, son observabilité et son cycle
 * d'identité. Il ne possède **jamais** le rendu, le routing ni l'état métier
 * (clause anti-dérive D1) — React/Vue/Angular restent maîtres de la vue.
 *
 * Il **compose** un {@link Service} du cœur plutôt que d'en hériter, et ce choix
 * s'est décidé au compilateur : `Service.get`/`set` sont la façade du container
 * d'injection, dont la sémantique est « n'importe quel objet sous n'importe quel
 * nom » (`get<T>(name: string): T | null`), tandis que le registre du kernel est
 * **typé et fermé** par le contrat (`get(name): NodefonyKernelServices[K]`).
 * Hériter revenait à resserrer une méthode publique de la classe de base — TS2416,
 * et le refus dit une vérité de conception : deux mécanismes différents portaient
 * le même nom. La composition garde les briques isomorphes du cœur (bus
 * d'événements, `Syslog`) sans exposer une surface qui n'est pas celle du contrat.
 *
 * Le budget bundle n'augmente pas de ce fait : `Service` et `Syslog` sont déjà
 * publiés par `nodefony/client`.
 *
 * @module nodefony/client
 */
import Service from "../Service";
import type Syslog from "../syslog/Syslog";
import { NodefonySocket } from "./realtime/NodefonySocket";
import { describeCodec } from "./realtime/snapshot";
import {
  announceKernel,
  consoleDetails,
  exposeKernel,
  isVerbose,
} from "./announce";
import type {
  NodefonyAppEvent,
  NodefonyBusEvent,
  NodefonyEventArgs,
  NodefonyEventHandler,
  NodefonyKernelIdentity,
  NodefonyKernelEvent,
  NodefonyKernelOptions,
  NodefonyKernelState,
  INodefonyKernel,
  INodefonyKernelService,
  NodefonyKernelServices,
} from "./INodefonyKernel";

/**
 * Les noms réservés au noyau, vérifiés à l'exécution par {@link NodefonyKernel.fire}.
 *
 * Un enregistrement typé plutôt qu'un `Set` : le compilateur exige ainsi les
 * six noms, et un événement ajouté au noyau sans être réservé ici ne compile pas.
 * Six clés, lecture ponctuelle — l'objet littéral suffit.
 */
const RESERVED_EVENTS: Readonly<Record<NodefonyKernelEvent, true>> =
  Object.freeze({
    onBoot: true,
    onReady: true,
    onIdentityChange: true,
    onVisibility: true,
    onOnline: true,
    onTerminate: true,
  });

/** Un débranchement de listener navigateur, mémorisé pour être défait. */
type Unbind = () => void;

/** Les points d'entrée de cycle qu'un service composé PEUT déclarer. */
type ServiceHook = keyof INodefonyKernelService;

/**
 * Le service exclu du cycle des services : la socket est partagée par URL
 * (`NodefonySocket.shared`) avec d'autres consommateurs — la barre de debug —,
 * et son cycle est porté par le noyau lui-même (`connect` au boot,
 * `disconnect` à l'arrêt). La libérer couperait les autres.
 */
const REALTIME = "realtime";

/**
 * Kernel client — se construit par `new`, comme {@link NodefonySocket} et
 * `NodefonySse` : jamais un singleton de module (testabilité, HMR-safe : un
 * module réévalué par Vite dédoublerait un singleton, gotcha vécu sur le
 * contexte React de Studio), et plusieurs kernels coexistent en test.
 *
 * @example
 * ```typescript
 * const kernel = new NodefonyKernel({ realtime: { url: "/nodefony/realtime" } });
 * await kernel.boot();
 * kernel.setIdentity({ key: user.id });
 * ```
 */
export class NodefonyKernel implements INodefonyKernel {
  /** Journal client de série — `Pdu` isomorphes, corrélables au back. */
  readonly syslog: Syslog;

  /** Bus d'événements et journal du cœur — la brique isomorphe, pas une copie. */
  readonly #service: Service;
  /** Options de composition, relues au `boot()` — le constructeur ne connecte rien. */
  readonly #options: NodefonyKernelOptions;

  #state: NodefonyKernelState = "created";
  #identity: NodefonyKernelIdentity | null = null;
  /**
   * Promesse du `boot()` en cours — c'est ELLE qui rend l'appel idempotent, y
   * compris pour deux appels concurrents : le second attend le premier au lieu
   * de composer une seconde fois.
   */
  #booting: Promise<void> | null = null;
  /**
   * Registre des services composés. `null` tant que rien n'est enregistré (règle
   * perf : pas de structure allouée « au cas où »). Une `Map` et non un objet
   * sans prototype : le cycle des services suit l'ordre d'ENREGISTREMENT, que
   * seule la `Map` garantit pour toute clé — un objet range d'abord les clés
   * numériques (`"2"` avant `"api"`), quel que soit leur ordre d'arrivée.
   */
  #services: Map<string, unknown> | null = null;
  /**
   * Services qui ont reçu `onBoot` — eux seuls recevront `onTerminate`.
   * `null` tant que l'étape des services n'est pas ouverte : c'est aussi le
   * drapeau qui dit à `set()` de démarrer un service enregistré en retard.
   * Un `Set` d'instances : un service remplacé sous le même nom n'hérite pas
   * de l'état de son prédécesseur.
   */
  #started: Set<unknown> | null = null;
  /**
   * Instant de chaque transition du cycle — quatre `Date.now()` par vie de
   * noyau. Les outils de la page arrivent souvent APRÈS les faits : seul le
   * noyau peut dater ce qui s'est passé avant eux.
   */
  readonly #timeline: Partial<Record<NodefonyKernelState, number>> = {
    created: Date.now(),
  };
  /** Retire la sonde publiée pour les outils de la page (barre de debug). */
  #unexpose: () => void = () => undefined;
  /**
   * Débranchements des listeners navigateur. `null` tant qu'aucun n'est posé —
   * un kernel monté en test, ou hors document, n'en pose aucun.
   */
  #unbind: Unbind[] | null = null;
  /** Retire le handle de console — posé par la bannière, libéré à la mort. */
  #disposeHandle: Unbind | null = null;

  constructor(options: NodefonyKernelOptions = {}) {
    this.#options = options;
    // `Service` fabrique son propre `Syslog` quand aucun container ne lui en
    // fournit : le journal du kernel est donc celui du cœur, pas un doublon.
    this.#service = new Service(options.name ?? "CLIENT KERNEL");
    this.syslog = this.#service.syslog as Syslog;
    // La composition a lieu ICI, pas au `boot()` : une application câble ses
    // magasins sur les services du kernel AVANT de le démarrer — le portage de
    // la console d'administration l'a montré, elle a besoin de la socket pour
    // construire son centre de notifications et son client d'API. Composer
    // n'ouvre rien : `NodefonySocket.shared()` fabrique, `boot()` connecte.
    // L'annonce est posée AVANT la composition, et c'est ce qui lui donne son
    // nom : `#composeRealtime` fabrique la socket, qui s'annonce elle aussi
    // (ADR-0007 D7 révisé — le diagnostic ne se compose pas). Le badge ne sort
    // qu'une fois par page ; le noyau doit donc parler le premier, sinon c'est
    // le badge générique de la socket que le développeur verrait.
    this.#disposeHandle = announceKernel(this, this.name, this.#options.banner);
    this.#composeRealtime();
    // La sonde des outils de la page (barre de debug), en développement
    // seulement : le même diagnostic que la console, sans le recopier.
    const opts = this.#options;
    this.#unexpose = exposeKernel({
      kernel: this,
      name: this.name,
      createdAt: this.#timeline.created ?? Date.now(),
      timeline: () => ({ ...this.#timeline }),
      options: {
        connectOnBoot: String(opts.connectOnBoot ?? true),
        browserEvents: String(opts.browserEvents ?? "auto"),
        banner: String(opts.banner ?? "auto"),
        realtime:
          opts.realtime === false || opts.realtime === undefined
            ? "aucun"
            : opts.realtime instanceof NodefonySocket
              ? "socket fournie"
              : "composée par le noyau",
      },
      rows: () => this.#detailRows(),
    });
  }

  // ── Composition ────────────────────────────────────────────────────────────

  /**
   * Récupère un service composé, typé par le registre.
   *
   * Rend `undefined` pour un service absent — le registre est décrit par des
   * propriétés optionnelles, si bien que `kernel.get("realtime")` est de type
   * `NodefonySocket | undefined` et nourrit `<NodefonyProvider client={…}>` sans
   * la moindre conversion de type forcée.
   */
  get<K extends keyof NodefonyKernelServices>(
    name: K,
  ): NodefonyKernelServices[K] | undefined {
    if (!this.#services) return undefined;
    return this.#services.get(name) as NodefonyKernelServices[K];
  }

  /**
   * Enregistre un service sous son nom contractuel, et l'intègre au cycle des
   * services ({@link INodefonyKernelService}).
   *
   * Une AUTRE instance déjà enregistrée sous ce nom est arrêtée puis libérée :
   * le registre en était responsable, et la remplacer sans un mot laisserait
   * ses minuteurs et ses écouteurs vivre jusqu'à la fin de la page. Si les
   * services sont déjà démarrés, le nouveau reçoit son `onBoot` aussitôt —
   * sans cela il ne le recevrait jamais. Sans effet sur un noyau terminé : il
   * n'arrêterait plus ce qu'on lui confie.
   */
  set<K extends keyof NodefonyKernelServices>(
    name: K,
    svc: NodefonyKernelServices[K],
  ): void {
    if (this.#state === "terminated") return;
    const services = (this.#services ??= new Map<string, unknown>());
    const previous = services.get(name);
    services.set(name, svc);
    if (name === REALTIME || previous === svc) return;
    if (previous !== undefined) this.#stopService(name, previous);
    if (this.#started !== null) this.#startLate(name, svc);
  }

  /** Teste la présence d'un service — nom libre, y compris hors contrat. */
  has(name: string): boolean {
    return this.#services?.get(name) !== undefined;
  }

  // ── Cycle des services (#917) ──────────────────────────────────────────────

  /**
   * Appelle un point d'entrée s'il est déclaré — le contrat est structurel,
   * on regarde au moment d'appeler. `Reflect` plutôt qu'une conversion de
   * type : le service est `unknown` pour le registre, et le doit rester.
   *
   * @returns ce que rend le point d'entrée, ou `undefined` s'il est absent
   * @throws ce que lève le point d'entrée — à l'appelant de le journaliser
   */
  #call(svc: unknown, hook: ServiceHook): unknown {
    if (svc === null || (typeof svc !== "object" && typeof svc !== "function"))
      return undefined;
    const fn: unknown = Reflect.get(svc, hook);
    if (typeof fn !== "function") return undefined;
    return Reflect.apply(fn, svc, hook === "clean" ? [] : [this]);
  }

  /**
   * Journalise l'échec d'un point d'entrée, en nommant le service : sans le
   * nom, une erreur de cycle ne se rattache à rien dans la console.
   */
  #hookFailed(name: string, hook: ServiceHook, e: unknown): void {
    const reason = e instanceof Error ? e.message : String(e);
    this.syslog.log(
      `service « ${name} » : ${hook} a échoué — ${reason}`,
      "ERROR",
    );
  }

  /**
   * Appelle un point d'entrée SANS l'attendre, et rattrape tout : une levée
   * synchrone comme une promesse rejetée finissent au journal, jamais en
   * `unhandledrejection` dans la page.
   *
   * @returns la promesse du point d'entrée s'il en rend une, sinon `null`
   */
  #callDetached(
    name: string,
    svc: unknown,
    hook: ServiceHook,
  ): Promise<void> | null {
    let result: unknown;
    try {
      result = this.#call(svc, hook);
    } catch (e) {
      this.#hookFailed(name, hook, e);
      return null;
    }
    if (!(result instanceof Promise)) return null;
    return result.then(
      () => undefined,
      (e: unknown) => this.#hookFailed(name, hook, e),
    );
  }

  /**
   * Démarre les services dans l'ordre d'enregistrement, chacun ATTENDU avant
   * le suivant — un service peut compter sur ceux enregistrés avant lui.
   *
   * La `Map` est parcourue vivante : un service enregistré PENDANT l'étape
   * (par un `onBoot`) est démarré aussitôt par `set()`, et marqué ; le
   * parcours le saute. Un `terminate()` arrivé pendant un `onBoot` arrête
   * l'étape : les services suivants ne démarrent pas.
   *
   * @returns `false` si le noyau a été terminé pendant l'étape — le démarrage
   *   s'arrête là, l'état ne régresse jamais
   */
  async #startServices(): Promise<boolean> {
    const started = (this.#started ??= new Set<unknown>());
    const services = this.#services;
    if (!services) return this.#state === "booting";
    for (const [name, svc] of services) {
      if (this.#state !== "booting") return false;
      if (name === REALTIME || started.has(svc)) continue;
      started.add(svc);
      try {
        await this.#call(svc, "onBoot");
      } catch (e) {
        this.#hookFailed(name, "onBoot", e);
      }
    }
    return this.#state === "booting";
  }

  /** Démarre un service enregistré après l'ouverture de l'étape — sans l'attendre. */
  #startLate(name: string, svc: unknown): void {
    this.#started?.add(svc);
    void this.#callDetached(name, svc, "onBoot");
  }

  /**
   * Arrête un service : `onTerminate` s'il avait démarré, puis `clean()`.
   * Un `onTerminate` asynchrone retarde le `clean()` de CE service — on ne
   * libère pas ce qu'il est encore en train de vider —, jamais celui des autres.
   */
  #stopService(name: string, svc: unknown): void {
    const pending = this.#started?.delete(svc)
      ? this.#callDetached(name, svc, "onTerminate")
      : null;
    if (pending === null) void this.#callDetached(name, svc, "clean");
    else void pending.then(() => this.#callDetached(name, svc, "clean"));
  }

  /** Arrête tous les services, en ordre INVERSE de leur enregistrement. */
  #stopServices(): void {
    if (!this.#services) return;
    const names = [...this.#services.keys()];
    for (let i = names.length - 1; i >= 0; i -= 1) {
      const name = names[i];
      if (name === undefined || name === REALTIME) continue;
      this.#stopService(name, this.#services.get(name));
    }
  }

  // ── Lifecycle (D5) ─────────────────────────────────────────────────────────

  /** État courant — jamais régressif. */
  get state(): NodefonyKernelState {
    return this.#state;
  }

  /**
   * Compose et connecte les services. **Idempotent** : rappelé pendant ou après
   * un premier boot, il ne recompose rien et ne réémet aucun événement. Depuis
   * l'état `terminated`, il ne fait rien — l'état ne régresse jamais.
   */
  boot(): Promise<void> {
    if (this.#state === "terminated" || this.#state === "ready") {
      return Promise.resolve();
    }
    if (this.#booting) return this.#booting;
    this.#booting = this.#doBoot();
    return this.#booting;
  }

  async #doBoot(): Promise<void> {
    // Élargi : sans cela TS garde `"booting"` rétréci à travers le `await`,
    // alors que `terminate()` peut changer l'état pendant la connexion.
    this.#state = "booting" as NodefonyKernelState;
    this.#timeline.booting = Date.now();
    this.#service.fire("onBoot", this);
    this.#bindBrowser();
    // Les services AVANT la socket : un service qui rejoint ses canaux dans son
    // `onBoot` les voit portés dès l'ouverture, et `onReady` dit « services
    // prêts ». Un service qui a besoin de la socket ouverte écoute `onReady`.
    if (!(await this.#startServices())) return;
    const socket =
      this.#options.connectOnBoot === false ? undefined : this.get("realtime");
    if (socket) {
      try {
        await socket.connect();
      } catch (e) {
        // Une socket qui ne s'ouvre pas ne doit pas empêcher l'application de
        // vivre : `NodefonySocket` se reconnecte seul. Le kernel devient `ready`
        // — les écrans qui ne dépendent pas du temps réel doivent s'afficher.
        this.syslog.log(e instanceof Error ? e.message : String(e), "WARNING");
      }
    }
    // `terminate()` peut avoir été appelé PENDANT la connexion (onglet fermé au
    // chargement) : l'état ne régresse jamais, `ready` ne doit pas écraser
    // `terminated`.
    if (this.#state !== "booting") return;
    this.#state = "ready";
    this.#timeline.ready = Date.now();
    this.#details();
    this.#service.fire("onReady", this);
  }

  /**
   * Détail du noyau, dans un groupe REPLIÉ de la console.
   *
   * Le badge d'une ligne et le handle `nodefony` ne sont plus ici : ils sont
   * posés au constructeur par `announce.ts`, que la socket appelle aussi quand
   * elle vit nue (ADR-0007 D7 révisé). Ce qui reste est ce qu'un noyau seul peut
   * dire — son état, son identité, les services qu'il a composés.
   *
   * Le groupe est replié (`groupCollapsed`) et non ouvert : présent pour qui le
   * cherche, invisible pour qui débogue autre chose.
   */
  #details(): void {
    if (this.#options.banner === false) return;
    // DÉVELOPPEMENT : on peut se permettre le détail. PRODUCTION : le badge
    // d'une ligne est TOUT — savoir que le noyau tourne suffit à diagnostiquer,
    // le reste est du bruit chez l'utilisateur. `isVerbose` couvre en plus le
    // cas d'un bundle de production servi par un serveur de développement, que
    // `import.meta.env.DEV` ne pouvait pas voir.
    if (this.#options.banner !== true && !isVerbose()) return;
    const rows: Record<string, { valeur: string }> = {};
    for (const [k, v] of this.#detailRows()) rows[k] = { valeur: v };
    // Le groupe, le tableau et les rappels vivent dans `announce.ts` : une
    // vitrine sans noyau obtient EXACTEMENT la même présentation, et une seule
    // implémentation la porte.
    consoleDetails(rows, this, "noyau client — détail et raccourcis");
  }

  /**
   * Le diagnostic du noyau, ligne à ligne — UNE implémentation pour la console
   * et pour la barre de debug, qui en montrent donc exactement le même état.
   */
  #detailRows(): Array<readonly [string, string]> {
    const socket = this.get("realtime");
    const rows: Array<readonly [string, string]> = [
      ["état", this.state],
      ["identité", this.identity ? this.identity.key : "anonyme"],
      ["temps réel", socket ? (socket.url ?? "socket fournie") : "aucun"],
      ["socket", socket ? socket.state : "—"],
      ["format", socket ? describeCodec(socket.codec) : "—"],
    ];
    if (this.#services)
      for (const [name, svc] of this.#services)
        rows.push([
          `service · ${name}`,
          this.#started?.has(svc) ? "démarré" : "composé",
        ]);
    return rows;
  }

  /**
   * Compose la socket depuis les options — instance passée telle quelle, ou
   * socket partagée fabriquée depuis ses options (une seule connexion par URL).
   * Rien n'est fabriqué quand l'application n'en veut pas : l'opt-in est strict
   * (D7), le kernel compose, il n'impose pas.
   */
  #composeRealtime(): void {
    if (this.has("realtime")) return;
    const opt = this.#options.realtime;
    if (!opt) return;
    this.set(
      "realtime",
      opt instanceof NodefonySocket ? opt : NodefonySocket.shared(opt),
    );
  }

  /**
   * Arrête les services, flush l'observabilité et déconnecte. Idempotent, et
   * **best-effort** : appelé sur `pagehide`, il n'a aucune garantie d'aller au
   * bout — d'où l'ordre choisi : l'événement d'abord (ses écouteurs peuvent
   * encore se servir des services), les services ensuite en ordre inverse, le
   * débranchement enfin. Rien n'y est attendu : le navigateur n'accorde aucun
   * délai à une page qui se décharge.
   */
  async terminate(): Promise<void> {
    if (this.#state === "terminated") return;
    // L'état bascule AVANT l'émission : un handler qui rappellerait `boot()`
    // depuis `onTerminate` ne doit pas ressusciter le kernel.
    this.#state = "terminated";
    this.#timeline.terminated = Date.now();
    this.#service.fire("onTerminate", this);
    this.#stopServices();
    const socket = this.get("realtime");
    if (socket) socket.disconnect();
    this.#unbindBrowser();
    this.#disposeHandle?.();
    this.#disposeHandle = null;
    this.#unexpose();
    this.#unexpose = () => undefined;
    this.#booting = null;
    this.#services = null;
    this.#started = null;
    // Retire les listeners trackés par `Service` et détache son container : sans
    // cela un kernel de test garderait vivants ses handlers.
    this.#service.clean();
  }

  // ── Identité (D9) ──────────────────────────────────────────────────────────

  /** Nom du kernel — celui donné à la fabrique, `CLIENT KERNEL` par défaut. */
  get name(): string {
    return this.#service.name;
  }

  /** Identité runtime courante, telle que l'application l'a déclarée. */
  get identity(): NodefonyKernelIdentity | null {
    return this.#identity;
  }

  /**
   * Déclare l'identité runtime — et applique la règle de sécurité D9, née d'une
   * fuite vécue en production.
   *
   * Deux gardes, chacune payée par une régression réelle :
   *
   * 1. **`disconnect()` uniquement sur un VRAI changement de compte** (une clé
   *    connue remplacée par une autre). La socket grave l'identité au handshake ;
   *    le pont socket (`api.request`) rejouerait sinon des requêtes avec le jeton du
   *    compte précédent. Couper impose un nouveau handshake, donc la relecture du
   *    cookie courant.
   * 2. **`connect()` HORS de cette garde.** Au tout premier chargement, la clé
   *    passe de `null` à une valeur : couper là romprait les requêtes EN VOL qui
   *    passent par le pont, et l'écran resterait en attente jusqu'au délai de
   *    garde (régression « tourne en boucle »).
   *
   * Une clé inchangée n'est pas un changement de compte : le profil est rafraîchi
   * en silence, sans toucher à la socket ni réveiller l'application.
   */
  setIdentity(identity: NodefonyKernelIdentity | null): void {
    const previous = this.#identity;
    const previousKey = previous ? previous.key : null;
    const key = identity ? identity.key : null;
    this.#identity = identity;
    if (previousKey === key) return;
    const socket = this.get("realtime");
    if (socket) {
      if (previousKey !== null) socket.disconnect();
      // Un échec d'ouverture rejette `connect()` ; la reconnexion continue en
      // fond, et l'état se lit par `onState` — rien à faire de ce rejet ici.
      if (key !== null) socket.connect().catch(() => {});
    }
    this.#service.fire("onIdentityChange", identity, previous);
  }

  // ── Événements ─────────────────────────────────────────────────────────────

  /**
   * Abonne un handler à un événement du bus — du noyau ou de l'application
   * (bus `Event` du cœur, chaînable). Les arguments sont typés par le nom.
   *
   * Sans effet sur un kernel terminé : il n'émettra plus rien, et son bus a été
   * détaché par `terminate()` — l'atteindre lèverait.
   */
  on<K extends NodefonyBusEvent>(
    event: K,
    handler: NodefonyEventHandler<K>,
  ): this {
    if (this.#state === "terminated") return this;
    this.#service.on(event, handler);
    return this;
  }

  /**
   * Retire un handler abonné par {@link on}.
   *
   * Sans effet sur un kernel terminé : `terminate()` a déjà retiré tous les
   * handlers, et un composant démonté après le `pagehide` ne doit pas lever.
   */
  off<K extends NodefonyBusEvent>(
    event: K,
    handler: NodefonyEventHandler<K>,
  ): this {
    if (this.#state === "terminated") return this;
    this.#service.removeListener(event, handler);
    return this;
  }

  /**
   * Publie un événement d'APPLICATION sur le bus du noyau, de façon synchrone.
   *
   * Les noms du noyau sont refusés — au compilateur par le type, ici pour le
   * code non typé : seul le noyau dit qu'il démarre, change d'identité ou se
   * termine, et ceux qui l'écoutent libèrent leurs ressources sur sa parole.
   * Lever plutôt qu'ignorer : une émission avalée en silence cacherait le bug.
   *
   * @returns `true` si au moins un handler a reçu l'événement
   * @throws TypeError Si le nom est réservé au noyau
   */
  fire<K extends NodefonyAppEvent>(
    event: K,
    ...args: NodefonyEventArgs<K>
  ): boolean;
  // Signature d'implémentation : le rest typé par un type conditionnel générique
  // ne s'étale pas (TS2488) — la surcharge ci-dessus porte le typage public.
  fire(event: string, ...args: unknown[]): boolean {
    if (Object.hasOwn(RESERVED_EVENTS, event)) {
      throw new TypeError(
        `NodefonyKernel.fire : « ${event} » est réservé au noyau — une application l'écoute, elle ne l'émet pas.`,
      );
    }
    if (this.#state === "terminated") return false;
    return this.#service.fire(event, ...args);
  }

  // ── Pont d'événements navigateur (D5) ──────────────────────────────────────

  /**
   * Ponte les événements du navigateur sur ceux du kernel.
   *
   * `pagehide` et non `beforeunload` : ce dernier n'est pas fiable sur mobile
   * (bfcache), et le contrat ne nomme que l'événement kernel — le choix du
   * listener reste une affaire d'implémentation.
   */
  #bindBrowser(): void {
    if (this.#options.browserEvents === false) return;
    const doc = globalThis.document as Document | undefined;
    const win = globalThis.window as Window | undefined;
    if (!doc || !win) return;
    const bind = (
      target: Document | Window,
      type: string,
      handler: () => void,
    ): void => {
      target.addEventListener(type, handler);
      (this.#unbind ??= []).push(() =>
        target.removeEventListener(type, handler),
      );
    };
    bind(doc, "visibilitychange", () =>
      this.#service.fire("onVisibility", doc.visibilityState !== "hidden"),
    );
    bind(win, "online", () => this.#service.fire("onOnline", true));
    bind(win, "offline", () => this.#service.fire("onOnline", false));
    bind(win, "pagehide", () => void this.terminate());
  }

  /** Défait tous les listeners navigateur — appelé par `terminate()`, une fois. */
  #unbindBrowser(): void {
    if (!this.#unbind) return;
    for (const off of this.#unbind) off();
    this.#unbind = null;
  }

  /**
   * Nombre de listeners navigateur encore posés.
   *
   * Sonde de fuite à l'usage des tests : un kernel terminé doit en compter zéro,
   * et c'est la seule façon de le CONSTATER plutôt que de le supposer.
   */
  get browserListenerCount(): number {
    return this.#unbind ? this.#unbind.length : 0;
  }
}
