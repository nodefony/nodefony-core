import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Container, Event } from "nodefony";
import type { Module } from "nodefony";
import type { ContextType } from "@nodefony/http";
import { Firewall } from "../../nodefony/service/firewall";
import { securityConfigSchema } from "../../nodefony/config/config";

const CORP = "Cross-Origin-Resource-Policy";

/** Pare-feu réel, en-têtes réglés par `headers`. */
const firewall = (headers: Record<string, unknown>): Firewall => {
  const container = new Container();
  const kernel = new EventEmitter();
  container.set("kernel", kernel);
  const fw = new Firewall({
    container,
    notificationsCenter: new Event(),
    options: { headers },
  } as unknown as Module);
  kernel.emit("onBoot");
  return fw;
};

/** En-têtes posés sur une réponse servie à `pathname`. */
const served = (
  fw: Firewall,
  pathname: string | null,
  type: string | null = "image/png",
  servedAsFile = true,
): Record<string, string> => {
  const headers: Record<string, string> = {};
  const ctx = {
    scheme: "https",
    cspNonce: "N0nce==",
    cspDirectives: null,
    request: pathname === null ? null : { pathname },
    response: {
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
    },
  };
  fw.applySecurityHeaders(ctx as unknown as ContextType, type, servedAsFile);
  return headers;
};

describe("headers.corpByPath — CORP propre à un préfixe de chemin", () => {
  it("vide par défaut : aucun chemin ne change de politique", () => {
    const parsed = securityConfigSchema.parse({});
    assert.deepEqual(parsed.headers.corpByPath, {});
  });

  it("le préfixe gagne sous lui, le reste du site garde `corp`", () => {
    const fw = firewall({
      corp: "same-origin",
      corpByPath: { "/mail/": "cross-origin" },
    });
    assert.equal(served(fw, "/mail/vue.png")[CORP], "cross-origin");
    assert.equal(served(fw, "/mail/a/b/logo.svg")[CORP], "cross-origin");
    assert.equal(served(fw, "/app/vue.png")[CORP], "same-origin");
    // Un préfixe finit par « / » : un voisin homonyme n'est pas couvert.
    assert.equal(served(fw, "/mailbox/vue.png")[CORP], "same-origin");
    assert.equal(served(fw, "/mail")[CORP], "same-origin");
  });

  it("vaut pour toute famille de réponse : document, script, reste", () => {
    const fw = firewall({
      corp: "same-origin",
      corpByPath: { "/mail/": "cross-origin" },
    });
    assert.equal(served(fw, "/mail/x.html", "text/html")[CORP], "cross-origin");
    assert.equal(
      served(fw, "/mail/x.html", "text/html", false)[CORP],
      "cross-origin",
    );
    assert.equal(
      served(fw, "/mail/x.js", "text/javascript")[CORP],
      "cross-origin",
    );
    assert.equal(
      served(fw, "/mail/x.json", "application/json")[CORP],
      "cross-origin",
    );
  });

  it("le préfixe le plus long l'emporte, quel que soit l'ordre écrit", () => {
    const fw = firewall({
      corpByPath: {
        "/public/": "cross-origin",
        "/public/private/": "same-origin",
      },
    });
    assert.equal(served(fw, "/public/a.png")[CORP], "cross-origin");
    assert.equal(served(fw, "/public/private/a.png")[CORP], "same-origin");
    // Sans `corp` global : hors préfixe, aucun en-tête, comme avant.
    assert.equal(served(fw, "/ailleurs.png")[CORP], undefined);
  });

  it("une requête sans chemin garde la politique du site", () => {
    const fw = firewall({
      corp: "same-origin",
      corpByPath: { "/mail/": "cross-origin" },
    });
    assert.equal(served(fw, null)[CORP], "same-origin");
  });

  it("le reste de la politique ne change pas sous le préfixe", () => {
    const fw = firewall({
      corp: "same-origin",
      corpByPath: { "/mail/": "cross-origin" },
    });
    const inside = served(fw, "/mail/x.html", "text/html", false);
    const outside = served(fw, "/app/x.html", "text/html", false);
    delete inside[CORP];
    delete outside[CORP];
    assert.deepEqual(inside, outside);
  });

  it("refuse au démarrage un préfixe mal formé", () => {
    for (const prefix of ["/mail", "mail/", "", "/mail/?x=1/", "/a b/"]) {
      assert.throws(
        () =>
          securityConfigSchema.parse({
            headers: { corpByPath: { [prefix]: "cross-origin" } },
          }),
        undefined,
        `préfixe accepté à tort : « ${prefix} »`,
      );
    }
    assert.throws(() =>
      securityConfigSchema.parse({
        headers: { corpByPath: { "/mail/": "anyone" } },
      }),
    );
  });
});
