import { runDeliveryOutboxContractOn } from "./delivery-outbox-contract";

/**
 * Contrat `IDeliveryOutbox` — dialecte **sqlite** (MÊME suite que postgres/mysql
 * et Mongoose). Tourne toujours (fichier temporaire, aucune infra).
 */
describe("RepositoryDeliveryOutbox — contrat (sqlite)", () => {
  runDeliveryOutboxContractOn({
    dialect: "sqlite",
    connector: "outbox_sqlite",
  });
});
