/**
 * Choix d'une langue (#1087) — règle unique du framework, RFC 4647 §3.4 « Lookup ».
 *
 * Deux choses à tenir : le CHOIX (raccourcir la langue demandée jusqu'à une langue
 * disponible, sinon le repli — jamais une valeur vide, jamais une exception) et la
 * CONFIG (la clé `locale` de l'application, normalisée sans jamais bloquer le boot).
 */
import { describe, expect, it } from "vitest";
import { defineConfig } from "../config/index";
import { readAppEnvOverrideReport } from "../config/defineConfig";
import type { ConfigContext } from "../config/types";
import {
  DEFAULT_LOCALE,
  canonicalLocale,
  createLocaleLookup,
  lookupLocale,
} from "../runtime/locale";

const ctx: ConfigContext = {
  env: {},
  infra: { database: null, cache: null, logs: null },
  appEnv: "production",
  runtimeEnv: "production",
  isProd: true,
  isDev: false,
  isTest: false,
};

describe("canonicalLocale — forme BCP 47", () => {
  it("ramène l'ancienne forme à soulignés et la casse à la forme canonique", () => {
    expect(canonicalLocale("fr_FR")).toBe("fr-FR");
    expect(canonicalLocale("DE-ch")).toBe("de-CH");
    expect(canonicalLocale(" en ")).toBe("en");
  });

  it("rend null pour ce qui n'est pas une étiquette, sans lever", () => {
    for (const bad of ["", "   ", "pas une langue", "x", 42, null, undefined]) {
      expect(canonicalLocale(bad)).toBeNull();
    }
    expect(canonicalLocale(`fr-${"a".repeat(40)}`)).toBeNull();
  });
});

describe("lookupLocale — RFC 4647 §3.4", () => {
  it("raccourcit la langue demandée jusqu'à une langue disponible", () => {
    expect(lookupLocale("de-CH", ["de", "fr"], "en")).toBe("de");
    expect(lookupLocale("zh-Hant-TW", ["zh-Hant", "zh"], "en")).toBe("zh-Hant");
  });

  it("préfère la correspondance exacte à la langue parente", () => {
    expect(lookupLocale("fr-CA", ["fr", "fr-CA"], "en")).toBe("fr-CA");
  });

  it("ôte un singleton d'extension avec sa sous-étiquette", () => {
    expect(lookupLocale("de-CH-x-phonebk", ["de-CH", "de"], "en")).toBe(
      "de-CH",
    );
    expect(lookupLocale("en-u-ca-gregory", ["en"], "fr")).toBe("en");
  });

  it("parcourt les langues demandées dans l'ordre de préférence", () => {
    expect(lookupLocale(["pt-BR", "fr-BE"], ["fr", "en"], "en")).toBe("fr");
    expect(lookupLocale([null, "xx yy", "de"], ["de"], "en")).toBe("de");
  });

  it("rend le repli pour une langue absente, invalide ou non demandée", () => {
    expect(lookupLocale("pt-BR", ["fr", "en"], "en")).toBe("en");
    expect(lookupLocale("pas une langue", ["fr"], "en")).toBe("en");
    expect(lookupLocale(undefined, ["fr"], "en")).toBe("en");
    expect(lookupLocale([], ["fr"], "en")).toBe("en");
  });

  it("ignore la casse et rend la forme canonique de la langue disponible", () => {
    expect(lookupLocale("FR_fr", ["fr_fr", "en"], "en")).toBe("fr-FR");
  });

  it("une langue disponible invalide est ignorée, sans lever", () => {
    expect(lookupLocale("de", ["", "pas une langue", "de"], "en")).toBe("de");
  });

  it("le choix préparé rend les mêmes réponses que l'appel direct", () => {
    const choose = createLocaleLookup(["fr", "de"], "en");
    for (const asked of ["de-AT", "fr", "it", undefined]) {
      expect(choose(asked)).toBe(lookupLocale(asked, ["fr", "de"], "en"));
    }
  });
});

describe("clé `locale` de l'application", () => {
  it(`vaut "${DEFAULT_LOCALE}" quand l'application n'en déclare aucune`, () => {
    expect(defineConfig({}).resolve(ctx).locale).toBe("en");
  });

  it("garde une étiquette déjà canonique, sans rien signaler", () => {
    const resolved = defineConfig({ locale: "fr" }).resolve(ctx);
    expect(resolved.locale).toBe("fr");
    const report = readAppEnvOverrideReport(resolved);
    expect(report?.warnings).toEqual([]);
    expect(report?.errors).toEqual([]);
  });

  it("lit l'ancienne forme `fr_FR` comme `fr-FR` et avertit une fois", () => {
    const resolved = defineConfig({ locale: "fr_FR" }).resolve(ctx);
    expect(resolved.locale).toBe("fr-FR");
    const report = readAppEnvOverrideReport(resolved);
    expect(report?.warnings).toHaveLength(1);
    expect(report?.warnings[0]).toContain('"fr_FR" lue "fr-FR"');
    expect(report?.errors).toEqual([]);
  });

  it("écarte une valeur qui n'est pas une étiquette, sans bloquer le boot", () => {
    const resolved = defineConfig({ locale: "pas une langue" }).resolve(ctx);
    expect(resolved.locale).toBe(DEFAULT_LOCALE);
    const report = readAppEnvOverrideReport(resolved);
    expect(report?.errors).toHaveLength(1);
    expect(report?.errors[0]).toContain("n'est pas une étiquette BCP 47");
  });
});
