/**
 * `doctor --live --env production` — les briques DURABLES rangées là où rien
 * ne dure (#1147).
 *
 * La règle est un REJEU : les lignes viennent d'un boot cible (`inspect
 * stores`), l'infra de `resolveInfra` sur l'environnement visé, et la décision
 * des fonctions mêmes du serveur. Ces cas l'éprouvent avec le vrai
 * `resolveInfra` — seul le boot cible est injecté.
 */
import { describe, it } from "vitest";
import { assert } from "vitest";
import { resolveInfra } from "../config/infra";
import {
  checkTargetStores,
  durableStoreFindings,
  type IStoreRow,
  type ITargetStores,
} from "../kernel/checks/stores";

/** Une brique comme `inspect stores` la décrit. */
const brique = (
  brick: string,
  configured = "auto",
  nature = "durable",
  available: string[] = ["memory", "drizzle"],
): IStoreRow => ({
  brick,
  nature,
  configured,
  available,
  configPath: `security.${brick}.store`,
});

/** Le registre d'une application par défaut : tout en `auto`. */
const parDefaut = (): IStoreRow[] => [
  brique("idempotency", "auto", "ephemeral", ["memory", "redis", "drizzle"]),
  brique("tokens"),
  brique("audit"),
  brique("session", "auto", "session"),
];

const sansInfra = resolveInfra({});

describe("durableStoreFindings — la décision du serveur, REJOUÉE", () => {
  it("🔴 une brique durable explicitement en `memory` est un MANQUEMENT, nommée avec sa valeur et son geste", () => {
    const f = durableStoreFindings(
      [brique("tokens", "memory"), brique("audit")],
      resolveInfra({ NF_DATABASE_URL: "postgres://db:5432/app" }),
      "production",
    );
    assert.lengthOf(f, 1);
    assert.equal(f[0]?.kind, "store-volatile");
    assert.deepEqual(f[0]?.bricks, ["tokens"]);
    assert.include(f[0]?.message, "« tokens »");
    assert.include(f[0]?.message, 'security.tokens.store = "memory"');
    assert.include(f[0]?.message, "MÉMOIRE en production");
    assert.include(f[0]?.action, 'remplacer "memory" par "auto"');
    assert.include(f[0]?.action, "NF_DATABASE_URL");
  });

  it("🔴 `NF_DATABASE_URL` déclaré : RIEN n'est signalé sur les stores", () => {
    for (const url of [
      "postgres://db:5432/app",
      "mysql://db:3306/app",
      "mongodb://db:27017/app",
    ]) {
      const f = durableStoreFindings(
        parDefaut().map((r) => {
          r.available.push("mongoose");
          return r;
        }),
        resolveInfra({ NF_DATABASE_URL: url }),
        "production",
      );
      assert.deepEqual(f, [], url);
    }
  });

  it("⭐ SQLite CHOISI (`NF_DATABASE_URL=sqlite:…`) est un choix : aucun signal", () => {
    const f = durableStoreFindings(
      parDefaut(),
      resolveInfra({ NF_DATABASE_URL: "sqlite:///var/data/app.db" }),
      "production",
    );
    assert.deepEqual(f, []);
  });

  it("⭐ SQLite PAR DÉFAUT (rien de déclaré) est un CONSTAT, une seule fois pour toutes les briques", () => {
    const f = durableStoreFindings(parDefaut(), sansInfra, "production");
    assert.lengthOf(f, 1);
    assert.equal(f[0]?.kind, "store-local-default");
    // Seules les briques DURABLES : la session et l'idempotence n'en sont pas.
    assert.deepEqual(f[0]?.bricks, ["tokens", "audit"]);
    assert.include(f[0]?.message, "SQLite local");
    assert.include(f[0]?.message, "PAR DÉFAUT");
    assert.include(f[0]?.action, "sqlite:///chemin/persistant.db");
  });

  it("🔴 `NF_DATABASE_URL=sqlite::memory:` est DÉCLARÉ mais volatil : manquement, avec le geste", () => {
    const f = durableStoreFindings(
      parDefaut(),
      resolveInfra({ NF_DATABASE_URL: "sqlite::memory:" }),
      "production",
    );
    assert.lengthOf(f, 1);
    assert.equal(f[0]?.kind, "store-volatile");
    assert.include(f[0]?.message, "SQLite EN MÉMOIRE");
    assert.include(f[0]?.action, "sqlite:///chemin/persistant.db");
  });

  it("aucun moteur durable chargé et rien de déclaré : MÉMOIRE, et le geste nomme le moteur à charger", () => {
    const f = durableStoreFindings(
      [brique("tokens", "auto", "durable", ["memory"])],
      sansInfra,
      "production",
    );
    assert.lengthOf(f, 1);
    assert.equal(f[0]?.kind, "store-volatile");
    assert.include(f[0]?.action, "@nodefony/drizzle");
  });

  it("`NF_STORE=memory` force les briques `auto` en mémoire : le geste est de le RETIRER", () => {
    const f = durableStoreFindings(
      parDefaut(),
      resolveInfra({
        NF_DATABASE_URL: "postgres://db:5432/app",
        NF_STORE: "memory",
      }),
      "production",
    );
    assert.lengthOf(f, 1);
    assert.equal(f[0]?.kind, "store-volatile");
    assert.include(f[0]?.action, "retirer NF_STORE=memory");
  });

  it("un store explicite DURABLE (`drizzle`) est un choix, même sans infra déclarée", () => {
    assert.deepEqual(
      durableStoreFindings(
        [brique("tokens", "drizzle")],
        sansInfra,
        "production",
      ),
      [],
    );
  });

  it("le manquement passe AVANT le constat — c'est lui qui fait échouer la commande", () => {
    const f = durableStoreFindings(
      [brique("audit"), brique("tokens", "memory")],
      sansInfra,
      "production",
    );
    assert.deepEqual(
      f.map((x) => x.kind),
      ["store-volatile", "store-local-default"],
    );
  });
});

describe("checkTargetStores — la cible, le boot, le rejeu", () => {
  const repond = (stores: IStoreRow[]) => (): Promise<ITargetStores> =>
    Promise.resolve({ ok: true, stores });

  it("sans environnement visé, le contrôle est SANS OBJET et le dit", async () => {
    const r = await checkTargetStores({
      targetEnv: null,
      readStores: repond([brique("tokens", "memory")]),
      readInfra: () => sansInfra,
    });
    assert.isFalse(r.execution.ran);
    assert.isTrue(r.execution.notApplicable);
    assert.deepEqual(r.findings, []);
  });

  it("viser le DÉVELOPPEMENT ne refuse pas la mémoire — c'y est légitime", async () => {
    const r = await checkTargetStores({
      targetEnv: "development",
      readStores: repond([brique("tokens", "memory")]),
      readInfra: () => sansInfra,
    });
    assert.isFalse(r.execution.ran);
    assert.isTrue(r.execution.notApplicable);
  });

  it("`staging` tourne comme la production : le contrôle a lieu", async () => {
    const r = await checkTargetStores({
      targetEnv: "staging",
      readStores: repond([brique("tokens", "memory")]),
      readInfra: () => sansInfra,
    });
    assert.isTrue(r.execution.ran);
    assert.equal(r.findings[0]?.kind, "store-volatile");
    assert.include(r.findings[0]?.message, "en staging");
  });

  it("🔴 l'infra est celle de l'environnement VISÉ — passée par la lecture injectée", async () => {
    const vues: string[] = [];
    const r = await checkTargetStores({
      targetEnv: "production",
      readStores: repond(parDefaut()),
      readInfra: (env) => {
        vues.push(env);
        return resolveInfra({ NF_DATABASE_URL: "postgres://db:5432/app" });
      },
    });
    assert.deepEqual(vues, ["production"]);
    assert.deepEqual(r.findings, []);
  });

  it("un boot cible en échec EMPÊCHE le contrôle — jamais « rien à signaler »", async () => {
    const r = await checkTargetStores({
      targetEnv: "production",
      readStores: () =>
        Promise.resolve({
          ok: false,
          reason: "l'application ne démarre pas en production",
          short: "boot en échec",
          unlock: "NODE_ENV=production npx nodefony inspect stores",
        }),
      readInfra: () => sansInfra,
    });
    assert.isFalse(r.execution.ran);
    assert.notOk(r.execution.notApplicable);
    assert.equal(r.execution.short, "boot en échec");
    assert.include(r.execution.unlock, "inspect stores");
  });

  it("une infra illisible (scheme inconnu) devient un état, jamais une exception", async () => {
    const r = await checkTargetStores({
      targetEnv: "production",
      readStores: repond(parDefaut()),
      readInfra: () => resolveInfra({ NF_DATABASE_URL: "oracle://db/app" }),
    });
    assert.isFalse(r.execution.ran);
    assert.equal(r.execution.short, "infra illisible");
  });
});
