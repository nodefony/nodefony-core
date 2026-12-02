import { Service, Module, injectable } from "nodefony";
import type { INotificationService } from "../interfaces/INotificationService";
import type { INotificationConfig } from "../config/config";
import { defineNotificationConfig } from "../config/defineModuleConfig";

/**
 * Service principal du module — la logique vit ici, pas dans les controllers :
 * la même méthode sert HTTP, la socket, la CLI ou un autre module. Guide
 * complet (deux noms, injection, cycle de vie, tâche périodique) :
 * `node_modules/nodefony/docs/service.md`.
 *
 * - `@injectable()` nomme la CLASSE (`@Inject("NotificationService")`) ;
 *   `super("notification", …)` nomme l'INSTANCE (`container.get("notification")`).
 * - Ne pas redéclarer `options` : `Service` l'assigne par le 4ᵉ argument du
 *   `super()` ; `cfg` en garde la référence typée.
 * - Ne recopie pas ce fichier pour un autre service :
 *   `npx nodefony create service <Nom> [--inject <Autre>]` l'écrit à jour.
 */
@injectable()
class NotificationService extends Service implements INotificationService {
  module: Module;
  private readonly cfg: INotificationConfig;

  constructor(module: Module) {
    // La config que le module a VALIDÉE à `onKernelRegister` — relue par le
    // même builder, jamais affirmée : un `as` ferait taire le typage sans rien
    // vérifier.
    const merged = defineNotificationConfig(module.options);
    super(
      "notification",
      module.container ?? undefined,
      module.notificationsCenter,
      merged,
    );
    this.module = module;
    this.cfg = merged;
  }

  /**
   * Démarrage, appelé UNE fois après la construction. ⚠️ `init`, pas
   * `initialize` : un `initialize` sur un service n'est jamais appelé.
   */
  async init(): Promise<this> {
    this.log("service notification initialisé", "DEBUG");
    return this;
  }

  /** Exemple de méthode métier — à remplacer par la vôtre. */
  greet(who = "monde"): string {
    return `${this.cfg.greeting}, ${who} !`;
  }

  status(): { ready: boolean } {
    return { ready: this.cfg.enabled };
  }
}

export default NotificationService;
