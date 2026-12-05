import { mongoTestUri } from "../helpers/mongoTestUri";
import {
  entityRegistry,
  ormRegistry,
  RepositoryUnsubscribeStore,
  UNSUBSCRIBE_ENTITY,
} from "@nodefony/orm-core";
import type { IUnsubscribeRow } from "@nodefony/orm-core";
import { MongooseOrm } from "../../nodefony/src/orm-core/index";
import { registerUnsubscribeEntity } from "../../nodefony/entity/unsubscribeEntity";
import { runUnsubscribeStoreContract } from "../../../../../nodefony/src/tests/support/unsubscribeStoreContract";

const ORM = "unsubscribe_test";
// Serveur Mongo partagé (globalSetup, replica set) scopé sur la base
// `unsubscribe_test` ; `null` → infra indisponible → suite skippée.
const URI = mongoTestUri(ORM);

/**
 * Enveloppe Mongoose du **banc de contrat UNIQUE** du registre des
 * désinscriptions — le banc vit au cœur, et `@nodefony/drizzle` branche
 * EXACTEMENT le même sur ses trois dialectes.
 */
describe.skipIf(!URI)(
  "Mongoose — registre des désinscriptions (IUnsubscribeStore)",
  () => {
    let orm: MongooseOrm;
    let store: RepositoryUnsubscribeStore;

    beforeAll(async () => {
      registerUnsubscribeEntity(ORM); // AVANT connect (compilation du modèle)
      orm = new MongooseOrm(ORM, URI!);
      await orm.connect();
      // L'index unique de `key` se construit en tâche de fond : l'attendre,
      // sinon le cas « deux refus concurrents » mesurerait la fenêtre de
      // construction.
      await orm.pendingIndexAudit;
      store = new RepositoryUnsubscribeStore(
        orm.getRepository<IUnsubscribeRow>(UNSUBSCRIBE_ENTITY),
      );
    });

    afterAll(async () => {
      await orm?.disconnect();
      entityRegistry.unregister(UNSUBSCRIBE_ENTITY, ORM);
      ormRegistry.unregister(ORM);
    });

    runUnsubscribeStoreContract({
      store: () => store,
      clear: async () => {
        await orm.getRepository(UNSUBSCRIBE_ENTITY).delete({});
      },
    });
  },
);
