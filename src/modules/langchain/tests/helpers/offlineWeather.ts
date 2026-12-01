import { createWeatherTool } from "../../nodefony/mcp/mcp-tools";

/**
 * Un faux Open-Meteo : il répond comme le vrai, sans réseau. Lyon existe
 * (7 °C, pluie, 25 km/h) ; toute autre ville est inconnue.
 *
 * Les tests de l'agent prennent l'outil `weather` d'ICI, jamais celui de
 * l'application : un test qui joint le réseau devient instable, et sa valeur
 * change avec le temps qu'il fait.
 */
export const offlineWeatherFetch: typeof fetch = (input) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === "geocoding-api.open-meteo.com") {
    const known = url.searchParams.get("name")?.toLowerCase() === "lyon";
    return Promise.resolve(
      Response.json(
        known
          ? {
              results: [
                {
                  name: "Lyon",
                  country: "France",
                  latitude: 45.75,
                  longitude: 4.85,
                },
              ],
            }
          : {},
      ),
    );
  }
  if (url.hostname === "api.open-meteo.com") {
    return Promise.resolve(
      Response.json({
        current: {
          time: "2026-12-01T15:45",
          temperature_2m: 7,
          weather_code: 61,
          wind_speed_10m: 25,
        },
      }),
    );
  }
  return Promise.reject(new Error(`hôte inattendu : ${url.hostname}`));
};

/** L'outil `weather`, branché sur le faux service. */
export const offlineWeatherTool = createWeatherTool({
  fetch: offlineWeatherFetch,
});
