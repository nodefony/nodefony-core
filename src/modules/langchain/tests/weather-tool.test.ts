import { describe, it, expect } from "vitest";
import type { IMcpCaller, IMcpToolResult } from "nodefony";
import { createWeatherTool, weatherTool } from "../nodefony/mcp/mcp-tools";
import { offlineWeatherFetch } from "./helpers/offlineWeather";

const ANONYMOUS: IMcpCaller = { authenticated: false, scopes: [], roles: [] };

function textOf(result: IMcpToolResult): string {
  const first = result.content[0];
  return first?.type === "text" ? first.text : "";
}

/** Un `fetch` qui enregistre les URL appelées avant de passer au faux service. */
function recording(): { fetch: typeof fetch; urls: URL[] } {
  const urls: URL[] = [];
  return {
    urls,
    fetch: (input, init) => {
      urls.push(new URL(input instanceof Request ? input.url : input));
      return offlineWeatherFetch(input, init);
    },
  };
}

/**
 * L'outil `weather` face à un faux Open-Meteo : jamais de réseau ici. Ce qui
 * est éprouvé, c'est NOTRE code — les deux appels, la lecture de la réponse,
 * et que tout échec revienne à l'agent en texte, jamais en exception.
 */
describe("outil weather — Open-Meteo", () => {
  it("⭐ une ville connue : géocodage, puis relevé courant, source citée", async () => {
    const spy = recording();
    const tool = createWeatherTool({ fetch: spy.fetch });

    const result = await tool.handler({ city: " Lyon " }, ANONYMOUS);

    expect(result.isError).toBeFalsy();
    expect(JSON.parse(textOf(result))).toEqual({
      city: "Lyon",
      country: "France",
      temperature: 7,
      sky: "pluie faible",
      windKmh: 25,
      observedAt: "2026-12-01T15:45",
      source: "Open-Meteo (CC BY 4.0)",
    });
    // La ville est transmise nettoyée, puis la position trouvée sert au relevé.
    expect(spy.urls).toHaveLength(2);
    expect(spy.urls[0]?.searchParams.get("name")).toBe("Lyon");
    expect(spy.urls[1]?.searchParams.get("latitude")).toBe("45.75");
    expect(spy.urls[1]?.searchParams.get("longitude")).toBe("4.85");
  });

  it("une ville inconnue est un échec métier, sans appel météo", async () => {
    const spy = recording();
    const tool = createWeatherTool({ fetch: spy.fetch });

    const result = await tool.handler({ city: "Nullepart" }, ANONYMOUS);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Ville introuvable : « Nullepart »");
    expect(spy.urls).toHaveLength(1);
  });

  it("une ville vide est refusée sans appeler le service", async () => {
    const spy = recording();
    const tool = createWeatherTool({ fetch: spy.fetch });

    const result = await tool.handler({ city: "   " }, ANONYMOUS);

    expect(result.isError).toBe(true);
    expect(spy.urls).toHaveLength(0);
  });

  it("un service en panne (HTTP 503) revient à l'agent en texte", async () => {
    const tool = createWeatherTool({
      fetch: () => Promise.resolve(new Response("panne", { status: 503 })),
    });

    const result = await tool.handler({ city: "Lyon" }, ANONYMOUS);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe(
      "Météo indisponible : le service météo répond HTTP 503.",
    );
  });

  it("une réponse au format inattendu est un échec, pas une valeur inventée", async () => {
    const tool = createWeatherTool({
      fetch: () =>
        Promise.resolve(Response.json({ results: [{ name: "Lyon" }] })),
    });

    const result = await tool.handler({ city: "Lyon" }, ANONYMOUS);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("réponse de géocodage inattendue");
  });

  it("un service muet est abandonné au délai, et l'agent le sait", async () => {
    // Ce faux ne répond jamais : seul le signal d'annulation le libère.
    const silent: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("appel annulé")),
        );
      });
    const tool = createWeatherTool({ fetch: silent, timeoutMs: 20 });

    const result = await tool.handler({ city: "Lyon" }, ANONYMOUS);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe(
      "Météo indisponible : pas de réponse en 0.02 s.",
    );
  });

  it("l'annulation par l'agent interrompt l'appel en cours", async () => {
    let seen: AbortSignal | undefined;
    const silent: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        seen = init?.signal ?? undefined;
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("appel annulé")),
        );
      });
    const tool = createWeatherTool({ fetch: silent, timeoutMs: 60_000 });
    const agent = new AbortController();

    const pending = tool.handler({ city: "Lyon" }, ANONYMOUS, {
      signal: agent.signal,
      progress: () => undefined,
    });
    agent.abort();
    const result = await pending;

    expect(seen?.aborted).toBe(true);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Météo indisponible : service injoignable.");
  });

  it("l'outil de l'application sort vers le monde ouvert, en lecture seule", () => {
    expect(weatherTool.annotations).toMatchObject({
      readOnlyHint: true,
      openWorldHint: true,
    });
  });
});
