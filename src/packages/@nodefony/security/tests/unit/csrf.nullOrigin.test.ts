/// <reference types="node" />
//
// ─── « null » n'est jamais une origine de confiance CSRF (#1362) ──────────────
//
// Les origines de confiance CSRF = `csrf.trustedOrigins` ∪ `cors.origins`.
// `Origin: null` n'identifie personne (Fetch Standard, origine opaque) : un
// formulaire posté depuis un iframe en bac à sable le porte. Écrit dans l'une
// de ces listes, il effaçait la défense pour tout site. Le pare-feu le RETIRE
// au démarrage et le DIT (règle du dépôt : retirer + avertir, jamais bloquer).
//
// Débrancher (fait tomber les cas « refusé » et « WARNING ») :
//   - `Firewall.#build` : passer l'union brute à `Csrf` au lieu de
//     `#composeCsrfOrigins`.
//
import { EventEmitter } from "node:events";
import { expect, vi } from "vitest";
import { Container, Event } from "nodefony";
import type { Module } from "nodefony";
import { CsrfError } from "../../nodefony/errors/CsrfError";
import { Firewall } from "../../nodefony/service/firewall";

const ORIGIN = "https://app.example";

/** Pare-feu réel, noyau factice, démarré (`onBoot`) ; journal espionné. */
function boot(options: Record<string, unknown>) {
  const container = new Container();
  const kernel = new EventEmitter();
  container.set("kernel", kernel);
  const fw = new Firewall({
    container,
    notificationsCenter: new Event(),
    options,
  } as unknown as Module);
  const log = vi.spyOn(fw, "log");
  kernel.emit("onBoot");
  return { fw, log };
}

/** Mutation cross-site portant l'origine donnée. */
function post(origin: string) {
  return {
    method: "POST",
    request: {
      headers: {
        origin,
        "sec-fetch-site": "cross-site",
        host: "api.example",
      },
    },
  } as unknown as Parameters<Firewall["enforceCsrf"]>[0];
}

function warned(
  log: { mock: { calls: readonly (readonly unknown[])[] } },
  key: string,
): boolean {
  return log.mock.calls.some(
    ([message, severity]) =>
      severity === "WARNING" &&
      typeof message === "string" &&
      message.includes(key) &&
      message.includes("tout site"),
  );
}

describe("CSRF — « null » retiré des origines de confiance", () => {
  it("« null » dans cors.origins : POST Origin: null cross-site → 403, avec un WARNING qui nomme la clé", () => {
    const { fw, log } = boot({ cors: { origins: [ORIGIN, "null"] } });
    expect(() => fw.enforceCsrf(post("null"))).to.throw(CsrfError);
    expect(warned(log, "cors.origins")).to.equal(true);
  });

  it("« null » dans csrf.trustedOrigins : même refus, même avertissement", () => {
    const { fw, log } = boot({ csrf: { trustedOrigins: ["null"] } });
    expect(() => fw.enforceCsrf(post("null"))).to.throw(CsrfError);
    expect(warned(log, "csrf.trustedOrigins")).to.equal(true);
  });

  it("les origines NOMMÉES restent de confiance (contrôle positif)", () => {
    const { fw } = boot({ cors: { origins: [ORIGIN, "null"] } });
    expect(() => fw.enforceCsrf(post(ORIGIN))).not.to.throw();
  });

  it("l'introspection montre les origines EFFECTIVES : « null » n'y figure pas", () => {
    const { fw } = boot({ csrf: { trustedOrigins: [ORIGIN, "null"] } });
    expect(fw.describe().defenses?.csrf.trustedOrigins).to.deep.equal([ORIGIN]);
  });

  it("sans « null » écrit : aucun avertissement", () => {
    const { log } = boot({ cors: { origins: [ORIGIN] } });
    expect(warned(log, "cors.origins")).to.equal(false);
  });
});
