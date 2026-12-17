import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHttpHarness } from "@nodefony/framework/testing";
import type { IHttpHarness } from "@nodefony/framework/testing";

const ROUTE = "<%= it.route %>";

/** Lit l'identifiant d'un item reçu, sans présumer de sa forme. */
function idOf(value: unknown): string {
  const id =
    typeof value === "object" && value !== null
      ? Reflect.get(value, "id")
      : undefined;
  if (typeof id !== "string") {
    throw new Error(`réponse sans identifiant : ${JSON.stringify(value)}`);
  }
  return id;
}

/**
 * Tests HTTP de <%= it.nameClass %>, sans serveur ni port.
 *
 * `createHttpHarness` démarre l'APPLICATION dans le process du test et lui
 * fait servir de vraies requêtes HTTP/1.1 : routage, validation des schémas,
 * pare-feu, idempotence et sérialisation sont ceux de la production. Il charge
 * le BUILD (`dist/`) : `npm run build` avant `npm test` — un build absent
 * ou plus ancien que les sources est refusé en le disant.
 *
 * `externalServices: false` : aucune connexion n'est ouverte (le store de ce
 * controller est en mémoire). Le jour où il lit un repository, retirer
 * l'option — le harnais ouvre alors les connexions de l'application.
 *
 * UN harnais par fichier, partagé entre les cas : le noyau est un singleton du
 * process.
 */
describe("<%= it.nameClass %> — HTTP", () => {
  let app: IHttpHarness;
<% if (it.hasSecurity) { %>  /** En-têtes d'une ÉCRITURE : le jeton anti-CSRF et le cookie qui le porte. */
  let writeHeaders: Record<string, string>;
<% } %>
  beforeAll(async () => {
    app = await createHttpHarness({ externalServices: false });
<% if (it.hasSecurity) { %>    // Le jeton se sème par `/me` (cookie `csrf-token`) et se rejoue dans
    // l'en-tête `x-csrf-token`, cookie compris — comme un navigateur.
    const me = await app.request("GET", "/nodefony/security/api/auth/me");
    const cookies = (me.headers["set-cookie"] ?? []).map(
      (line) => line.split(";")[0] ?? "",
    );
    const token = cookies
      .find((pair) => pair.startsWith("csrf-token="))
      ?.slice("csrf-token=".length);
    if (token === undefined) {
      throw new Error("/me n'a pas semé de cookie csrf-token");
    }
    writeHeaders = {
      "content-type": "application/json",
      cookie: cookies.join("; "),
      "x-csrf-token": token,
    };
<% } %>  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it("crée un item (201) puis le relit par son identifiant", async () => {
    const created = await app.request("POST", ROUTE, {
<% if (it.hasSecurity) { %>      headers: writeHeaders,
<% } else { %>      headers: { "content-type": "application/json" },
<% } %>      body: JSON.stringify({ name: "premier" }),
    });
    expect(created.status).toBe(201);
    const id = idOf(created.json());

    const read = await app.request("GET", `${ROUTE}/${id}`);
    expect(read.status).toBe(200);
    expect(read.json()).toMatchObject({ id, name: "premier" });
  });

  it("un identifiant inconnu rend 404", async () => {
    const res = await app.request("GET", `${ROUTE}/inconnu`);
    expect(res.status).toBe(404);
  });

  it("une entrée invalide rend 422 AVANT l'action", async () => {
    // Le schéma Zod de la route juge l'entrée : l'action n'est jamais appelée.
    const res = await app.request("POST", ROUTE, {
<% if (it.hasSecurity) { %>      headers: writeHeaders,
<% } else { %>      headers: { "content-type": "application/json" },
<% } %>      body: JSON.stringify({ name: "" }),
    });
    expect(res.status).toBe(422);
  });

  it("la même Idempotency-Key rejoue la réponse mémorisée, sans doublon", async () => {
    const send = () =>
      app.request("POST", ROUTE, {
        headers: {
<% if (it.hasSecurity) { %>          ...writeHeaders,
<% } else { %>          "content-type": "application/json",
<% } %>          "idempotency-key": "test-rejeu",
        },
        body: JSON.stringify({ name: "rejoué" }),
      });
    const first = await send();
    const replay = await send();
    expect(first.status).toBe(201);
    expect(idOf(replay.json())).toBe(idOf(first.json()));
  });
<% if (it.hasSecurity) { %>
  it("une écriture sans jeton anti-CSRF est refusée (403)", async () => {
    const res = await app.request("POST", ROUTE, {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "sans jeton" }),
    });
    expect(res.status).toBe(403);
  });

  it("DELETE est réservé à ROLE_ADMIN : un visiteur anonyme est refusé", async () => {
    const created = await app.request("POST", ROUTE, {
      headers: writeHeaders,
      body: JSON.stringify({ name: "à garder" }),
    });
    const id = idOf(created.json());
    const res = await app.request("DELETE", `${ROUTE}/${id}`, {
      headers: writeHeaders,
    });
    expect([401, 403]).toContain(res.status);
  });
<% } else { %>
  it("DELETE retire l'item, qui n'est plus lisible", async () => {
    const created = await app.request("POST", ROUTE, {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "à supprimer" }),
    });
    const id = idOf(created.json());
    const removed = await app.request("DELETE", `${ROUTE}/${id}`);
    expect(removed.status).toBe(200);
    const read = await app.request("GET", `${ROUTE}/${id}`);
    expect(read.status).toBe(404);
  });
<% } %>});
