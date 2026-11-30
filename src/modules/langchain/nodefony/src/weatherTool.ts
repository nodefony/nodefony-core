import type { IMcpTool } from "nodefony";
import { mcpText } from "@nodefony/ai";

/** Un relevé météo — inventé : la démonstration porte sur le MÉCANISME. */
interface IWeatherReading {
  temperature: number;
  sky: string;
  windKmh: number;
}

/**
 * Relevés de démonstration, par ville en minuscules.
 *
 * Écrits d'avance pour que la démo tourne sans réseau ni clé, et qu'un test
 * puisse affirmer une valeur exacte : le sujet est l'agent qui appelle un outil
 * de l'application, pas la météo réelle.
 */
const READINGS = new Map<string, IWeatherReading>([
  ["lyon", { temperature: 7, sky: "pluie", windKmh: 25 }],
  ["brest", { temperature: 11, sky: "averses", windKmh: 48 }],
  ["marseille", { temperature: 16, sky: "soleil", windKmh: 30 }],
  ["paris", { temperature: 9, sky: "nuageux", windKmh: 18 }],
]);

/**
 * L'outil `weather` — un outil MCP ordinaire de l'application.
 *
 * Déclaré par `getMcpTools()` du module, il a DEUX consommateurs sans une
 * ligne de plus : l'agent LangChain hébergé ici (en process), et tout agent
 * extérieur qui passe par la porte MCP de l'application (en HTTP). C'est la
 * thèse de la démonstration : l'outil appartient à l'application, pas à l'agent.
 *
 * Lecture pure, aucun monde extérieur : il le dit par ses annotations, sinon un
 * client le tiendrait pour une écriture destructive.
 *
 * ⚠️ **La description est en anglais, comme le nom — c'est mesuré, pas un
 * goût.** Avec un nom anglais et une description française, `llama3.2` ne
 * déclenchait jamais l'outil : il écrivait en texte un faux appel dont le
 * « nom » était la description (2 essais sur 2). Nom et description dans la
 * même langue : l'outil est appelé à chaque essai, et le modèle répond en
 * français comme le demande sa consigne. Le modèle lit cette description, pas
 * l'humain — la règle des identifiants anglais s'y applique.
 */
export const weatherTool: IMcpTool = {
  name: "weather",
  description:
    "Returns the CURRENT weather of a city (temperature in °C, sky, wind). " +
    "Use it whenever someone asks what the weather is like somewhere.",
  inputSchema: {
    type: "object",
    properties: {
      city: {
        type: "string",
        description: "City name, as the user gave it",
      },
    },
    required: ["city"],
    additionalProperties: false,
  },
  annotations: {
    title: "Météo d'une ville",
    readOnlyHint: true,
    openWorldHint: false,
  },
  handler: (args) => {
    const city = typeof args.city === "string" ? args.city.trim() : "";
    if (city === "") {
      return mcpText("Indique une ville (argument « city »).", true);
    }
    const reading = READINGS.get(city.toLowerCase());
    return reading
      ? mcpText({ city, ...reading })
      : mcpText(
          `Aucun relevé pour « ${city} ». Villes connues : ${[...READINGS.keys()].join(", ")}.`,
          true,
        );
  },
};
