/**
 * La lecture des enregistrements, en service Nodefony : plusieurs
 * bibliothèques nommées, chacune sur un `createHlsAssistant` (`server/`).
 *
 * L'application garde où sont les fichiers (`open`), leur éventuelle version
 * ré-encodée (`reencode`) et les droits.
 */
import { Service, injectable, parseModuleConfig } from "nodefony";
import type { Module } from "nodefony";
import { createHlsAssistant } from "@nodefony/media/server";
import type {
  HlsQuery,
  IHlsAssistant,
  IHlsAssistantOptions,
  IHlsReply,
} from "@nodefony/media/server";
import { mediaRecordingsConfigSchema } from "./config";
import type { IMediaRecordingsConfig } from "./config";
import type { IMediaRecordings } from "./IMediaRecordings";
import { claimName, refusal } from "./refusal";

/**
 * Le service des enregistrements, injectable : voir {@link IMediaRecordings}.
 * Déclarer ses bibliothèques au démarrage (`register`), puis répondre depuis un
 * contrôleur (`respond`).
 */
@injectable()
export class MediaRecordingsService
  extends Service
  implements IMediaRecordings
{
  /** Le module d'accueil : sa clé `recordings` configure le service. */
  readonly module: Module;
  readonly #libraries = new Map<string, IHlsAssistant>();
  #config: IMediaRecordingsConfig | null = null;

  constructor(module: Module) {
    super(
      "mediaRecordings",
      module.container ?? undefined,
      module.notificationsCenter,
    );
    this.module = module;
  }

  /** À l'arrêt de l'application, aucune relecture ne reste ouverte. */
  init(): Promise<this> {
    this.module.hookKernel("onTerminate", () => {
      for (const assistant of this.#libraries.values()) assistant.forget();
    });
    return Promise.resolve(this);
  }

  register(library: string, options: IHlsAssistantOptions): void {
    claimName(this.#libraries, library);
    // Lue ici, et non au constructeur : le module a fini de la composer.
    const config = (this.#config ??= parseModuleConfig(
      mediaRecordingsConfigSchema,
      this.module.options["recordings"] ?? {},
      "@nodefony/media (recordings)",
    ));
    this.#libraries.set(
      library,
      createHlsAssistant({
        segmentMs: options.segmentMs ?? config.segmentMs,
        firstSegmentMs: options.firstSegmentMs ?? config.firstSegmentMs,
        keep: options.keep ?? config.keep,
        prefetch: options.prefetch ?? config.prefetch,
        open: (id) => options.open(id),
        ...(options.reencode === undefined
          ? {}
          : {
              reencode: async (id, vod) =>
                (await options.reencode?.(id, vod)) ?? null,
            }),
        onError: (id, error) => {
          this.log(
            `enregistrement ${library}/${id} illisible : ${String(error)}`,
            "ERROR",
          );
          options.onError?.(id, error);
        },
      }),
    );
  }

  async respond(
    library: string,
    id: string,
    file: string,
    query: HlsQuery = {},
    range?: string,
  ): Promise<IHlsReply> {
    const assistant = this.#libraries.get(library);
    return assistant === undefined
      ? refusal(404, "bibliothèque inconnue")
      : assistant.respond(id, file, query, range);
  }

  forget(library: string, id?: string): void {
    this.#libraries.get(library)?.forget(id);
  }
}
