import { describe, expect, it } from "vitest";
import {
  admissionGenerationOf,
  isAdmissionGranted,
  isMembershipGeneration,
} from "../realtime/channelAdmission";

/**
 * #725 — lecture UNIQUE du verdict d'`allow` (ADR-0022 §6 d4) : `true` admet,
 * `{ generation }` bien formé admet en portant sa génération, tout le reste
 * refuse. Socket, flux SSE et émission d'un webhook lisent la même fonction.
 */
describe("#725 — verdict d'allow : true, { generation } ou refus", () => {
  it("`true` admet sans génération ; `{ generation }` admet en la portant", () => {
    expect(isAdmissionGranted(true)).toBe(true);
    expect(admissionGenerationOf(true)).toBe(undefined);
    expect(isAdmissionGranted({ generation: 0 })).toBe(true);
    expect(admissionGenerationOf({ generation: 0 })).toBe(0);
    expect(admissionGenerationOf({ generation: 42, extra: "toléré" })).toBe(42);
  });

  it.each([
    ["false", false],
    ["null", null],
    ["undefined", undefined],
    ["nombre nu (jamais pris pour une génération)", 1],
    ["chaîne", "true"],
    ["objet vide", {}],
    ["génération négative", { generation: -1 }],
    ["génération non entière", { generation: 1.5 }],
    ["génération hors entier sûr", { generation: Number.MAX_SAFE_INTEGER + 1 }],
    ["génération NaN", { generation: Number.NaN }],
    ["génération textuelle", { generation: "1" }],
    ["génération héritée du prototype", Object.create({ generation: 1 })],
  ])("%s → refus", (_label, verdict: unknown) => {
    expect(isAdmissionGranted(verdict)).toBe(false);
    expect(admissionGenerationOf(verdict)).toBe(undefined);
  });

  it("la génération recevable est la MÊME que celle de l'ordre d'éjection : entier sûr ≥ 0", () => {
    expect(isMembershipGeneration(0)).toBe(true);
    expect(isMembershipGeneration(Number.MAX_SAFE_INTEGER)).toBe(true);
    for (const bad of [-1, 0.5, Number.NaN, Infinity, "0", null])
      expect(isMembershipGeneration(bad)).toBe(false);
  });
});
