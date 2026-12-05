import assert from "node:assert/strict";
import type {
  IUnsubscribeRecord,
  IUnsubscribeStore,
} from "../../delivery/IUnsubscribeStore";

/**
 * **Banc de contrat UNIQUE** du registre des désinscriptions
 * (`IUnsubscribeStore`). Vit au CŒUR, propriétaire du contrat ; la mémoire,
 * Drizzle (sqlite, postgres, mysql/mariadb) et Mongoose branchent EXACTEMENT
 * cette suite — un écart entre backends devient un test rouge.
 */
export interface IUnsubscribeStoreContractHarness {
  /** Le registre sous test (résolu paresseusement). */
  store: () => IUnsubscribeStore;
  /** Ardoise propre, appelée avant chaque cas. */
  clear: () => Promise<void>;
}

/** Après 2100 : au-delà de 2³² ms, une colonne d'entier 32 bits tronquerait. */
const T0 = 4_200_000_000_000;
const ADA = "ada@example.org";
const BOB = "bob@example.org";

function refusal(
  recipient: string,
  topic: string,
  createdAt: number = T0,
): IUnsubscribeRecord {
  return { recipient, topic, createdAt };
}

/** Déroule la suite du contrat du registre des désinscriptions. */
export function runUnsubscribeStoreContract(
  harness: IUnsubscribeStoreContractHarness,
): void {
  const store = (): IUnsubscribeStore => harness.store();

  describe("IUnsubscribeStore — contrat du registre des désinscriptions", () => {
    beforeEach(async () => {
      await harness.clear();
    });

    it("vide : personne n'a rien refusé", async () => {
      assert.equal(await store().has(ADA, "newsletter"), false);
      assert.equal(await store().count(), 0);
    });

    it("un refus vaut pour CE destinataire et CE sujet, rien d'autre", async () => {
      assert.equal(await store().add(refusal(ADA, "newsletter")), true);
      assert.equal(await store().has(ADA, "newsletter"), true);
      assert.equal(await store().has(ADA, "default"), false);
      assert.equal(await store().has(BOB, "newsletter"), false);
      assert.equal(await store().count(), 1);
    });

    it("idempotent : un second refus du même couple n'en range pas un autre", async () => {
      assert.equal(await store().add(refusal(ADA, "newsletter", T0)), true);
      assert.equal(
        await store().add(refusal(ADA, "newsletter", T0 + 1000)),
        false,
      );
      assert.equal(await store().count(), 1);
    });

    it("deux refus CONCURRENTS du même couple : un seul est nouveau", async () => {
      const results = await Promise.all([
        store().add(refusal(ADA, "newsletter")),
        store().add(refusal(ADA, "newsletter")),
      ]);
      assert.deepEqual(
        results.filter((fresh) => fresh),
        [true],
        "exactement un add doit rendre true",
      );
      assert.equal(await store().count(), 1);
    });

    it("comparaison exacte : la casse distingue (la normalisation est au canal)", async () => {
      await store().add(refusal(ADA, "newsletter"));
      assert.equal(await store().has("Ada@Example.org", "newsletter"), false);
      assert.equal(await store().has(ADA, "Newsletter"), false);
      assert.equal(
        await store().add(refusal("Ada@Example.org", "newsletter")),
        true,
      );
      assert.equal(await store().count(), 2);
    });

    it("retirer un refus : le destinataire consent de nouveau, les autres sujets restent", async () => {
      await store().add(refusal(ADA, "newsletter"));
      await store().add(refusal(ADA, "promo"));
      assert.equal(await store().remove(ADA, "newsletter"), true);
      assert.equal(await store().has(ADA, "newsletter"), false);
      assert.equal(await store().has(ADA, "promo"), true);
      assert.equal(await store().remove(ADA, "newsletter"), false);
      assert.equal(await store().remove(BOB, "promo"), false);
      assert.equal(await store().count(), 1);
    });

    it("porte une adresse de 254 caractères et un sujet de 64 (bornes RFC 5321 et du module)", async () => {
      // 254 = longueur maximale d'un chemin RFC 5321 §4.5.3.1.3 moins les chevrons.
      const local = "l".repeat(64);
      const domain = `${"d".repeat(63)}.${"e".repeat(63)}.${"f".repeat(57)}.org`;
      const longest = `${local}@${domain}`;
      assert.equal(longest.length, 254);
      const topic = "t".repeat(64);
      await store().add(refusal(longest, topic));
      assert.equal(await store().has(longest, topic), true);
      assert.equal(await store().has(longest.slice(0, -1), topic), false);
    });

    it("porte un destinataire non ASCII (adresse internationalisée, RFC 6531)", async () => {
      const intl = "élodie@exemple.fr";
      await store().add(refusal(intl, "newsletter"));
      assert.equal(await store().has(intl, "newsletter"), true);
      assert.equal(await store().has("elodie@exemple.fr", "newsletter"), false);
    });
  });
}
