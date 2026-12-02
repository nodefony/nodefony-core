import type { SchemaDefinition } from "mongoose";
import { DELIVERY_OUTBOX_ENTITY, entityRegistry } from "@nodefony/orm-core";
import type { IEntity } from "@nodefony/orm-core";

/**
 * Collection de la **boîte d'envoi durable** (ADR-0031 N3) — pendant
 * documentaire de la table Drizzle `delivery_outbox`. Le store est écrit une fois
 * sur `IRepository` (`RepositoryDeliveryOutbox`, orm-core) : mêmes champs, même
 * banc de contrat.
 *
 * ⚠️ **`messageId` n'est pas `_id`** : le repository traduit `id` en `_id`, pas
 * un autre nom, et le store générique écrit `messageId`. Son index unique est
 * un FILET (un identifiant est un UUID tiré par le déposant), pas le mécanisme de
 * concurrence — celui-ci est le compare-and-set sur `leaseUntil`. Ce filet se
 * construit en tâche de fond : la collection naît vide au premier démarrage, la
 * fenêtre est nulle en pratique, et `verifyIndexes` dit tout index absent.
 */
export const deliveryOutboxSchema: SchemaDefinition = {
  messageId: { type: String, required: true, unique: true, index: true },
  queue: { type: String, required: true },
  formatVersion: { type: Number, required: true },
  attempt: { type: Number, required: true },
  dueAt: { type: Number, required: true },
  createdAt: { type: Number, required: true },
  body: { type: Object, default: null },
  claimedBy: { type: String, default: null },
  leaseUntil: { type: Number, required: true },
};

/**
 * Construit le descripteur d'entité de la boîte d'envoi pour un connecteur.
 * L'index composé `(queue, dueAt, leaseUntil)` sert le balayage de reprise dans
 * l'ordre égalité → tri → plage : le tri par échéance se lit dans l'index, sans
 * étape `SORT` en mémoire.
 *
 * @param connector - clé de l'ORM cible dans le `ormRegistry`.
 */
export function createDeliveryOutboxEntity(connector: string): IEntity {
  return {
    connector,
    name: DELIVERY_OUTBOX_ENTITY,
    module: "nodefony",
    schema: deliveryOutboxSchema,
    indexes: [
      {
        fields: { queue: 1, dueAt: 1, leaseUntil: 1 },
        name: "delivery_outbox_queue_due_lease",
      },
    ],
  };
}

/**
 * Enregistre l'entité de la boîte d'envoi dans le `entityRegistry`. À appeler
 * **avant** `orm.connect()` (le modèle est compilé au connect).
 *
 * @param connector - nom de la connexion cible.
 */
export function registerDeliveryOutboxEntity(connector: string): void {
  entityRegistry.register(createDeliveryOutboxEntity(connector));
}
