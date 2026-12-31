/**
 * L'allure de la mire — ses sous-motifs, sans sa taille — et sa vérification.
 * À part du calcul (`bars.ts`) : le mélangeur décrit une mire dans la page et
 * la refuse là, codée, sans charger le calcul, qui se fait dans son Worker
 * (ADR `0034-media-contrat.md`, D19).
 */
import { GenerateError } from "./errors";

/** Les sous-motifs de RP 219-1 (§4.1, Figure 1), ou la variante UER. */
export interface IColorBarsLook {
  /** `rp219` (défaut) ou `ebu` : 100/0/75/0, huit barres plein écran (BT.471-1, Fig. 1 b). */
  readonly pattern?: "rp219" | "ebu" | undefined;
  /** Sous-motif `*1`, en % du blanc : 40 par défaut (§4.1, « réglable »). */
  readonly gray1?: number | undefined;
  /** Sous-motif `*4`, en % du blanc : 15 par défaut (§4.1, « réglable »). */
  readonly gray4?: number | undefined;
  /**
   * Sous-motif `*2` : blanc 75 % (défaut), blanc 100 %, +I, ou −I — qui
   * met +Q en `*3` (§4.1 : l'un ne va pas sans l'autre) ; sinon `*3` est noir.
   */
  readonly chroma?: "white75" | "white100" | "+I" | "-I" | undefined;
  /** Sous-motifs `*5` « sous le noir » et `*6` « au-dessus du blanc », ensemble (§4.1) ; faux par défaut. */
  readonly extremes?: boolean | undefined;
  /** Front de 10 à 90 % : 55 ns par défaut (§4.2). */
  readonly riseNs?: number | undefined;
}

/**
 * Lève {@link GenerateError} `option` pour un réglage hors de ses bornes —
 * le type ne protège pas un appelant JavaScript, ni un message reçu.
 */
export function checkColorBarsLook(look: IColorBarsLook): void {
  const {
    pattern = "rp219",
    chroma = "white75",
    gray1 = 40,
    gray4 = 15,
    riseNs = 55,
    extremes = false,
  } = look;
  if (
    !["rp219", "ebu"].includes(pattern) ||
    !["white75", "white100", "+I", "-I"].includes(chroma) ||
    ![true, false].includes(extremes) ||
    !(gray1 >= 0 && gray1 <= 100) ||
    !(gray4 >= 0 && gray4 <= 100) ||
    !(riseNs >= 0 && Number.isFinite(riseNs))
  )
    throw new GenerateError("option", "mire : réglage hors de ses bornes");
}
