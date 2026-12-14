import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { Container, Event } from "nodefony";
import type { Module } from "nodefony";
import { Firewall } from "../../nodefony/service/firewall";

/**
 * `zoneOfPath` — la zone d'un CHEMIN, sans requête : ce que le temps réel lit
 * au démarrage pour regrouper les contrôleurs d'une même zone (ADR-0022 §11).
 * `null` = hors zone ; `undefined` = non calculable (zone décidée par l'hôte,
 * configuration invalide) — le contrôleur garde alors sa seule route.
 */
const firewall = (options: Record<string, unknown>): Firewall => {
  const container = new Container();
  const kernel = new EventEmitter();
  container.set("kernel", kernel);
  const fw = new Firewall({
    container,
    notificationsCenter: new Event(),
    options,
  } as unknown as Module);
  kernel.emit("onBoot");
  return fw;
};

describe("Firewall.zoneOfPath — la zone d'un chemin, lue au démarrage", () => {
  it("rend la zone qui capture le chemin, la première dans l'ordre déclaré", () => {
    const fw = firewall({
      areas: {
        maison: { pattern: "^/api/maison", authenticators: ["session"] },
        api: { pattern: "^/api", authenticators: ["session"] },
      },
    });
    expect(fw.zoneOfPath("/api/maison/tv")?.name).toBe("maison");
    expect(fw.zoneOfPath("/api/autre")?.name).toBe("api");
  });

  it("hors de toute zone → null", () => {
    const fw = firewall({
      areas: {
        maison: { pattern: "^/api/maison", authenticators: ["session"] },
      },
    });
    expect(fw.zoneOfPath("/public")).toBeNull();
  });

  it("sans zone déclarée → null", () => {
    expect(firewall({}).zoneOfPath("/api/x")).toBeNull();
  });

  it("une zone décidée par l'HÔTE qui capture le chemin → undefined (non calculable sans requête)", () => {
    const fw = firewall({
      areas: {
        vhost: {
          pattern: "^/api/x",
          host: "admin.example.test",
          authenticators: ["session"],
        },
        api: { pattern: "^/api", authenticators: ["session"] },
      },
    });
    // Témoin : la configuration est VALIDE — sinon le `undefined` viendrait
    // de l'erreur de configuration, pas de la zone d'hôte.
    expect(fw.zoneOfPath("/api/y")?.name).toBe("api");
    expect(fw.zoneOfPath("/api/x")).toBeUndefined();
  });

  it("une zone d'hôte qui ne capture PAS le chemin ne masque pas la suivante", () => {
    const fw = firewall({
      areas: {
        vhost: {
          pattern: "^/admin",
          host: "admin.example.test",
          authenticators: ["session"],
        },
        api: { pattern: "^/api", authenticators: ["session"] },
      },
    });
    expect(fw.zoneOfPath("/api/x")?.name).toBe("api");
  });

  it("configuration invalide (pare-feu fermé) → undefined", () => {
    const fw = firewall({ areas: { cassee: { pattern: 42 } } });
    expect(fw.zoneOfPath("/api/x")).toBeUndefined();
  });
});
