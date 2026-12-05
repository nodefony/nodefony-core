import { runUnsubscribeStoreContractOn } from "./unsubscribe-store-contract";

/**
 * Contrat `IUnsubscribeStore` — dialecte **mysql** (MySQL Community ET
 * MariaDB) : l'interclassement par défaut y confond casses et accents, le banc
 * exige pourtant une comparaison exacte — c'est la clé dérivée qui la porte.
 *
 * GATE : ne tourne que si `NF_MYSQL_URL` est posée (cf `scripts/test/vitest/gates.ts`).
 */
const MYSQL_URL = process.env.NF_MYSQL_URL;

describe.skipIf(!MYSQL_URL)(
  "RepositoryUnsubscribeStore — contrat (mysql)",
  () => {
    runUnsubscribeStoreContractOn({
      dialect: "mysql",
      connector: "unsubscribe_mysql",
      url: MYSQL_URL,
    });
  },
);
