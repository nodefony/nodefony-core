import type { IDeliveryOutbox } from "./IDeliveryOutbox";
import { MemoryDeliveryOutbox } from "./MemoryDeliveryOutbox";

/**
 * Fabrique d'une boîte d'envoi durable. Appelée par le CONSOMMATEUR
 * (notifications, webhooks) au moment où il en a besoin — jamais à
 * l'enregistrement : la base n'est pas encore connectée quand les modules
 * d'ORM déclarent leurs fabriques.
 */
export type DeliveryOutboxFactory = () => IDeliveryOutbox<unknown>;

const factories = new Map<string, DeliveryOutboxFactory>();

/**
 * Enregistre (ou remplace) la fabrique d'une boîte d'envoi sous un nom
 * (`memory`, `drizzle`, `mongoose`…) : le cœur ne connaît aucun ORM, chaque
 * module d'ORM déclare la sienne.
 *
 * @param name - nom choisi par la configuration du consommateur.
 * @param factory - fabrique paresseuse de la boîte.
 */
export function registerDeliveryOutbox(
  name: string,
  factory: DeliveryOutboxFactory,
): void {
  factories.set(name, factory);
}

/** Fabrique enregistrée sous `name`, ou `undefined` si aucune. */
export function getDeliveryOutboxFactory(
  name: string,
): DeliveryOutboxFactory | undefined {
  return factories.get(name);
}

/** Noms enregistrés (validation au démarrage, introspection, tests). */
export function listDeliveryOutboxes(): string[] {
  return [...factories.keys()];
}

// Implémentation de référence, sans dépendance — enregistrée à l'import.
registerDeliveryOutbox("memory", () => new MemoryDeliveryOutbox());
