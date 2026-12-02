import { runDeliveryOutboxContractOn } from "./delivery-outbox-contract";

/**
 * Contrat `IDeliveryOutbox` — dialecte **postgres** : `bigint` des heures,
 * `jsonb` du corps, reprise concurrente entre deux pools réels.
 *
 * GATE : ne tourne que si `NF_PG_URL` est posée (cf `scripts/test/vitest/gates.ts`).
 */
const PG_URL = process.env.NF_PG_URL;

describe.skipIf(!PG_URL)(
  "RepositoryDeliveryOutbox — contrat (postgres)",
  () => {
    runDeliveryOutboxContractOn({
      dialect: "postgres",
      connector: "outbox_pg",
      url: PG_URL,
    });
  },
);
