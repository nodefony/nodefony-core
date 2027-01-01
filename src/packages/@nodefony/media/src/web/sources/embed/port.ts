/**
 * Ce que la scène et la console se disent. Deux fenêtres de la même origine :
 * la console lit le port de la scène par la fenêtre elle-même (HTML,
 * « same origin-domain » : les objets se partagent), et la scène s'annonce
 * par `postMessage` quand son port est posé.
 */
import type {
  EmbedRefusal,
  IEmbedFault,
  IEmbedMedia,
  IEmbedPlayer,
  IEmbedStatus,
} from "./types";

/** Le nom du port sur la fenêtre de la scène, et la clé de son annonce. */
export const STAGE_PORT = "nodefonyEmbedStage";
/** Le paramètre d'adresse qui porte la demande. */
export const STAGE_PARAM = "embed";

/** La demande, écrite dans l'adresse de la scène. */
export interface IStageRequest {
  /** Tiré au sort par la console : la scène le lui renvoie, et le pose en poignée de capture. */
  readonly token: string;
  readonly provider: string;
  readonly media: IEmbedMedia;
}

export type StageEvent =
  | { readonly type: "captured" }
  | {
      readonly type: "refused";
      readonly why: Extract<EmbedRefusal, "declined" | "surface" | "browser">;
      readonly message: string;
    }
  | { readonly type: "status" }
  | { readonly type: "fault" }
  /** La page de la scène s'en va. */
  | { readonly type: "leaving" };

export interface IStagePort {
  readonly token: string;
  /** Le flux de la capture ; `null` : pas encore accordée. */
  readonly stream: MediaStream | null;
  readonly status: IEmbedStatus;
  readonly fault: IEmbedFault | null;
  readonly controls: Pick<IEmbedPlayer, "play" | "pause" | "seek" | "load">;
  /** Rend de quoi cesser. */
  readonly listen: (run: (event: StageEvent) => void) => () => void;
}

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null;

/** La demande lue d'une adresse ; `null` : il n'y en a pas, ou elle est fausse. */
export function readRequest(search: string): IStageRequest | null {
  const raw = new URLSearchParams(search).get(STAGE_PARAM);
  if (raw === null) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(v) || !isRecord(v.media)) return null;
  const { token, provider, media } = v;
  const { id, startS } = media;
  if (
    typeof token !== "string" ||
    typeof provider !== "string" ||
    typeof id !== "string" ||
    !(
      startS === null ||
      (typeof startS === "number" && Number.isFinite(startS))
    )
  )
    return null;
  return { token, provider, media: { id, startS } };
}

/** L'adresse de la scène pour cette demande ; ce que `stageUrl` porte déjà reste. */
export function stageAddress(
  stageUrl: string,
  base: string,
  request: IStageRequest,
): string {
  const url = new URL(stageUrl, base);
  url.searchParams.set(STAGE_PARAM, JSON.stringify(request));
  return url.href;
}

/** Le port de la scène, lu sur sa fenêtre ; `null` : pas (encore) là, ou pas le bon. */
export function portOf(stage: Window, token: string): IStagePort | null {
  let port: unknown;
  try {
    port = Reflect.get(stage, STAGE_PORT);
  } catch {
    // La fenêtre est partie ailleurs (autre origine) : plus rien à lire.
    return null;
  }
  return isRecord(port) && port.token === token && isPort(port) ? port : null;
}
const isPort = (
  v: Readonly<Record<string, unknown>>,
): v is IStagePort & Readonly<Record<string, unknown>> =>
  typeof v.listen === "function" && isRecord(v.controls) && isRecord(v.status);
