import { MediaRuntimeError } from "./errors";

/** D'où vient un module WebAssembly : adresse, réponse, octets, ou module déjà compilé. */
export type WasmSource =
  URL | string | Response | BufferSource | WebAssembly.Module;

/** Le plus petit module valide : l'en-tête seul. */
const EMPTY_MODULE = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);

/** Demande au moteur lui-même : le type de l'erreur varie d'un navigateur à l'autre. */
function compilationAllowed(): boolean {
  try {
    return new WebAssembly.Module(EMPTY_MODULE) instanceof WebAssembly.Module;
  } catch {
    return false;
  }
}

/**
 * Lit une URL `data:` sans passer par le réseau : un bundler y recopie les
 * petits fichiers, et `connect-src 'self'` refuse de les charger.
 */
function decodeDataUrl(url: string): Uint8Array<ArrayBuffer> {
  const comma = url.indexOf(",");
  const payload = decodeURIComponent(url.slice(comma + 1));
  const binary = url.slice(0, comma).endsWith(";base64")
    ? atob(payload)
    : payload;
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function compileResponse(
  response: Response,
): Promise<WebAssembly.Module> {
  if (!response.ok)
    throw new MediaRuntimeError(
      "unreachable",
      `WebAssembly introuvable : ${response.url} répond ${response.status}`,
    );
  // La compilation au fil de l'eau exige ce type EXACT, sans paramètre.
  const type = response.headers.get("content-type")?.trim().toLowerCase();
  return type === "application/wasm"
    ? WebAssembly.compileStreaming(response)
    : WebAssembly.compile(await response.arrayBuffer());
}

/**
 * Compile un module WebAssembly, dans la page ou dans un Worker.
 *
 * Le module rendu se transmet tel quel à un Worker (`postMessage`) ou à un
 * AudioWorklet (`processorOptions`), où aucun chargement n'est possible.
 *
 * @param source - adresse, réponse, octets, ou module déjà compilé (rendu tel quel)
 * @param options - `signal` abandonne le chargement
 * @returns le module compilé
 * @throws MediaRuntimeError `unreachable`, `wasm-blocked` ou `wasm-invalid`
 * @experimental
 */
export async function compileWasm(
  source: WasmSource,
  options: { readonly signal?: AbortSignal } = {},
): Promise<WebAssembly.Module> {
  if (source instanceof WebAssembly.Module) return source;
  try {
    if (source instanceof Response) return await compileResponse(source);
    if (typeof source !== "string" && !(source instanceof URL))
      return await WebAssembly.compile(source);
    const url = String(source);
    if (url.startsWith("data:"))
      return await WebAssembly.compile(decodeDataUrl(url));
    return await compileResponse(await fetch(url, options));
  } catch (cause) {
    if (cause instanceof MediaRuntimeError) throw cause;
    if (options.signal?.aborted) throw cause;
    if (!compilationAllowed())
      throw new MediaRuntimeError(
        "wasm-blocked",
        "WebAssembly refusé par la politique de contenu (CSP). Dans nodefony.config.ts : " +
          'use("@nodefony/media", { wasm: true })',
        { cause },
      );
    if (cause instanceof WebAssembly.CompileError)
      throw new MediaRuntimeError(
        "wasm-invalid",
        `Module WebAssembly invalide : ${cause.message}`,
        { cause },
      );
    throw new MediaRuntimeError(
      "unreachable",
      "WebAssembly injoignable : réseau coupé, ou adresse refusée par connect-src",
      { cause },
    );
  }
}
