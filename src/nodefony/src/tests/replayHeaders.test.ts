// `replayHeaders` — la règle UNIQUE de rejeu des cookies et du jeton
// anti-CSRF, appelée par `nodefony/testing` (fetch) et par le harnais HTTP en
// processus de `@nodefony/framework/testing`.
import { describe, it, expect } from "vitest";
import {
  CSRF_COOKIE_NAME,
  CSRF_HEADER_NAME,
  replayHeaders,
} from "../runtime/authRoutes";

describe("replayHeaders", () => {
  it("un anonyme sans cookie reçu : un cookie vide, aucun jeton", () => {
    expect(replayHeaders("", [])).toEqual({ cookie: "" });
  });

  it("le cookie reçu REMPLACE celui du même nom, les autres restent", () => {
    const headers = replayHeaders("session=ancienne; theme=sombre", [
      "session=neuve; Path=/; HttpOnly",
    ]);
    expect(headers.cookie).toBe("session=neuve; theme=sombre");
  });

  it("le jeton anti-CSRF part dans son en-tête, DÉCODÉ", () => {
    const headers = replayHeaders("session=s", [
      `${CSRF_COOKIE_NAME}=a%2Bb%3D; Path=/; SameSite=Strict`,
    ]);
    expect(headers.cookie).toBe(`session=s; ${CSRF_COOKIE_NAME}=a%2Bb%3D`);
    expect(headers[CSRF_HEADER_NAME]).toBe("a+b=");
  });

  it("les noms sont ceux que le pare-feu lit", () => {
    expect(CSRF_COOKIE_NAME).toBe("csrf-token");
    expect(CSRF_HEADER_NAME).toBe("x-csrf-token");
  });
});
