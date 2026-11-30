import { describe, it, expect, afterEach } from "vitest";
import { getRealtimeHub } from "@nodefony/realtime";
import { createRealtimeHarness } from "@nodefony/realtime/testing";
import LangchainController from "../nodefony/controllers/LangchainController";

/** Lit un champ d'une valeur reçue du réseau, sans présumer de sa forme. */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value
    ? Reflect.get(value, key)
    : undefined;
}

/**
 * Tests de la socket de LangchainController, sans serveur ni navigateur.
 *
 * `createRealtimeHarness` monte le controller sur une fausse connexion et
 * parle son protocole : il envoie les frames JSON-RPC qu'un client enverrait
 * et rend celles qui sortent. Tout le décor (faux contexte HTTP, remise à zéro
 * du hub, pose d'une identité) vit dans `@nodefony/realtime/testing` — il n'y a
 * rien à recopier ici.
 *
 * Pour éprouver un canal ou une action PROTÉGÉS (`{ roles }`), passer au
 * harnais l'identité ET le verrou de frame, tous deux fournis par
 * `@nodefony/security/testing` — le verrou est celui du pare-feu, jamais une
 * copie :
 *
 * ```ts
 * const h = createRealtimeHarness((ctx) => new LangchainController(ctx), {
 *   identity: createTestIdentity({ roles: ["ROLE_USER"] }),
 *   frameAuthorizer: createTestFrameAuthorizer(getRealtimeHub()),
 * });
 * ```
 *
 * Sans verrou, une politique déclarée n'est appliquée par personne — c'est
 * aussi vrai au runtime : c'est `@nodefony/security` qui la fait respecter.
 * Un verrou écrit à la main qui ne regarde que « connecté ou non » laisse
 * passer un canal mal protégé : le test reste vert, et ne prouve rien.
 */
describe("LangchainController — socket", () => {
  afterEach(() => getRealtimeHub().clear());

  it("annonce ses canaux et ses actions au client qui se connecte", async () => {
    const h = createRealtimeHarness((ctx) => new LangchainController(ctx));
    const welcome = await h.connect();
    // Lus d’abord, comparés ensuite : la ligne ne dépend plus de la longueur
    // du nom du canal, et le formateur la laisse telle quelle.
    const channels = field(welcome.params, "channels");
    const methods = field(welcome.params, "methods");
    expect(channels).toContain("langchain:events");
    expect(methods).toContain("langchain:ping");
    h.dispose();
  });

  it("répond à l'action langchain:ping", async () => {
    const h = createRealtimeHarness((ctx) => new LangchainController(ctx));
    await h.connect();
    const pong = await h.call<{ pong: boolean }>("langchain:ping");
    expect(pong.pong).toBe(true);
    h.dispose();
  });

  it("accepte l'abonnement au canal libre, et le libère à la fermeture", async () => {
    const h = createRealtimeHarness((ctx) => new LangchainController(ctx));
    await h.connect();
    await h.subscribe("langchain:events");
    expect(h.denials()).toHaveLength(0);
    h.close(); // le fournisseur du canal est disposé — plus rien ne diffuse
    h.dispose();
  });

  it("ce qu'une connexion envoie ressort sur le canal (et rien d'autre)", async () => {
    const h = createRealtimeHarness((ctx) => new LangchainController(ctx));
    await h.connect();
    await h.subscribe("langchain:events");
    await h.notify("langchain:say", { text: "bonjour" });
    // La lecture est sortie de l'assertion À DESSEIN : sa longueur dépend du
    // nom du canal, donc la forme que le formateur impose en dépendrait aussi.
    // Un gabarit ne peut pas être conforme pour les noms courts SEULEMENT.
    const recus = h.messages("langchain:events");
    expect(recus).toMatchObject([{ text: "bonjour" }]);
    h.dispose();
  });

  it("un canal qui n'existe pas est REFUSÉ, jamais ignoré en silence", async () => {
    // Un abonnement sans réponse est indiscernable d'un canal calme : on
    // chercherait le bug côté producteur alors qu'il est dans le NOM.
    const h = createRealtimeHarness((ctx) => new LangchainController(ctx));
    await h.connect();
    await h.subscribe("langchain:canal-inexistant");
    expect(h.denials()).toMatchObject([{ reason: "unknown" }]);
    h.dispose();
  });
});
