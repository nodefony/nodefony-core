/// <reference types="node" />
import { expect } from "vitest";
import HttpKernel from "../../service/http-kernel";
import HttpContext from "../../src/context/http/HttpContext.js";
import JsonAuditLogger from "../../service/audit-logger";
import PrettyRequestLogger from "../../service/pretty-request-logger";
import DefaultRequestLogger from "../../service/request-logger";
import {
  compilePathPrefixes,
  excludeRequestPaths,
} from "../../service/request-log-filter";
import type { IRequestLogger } from "../../interfaces/IRequestLogger";

// #892 — `log.requestLogger.exclude` : les lectures réussies d'un chemin exclu
// (flux HLS) ne sont pas écrites ; une erreur, un statut >= 400 ou une
// modification sur ce chemin le restent. Monté depuis la CONFIG, par le
// VRAI `HttpKernel.applyRequestLoggerFromConfig`, et joué par le VRAI
// `HttpContext.logRequest` — la ligne écrite est comptée au `log()`.

type Format = "json" | "pretty" | "default";

function bootLogger(format: Format, exclude?: string[]): IRequestLogger {
  const kernel = Object.create(HttpKernel.prototype) as Record<string, unknown>;
  kernel.kernel = {
    environment: "production",
    options: {
      log: {
        requestFormat: format,
        requestLogger: exclude === undefined ? {} : { exclude },
      },
    },
  };
  kernel.requestLogger = new DefaultRequestLogger();
  (kernel as unknown as { applyRequestLoggerFromConfig(): void })[
    "applyRequestLoggerFromConfig"
  ]();
  return kernel.requestLogger as IRequestLogger;
}

/** Fait passer une requête par `HttpContext.logRequest` ; rend le nombre de lignes. */
function logLines(
  logger: IRequestLogger,
  pathname: string,
  status = 200,
  method = "GET",
  error: Error | null = null,
): number {
  const ctx = Object.create(HttpContext.prototype) as HttpContext;
  let lines = 0;
  Object.assign(ctx, {
    relayAccessLog: null,
    rpc: null,
    error,
    method,
    url: `https://127.0.0.1:5152${pathname}`,
    remoteAddress: "127.0.0.1",
    requestId: "rid",
    userIdentifier: null,
    type: "http",
    scheme: "https",
    phases: [],
    stopClock: () => null,
    getHost: () => "127.0.0.1:5152",
    getUserAgent: () => "vitest",
    request: { pathname, headers: {} },
    response: { statusCode: status },
    httpKernel: { getRequestLogger: () => logger },
    log: () => {
      lines++;
      return undefined;
    },
  });
  ctx.logRequest();
  return lines;
}

describe("log.requestLogger.exclude — journal des requêtes (#892)", () => {
  for (const format of ["json", "pretty", "default"] as const) {
    describe(`format ${format}`, () => {
      const logger = bootLogger(format, ["/hls"]);

      it("lecture réussie d'un chemin exclu : aucune ligne", () => {
        expect(logLines(logger, "/hls/live/seg-0001.ts")).toBe(0);
        expect(logLines(logger, "/hls")).toBe(0);
      });

      it("même chemin en 500 : une ligne", () => {
        expect(logLines(logger, "/hls/live/seg-0001.ts", 500)).toBe(1);
      });

      it("même chemin en 404 : une ligne", () => {
        expect(logLines(logger, "/hls/manquant.m3u8", 404)).toBe(1);
      });

      it("même chemin, exception capturée en 200 : une ligne", () => {
        expect(
          logLines(logger, "/hls/a.ts", 200, "GET", new Error("flux coupé")),
        ).toBe(1);
      });

      it("modification sur un chemin exclu : une ligne (RFC 9110 §9.2.1)", () => {
        expect(logLines(logger, "/hls/live", 201, "POST")).toBe(1);
        expect(logLines(logger, "/hls/live/a.ts", 204, "DELETE")).toBe(1);
      });

      it("autre chemin : une ligne", () => {
        expect(logLines(logger, "/api/users")).toBe(1);
        expect(logLines(logger, "/hlsx/a.ts")).toBe(1);
      });
    });
  }

  it("sans exclusion : le journal configuré n'est pas enveloppé", () => {
    expect(bootLogger("json")).toBeInstanceOf(JsonAuditLogger);
    expect(bootLogger("pretty", [])).toBeInstanceOf(PrettyRequestLogger);
  });

  it("une lecture écartée ne consomme pas le compteur d'échantillonnage", () => {
    const inner = new JsonAuditLogger({ sampleRate: 2 });
    const logger = excludeRequestPaths(inner, ["/hls"]);
    // Compteur 1 → écarté, puis 10 lectures exclues, puis compteur 0 → écrit.
    expect(logLines(logger, "/api/a")).toBe(0);
    for (let i = 0; i < 10; i++) expect(logLines(logger, "/hls/x")).toBe(0);
    expect(logLines(logger, "/api/b")).toBe(1);
  });
});

describe("compilePathPrefixes", () => {
  it("sans barre finale : le chemin et tout ce qui est dessous, jamais un voisin", () => {
    const rx = compilePathPrefixes(["/hls", "/media.v1"]);
    expect(rx).not.toBeNull();
    const test = (p: string) => rx?.test(p);
    expect([
      test("/hls"),
      test("/hls/"),
      test("/hls/a.ts"),
      test("/hlsx"),
      test("/x/hls"),
      test("/media.v1/a"),
      test("/mediaXv1/a"),
    ]).toEqual([true, true, true, false, false, true, false]);
  });

  it("avec barre finale : seulement ce qui est dessous", () => {
    const rx = compilePathPrefixes(["/hls/"]);
    expect([rx?.test("/hls"), rx?.test("/hls/a")]).toEqual([false, true]);
  });

  it("liste vide : null ; préfixe sans « / » : refusé en le nommant", () => {
    expect(compilePathPrefixes([])).toBeNull();
    expect(() => compilePathPrefixes(["hls"])).toThrow(/« hls »/);
  });
});
