import type { Speaker } from "./types";

const order = (names: string): readonly Speaker[] | null => {
  const out: Speaker[] = [];
  for (const name of names.split(" ")) if (isSpeaker(name)) out.push(name);
  return out.length > 0 ? out : null;
};

const SPEAKERS: ReadonlySet<string> = new Set([
  "FL",
  "FR",
  "FC",
  "LFE",
  "BL",
  "BR",
  "FLC",
  "FRC",
  "BC",
  "SL",
  "SR",
  "TC",
  "TFL",
  "TFC",
  "TFR",
  "TBL",
  "TBC",
  "TBR",
]);

/** Garde de type : ce nom est-il une enceinte du contrat ? */
export const isSpeaker = (name: string): name is Speaker => SPEAKERS.has(name);

/**
 * L'ordre des canaux d'un flux FLAC, fixé par le codec (RFC 9639 §9.1.3) quel
 * que soit le conteneur : natif, Ogg, MP4, Matroska. `null` au-delà de 8.
 */
export const flacChannelOrder = (channels: number): readonly Speaker[] | null =>
  order(
    [
      "",
      "FC",
      "FL FR",
      "FL FR FC",
      "FL FR BL BR",
      "FL FR FC BL BR",
      "FL FR FC LFE BL BR",
      "FL FR FC LFE BC SL SR",
      "FL FR FC LFE BL BR SL SR",
    ][channels] ?? "",
  );

/**
 * L'ordre des canaux d'Opus en famille 1 et de Vorbis (Vorbis I §4.3.9,
 * RFC 7845 §5.1.1.2). `null` au-delà de 8.
 */
export const vorbisChannelOrder = (
  channels: number,
): readonly Speaker[] | null =>
  order(
    [
      "",
      "FC",
      "FL FR",
      "FL FC FR",
      "FL FR BL BR",
      "FL FC FR BL BR",
      "FL FC FR BL BR LFE",
      "FL FC FR SL SR BC LFE",
      "FL FC FR SL SR BL BR LFE",
    ][channels] ?? "",
  );
