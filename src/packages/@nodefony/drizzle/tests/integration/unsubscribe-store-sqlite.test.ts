import { runUnsubscribeStoreContractOn } from "./unsubscribe-store-contract";

/**
 * Contrat `IUnsubscribeStore` — dialecte **sqlite** (MÊME suite que
 * postgres/mysql et Mongoose). Tourne toujours (fichier temporaire, aucune infra).
 */
describe("RepositoryUnsubscribeStore — contrat (sqlite)", () => {
  runUnsubscribeStoreContractOn({
    dialect: "sqlite",
    connector: "unsubscribe_sqlite",
  });
});
