/// <reference types="node" />
//
// ─── Sonde de mise en service lisible depuis une page (#1358) ─────────────────
//
// La sonde est servie AVANT le pipeline : le pare-feu n'y passe jamais, et la
// politique CORS de l'application ne s'y applique pas. Le noyau HTTP compile
// donc ses propres en-têtes, une fois, depuis les origines que le pare-feu
// rend (`cors.readiness`). Ce banc éprouve la règle pure ; le câblage live vit
// dans `tests/http/health.test.ts`.
//
// Débrancher (chacun fait tomber au moins un cas) :
//   - `selectReadinessHeaders` : le test `method !== "GET"` ;
//   - `compileReadinessCors` : le `Vary` du refus, ou le filtre de `*`.
//
import { expect } from "vitest";
import {
  compileReadinessCors,
  selectReadinessHeaders,
} from "../../src/health/readinessCors";

const BASE = {
  http: ["content-type", "application/json", "cache-control", "no-store"],
  https: [
    "strict-transport-security",
    "max-age=1",
    "content-type",
    "application/json",
    "cache-control",
    "no-store",
  ],
};
const TRUSTED = "https://trusted.example";

/** Les en-têtes plats en dictionnaire, noms en minuscules. */
function asRecord(list: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i + 1 < list.length; i += 2) {
    out[(list[i] ?? "").toLowerCase()] = list[i + 1] ?? "";
  }
  return out;
}

describe("compileReadinessCors — sonde fermée par défaut", () => {
  it("aucune origine (null) → null : la sonde ne fait pas une comparaison de plus", () => {
    expect(compileReadinessCors(BASE, null)).to.equal(null);
  });

  it("liste vide → null", () => {
    expect(compileReadinessCors(BASE, [])).to.equal(null);
  });

  it("« * » seul → null : jamais d'ouverture à toute origine", () => {
    expect(compileReadinessCors(BASE, ["*"])).to.equal(null);
  });
});

describe("selectReadinessHeaders — origine nommée, GET seulement", () => {
  const cors = compileReadinessCors(BASE, [TRUSTED, "*"]);
  if (cors === null) throw new Error("table attendue");

  it("origine autorisée → Allow-Origin = la valeur CONFIGURÉE, Vary: Origin, base conservée", () => {
    const headers = selectReadinessHeaders(cors, "GET", TRUSTED, false);
    expect(headers).to.not.equal(null);
    const h = asRecord(headers ?? []);
    expect(h["access-control-allow-origin"]).to.equal(TRUSTED);
    expect(h["vary"]).to.equal("Origin");
    expect(h["cache-control"]).to.equal("no-store");
    expect(h["access-control-allow-credentials"]).to.equal(undefined);
  });

  it("TLS : la base TLS (HSTS) reste en tête", () => {
    const h = asRecord(
      selectReadinessHeaders(cors, "GET", TRUSTED, true) ?? [],
    );
    expect(h["strict-transport-security"]).to.equal("max-age=1");
    expect(h["access-control-allow-origin"]).to.equal(TRUSTED);
  });

  it("origine non nommée → aucun Allow-Origin, mais Vary: Origin (cache partagé)", () => {
    const h = asRecord(
      selectReadinessHeaders(cors, "GET", "https://evil.example", false) ?? [],
    );
    expect(h["access-control-allow-origin"]).to.equal(undefined);
    expect(h["vary"]).to.equal("Origin");
  });

  it("sans en-tête Origin (kubelet) → Vary seul, aucun Allow-Origin", () => {
    const h = asRecord(
      selectReadinessHeaders(cors, "GET", undefined, false) ?? [],
    );
    expect(h["access-control-allow-origin"]).to.equal(undefined);
    expect(h["vary"]).to.equal("Origin");
  });

  it("matrice d'usurpation : suffixe, préfixe, sous-domaine, port, schéma, casse, userinfo, valeurs jointes", () => {
    for (const origin of [
      "https://trusted.example.evil.com",
      "https://eviltrusted.example",
      "https://sub.trusted.example",
      "https://trusted.example:8443",
      "http://trusted.example",
      "HTTPS://TRUSTED.EXAMPLE",
      "https://user@trusted.example",
      `${TRUSTED}, https://evil.example`,
      "null",
      "*",
    ]) {
      const h = asRecord(
        selectReadinessHeaders(cors, "GET", origin, false) ?? [],
      );
      expect(h["access-control-allow-origin"], origin).to.equal(undefined);
    }
    const h = asRecord(
      selectReadinessHeaders(cors, "GET", [TRUSTED, TRUSTED], false) ?? [],
    );
    expect(h["access-control-allow-origin"], "en-tête en tableau").to.equal(
      undefined,
    );
  });

  it("POST, HEAD, OPTIONS → null : la sonde sans CORS (un préflight échoue, fermé)", () => {
    for (const method of ["POST", "HEAD", "OPTIONS", "PUT", undefined]) {
      expect(
        selectReadinessHeaders(cors, method, TRUSTED, false),
        String(method),
      ).to.equal(null);
    }
  });

  it("« null » n'est accepté que s'il est NOMMÉ dans la liste", () => {
    const withNull = compileReadinessCors(BASE, ["null"]);
    if (withNull === null) throw new Error("table attendue");
    const h = asRecord(
      selectReadinessHeaders(withNull, "GET", "null", false) ?? [],
    );
    expect(h["access-control-allow-origin"]).to.equal("null");
  });

  it("rien n'est alloué par sonde : la même liste est rendue à chaque appel", () => {
    const a = selectReadinessHeaders(cors, "GET", TRUSTED, false);
    const b = selectReadinessHeaders(cors, "GET", TRUSTED, false);
    expect(a).to.equal(b);
  });
});
