/// <reference types="node" />
import { describe, expect, it } from "vitest";
import { isSafeMethod } from "../../src/context/http/methods";

// RFC 9110 §9.2.1 (méthodes sûres) et §9.1 (le jeton de méthode est sensible
// à la casse) — liste unique partagée par la défense CSRF et le journal d'audit.
describe("isSafeMethod", () => {
  it("GET, HEAD, OPTIONS et TRACE sont sûres", () => {
    for (const m of ["GET", "HEAD", "OPTIONS", "TRACE"]) {
      expect(isSafeMethod(m)).toBe(true);
    }
  });

  it("toute autre méthode est une modification, extension comprise", () => {
    for (const m of [
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "CONNECT",
      "MKCOL",
      "",
    ]) {
      expect(isSafeMethod(m)).toBe(false);
    }
  });

  it("la comparaison respecte la casse : `get` n'est pas `GET`", () => {
    for (const m of ["get", "Get", "head", "options", "trace"]) {
      expect(isSafeMethod(m)).toBe(false);
    }
  });

  it("une méthode absente n'est pas sûre", () => {
    expect(isSafeMethod(null)).toBe(false);
    expect(isSafeMethod(undefined)).toBe(false);
  });
});
