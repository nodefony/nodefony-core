import { describe, it, expect } from "vitest";
import {
  BWDIF,
  bwdifReference,
  chooseClock,
  degrade,
  fieldDue,
  freshParity,
  isDiscontinuity,
  isHalfFrame,
  keptParity,
  levelFor,
  lumaCoefficients,
} from "../src/web/video/deinterlace";

/** Image grise `w × h` (1 canal) dont chaque ligne vaut `line(y)`. */
const rows = (
  w: number,
  h: number,
  line: (y: number) => number,
): Uint8Array => {
  const a = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) a.fill(line(y), y * w, (y + 1) * w);
  return a;
};

describe("coefficients de bwdif (ffmpeg, bwdifdsp.c)", () => {
  const unit = 1 << BWDIF.shift;
  it("le filtre spatial et le filtre basse fréquence ont un gain de 1", () => {
    expect(2 * (BWDIF.sp[0] - BWDIF.sp[1])).toBe(unit);
    expect(2 * (BWDIF.lf[0] - BWDIF.lf[1])).toBe(unit);
  });
  it("le filtre haute fréquence a un gain nul en continu", () => {
    expect(2 * BWDIF.hf[0] - 4 * BWDIF.hf[1] + 4 * BWDIF.hf[2]).toBe(0);
  });
});

describe("ordre des trames", () => {
  it("trame haute d'abord : lignes paires, puis impaires", () => {
    expect(keptParity("tff", false)).toBe(0);
    expect(keptParity("tff", true)).toBe(1);
  });
  it("trame basse d'abord : l'inverse", () => {
    expect(keptParity("bff", false)).toBe(1);
    expect(keptParity("bff", true)).toBe(0);
  });
});

describe("cadence", () => {
  it("à 60 Hz, la 2e trame sort au rafraîchissement qui suit l'image", () => {
    expect(fieldDue(0, 20, 16.7)).toBe(0);
    expect(fieldDue(16.7, 20, 16.7)).toBe(1);
  });
  it("à 120 Hz, elle attend le rafraîchissement le plus proche de 20 ms", () => {
    expect(fieldDue(8.3, 20, 8.3)).toBe(0);
    expect(fieldDue(16.6, 20, 8.3)).toBe(1);
  });
  it("à 50 Hz, elle tombe pile sur le suivant", () => {
    expect(fieldDue(20, 20, 20)).toBe(1);
  });
  it("un zap, un déplacement ou un retour arrière coupent la suite d'images", () => {
    expect(isDiscontinuity(10, 10.04, 0.04)).toBe(false);
    expect(isDiscontinuity(10, 10.12, 0.04)).toBe(false);
    expect(isDiscontinuity(10, 10.5, 0.04)).toBe(true);
    expect(isDiscontinuity(10, 9.96, 0.04)).toBe(true);
  });
});

describe("choix de l'algorithme et de l'horloge", () => {
  it("bwdif et bob sortent deux fois par image, blend une seule", () => {
    expect(levelFor("bwdif")).toEqual({
      algorithm: "bwdif",
      outputsPerFrame: 2,
    });
    expect(levelFor("bob")).toEqual({ algorithm: "bob", outputsPerFrame: 2 });
    expect(levelFor("blend")).toEqual({
      algorithm: "blend",
      outputsPerFrame: 1,
    });
  });
  it("un écran à 60 Hz tient les 50 sorties/s", () => {
    const level = levelFor("bwdif");
    expect(degrade(level, 16.7, 40)).toBe(level);
  });
  it("un affichage à 30 Hz ne garde qu'une sortie par image, même algorithme", () => {
    expect(degrade(levelFor("bwdif"), 33.4, 40)).toEqual({
      algorithm: "bwdif",
      outputsPerFrame: 1,
    });
  });
  it("un affichage sous la cadence de la vidéo retombe sur blend, et n'en bouge plus", () => {
    const slow = degrade({ algorithm: "bwdif", outputsPerFrame: 1 }, 70, 40);
    expect(slow).toEqual({ algorithm: "blend", outputsPerFrame: 1 });
    expect(degrade(slow, 70, 40)).toBe(slow);
  });
  it("l'horloge : rvfc s'il parle, les pixels sinon", () => {
    expect(chooseClock(true, 0, 0)).toBe("rvfc");
    expect(chooseClock(true, 0, 0.6)).toBe("pixels");
    expect(chooseClock(true, 12, 0.6)).toBe("rvfc");
    expect(chooseClock(false, 0, 0)).toBe("pixels");
    expect(chooseClock(false, 0, 0, "rvfc")).toBe("pixels");
    expect(chooseClock(true, 5, 1, "pixels")).toBe("pixels");
  });
  it("luminance : BT.709 en HD, BT.601 en SD, somme 1", () => {
    expect(lumaCoefficients(1080)).toEqual([0.2126, 0.7152, 0.0722]);
    expect(lumaCoefficients(576)).toEqual([0.299, 0.587, 0.114]);
    for (const h of [576, 1080])
      expect(lumaCoefficients(h).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
  });
});

describe("bwdif de référence", () => {
  const w = 4;
  const h = 16;
  /** Détail vertical maximal : une ligne claire, une ligne sombre. */
  const stripes = rows(w, h, (y) => (y % 2 === 0 ? 200 : 40));

  it("image fixe : les deux trames sont tissées, la pleine résolution est rendue", () => {
    for (const second of [false, true]) {
      const out = bwdifReference(
        stripes,
        stripes,
        stripes,
        w,
        h,
        1,
        keptParity("tff", second),
        second,
      );
      expect([...out]).toEqual([...stripes]);
    }
  });

  it("image fixe, sans image suivante : même résultat", () => {
    const out = bwdifReference(stripes, stripes, stripes, w, h, 1, 1, true);
    expect([...out]).toEqual([...stripes]);
  });

  it("mouvement : jamais les deux trames mélangées — la ligne manquante vient de la trame montrée", () => {
    // La trame haute (paires) montre une scène claire, la basse (impaires) une
    // scène sombre : deux instants différents. L'image d'avant et celle d'après
    // diffèrent encore : tout bouge.
    const cur = rows(w, h, (y) => (y % 2 === 0 ? 200 : 40));
    const prev = rows(w, h, () => 120);
    const next = rows(w, h, () => 90);
    const top = bwdifReference(prev, cur, next, w, h, 1, 0, false);
    const bottom = bwdifReference(prev, cur, next, w, h, 1, 1, true);
    // Lignes du cœur de l'image (les 4 premières et dernières suivent filter_edge).
    for (let y = 4; y < h - 5; y++) {
      expect(top[y * w]).toBe(200);
      expect(bottom[y * w]).toBe(40);
    }
  });

  it("dans la trame seule (bob) : interpolation des lignes gardées, sans regarder le temps", () => {
    const cur = rows(w, h, (y) => (y % 2 === 0 ? 200 : 40));
    const other = rows(w, h, () => 0);
    const out = bwdifReference(other, cur, other, w, h, 1, 0, false, true);
    for (let y = 0; y < h; y++) expect(out[y * w]).toBe(200);
  });

  it("les lignes gardées sont recopiées telles quelles", () => {
    const cur = rows(w, h, (y) => (y * 13) % 256);
    const prev = rows(w, h, (y) => (y * 7) % 256);
    const next = rows(w, h, (y) => (y * 29) % 256);
    const out = bwdifReference(prev, cur, next, w, h, 1, 1, true);
    for (let y = 1; y < h; y += 2) expect(out[y * w]).toBe(cur[y * w]);
  });
});

describe("mode demi-image (flux PAFF, une trame fraîche par image reçue)", () => {
  it("y entre au-dessus de 37 images/s, en sort sous 31", () => {
    expect(isHalfFrame(25, false)).toBe(false);
    expect(isHalfFrame(43, false)).toBe(true);
    expect(isHalfFrame(50, false)).toBe(true);
    expect(isHalfFrame(34, true)).toBe(true);
    expect(isHalfFrame(34, false)).toBe(false);
    expect(isHalfFrame(25, true)).toBe(false);
  });
  it("la trame fraîche est celle dont les lignes ont changé", () => {
    expect(freshParity(900, 10, null, "tff")).toEqual({
      parity: 0,
      decided: true,
    });
    expect(freshParity(10, 900, 0, "tff")).toEqual({
      parity: 1,
      decided: true,
    });
    expect(freshParity(500, 0, 0, "tff")).toEqual({ parity: 0, decided: true });
  });
  it("scène fixe ou mesure indécise : l'alternance continue", () => {
    expect(freshParity(0, 0, 0, "tff")).toEqual({ parity: 1, decided: false });
    expect(freshParity(0, 0, 1, "tff")).toEqual({ parity: 0, decided: false });
    expect(freshParity(300, 280, 1, "tff")).toEqual({
      parity: 0,
      decided: false,
    });
  });
  it("une image sautée : même parité qu'avant (deux trames plus loin)", () => {
    expect(freshParity(300, 280, 1, "tff", 2)).toEqual({
      parity: 1,
      decided: false,
    });
    expect(freshParity(300, 280, 1, "tff", 3)).toEqual({
      parity: 0,
      decided: false,
    });
  });
  it("sans précédente : la première trame de l'ordre annoncé", () => {
    expect(freshParity(0, 0, null, "tff")).toEqual({
      parity: 0,
      decided: false,
    });
    expect(freshParity(0, 0, null, "bff")).toEqual({
      parity: 1,
      decided: false,
    });
  });
  it("rVFC qui se tait en cours de lecture : les pixels prennent le relais", () => {
    expect(chooseClock(true, 40, 3, undefined, 0.2)).toBe("rvfc");
    expect(chooseClock(true, 40, 3, undefined, 0.6)).toBe("pixels");
    expect(chooseClock(true, 40, 3, "rvfc", 0.6)).toBe("rvfc");
  });
  it("demi-image = le cas « 2e sortie » de bwdif : la trame fraîche est gardée, l'autre vient du temps si rien ne bouge", () => {
    const w = 4;
    const h = 16;
    // Image k : lignes paires fraîches (200), impaires de l'image d'avant (40).
    const cur = rows(w, h, (y) => (y % 2 === 0 ? 200 : 40));
    // Image k−1 : ses impaires étaient fraîches (40), ses paires plus vieilles (200) ; scène fixe.
    const out = bwdifReference(cur, cur, cur, w, h, 1, 0, true);
    expect([...out]).toEqual([...cur]);
    // Ça bouge : l'image suivante apporte d'autres impaires, les paires d'avant différaient.
    const prev = rows(w, h, (y) => (y % 2 === 0 ? 90 : 40));
    const next = rows(w, h, (y) => (y % 2 === 0 ? 200 : 160));
    const moving = bwdifReference(prev, cur, next, w, h, 1, 0, true);
    for (let y = 5; y < h - 5; y += 2) expect(moving[y * w]).toBe(200);
  });
});
