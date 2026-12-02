import { describe, it, expect } from "vitest";
import { defineNotificationConfig } from "../nodefony/config/defineModuleConfig";
import defaults from "../nodefony/config/config";
import NotificationModule from "../index";

/**
 * Ce que ce test prouve (et pourquoi il existe dès la naissance du module) :
 *  1. le module s'IMPORTE sans kernel — donc il reste testable hors serveur
 *     (un module qui déréférence le kernel au chargement est intestable) ;
 *  2. sa config a des défauts sûrs et REFUSE ce qui est invalide — la panne
 *     arrive au boot, nommée, pas en production sur un `undefined`.
 */
describe("notification", () => {
  it("s'importe sans kernel", () => {
    expect(NotificationModule).toBeTypeOf("function");
  });

  it("applique ses défauts : rangement auto, bail de 5 min, balayage chaque minute", () => {
    const config = defineNotificationConfig({});
    expect(config.enabled).toBe(true);
    expect(config.store).toBe("auto");
    expect(config.leaseMs).toBe(300_000);
    expect(config.sweepIntervalMs).toBe(60_000);
    expect(config).toEqual(defaults);
  });

  it("refuse une config invalide", () => {
    expect(() => defineNotificationConfig({ maxQueue: 0 })).toThrow(
      /maxQueue/u,
    );
  });

  // Un bail qui expire entre deux prolongations ferait reprendre les messages
  // d'une instance VIVANTE : envoyés deux fois.
  it("refuse un bail plus court que deux balayages", () => {
    expect(() =>
      defineNotificationConfig({ leaseMs: 60_000, sweepIntervalMs: 60_000 }),
    ).toThrow(/leaseMs/u);
  });

  // Une faute de frappe n'est pas une valeur invalide : Zod retire par défaut
  // les clés qu'il ne connaît PAS, si bien que l'application démarrerait en
  // ignorant ce qui a été écrit. Le schéma est `strictObject` pour cette raison,
  // et ce cas est ce qui l'empêche de redevenir un `object` au premier refactor.
  it("refuse une clé INCONNUE plutôt que de l'ignorer", () => {
    expect(() => defineNotificationConfig({ stroe: "drizzle" })).toThrow(
      /stroe/u,
    );
  });
});
