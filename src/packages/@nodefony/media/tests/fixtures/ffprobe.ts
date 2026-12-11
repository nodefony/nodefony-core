/**
 * La référence des lecteurs de conteneurs : ce que ffprobe lit du même
 * fichier, paquet par paquet (`-show_packets -show_data_hash sha256`).
 */
import { execFileSync, spawnSync } from "node:child_process";

const has = (tool: string): boolean =>
  spawnSync(tool, ["-version"], { stdio: "ignore" }).status === 0;

/** ffmpeg ET ffprobe sont-ils là ? Sans eux, les comparaisons sont sautées — et c'est dit. */
export const FFMPEG = has("ffmpeg") && has("ffprobe");

export interface IProbePacket {
  readonly stream: number;
  readonly dts: number | null;
  readonly pts: number | null;
  readonly duration: number;
  readonly size: number;
  readonly key: boolean;
  readonly sha256: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

const integer = (v: unknown): number | null =>
  typeof v === "number" ? v : typeof v === "string" ? Number(v) : null;

/** Sortie JSON de ffprobe pour ces sections. */
export function ffprobe(file: string, args: readonly string[]): unknown {
  const out = execFileSync(
    "ffprobe",
    ["-v", "error", "-of", "json", ...args, file],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  const parsed: unknown = JSON.parse(out);
  return parsed;
}

/**
 * Les paquets d'un fichier, en ticks de leur piste. `-ignore_editlist 1` :
 * les horodatages du MÉDIA, ceux que rendent les lecteurs de la lib (la liste
 * de montage est rendue, jamais appliquée).
 */
export function ffprobePackets(file: string): IProbePacket[] {
  const parsed = ffprobe(file, [
    "-ignore_editlist",
    "1",
    "-show_packets",
    "-show_data_hash",
    "sha256",
  ]);
  const packets =
    isRecord(parsed) && Array.isArray(parsed.packets) ? parsed.packets : [];
  return packets.filter(isRecord).map((p) => ({
    stream: integer(p.stream_index) ?? -1,
    dts: integer(p.dts),
    pts: integer(p.pts),
    duration: integer(p.duration) ?? 0,
    size: integer(p.size) ?? 0,
    key: typeof p.flags === "string" && p.flags.startsWith("K"),
    sha256:
      typeof p.data_hash === "string"
        ? p.data_hash.replace(/^SHA256:/i, "").toLowerCase()
        : "",
  }));
}

/** Les flux d'un fichier : les champs demandés de chaque `stream`. */
export function ffprobeStreams(file: string): Record<string, unknown>[] {
  const parsed = ffprobe(file, ["-show_streams"]);
  return isRecord(parsed) && Array.isArray(parsed.streams)
    ? parsed.streams.filter(isRecord)
    : [];
}

/** Décode tout le fichier dans le vide ; rend ce que ffmpeg a écrit sur stderr (vide = sans erreur). */
export function ffmpegDecodeErrors(file: string): string {
  const run = spawnSync(
    "ffmpeg",
    ["-v", "error", "-xerror", "-i", file, "-f", "null", "-"],
    { encoding: "utf8" },
  );
  return `${run.status === 0 ? "" : `code ${run.status} `}${run.stderr}`.trim();
}
