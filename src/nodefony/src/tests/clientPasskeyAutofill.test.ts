// @vitest-environment jsdom
/**
 * Les passkeys proposées DANS le champ identifiant (#584) : rien ne part au
 * serveur avant un geste de l'utilisateur, une seule demande WebAuthn vit à la
 * fois, et un navigateur sans la capacité garde l'écran d'avant.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NodefonyLogin,
  type NodefonyPasskeyAgent,
  type NodefonyPasskeyAutofillRequest,
} from "../client/auth/NodefonyLogin";
import { mountLoginPage } from "../client/login/mountLoginPage";

const ADMIN = { id: "1", identifier: "admin", roles: ["ROLE_ADMIN"] };
const ASSERTION = { id: "cle", type: "public-key" };
const OPTIONS = "/nodefony/security/api/webauthn/login/options";
const VERIFY = "/nodefony/security/api/webauthn/login/verify";
const LOGIN = "/nodefony/security/api/auth/login";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Navigateur et serveur simulés ; `choose()` = l'utilisateur prend sa passkey. */
function bench(
  setup: {
    supported?: boolean;
    optionsStatus?: number;
    verifyStatus?: number;
    holdOptions?: Promise<void>;
  } = {},
) {
  const calls: string[] = [];
  const requests: (NodefonyPasskeyAutofillRequest | undefined)[] = [];
  let choose: () => void = () => undefined;
  const agent: NodefonyPasskeyAgent = {
    supportsAutofill: () => Promise.resolve(setup.supported ?? true),
    sign: (_options, request) => {
      requests.push(request);
      if (request === undefined) return Promise.resolve(ASSERTION);
      return new Promise((resolve, reject) => {
        choose = () => resolve(ASSERTION);
        request.signal.addEventListener("abort", () =>
          reject(new DOMException("annulée", "AbortError")),
        );
      });
    },
  };
  const fetch = (async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push(url);
    let status = 200;
    let body: unknown = { user: ADMIN };
    if (url === OPTIONS) {
      if (setup.holdOptions) await setup.holdOptions;
      status = setup.optionsStatus ?? 200;
      body = { challenge: "defi" };
    } else if (url === VERIFY) status = setup.verifyStatus ?? 200;
    return new Response(JSON.stringify(body), { status });
  }) as typeof globalThis.fetch;
  const login = new NodefonyLogin({ fetch, passkey: agent });
  document.body.innerHTML = '<input name="username" autocomplete="username">';
  const input = document.querySelector("input")!;
  return { login, input, calls, requests, choose: () => choose() };
}

const click = (input: HTMLElement) =>
  input.dispatchEvent(new Event("pointerdown"));

afterEach(() => {
  document.body.innerHTML = "";
});

describe("passkeys dans le champ identifiant", () => {
  it("🔴 le focus posé par l'écran ne demande AUCUN défi ; le premier clic, si", async () => {
    const b = bench();
    b.login.offerPasskeysOn(b.input);
    b.input.focus();
    await settle();
    expect(b.calls).toEqual([]);
    expect(b.input.getAttribute("autocomplete")).toBe("username webauthn");
    click(b.input);
    click(b.input);
    await settle();
    expect(b.calls).toEqual([OPTIONS]);
    expect(b.requests[0]?.autofill).toBe(true);
    // L'attente ne bloque pas l'écran : on peut encore taper son compte.
    expect(b.login.getState().pending).toBe(false);
  });

  it("choisir la passkey ouvre la session et prévient l'écran", async () => {
    const b = bench();
    const signedIn = vi.fn();
    b.login.offerPasskeysOn(b.input, signedIn);
    b.input.dispatchEvent(new Event("keyup"));
    await settle();
    b.choose();
    await settle();
    expect(b.calls).toEqual([OPTIONS, VERIFY]);
    expect(b.login.getState().step).toBe("authenticated");
    expect(signedIn).toHaveBeenCalledTimes(1);
  });

  it("🔴 sans la capacité : champ intact, aucun défi", async () => {
    const b = bench({ supported: false });
    b.login.offerPasskeysOn(b.input);
    click(b.input);
    await settle();
    expect(b.calls).toEqual([]);
    expect(b.input.getAttribute("autocomplete")).toBe("username");
  });

  it("🔴 le bouton passkey annule la demande en attente, puis connecte", async () => {
    const b = bench();
    b.login.offerPasskeysOn(b.input);
    click(b.input);
    await settle();
    const state = await b.login.loginWithPasskey();
    expect(b.requests[0]?.signal.aborted).toBe(true);
    expect(b.requests[1]).toBeUndefined();
    expect(state.step).toBe("authenticated");
    expect(state.error).toBeNull();
  });

  it("🔴 une connexion par mot de passe attend le défi en vol, et n'est pas prise pour une passkey", async () => {
    let release: () => void = () => undefined;
    const b = bench({
      holdOptions: new Promise<void>((resolve) => (release = resolve)),
    });
    const signedIn = vi.fn();
    b.login.offerPasskeysOn(b.input, signedIn);
    click(b.input);
    await settle();
    const done = b.login.login("admin", "secret");
    await settle();
    expect(b.calls).toEqual([OPTIONS]);
    release();
    expect((await done).step).toBe("authenticated");
    await settle();
    expect(b.calls).toEqual([OPTIONS, LOGIN]);
    expect(b.requests).toEqual([]);
    expect(signedIn).not.toHaveBeenCalled();
  });

  it("un défi refusé reste muet, et la frappe ne le redemande pas à chaque lettre", async () => {
    const b = bench({ optionsStatus: 503 });
    b.login.offerPasskeysOn(b.input);
    for (let i = 0; i < 3; i++) {
      b.input.dispatchEvent(new Event("keyup"));
      await settle();
    }
    expect(b.calls).toEqual([OPTIONS]);
    expect(b.login.getState().error).toBeNull();
  });

  it("une passkey refusée par le serveur s'affiche, et le champ la repropose", async () => {
    const b = bench({ verifyStatus: 401 });
    b.login.offerPasskeysOn(b.input);
    click(b.input);
    await settle();
    b.choose();
    await settle();
    expect(b.login.getState().error?.kind).toBe("credentials");
    click(b.input);
    await settle();
    expect(b.calls).toEqual([OPTIONS, VERIFY, OPTIONS]);
  });

  it("🔴 détacher abandonne l'attente et rend le champ d'origine", async () => {
    const b = bench();
    const release = b.login.offerPasskeysOn(b.input);
    click(b.input);
    await settle();
    release();
    expect(b.requests[0]?.signal.aborted).toBe(true);
    expect(b.input.getAttribute("autocomplete")).toBe("username");
    click(b.input);
    await settle();
    expect(b.calls).toEqual([OPTIONS]);
  });

  it("🔴 page /login : branché avec le bouton, pas quand les passkeys sont coupées", async () => {
    for (const button of ["<button data-passkey>Passkey</button>", ""]) {
      const b = bench();
      document.body.innerHTML = `<form data-step="identifier"><input name="username" autocomplete="username"></form>${button}`;
      const field = document.querySelector("input")!;
      const unmount = mountLoginPage(document, { login: b.login });
      await settle();
      expect(b.calls).toEqual([]);
      click(field);
      await settle();
      expect(b.calls).toEqual(button === "" ? [] : [OPTIONS]);
      unmount();
    }
  });
});

describe("signataire natif du navigateur", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("🔴 demande une médiation conditionnelle annulable, seulement dans le champ", async () => {
    const get = vi.fn((_request: unknown) =>
      Promise.resolve({ toJSON: () => ASSERTION }),
    );
    vi.stubGlobal("PublicKeyCredential", {
      parseRequestOptionsFromJSON: (o: unknown) => o,
      isConditionalMediationAvailable: () => Promise.resolve(true),
    });
    vi.stubGlobal("navigator", { credentials: { get } });
    const fetch = (async () =>
      new Response(JSON.stringify({ challenge: "defi", user: ADMIN }), {
        status: 200,
      })) as typeof globalThis.fetch;
    await new NodefonyLogin({ fetch }).startPasskeyAutofill();
    expect(get.mock.calls[0]?.[0]).toMatchObject({
      mediation: "conditional",
      signal: expect.any(AbortSignal),
    });
    await new NodefonyLogin({ fetch }).loginWithPasskey();
    expect(get.mock.calls[1]?.[0]).not.toHaveProperty("mediation");
  });
});
