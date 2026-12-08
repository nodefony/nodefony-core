import { extname } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { IMMUTABLE_ASSETS_FILE, type IImmutableAssetsList } from "nodefony";

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/**
 * Extensions qui gagnent à être compressées. Images, polices `woff2` et médias
 * sont déjà compressés : une variante n'y gagnerait rien.
 */
const COMPRESSIBLE = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".css",
  ".html",
  ".svg",
  ".json",
  ".wasm",
  ".txt",
  ".xml",
]);

/** En deçà, l'en-tête `Content-Encoding` coûte plus qu'il ne rapporte. */
const MIN_BYTES = 1024;

/** Une variante n'est gardée que si elle pèse au plus 90 % du fichier. */
const MIN_GAIN = 0.9;

/** Ce que le plugin lit d'une sortie du bundler (rolldown 1.4). */
interface IOutputItem {
  type: "chunk" | "asset";
  fileName: string;
  /** Posé par rolldown ≥ 1.4 : le nom porte une empreinte du contenu. */
  immutable?: boolean;
  code?: string;
  source?: string | Uint8Array;
}

/** Ce que le plugin utilise du contexte de `generateBundle`. */
interface IEmitContext {
  emitFile(file: {
    type: "asset";
    fileName: string;
    source: string | Uint8Array;
  }): string;
}

/** Options de {@link nodefonyAssetsPlugin}. */
export interface INodefonyAssetsPluginOptions {
  /** Écrire `<fichier>.br` et `<fichier>.gz` à côté des fichiers compressibles. */
  precompress: boolean;
}

/** Plugin de sortie, au format rolldown (`build.rolldownOptions.plugins`). */
export interface INodefonyAssetsPlugin {
  name: string;
  generateBundle: {
    order: "post";
    handler(
      this: IEmitContext,
      options: unknown,
      bundle: Record<string, IOutputItem>,
    ): Promise<void>;
  };
}

/** Octets d'une sortie, ou `null` si elle n'est pas à compresser. */
function compressibleBytes(item: IOutputItem): Uint8Array | null {
  if (!COMPRESSIBLE.has(extname(item.fileName).toLowerCase())) return null;
  const content = item.type === "chunk" ? item.code : item.source;
  if (content === undefined) return null;
  const bytes =
    typeof content === "string" ? new TextEncoder().encode(content) : content;
  return bytes.byteLength >= MIN_BYTES ? bytes : null;
}

/** Émet la variante si elle pèse au plus `limit` octets. */
async function emitIfSmaller(
  ctx: IEmitContext,
  fileName: string,
  pending: Promise<Uint8Array>,
  limit: number,
): Promise<void> {
  const out = await pending;
  if (out.byteLength <= limit)
    ctx.emitFile({ type: "asset", fileName, source: out });
}

/**
 * Plugin de build du front : écrit la liste des fichiers à empreinte
 * ({@link IMMUTABLE_ASSETS_FILE}, lue par le serveur statique qui leur pose
 * `immutable`) et, si demandé, leurs variantes précompressées.
 *
 * L'empreinte n'est jamais devinée au nom ni au dossier `assets/` : c'est le
 * drapeau `immutable` que rolldown pose sur chaque sortie dont le nom dérive
 * du contenu. Tourne en `order: "post"` pour lire le contenu FINAL (après les
 * plugins de Vite qui réécrivent le HTML ou le manifeste).
 *
 * @param options - `precompress` : écrire les variantes `.br`/`.gz`
 * @returns le plugin, à placer dans `build.rolldownOptions.plugins`
 */
export function nodefonyAssetsPlugin(
  options: INodefonyAssetsPluginOptions,
): INodefonyAssetsPlugin {
  return {
    name: "nodefony:assets",
    generateBundle: {
      order: "post",
      async handler(_outputOptions, bundle) {
        const items = Object.values(bundle);
        const list: IImmutableAssetsList = {
          version: 1,
          files: items
            .filter((item) => item.immutable === true)
            .map((item) => item.fileName)
            .sort(),
        };
        this.emitFile({
          type: "asset",
          fileName: IMMUTABLE_ASSETS_FILE,
          source: JSON.stringify(list),
        });
        if (!options.precompress) return;
        // Le pool de zlib (threads de libuv) fait le travail : rien ne bloque.
        const work: Promise<void>[] = [];
        for (const item of items) {
          const bytes = compressibleBytes(item);
          if (bytes === null) continue;
          const limit = bytes.byteLength * MIN_GAIN;
          work.push(
            emitIfSmaller(
              this,
              `${item.fileName}.br`,
              brotliAsync(bytes, {
                params: {
                  [constants.BROTLI_PARAM_QUALITY]:
                    constants.BROTLI_MAX_QUALITY,
                  [constants.BROTLI_PARAM_SIZE_HINT]: bytes.byteLength,
                },
              }),
              limit,
            ),
            emitIfSmaller(
              this,
              `${item.fileName}.gz`,
              gzipAsync(bytes, { level: constants.Z_BEST_COMPRESSION }),
              limit,
            ),
          );
        }
        await Promise.all(work);
      },
    },
  };
}
