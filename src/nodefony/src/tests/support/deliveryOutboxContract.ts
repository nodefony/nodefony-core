import assert from "node:assert/strict";
import type {
  IDeliveryOutbox,
  IOutboxRecord,
} from "../../delivery/IDeliveryOutbox";

/**
 * **Banc de contrat UNIQUE** de la boîte d'envoi durable (`IDeliveryOutbox`).
 * Vit au CŒUR, propriétaire du contrat ; la mémoire, Drizzle (sqlite, postgres,
 * mysql/mariadb) et Mongoose branchent EXACTEMENT cette suite — un écart de
 * comportement entre backends devient un test rouge, par construction.
 *
 * Toutes les heures du banc tombent après 2100 : au-delà de 2³² ms, une colonne
 * d'entier 32 bits tronquerait en silence.
 */
export interface IDeliveryOutboxContractHarness<TTransaction> {
  /** La boîte sous test (résolue paresseusement). */
  outbox: () => IDeliveryOutbox<TTransaction>;
  /** Ardoise propre, appelée avant chaque cas. */
  clear: () => Promise<void>;
  /**
   * Une SECONDE poignée sur le même rangement (autre connexion, autre pool) : la
   * reprise concurrente se joue alors entre deux connexions, comme entre deux
   * instances. Absente, les deux « instances » partagent la poignée.
   */
  peer?: () => IDeliveryOutbox<TTransaction>;
  /**
   * **Capacité optionnelle** : exécute `work` dans une transaction de l'ORM,
   * validée si `work` aboutit, annulée s'il lève (l'erreur remonte). Sans elle,
   * les cas transactionnels sont ANNONCÉS sautés, jamais silencieusement absents.
   */
  transaction?: (work: (tx: TTransaction) => Promise<void>) => Promise<void>;
}

const T0 = Date.UTC(2100, 0, 1);
const MINUTE = 60_000;
const QUEUE = "contract";
const OTHER_QUEUE = "contract-other";

function record(
  messageId: string,
  overrides: Partial<IOutboxRecord> = {},
): IOutboxRecord {
  return {
    messageId,
    queue: QUEUE,
    formatVersion: 1,
    attempt: 0,
    dueAt: T0,
    createdAt: T0,
    body: { to: "user-1", n: 1 },
    claimedBy: "pod-a",
    leaseUntil: T0 + 5 * MINUTE,
    ...overrides,
  };
}

/**
 * Lit toutes les lignes d'une file en les reprenant à un instant très lointain —
 * les baux passent donc à « observer » : à n'appeler qu'en fin de cas.
 */
async function snapshot<TTransaction>(
  outbox: IDeliveryOutbox<TTransaction>,
  queue = QUEUE,
): Promise<Map<string, IOutboxRecord>> {
  const far = T0 + 1_000 * 365 * 24 * 60 * MINUTE;
  const rows = await outbox.claimExpired(queue, "observer", far, far, 10_000);
  return new Map(rows.map((r) => [r.messageId, r]));
}

/** Déroule la suite du contrat de la boîte d'envoi sur la boîte branchée. */
export function runDeliveryOutboxContract<TTransaction>(
  harness: IDeliveryOutboxContractHarness<TTransaction>,
): void {
  const outbox = (): IDeliveryOutbox<TTransaction> => harness.outbox();
  const peer = (): IDeliveryOutbox<TTransaction> =>
    harness.peer === undefined ? harness.outbox() : harness.peer();

  describe("IDeliveryOutbox — contrat de la boîte d'envoi durable", () => {
    beforeEach(async () => {
      await harness.clear();
    });

    it("rend chaque champ tel qu'il a été rangé, corps JSON et heures > 2³² compris", async () => {
      const body = {
        to: ["a@example.org", "b@example.org"],
        subject: "Réservation confirmée — été 🌞",
        nested: { count: 3, ratio: 0.25, ok: true, none: null },
        empty: [],
      };
      const stored = record("m-fields", {
        formatVersion: 7,
        attempt: 2,
        dueAt: T0 + 123,
        createdAt: T0 - 456,
        body,
        claimedBy: "pod-z",
        leaseUntil: 0,
      });
      await outbox().insert(stored);
      const [got] = await outbox().claimExpired(
        QUEUE,
        "pod-b",
        T0,
        T0 + MINUTE,
        10,
      );
      assert.ok(got, "la ligne au bail rendu doit être reprise");
      assert.equal(got.messageId, "m-fields");
      assert.equal(got.queue, QUEUE);
      assert.equal(got.formatVersion, 7);
      assert.equal(got.attempt, 2);
      assert.equal(got.dueAt, T0 + 123);
      assert.equal(got.createdAt, T0 - 456);
      assert.deepEqual(got.body, body);
      assert.equal(got.claimedBy, "pod-b");
      assert.equal(got.leaseUntil, T0 + MINUTE);
    });

    it("rend octet pour octet un corps qui porte une pièce jointe de 256 Kio encodée en base64", async () => {
      // La forme rangée d'un courriel (ADR-0031 N13-D3) : octets nuls et hauts
      // compris, que `latin1` ou `jsonb` n'auraient pas portés tels quels.
      const bytes = new Uint8Array(256 * 1024);
      for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 151 + 7) % 256;
      const base64 = Buffer.from(bytes).toString("base64");
      const body = {
        channel: "mail",
        message: {
          to: "ada@example.org",
          subject: "Facture 1042",
          attachments: [
            {
              filename: "Facture été n°1042.pdf",
              contentType: "application/pdf",
              base64,
            },
          ],
        },
      };
      await outbox().insert(record("m-attach", { body, leaseUntil: 0 }));
      const [got] = await outbox().claimExpired(
        QUEUE,
        "pod-b",
        T0,
        T0 + MINUTE,
        10,
      );
      assert.ok(got, "la ligne au bail rendu doit être reprise");
      // Chaîne base64 identique ⇒ octets identiques : rien n'a été tronqué,
      // réencodé ni normalisé par le moteur.
      assert.deepEqual(got.body, body);
    });

    it("reprend une fenêtre de PLUSIEURS gros corps, par ordre d'échéance, chacun octet pour octet", async () => {
      // Le tri de la réservation ne doit jamais porter les corps : MySQL 8.4,
      // à son tampon de tri par défaut, refusait la requête dès qu'une ligne
      // lourde entrait dans la fenêtre — et toute la reprise de la file
      // s'arrêtait avec elle (#1249).
      const bodies = new Map<string, unknown>();
      for (let n = 0; n < 12; n++) {
        const bytes = new Uint8Array(300 * 1024);
        for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + n) % 256;
        const id = `m-heavy-${String(n).padStart(2, "0")}`;
        const body = {
          channel: "mail",
          attachment: Buffer.from(bytes).toString("base64"),
        };
        bodies.set(id, body);
        // Échéances à rebours de l'insertion : l'ordre rendu vient du tri.
        await outbox().insert(
          record(id, { body, dueAt: T0 - 1_000 + (12 - n), leaseUntil: 0 }),
        );
      }
      const first = await outbox().claimExpired(
        QUEUE,
        "pod-b",
        T0,
        T0 + MINUTE,
        10,
      );
      assert.deepEqual(
        first.map((r) => r.messageId),
        [11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map(
          (n) => `m-heavy-${String(n).padStart(2, "0")}`,
        ),
      );
      for (const got of first) {
        assert.deepEqual(got.body, bodies.get(got.messageId));
        assert.equal(got.claimedBy, "pod-b");
        assert.equal(got.leaseUntil, T0 + MINUTE);
      }
      const rest = await peer().claimExpired(
        QUEUE,
        "pod-c",
        T0,
        T0 + MINUTE,
        10,
      );
      assert.deepEqual(
        rest.map((r) => r.messageId),
        ["m-heavy-01", "m-heavy-00"],
      );
      for (const got of rest) {
        assert.deepEqual(got.body, bodies.get(got.messageId));
      }
    });

    it("refuse un identifiant déjà rangé, sans toucher à l'original", async () => {
      await outbox().insert(
        record("m-dup", { body: { v: "original" }, leaseUntil: 0 }),
      );
      await assert.rejects(
        outbox().insert(record("m-dup", { body: { v: "intrus" } })),
      );
      assert.equal(await outbox().count(QUEUE), 1);
      const rows = await snapshot(outbox());
      assert.deepEqual(rows.get("m-dup")?.body, { v: "original" });
    });

    it("cloisonne les files : compte et reprise ne traversent jamais", async () => {
      await outbox().insert(record("m-q1", { leaseUntil: 0 }));
      await outbox().insert(
        record("m-q2", { queue: OTHER_QUEUE, leaseUntil: 0 }),
      );
      await outbox().insert(
        record("m-q3", { queue: OTHER_QUEUE, leaseUntil: 0 }),
      );
      assert.equal(await outbox().count(QUEUE), 1);
      assert.equal(await outbox().count(OTHER_QUEUE), 2);
      const claimed = await outbox().claimExpired(
        QUEUE,
        "pod-b",
        T0,
        T0 + MINUTE,
        10,
      );
      assert.deepEqual(
        claimed.map((r) => r.messageId),
        ["m-q1"],
      );
    });

    it("ne reprend qu'un bail expiré ou rendu, par ordre d'échéance, borné par limit", async () => {
      await outbox().insert(
        record("m-live", { dueAt: T0, leaseUntil: T0 + MINUTE }),
      );
      await outbox().insert(
        record("m-late", { dueAt: T0 + 30, leaseUntil: T0 - 1 }),
      );
      await outbox().insert(
        record("m-early", { dueAt: T0 + 10, leaseUntil: 0 }),
      );
      await outbox().insert(
        record("m-edge", { dueAt: T0 + 20, leaseUntil: T0 }),
      );

      const first = await outbox().claimExpired(
        QUEUE,
        "pod-b",
        T0,
        T0 + MINUTE,
        2,
      );
      assert.deepEqual(
        first.map((r) => r.messageId),
        ["m-early", "m-edge"],
        "un bail qui expire À l'instant est expiré ; l'ordre suit l'échéance",
      );
      for (const r of first) {
        assert.equal(r.claimedBy, "pod-b");
        assert.equal(r.leaseUntil, T0 + MINUTE);
      }
      const rest = await outbox().claimExpired(
        QUEUE,
        "pod-c",
        T0,
        T0 + MINUTE,
        10,
      );
      assert.deepEqual(
        rest.map((r) => r.messageId),
        ["m-late"],
        "un bail vivant n'est jamais repris, un bail fraîchement pris non plus",
      );
      assert.deepEqual(
        await outbox().claimExpired(QUEUE, "pod-c", T0, T0 + MINUTE, 0),
        [],
      );
    });

    it("replanifie seulement sous le bail de son détenteur", async () => {
      await outbox().insert(record("m-res", { claimedBy: "pod-a" }));
      assert.equal(
        await outbox().reschedule("m-res", "pod-a", 3, T0 + 99),
        true,
      );
      assert.equal(
        await outbox().reschedule("m-res", "pod-b", 9, T0 + 1),
        false,
        "une instance dont le bail a été repris ne réécrit pas la ligne",
      );
      assert.equal(
        await outbox().reschedule("m-absent", "pod-a", 1, T0),
        false,
      );
      const row = (await snapshot(outbox())).get("m-res");
      assert.equal(row?.attempt, 3);
      assert.equal(row?.dueAt, T0 + 99);
    });

    it("retire un message réglé, quel que soit le détenteur du bail", async () => {
      await outbox().insert(record("m-rm", { claimedBy: "pod-a" }));
      await outbox().insert(record("m-keep"));
      assert.equal(await outbox().remove("m-rm"), true);
      assert.equal(await outbox().remove("m-rm"), false);
      assert.equal(await outbox().count(QUEUE), 1);
    });

    it("prolonge en une fois les baux de son détenteur, et d'eux seuls", async () => {
      await outbox().insert(
        record("m-r1", { claimedBy: "pod-a", leaseUntil: T0 }),
      );
      await outbox().insert(
        record("m-r2", { claimedBy: "pod-a", leaseUntil: T0 }),
      );
      await outbox().insert(
        record("m-r3", { claimedBy: "pod-b", leaseUntil: T0 }),
      );
      await outbox().insert(
        record("m-r4", {
          queue: OTHER_QUEUE,
          claimedBy: "pod-a",
          leaseUntil: T0,
        }),
      );
      assert.equal(await outbox().renew(QUEUE, "pod-a", T0 + 10 * MINUTE), 2);
      const claimed = await outbox().claimExpired(
        QUEUE,
        "pod-c",
        T0,
        T0 + MINUTE,
        10,
      );
      assert.deepEqual(
        claimed.map((r) => r.messageId),
        ["m-r3"],
        "seuls les baux non prolongés restent reprenables",
      );
      const other = await outbox().claimExpired(
        OTHER_QUEUE,
        "pod-c",
        T0,
        T0 + MINUTE,
        10,
      );
      assert.deepEqual(
        other.map((r) => r.messageId),
        ["m-r4"],
      );
    });

    it("rend les baux à l'arrêt : reprenables aussitôt par une autre instance", async () => {
      await outbox().insert(record("m-l1", { claimedBy: "pod-a" }));
      await outbox().insert(record("m-l2", { claimedBy: "pod-a" }));
      await outbox().insert(record("m-l3", { claimedBy: "pod-b" }));
      assert.deepEqual(
        await outbox().claimExpired(QUEUE, "pod-c", T0, T0 + MINUTE, 10),
        [],
      );
      assert.equal(await outbox().release(QUEUE, "pod-a"), 2);
      const claimed = await outbox().claimExpired(
        QUEUE,
        "pod-c",
        T0,
        T0 + MINUTE,
        10,
      );
      assert.deepEqual(claimed.map((r) => r.messageId).sort(), [
        "m-l1",
        "m-l2",
      ]);
    });

    it("rend le bail d'UN message, seulement sous le bail de son détenteur", async () => {
      await outbox().insert(record("m-one", { claimedBy: "pod-a" }));
      await outbox().insert(record("m-kept", { claimedBy: "pod-a" }));
      assert.equal(
        await outbox().releaseOne("m-one", "pod-b"),
        false,
        "une instance ne rend pas le bail d'une autre",
      );
      assert.equal(await outbox().releaseOne("m-absent", "pod-a"), false);
      assert.equal(await outbox().releaseOne("m-one", "pod-a"), true);
      assert.equal(
        await outbox().renew(QUEUE, "pod-a", T0 + 10 * MINUTE),
        1,
        "un bail rendu n'est plus prolongé par son ancien détenteur",
      );
      const claimed = await outbox().claimExpired(
        QUEUE,
        "pod-c",
        T0,
        T0 + MINUTE,
        10,
      );
      assert.deepEqual(
        claimed.map((r) => r.messageId),
        ["m-one"],
        "seul le message rendu devient reprenable",
      );
    });

    it("deux instances qui reprennent en même temps ne gagnent jamais la même ligne", async () => {
      const rounds = 5;
      const perRound = 20;
      for (let round = 0; round < rounds; round++) {
        await harness.clear();
        for (let i = 0; i < perRound; i++) {
          const id = `m-race-${round}-${String(i).padStart(2, "0")}`;
          await outbox().insert(record(id, { dueAt: T0 + i, leaseUntil: 0 }));
        }
        const [a, b] = await Promise.all([
          outbox().claimExpired(QUEUE, "pod-a", T0, T0 + MINUTE, perRound),
          peer().claimExpired(QUEUE, "pod-b", T0, T0 + MINUTE, perRound),
        ]);
        const fromA = new Set(a.map((r) => r.messageId));
        for (const r of b) {
          assert.ok(
            !fromA.has(r.messageId),
            `${r.messageId} gagné par les deux instances`,
          );
        }
        assert.equal(
          a.length + b.length,
          perRound,
          "aucune ligne ne doit être oubliée",
        );
        // Le bail rangé suit le gagnant : chacun prolonge exactement ce qu'il a gagné.
        assert.equal(
          await outbox().renew(QUEUE, "pod-a", T0 + MINUTE),
          a.length,
        );
        assert.equal(
          await outbox().renew(QUEUE, "pod-b", T0 + MINUTE),
          b.length,
        );
      }
    });

    const transaction = harness.transaction;
    const itTx = transaction === undefined ? it.skip : it;
    const txNote =
      transaction === undefined ? " (capacité `transaction` absente)" : "";

    itTx(
      `range dans la transaction de l'appelant : visible après validation${txNote}`,
      async () => {
        assert.ok(transaction);
        await transaction(async (tx) => {
          await outbox().insert(record("m-tx-commit"), tx);
        });
        assert.equal(await outbox().count(QUEUE), 1);
      },
    );

    itTx(
      `range dans la transaction de l'appelant : absent après annulation${txNote}`,
      async () => {
        assert.ok(transaction);
        const failure = new Error("échec métier après le dépôt");
        await assert.rejects(
          transaction(async (tx) => {
            await outbox().insert(record("m-tx-rollback"), tx);
            throw failure;
          }),
          (error: unknown) => error === failure,
        );
        assert.equal(await outbox().count(QUEUE), 0);
      },
    );
  });
}
