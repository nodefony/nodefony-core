/**
 * Décorateurs realtime de Nodefony — style déclaratif (NestJS-like) pour les
 * endpoints WebSocket JSON-RPC 2.0 portés par {@link RealtimeController}.
 *
 * Les décorateurs **posent des métadonnées** sur le constructeur de la classe
 * (via `reflect-metadata`, comme {@link controller}/{@link route} dans framework).
 * La base {@link RealtimeController} les lit au handshake et fusionne avec les
 * overrides classiques (`realtimeActions()` / `realtimeChannels()` /
 * `realtimeInbound()` / `createRealtimeChannel()`) → coexistence sans casse.
 *
 * ── Pourquoi un nouveau fichier (pas dans framework/routerDecorators) ──
 *  Les décorateurs HTTP (`route`, `controller`) appartiennent au framework, qui
 *  ne dépend PAS de realtime (cycle interdit). Le realtime, qui PEUT dépendre du
 *  framework via peerDep, héberge ses propres décorateurs ici.
 *
 * ── Coût ──
 *  Lecture des métadonnées = 1× au handshake (cold path). Aucun coût par frame.
 *  Une classe sans décorateur (cas legacy) → Reflect.getMetadata renvoie
 *  `undefined` (pas d'allocation), fallback sur les overrides classiques.
 */
import "reflect-metadata";
import {
  BootConfigurationError,
  Injector,
  channelPatternWeight,
  compileChannelPattern,
} from "nodefony";
import type { ChannelAdmissionClass, ChannelAllow } from "nodefony";
import { isRealtimePayload, realtimePayloadError } from "nodefony";
import type {
  RealtimeActionHandler,
  RealtimePublish,
  RealtimeInboundHandler,
} from "../interfaces/IRealtimeController";
import type { IChannelPolicy } from "../interfaces/IChannelPolicy";
import type { IRealtimeConnection } from "../interfaces/IRealtimeConnection";
import type { IRealtimeChannelProvider } from "../interfaces/IRealtimeChannelProvider";
import type {
  ContractPolicyNames,
  RealtimeContractOf,
} from "../src/server/ContractRealtimeController";
import { isCallable, isRecord, isThenable } from "../src/guards";
import { presenceDefect, samePresence } from "../src/server/channelPresence";
import { readContractMethodNames } from "../src/server/contractRoutes";

/** Clés de métadonnées posées sur le constructor de la classe controller. */
const ACTIONS_KEY = "realtime:actions";
const CHANNELS_KEY = "realtime:channels";
const INBOUND_KEY = "realtime:inbound";
const SUBSCRIBED_KEY = "realtime:subscribed";
// Politiques d'autorisation, indexées par NOM de canal/méthode — séparées des
// maps nom→méthode ci-dessus : la politique est attachée au NOM (ce que le
// firewall security résout), pas à la méthode TS qui l'implémente. DEUX sortes
// (ADR-0022 §6, décision 1 quater) : la LECTURE (`@RealtimeChannel`, exigée au
// `subscribe`) et l'ÉCRITURE (`@RealtimeInbound`, `@RealtimeAction`, exigée en
// plus de la lecture sur une trame entrante). Deux cases : une seule faisait
// disparaître, selon l'ordre des méthodes, la règle déclarée la première.
const POLICIES_KEY = "realtime:policies";
const WRITE_POLICIES_KEY = "realtime:write-policies";
// Noms déclarés par CETTE classe, par sorte — métadonnée PROPRE, jamais lue à
// travers la chaîne de prototypes : une sous-classe qui redéclare la politique
// de son parent la surcharge, elle ne la contredit pas.
const OWN_READ_KEY = "realtime:policies:own-read";
const OWN_WRITE_KEY = "realtime:policies:own-write";
// Deux déclarations contradictoires d'une même sorte, retenues pour refuser le
// démarrage : le décorateur s'exécute à l'import, où lever rendrait le module
// inimportable (et intestable).
const CONFLICTS_KEY = "realtime:policies:conflicts";

/** Sorte d'une politique déclarée : ce qu'elle garde. */
type PolicyKind = "read" | "write";

/**
 * Lit une métadonnée de classe posée par ces décorateurs : un objet nom → valeur,
 * ou `undefined` quand la classe n'en porte pas. Les valeurs restent `unknown` :
 * `Reflect.defineMetadata` est public, n'importe qui peut écrire sous ces clés.
 * Lu au démarrage et à la poignée de main, jamais par frame.
 */
function readMetadataMap(
  key: string,
  ctor: object,
): Record<string, unknown> | undefined {
  const raw: unknown = Reflect.getMetadata(key, ctor);
  return isRecord(raw) ? raw : undefined;
}

/** Comme {@link readMetadataMap}, sans remonter la chaîne de prototypes : ce que la classe a posé ELLE-MÊME. */
function readOwnMetadataMap(
  key: string,
  ctor: object,
): Record<string, unknown> | undefined {
  const raw: unknown = Reflect.getOwnMetadata(key, ctor);
  return isRecord(raw) ? raw : undefined;
}

/** Vrai si la valeur est un tableau de chaînes. */
function isStringArray(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) && value.every((v: unknown) => typeof v === "string")
  );
}

/**
 * Clés qu'une politique de canal peut porter — toute autre est refusée : une
 * faute de frappe (`role`, `alow`) dans une règle de sécurité ne s'ignore pas.
 */
const POLICY_KEYS: ReadonlySet<string> = new Set([
  "authenticated",
  "roles",
  "scopes",
  "allow",
  "anonymous",
  "presence",
]);

/**
 * `allow` désigne-t-il une classe d'admission (`@injectable`) plutôt qu'une flèche ?
 *
 * Tranché par la métadonnée `@injectable`, jamais par le texte de la fonction
 * (`class …`), qu'un minifieur réécrit (ADR-0021 §S10 bis).
 *
 * @param allow - valeur du membre `allow` d'une politique déjà validée.
 * @returns `true` pour une classe à résoudre par l'injecteur.
 */
export function isAdmissionClass(
  allow: ChannelAllow,
): allow is ChannelAdmissionClass {
  return Injector.isInjectable(allow);
}

/**
 * Défaut d'une politique de canal, ou `null` si elle est recevable — en clair, pour que le refus au démarrage dise QUOI corriger.
 *
 * @param value - valeur lue sous la métadonnée des politiques (`unknown` :
 *   `Reflect.defineMetadata` est public).
 * @returns la raison du refus, ou `null`.
 */
export function channelPolicyDefect(value: unknown): string | null {
  if (!isRecord(value)) return "la politique n'est pas un objet";
  for (const key of Object.keys(value)) {
    if (!POLICY_KEYS.has(key)) {
      return `clé inconnue « ${key} » (clés admises : ${[...POLICY_KEYS].join(", ")})`;
    }
  }
  const { authenticated, roles, scopes, allow, anonymous, presence } = value;
  const presenceIssue = presenceDefect(presence);
  if (presenceIssue !== null) return presenceIssue;
  if (authenticated !== undefined && typeof authenticated !== "boolean") {
    return "« authenticated » doit être un booléen";
  }
  if (roles !== undefined && !isStringArray(roles)) {
    return "« roles » doit être un tableau de chaînes";
  }
  if (scopes !== undefined && !isStringArray(scopes)) {
    return "« scopes » doit être un tableau de chaînes";
  }
  if (anonymous !== undefined && typeof anonymous !== "boolean") {
    return "« anonymous » doit être un booléen";
  }
  if (allow === undefined) {
    // Sans `allow`, l'anonyme se règle par `authenticated` : la clé ne
    // changerait rien, et laisserait croire à une admission qui n'existe pas.
    return anonymous === undefined
      ? null
      : "« anonymous » n'a de sens qu'avec « allow »";
  }
  if (typeof allow !== "function") {
    return "« allow » doit être une fonction ou une classe @injectable";
  }
  if (anonymous === true && authenticated === true) {
    return "« anonymous: true » contredit « authenticated: true »";
  }
  // Une classe oubliée sans `@injectable` serait APPELÉE comme une flèche et
  // lèverait à chaque abonné — un refus de 100 % sans un mot. Reconnue à sa
  // méthode `allow` de prototype, qu'une flèche n'a pas.
  const proto: unknown = Reflect.get(allow, "prototype");
  if (
    !Injector.isInjectable(allow) &&
    isRecord(proto) &&
    typeof proto.allow === "function"
  ) {
    return `« allow » est une classe (${allow.name}) sans @injectable`;
  }
  return null;
}

/** Une valeur lue sous la métadonnée des politiques est-elle une politique recevable ? */
function isChannelPolicy(value: unknown): value is IChannelPolicy {
  return channelPolicyDefect(value) === null;
}

const NO_NAMES: readonly string[] = [];

/** Deux listes de rôles ou de scopes désignent-elles le même ENSEMBLE — ordre et doublons indifférents, absente = vide ? */
function sameNames(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  const x = a ?? NO_NAMES;
  const y = b ?? NO_NAMES;
  for (const name of x) if (!y.includes(name)) return false;
  for (const name of y) if (!x.includes(name)) return false;
  return true;
}

/**
 * Deux politiques exigent-elles exactement la même chose ? Structurel : deux littéraux identiques écrits dans deux classes le sont ; `allow` se compare par référence.
 *
 * Sert à refuser deux déclarations CONTRADICTOIRES d'un même nom (une seule
 * s'appliquerait) sans refuser deux déclarations ÉQUIVALENTES, et à ne juger
 * l'écriture que si elle diffère de la lecture. Démarrage seulement.
 *
 * @param a - une politique recevable.
 * @param b - une politique recevable.
 * @returns `true` si aucun pair ne peut satisfaire l'une sans l'autre.
 */
export function samePolicy(a: IChannelPolicy, b: IChannelPolicy): boolean {
  if (a === b) return true;
  return (
    (a.authenticated === true) === (b.authenticated === true) &&
    sameNames(a.roles, b.roles) &&
    sameNames(a.scopes, b.scopes) &&
    a.allow === b.allow &&
    (a.anonymous === true) === (b.anonymous === true)
  );
}

/**
 * Exige que chaque entrée du registre soit une politique recevable — sinon le démarrage s'arrête en nommant la classe, le canal et le défaut.
 *
 * Une politique illisible ne se laisse jamais tomber : sans elle, le canal
 * s'ouvrirait à qui la politique fermait (fail-closed).
 */
function assertPolicyMap(
  owner: string,
  map: Record<string, unknown>,
): asserts map is Record<string, IChannelPolicy> {
  for (const name in map) {
    const defect = channelPolicyDefect(map[name]);
    if (defect !== null) {
      throw new BootConfigurationError(
        `${owner} : politique du canal temps réel « ${name} » refusée — ${defect}`,
      );
    }
  }
}

/** Méthode de l'instance que désigne une entrée de registre, ou `undefined`. */
function methodOf(instance: object, prop: unknown): unknown {
  return typeof prop === "string" || typeof prop === "symbol"
    ? Reflect.get(instance, prop)
    : undefined;
}

/** La politique porte-t-elle au moins une clé propre non `undefined` ? */
function hasDefinedKey(policy: object): boolean {
  for (const key of Object.keys(policy)) {
    if (Reflect.get(policy, key) !== undefined) return true;
  }
  return false;
}

/** Libération d'un canal dont la fabrique décorée n'en a rendu aucune. */
const NO_DISPOSE = (): void => {};

/**
 * Déclare une politique non vide d'une sorte sous son nom — sans jamais écraser une déclaration contradictoire de la même classe : celle-ci est retenue pour refuser le démarrage.
 */
function declarePolicy(
  ctor: object,
  name: string,
  kind: PolicyKind,
  policy?: IChannelPolicy,
): void {
  // Pas de politique, ou objet vide (aucune contrainte) → ne rien stocker : le
  // canal reste libre, `resolveChannelPolicy` renverra `undefined` (0 alloc).
  // Vide = aucune clé PROPRE définie : un `{ allow }` seul est une politique
  // (l'oublier ici ouvrait le canal à tous), et une clé inconnue est gardée
  // pour être REFUSÉE au démarrage, pas effacée.
  if (!policy || !hasDefinedKey(policy)) return;
  const key = kind === "read" ? POLICIES_KEY : WRITE_POLICIES_KEY;
  const ownKey = kind === "read" ? OWN_READ_KEY : OWN_WRITE_KEY;
  const own = readOwnMetadataMap(ownKey, ctor);
  const current = readMetadataMap(key, ctor)?.[name];
  if (
    own?.[name] === true &&
    current !== undefined &&
    !(
      isChannelPolicy(current) &&
      isChannelPolicy(policy) &&
      samePolicy(current, policy) &&
      samePresence(current, policy)
    )
  ) {
    // La PREMIÈRE déclaration reste : le refus au démarrage nommera le canal.
    Reflect.defineMetadata(
      CONFLICTS_KEY,
      { ...readOwnMetadataMap(CONFLICTS_KEY, ctor), [name]: kind },
      ctor,
    );
    return;
  }
  // Copie : sur une sous-classe, la lecture rend l'objet du PARENT. Clé
  // calculée : `map[name] = …` sur « __proto__ » changerait le prototype.
  Reflect.defineMetadata(
    key,
    { ...readMetadataMap(key, ctor), [name]: policy },
    ctor,
  );
  Reflect.defineMetadata(ownKey, { ...own, [name]: true }, ctor);
}

/**
 * Politique appliquée à une action RPC dont l'auteur n'a rien déclaré :
 * **exiger une connexion authentifiée**. Une action est une méthode que le pair
 * APPELLE et qui AGIT — le défaut sûr est de la fermer, pas de l'ouvrir.
 * Pour une action délibérément publique, l'écrire : `{ authenticated: false }`.
 */
export const DEFAULT_ACTION_POLICY: IChannelPolicy = Object.freeze({
  authenticated: true,
});

/**
 * Factory d'un provider de canal — appelée par la base au 1ᵉʳ `subscribe`.
 *
 * Signature alignée sur {@link RealtimeController.createRealtimeChannel} (la
 * méthode override historique) pour qu'une migration d'une override `switch` vers
 * des méthodes décorées reste un copier-coller : même `channel` (nom EXACT du
 * sous-canal demandé, parfois suffixé `:<ms>` côté client mais ici on matche
 * **strict**, cf {@link RealtimeChannel}) et même `publish`.
 *
 * Retour : `dispose` (idempotent) appelé au dernier `unsubscribe` ET au close
 * de la connexion qui hébergeait le sink — ou un {@link IRealtimeChannelProvider}
 * qui sert en plus l'état courant à chaque nouvel abonné (`snapshot`). `null`
 * impossible pour une méthode décorée (un match exact réussi DOIT démarrer un
 * provider) — c'est le contrat.
 */
export type RealtimeChannelFactory = (
  channel: string,
  publish: RealtimePublish,
) => (() => void) | IRealtimeChannelProvider;

/**
 * Décorateur **méthode** — expose une **action RPC** request→response du
 * controller realtime sous le nom `method` (ex. `"nodefony:kernel:ping"`, `"chat:send"`).
 *
 * La méthode décorée devient le handler appelé sur une requête entrante AVEC `id` ;
 * sa valeur de retour est sérialisée comme `result`. Sync OU async (Promise) ;
 * un throw est mappé sur `-32603 internal error` (Zero Trust — message générique
 * au pair, détail loggé via `onError`).
 *
 * Le `this` est lié à l'instance de controller (`handler.bind(instance)` au
 * handshake). La méthode peut donc lire `this.context`, `this.kernel`, etc.
 *
 * **Autorisation — FERMÉE PAR DÉFAUT.** Une action sans `policy` exige une
 * connexion **authentifiée**. C'est délibéré : une action est une méthode que le
 * pair appelle et qui AGIT (`nodefony:kernel:gc`, `nodefony:scaffold:run`, `orders:quote`), et le
 * verrou de frame laisse passer tout ce qu'aucune politique ne couvre — sans ce
 * défaut, toute action applicative serait publique sans que rien ne le dise.
 * Pour une action délibérément ouverte, l'écrire : `{ authenticated: false }`.
 *
 * Une politique d'action est une politique d'**écriture** : l'appel exige aussi
 * la lecture déclarée sous le même nom. Sans politique, l'action **hérite** de la
 * lecture d'un canal homonyme (`@RealtimeChannel`) si elle existe — le défaut ne
 * rétrograde jamais une politique déclarée —, et sinon du défaut fermé, quel que
 * soit l'ordre des méthodes. Deux politiques explicites différentes sur le même
 * nom (action et `@RealtimeInbound`) refusent le démarrage.
 *
 * **Annulation.** Une action qui DÉCLARE un second paramètre reçoit l'appel en
 * cours (`IRpcCall`) : son `signal` est abattu quand le client abandonne sa
 * requête (il reçoit `-32800`, ce que l'action rend ensuite est jeté) ou que
 * la connexion se ferme — arrêt de l'application compris. Une action longue
 * (agent, export, calcul) le passe à ce qu'elle appelle. Une action à un
 * paramètre n'est pas suivie et ne paie rien. Le paramètre se déclare nu (ni
 * valeur par défaut, ni reste). Avec des paramètres décorés (`@Body`,
 * `@CurrentUser`…), l'appel est le DERNIER paramètre, quand il n'est pas
 * décoré : `ask(@Body() q, @CurrentUser() u, call: IRpcCall)`.
 *
 * ⚠️ Le NOM peut primer sur ta politique : le plancher système de
 * `@nodefony/security` réserve les préfixes plateforme (`kernel:`, `syslog:`…)
 * **et** tout nom contenant `:health` ou `:stats`. Une action ainsi nommée reste
 * réservée même déclarée `{ authenticated: false }`.
 *
 * @param method - nom RPC exposé au pair.
 * @param policy - politique d'autorisation ; par défaut `{ authenticated: true }`.
 *
 * @example
 *   class ChatController extends RealtimeController {
 *     @RealtimeAction("chat:ping")                       // authentifié requis
 *     ping(): { pong: true; ts: number } {
 *       return { pong: true, ts: Date.now() };
 *     }
 *
 *     @RealtimeAction("admin:purge", { roles: ["ROLE_ADMIN"] })
 *     purge(): void {}
 *
 *     @RealtimeAction("catalog:browse", { authenticated: false })  // ouvert, assumé
 *     browse(): string { return "ok"; }
 *
 *     @RealtimeAction("report:export")                   // annulable
 *     async export(params: unknown, call: IRpcCall): Promise<string> {
 *       return this.reports.render(params, { signal: call.signal });
 *     }
 *   }
 */
export function RealtimeAction(
  method: string,
  policy?: IChannelPolicy,
): MethodDecorator {
  return function (target, propertyKey) {
    // `target` = prototype de la classe instance. On stocke sur le constructor
    // (target.constructor) → la même clé qu'utilisera la base au handshake.
    const ctor = target.constructor;
    // Copie : sur une sous-classe, la lecture rend l'objet du PARENT.
    const map = { ...readMetadataMap(ACTIONS_KEY, ctor) };
    map[method] = propertyKey;
    Reflect.defineMetadata(ACTIONS_KEY, map, ctor);
    // Politique explicite de l'auteur = écriture. Sans elle, RIEN n'est posé :
    // le défaut FERMÉ se calcule à la lecture (`getDeclaredChannelPolicies`),
    // une fois toutes les méthodes décorées — l'ordre ne décide plus rien.
    declarePolicy(ctor, method, "write", policy);
  };
}

/**
 * Noms d'une table de politiques absents du contrat de la classe décorée —
 * `never` quand tous y sont, ou que la classe n'a pas de contrat.
 */
type NamesNotInContract<P, T> = [RealtimeContractOf<T>] extends [never]
  ? never
  : Exclude<keyof P, ContractPolicyNames<RealtimeContractOf<T>>>;

/**
 * Contrainte posée sur la classe décorée : aucune si les noms sont tous dans le
 * contrat ; sinon un membre `notInContract` exigé, que l'erreur affiche avec les
 * noms fautifs.
 */
type PolicyNamesCheck<P, T> = [NamesNotInContract<P, T>] extends [never]
  ? unknown
  : { readonly notInContract: NamesNotInContract<P, T> };

/**
 * Décorateur de **classe** — pose les politiques d'accès d'actions ou de canaux
 * par leur NOM, sans déclarer de handler.
 *
 * C'est la voie des actions servies par la table de `realtimeActions()` : cette
 * table ne sait pas porter de politique, et un `@RealtimeAction` ajouté pour la
 * seule politique ferait fabriquer, à chaque connexion, un handler aussitôt
 * écrasé par la table (et contournerait l'injection de ses paramètres décorés).
 * Ici, rien par connexion : les politiques sont écrites UNE fois, à la
 * définition de la classe, dans le même registre que celles des décorateurs de
 * méthode. Une action de la table sans politique garde le défaut FERMÉ
 * (connexion authentifiée).
 *
 * Un nom qui porte `*` est un motif (famille de canaux), comme partout ailleurs.
 *
 * La politique vaut pour la LECTURE et l'ÉCRITURE du nom (le même objet, jugé
 * une fois). Elle prime sur le défaut fermé d'une action ; contredire une
 * politique explicite d'un décorateur de méthode refuse le démarrage.
 *
 * **Sur un contrôleur de contrat** (`extends ContractRealtimeController<C>`), le
 * décorateur lit le contrat sur la classe qu'il décore : chaque nom doit être
 * une méthode ou un canal de `C`, sinon la classe ne compile pas, et l'erreur
 * nomme le fautif (`notInContract`). Le contrat ne se répète pas. Sur un
 * contrôleur sans contrat, tout nom est accepté. Vérification à la compilation
 * seulement : coût d'exécution nul.
 *
 * @param policies - nom d'action ou de canal → politique.
 *
 * @example
 *   @RealtimePolicy({ "orders:quote": { roles: ["ROLE_SALES"] } })
 *   class OrdersRt extends ContractRealtimeController<OrdersContract> { … }
 */
export function RealtimePolicy<
  P extends { readonly [name: string]: IChannelPolicy | undefined },
>(
  policies: P,
): <T extends abstract new (...args: never[]) => object>(
  target: T & PolicyNamesCheck<P, T>,
) => void {
  return function (target) {
    for (const [name, policy] of Object.entries(policies)) {
      declarePolicy(target, name, "read", policy);
      declarePolicy(target, name, "write", policy);
    }
  };
}

/**
 * Décorateur **méthode** — expose un **canal pub/sub** sous le nom `channel`, ou
 * une FAMILLE de canaux sous un motif (`chat:room:*`). La méthode décorée DOIT
 * renvoyer un `dispose: () => void` (la base le mémorise et l'appelle au dernier
 * désabonné, comme avec l'override classique).
 *
 * Un motif (`*` = toute suite de caractères, la grammaire des politiques) sert
 * chaque nom qu'il couvre : `@RealtimeChannel("chat:room:*", { allow })` déclare
 * la règle ET la fabrique de tous les salons, et la méthode reçoit le nom réel
 * (`chat:room:42`) en premier argument. Ordre de résolution au `subscribe` : le
 * nom exact décoré, puis l'override `createRealtimeChannel()` (canaux à suffixe
 * de granularité, regex — un contrôleur qui en a un garde son comportement),
 * puis les motifs décorés, du plus spécifique au plus général.
 *
 * Le `this` est lié à l'instance ; le factory peut donc lire `this.kernel`, etc.
 * Mais ATTENTION : un provider est **partagé** entre toutes les connexions au
 * même canal (cf `RealtimeHub.subscribe`) — il survit à la connexion qui l'a
 * créé. Capturer des **valeurs long-lived** (broker, syslog) dans la closure,
 * jamais `this.context` (lié à la connexion créatrice qui peut fermer).
 *
 * La `policy` est celle de **LECTURE** : exigée au `subscribe`, et en plus de
 * l'écriture sur toute trame entrante du même nom. Absente, la lecture hérite de
 * l'écriture (`@RealtimeInbound`) si elle est déclarée — une application qui ne
 * garde que l'écriture reste protégée en lecture. Pour un canal que tout le
 * monde lit et que seuls certains écrivent, l'écrire : `{ authenticated: false }`.
 *
 * @example
 *   class ChatController extends RealtimeController {
 *     // Tous les salons : la règle et la fabrique, une seule fois.
 *     @RealtimeChannel("chat:room:*", { allow: RoomAdmission })
 *     room(_channel: string): () => void {
 *       return () => {};
 *     }
 *
 *     @RealtimeChannel("chat:room42")
 *     room42(_channel: string, publish: RealtimePublish): () => void {
 *       const timer = setInterval(() => publish("chat:room42", { ts: Date.now() }), 1000);
 *       return () => clearInterval(timer);
 *     }
 *   }
 */
export function RealtimeChannel(
  channel: string,
  policy?: IChannelPolicy,
): MethodDecorator {
  return function (target, propertyKey) {
    const ctor = target.constructor;
    // Copie : sur une sous-classe, la lecture rend l'objet du PARENT.
    const map = { ...readMetadataMap(CHANNELS_KEY, ctor) };
    map[channel] = propertyKey;
    Reflect.defineMetadata(CHANNELS_KEY, map, ctor);
    // Politique de LECTURE (opt-in) — lue par `@nodefony/security` au
    // `subscribe`. Absente = héritée de l'écriture, sinon canal libre.
    declarePolicy(ctor, channel, "read", policy);
  };
}

/**
 * Décorateur **méthode** — déclare un **canal FULL-DUPLEX entrant** (méthode WS
 * inverse : le client pousse via une notification `method: <name>`, params libres,
 * sans `id`). La méthode décorée reçoit `(params, reply)` :
 *  - `params` : NON FIABLE (entrée client) — valider AVANT d'agir.
 *  - `reply(payload)` : push serveur→client sur le MÊME canal, vers CETTE connexion.
 *
 * Équivalent décoratif de `realtimeInbound()` override. Sécurité : un canal n'est
 * inbound QUE s'il est explicitement déclaré (défaut sûr — un client ne peut rien
 * pousser tant qu'aucun handler n'est enregistré ici). Cf seam P13.8a
 * (`beforeDispatch`) pour la gate sécurité par voter P6.
 *
 * La `policy` est celle d'**ÉCRITURE** : une trame entrante exige la LECTURE du
 * même nom (`@RealtimeChannel`) ET elle — l'écriture n'est jamais moins stricte
 * que la lecture. Sans lecture déclarée, la lecture en hérite.
 *
 * @example
 *   class ChatController extends RealtimeController {
 *     @RealtimeChannel("chat:typing", { authenticated: false }) // tout le monde lit
 *     typing(_channel: string, _publish: RealtimePublish): () => void {
 *       return () => {};
 *     }
 *     @RealtimeInbound("chat:typing", { authenticated: true }) // seuls les connectés écrivent
 *     onTyping(): void {}
 *   }
 *
 * @example
 *   class ChatController extends RealtimeController {
 *     @RealtimeInbound("chat:send")
 *     onChatSend(params: unknown, reply: (payload: unknown) => void): void {
 *       const text = (params as { text?: unknown })?.text;
 *       if (typeof text !== "string") return;
 *       reply({ ok: true, echoed: text });
 *     }
 *   }
 */
export function RealtimeInbound(
  method: string,
  policy?: IChannelPolicy,
): MethodDecorator {
  return function (target, propertyKey) {
    const ctor = target.constructor;
    // Copie : sur une sous-classe, la lecture rend l'objet du PARENT.
    const map = { ...readMetadataMap(INBOUND_KEY, ctor) };
    map[method] = propertyKey;
    Reflect.defineMetadata(INBOUND_KEY, map, ctor);
    // Politique d'ÉCRITURE : jugée par security en plus de la lecture.
    declarePolicy(ctor, method, "write", policy);
  };
}

/**
 * Écouteur d'abonnement — reçoit le nom RÉEL du canal (`chat:room:42` pour un
 * écouteur posé sur `chat:room:*`) et la connexion qui vient d'y entrer.
 *
 * Une Promise rendue n'est pas attendue : l'abonnement est déjà acquitté, et
 * son rejet est journalisé comme une exception.
 */
export type RealtimeSubscribedListener = (
  channel: string,
  connection: IRealtimeConnection,
) => void | PromiseLike<void>;

/**
 * Décorateur **méthode** — appelle la méthode à chaque client qui ENTRE sur un canal (abonnement admis, demandé par le client ou imposé par le serveur).
 *
 * Le serveur publie un FAIT : « telle connexion est abonnée à tel canal ».
 * C'est l'application qui en tire sa conclusion — « la page est montée » pour
 * un écran de démarrage ou un kiosque, « un joueur est arrivé » pour une
 * partie. Sans lui, il ne restait qu'à détourner la fabrique du canal, qui
 * n'est appelée qu'au PREMIER abonné et ne voit donc pas les suivants.
 *
 * Garanties :
 *  - appelée une fois par abonnement OUVERT, après l'acquittement et l'état
 *    courant envoyés au client ; un `subscribe` répété sur un canal déjà tenu
 *    ne la rappelle pas ;
 *  - jamais pour un abonnement REFUSÉ — politique, `allow`, plafond de
 *    canaux, canal inconnu : elle ne voit que des membres admis ;
 *  - une exception (ou une Promise rejetée) est journalisée en ERROR et
 *    n'annule pas l'abonnement.
 *
 * Le nom accepte un motif (`chat:room:*`, même grammaire que les
 * politiques) ; un nom exact passe avant les motifs, puis le motif le plus
 * spécifique. L'écouteur est cherché sur le contrôleur qui SERT le canal.
 *
 * Coût : rien par trame. Au `subscribe`, une lecture dans une table calculée
 * une fois par classe ; une classe sans écouteur n'alloue rien.
 *
 * @param channel - nom exact du canal, ou motif d'une famille de canaux.
 *
 * @example
 *   class BootController extends RealtimeController {
 *     @RealtimeChannel("boot:screen")
 *     screen(): () => void {
 *       return () => {};
 *     }
 *
 *     @RealtimeSubscribed("boot:screen")
 *     onScreen(_channel: string, client: IRealtimeConnection): void {
 *       this.log(`page montée (${client.userId ?? "anonyme"})`);
 *     }
 *   }
 */
export function RealtimeSubscribed(channel: string): MethodDecorator {
  return function (target, propertyKey) {
    const ctor = target.constructor;
    // Copie : sur une sous-classe, la lecture rend l'objet du PARENT.
    const map = { ...readMetadataMap(SUBSCRIBED_KEY, ctor) };
    map[channel] = propertyKey;
    Reflect.defineMetadata(SUBSCRIBED_KEY, map, ctor);
  };
}

/**
 * Méthode d'action liée à son instance, appelable avec ses arguments réels —
 * plusieurs quand ses paramètres sont décorés (`@Body`, `@CurrentUser`…).
 */
export type RealtimeActionMethod = (...args: unknown[]) => unknown;

/**
 * Enveloppe posée sur une action décorée au handshake : reçoit la méthode liée
 * et son nom de propriété, rend le handler JSON-RPC à enregistrer.
 */
export type RealtimeActionWrapper = (
  method: RealtimeActionMethod,
  propertyKey: string | symbol,
) => RealtimeActionHandler;

/**
 * Lecture (lazy, au handshake) du registre des actions décorées.
 *
 * @param instance - le contrôleur de la connexion
 * @param wrap - enveloppe optionnelle de chaque action (résolution des
 *   paramètres décorés) ; sans elle, l'action reçoit la charge JSON-RPC brute
 * @returns les handlers par nom d'action, ou `null` si aucune n'est décorée
 */
export function getRealtimeActions(
  instance: object,
  wrap?: RealtimeActionWrapper,
): Record<string, RealtimeActionHandler> | null {
  const map = readMetadataMap(ACTIONS_KEY, instance.constructor);
  if (!map) return null;
  const out: Record<string, RealtimeActionHandler> = {};
  for (const [name, prop] of Object.entries(map)) {
    if (typeof prop !== "string" && typeof prop !== "symbol") continue;
    const fn = methodOf(instance, prop);
    if (isCallable(fn)) {
      const bound = fn.bind(instance);
      out[name] = wrap !== undefined ? wrap(bound, prop) : bound;
    }
  }
  return out;
}

/**
 * L'état rendu par un `snapshot()` décoré, s'il respecte le contrat de `publish`
 * (ADR-0021 S1). Sinon lève l'erreur de `publish`, mot pour mot : le hub la
 * rattrape (exception ou rejet) et la signale sans bloquer l'abonné.
 */
function checkedState(channel: string, state: unknown): object | undefined {
  if (!isRealtimePayload(state)) throw realtimePayloadError(channel, state);
  return state;
}

/** Lecture (lazy, au handshake) du registre des canaux décorés. */
export function getRealtimeChannels(
  instance: object,
): Record<string, RealtimeChannelFactory> | null {
  const map = readMetadataMap(CHANNELS_KEY, instance.constructor);
  if (!map) return null;
  const out: Record<string, RealtimeChannelFactory> = {};
  for (const [name, prop] of Object.entries(map)) {
    const fn = methodOf(instance, prop);
    if (!isCallable(fn)) continue;
    const factory = fn.bind(instance);
    // Appelée à l'ouverture du canal (1ᵉʳ abonné), jamais par frame : ce que
    // rend la méthode se vérifie ici plutôt que de le croire sur parole.
    out[name] = (channel, publish) => {
      const made = factory(channel, publish);
      if (isCallable(made)) return (): void => void made();
      if (!isRecord(made)) return NO_DISPOSE;
      const { dispose, snapshot } = made;
      return {
        dispose: isCallable(dispose) ? (): void => void dispose() : NO_DISPOSE,
        snapshot: isCallable(snapshot)
          ? (): object | undefined | PromiseLike<object | undefined> => {
              const state = snapshot();
              return isThenable(state)
                ? state.then((read) => checkedState(channel, read))
                : checkedState(channel, state);
            }
          : undefined,
      };
    };
  }
  return out;
}

/** Un motif décoré, compilé : sa source (clé du registre) et son expression. */
interface IDecoratedPattern {
  readonly source: string;
  readonly re: RegExp;
}

/**
 * Motifs décorés de chaque classe, compilés au premier besoin : du plus
 * spécifique au plus général. Par CLASSE et non par instance — un contrôleur
 * temps réel est instancié par connexion, ses motifs ne changent pas.
 */
const decoratedPatterns = new WeakMap<object, readonly IDecoratedPattern[]>();

/**
 * La fabrique décorée sous un MOTIF qui couvre `channel` — `@RealtimeChannel("chat:room:*")` sert `chat:room:42` —, ou `null` si aucun motif ne le couvre.
 *
 * Même grammaire que les politiques (`compileChannelPattern`) et même
 * départage (`channelPatternWeight`, le plus spécifique d'abord) : un nom
 * reçoit la fabrique du motif dont il reçoit la règle. Un motif refusé par la
 * grammaire (trop d'étoiles) ne sert rien — le hub le dit déjà au démarrage.
 * Cold path : appelé au premier abonné d'un canal qu'aucun nom exact ni
 * `createRealtimeChannel` ne produit.
 *
 * @param instance - le contrôleur ; ses motifs se lisent sur sa classe.
 * @param channels - le registre rendu par {@link getRealtimeChannels}.
 * @param channel - le nom demandé.
 */
export function patternChannelFactory(
  instance: object,
  channels: Readonly<Record<string, RealtimeChannelFactory>> | null,
  channel: string,
): RealtimeChannelFactory | null {
  if (channels === null) return null;
  let patterns = decoratedPatterns.get(instance.constructor);
  if (patterns === undefined) {
    const compiled: (IDecoratedPattern & { weight: number })[] = [];
    for (const source of Object.keys(channels)) {
      if (!source.includes("*")) continue;
      const re = compileChannelPattern(source);
      if (re !== null)
        compiled.push({ source, re, weight: channelPatternWeight(source) });
    }
    compiled.sort((a, b) => b.weight - a.weight);
    patterns = compiled;
    decoratedPatterns.set(instance.constructor, patterns);
  }
  for (const pattern of patterns) {
    if (pattern.re.test(channel)) return channels[pattern.source] ?? null;
  }
  return null;
}

/** Un écouteur sous motif, compilé : son expression, sa méthode, son poids. */
interface ISubscribedPattern {
  readonly re: RegExp;
  readonly prop: string | symbol;
  readonly weight: number;
}

/** Les écouteurs d'abonnement d'une classe : noms exacts, puis motifs triés. */
interface ISubscribedTable {
  readonly exact: ReadonlyMap<string, string | symbol>;
  readonly patterns: readonly ISubscribedPattern[];
}

/**
 * Table des écouteurs `@RealtimeSubscribed` de chaque classe, calculée à son
 * premier abonnement. `null` = la classe n'en déclare aucun : c'est ce qui
 * rend l'abonnement gratuit pour qui ne s'en sert pas (une lecture de
 * `WeakMap`, aucune métadonnée relue, aucune allocation).
 */
const subscribedTables = new WeakMap<object, ISubscribedTable | null>();

/** Construit (une fois par classe) la table de ses écouteurs, ou `null`. */
function subscribedTableOf(ctor: object): ISubscribedTable | null {
  const known = subscribedTables.get(ctor);
  if (known !== undefined) return known;
  const map = readMetadataMap(SUBSCRIBED_KEY, ctor);
  let table: ISubscribedTable | null = null;
  if (map !== undefined) {
    const exact = new Map<string, string | symbol>();
    const patterns: ISubscribedPattern[] = [];
    for (const [source, prop] of Object.entries(map)) {
      if (typeof prop !== "string" && typeof prop !== "symbol") continue;
      if (!source.includes("*")) {
        exact.set(source, prop);
        continue;
      }
      // Un motif que la grammaire refuse n'écoute rien — comme pour
      // `@RealtimeChannel`, dont il ne servirait d'ailleurs aucun canal.
      const re = compileChannelPattern(source);
      if (re !== null)
        patterns.push({ re, prop, weight: channelPatternWeight(source) });
    }
    patterns.sort((a, b) => b.weight - a.weight);
    table = { exact, patterns };
  }
  subscribedTables.set(ctor, table);
  return table;
}

/**
 * L'écouteur `@RealtimeSubscribed` que `instance` déclare pour `channel` — nom exact d'abord, puis le motif le plus spécifique —, ou `null`.
 *
 * Rendu NON lié : l'appelant l'invoque avec `instance` pour `this`, ce qui
 * n'alloue aucune fermeture. Appelé à chaque abonnement ouvert, jamais par
 * trame.
 *
 * @param instance - le contrôleur qui sert le canal.
 * @param channel - le nom réel du canal ouvert.
 */
export function getRealtimeSubscribed(
  instance: object,
  channel: string,
): ((...args: unknown[]) => unknown) | null {
  const table = subscribedTableOf(instance.constructor);
  if (table === null) return null;
  let prop = table.exact.get(channel);
  if (prop === undefined) {
    for (const pattern of table.patterns) {
      if (pattern.re.test(channel)) {
        prop = pattern.prop;
        break;
      }
    }
    if (prop === undefined) return null;
  }
  const fn = methodOf(instance, prop);
  return isCallable(fn) ? fn : null;
}

/** Lecture (lazy, au handshake) du registre des canaux inbound décorés. */
export function getRealtimeInbound(
  instance: object,
): Record<string, RealtimeInboundHandler> | null {
  const map = readMetadataMap(INBOUND_KEY, instance.constructor);
  if (!map) return null;
  const out: Record<string, RealtimeInboundHandler> = {};
  for (const [name, prop] of Object.entries(map)) {
    const fn = methodOf(instance, prop);
    if (isCallable(fn)) out[name] = fn.bind(instance);
  }
  return out;
}

/** Noms DÉCLARÉS d'une classe de contrôleur, par sorte — lus sans instance. */
export interface IDeclaredRealtimeNames {
  /** `@RealtimeAction`, puis la table statique `serverMethods` (#1311). */
  readonly actions: readonly string[];
  /** `@RealtimeChannel` — noms exacts et motifs (`chat:room:*`). */
  readonly channels: readonly string[];
  /** `@RealtimeInbound`. */
  readonly inbound: readonly string[];
}

/**
 * Les noms qu'une classe DÉCLARE sans être instanciée — ce qu'une autre route
 * de sa zone peut servir (ADR-0022 §11) : ses décorateurs, et pour les actions
 * la table statique `serverMethods` d'un contrôleur de contrat (#1311). Une
 * surcharge (`realtimeActions()`, `createRealtimeChannel`…) n'y figure pas
 * d'elle-même : elle ne se lit que sur une instance. Démarrage seulement.
 *
 * @param ctor - constructeur du contrôleur.
 * @throws BootConfigurationError si `serverMethods` n'a pas la forme attendue.
 */
export function getDeclaredRealtimeNames(ctor: object): IDeclaredRealtimeNames {
  const decorated = Object.keys(readMetadataMap(ACTIONS_KEY, ctor) ?? {});
  const fromTable = readContractMethodNames(ctor);
  return {
    actions:
      fromTable.length === 0
        ? decorated
        : [...new Set([...decorated, ...fromTable])],
    channels: Object.keys(readMetadataMap(CHANNELS_KEY, ctor) ?? {}),
    inbound: Object.keys(readMetadataMap(INBOUND_KEY, ctor) ?? {}),
  };
}

/**
 * La classe déclare-t-elle une ACTION (`@RealtimeAction`) sous ce nom ? Sert à refuser un `allow` posé sur une action, que rien n'appliquerait.
 *
 * @param ctor - constructeur du contrôleur.
 * @param name - nom d'action ou de canal.
 */
export function declaresAction(ctor: object, name: string): boolean {
  const map = readMetadataMap(ACTIONS_KEY, ctor);
  return map !== undefined && Object.prototype.hasOwnProperty.call(map, name);
}

/** Ce qu'une classe DÉCLARE sous un nom, par sorte — `null` : elle ne pose pas cette sorte. */
export interface IDeclaredPolicyKinds {
  readonly read: IChannelPolicy | null;
  readonly write: IChannelPolicy | null;
}

/**
 * Politiques déclarées par une classe de contrôleur (ADR-0022 §6, décision 1 quater) : ce qu'elle pose par sorte — que le hub résout ensuite avec les motifs des autres classes — et sa vue seule.
 */
export interface IDeclaredChannelPolicies {
  /** Vue de la classe SEULE, nom → politique de LECTURE (déclarée, sinon son écriture, sinon le défaut fermé d'une action). */
  readonly read: Record<string, IChannelPolicy>;
  /** Nom → ce que la classe déclare, sorte par sorte (sans héritage : le hub le calcule, motifs compris). */
  readonly kinds: Record<string, IDeclaredPolicyKinds>;
  /** Noms des actions décorées : chacune reçoit le défaut fermé comme REPLI au hub. */
  readonly actions: readonly string[];
}

/**
 * Politiques déclarées sur une CLASSE de contrôleur, validées et résolues par sorte — lues au démarrage du noyau, jamais par trame.
 *
 * Résolution indépendante de l'ordre des méthodes :
 * - l'écriture d'un nom est celle déclarée (`@RealtimeInbound`, `@RealtimeAction`
 *   avec politique, `@RealtimePolicy`) ; pour une action SANS politique, le
 *   défaut fermé, sauf si une lecture est déclarée — l'action en hérite alors ;
 * - la lecture est celle déclarée (`@RealtimeChannel`, `@RealtimePolicy`),
 *   sinon l'écriture : une application qui ne garde que l'écriture reste
 *   protégée en lecture ;
 * - `kinds` garde ce que la classe déclare, SANS héritage : le hub le fusionne
 *   avec les motifs de toutes les classes, sorte par sorte.
 *
 * @param ctor - constructeur du contrôleur.
 * @returns les deux tables, ou `null` si la classe ne déclare aucune politique.
 * @throws BootConfigurationError Une politique est illisible, ou deux
 *   déclarations d'une même sorte se contredisent : la classe, le canal et le
 *   défaut sont nommés.
 */
export function getDeclaredChannelPolicies(
  ctor: object,
): IDeclaredChannelPolicies | null {
  const readMap = readMetadataMap(POLICIES_KEY, ctor);
  const writeMap = readMetadataMap(WRITE_POLICIES_KEY, ctor);
  const actions = readMetadataMap(ACTIONS_KEY, ctor);
  if (readMap === undefined && writeMap === undefined && actions === undefined)
    return null;
  const owner = typeof ctor === "function" ? ctor.name : "(contrôleur)";
  const conflicts = readMetadataMap(CONFLICTS_KEY, ctor);
  if (conflicts !== undefined) {
    for (const [name, kind] of Object.entries(conflicts)) {
      const which = kind === "read" ? "LECTURE" : "ÉCRITURE";
      throw new BootConfigurationError(
        `${owner} : le canal temps réel « ${name} » déclare deux politiques de ` +
          `${which} différentes — une seule s'appliquerait, l'autre disparaîtrait ` +
          `sans un mot. Garder une seule déclaration ; pour garder la lecture et ` +
          `l'écriture séparément : @RealtimeChannel(nom, lecture) et ` +
          `@RealtimeInbound(nom, écriture).`,
      );
    }
  }
  if (readMap !== undefined) assertPolicyMap(owner, readMap);
  if (writeMap !== undefined) assertPolicyMap(owner, writeMap);
  const read: Record<string, IChannelPolicy> = {};
  const kinds: Record<string, IDeclaredPolicyKinds> = {};
  let any = false;
  if (readMap !== undefined) {
    for (const [name, policy] of Object.entries(readMap)) {
      read[name] = policy;
      kinds[name] = { read: policy, write: null };
      any = true;
    }
  }
  if (writeMap !== undefined) {
    for (const [name, policy] of Object.entries(writeMap)) {
      kinds[name] = { read: kinds[name]?.read ?? null, write: policy };
      read[name] ??= policy; // la lecture hérite de l'écriture
      any = true;
    }
  }
  const actionNames = actions === undefined ? [] : Object.keys(actions);
  for (const name of actionNames) {
    if (Object.hasOwn(read, name)) continue; // déclarée : l'action en hérite
    read[name] = DEFAULT_ACTION_POLICY;
    any = true;
  }
  return any ? { read, kinds, actions: actionNames } : null;
}

/**
 * Politiques de LECTURE déclarées sur une CLASSE de contrôleur (`@RealtimeChannel`/`@RealtimeInbound`/`@RealtimeAction`/`@RealtimePolicy`), validées — lues au démarrage du noyau, jamais par trame.
 *
 * La lecture d'un nom est celle exigée au `subscribe` ; une écriture distincte
 * se lit par {@link getDeclaredChannelPolicies}.
 *
 * @param ctor - constructeur du contrôleur.
 * @returns nom de canal ou de méthode → politique de lecture, ou `null` si la
 *   classe n'en déclare aucune.
 * @throws BootConfigurationError Une politique est illisible ou contredite :
 *   la classe, le canal et le défaut sont nommés.
 */
export function getChannelPoliciesOf(
  ctor: object,
): Record<string, IChannelPolicy> | null {
  return getDeclaredChannelPolicies(ctor)?.read ?? null;
}

/**
 * Politiques déclarées sur la classe d'une instance de contrôleur — même lecture que {@link getChannelPoliciesOf}.
 *
 * @param instance - contrôleur instancié.
 * @returns nom → politique, ou `null` si aucune.
 */
export function getRealtimeChannelPolicies(
  instance: object,
): Record<string, IChannelPolicy> | null {
  return getChannelPoliciesOf(instance.constructor);
}

/**
 * Préfixes de canaux **broadcast** déclarés statiquement, tous controllers
 * confondus. Rempli à l'IMPORT des classes (le décorateur s'exécute au
 * chargement du module), donc connu **avant** tout trafic. `Set` : la
 * déclaration est idempotente et deux endpoints peuvent partager un préfixe.
 */
const declaredBroadcastPrefixes = new Set<string>();

/**
 * Décorateur **classe** — déclare les préfixes de canaux **broadcast**
 * (cross-process) servis par cet endpoint : leurs publications traversent le
 * {@link IBackplane} au lieu de rester dans le processus.
 *
 * POURQUOI STATIQUE (trouvé sur un banc multi-pods) : la politique de forward
 * est une propriété du code, pas de l'instant. Déclarée seulement au handshake
 * — via l'override `realtimeBroadcastChannels()` — elle laissait un pod qui
 * publie **sans abonné local** (job planifié, webhook, worker) ne rien
 * propager : `publish` évaluait « pas broadcast », en silence. Ici la
 * déclaration existe dès l'import de la classe ; le service l'applique au hub
 * au boot, identiquement sur tous les pods.
 *
 * @example
 *   \@RealtimeBroadcast("chat:", "presence:")
 *   \@controller("/api/chat")
 *   class ChatController extends RealtimeController { … }
 *
 * @param prefixes - préfixes de canal (`"chat:"` couvre `chat:room1:1000`).
 */
export function RealtimeBroadcast(...prefixes: string[]): ClassDecorator {
  return function (): void {
    for (const prefix of prefixes) declaredBroadcastPrefixes.add(prefix);
  };
}

/** Préfixes broadcast déclarés par décorateur (introspection / tests). */
export function getDeclaredBroadcastPrefixes(): string[] {
  return [...declaredBroadcastPrefixes];
}

/**
 * Applique au hub les préfixes broadcast déclarés statiquement. Appelé au boot
 * par `RealtimeService` — avant tout trafic, donc la politique est en place que
 * le pod ait ou non reçu une connexion. Idempotent
 * ({@link RealtimeHub.markBroadcastChannel} l'est déjà).
 *
 * @param hub - hub à configurer (celui du processus).
 */
export function applyDeclaredBroadcastPrefixes(hub: {
  markBroadcastChannel(prefix: string): void;
}): void {
  for (const prefix of declaredBroadcastPrefixes) {
    hub.markBroadcastChannel(prefix);
  }
}
