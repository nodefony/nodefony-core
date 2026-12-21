/// <reference types="node" />
//
// ─── Origines de la sonde de mise en service (#1358) ──────────────────────────
//
// `cors.readiness` laisse une page LIRE `/readyz`. Le pare-feu compose la liste
// une fois, à `onBoot` ; le noyau HTTP la lit par `readinessCorsOrigins()`.
// Une seule liste d'origines (`cors.origins`), privée de `*` et de `"null"` :
// `"null"` n'entre que par `allowNullOrigin`, pour la sonde seule — écrit dans
// `origins`, il rendrait aussi les origines opaques de confiance pour le CSRF.
//
// Débrancher (chacun fait tomber au moins un cas) :
//   - `Firewall.#build` : l'appel à `#composeReadinessOrigins` ;
//   - `#composeReadinessOrigins` : le filtre de `*` ou de `"null"`.
//
import { EventEmitter } from "node:events";
import { expect, vi } from "vitest";
import { Container, Event } from "nodefony";
import type { Module } from "nodefony";
import { Firewall } from "../../nodefony/service/firewall";

const ORIGIN = "https://app.example";

/** Pare-feu réel, noyau factice, démarré (`onBoot`). */
function firewall(cors: Record<string, unknown>): Firewall {
  const container = new Container();
  const kernel = new EventEmitter();
  container.set("kernel", kernel);
  const fw = new Firewall({
    container,
    notificationsCenter: new Event(),
    options: { cors },
  } as unknown as Module);
  kernel.emit("onBoot");
  return fw;
}

describe("cors.readiness — fermé par défaut", () => {
  it("défaut (origines CORS posées, readiness absent) → null", () => {
    expect(firewall({ origins: [ORIGIN] }).readinessCorsOrigins()).to.equal(
      null,
    );
  });

  it("CORS désactivé → null, même readiness activé", () => {
    expect(
      firewall({
        enabled: false,
        origins: [ORIGIN],
        readiness: { enabled: true },
      }).readinessCorsOrigins(),
    ).to.equal(null);
  });

  it("clé inconnue sous readiness → configuration refusée, sonde fermée", () => {
    const fw = firewall({
      origins: [ORIGIN],
      readiness: { enabled: true, allowNull: true },
    });
    expect(fw.readinessCorsOrigins()).to.equal(null);
  });
});

describe("cors.readiness — activé", () => {
  it("origines nommées de cors.origins, telles quelles", () => {
    expect(
      firewall({
        origins: [ORIGIN, "https://b.example"],
        readiness: { enabled: true },
      }).readinessCorsOrigins(),
    ).to.deep.equal([ORIGIN, "https://b.example"]);
  });

  it("« null » écrit dans cors.origins est IGNORÉ pour la sonde", () => {
    expect(
      firewall({
        origins: [ORIGIN, "null"],
        readiness: { enabled: true },
      }).readinessCorsOrigins(),
    ).to.deep.equal([ORIGIN]);
  });

  it("allowNullOrigin → « null » ajouté, avec un NOTICE qui dit ce qu'il ouvre, jamais un WARNING", () => {
    const container = new Container();
    const kernel = new EventEmitter();
    container.set("kernel", kernel);
    const fw = new Firewall({
      container,
      notificationsCenter: new Event(),
      options: {
        cors: {
          origins: [ORIGIN],
          readiness: { enabled: true, allowNullOrigin: true },
        },
      },
    } as unknown as Module);
    const log = vi.spyOn(fw, "log");
    kernel.emit("onBoot");
    expect(fw.readinessCorsOrigins()).to.deep.equal([ORIGIN, "null"]);
    expect(
      log.mock.calls.some(
        ([message, severity]) =>
          severity === "NOTICE" &&
          typeof message === "string" &&
          message.includes("TOUTE page"),
      ),
    ).to.equal(true);
    // Choix délibéré et documenté : un WARNING à chaque démarrage n'est que du bruit.
    expect(
      log.mock.calls.some(
        ([message, severity]) =>
          severity === "WARNING" &&
          typeof message === "string" &&
          message.includes("TOUTE page"),
      ),
    ).to.equal(false);
  });

  it("« * » ignoré, avec un WARNING ; seul → sonde fermée", () => {
    const container = new Container();
    const kernel = new EventEmitter();
    container.set("kernel", kernel);
    const fw = new Firewall({
      container,
      notificationsCenter: new Event(),
      options: { cors: { origins: ["*"], readiness: { enabled: true } } },
    } as unknown as Module);
    const log = vi.spyOn(fw, "log");
    kernel.emit("onBoot");
    expect(fw.readinessCorsOrigins()).to.equal(null);
    const warnings = log.mock.calls.filter(
      ([, severity]) => severity === "WARNING",
    );
    expect(warnings.length).to.be.greaterThan(0);
  });
});
