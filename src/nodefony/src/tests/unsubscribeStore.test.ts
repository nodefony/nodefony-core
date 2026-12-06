import assert from "node:assert/strict";
import { MemoryUnsubscribeStore } from "../delivery/MemoryUnsubscribeStore";
import {
  getUnsubscribeStoreFactory,
  listUnsubscribeStores,
  registerUnsubscribeStore,
} from "../delivery/unsubscribeStoreRegistry";
import { runUnsubscribeStoreContract } from "./support/unsubscribeStoreContract";

/**
 * Le banc de contrat UNIQUE du registre des désinscriptions, éprouvé d'abord
 * sur l'implémentation de référence : un banc qui ne passe pas en mémoire
 * accuse le banc, pas le backend.
 */
describe("MemoryUnsubscribeStore", () => {
  let store = new MemoryUnsubscribeStore();
  runUnsubscribeStoreContract({
    store: () => store,
    clear: () => {
      store = new MemoryUnsubscribeStore();
      return Promise.resolve();
    },
  });
});

describe("registre des registres de désinscriptions", () => {
  it("n'offre AUCUN registre mémoire : sans base, pas de publicité (ADR-0031 N8)", () => {
    assert.equal(getUnsubscribeStoreFactory("memory"), undefined);
    assert.equal(listUnsubscribeStores().includes("memory"), false);
  });

  it("un nom inconnu rend undefined, une fabrique enregistrée est rendue telle quelle", () => {
    assert.equal(getUnsubscribeStoreFactory("nope"), undefined);
    const factory = (): MemoryUnsubscribeStore => new MemoryUnsubscribeStore();
    registerUnsubscribeStore("unit-probe", factory);
    assert.equal(getUnsubscribeStoreFactory("unit-probe"), factory);
    assert.ok(listUnsubscribeStores().includes("unit-probe"));
  });
});
