import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** Gabarits de test : `showcase` reprend la page d'accueil de l'application de dev. */
export const FIXTURE_NOTIFICATIONS = join(here, "notifications");

function packageVersion(): string {
  const pkg: unknown = JSON.parse(
    readFileSync(join(here, "..", "..", "package.json"), "utf8"),
  );
  const version: unknown =
    typeof pkg === "object" && pkg !== null ? Reflect.get(pkg, "version") : "";
  return typeof version === "string" ? version : "";
}

/**
 * Valeurs du gabarit `showcase` — le texte de `nodefony/views/index.eta`, sans
 * liens ni images : un courriel publicitaire du volume d'une vraie lettre
 * d'information, pour éprouver la mise en page et les normes à cette taille.
 */
export const SHOWCASE_DATA = {
  version: packageVersion(),
  installCommand: "npm create nodefony mon-app",
  badges: [
    "Agentic ready",
    "Node.js ≥ 24",
    "TypeScript strict",
    "ESM only",
    "Licence Apache 2.0",
  ],
  features: [
    {
      title: "Temps réel natif",
      text: "Le WebSocket n'est pas un ajout : même pipeline, même table de routes, même sécurité que le HTTP. Hub temps réel, diffusion en cluster par Redis.",
    },
    {
      title: "Sécurité par conception",
      text: "Pare-feu applicatif par zones, Zero Trust, CSRF par Fetch Metadata, conformité OWASP et RFC, sessions hybrides, WebAuthn.",
    },
    {
      title: "Injection de dépendances et modules",
      text: "Injection par décorateurs TypeScript, modules autonomes, configuration validée au démarrage : une clé mal orthographiée ne passe pas.",
    },
    {
      title: "Persistance portable",
      text: "ORM multi-dialecte : Drizzle par défaut (SQLite, PostgreSQL, MySQL), Mongoose pour le documentaire. Entités par décorateurs, migrations.",
    },
    {
      title: "Frontends Vite",
      text: "Le framework pilote Vite : serveurs à rechargement à chaud en développement, bundles en production. React, Vue, Angular, Svelte, plusieurs par application.",
    },
    {
      title: "Socle isomorphe",
      text: "Le même paquet s'importe côté serveur et côté navigateur : client temps réel, règles d'autorisation et types écrits une fois.",
    },
  ],
  agentic: [
    {
      title: "Skills livrées par npm",
      text: "Chaque paquet embarque ses skills d'agent et nodefony ai:sync les installe dans l'application : l'agent connaît les conventions du framework dès la première demande.",
    },
    {
      title: "Carte de visite lisible par une machine",
      text: "L'application se présente elle-même : routes montées, services, config effective, générateurs disponibles, par la ligne de commande (nodefony card).",
    },
    {
      title: "Introspection et graphe symbolique",
      text: "nodefony inspect et le graphe des symboles répondent sans ouvrir les sources : qui étend quoi, quelles routes existent, d'où vient chaque valeur de config.",
    },
    {
      title: "Couche IA en approche",
      text: "Agents métier dans l'application : orchestration de modèles, RAG, mémoire, garde-fous, les capacités à venir de @nodefony/ai.",
    },
  ],
  demos: [
    { name: "React 19", accent: "#61dafb", text: "Module front React" },
    { name: "Vue 3", accent: "#4fc08d", text: "Module front Vue 3" },
    { name: "Angular", accent: "#dd0031", text: "Module front Angular" },
    {
      name: "Svelte 5",
      accent: "#ff3e00",
      text: "Module front Svelte 5, runes",
    },
  ],
  stack: ["Node.js", "TypeScript", "Vite", "Rolldown", "Eta"],
};
