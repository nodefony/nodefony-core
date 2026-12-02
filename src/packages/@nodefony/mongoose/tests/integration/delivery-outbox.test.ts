import { mongoTestUri } from "../helpers/mongoTestUri";
import {
  DELIVERY_OUTBOX_ENTITY,
  entityRegistry,
  ormRegistry,
  RepositoryDeliveryOutbox,
} from "@nodefony/orm-core";
import type { IDeliveryOutboxRow, ITransaction } from "@nodefony/orm-core";
import { MongooseOrm } from "../../nodefony/src/orm-core/index";
import { registerDeliveryOutboxEntity } from "../../nodefony/entity/deliveryOutboxEntity";
import { runDeliveryOutboxContract } from "../../../../../nodefony/src/tests/support/deliveryOutboxContract";

const ORM = "outbox_test";
const PEER = "outbox_test_peer";
// Serveur Mongo partagé (globalSetup, replica set) scopé sur la base
// `outbox_test` ; `null` → infra indisponible → suite skippée.
const URI = mongoTestUri(ORM);

/**
 * Enveloppe Mongoose du **banc de contrat UNIQUE** de la boîte d'envoi — le banc
 * vit au cœur, et `@nodefony/drizzle` branche EXACTEMENT le même sur ses trois
 * dialectes. Deux connexions sur la même base : la reprise concurrente se joue
 * entre deux pools, comme entre deux instances.
 */
describe.skipIf(!URI)(
  "Mongoose — boîte d'envoi durable (IDeliveryOutbox)",
  () => {
    let orm: MongooseOrm;
    let peerOrm: MongooseOrm;
    let outbox: RepositoryDeliveryOutbox;
    let peer: RepositoryDeliveryOutbox;

    const purge = async (): Promise<void> => {
      await orm.getRepository(DELIVERY_OUTBOX_ENTITY).delete({});
    };

    beforeAll(async () => {
      registerDeliveryOutboxEntity(ORM); // AVANT connect (compilation du modèle)
      registerDeliveryOutboxEntity(PEER);
      orm = new MongooseOrm(ORM, URI!);
      await orm.connect();
      // L'index unique de `messageId` se construit en tâche de fond : l'attendre,
      // sinon le cas « identifiant déjà rangé » mesurerait la fenêtre de construction.
      await orm.pendingIndexAudit;
      peerOrm = new MongooseOrm(PEER, URI!);
      await peerOrm.connect();
      await peerOrm.pendingIndexAudit;
      outbox = new RepositoryDeliveryOutbox(
        orm.getRepository<IDeliveryOutboxRow>(DELIVERY_OUTBOX_ENTITY),
      );
      peer = new RepositoryDeliveryOutbox(
        peerOrm.getRepository<IDeliveryOutboxRow>(DELIVERY_OUTBOX_ENTITY),
      );
    });

    afterAll(async () => {
      await peerOrm?.disconnect();
      await orm?.disconnect();
      entityRegistry.unregister(DELIVERY_OUTBOX_ENTITY, ORM);
      entityRegistry.unregister(DELIVERY_OUTBOX_ENTITY, PEER);
      ormRegistry.unregister(ORM);
      ormRegistry.unregister(PEER);
    });

    runDeliveryOutboxContract<ITransaction>({
      outbox: () => outbox,
      peer: () => peer,
      clear: purge,
      transaction: async (work) => {
        await orm.transaction(work);
      },
    });
  },
);
