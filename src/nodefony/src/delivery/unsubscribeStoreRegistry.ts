import type { IUnsubscribeStore } from "./IUnsubscribeStore";

/**
 * Fabrique d'un registre des désinscriptions. Appelée par le CONSOMMATEUR
 * (notifications) au moment où il en a besoin — jamais à l'enregistrement :
 * la base n'est pas encore connectée quand les modules d'ORM déclarent leurs
 * fabriques.
 */
export type UnsubscribeStoreFactory = () => IUnsubscribeStore;

const factories = new Map<string, UnsubscribeStoreFactory>();

/**
 * Enregistre (ou remplace) la fabrique d'un registre des désinscriptions sous
 * un nom (`drizzle`, `mongoose`…) : le cœur ne connaît aucun ORM, chaque
 * module d'ORM déclare la sienne. Aucune fabrique `memory` n'est enregistrée,
 * exprès : sans base, un message promotionnel est refusé (ADR-0031 N8).
 *
 * @param name - nom du rangement, le même que celui de la boîte d'envoi.
 * @param factory - fabrique paresseuse du registre.
 */
export function registerUnsubscribeStore(
  name: string,
  factory: UnsubscribeStoreFactory,
): void {
  factories.set(name, factory);
}

/** Fabrique enregistrée sous `name`, ou `undefined` si aucune. */
export function getUnsubscribeStoreFactory(
  name: string,
): UnsubscribeStoreFactory | undefined {
  return factories.get(name);
}

/** Noms enregistrés (validation au démarrage, introspection, tests). */
export function listUnsubscribeStores(): string[] {
  return [...factories.keys()];
}
