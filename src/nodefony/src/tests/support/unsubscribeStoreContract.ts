import assert from "node:assert/strict";
import {
  type IUnsubscribeRecord,
  type IUnsubscribeStore,
  UNSUBSCRIBE_ALL_TOPICS,
  UNSUBSCRIBE_FIELD_LENGTHS,
  UNSUBSCRIBE_SOURCES,
  type UnsubscribeSource,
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
const MAIL = "mail";
const SMS = "sms";
const ADA = "ada@example.org";
const BOB = "bob@example.org";
const MESSAGE_ID = "0b8f2c1e-6a4d-4f7b-9c3e-2d5a1b7e8f90";

function refusal(
  recipient: string,
  topic: string,
  overrides: Partial<IUnsubscribeRecord> = {},
): IUnsubscribeRecord {
  return {
    channel: MAIL,
    recipient,
    topic,
    source: "one-click",
    messageId: MESSAGE_ID,
    createdAt: T0,
    ...overrides,
  };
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
      assert.equal(await store().has(MAIL, ADA, "newsletter"), false);
      assert.equal(await store().get(MAIL, ADA, "newsletter"), null);
      assert.equal(await store().count(), 0);
    });

    it("un refus vaut pour CE canal, CE destinataire et CE sujet, rien d'autre", async () => {
      assert.equal(await store().add(refusal(ADA, "newsletter")), true);
      assert.equal(await store().has(MAIL, ADA, "newsletter"), true);
      assert.equal(await store().has(MAIL, ADA, "default"), false);
      assert.equal(await store().has(MAIL, BOB, "newsletter"), false);
      assert.equal(await store().has(SMS, ADA, "newsletter"), false);
      assert.equal(await store().count(), 1);
    });

    it("rend chaque colonne telle qu'écrite — date au-delà de 2³² ms comprise", async () => {
      const written = refusal(ADA, "newsletter", { source: "page" });
      await store().add(written);
      assert.deepEqual(await store().get(MAIL, ADA, "newsletter"), written);
    });

    it("un refus sans message garde messageId à null", async () => {
      const written = refusal(ADA, "newsletter", {
        source: "api",
        messageId: null,
      });
      await store().add(written);
      assert.deepEqual(await store().get(MAIL, ADA, "newsletter"), written);
    });

    it("range chacune des origines (one-click, page, mailto, api)", async () => {
      for (const source of UNSUBSCRIBE_SOURCES) {
        await store().add(refusal(ADA, `t-${source}`, { source }));
      }
      for (const source of UNSUBSCRIBE_SOURCES) {
        const read: UnsubscribeSource | undefined = (
          await store().get(MAIL, ADA, `t-${source}`)
        )?.source;
        assert.equal(read, source);
      }
      assert.equal(await store().count(), UNSUBSCRIBE_SOURCES.length);
    });

    it("le même destinataire et le même sujet sur deux canaux font deux refus", async () => {
      assert.equal(await store().add(refusal(ADA, "newsletter")), true);
      assert.equal(
        await store().add(refusal(ADA, "newsletter", { channel: SMS })),
        true,
      );
      assert.equal(await store().count(), 2);
      assert.equal(await store().remove(SMS, ADA, "newsletter"), true);
      assert.equal(await store().has(MAIL, ADA, "newsletter"), true);
    });

    it("idempotent : un second refus de la même clé ne change rien, l'origine d'abord rangée reste", async () => {
      const first = refusal(ADA, "newsletter");
      assert.equal(await store().add(first), true);
      assert.equal(
        await store().add(
          refusal(ADA, "newsletter", {
            source: "api",
            messageId: null,
            createdAt: T0 + 1000,
          }),
        ),
        false,
      );
      assert.equal(await store().count(), 1);
      assert.deepEqual(await store().get(MAIL, ADA, "newsletter"), first);
    });

    it("deux refus CONCURRENTS de la même clé : un seul est nouveau", async () => {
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
      assert.equal(
        await store().has(MAIL, "Ada@Example.org", "newsletter"),
        false,
      );
      assert.equal(await store().has(MAIL, ADA, "Newsletter"), false);
      assert.equal(await store().has("Mail", ADA, "newsletter"), false);
      assert.equal(
        await store().add(refusal("Ada@Example.org", "newsletter")),
        true,
      );
      assert.equal(await store().count(), 2);
    });

    it("le sujet « * » refuse tous les sujets de CE canal, et seulement de lui", async () => {
      await store().add(
        refusal(ADA, UNSUBSCRIBE_ALL_TOPICS, { source: "page" }),
      );
      assert.equal(await store().has(MAIL, ADA, "newsletter"), true);
      assert.equal(await store().has(MAIL, ADA, "default"), true);
      assert.equal(await store().has(MAIL, ADA, UNSUBSCRIBE_ALL_TOPICS), true);
      assert.equal(await store().has(SMS, ADA, "newsletter"), false);
      assert.equal(await store().has(MAIL, BOB, "newsletter"), false);
      // `get` lit la clé exacte : « * » n'y est pas étendu.
      assert.equal(await store().get(MAIL, ADA, "newsletter"), null);
      assert.equal(
        (await store().get(MAIL, ADA, UNSUBSCRIBE_ALL_TOPICS))?.topic,
        UNSUBSCRIBE_ALL_TOPICS,
      );
      assert.equal(await store().count(), 1);
    });

    it("retirer un sujet laisse « * » en place ; retirer « * » rend le canal", async () => {
      await store().add(refusal(ADA, "newsletter"));
      await store().add(refusal(ADA, UNSUBSCRIBE_ALL_TOPICS));
      assert.equal(await store().remove(MAIL, ADA, "newsletter"), true);
      assert.equal(await store().has(MAIL, ADA, "newsletter"), true);
      assert.equal(
        await store().remove(MAIL, ADA, UNSUBSCRIBE_ALL_TOPICS),
        true,
      );
      assert.equal(await store().has(MAIL, ADA, "newsletter"), false);
      assert.equal(await store().count(), 0);
    });

    it("retirer un refus : le destinataire consent de nouveau, les autres sujets restent", async () => {
      await store().add(refusal(ADA, "newsletter"));
      await store().add(refusal(ADA, "promo"));
      assert.equal(await store().remove(MAIL, ADA, "newsletter"), true);
      assert.equal(await store().has(MAIL, ADA, "newsletter"), false);
      assert.equal(await store().has(MAIL, ADA, "promo"), true);
      assert.equal(await store().remove(MAIL, ADA, "newsletter"), false);
      assert.equal(await store().remove(MAIL, BOB, "promo"), false);
      assert.equal(await store().remove(SMS, ADA, "promo"), false);
      assert.equal(await store().count(), 1);
    });

    it("porte chaque champ à sa longueur maximale (UNSUBSCRIBE_FIELD_LENGTHS)", async () => {
      const max = UNSUBSCRIBE_FIELD_LENGTHS;
      const local = "l".repeat(64);
      const domain = `${"d".repeat(63)}.${"e".repeat(63)}.${"f".repeat(57)}.org`;
      const longest = `${local}@${domain}`;
      assert.equal(longest.length, max.recipient);
      const written = refusal(longest, "t".repeat(max.topic), {
        channel: "c".repeat(max.channel),
        messageId: "m".repeat(max.messageId),
      });
      await store().add(written);
      assert.deepEqual(
        await store().get(written.channel, longest, written.topic),
        written,
      );
      assert.equal(
        await store().has(written.channel, longest.slice(0, -1), written.topic),
        false,
      );
    });

    it("porte un destinataire non ASCII (adresse internationalisée, RFC 6531)", async () => {
      const intl = "élodie@exemple.fr";
      await store().add(refusal(intl, "newsletter"));
      assert.equal(await store().has(MAIL, intl, "newsletter"), true);
      assert.equal(
        await store().has(MAIL, "elodie@exemple.fr", "newsletter"),
        false,
      );
      assert.equal(
        (await store().get(MAIL, intl, "newsletter"))?.recipient,
        intl,
      );
    });
  });
}
