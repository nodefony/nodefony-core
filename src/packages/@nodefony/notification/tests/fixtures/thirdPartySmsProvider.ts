/**
 * Un fournisseur SMS tel qu'un TIERS l'écrirait dans son propre paquet
 * (S-notif-22) : il n'importe QUE la surface publique du module (le barrel,
 * équivalent de `@nodefony/notification`) et n'y touche pas. Il joue
 * l'API d'un opérateur par un code de statut HTTP dicté.
 *
 * Le banc `providerChannels.test.ts` vérifie qu'aucun autre import n'y entre.
 */
import type { DeliveryOutcome } from "nodefony";
import type { IChannelDelivery, ISmsMessage, ISmsProvider } from "../../index";

/** Un appel reçu par l'« opérateur ». */
export interface IOperatorCall {
  readonly to: string;
  readonly text: string;
  /** Clé d'idempotence transmise à l'opérateur : l'identifiant du message. */
  readonly idempotencyKey: string;
}

/** Fournisseur d'essai : statut HTTP de l'opérateur → verdict de la file. */
export class ThirdPartySmsProvider implements ISmsProvider {
  readonly name = "third-party-operator";
  readonly calls: IOperatorCall[] = [];
  readonly #statuses: number[];

  /** @param statuses - statuts rendus par l'opérateur, dans l'ordre ; ensuite 200. */
  constructor(...statuses: number[]) {
    this.#statuses = statuses;
  }

  deliver(
    message: ISmsMessage,
    delivery: IChannelDelivery,
  ): Promise<DeliveryOutcome> {
    this.calls.push({
      to: message.to,
      text: message.text,
      idempotencyKey: delivery.messageId,
    });
    const status = this.#statuses.shift() ?? 200;
    return Promise.resolve(
      status < 300
        ? "sent"
        : status === 429 || status >= 500
          ? "retry"
          : "failed",
    );
  }
}
