import type {
  IRealtimeTransport,
  RealtimeFrameData,
  RealtimeOutboundData,
} from "../../realtime/IRealtimeTransport";
import { TransportState } from "../../realtime/IRealtimeTransport";

/**
 * Le moteur est-il React Native ? Il le DÉCLARE lui-même : `navigator.product`
 * vaut `"ReactNative"` (`Libraries/Core/setUpNavigator.js`). Ce n'est pas une
 * déduction d'une plateforme : c'est la seule façon de choisir la forme des
 * en-têtes, que l'exécution ne trahit pas — le `WebSocket` de React Native lit
 * un objet en second argument comme « aucun sous-protocole », sans lever, et
 * jette alors les en-têtes en silence.
 */
function isReactNative(): boolean {
  // Lu comme `unknown` : le type DOM promet un `navigator` que certains moteurs
  // n'ont pas — par `globalThis`, son absence rend `undefined`, sans `ReferenceError`.
  const nav: unknown = Reflect.get(globalThis, "navigator");
  return (
    typeof nav === "object" &&
    nav !== null &&
    Reflect.get(nav, "product") === "ReactNative"
  );
}

/**
 * Un `WebSocket` dont la poignée de main porte des en-têtes. Le standard ne
 * prend que des sous-protocoles en second argument ; deux moteurs en acceptent
 * davantage, chacun à sa façon :
 *
 * - Node (undici) : un objet `{ protocols, headers }` en SECOND argument ;
 * - React Native : `headers` dans un objet en TROISIÈME argument, les
 *   sous-protocoles restant en second (`Libraries/WebSocket/WebSocket.js`).
 *
 * Chacun ignore la forme de l'autre sans lever : la forme se choisit donc sur
 * l'identité que React Native déclare ({@link isReactNative}). Le type DOM ne
 * connaît aucune des deux : la construction passe par `Reflect.construct`, et
 * `instanceof` rend son type au résultat. Un navigateur lit l'objet comme un
 * sous-protocole invalide et lève (`SyntaxError`) : son refus se CONSTATE à la
 * construction.
 *
 * Limite : un décor qui pose `navigator.product = "ReactNative"` en gardant le
 * `WebSocket` d'undici (des tests sous Node) part SANS ses en-têtes — undici
 * ignore le troisième argument. Un tel décor injecte sa fabrique de transport.
 *
 * @throws TypeError — ce `WebSocket` n'accepte pas d'en-têtes (navigateur), ou
 *   un en-tête est refusé par le transport — sans citer sa valeur
 */
function withHeaders(
  url: string,
  protocols: readonly string[] | undefined,
  headers: Readonly<Record<string, string>>,
): WebSocket {
  let ws: unknown;
  try {
    ws = isReactNative()
      ? Reflect.construct(WebSocket, [
          url,
          protocols === undefined ? null : [...protocols],
          { headers },
        ])
      : Reflect.construct(WebSocket, [
          url,
          { protocols: protocols === undefined ? [] : [...protocols], headers },
        ]);
  } catch (cause) {
    // Le navigateur refuse l'objet en sous-protocole : `SyntaxError` (DOMException
    // du même nom). Tout autre refus vient d'un en-tête invalide — sa cause cite
    // la valeur (un cookie, un jeton) : elle n'est pas transmise.
    if (
      cause instanceof SyntaxError ||
      (cause instanceof Error && cause.name === "SyntaxError")
    ) {
      throw new TypeError(
        "[nodefony] en-têtes de poignée de main refusés par ce WebSocket : un navigateur authentifie la socket par son cookie de session — `token` et `headers` ne servent que hors navigateur (Node, React Native)",
        { cause },
      );
    }
    // oxlint-disable-next-line eslint/preserve-caught-error -- la cause d'origine cite la valeur de l'en-tête (cookie, jeton) : la chaîner la ferait fuiter dans tout journal ; seul son type est transmis.
    throw new TypeError(
      "[nodefony] en-tête de poignée de main refusé par le transport (nom ou valeur invalide) — valeur non citée",
      { cause: new Error(cause instanceof Error ? cause.name : typeof cause) },
    );
  }
  if (!(ws instanceof WebSocket))
    throw new TypeError("[nodefony] WebSocket non construit");
  return ws;
}

/**
 * BrowserWsTransport — transport {@link IRealtimeTransport} pour le navigateur :
 * wrap d'un `WebSocket` natif. Volontairement « bête » : il ouvre/envoie/ferme et
 * relaie les events. L'orchestration (reconnect, backoff, heartbeat, state machine)
 * vit AU-DESSUS dans `NodefonySocket` — qui crée un transport NEUF à chaque tentative.
 *
 * L'URL reçue est déjà normalisée (ws/wss) par l'appelant, et ne porte jamais
 * le jeton — il voyage dans `headers` ; l'offre de sous-protocoles aussi (cf
 * `RealtimeTransportFactory`).
 */
export class BrowserWsTransport implements IRealtimeTransport {
  private ws: WebSocket | null = null;
  private _onOpen: (() => void) | null = null;
  private _onMessage: ((raw: RealtimeFrameData) => void) | null = null;
  private _onClose: ((code: number, reason: string) => void) | null = null;
  private _onError: ((err: unknown) => void) | null = null;

  /**
   * @param url - adresse `ws:`/`wss:` déjà normalisée.
   * @param protocols - sous-protocoles offerts (RFC 6455 §1.9), par préférence ;
   *   absent = aucun en-tête `Sec-WebSocket-Protocol`, le handshake d'avant #618.
   * @param headers - en-têtes de la poignée de main, hors navigateur seulement
   *   (`NodefonySocketOptions.headers`, jeton compris)
   */
  constructor(
    private readonly url: string,
    private readonly protocols?: readonly string[],
    private readonly headers?: Readonly<Record<string, string>>,
  ) {}

  /**
   * Ouvre la socket.
   *
   * @throws TypeError — des en-têtes demandés à un `WebSocket` qui n'en prend
   *   pas (celui d'un navigateur)
   */
  connect(): void {
    // `addEventListener` plutôt qu'une affectation `onopen = …` : une affectation
    // REMPLACE le gestionnaire précédent, y compris celui qu'un code tiers aurait
    // posé sur la même socket. Ici la socket vient d'être créée, donc rien n'est
    // encore écrasé — mais la forme qui ne peut pas voler un gestionnaire est
    // celle qu'on veut voir recopiée.
    // La copie de l'offre : `WebSocket` exige un `string[]` mutable. Une par
    // tentative de connexion, jamais par trame.
    const ws =
      this.headers !== undefined
        ? withHeaders(this.url, this.protocols, this.headers)
        : this.protocols === undefined
          ? new WebSocket(this.url)
          : new WebSocket(this.url, [...this.protocols]);
    // `arraybuffer` plutôt que le défaut `blob` : la taille se lit sans attendre,
    // et une trame binaire reste à sa place dans l'ordre des trames texte.
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.addEventListener("open", () => this._onOpen?.());
    // Tout est relayé, binaire compris : trier ici rendait l'écart invisible.
    // C'est l'endpoint qui écarte, et qui le dit (#451). Les octets sortent en
    // `Uint8Array`, le type du contrat des deux côtés : une vue sur l'`ArrayBuffer`
    // reçu, sans copie.
    ws.addEventListener("message", (ev: MessageEvent<string | ArrayBuffer>) => {
      const data = ev.data;
      this._onMessage?.(typeof data === "string" ? data : new Uint8Array(data));
    });
    ws.addEventListener("close", (ev: CloseEvent) => {
      this.ws = null;
      this._onClose?.(ev.code, ev.reason);
    });
    ws.addEventListener("error", () =>
      this._onError?.(new Error("websocket error")),
    );
  }

  send(raw: RealtimeOutboundData): void {
    if (this.ws?.readyState === TransportState.OPEN) this.ws.send(raw);
  }

  close(code?: number, reason?: string): void {
    this.ws?.close(code, reason);
  }

  get readyState(): number {
    return this.ws?.readyState ?? TransportState.CLOSED;
  }

  /** Octets que le navigateur n'a pas encore écoulés sur le réseau. */
  get bufferedAmount(): number {
    return this.ws?.bufferedAmount ?? 0;
  }

  onOpen(cb: () => void): void {
    this._onOpen = cb;
  }
  onMessage(cb: (raw: RealtimeFrameData) => void): void {
    this._onMessage = cb;
  }
  onClose(cb: (code: number, reason: string) => void): void {
    this._onClose = cb;
  }
  onError(cb: (err: unknown) => void): void {
    this._onError = cb;
  }
}

export default BrowserWsTransport;
