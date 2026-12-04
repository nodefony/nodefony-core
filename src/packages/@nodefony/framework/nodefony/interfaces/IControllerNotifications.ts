/**
 * Ce que rend `Controller.notifications` : le service de notification de
 * l'application. VIDE ici, COMPLÉTÉ par `@nodefony/notification` (fusion de
 * déclarations) — le framework ne dépend pas de ce module optionnel, c'est le
 * module qui se décrit au contrôleur :
 *
 * ```ts
 * declare module "@nodefony/framework" {
 *   interface IControllerNotifications extends INotificationService {}
 * }
 * ```
 *
 * Même patron que `NodefonyModuleConfig` : un registre ouvert que le module
 * installé remplit.
 */
// Interface ouverte par conception : son contenu vient du module installé.
export interface IControllerNotifications {}
