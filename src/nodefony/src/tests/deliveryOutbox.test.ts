import assert from "node:assert/strict";
import { MemoryDeliveryOutbox } from "../delivery/MemoryDeliveryOutbox";
import {
  getDeliveryOutboxFactory,
  listDeliveryOutboxes,
  registerDeliveryOutbox,
} from "../delivery/deliveryOutboxRegistry";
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

describe("registre des boîtes d'envoi", () => {
  it("offre la boîte mémoire sans rien enregistrer, une instance neuve par appel", () => {
    const factory = getDeliveryOutboxFactory("memory");
    assert.ok(factory, "la référence est enregistrée à l'import");
    const a = factory();
    assert.ok(a instanceof MemoryDeliveryOutbox);
    assert.notEqual(a, factory());
    assert.ok(listDeliveryOutboxes().includes("memory"));
  });

  it("un nom inconnu rend undefined, une fabrique enregistrée est rendue telle quelle", () => {
    assert.equal(getDeliveryOutboxFactory("absent-outbox"), undefined);
    const factory = (): MemoryDeliveryOutbox => new MemoryDeliveryOutbox();
    registerDeliveryOutbox("test-outbox", factory);
    assert.equal(getDeliveryOutboxFactory("test-outbox"), factory);
  });
});
