/** Les fournisseurs de modèle que l'agent sait servir. */
export type ModelProvider = "ollama" | "claude-code";

/** Un modèle proposé dans le sélecteur de la page. */
export interface IModelChoice {
  /** Identifiant stable : `<fournisseur>:<nom>` — `claude-code:haiku`. */
  id: string;
  provider: ModelProvider;
  /** Le nom tel que le fournisseur l'attend (`llama3.2:latest`, `haiku`). */
  name: string;
  /** Ce que la page affiche. */
  label: string;
}

/** Le catalogue rendu à la page : les modèles permis, et celui par défaut. */
export interface IModelCatalog {
  models: IModelChoice[];
  current: string;
}

/** Une fonction `fetch` — injectée en test, celle du runtime sinon. */
export type FetchLike = (
  url: string,
  init?: { method?: string; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** Délai pour joindre Ollama : la page attend ce catalogue pour s'afficher. */
const OLLAMA_TIMEOUT_MS = 2000;

/** Une valeur reçue est-elle un objet (et non un tableau) ? */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Découpe un identifiant de modèle : le fournisseur avant le PREMIER `:`, le
 * nom après — un nom Ollama porte lui-même un `:` (`llama3.2:latest`).
 *
 * @returns le fournisseur et le nom, ou `null` si l'identifiant est mal formé
 */
export function parseModelId(
  id: string,
): { provider: ModelProvider; name: string } | null {
  const at = id.indexOf(":");
  if (at <= 0 || at === id.length - 1) return null;
  const provider = id.slice(0, at);
  const name = id.slice(at + 1);
  return provider === "ollama" || provider === "claude-code"
    ? { provider, name }
    : null;
}

/** Les modèles Claude Code permis par la configuration. */
export function claudeChoices(names: readonly string[]): IModelChoice[] {
  return names.map((name) => ({
    id: `claude-code:${name}`,
    provider: "claude-code",
    name,
    label: `Claude Code · ${name}`,
  }));
}

/**
 * Les modèles Ollama INSTALLÉS qui savent appeler des outils.
 *
 * La capacité se CONSTATE, elle ne se déduit pas d'un nom : Ollama déclare
 * celles de chaque modèle (`/api/show` → `capabilities`). Un modèle sans
 * `tools` (`moondream`, modèle de vision) n'est pas proposé — l'agent échouerait
 * au premier appel d'outil. Ollama absent ou muet : aucun modèle, jamais une
 * erreur — la page propose alors Claude Code seul.
 *
 * @param baseUrl - où joindre Ollama
 * @param fetchImpl - `fetch` (injecté en test)
 */
export async function discoverOllamaChoices(
  baseUrl: string,
  fetchImpl: FetchLike,
): Promise<IModelChoice[]> {
  const signal = AbortSignal.timeout(OLLAMA_TIMEOUT_MS);
  try {
    const tags = await fetchImpl(`${baseUrl}/api/tags`, { signal });
    if (!tags.ok) return [];
    const body = await tags.json();
    const listed =
      isRecord(body) && Array.isArray(body.models) ? body.models : [];
    const names = listed
      .filter(isRecord)
      .map((model) => model.name)
      .filter((name): name is string => typeof name === "string");
    const capable = await Promise.all(
      names.map(async (name) => {
        const shown = await fetchImpl(`${baseUrl}/api/show`, {
          method: "POST",
          body: JSON.stringify({ model: name }),
          signal,
        });
        if (!shown.ok) return null;
        const info = await shown.json();
        const capabilities =
          isRecord(info) && Array.isArray(info.capabilities)
            ? info.capabilities
            : [];
        return capabilities.includes("tools") ? name : null;
      }),
    );
    return capable
      .filter((name): name is string => name !== null)
      .sort()
      .map((name) => ({
        id: `ollama:${name}`,
        provider: "ollama",
        name,
        label: `Ollama · ${name}`,
      }));
  } catch {
    return [];
  }
}
