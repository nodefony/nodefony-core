/// <reference types="node" />
import { expect } from "vitest";
import JsonAuditLogger, {
  severityFromStatus,
} from "../../service/audit-logger.js";

function fakeHttpContext(
  opts: {
    status?: number;
    url?: string;
    method?: string;
    headers?: Record<string, string | string[] | undefined>;
    error?: Error | null;
    userIdentifier?: string | null;
    /** Ce que rend l'horloge du contexte (`null` = chronométrage coupé). */
    durationMs?: number | null;
    phases?: {
      name: string;
      startMs: number;
      endMs?: number;
      durationMs?: number;
    }[];
  } = {},
): unknown {
  return {
    url: opts.url ?? "/api/test",
    remoteAddress: "127.0.0.1",
    requestId: "audit-req-id",
    userIdentifier: opts.userIdentifier ?? null,
    method: opts.method ?? "GET",
    type: "http",
    serverType: "https",
    scheme: "https",
    response: { statusCode: opts.status ?? 200 },
    request: { headers: opts.headers ?? {} },
    error: opts.error ?? null,
    phases: opts.phases ?? [],
    stopClock: () => opts.durationMs ?? null,
    getHost: () => "127.0.0.1:5152",
    getUserAgent: () => "Mozilla/5.0 (test)",
  };
}

describe("severityFromStatus — unit tests (P3.3)", () => {
  it("200 → INFO", () => expect(severityFromStatus(200)).to.equal("INFO"));
  it("301 → INFO", () => expect(severityFromStatus(301)).to.equal("INFO"));
  it("404 → WARNING", () =>
    expect(severityFromStatus(404)).to.equal("WARNING"));
  it("405 → WARNING", () =>
    expect(severityFromStatus(405)).to.equal("WARNING"));
  it("500 → ERROR", () => expect(severityFromStatus(500)).to.equal("ERROR"));
  it("502 → ERROR", () => expect(severityFromStatus(502)).to.equal("ERROR"));
  it("null → INFO", () => expect(severityFromStatus(null)).to.equal("INFO"));
});

describe("JsonAuditLogger — unit tests (P3.1)", () => {
  const logger = new JsonAuditLogger();

  describe("renderHttp", () => {
    it("text is valid JSON", () => {
      const e = logger.renderHttp(fakeHttpContext() as never);
      expect(() => JSON.parse(e.text)).to.not.throw();
    });

    it("msgid is 'audit'", () => {
      const e = logger.renderHttp(fakeHttpContext() as never);
      expect(e.msgid).to.equal("audit");
    });

    it("canonical fields present", () => {
      const e = logger.renderHttp(
        fakeHttpContext({ status: 200, method: "POST", url: "/x" }) as never,
      );
      const j = JSON.parse(e.text);
      expect(j.requestId).to.equal("audit-req-id");
      expect(j.type).to.equal("http");
      expect(j.scheme).to.equal("https");
      expect(j.method).to.equal("POST");
      expect(j.url).to.equal("/x");
      expect(j.status).to.equal(200);
      expect(j.remoteAddress).to.equal("127.0.0.1");
      expect(j.host).to.equal("127.0.0.1:5152");
      expect(j.userAgent).to.include("test");
      expect(j.ts).to.match(/^\d{4}-\d{2}-\d{2}T/);
      expect(j.userIdentifier).to.equal(null);
      expect(j).not.to.have.property("userId");
    });

    it("🔴 nomme l'appelant authentifié que le pare-feu a posé sur le contexte", () => {
      const e = logger.renderHttp(
        fakeHttpContext({ userIdentifier: "alice@acme.io" }) as never,
      );
      expect(JSON.parse(e.text).userIdentifier).to.equal("alice@acme.io");
    });

    it("redacts Authorization / Cookie — presence flags only, no values", () => {
      const e = logger.renderHttp(
        fakeHttpContext({
          headers: {
            authorization: "Bearer SECRET_TOKEN_DO_NOT_LOG",
            cookie: "session=do-not-log; foo=bar",
          },
        }) as never,
      );
      expect(e.text).to.not.include("SECRET_TOKEN_DO_NOT_LOG");
      expect(e.text).to.not.include("do-not-log");
      const j = JSON.parse(e.text);
      expect(j.hasAuthorization).to.equal(true);
      expect(j.hasCookie).to.equal(true);
    });

    it("absence of redacted headers → flags false", () => {
      const e = logger.renderHttp(fakeHttpContext({ headers: {} }) as never);
      const j = JSON.parse(e.text);
      expect(j.hasAuthorization).to.equal(false);
      expect(j.hasCookie).to.equal(false);
    });

    it("severity follows status (P3.3)", () => {
      expect(
        logger.renderHttp(fakeHttpContext({ status: 200 }) as never).severity,
      ).to.equal("INFO");
      expect(
        logger.renderHttp(fakeHttpContext({ status: 404 }) as never).severity,
      ).to.equal("WARNING");
      expect(
        logger.renderHttp(fakeHttpContext({ status: 500 }) as never).severity,
      ).to.equal("ERROR");
    });

    it("includes phases when present", () => {
      const e = logger.renderHttp(
        fakeHttpContext({
          phases: [
            { name: "parse", startMs: 100, endMs: 101, durationMs: 1 },
            { name: "resolve", startMs: 101, endMs: 102, durationMs: 1 },
          ],
        }) as never,
      );
      const j = JSON.parse(e.text);
      expect(j.phases).to.be.an("array").with.lengthOf(2);
      expect(j.phases[0].name).to.equal("parse");
      expect(j.phases[0].durationMs).to.equal(1);
    });

    it("omits phases when none recorded (prod timing disabled)", () => {
      const e = logger.renderHttp(fakeHttpContext({ phases: [] }) as never);
      const j = JSON.parse(e.text);
      expect(j.phases).to.equal(undefined);
    });

    it("🔴 la durée est celle de l'horloge du contexte, pas une relecture des phases", () => {
      // Phases : 2 ms au total ; horloge : 42,5 ms (envoi de la réponse
      // compris). Le journal d'accès écrit l'horloge — la durée du client.
      const e = logger.renderHttp(
        fakeHttpContext({
          durationMs: 42.5,
          phases: [
            { name: "parse", startMs: 100, endMs: 101, durationMs: 1 },
            { name: "resolve", startMs: 101, endMs: 102, durationMs: 1 },
          ],
        }) as never,
      );
      expect(JSON.parse(e.text).durationMs).to.equal(42.5);
    });

    it("durée null quand le chronométrage est coupé", () => {
      const e = logger.renderHttp(fakeHttpContext() as never);
      expect(JSON.parse(e.text).durationMs).to.equal(null);
    });

    it("includes error object on exception", () => {
      const err = new TypeError("boom");
      const e = logger.renderHttp(
        fakeHttpContext({ status: 500 }) as never,
        err,
      );
      const j = JSON.parse(e.text);
      expect(j.error).to.deep.include({ name: "TypeError", message: "boom" });
    });
  });

  describe("renderWebsocket", () => {
    it("type is 'ws' and includes protocol", () => {
      const e = logger.renderWebsocket(
        fakeHttpContext() as never,
        null,
        "echo-protocol",
      );
      const j = JSON.parse(e.text);
      expect(j.type).to.equal("ws");
      expect(j.protocol).to.equal("echo-protocol");
    });

    it("error severity ERROR", () => {
      const e = logger.renderWebsocket(
        fakeHttpContext() as never,
        new Error("close"),
        null,
      );
      expect(e.severity).to.equal("ERROR");
    });

    it("handshake refusé → statut 400 et WARNING, comme un 4xx HTTP", () => {
      const refused = Object.assign(new Error("Protocol x Not Supported"), {
        code: 1002,
      });
      const ctx = Object.assign({}, fakeHttpContext(), {
        webSocketState: "handshake",
      });
      const e = logger.renderWebsocket(ctx as never, refused, null);
      expect(e.severity).to.equal("WARNING");
      expect(JSON.parse(e.text).status).to.equal(400);
    });
  });

  describe("P3.5 — enriched error (cause chain + stack)", () => {
    it("includes stack by default in non-prod", () => {
      const devLogger = new JsonAuditLogger({ includeStack: true });
      const err = new Error("with-stack");
      const e = devLogger.renderHttp(
        fakeHttpContext({ status: 500 }) as never,
        err,
      );
      const j = JSON.parse(e.text);
      expect(j.error.stack).to.be.a("string").with.length.greaterThan(0);
    });

    it("omits stack when includeStack: false", () => {
      const prodLogger = new JsonAuditLogger({ includeStack: false });
      const err = new Error("no-stack");
      const e = prodLogger.renderHttp(
        fakeHttpContext({ status: 500 }) as never,
        err,
      );
      const j = JSON.parse(e.text);
      expect(j.error.stack).to.equal(undefined);
    });

    it("serialises cause chain recursively", () => {
      const root = new Error("root cause");
      const middle = new Error("middle", { cause: root });
      const top = new Error("top", { cause: middle });
      const e = logger.renderHttp(
        fakeHttpContext({ status: 500 }) as never,
        top,
      );
      const j = JSON.parse(e.text);
      expect(j.error.message).to.equal("top");
      expect(j.error.cause.message).to.equal("middle");
      expect(j.error.cause.cause.message).to.equal("root cause");
    });

    it("caps cause chain at maxCauseDepth", () => {
      const l = new JsonAuditLogger({ maxCauseDepth: 2, includeStack: false });
      const a = new Error("a");
      const b = new Error("b", { cause: a });
      const c = new Error("c", { cause: b });
      const e = l.renderHttp(fakeHttpContext({ status: 500 }) as never, c);
      const j = JSON.parse(e.text);
      expect(j.error.message).to.equal("c");
      expect(j.error.cause.message).to.equal("b");
      // depth 2 reached — `a` must be omitted
      expect(j.error.cause.cause).to.equal(undefined);
    });

    it("includes errorType when nodefonyError-like field is present", () => {
      const err = Object.assign(new Error("typed"), {
        errorType: "SecurityError",
      });
      const e = logger.renderHttp(
        fakeHttpContext({ status: 403 }) as never,
        err,
      );
      const j = JSON.parse(e.text);
      expect(j.error.errorType).to.equal("SecurityError");
    });

    it("does not crash on circular cause (depth cap protects)", () => {
      const a = new Error("circ-a");
      const b = new Error("circ-b");
      (a as { cause?: unknown }).cause = b;
      (b as { cause?: unknown }).cause = a;
      expect(() =>
        logger.renderHttp(fakeHttpContext({ status: 500 }) as never, a),
      ).to.not.throw();
    });
  });
});

describe("JsonAuditLogger — audit sampling (L3)", () => {
  it("default (sampleRate=1) logs every request", () => {
    const l = new JsonAuditLogger();
    for (let i = 0; i < 5; i++) {
      expect(
        l.shouldSample(fakeHttpContext({ status: 200 }) as never),
      ).to.equal(true);
    }
  });

  it("sampleRate=3 keeps exactly 1 of every 3 nominal (2xx) requests", () => {
    const l = new JsonAuditLogger({ sampleRate: 3 });
    let logged = 0;
    for (let i = 0; i < 9; i++) {
      if (l.shouldSample(fakeHttpContext({ status: 200 }) as never)) logged++;
    }
    expect(logged).to.equal(3);
  });

  it("always logs status >= 400 regardless of sampleRate", () => {
    const l = new JsonAuditLogger({ sampleRate: 100 });
    expect(l.shouldSample(fakeHttpContext({ status: 404 }) as never)).to.equal(
      true,
    );
    expect(l.shouldSample(fakeHttpContext({ status: 500 }) as never)).to.equal(
      true,
    );
  });

  it("always logs errored requests regardless of sampleRate", () => {
    const l = new JsonAuditLogger({ sampleRate: 100 });
    expect(
      l.shouldSample(
        fakeHttpContext({ status: 200 }) as never,
        new Error("boom"),
      ),
    ).to.equal(true);
    // error carried on the context (not passed explicitly) is honored too
    expect(
      l.shouldSample(
        fakeHttpContext({ status: 200, error: new Error("ctx") }) as never,
      ),
    ).to.equal(true);
  });

  it("errors/4xx do not shift the 2xx sampling cadence (counter untouched)", () => {
    const l = new JsonAuditLogger({ sampleRate: 3 });
    const seq: boolean[] = [];
    seq.push(l.shouldSample(fakeHttpContext({ status: 200 }) as never)); // counter 1 → false
    seq.push(l.shouldSample(fakeHttpContext({ status: 500 }) as never)); // forced true, counter kept
    seq.push(l.shouldSample(fakeHttpContext({ status: 200 }) as never)); // counter 2 → false
    seq.push(l.shouldSample(fakeHttpContext({ status: 200 }) as never)); // counter 0 → true
    expect(seq).to.deep.equal([false, true, false, true]);
  });

  it("clamps invalid sampleRate (< 1 / NaN) to log-all", () => {
    for (const bad of [0, -5, Number.NaN]) {
      const l = new JsonAuditLogger({ sampleRate: bad });
      expect(
        l.shouldSample(fakeHttpContext({ status: 200 }) as never),
      ).to.equal(true);
    }
  });

  it("logged entry shape is unchanged under sampling", () => {
    const l = new JsonAuditLogger({ sampleRate: 1 });
    const e = l.renderHttp(fakeHttpContext({ status: 200 }) as never);
    const j = JSON.parse(e.text);
    expect(j.ts).to.match(/^\d{4}-\d{2}-\d{2}T/);
    expect(j.status).to.equal(200);
    expect(e.msgid).to.equal("audit");
  });
});

// T1 (profil delta vs Express) — gate de l'audit NOMINAL, résolu au boot.
// Contrat : nominal=false coupe le 2xx/3xx AVANT renderHttp, mais les erreurs
// et les status >= 400 sont TOUJOURS audités (jamais gâtés — OWASP).
describe("JsonAuditLogger — audit nominal gate (T1)", () => {
  it("nominal=false skips every 2xx/3xx request", () => {
    const l = new JsonAuditLogger({ nominal: false });
    for (const status of [200, 201, 204, 301, 304]) {
      expect(l.shouldSample(fakeHttpContext({ status }) as never)).to.equal(
        false,
      );
    }
  });

  it("nominal=false still logs status >= 400", () => {
    const l = new JsonAuditLogger({ nominal: false });
    for (const status of [400, 403, 404, 500, 503]) {
      expect(l.shouldSample(fakeHttpContext({ status }) as never)).to.equal(
        true,
      );
    }
  });

  it("nominal=false still logs errored requests (arg or context error)", () => {
    const l = new JsonAuditLogger({ nominal: false });
    expect(
      l.shouldSample(
        fakeHttpContext({ status: 200 }) as never,
        new Error("boom"),
      ),
    ).to.equal(true);
    expect(
      l.shouldSample(
        fakeHttpContext({ status: 200, error: new Error("ctx") }) as never,
      ),
    ).to.equal(true);
  });

  it("nominal=true (default) keeps the historical behavior", () => {
    const explicit = new JsonAuditLogger({ nominal: true });
    const implicit = new JsonAuditLogger();
    expect(
      explicit.shouldSample(fakeHttpContext({ status: 200 }) as never),
    ).to.equal(true);
    expect(
      implicit.shouldSample(fakeHttpContext({ status: 200 }) as never),
    ).to.equal(true);
  });

  it("nominal=false wins over sampleRate (no counter consumed)", () => {
    const l = new JsonAuditLogger({ nominal: false, sampleRate: 2 });
    // sans gate, sampleRate=2 loguerait 1 requête sur 2 — ici : aucune
    for (let i = 0; i < 4; i++) {
      expect(
        l.shouldSample(fakeHttpContext({ status: 200 }) as never),
      ).to.equal(false);
    }
  });
});

// #1123 — une modification n'est jamais écartée par l'échantillonnage : c'est
// l'action qu'on cherche après coup (vécu : deux DELETE réussis absents du
// journal d'une application réelle en `sampleRate: 20`).
describe("JsonAuditLogger — modifications toujours auditées (#1123)", () => {
  const compte = (
    l: JsonAuditLogger,
    method: string,
    n: number,
    status = 200,
  ): number => {
    let gardees = 0;
    for (let i = 0; i < n; i++) {
      if (l.shouldSample(fakeHttpContext({ method, status }) as never)) {
        gardees++;
      }
    }
    return gardees;
  };

  it("sampleRate=20 : un DELETE 200 est gardé 20 fois sur 20, un GET 200 une fois", () => {
    expect(
      compte(new JsonAuditLogger({ sampleRate: 20 }), "DELETE", 20),
    ).to.equal(20);
    expect(compte(new JsonAuditLogger({ sampleRate: 20 }), "GET", 20)).to.equal(
      1,
    );
  });

  it("sampleRate=20 : toute méthode non sûre est gardée, méthode d'extension comprise", () => {
    for (const method of [
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "CONNECT",
      "MKCOL",
    ]) {
      expect(
        compte(new JsonAuditLogger({ sampleRate: 20 }), method, 20),
      ).to.equal(20);
    }
  });

  it("sampleRate=20 : les méthodes sûres gardent l'échantillonnage (RFC 9110 §9.2.1)", () => {
    for (const method of ["GET", "HEAD", "OPTIONS", "TRACE"]) {
      expect(
        compte(new JsonAuditLogger({ sampleRate: 20 }), method, 20),
      ).to.equal(1);
    }
  });

  it("la casse compte (RFC 9110 §9.1) : `get` n'est pas une lecture, il est gardé", () => {
    expect(compte(new JsonAuditLogger({ sampleRate: 20 }), "get", 20)).to.equal(
      20,
    );
  });

  it("nominal=false : le DELETE 200 reste, le GET 200 disparaît", () => {
    expect(
      compte(new JsonAuditLogger({ nominal: false }), "DELETE", 5),
    ).to.equal(5);
    expect(compte(new JsonAuditLogger({ nominal: false }), "GET", 5)).to.equal(
      0,
    );
  });

  it("une modification ne consomme pas le compteur des lectures", () => {
    const l = new JsonAuditLogger({ sampleRate: 2 });
    const seq = [
      l.shouldSample(fakeHttpContext({ method: "GET" }) as never), // compteur 1 → false
      l.shouldSample(fakeHttpContext({ method: "POST" }) as never), // gardé, compteur inchangé
      l.shouldSample(fakeHttpContext({ method: "GET" }) as never), // compteur 0 → true
    ];
    expect(seq).to.deep.equal([false, true, true]);
  });
});

describe("JsonAuditLogger — cause non Error", () => {
  const causeDe = (cause: unknown): unknown => {
    const err = new Error("racine", { cause });
    const l = new JsonAuditLogger({ includeStack: false });
    const parsed: { error?: { cause?: unknown } } = JSON.parse(
      l.renderHttp(fakeHttpContext({ status: 500 }) as never, err).text,
    );
    return parsed.error?.cause;
  };

  it("une cause texte devient son message", () => {
    expect(causeDe("disque plein")).to.deep.equal({
      name: "Error",
      message: "disque plein",
    });
  });

  it("un objet sans message ne produit pas `[object Object]`", () => {
    expect(causeDe({ reason: "x", code: 7 })).to.deep.equal({
      name: "Error",
      message: "",
      code: 7,
    });
  });
});
