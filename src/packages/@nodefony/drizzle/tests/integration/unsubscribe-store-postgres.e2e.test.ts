import { runUnsubscribeStoreContractOn } from "./unsubscribe-store-contract";

/**
 * Contrat `IUnsubscribeStore` — dialecte **postgres** : `bigint` de la date,
 * deux refus concurrents sur deux connexions du pool.
 *
 * GATE : ne tourne que si `NF_PG_URL` est posée (cf `scripts/test/vitest/gates.ts`).
 */
const PG_URL = process.env.NF_PG_URL;

describe.skipIf(!PG_URL)(
  "RepositoryUnsubscribeStore — contrat (postgres)",
  () => {
    runUnsubscribeStoreContractOn({
      dialect: "postgres",
      connector: "unsubscribe_pg",
      url: PG_URL,
    });
  },
);
