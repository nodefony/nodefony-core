import type {
  ContractActionNames,
  ContractClientEmit,
  ContractServerActions,
  ContractServerEmit,
  ContractServerListen,
  ContractServerMethods,
  EventNames,
  ActionNames,
  ActionsMap,
  IRealtimeContract,
  IRpcCall,
  TypedRpcCallHandler,
} from "nodefony";
import { RealtimeController } from "./RealtimeController";

/**
 * Clé de l'étiquette de type qui relie une classe à son contrat. Déclaration
 * ambiante : aucun symbole n'existe à l'exécution, seul le compilateur la voit.
 */
declare const contractType: unique symbol;

/**
 * Table COMPLÈTE des méthodes que le serveur doit au contrat : une entrée par nom
 * de `serverMethods`, chacune recevant ses paramètres lus par `Jsonify` et rendant
 * le résultat déclaré. Une méthode oubliée, un nom hors contrat ou une forme
 * fausse ne compilent pas.
 */
export type ContractRealtimeMethodHandlers<C extends IRealtimeContract> = {
  [K in ContractActionNames<ContractServerMethods<C>>]: ContractMethodHandler<
    ContractServerMethods<C>,
    K
  >;
};

/**
 * Une méthode du contrat côté serveur : ses paramètres lus, et l'appel en cours
 * (`signal`, `progress`) pour la méthode qui le DÉCLARE. L'appel est facultatif
 * dans le type, pour qu'une méthode s'appelle encore à la main (un test) ; le
 * framework le passe toujours à qui l'annote `call: IRpcCall`.
 */
type ContractMethodHandler<M extends ActionsMap, K extends ActionNames<M>> = (
  params: Parameters<TypedRpcCallHandler<M, K>>[0],
  call?: IRpcCall,
) => ReturnType<TypedRpcCallHandler<M, K>>;

/**
 * Noms qu'un contrat déclare et qu'une politique peut garder : ses méthodes
 * serveur et les canaux de ses deux directions. Un canal déclaré par gabarit
 * (`user:${string}`) admet aussi son motif (`user:*`). Direction non déclarée :
 * tout nom.
 */
export type ContractPolicyNames<C extends IRealtimeContract> =
  | ContractActionNames<ContractServerMethods<C>>
  | EventNames<ContractServerEmit<C>>
  | EventNames<ContractClientEmit<C>>;

/**
 * Le contrat qu'une classe de contrôleur implémente, lu sur son étiquette de
 * type ; `never` pour un contrôleur sans contrat.
 */
export type RealtimeContractOf<T> = T extends abstract new (
  ...args: never[]
) => { readonly [contractType]?: infer C }
  ? unknown extends C
    ? never
    : C extends IRealtimeContract
      ? C
      : never
  : never;

/**
 * Socle commun des deux formes de {@link ContractRealtimeController} : l'étiquette
 * de contrat et les canaux annoncés. Les actions y gardent le défaut de la base
 * (`{}`) — un contrat SANS `serverMethods` n'a rien à écrire.
 *
 * Ne s'étend pas directement : on étend {@link ContractRealtimeController}, qui
 * choisit cette forme ou la forme stricte selon le contrat.
 *
 * @typeParam C - le contrat de l'application.
 */
export abstract class ContractRealtimeControllerBase<
  C extends IRealtimeContract,
> extends RealtimeController<
  ContractServerEmit<C>,
  ContractServerActions<C>,
  ContractServerListen<C>
> {
  /**
   * Étiquette de TYPE : relie la classe à son contrat pour que `@RealtimePolicy`
   * le retrouve. `declare` — aucun champ n'existe à l'exécution.
   */
  declare readonly [contractType]?: C;

  /** Canaux annoncés au handshake, contraints aux noms de `serverToClient`. */
  protected override realtimeChannels(): EventNames<ContractServerEmit<C>>[] {
    return [];
  }
}

/**
 * Forme stricte de {@link ContractRealtimeController}, retenue quand le contrat
 * déclare des `serverMethods` : `realtimeActions()` y devient ABSTRAITE et typée
 * par le contrat — la seule construction qui fait d'une méthode OUBLIÉE une
 * erreur de compilation (un décorateur ne voit jamais la classe entière).
 *
 * Ne s'étend pas directement : on étend {@link ContractRealtimeController}.
 *
 * @typeParam C - le contrat de l'application.
 */
export abstract class ContractRealtimeControllerStrict<
  C extends IRealtimeContract,
> extends ContractRealtimeControllerBase<C> {
  /**
   * Les méthodes du contrat servies par ce contrôleur — toutes, et par cette
   * table SEULE : une action servie ici ne se décore pas en plus de
   * `@RealtimeAction` (handler fabriqué puis écrasé à chaque connexion). Sa
   * politique se pose sur la classe, par `@RealtimePolicy`.
   *
   * Appelée à chaque connexion. Des handlers qui n'ont pas besoin de `this` se
   * rangent dans une table CONSTANTE du module, rendue telle quelle : aucune
   * allocation par connexion.
   */
  protected abstract override realtimeActions(): ContractRealtimeMethodHandlers<C>;
}

/**
 * Vrai quand le contrat `C` ne déclare aucune méthode serveur. Le tuple empêche
 * la distribution du conditionnel sur `never`.
 */
type HasNoServerMethods<C extends IRealtimeContract> = [
  ContractActionNames<ContractServerMethods<C>>,
] extends [never]
  ? true
  : false;

/**
 * L'instance d'un contrôleur de contrat : forme stricte si `C` déclare des
 * `serverMethods`, socle sinon.
 *
 * @typeParam C - le contrat de l'application.
 */
export type ContractRealtimeController<C extends IRealtimeContract> =
  HasNoServerMethods<C> extends true
    ? ContractRealtimeControllerBase<C>
    : ContractRealtimeControllerStrict<C>;

/**
 * Le constructeur de {@link ContractRealtimeController} : celui de la forme
 * stricte, dont l'instance se lit par le contrat. Les statiques (`scope`,
 * `assertScope`) restent ceux de la classe.
 */
type ContractRealtimeControllerConstructor = Omit<
  typeof ContractRealtimeControllerStrict,
  "prototype"
> &
  (abstract new <C extends IRealtimeContract>(
    ...args: ConstructorParameters<typeof RealtimeController>
  ) => ContractRealtimeController<C>);

/**
 * Base d'un contrôleur qui IMPLÉMENTE un contrat temps réel — la porte du
 * serveur. Le contrat s'écrit UNE fois, sur `extends` ; la direction du serveur
 * en est dérivée (il émet `serverToClient`, écoute `clientToServer`, appelle
 * `clientMethods`) et il DOIT servir chaque méthode de `serverMethods`.
 *
 * Quand le contrat déclare des `serverMethods`, `realtimeActions()` est
 * abstraite et typée par lui : une méthode OUBLIÉE ne compile pas. Un contrat
 * SANS `serverMethods` (tableau de bord, chat qui ne fait que diffuser) n'a rien
 * à écrire. Les entrées client (`realtimeInbound()`) restent facultatives canal
 * par canal : accepter une entrée est une permission, pas une promesse. Les
 * politiques d'accès se posent sur la classe par `@RealtimePolicy`, qui lit le
 * contrat sur cette classe.
 *
 * Le fichier du contrat, fait de types seuls, est partagé avec le navigateur, qui
 * entre par `NodefonySocket.fromContract<C>()`.
 *
 * Un contrat qui déclare des `serverRoutes` (routes du pont, typées côté client
 * par le schéma que la route valide) se double d'une table statique de VALEURS,
 * `static readonly serverRoutes = { … } satisfies ContractRouteSchemas<C>` : le
 * compilateur y exige chaque route du contrat avec son schéma, et le démarrage
 * vérifie que chacune est montée, servie par la socket et valide LE MÊME schéma
 * (`BootConfigurationError` sinon). Sans cette table, aucun contrôle.
 *
 * Joint par la socket d'un AUTRE contrôleur de sa zone, il liste aussi les NOMS
 * de ses actions : `static readonly serverMethods = { … } satisfies
 * ContractMethodNames<C>`. La table `realtimeActions()` n'existe que sur une
 * instance ; sans cette liste, le démarrage ne connaît pas ses noms et la socket
 * voisine répond `-32601` (#1311).
 *
 * @typeParam C - le contrat de l'application.
 *
 * @example
 * ```ts
 * @RealtimePolicy({ "chat:send": { roles: ["ROLE_USER"] } })
 * class ChatRt extends ContractRealtimeController<ChatContract> {
 *   protected realtimeActions() {
 *     return { "chat:send": (p: { text: string }) => ({ id: this.store(p.text) }) };
 *   }
 * }
 *
 * class DashRt extends ContractRealtimeController<DashContract> {} // sans serverMethods
 *
 * class TvRt extends ContractRealtimeController<TvContract> {
 *   static readonly serverMethods = {
 *     "tv:info": true, // partagée dans la zone ; oubli ou nom en trop : ne compile pas
 *   } satisfies ContractMethodNames<TvContract>;
 *   protected realtimeActions() {
 *     return { "tv:info": () => this.info() };
 *   }
 * }
 *
 * class ChatRoutesRt extends ContractRealtimeController<ChatContract> {
 *   static readonly serverRoutes = {
 *     "POST /chat/send": { body: SendBody }, // le schéma de la route, pas une copie
 *   } satisfies ContractRouteSchemas<ChatContract>;
 * }
 * ```
 */
export const ContractRealtimeController: ContractRealtimeControllerConstructor =
  ContractRealtimeControllerStrict;
