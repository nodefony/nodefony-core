import { setTimeout as delay } from "node:timers/promises";
import { Controller, route, controller } from "@nodefony/framework";
import { Context } from "@nodefony/http";

/** Attente de l'écouteur `onConnect` : bien au-delà d'un aller-retour local. */
const ON_CONNECT_DELAY_MS = 150;

/**
 * Banc de #1041 : une route WebSocket dont un écouteur `onConnect` ATTEND,
 * comme le ferait une session ou une base. Une trame envoyée par le client
 * dès l'ouverture doit être servie, pas perdue pendant cette attente.
 */
@controller("/nodefony/test/ws-early-frame")
class WsEarlyFrameController extends Controller {
  constructor(context: Context) {
    super("WsEarlyFrameController", context);
    // Instancié au handshake, AVANT `connect()` : l'écouteur est en place
    // quand le contexte émet `onConnect`.
    context.once("onConnect", () => delay(ON_CONNECT_DELAY_MS));
  }

  @route("route-websocket-early-frame", {
    path: "",
    requirements: { methods: ["WEBSOCKET"] },
  })
  async echo(message: string | Buffer | null) {
    if (!message) {
      return this.renderJson({ handshake: true });
    }
    return this.render(message.toString());
  }
}

export default WsEarlyFrameController;
