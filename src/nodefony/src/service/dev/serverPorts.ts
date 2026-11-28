/**
 * Les ports du serveur de développement, vus par son superviseur : lesquels
 * surveiller, lesquels attendre libres avant un lancement, et si le serveur
 * écoute (`ServerPortWatch`).
 *
 * Seul propriétaire des trois relevés de ports — publiés par l'enfant, tenus
 * par un autre projet, occupés au lancement. Le superviseur
 * (`DevSupervisor.ts`) le détient et l'interroge ; il ne lit aucun de ces
 * relevés lui-même.
 */
import {
  defaultDevPorts,
  isPortListening,
  readRuntimeState,
  waitPortsFree,
} from "./devProcess";

/** Délai max d'attente de libération des ports avant un restart. */
export const PORTS_FREE_TIMEOUT_MS = 5000;

/** Écrit une ligne `[dev]` du superviseur (seul canal vers le terminal). */
export type ServerPortLog = (msg: string, color: "yellow") => void;

/**
 * Les ports surveillés par le superviseur de développement, et leur état.
 *
 * Aucune allocation par sonde au-delà de celles d'origine : les trois relevés
 * sont des champs, mis à jour en place.
 */
export class ServerPortWatch {
  readonly #cwd: string;
  /**
   * Ports imposés à la construction (`options.ports` / `NF_DEV_PORTS`). `null`
   * = on APPREND les ports réels de l'enfant (cf {@link ServerPortWatch.ports}) —
   * indispensable depuis `servers.portPolicy: "auto"` : l'enfant peut écouter
   * ailleurs que sur 5151/5152, et le superviseur doit suivre, pas supposer.
   */
  readonly #portsOverride: readonly number[] | null;
  readonly #log: ServerPortLog;
  /**
   * Derniers ports EFFECTIVEMENT publiés par l'enfant (state file). Mémorisés tant
   * que le superviseur vit : au restart, l'enfant est mort et son state file purgé,
   * mais il faut quand même attendre que SES ports se libèrent — sinon il en
   * prendrait de nouveaux à chaque reload et l'onglet du navigateur casserait.
   */
  #observedPorts: readonly number[] = [];
  /**
   * Ports tenus par un AUTRE projet Nodefony, constatés au démarrage. Deux usages,
   * tous deux vitaux depuis que le port peut glisser :
   * - ne pas ATTENDRE leur libération (elle ne viendra pas) ;
   * - ne pas les prendre pour une readiness (sonder « ça écoute » sur le serveur
   *   du voisin dirait OUI alors que notre enfant n'est même pas booté).
   */
  readonly #foreignHeldPorts = new Set<number>();
  /**
   * Ports DÉJÀ occupés à l'instant du lancement — par n'importe qui, pas seulement
   * par un autre projet Nodefony (un service quelconque, un banc, un conteneur).
   *
   * Notre enfant n'existe pas encore quand ce relevé est pris : ce qui écoute là
   * appartient donc forcément à quelqu'un d'autre, et « ça écoute » ne peut pas
   * valoir « notre serveur est prêt ». Sans cette distinction, le superviseur
   * annonçait un démarrage réussi 1,5 s après le lancement — en voyant le socket
   * du voisin — pendant que l'application bootait encore, et finissait par servir
   * un tout autre port (vécu, mesuré : « ✓ serveur prêt — ports 5371 » quand le
   * serveur écoutait sur 5372).
   *
   * Recomposé à CHAQUE attente de ports (donc à chaque démarrage et à chaque
   * rechargement) : un port libéré entre-temps ne doit pas rester suspect à vie.
   */
  readonly #preHeldPorts = new Set<number>();

  /**
   * @param cwd - racine du projet (le state file est par projet).
   * @param portsOverride - ports imposés par l'appelant (tests) ; `null` : résolus.
   * @param log - la ligne `[dev]` du superviseur.
   */
  constructor(
    cwd: string,
    portsOverride: readonly number[] | null,
    log: ServerPortLog,
  ) {
    this.#cwd = cwd;
    this.#portsOverride = portsOverride;
    this.#log = log;
  }

  /**
   * Ports que le superviseur surveille — **résolus à chaque lecture**, jamais figés
   * au constructeur.
   *
   * Avant `portPolicy: "auto"`, `[5151, 5152]` était une certitude. Ce n'en est plus
   * une : si un autre projet tient 5151, l'enfant écoute ailleurs et le PUBLIE
   * (state file). Un superviseur qui aurait mémorisé les ports au démarrage
   * attendrait ensuite la libération de ports que personne ne tient, et déclarerait
   * « boot bloqué » sur un serveur qui répond très bien.
   */
  get ports(): readonly number[] {
    if (this.#portsOverride) return this.#portsOverride;
    const live = defaultDevPorts(this.#cwd);
    if (this.#observedPorts.length === 0) return live;
    // Union : les ports que l'enfant tenait (à attendre libres au restart) ET ceux
    // qu'il tient / prendra. Set → pas de doublon si rien n'a bougé.
    return [...new Set([...live, ...this.#observedPorts])];
  }

  /** Mémorise les ports réellement pris par l'enfant (lus dans son state file). */
  observePorts(): void {
    const state = readRuntimeState(this.#cwd);
    if (state && state.ports.length > 0) {
      this.#observedPorts = [...state.ports];
    }
  }

  /**
   * Note un port tenu par un AUTRE projet Nodefony (constaté au démarrage) : il
   * ne sera ni attendu libre, ni pris pour la readiness de notre enfant.
   */
  markForeign(port: number): void {
    this.#foreignHeldPorts.add(port);
  }

  /**
   * `true` si AU MOINS UN port surveillé accepte une connexion. « Au moins un »
   * et pas « tous » : la liste est une CONVENTION du superviseur (5151/5152),
   * pas la topologie réelle — une app `https: false` n'ouvre JAMAIS 5152 et un
   * « tous » criait « boot bloqué ? » à 30 s sur un serveur qui répondait très
   * bien (même règle que la readiness de `launchDetached`, vécu 2×).
   *
   * @param childPid - PID de l'enfant courant (`undefined` : aucun enfant).
   */
  async anyPortListening(childPid: number | undefined): Promise<boolean> {
    // 1. La vérité, quand elle existe : l'enfant a PUBLIÉ ses ports (state file).
    //    On vérifie que c'est bien LUI (pid) — un state file d'un autre run ne
    //    doit jamais signer notre readiness.
    const state = readRuntimeState(this.#cwd);
    if (state && childPid !== undefined && state.pid === childPid) {
      this.observePorts();
      const states = await Promise.all(
        state.ports.map((p) => this.#isPortFree(p)),
      );
      return states.some((free) => !free);
    }
    // 2. Un AUTRE projet tient les ports par défaut : sonder « un port écoute »
    //    répondrait OUI… en voyant SON serveur. Faux READY (l'enfant, lui, n'est
    //    peut-être même pas booté). Tant que notre enfant n'a rien publié, on
    //    considère qu'il n'est pas prêt — jamais on ne s'attribue le voisin.
    if (this.#foreignHeldPorts.size > 0) return false;
    // 3. Aucun conflit connu : sonde classique (couvre un enfant qui ne publie
    //    pas — app console, dist antérieur au state file). Les ports qu'un tiers
    //    tenait DÉJÀ au lancement en sont retirés : ils répondraient OUI sans
    //    rien devoir à notre enfant, et le démarrage s'annoncerait fini avant
    //    d'avoir commencé — sur l'adresse de quelqu'un d'autre, qui plus est.
    // UNE lecture : le getter relit le state file à chaque appel.
    const ports = this.ports;
    if (ports.length === 0) return true;
    const mine = ports.filter((p) => !this.#preHeldPorts.has(p));
    if (mine.length === 0) return false;
    const states = await Promise.all(mine.map((p) => this.#isPortFree(p)));
    return states.some((free) => !free);
  }

  /**
   * `true` si rien n'écoute sur `port` en loopback — le contraire de
   * {@link isPortListening}, dont il hérite la garde « boucle bloquée ».
   */
  async #isPortFree(port: number): Promise<boolean> {
    return !(await isPortListening(port));
  }

  /** Attend que tous les ports surveillés soient libres (ou expire). */
  async waitPortsFree(timeoutMs = PORTS_FREE_TIMEOUT_MS): Promise<void> {
    // Les ports tenus par un AUTRE projet ne se libéreront pas — les attendre,
    // c'est brûler le timeout entier à chaque démarrage dès qu'une seconde app
    // tourne. On n'attend que ce qui NOUS revient : l'enfant glissera sur le reste.
    // Nouveau relevé : un port libéré depuis la dernière attente redevient NÔTRE.
    this.#preHeldPorts.clear();
    const mine = this.ports.filter((p) => !this.#foreignHeldPorts.has(p));
    if (mine.length === 0) return;
    const busy: number[] = [];
    for (const s of await waitPortsFree(mine, timeoutMs)) {
      if (s.listening) busy.push(s.port);
    }
    if (busy.length === 0) return;
    // Ce qui écoute ici n'est PAS notre enfant : il n'est pas encore lancé.
    for (const p of busy) this.#preHeldPorts.add(p);
    this.#log(
      `ports encore occupés après ${timeoutMs}ms : ${busy.join(", ")} — relance quand même`,
      "yellow",
    );
  }
}
