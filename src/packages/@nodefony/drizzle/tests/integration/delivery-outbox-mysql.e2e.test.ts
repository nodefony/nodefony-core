import { runDeliveryOutboxContractOn } from "./delivery-outbox-contract";

/**
 * Contrat `IDeliveryOutbox` — dialecte **mysql** (MySQL Community ET MariaDB) :
 * pas de RETURNING, compte de lignes « trouvées » du compare-and-set, JSON rendu
 * en chaîne par MariaDB, `varchar(512)` pour la clé primaire.
 *
 * GATE : ne tourne que si `NF_MYSQL_URL` est posée (cf `scripts/test/vitest/gates.ts`).
 */
const MYSQL_URL = process.env.NF_MYSQL_URL;

describe.skipIf(!MYSQL_URL)(
  "RepositoryDeliveryOutbox — contrat (mysql)",
  () => {
    runDeliveryOutboxContractOn({
      dialect: "mysql",
      connector: "outbox_mysql",
      url: MYSQL_URL,
    });
  },
);
