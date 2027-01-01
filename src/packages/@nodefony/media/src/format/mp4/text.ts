/**
 * Les sous-titres d'un MP4 (ADR `0034-media-contrat.md`, D15, « Les
 * sous-titres ») : des PHRASES horodatées dans les deux sens. La lib donne et
 * prend des phrases ; les échantillons, leurs octets et leurs trous restent
 * ici. Tree-shaké : un lecteur ou un écrivain qui n'en appelle rien n'en
 * paie rien.
 *
 * - `tx3g` (3GPP TS 26.245 V19.0.0) : lu et écrit. Un échantillon (§5.17) est
 *   une longueur sur 16 bits, le texte, puis des boîtes de modification.
 * - `wvtt` (WebVTT dans ISO/IEC 14496-30) : lu seulement. Un échantillon est
 *   une suite de boîtes — `vttc` (une phrase : `payl`, `sttg`, `iden`),
 *   `vtte` (rien à montrer), `vtta` (commentaire) — dont la syntaxe n'est pas
 *   dans le JSON de MPEG [NV : 14496-30, payante] ; relue sur le fichier de
 *   conformité `16_vtt.mp4`.
 */
import { viewOf, within } from "../core/bytes";
import { FormatError } from "../core/error";
import type { ISample, ITextCue, ITextTrack } from "../core/types";
import { boxes } from "./boxes";

/** « Authors should limit the string in each text sample to not more than 2048 bytes » (TS 26.245 §5.17). */
export const TX3G_MAX_TEXT_BYTES = 2048;

const corrupt = (): FormatError => new FormatError("corrupt", "mp4", 0);

/**
 * Le texte d'un `tx3g` : UTF-8, ou UTF-16 s'il commence par la marque
 * d'ordre `FE FF` (TS 26.245 §5.1 : seule cette marque, dans cet ordre,
 * doit être reconnue — d'où UTF-16 gros-boutiste).
 */
function tx3gText(bytes: Uint8Array): string {
  const utf16 = bytes[0] === 0xfe && bytes[1] === 0xff;
  // La marque elle-même n'est pas un caractère (§5.2) : le décodeur la retire.
  return new TextDecoder(utf16 ? "utf-16be" : "utf-8").decode(bytes);
}

/**
 * Les phrases d'un échantillon d'une piste texte. Vide : un moment sans
 * texte (`tx3g` de longueur 0, `wvtt` qui ne porte que `vtte` ou `vtta`).
 * Une liste, pas une phrase : un échantillon `wvtt` porte une `vttc` par
 * phrase visible à ce moment [NV : 14496-30]. Les boîtes de modification
 * d'un `tx3g` (`styl`, `hlit`, `krok`…) sont sautées (« Any unrecognised box
 * found in the text sample should be skipped », §5.17). Lève `corrupt` si
 * l'échantillon déborde ; seule `FormatError` sort.
 */
export function readTextSample(
  track: ITextTrack,
  sample: ISample,
): readonly ITextCue[] {
  const start = sample.pts ?? sample.dts ?? 0;
  const end = start + sample.durationTicks;
  const v = viewOf(sample.data);
  try {
    if (track.codec === "tx3g") {
      // Un échantillon de moins de deux octets n'a pas de longueur : rien à montrer.
      if (v.byteLength < 2) return [];
      const length = v.getUint16(0);
      if (2 + length > v.byteLength) throw corrupt();
      return length === 0
        ? []
        : [
            {
              startTicks: start,
              endTicks: end,
              text: tx3gText(sample.data.subarray(2, 2 + length)),
            },
          ];
    }
    const cues: ITextCue[] = [];
    const utf8 = new TextDecoder();
    for (const cue of boxes(v, 0, v.byteLength, 0)) {
      if (cue.type !== "vttc") continue;
      let text = "";
      let settings: string | undefined;
      for (const b of boxes(v, cue.body, cue.end, 0)) {
        const body = utf8.decode(within(v, b.body, b.end));
        if (b.type === "payl") text = body;
        else if (b.type === "sttg") settings = body;
      }
      cues.push({
        startTicks: start,
        endTicks: end,
        text,
        ...(settings === undefined ? {} : { settings }),
      });
    }
    return cues;
  } catch (error) {
    if (error instanceof FormatError) throw error;
    // Une vue lue hors de ses bornes : l'échantillon ment sur ses tailles.
    throw corrupt();
  }
}

/**
 * Les échantillons `tx3g` d'une liste de phrases, TROUS COMBLÉS : la piste
 * se lit sans trou (14496-12 : `stts`, `trun` mettent les échantillons bout
 * à bout), un moment sans texte est un échantillon de longueur 0 (§5.17 le
 * permet ; les fichiers de conformité MPEG le font). Le texte est écrit en
 * UTF-8 (§5.1), sans zéro final ni boîte de style.
 *
 * Refus codés : `order` si une phrase commence avant la fin de la
 * précédente (une piste `tx3g` montre un échantillon à la fois) ou ne dure
 * pas ; `limit` au-delà de 2 048 octets de texte (§5.17).
 *
 * @param from - l'instant d'où partir, en ticks (0 ; ou la fin du lot
 *   précédent, pour écrire une prise par lots)
 */
export function textSamples(
  trackId: number,
  cues: readonly ITextCue[],
  from = 0,
): ISample[] {
  const out: ISample[] = [];
  const encoder = new TextEncoder();
  let at = from;
  const push = (dts: number, duration: number, text: Uint8Array): void => {
    const data = new Uint8Array(2 + text.length);
    viewOf(data).setUint16(0, text.length);
    data.set(text, 2);
    out.push({
      trackId,
      dts,
      pts: dts,
      durationTicks: duration,
      key: true,
      data,
    });
  };
  for (const cue of cues) {
    if (cue.startTicks < at || cue.endTicks <= cue.startTicks)
      throw new FormatError("order", "mp4", 0);
    const text = encoder.encode(cue.text);
    if (text.length > TX3G_MAX_TEXT_BYTES)
      throw new FormatError("limit", "mp4", 0);
    if (cue.startTicks > at) push(at, cue.startTicks - at, text.subarray(0, 0));
    push(cue.startTicks, cue.endTicks - cue.startTicks, text);
    at = cue.endTicks;
  }
  return out;
}
