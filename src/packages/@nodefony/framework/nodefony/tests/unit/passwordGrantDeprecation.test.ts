/// <reference types="node" />
import { expect } from "vitest";
import { Container, RequestContext } from "nodefony";
import TokenAuthController, {
  PASSWORD_GRANT_DEPRECATION,
  PASSWORD_GRANT_WARNING,
} from "../../controller/TokenAuthController.js";
import type { ContextType } from "@nodefony/http";

/**
 * L'échange identifiant/mot de passe (`POST /nodefony/security/api/token`) est
 * DÉPRÉCIÉ (RFC 9700 §2.4, #1197) — il marche à l'identique jusqu'à son retrait
 * en 11.0, mais il le DIT : au client par l'en-tête `Deprecation` (RFC 9745),
 * à l'exploitant par un avertissement du journal, une seule fois par process.
 */

/** Un contexte dont la réponse retient les en-têtes posés. */
function makeContext(headers: Map<string, unknown>): ContextType {
  const container = new Container();
  container.set("tokenService", {
    isEnabled: () => true,
    issueForCredentials: async () => ({
      access_token: "a",
      refresh_token: "r",
      token_type: "Bearer",
      expires_in: 900,
    }),
  });
  return {
    container,
    notificationsCenter: false,
    scheme: "https",
    request: { headers: {}, body: {} },
    response: {
      setHeader: (name: string, value: unknown) => headers.set(name, value),
    },
  } as unknown as ContextType;
}

/** Neutralise la sortie et le journal : on lit ce qui a été rendu et écrit. */
function capture(ctrl: object): {
  rendered: unknown[];
  logs: Array<[unknown, unknown]>;
} {
  const rendered: unknown[] = [];
  const logs: Array<[unknown, unknown]> = [];
  Object.defineProperty(ctrl, "renderJson", {
    value: (out: unknown): void => {
      rendered.push(out);
    },
    configurable: true,
  });
  Object.defineProperty(ctrl, "body", {
    value: { username: "alice", password: "pw" },
    configurable: true,
  });
  Object.defineProperty(ctrl, "log", {
    value: (msg: unknown, level: unknown): void => {
      logs.push([msg, level]);
    },
    configurable: true,
  });
  return { rendered, logs };
}

describe("Échange identifiant/mot de passe — déprécié (RFC 9700 §2.4)", () => {
  it("émet toujours, avec Deprecation + Link, et avertit une fois par process", async () => {
    const warnings: unknown[] = [];
    for (const requestId of ["d1", "d2"]) {
      const headers = new Map<string, unknown>();
      const context = makeContext(headers);
      const ctrl = new TokenAuthController(context);
      const { rendered, logs } = capture(ctrl);
      // oxlint-disable-next-line typescript/no-deprecated -- l'échange par mot de passe reste servi toute la série 10 (retrait 11.0, #1197)
      await RequestContext.run({ requestId, context }, () => ctrl.token());

      // Rien ne casse : le couple est émis comme avant.
      expect(rendered[0]).to.include({ access_token: "a" });
      // Le client le lit dans la réponse (RFC 9745 §2 et §3).
      expect(headers.get("deprecation")).to.equal(PASSWORD_GRANT_DEPRECATION);
      expect(String(headers.get("link"))).to.match(
        /^<https:\/\/[^>]+tokens\.md>; rel="deprecation"/u,
      );
      warnings.push(...logs.filter(([, level]) => level === "WARNING"));
    }
    expect(PASSWORD_GRANT_DEPRECATION).to.match(/^@\d+$/u);
    expect(warnings).to.deep.equal([[PASSWORD_GRANT_WARNING, "WARNING"]]);
    expect(PASSWORD_GRANT_WARNING).to.match(/clé d'API/u);
    expect(PASSWORD_GRANT_WARNING).to.match(/PKCE/u);
  });
});
