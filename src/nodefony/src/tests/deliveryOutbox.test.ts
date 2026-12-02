import { MemoryDeliveryOutbox } from "../delivery/MemoryDeliveryOutbox";
import { runDeliveryOutboxContract } from "./support/deliveryOutboxContract";

/**
 * Le banc de contrat UNIQUE de la boîte d'envoi, éprouvé d'abord sur
 * l'implémentation de référence : un banc qui ne passe pas en mémoire accuse le
 * banc, pas le backend.
 */
describe("MemoryDeliveryOutbox", () => {
  let outbox = new MemoryDeliveryOutbox();
  runDeliveryOutboxContract({
    outbox: () => outbox,
    clear: () => {
      outbox = new MemoryDeliveryOutbox();
      return Promise.resolve();
    },
  });
});
