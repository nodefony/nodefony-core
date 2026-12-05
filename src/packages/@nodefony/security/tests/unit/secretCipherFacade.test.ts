import { expect } from "chai";
import * as core from "nodefony";
import * as facade from "../../nodefony/src/crypto/secretCipher";

/**
 * Le chiffrement réversible vit au CŒUR (`nodefony`, `runtime/secretCipher.ts`),
 * où notification le lit aussi. security le RÉEXPORTE pour ses imports
 * historiques : ce test refuse qu'une copie y renaisse — deux implémentations
 * d'une même règle divergent en silence. Le comportement est éprouvé au cœur
 * (`src/nodefony/src/tests/secretCipher.test.ts`).
 */
describe("secretCipher — security réexporte la brique du cœur, sans copie", () => {
  it.each([
    ["deriveKey", facade.deriveKey, core.deriveKey],
    ["encryptSecret", facade.encryptSecret, core.encryptSecret],
    ["decryptSecret", facade.decryptSecret, core.decryptSecret],
    [
      "generateEphemeralKey",
      facade.generateEphemeralKey,
      core.generateEphemeralKey,
    ],
  ] as const)("%s est la fonction du cœur", (_name, reexported, original) => {
    expect(reexported).to.equal(original);
  });
});
