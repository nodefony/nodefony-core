import assert from "node:assert";

import {
  defineConfig,
  isConfigDescriptor,
  defaultAppConfig,
} from "../config/index";
import type { ConfigContext } from "../config/types";

/**
 * `servers.http` / `servers.https` valent `Config | false` (`false` = serveur coupé,
 * TLS à l'ingress). Lire un champ exige donc de PROUVER d'abord qu'on tient un objet
 * — ce garde-fou remplace un accès optionnel qui, sur `false`, se serait tu.
 */
function serverOf<T>(v: T | false | undefined): T {
  if (v === false || v === undefined) {
    throw new Error(`serveur attendu CONFIGURÉ (objet), reçu: ${String(v)}`);
  }
  return v;
}

/** Contexte d'env de test (prod par défaut, surchargeable). */
function makeCtx(over: Partial<ConfigContext> = {}): ConfigContext {
  return {
    env: {},
    infra: { database: null, cache: null, logs: null },
    appEnv: "production",
    runtimeEnv: "production",
    isProd: true,
    isDev: false,
    isTest: false,
    ...over,
  };
}

/**
 * Golden snapshot des défauts framework. Toute dérive ACCIDENTELLE de
 * `defaultAppConfig` casse ce test (anti-drift comportemental — Lot 1).
 * Un changement VOULU se reflète ici sciemment.
 */
const GOLDEN_DEFAULTS = {
  modules: [],
  // Changement VOULU : `en_en` n'était pas une étiquette BCP 47 (#1087).
  locale: "en",
  templating: "eta",
  // Deadline globale du shutdown (0.7) — filet anti-listener-pendu de terminate.
  shutdownDeadline: 15_000,
  domain: "localhost",
  // Changement VOULU : `false` ne change RIEN au comportement (la barrière
  // `Host` reste opt-in), mais la clé doit EXISTER pour qu'un déploiement
  // puisse l'allumer par `NF__APP__DOMAINCHECK` — les surcharges génériques
  // n'écrivent que sur des chemins déjà présents.
  domainCheck: false,
  servers: {
    statics: true,
    http: { port: 5151 },
    https: { port: 5152, protocol: "2.0" },
    h2c: { enabled: false, port: 5153 },
    ws: {},
    wss: {},
  },
  // Chronométrage : `null` = PAS D'AVIS (la règle d'environnement décide : durée
  // partout, phases hors production). La clé doit exister pour être
  // surchargeable par `NF__APP__TIMING__ENABLED` (les overrides n'écrivent que
  // sur des chemins présents) — un `false` en dur couperait tout, dev compris.
  timing: { enabled: null, verbose: false, tooling: false },
  log: {
    active: true,
    debug: [],
    requestFormat: "auto",
    buffered: "auto",
    driver: "stdout",
    format: "text",
    file: { sync: false },
    queryDriver: "auto",
  },
};

describe("config — defineConfig (moteur Lot 1)", () => {
  describe("descripteur", () => {
    it("defineConfig(obj) retourne un descripteur reconnu", () => {
      const desc = defineConfig({});
      assert.strictEqual(isConfigDescriptor(desc), true);
      assert.strictEqual(typeof desc.resolve, "function");
    });

    it("isConfigDescriptor rejette les valeurs non-descripteurs", () => {
      assert.strictEqual(isConfigDescriptor(null), false);
      assert.strictEqual(isConfigDescriptor(undefined), false);
      assert.strictEqual(isConfigDescriptor({}), false);
      assert.strictEqual(isConfigDescriptor({ resolve() {} }), false);
      assert.strictEqual(isConfigDescriptor("x"), false);
    });
  });

  describe("resolve — merge des défauts", () => {
    it("config vide → tous les défauts framework", () => {
      const r = defineConfig({}).resolve(makeCtx());
      assert.strictEqual(serverOf(r.servers?.http).port, 5151);
      assert.strictEqual(serverOf(r.servers?.https).protocol, "2.0");
      assert.strictEqual(r.log?.active, true);
      assert.strictEqual(r.domain, "localhost");
      // Pas de défaut : sans choix écrit, le verrou du projet décide.
      assert.strictEqual(r.packageManager, undefined);
    });

    it("servers.https: false accepté (TLS à l'ingress) — remplace l'objet défaut au merge", () => {
      const r = defineConfig({ servers: { https: false } }).resolve(makeCtx());
      assert.strictEqual(r.servers?.https, false);
      // Sibling préservé : le serveur HTTP garde son défaut.
      assert.strictEqual((r.servers?.http as { port?: number })?.port, 5151);
    });

    it("override user en profondeur sans écraser les siblings", () => {
      const r = defineConfig({
        servers: { http: { port: 8080 } },
      }).resolve(makeCtx());
      assert.strictEqual(serverOf(r.servers?.http).port, 8080); // overridé
      assert.strictEqual(serverOf(r.servers?.https).port, 5152); // défaut préservé
      assert.strictEqual(r.servers?.statics, true); // défaut préservé
    });

    it("log.debug override remplace le défaut []", () => {
      const r = defineConfig({ log: { debug: "*" } }).resolve(makeCtx());
      assert.strictEqual(r.log?.debug, "*");
      assert.strictEqual(r.log?.active, true); // défaut préservé
    });

    it("modules user remplace proprement l'array vide par défaut", () => {
      const r = defineConfig({
        modules: ["@nodefony/http", "@nodefony/framework"],
      }).resolve(makeCtx());
      assert.deepStrictEqual(r.modules, [
        "@nodefony/http",
        "@nodefony/framework",
      ]);
    });

    it("ne mute NI les défauts NI l'input", () => {
      const input = { servers: { http: { port: 9090 } } };
      defineConfig(input).resolve(makeCtx());
      // défauts intacts
      assert.strictEqual(serverOf(defaultAppConfig.servers?.http).port, 5151);
      // input intact (pas de defaults injectés dedans)
      assert.strictEqual(input.servers.http.port, 9090);
      assert.strictEqual((input as { log?: unknown }).log, undefined);
    });
  });

  describe("resolve — forme fonction (par-env, D3)", () => {
    it("ctx pilote la valeur résolue", () => {
      const desc = defineConfig((ctx) => ({
        domain: ctx.isProd ? "0.0.0.0" : "127.0.0.1",
      }));
      assert.strictEqual(
        desc.resolve(makeCtx({ isProd: true })).domain,
        "0.0.0.0",
      );
      assert.strictEqual(
        desc.resolve(makeCtx({ isProd: false, isDev: true })).domain,
        "127.0.0.1",
      );
    });

    it("ctx.env typé est transmis à la fonction", () => {
      const desc = defineConfig<{ FOO: string }>((ctx) => ({
        locale: ctx.env.FOO,
      }));
      const r = desc.resolve(makeCtx({ env: { FOO: "xx" } }));
      assert.strictEqual(r.locale, "xx");
    });
  });

  describe("resolve — validation Zod", () => {
    it("type invalide → throw au message clair", () => {
      const desc = defineConfig({
        servers: { http: { port: "nope" as unknown as number } },
      });
      assert.throws(
        () => desc.resolve(makeCtx()),
        /Configuration d'application invalide/,
      );
    });

    it("packageManager hors enum → throw", () => {
      const desc = defineConfig({
        packageManager: "cargo" as unknown as "npm",
      });
      assert.throws(() => desc.resolve(makeCtx()), /invalide/);
    });

    it("config valide complète → ne throw pas", () => {
      assert.doesNotThrow(() =>
        defineConfig({
          domain: "example.com",
          servers: {
            http: { port: 80 },
            https: { port: 443, protocol: "1.1" },
          },
          log: { requestFormat: "json", driver: "file" },
        }).resolve(makeCtx()),
      );
    });

    // #1123 — le réglage du journal d'audit, lu par HttpKernel, était
    // documenté mais absent du type : `defineConfig` le refusait à la
    // compilation, et le schéma ne le décrivait pas.
    it("log.requestLogger se déclare et passe la validation", () => {
      assert.doesNotThrow(() =>
        defineConfig({
          log: {
            requestFormat: "json",
            requestLogger: {
              sampleRate: 20,
              nominal: "auto",
              includeStack: null,
              maxCauseDepth: 3,
            },
          },
        }).resolve(makeCtx()),
      );
    });

    // #892 — les chemins exclus du journal des requêtes.
    it("log.requestLogger.exclude : des préfixes de chemin se déclarent", () => {
      assert.doesNotThrow(() =>
        defineConfig({
          log: { requestLogger: { exclude: ["/hls", "/media/"] } },
        }).resolve(makeCtx()),
      );
    });

    it("log.requestLogger.exclude : un préfixe sans « / » initial est refusé", () => {
      const desc = defineConfig({
        log: { requestLogger: { exclude: ["hls"] } },
      });
      assert.throws(() => desc.resolve(makeCtx()), /invalide/);
    });

    it("log.requestLogger : un sampleRate < 1 est refusé", () => {
      const desc = defineConfig({
        log: { requestLogger: { sampleRate: 0 } },
      });
      assert.throws(() => desc.resolve(makeCtx()), /invalide/);
    });

    it("log.requestLogger : une clé mal orthographiée est refusée, jamais ignorée", () => {
      const desc = defineConfig({
        log: {
          requestLogger: { sampleRatee: 20 } as unknown as {
            sampleRate: number;
          },
        },
      });
      assert.throws(() => desc.resolve(makeCtx()), /sampleRatee/);
    });
  });

  describe("défauts framework", () => {
    it("golden snapshot (anti-drift)", () => {
      assert.deepStrictEqual(defaultAppConfig, GOLDEN_DEFAULTS);
    });

    it("INVARIANT : aucun array non-vide (sûreté du merge par index)", () => {
      const offenders: string[] = [];
      const walk = (node: unknown, path: string): void => {
        if (Array.isArray(node)) {
          if (node.length > 0) offenders.push(path);
          return;
        }
        if (node && typeof node === "object") {
          for (const [k, v] of Object.entries(node)) {
            walk(v, path ? `${path}.${k}` : k);
          }
        }
      };
      walk(defaultAppConfig, "");
      assert.deepStrictEqual(
        offenders,
        [],
        `arrays non-vides dans defaultAppConfig: ${offenders.join(", ")}`,
      );
    });
  });
});
