import { <% if (it.hasSecurity) { %>randomBytes, <% } %>randomUUID } from "node:crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHttpHarness } from "@nodefony/framework/testing";
import type { IHttpHarness } from "@nodefony/framework/testing";
<% if (it.hasSecurity) { %>import type { UserService } from "@nodefony/user";
import {
  E2E_ADMIN_PASSWORD,
  E2E_USER_IDENTIFIER,
  E2E_USER_PASSWORD,
} from "nodefony/testing";
<% } %>
const ROUTE = "<%= it.route %>";

/** En-têtes d'un corps JSON. */
const JSON_HEADERS = { "content-type": "application/json" };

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
 * controller est en mémoire, comme les comptes et les sessions du test). Le
 * jour où il lit un repository, retirer l'option — le harnais ouvre alors les
 * connexions de l'application.
<% if (it.hasSecurity) { %> *
 * Le moteur est celui de la PRODUCTION (le lanceur de tests pose
 * `NODE_ENV=test`) : l'espace `/api` exige une session, et chaque écriture
 * le jeton anti-CSRF. Le test s'authentifie donc comme un client — **un test
 * qui pousse à ouvrir une exception dans le pare-feu est pire qu'un test
 * absent**. Trois identités : l'administrateur (semé au démarrage), un compte
 * SANS `ROLE_ADMIN` (le seul qui prouve que la garde de rôle mord), et
 * l'anonyme.
<% } %> *
 * UN harnais par fichier, partagé entre les cas : le noyau est un singleton du
 * process.
 */
describe("<%= it.nameClass %> — HTTP", () => {
  let app: IHttpHarness;
<% if (it.hasSecurity) { %>  /** L'administrateur : session et jeton anti-CSRF. */
  let admin: Record<string, string>;
  /** Un compte connecté SANS `ROLE_ADMIN`. */
  let member: Record<string, string>;
  /** Un anonyme qui porte le jeton anti-CSRF, sans session. */
  let anonymous: Record<string, string>;
<% } %>
  beforeAll(async () => {
<% if (it.hasSecurity) { %>    app = await createHttpHarness({
      externalServices: false,
      // Le décor d'un démarrage de production, rendu par `close()`.
      env: {
        // Sans mot de passe explicite, la production ne sème aucun compte.
        NF_ADMIN_PASSWORD: E2E_ADMIN_PASSWORD,
        // `env.ts` l'exige en production — un clone (la CI) n'a pas de `.env`.
        NF_CSRF_SECRET: randomBytes(32).toString("base64"),
        // La production refuse un mot de passe reçu en clair ; la socket du
        // harnais n'a pas de TLS. Choix de DÉCOR, écrit ici et nulle part ailleurs.
        NF__SECURITY__ALLOWINSECURECREDENTIALS: "true",
      },
    });
    const users = app.kernel.get<UserService>("users");
    if (users === null) {
      throw new Error("aucun service « users » : l'annuaire des comptes n'est pas posé");
    }
    await users.createUser({
      identifier: E2E_USER_IDENTIFIER,
      plainPassword: E2E_USER_PASSWORD,
      roles: ["ROLE_USER"],
    });
    admin = {
      ...JSON_HEADERS,
      ...(await app.signIn("admin", E2E_ADMIN_PASSWORD)),
    };
    member = {
      ...JSON_HEADERS,
      ...(await app.signIn(E2E_USER_IDENTIFIER, E2E_USER_PASSWORD)),
    };
    anonymous = { ...JSON_HEADERS, ...(await app.csrfHeaders()) };
<% } else { %>    app = await createHttpHarness({ externalServices: false });
<% } %>  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  /** Une création : chaque POST porte SA clé d'idempotence, que la route exige. */
  const create = (name: string, headers = <%= it.hasSecurity ? "admin" : "JSON_HEADERS" %>) =>
    app.request("POST", ROUTE, {
      headers: { ...headers, "idempotency-key": randomUUID() },
      body: JSON.stringify({ name }),
    });

  it("crée un item (201) puis le relit par son identifiant", async () => {
    const created = await create("premier");
    expect(created.status).toBe(201);
    const id = idOf(created.json());

    const read = await app.request("GET", `${ROUTE}/${id}`<% if (it.hasSecurity) { %>, {
      headers: admin,
    }<% } %>);
    expect(read.status).toBe(200);
    expect(read.json()).toMatchObject({ id, name: "premier" });
  });

  it("un identifiant inconnu rend 404", async () => {
    const res = await app.request("GET", `${ROUTE}/inconnu`<% if (it.hasSecurity) { %>, {
      headers: admin,
    }<% } %>);
    expect(res.status).toBe(404);
  });

  it("une entrée invalide rend 422 AVANT l'action", async () => {
    // Le schéma Zod de la route juge l'entrée : l'action n'est jamais appelée.
    const res = await create("");
    expect(res.status).toBe(422);
  });

  it("une création sans Idempotency-Key est refusée (400)", async () => {
    const res = await app.request("POST", ROUTE, {
      headers: <%= it.hasSecurity ? "admin" : "JSON_HEADERS" %>,
      body: JSON.stringify({ name: "sans clé" }),
    });
    expect(res.status).toBe(400);
  });

  it("la même Idempotency-Key rejoue la réponse mémorisée, sans doublon", async () => {
    const send = () =>
      app.request("POST", ROUTE, {
        headers: {
          ...<%= it.hasSecurity ? "admin" : "JSON_HEADERS" %>,
          "idempotency-key": "test-rejeu",
        },
        body: JSON.stringify({ name: "rejoué" }),
      });
    const first = await send();
    const replay = await send();
    expect(first.status).toBe(201);
    expect(idOf(replay.json())).toBe(idOf(first.json()));
  });
<% if (it.hasSecurity) { %>
  it("une écriture sans jeton anti-CSRF est refusée (403), session ouverte", async () => {
    const res = await create("sans jeton", {
      ...JSON_HEADERS,
      cookie: admin.cookie ?? "",
    });
    expect(res.status).toBe(403);
  });

  it("l'anonyme est refusé (401), jeton anti-CSRF en main", async () => {
    const res = await app.request("GET", ROUTE, { headers: anonymous });
    expect(res.status).toBe(401);
  });

  it("DELETE est réservé à ROLE_ADMIN : un compte sans le rôle reçoit 403, l'item survit", async () => {
    const id = idOf((await create("à garder")).json());
    const refused = await app.request("DELETE", `${ROUTE}/${id}`, {
      headers: member,
    });
    expect(refused.status).toBe(403);
    const read = await app.request("GET", `${ROUTE}/${id}`, {
      headers: admin,
    });
    expect(read.status).toBe(200);
  });

  it("l'administrateur supprime, et l'item n'est plus lisible", async () => {
    const id = idOf((await create("à supprimer")).json());
    const removed = await app.request("DELETE", `${ROUTE}/${id}`, {
      headers: admin,
    });
    expect(removed.status).toBe(200);
    const read = await app.request("GET", `${ROUTE}/${id}`, {
      headers: admin,
    });
    expect(read.status).toBe(404);
  });
<% } else { %>
  it("DELETE retire l'item, qui n'est plus lisible", async () => {
    const id = idOf((await create("à supprimer")).json());
    const removed = await app.request("DELETE", `${ROUTE}/${id}`);
    expect(removed.status).toBe(200);
    const read = await app.request("GET", `${ROUTE}/${id}`);
    expect(read.status).toBe(404);
  });
<% } %>});
