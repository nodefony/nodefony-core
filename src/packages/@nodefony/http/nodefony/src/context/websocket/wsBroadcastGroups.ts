import type Ws from "ws";
import type { WebSocketServer } from "ws";

/**
 * Les sockets ouvertes d'une même route WebSocket, sur un serveur.
 *
 * Un seul `WebSocketServer` sert TOUTES les routes WebSocket d'un port
 * (`upgradeDispatch`) : sa liste `clients` mêle le salon de discussion, la
 * socket JSON-RPC du temps réel et celle de la console d'administration.
 * Diffuser à `clients` laissait un client écrire dans les sockets des autres
 * routes (#1199). Le groupe rend à `broadcast()` le sens qu'il a chez `ws`
 * quand un serveur sert un seul chemin : les clients du même point d'entrée.
 *
 * Le contexte garde la référence de SON groupe : une diffusion ne cherche rien,
 * elle parcourt `peers` ; une fermeture ne cherche rien non plus. Forme fixée
 * au constructeur, un `Set` par route ouverte — pas par connexion.
 */
export class BroadcastGroup {
  /** Les sockets du groupe, émetteur compris. */
  readonly peers: Set<Ws>;
  /** La clé du groupe dans la table de son serveur. */
  readonly key: string;
  /** La table du serveur, d'où le groupe se retire une fois vide. */
  readonly owner: Map<string, BroadcastGroup>;

  constructor(key: string, owner: Map<string, BroadcastGroup>) {
    this.peers = new Set();
    this.key = key;
    this.owner = owner;
  }

  /**
   * Retire une socket fermée, et le groupe de sa table s'il est vide.
   *
   * @param ws - la socket fermée
   */
  leave(ws: Ws): void {
    this.peers.delete(ws);
    if (this.peers.size === 0 && this.owner.get(this.key) === this) {
      this.owner.delete(this.key);
    }
  }
}

/**
 * Les groupes de chaque serveur, par clé de route. Clé faible sur le serveur :
 * un serveur fermé emporte sa table ; un groupe vidé en sort.
 */
const groupsByServer = new WeakMap<
  WebSocketServer,
  Map<string, BroadcastGroup>
>();

/**
 * La clé de groupe d'une connexion : le nom de sa route, sinon son chemin.
 *
 * Le nom, et non le chemin reçu : deux clients de `/chat/{salon}` partagent la
 * même route, donc le même groupe — séparer des salons est le travail des
 * canaux du temps réel, pas celui de la diffusion brute. Un chemin commence par
 * `/`, ce qu'aucun nom de route ne fait : les deux formes ne se confondent pas.
 * Le chemin n'est lu qu'en repli : le getter `pathname` alloue une chaîne.
 *
 * @param route - la route résolue au handshake, ou `null`
 * @param url - l'adresse de la requête d'ouverture
 * @returns la clé du groupe
 */
export function broadcastKeyOf(
  route: { readonly name: string } | null | undefined,
  url: URL,
): string {
  return route?.name ?? url.pathname;
}

/**
 * Inscrit une socket ouverte dans le groupe de sa route, créé au premier venu.
 *
 * @param server - le serveur WebSocket qui a accepté la socket
 * @param key - la clé de groupe ({@link broadcastKeyOf})
 * @param ws - la socket acceptée
 * @returns le groupe, que le contexte garde jusqu'à la fermeture
 */
export function joinBroadcastGroup(
  server: WebSocketServer,
  key: string,
  ws: Ws,
): BroadcastGroup {
  let groups = groupsByServer.get(server);
  if (groups === undefined) {
    groups = new Map();
    groupsByServer.set(server, groups);
  }
  let group = groups.get(key);
  if (group === undefined) {
    group = new BroadcastGroup(key, groups);
    groups.set(key, group);
  }
  group.peers.add(ws);
  return group;
}

/**
 * Le groupe ouvert d'une route sur un serveur — lecture de diagnostic et de test.
 *
 * @param server - le serveur WebSocket
 * @param key - la clé de groupe
 * @returns le groupe, ou `undefined` s'il n'a aucune socket ouverte
 */
export function broadcastGroupOf(
  server: WebSocketServer,
  key: string,
): BroadcastGroup | undefined {
  return groupsByServer.get(server)?.get(key);
}
