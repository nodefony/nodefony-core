import type { SchemaDefinition } from "mongoose";
import { entityRegistry, UNSUBSCRIBE_ENTITY } from "@nodefony/orm-core";
import type { IEntity } from "@nodefony/orm-core";

/**
 * Collection du **registre des désinscriptions** (ADR-0031 N8, #989) — pendant
 * documentaire de la table Drizzle `delivery_unsubscribe`. Le store est écrit une
 * fois sur `IRepository` (`RepositoryUnsubscribeStore`, orm-core) : mêmes
 * champs, même banc de contrat.
 *
 * ⚠️ **`key` n'est pas `_id`** : le repository traduit `id` en `_id`, pas un
 * autre nom, et le store générique écrit `key` (empreinte de `(channel,
 * recipient, topic)`). Son index UNIQUE départage deux refus concurrents : il
 * se construit en tâche de fond, sur une collection qui naît vide au premier
 * démarrage, et `verifyIndexes` dit tout index absent (CRITIC).
 */
export const unsubscribeSchema: SchemaDefinition = {
  key: { type: String, required: true, unique: true, index: true },
  channel: { type: String, required: true },
  recipient: { type: String, required: true },
  topic: { type: String, required: true },
  source: { type: String, required: true },
  messageId: { type: String, default: null },
  createdAt: { type: Number, required: true },
};

/**
 * Construit le descripteur d'entité du registre des désinscriptions pour un
 * connecteur. Toute lecture passe par `key` : aucun autre index n'est déclaré.
 *
 * @param connector - clé de l'ORM cible dans le `ormRegistry`.
 */
export function createUnsubscribeEntity(connector: string): IEntity {
  return {
    connector,
    name: UNSUBSCRIBE_ENTITY,
    module: "nodefony",
    schema: unsubscribeSchema,
  };
}

/**
 * Enregistre l'entité du registre des désinscriptions dans le `entityRegistry`.
 * À appeler **avant** `orm.connect()` (le modèle est compilé au connect).
 *
 * @param connector - nom de la connexion cible.
 */
export function registerUnsubscribeEntity(connector: string): void {
  entityRegistry.register(createUnsubscribeEntity(connector));
}
