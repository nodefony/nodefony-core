/*
 * La fenêtre de placement (ADR `0034-media-contrat.md`, D14, « La fenêtre de
 * placement » ; nodefony-core#1098).
 *
 * Trois parties :
 *  - la GÉOMÉTRIE (`model/placement.ts`), pure : conversions écran ↔ azimut
 *    et distance, proximité, paire active, clavier, textes, rangements ;
 *  - le PEINTRE (`web/spatial/ui/PlacementPainter.ts`), sur un contexte 2D
 *    factice qui NOTE ses appels : décor peint une fois, une image sans
 *    texte, redessin seulement quand quelque chose change ;
 *  - le CONTRÔLEUR (`web/spatial/ui/PlacementController.ts`), sur des
 *    éléments factices (le projet n'a pas de DOM simulé) : glisser,
 *    double-clic, point pâle, clavier, ARIA, `dispose`.
 *
 * Les valeurs attendues sont calculées à la main d'après les conventions :
 * azimut 0 devant (en HAUT de l'écran), positif à droite.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PLACEMENT_KEYMAP,
  DEFAULT_PLACEMENT_STEPS,
  PLACEMENT_LABELS_FR,
  arrangePlacement,
  azimuthAt,
  azimuthText,
  crowdText,
  distanceAt,
  distanceText,
  elevationText,
  foldFront,
  groupPoints,
  nearestPoint,
  neighbourId,
  placementGeometry,
  placementGrip,
  placementKeyAction,
  placementSteps,
  placementText,
  pointOf,
  prepareSpeakerRing,
  radiusOf,
  ringPair,
  sliderKeyAction,
  snapAzimuth,
  stepPlacement,
  stepSlider,
} from "../src/model/placement";
import type {
  IPlacementKeymap,
  IPlacementLabels,
  IPlacementPatch,
  IPlacementPoint,
} from "../src/model/placement";
import {
  SPEAKER_LAYOUTS,
  SpatialError,
  activePair,
  layoutPreset,
  resolveLayout,
} from "../src/model/spatial";
import type {
  ISourcePosition,
  ISpeaker,
  ListeningMode,
} from "../src/model/spatial";
import { createPlacementController } from "../src/web/spatial/ui/PlacementController";
import type {
  IPlacementControllerOptions,
  IPlacementSource,
} from "../src/web/spatial/ui/PlacementController";
import {
  PLACEMENT_THEME,
  createPlacementPainter,
} from "../src/web/spatial/ui/PlacementPainter";
import type {
  IPlacementFrame,
  IPlacementPainterOptions,
} from "../src/web/spatial/ui/PlacementPainter";

const BINAURAL: ListeningMode = { mode: "binaural" };
const STEREO: ListeningMode = { mode: "stereo" };
const SEVEN: ListeningMode = { mode: "speakers", layout: "7.1" };
/** Une paire seule : la couche ne fait pas le tour, la hauteur n'est pas rendue (D23). */
const PAIR: ListeningMode = {
  mode: "speakers",
  layout: [
    { channel: 0, azimuth: -30, label: "L" },
    { channel: 1, azimuth: 30, label: "R" },
  ],
};
const at = (azimuth: number, distance = 1, elevation = 0): ISourcePosition => ({
  azimuth,
  elevation,
  distance,
});

// ───────────────────────── Géométrie ─────────────────────────

describe("placement — conversions écran ↔ position", () => {
  const p: IPlacementPoint = { x: 0, y: 0 };

  it("au casque : 0° en haut, 90° à droite, et l'aller-retour rend la position", () => {
    const g = placementGeometry(500, 400, "binaural");
    // Le carré utile est le plus petit côté, centré.
    expect([g.cx, g.cy, g.side]).toEqual([250, 200, 400]);
    pointOf(g, 0, 1, p);
    expect(p.x).toBeCloseTo(250, 9);
    expect(p.y).toBeCloseTo(200 - g.metre, 9);
    pointOf(g, 90, 2, p);
    expect(p.x).toBeCloseTo(250 + 2 * g.metre, 9);
    expect(p.y).toBeCloseTo(200, 9);
    // Bord de la fenêtre = distance la plus longue.
    expect(radiusOf(g, g.maxDistance)).toBeCloseTo(g.edge, 9);
    for (let az = -175; az <= 180; az += 5)
      for (let d = 0.5; d <= 2.5; d += 0.25) {
        pointOf(g, az, d, p);
        expect(azimuthAt(g, p.x, p.y)).toBeCloseTo(az, 9);
        expect(distanceAt(g, p.x, p.y)).toBeCloseTo(d, 9);
      }
  });

  it("au casque : distance bornée aux deux bouts, au dessin comme au geste", () => {
    const g = placementGeometry(400, 400, "binaural", {
      minDistance: 0.5,
      maxDistance: 2,
    });
    expect(radiusOf(g, 10)).toBeCloseTo(g.edge, 9);
    expect(radiusOf(g, 0)).toBeCloseTo(0.5 * g.metre, 9);
    expect(distanceAt(g, g.cx, g.cy)).toBe(0.5);
    expect(distanceAt(g, g.cx + 1_000, g.cy)).toBe(2);
    // Au centre exact, l'azimut est défini : devant.
    expect(azimuthAt(g, g.cx, g.cy)).toBe(0);
  });

  it("sur enceintes : le palet tourne à l'extérieur du cercle, jamais en deçà", () => {
    const g = placementGeometry(400, 400, "speakers");
    expect(g.speakers).toBeCloseTo(120, 9);
    expect(g.ring).toBeGreaterThan(g.speakers + g.puck);
    // 1 m et en deçà : sur le cercle de référence.
    expect(radiusOf(g, 0.3)).toBeCloseTo(g.ring, 9);
    expect(radiusOf(g, 1)).toBeCloseTo(g.ring, 9);
    expect(radiusOf(g, 1.5)).toBeCloseTo(g.ring + 0.5 * g.metre, 9);
    // Un point sur la tête donne la distance de référence.
    expect(distanceAt(g, g.cx + 10, g.cy)).toBe(1);
    pointOf(g, -135, 1.5, p);
    expect(azimuthAt(g, p.x, p.y)).toBeCloseTo(-135, 9);
    expect(distanceAt(g, p.x, p.y)).toBeCloseTo(1.5, 9);
  });

  it("en stéréo : l'arc avant seulement — un point derrière se replie à la même balance", () => {
    const g = placementGeometry(400, 400, "stereo");
    pointOf(g, 135, 1, p);
    expect(azimuthAt(g, p.x, p.y)).toBeCloseTo(45, 9);
    pointOf(g, -120, 1, p);
    expect(azimuthAt(g, p.x, p.y)).toBeCloseTo(-60, 9);
    pointOf(g, 180, 1, p);
    expect(azimuthAt(g, p.x, p.y)).toBeCloseTo(0, 9);
    pointOf(g, 90, 1, p);
    expect(azimuthAt(g, p.x, p.y)).toBeCloseTo(90, 9);
  });

  it("sur enceintes : toute distance de 1 m au bout reste lisible (rayon croissant jusqu'au bord)", () => {
    for (const textScale of [1, 1.2, 1.5])
      for (const side of [320, 400, 860]) {
        const g = placementGeometry(side, side, "speakers", { textScale });
        let last = radiusOf(g, 1);
        for (let d = 1.1; d <= 2.5 + 1e-9; d += 0.1) {
          const r = radiusOf(g, d);
          expect(r).toBeGreaterThan(last);
          last = r;
        }
        expect(radiusOf(g, 2.5)).toBeCloseTo(g.edge, 9);
      }
  });

  it("replier sur l'avant : même balance", () => {
    expect([135, 180, -120, 90, -90, 30, 0].map(foldFront)).toEqual([
      45, 0, -60, 90, -90, 30, 0,
    ]);
  });

  it("taille des textes : proportionnelle au côté, bornée, réglable", () => {
    expect(placementGeometry(380, 380, "binaural").font).toBeCloseTo(10, 9);
    expect(placementGeometry(100, 100, "binaural").font).toBe(9);
    expect(
      placementGeometry(760, 760, "binaural", { textScale: 1.5 }).font,
    ).toBeCloseTo(30, 9);
    expect(placementGeometry(4_000, 4_000, "binaural").font).toBe(40);
  });
});

describe("placement — proximité d'un palet", () => {
  const xs = Float64Array.from([100, 130, 300]);
  const ys = Float64Array.from([100, 100, 300]);

  it("le plus proche à portée, sinon −1", () => {
    expect(nearestPoint(125, 100, xs, ys, 3, 20)).toBe(1);
    expect(nearestPoint(104, 101, xs, ys, 3, 20)).toBe(0);
    expect(nearestPoint(200, 200, xs, ys, 3, 20)).toBe(-1);
    // `count` borne la recherche.
    expect(nearestPoint(300, 300, xs, ys, 2, 20)).toBe(-1);
  });

  it("le palet choisi l'emporte s'il est lui-même à portée", () => {
    expect(nearestPoint(125, 100, xs, ys, 3, 30, 0)).toBe(0);
    expect(nearestPoint(125, 100, xs, ys, 3, 20, 0)).toBe(1);
  });
});

describe("placement — groupes de palets", () => {
  it("à moins d'un diamètre du premier palet d'un groupe : dans ce groupe, nommé par son premier indice ; jamais une chaîne", () => {
    const group = new Int32Array(5);
    // 1 sur 0 (15 px < 20) ; 2 touche 1 mais pas 0 : un autre groupe ;
    // 3 seul ; 4 sur 0.
    const xs = Float64Array.from([0, 15, 30, 100, 0]);
    const ys = Float64Array.from([0, 0, 0, 0, 0]);
    expect(groupPoints(xs, ys, 5, 20, group)).toBe(3);
    expect([...group]).toEqual([0, 0, 2, 3, 0]);
    // Une rangée serrée (10 px) : des paires, pas un seul groupe.
    const row = Float64Array.from([0, 10, 20, 30, 40]);
    expect(groupPoints(row, ys, 5, 20, group)).toBe(3);
    expect([...group]).toEqual([0, 0, 2, 2, 4]);
    // À exactement un diamètre : ils se touchent sans se chevaucher.
    expect(groupPoints(Float64Array.from([0, 20]), ys, 2, 20, group)).toBe(2);
    // `count` borne la recherche ; onze confondus : un seul groupe.
    expect(groupPoints(xs, ys, 1, 20, group)).toBe(1);
    const same = new Float64Array(11);
    const eleven = new Int32Array(11);
    expect(groupPoints(same, same, 11, 20, eleven)).toBe(1);
    expect(eleven.every((r) => r === 0)).toBe(true);
  });

  it("le dire : « Basse et 10 autres au même endroit »", () => {
    const L = PLACEMENT_LABELS_FR;
    expect(crowdText("Basse", 10, L)).toBe(
      "Basse et 10 autres au même endroit",
    );
    expect(crowdText("Basse", 1, L)).toBe("Basse et une autre au même endroit");
    expect(crowdText("Basse", 0, L)).toBe("");
    const en: IPlacementLabels = {
      ...L,
      crowd: "{name} and {n} others here",
      crowdOne: undefined,
    };
    expect(crowdText("Bass", 1, en)).toBe("Bass and 1 others here");
    expect(crowdText("Bass", 3, { ...L, crowd: undefined })).toBe("");
  });
});

describe("placement — paire active, sans allocation", () => {
  const layouts: readonly (readonly ISpeaker[])[] = [
    SPEAKER_LAYOUTS["5.1"],
    SPEAKER_LAYOUTS["7.1"],
    [
      { channel: 0, azimuth: -45, label: "A" },
      { channel: 1, azimuth: 45, label: "B" },
      { channel: 2, azimuth: 0, lfe: true },
      { channel: 3, azimuth: 0, elevation: 45, label: "H" },
      { channel: 4, azimuth: 180, label: "D" },
    ],
  ];

  it("la même paire que `activePair` du modèle, à chaque degré", () => {
    const out = new Int32Array(2);
    for (const speakers of layouts) {
      const ring = prepareSpeakerRing(resolveLayout(speakers));
      for (let az = -179; az <= 180; az++) {
        ringPair(ring, az, out);
        const [a, b] = activePair(az, speakers);
        expect([
          speakers[out[0] ?? -1]?.channel,
          speakers[out[1] ?? -1]?.channel,
        ]).toEqual([a.channel, b.channel]);
      }
    }
  });

  it("LFE et enceintes hautes hors de l'anneau ; une enceinte seule : la même deux fois", () => {
    const ring = prepareSpeakerRing(SPEAKER_LAYOUTS["7.1"]);
    expect(ring.size).toBe(7);
    expect([...ring.azimuth]).toEqual([-135, -90, -30, 0, 30, 90, 135]);
    const solo = prepareSpeakerRing([{ channel: 0, azimuth: 20 }]);
    const out = new Int32Array(2);
    expect(ringPair(solo, -100, out)).toBe(0);
    expect([...out]).toEqual([0, 0]);
    expect(solo.span[0]).toBe(360);
    expect(ringPair(prepareSpeakerRing([]), 0, out)).toBe(-1);
  });
});

describe("placement — clavier", () => {
  const TV: IPlacementKeymap = {
    ArrowLeft: "left",
    ArrowRight: "right",
    ArrowUp: "previous",
    ArrowDown: "next",
    Enter: "front",
  };

  it("la table de D14 : flèches, Maj, pages, Origine", () => {
    const k = DEFAULT_PLACEMENT_KEYMAP;
    expect(placementKeyAction(k, "ArrowLeft", false)).toBe("left");
    expect(placementKeyAction(k, "ArrowLeft", true)).toBe("leftFine");
    expect(placementKeyAction(k, "ArrowRight", true)).toBe("rightFine");
    expect(placementKeyAction(k, "ArrowUp", false)).toBe("farther");
    expect(placementKeyAction(k, "ArrowDown", false)).toBe("closer");
    expect(placementKeyAction(k, "PageUp", false)).toBe("up");
    expect(placementKeyAction(k, "PageDown", false)).toBe("down");
    expect(placementKeyAction(k, "Home", false)).toBe("front");
    // Maj sans entrée `Shift+…` : la touche seule.
    expect(placementKeyAction(k, "PageUp", true)).toBe("up");
    expect(placementKeyAction(k, "Enter", false)).toBeNull();
    expect(placementKeyAction(k, "a", false)).toBeNull();
  });

  it("une table d'application (télécommande) : ↑/↓ autre tranche, OK devant", () => {
    expect(placementKeyAction(TV, "ArrowUp", false)).toBe("previous");
    expect(placementKeyAction(TV, "ArrowDown", false)).toBe("next");
    expect(placementKeyAction(TV, "Enter", false)).toBe("front");
    expect(placementKeyAction(TV, "Home", false)).toBeNull();
    expect(placementKeyAction(TV, "ArrowLeft", true)).toBe("left");
  });

  it("azimut : pas sur la grille, tour complet, arc avant en stéréo", () => {
    expect(stepPlacement("right", at(0), "binaural")).toEqual({ azimuth: 5 });
    expect(stepPlacement("right", at(23), "binaural")).toEqual({ azimuth: 25 });
    expect(stepPlacement("left", at(23), "binaural")).toEqual({ azimuth: 20 });
    expect(stepPlacement("left", at(25), "binaural")).toEqual({ azimuth: 20 });
    expect(stepPlacement("rightFine", at(23.4), "binaural")).toEqual({
      azimuth: 24,
    });
    expect(stepPlacement("leftFine", at(-3), "speakers")).toEqual({
      azimuth: -4,
    });
    expect(stepPlacement("right", at(180), "speakers")).toEqual({
      azimuth: -175,
    });
    expect(stepPlacement("left", at(-178), "binaural")).toEqual({
      azimuth: 180,
    });
    expect(stepPlacement("right", at(88), "stereo")).toEqual({ azimuth: 90 });
    expect(stepPlacement("right", at(90), "stereo")).toBeNull();
    expect(stepPlacement("left", at(-90), "stereo")).toBeNull();
  });

  it("distance : bornée, et un pas va toujours dans le sens demandé", () => {
    expect(stepPlacement("farther", at(0, 1.5), "binaural")).toEqual({
      distance: 1.6,
    });
    expect(stepPlacement("closer", at(0, 1.53), "binaural")).toEqual({
      distance: 1.5,
    });
    expect(stepPlacement("farther", at(0, 2.5), "binaural")).toBeNull();
    expect(stepPlacement("closer", at(0, 0.5), "binaural")).toBeNull();
    // Saisie à 5 m au champ : « plus près » la ramène au bord, « plus loin » ne fait rien.
    expect(stepPlacement("closer", at(0, 5), "speakers")).toEqual({
      distance: 2.5,
    });
    expect(stepPlacement("farther", at(0, 5), "speakers")).toBeNull();
    expect(
      stepPlacement("farther", at(0, 1), "binaural", undefined, {
        minDistance: 1,
        maxDistance: 1,
      }),
    ).toBeNull();
  });

  it("hauteur : au casque seulement (−90° … +90°, toute la sphère : D22), grisée ailleurs", () => {
    expect(stepPlacement("up", at(0, 1, 0), "binaural")).toEqual({
      elevation: 5,
    });
    expect(stepPlacement("down", at(0, 1, 0), "binaural")).toEqual({
      elevation: -5,
    });
    expect(stepPlacement("up", at(0, 1, 90), "binaural")).toBeNull();
    expect(stepPlacement("down", at(0, 1, -90), "binaural")).toBeNull();
    expect(stepPlacement("down", at(0, 1, -45), "binaural")).toEqual({
      elevation: -50,
    });
    expect(stepPlacement("up", at(0, 1, 0), "speakers")).toBeNull();
    expect(stepPlacement("up", at(0, 1, 0), "stereo")).toBeNull();
  });

  it("devant ne touche que l'azimut ; une autre tranche revient à l'appelant", () => {
    expect(stepPlacement("front", at(30, 2, 40), "binaural")).toEqual({
      azimuth: 0,
    });
    expect(stepPlacement("front", at(0), "binaural")).toBeNull();
    expect(stepPlacement("next", at(30), "binaural")).toBeNull();
    expect(stepPlacement("previous", at(30), "binaural")).toBeNull();
  });

  it("stéréo, source derrière : repliée d'abord, puis le pas (jamais un saut au bord)", () => {
    expect(stepPlacement("right", at(135), "stereo")).toEqual({ azimuth: 50 });
    expect(stepPlacement("left", at(135), "stereo")).toEqual({ azimuth: 40 });
    expect(stepPlacement("right", at(180), "stereo")).toEqual({ azimuth: 5 });
    expect(stepPlacement("left", at(-135), "stereo")).toEqual({
      azimuth: -50,
    });
  });

  it("pas invalides : refus codé `option` (D11)", () => {
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => placementSteps({ azimuth: bad })).toThrow(SpatialError);
      expect(() =>
        stepPlacement("right", at(0), "binaural", {
          ...DEFAULT_PLACEMENT_STEPS,
          azimuth: bad,
        }),
      ).toThrow(SpatialError);
    }
    try {
      placementSteps({ distance: 0 });
    } catch (e) {
      expect(e instanceof SpatialError && e.reason).toBe("option");
    }
    expect(placementSteps({ azimuth: 15 }).azimuth).toBe(15);
  });

  it("curseurs ARIA : touches du motif slider de l'APG", () => {
    expect(
      [
        "ArrowLeft",
        "ArrowDown",
        "ArrowRight",
        "ArrowUp",
        "PageDown",
        "PageUp",
        "Home",
        "End",
        "Enter",
      ].map((k) => sliderKeyAction(k)),
    ).toEqual([
      "decrease",
      "decrease",
      "increase",
      "increase",
      "decreaseLarge",
      "increaseLarge",
      "min",
      "max",
      null,
    ]);
    expect(sliderKeyAction("ArrowUp", true)).toBe("increaseFine");
    expect(sliderKeyAction("ArrowLeft", true)).toBe("decreaseFine");
  });

  it("curseur de direction : pas, grand pas, bornes ; en stéréo replié puis borné", () => {
    const az = (
      a: Parameters<typeof stepSlider>[1],
      p: ISourcePosition,
      b: "binaural" | "stereo" = "binaural",
    ) => stepSlider("azimuth", a, p, b);
    expect(az("increase", at(0))).toEqual({ azimuth: 5 });
    expect(az("increaseFine", at(0))).toEqual({ azimuth: 1 });
    expect(az("decreaseLarge", at(0))).toEqual({ azimuth: -45 });
    expect(az("increaseLarge", at(-15))).toEqual({ azimuth: 0 });
    // Sur un cercle : Origine ramène devant (comme sur le palet), Fin derrière.
    expect(az("min", at(45))).toEqual({ azimuth: 0 });
    expect(az("min", at(0))).toBeNull();
    expect(az("max", at(0))).toEqual({ azimuth: 180 });
    expect(az("max", at(180))).toBeNull();
    expect(az("increase", at(150), "stereo")).toEqual({ azimuth: 35 });
    expect(az("min", at(0), "stereo")).toEqual({ azimuth: -90 });
    expect(az("max", at(0), "stereo")).toEqual({ azimuth: 90 });
    expect(az("max", at(90), "stereo")).toBeNull();
    expect(az("increaseLarge", at(80), "stereo")).toEqual({ azimuth: 90 });
  });

  it("curseurs de distance et de hauteur : pas, grand pas, bornes (géométrie), hauteur grisée", () => {
    const limits = { minDistance: 0.8, maxDistance: 4 };
    const d = (a: Parameters<typeof stepSlider>[1], p: ISourcePosition) =>
      stepSlider("distance", a, p, "binaural", DEFAULT_PLACEMENT_STEPS, limits);
    expect(d("increase", at(0, 1))).toEqual({ distance: 1.1 });
    expect(d("decreaseFine", at(0, 1))).toEqual({ distance: 0.9 });
    expect(d("increaseLarge", at(0, 1))).toEqual({ distance: 1.5 });
    expect(d("min", at(0, 1))).toEqual({ distance: 0.8 });
    expect(d("max", at(0, 1))).toEqual({ distance: 4 });
    expect(d("max", at(0, 4))).toBeNull();
    expect(d("decrease", at(0, 0.8))).toBeNull();
    const e = (
      a: Parameters<typeof stepSlider>[1],
      b: "binaural" | "speakers" = "binaural",
    ) => stepSlider("elevation", a, at(0, 1, 10), b);
    expect(e("increase")).toEqual({ elevation: 15 });
    expect(e("increaseLarge")).toEqual({ elevation: 15 });
    expect(e("decreaseLarge")).toEqual({ elevation: 0 });
    expect(e("max")).toEqual({ elevation: 90 });
    expect(e("min")).toEqual({ elevation: -90 });
    expect(e("increase", "speakers")).toBeNull();
    expect(e("max", "speakers")).toBeNull();
    expect(() =>
      stepSlider("distance", "increaseLarge", at(0), "binaural", {
        ...DEFAULT_PLACEMENT_STEPS,
        largeDistance: 0,
      }),
    ).toThrow(SpatialError);
  });

  it("pointeurs imprécis : prise et aimant vérifiés ; aimant au multiple le plus proche", () => {
    expect(placementGrip()).toEqual({ grabRadius: 0, snapDegrees: 0 });
    expect(placementGrip({ grabRadius: 40, snapDegrees: 5 })).toEqual({
      grabRadius: 40,
      snapDegrees: 5,
    });
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => placementGrip({ grabRadius: bad })).toThrow(SpatialError);
      expect(() => placementGrip({ snapDegrees: bad })).toThrow(SpatialError);
    }
    expect(
      [47, 47.6, 178, -178, -2.4, 12.4].map((a) => snapAzimuth(a, 5)),
    ).toEqual([45, 50, 180, 180, 0, 10]);
    expect([12.4, 12.6, -0.4].map((a) => snapAzimuth(a, 0))).toEqual([
      12, 13, 0,
    ]);
    expect(snapAzimuth(80, 15)).toBe(75);
    // Jamais −0 (une demande « −0 » n'est pas « devant » pour `Object.is`).
    expect(Object.is(snapAzimuth(-2.4, 5), 0)).toBe(true);
    expect(Object.is(snapAzimuth(-0.4, 0), 0)).toBe(true);
    // Un aimant très fin : l'arrondi au millionième ne rend pas −0.
    expect(Object.is(snapAzimuth(-1e-7, 1e-7), 0)).toBe(true);
  });

  it("portée élargie : le plus proche seulement ; le choisi l'emporte sur son propre disque", () => {
    const xs = Float64Array.from([0, 30]);
    const ys = Float64Array.from([0, 0]);
    expect(nearestPoint(25, 0, xs, ys, 2, 50, 0, 10)).toBe(1);
    expect(nearestPoint(5, 0, xs, ys, 2, 50, 0, 10)).toBe(0);
    expect(nearestPoint(16, 0, xs, ys, 2, 50, 0, 10)).toBe(1);
    expect(nearestPoint(12, 0, xs, ys, 2, 50, 0, 10)).toBe(0);
    // Sans `preferRadius` : la portée entière (comportement ordinaire).
    expect(nearestPoint(25, 0, xs, ys, 2, 50, 0)).toBe(0);
  });

  it("pas réglables", () => {
    const steps = {
      ...DEFAULT_PLACEMENT_STEPS,
      azimuth: 15,
      fineAzimuth: 0.5,
      distance: 0.25,
      elevation: 10,
    };
    expect(stepPlacement("right", at(0), "binaural", steps)).toEqual({
      azimuth: 15,
    });
    expect(stepPlacement("leftFine", at(0), "binaural", steps)).toEqual({
      azimuth: -0.5,
    });
    expect(stepPlacement("farther", at(0, 1), "binaural", steps)).toEqual({
      distance: 1.25,
    });
    expect(stepPlacement("up", at(0), "binaural", steps)).toEqual({
      elevation: 10,
    });
  });

  it("tranche voisine : dans l'ordre, rien au bout, la première si l'actuelle est inconnue", () => {
    const ids = ["a", "b", "c"];
    expect(neighbourId(ids, "a", "next")).toBe("b");
    expect(neighbourId(ids, "b", "previous")).toBe("a");
    expect(neighbourId(ids, "c", "next")).toBeNull();
    expect(neighbourId(ids, "a", "previous")).toBeNull();
    expect(neighbourId(ids, "z", "next")).toBe("a");
    expect(neighbourId([], "z", "next")).toBeNull();
  });
});

describe("placement — textes", () => {
  const L = PLACEMENT_LABELS_FR;

  it("en clair, au degré et au décimètre", () => {
    expect(azimuthText(30, L)).toBe("30° à droite");
    expect(azimuthText(-15.4, L)).toBe("15° à gauche");
    expect(azimuthText(0.3, L)).toBe("devant");
    expect(azimuthText(180, L)).toBe("derrière");
    expect(azimuthText(-179.6, L)).toBe("derrière");
    expect(distanceText(1.5, L)).toBe("1,5 m");
    expect(distanceText(2, L)).toBe("2,0 m");
    expect(elevationText(10, L)).toBe("10° au-dessus");
    expect(elevationText(-20, L)).toBe("20° en dessous");
    expect(elevationText(0.2, L)).toBe("à hauteur d'oreille");
  });

  it("la valeur d'`aria-valuetext` : position, et la paire sur enceintes", () => {
    expect(placementText(at(30, 1.5), L)).toBe("30° à droite, 1,5 m");
    const pair = activePair(55, "7.1");
    expect(placementText(at(55, 1.5), L, pair)).toBe(
      "55° à droite, 1,5 m, entre avant droit et latéral droit",
    );
    const one = { channel: 4, azimuth: 0 };
    expect(placementText(at(0), L, [one, one])).toBe("devant, 1,0 m, 4");
  });

  it("libellés remplaçables : une autre langue, un autre séparateur", () => {
    const en: IPlacementLabels = {
      ...L,
      front: "front",
      left: "left",
      right: "right",
      decimal: ".",
      between: "between",
      and: "and",
      speakers: { R: "front right", SR: "side right" },
    };
    expect(placementText(at(-30, 1.5), en)).toBe("30° left, 1.5 m");
    expect(placementText(at(55, 2), en, activePair(55, "7.1"))).toBe(
      "55° right, 2.0 m, between front right and side right",
    );
  });
});

describe("placement — rangements", () => {
  it("les positions de `layoutPreset`, chaque tranche gardant sa hauteur", () => {
    const current = [at(10, 1, 20), at(-40, 3, 0), at(170, 1, -30)];
    for (const preset of ["line", "arc", "circle"] as const) {
      const placed = arrangePlacement(preset, current, { distance: 2 });
      const ref = layoutPreset(preset, 3, { distance: 2 });
      expect(placed.map((q) => [q.azimuth, q.distance])).toEqual(
        ref.map((q) => [q.azimuth, q.distance]),
      );
      expect(placed.map((q) => q.elevation)).toEqual([20, 0, -30]);
    }
    expect(arrangePlacement("arc", [])).toEqual([]);
  });
});

// ───────────────────────── Le canvas factice ─────────────────────────

/** Un appel noté, avec l'état qui le colore. */
interface ICall {
  op: string;
  args: readonly unknown[];
  fillStyle: string;
  strokeStyle: string;
  alpha: number;
  dash: readonly number[];
}

/** Contexte 2D factice : il ne dessine rien, il note. */
function fakeContext() {
  const calls: ICall[] = [];
  let dash: readonly number[] = [];
  const g = {
    calls,
    fillStyle: "",
    strokeStyle: "",
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: "",
    lineJoin: "",
    font: "",
    textAlign: "",
    textBaseline: "",
    note(op: string, args: readonly unknown[]) {
      calls.push({
        op,
        args,
        fillStyle: g.fillStyle,
        strokeStyle: g.strokeStyle,
        alpha: g.globalAlpha,
        dash,
      });
    },
    setLineDash(d: readonly number[]) {
      dash = d;
      g.note("setLineDash", [d]);
    },
    measureText: (t: string) => {
      g.note("measureText", [t]);
      return { width: t.length * 7 };
    },
    of(op: string): (readonly unknown[])[] {
      return calls.filter((c) => c.op === op).map((c) => c.args);
    },
    count(op: string): number {
      return calls.filter((c) => c.op === op).length;
    },
  };
  const record =
    (op: string) =>
    (...args: unknown[]) => {
      g.note(op, args);
    };
  return Object.assign(g, {
    setTransform: record("setTransform"),
    clearRect: record("clearRect"),
    beginPath: record("beginPath"),
    closePath: record("closePath"),
    moveTo: record("moveTo"),
    lineTo: record("lineTo"),
    arc: record("arc"),
    arcTo: record("arcTo"),
    ellipse: record("ellipse"),
    fill: record("fill"),
    stroke: record("stroke"),
    fillText: record("fillText"),
    strokeText: record("strokeText"),
    drawImage: record("drawImage"),
  });
}
type FakeContext = ReturnType<typeof fakeContext>;

type Listener = (e: unknown) => void;

/** Un élément factice : attributs, écouteurs, focus. */
function fakeElement(name: string) {
  const attrs = new Map<string, string>();
  const listeners = new Map<string, Set<Listener>>();
  const el = {
    name,
    tabIndex: -1,
    style: { touchAction: "", cursor: "" },
    /** `:focus-visible` du navigateur ; `null` : `matches` absent (repli). */
    focusVisible: null as boolean | null,
    matches(selector: string): boolean {
      if (el.focusVisible === null)
        throw new Error("sélecteur non pris en charge");
      return selector === ":focus-visible" && el.focusVisible;
    },
    attrs,
    focused: 0,
    getAttribute: (k: string) => attrs.get(k) ?? null,
    setAttribute: (k: string, v: string) => {
      attrs.set(k, v);
    },
    removeAttribute: (k: string) => {
      attrs.delete(k);
    },
    addEventListener(type: string, fn: Listener) {
      const set = listeners.get(type) ?? new Set<Listener>();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: Listener) {
      listeners.get(type)?.delete(fn);
    },
    /** Comme un navigateur : `focus()` sur l'élément qui l'a déjà n'émet rien. */
    hasFocus: false,
    dispatch(type: string, event: unknown) {
      if (type === "focus") el.hasFocus = true;
      if (type === "blur") el.hasFocus = false;
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    focus() {
      el.focused++;
      if (!el.hasFocus) el.dispatch("focus", {});
    },
    get listenerCount(): number {
      let n = 0;
      for (const set of listeners.values()) n += set.size;
      return n;
    },
  };
  return el;
}

/** Canvas factice : une taille CSS, un contexte (ou aucun), la capture du pointeur. */
function fakeCanvas(context: FakeContext | null, cssW = 0, cssH = 0) {
  const captured = new Set<number>();
  const rect = { left: 10, top: 20, width: cssW, height: cssH };
  return Object.assign(fakeElement("canvas"), {
    rect,
    ownerDocument: fakeElement("document"),
    width: 0,
    height: 0,
    context,
    captured,
    getContext: () => context,
    getBoundingClientRect: () => ({ ...rect }),
    setPointerCapture: (id: number) => {
      captured.add(id);
    },
    hasPointerCapture: (id: number) => captured.has(id),
    releasePointerCapture: (id: number) => {
      captured.delete(id);
    },
  });
}
type FakeCanvas = ReturnType<typeof fakeCanvas>;

/** `document` factice (canvas hors écran) et écran ×2. */
function fakePage() {
  const offscreen: FakeCanvas[] = [];
  vi.stubGlobal("document", {
    createElement() {
      const c = fakeCanvas(fakeContext());
      offscreen.push(c);
      return c;
    },
  });
  vi.stubGlobal("devicePixelRatio", 2);
  return offscreen;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const asCanvas = (c: FakeCanvas): HTMLCanvasElement =>
  c as unknown as HTMLCanvasElement;
const asElement = (e: ReturnType<typeof fakeElement>): HTMLElement =>
  e as unknown as HTMLElement;

const sprite = (name: string, color: string) => ({ name, color });

function frameOf(azimuths: number[], distances: number[], selected: number) {
  const f: IPlacementFrame = {
    azimuth: Float64Array.from(azimuths),
    distance: Float64Array.from(distances),
    count: azimuths.length,
    selected,
    focused: false,
    hovered: -1,
    ghost: false,
    ghostAzimuth: 0,
    ghostDistance: 0,
  };
  return f;
}

// ───────────────────────── Peintre ─────────────────────────

describe("PlacementPainter — décor une fois, images sans texte", () => {
  function setup(
    mode: ListeningMode,
    opts: IPlacementPainterOptions = {},
    names = ["Hugo", "Zola", "Sand"],
    w = 400,
    h = 400,
  ) {
    const offscreen = fakePage();
    const main = fakeContext();
    const canvas = fakeCanvas(main, w, h);
    const painter = createPlacementPainter(asCanvas(canvas), opts);
    if (painter === null) throw new Error("peintre absent");
    painter.setMode(mode);
    painter.setSources(names.map((n) => sprite(n, "#6cc4ff")));
    expect(painter.resize()).toBe(true);
    const [back, lit, atlas] = offscreen.map((c) => {
      if (c.context === null) throw new Error("contexte absent");
      return c.context;
    });
    if (!back || !lit || !atlas) throw new Error("trois calques attendus");
    const litCanvas = offscreen[1];
    if (litCanvas === undefined) throw new Error("calque allumé absent");
    const atlasCanvas = offscreen[2];
    return { painter, main, canvas, back, lit, atlas, litCanvas, atlasCanvas };
  }

  it("la première image peint le décor et les vignettes ; les suivantes ne font que copier", () => {
    const { painter, main, canvas, back, lit, atlas } = setup(BINAURAL);
    // Écran ×2 : tampons doublés, dessin en px CSS.
    expect([canvas.width, canvas.height]).toEqual([800, 800]);
    expect(main.of("setTransform")).toEqual([[2, 0, 0, 2, 0, 0]]);
    const frame = frameOf([-15, 40, -60], [1.5, 1, 2], 0);
    painter.paint(frame);
    expect(back.of("fillText").map((a) => a[0])).toEqual([
      "1 m",
      "2 m",
      "DEVANT",
    ]);
    // Trois vignettes : initiale + nom normal + nom gras ; « +1 », « +2 »
    // (les autres d'un groupe) préparés avec elles.
    expect(atlas.of("fillText").map((a) => a[0])).toEqual([
      "H",
      "Hugo",
      "Hugo",
      "+1",
      "Z",
      "Zola",
      "Zola",
      "+2",
      "S",
      "Sand",
      "Sand",
    ]);
    const decor = [back.calls.length, lit.calls.length, atlas.calls.length];
    main.calls.length = 0;
    painter.paint(frame);
    const first = main.calls.map((c) => c.op);
    main.calls.length = 0;
    frame.azimuth[0] = 80;
    frame.distance[0] = 2.2;
    painter.paint(frame);
    const second = main.calls.map((c) => c.op);
    // Rien de repeint hors écran.
    expect([back.calls.length, lit.calls.length, atlas.calls.length]).toEqual(
      decor,
    );
    // Une image : aucun texte, aucune mesure, la même suite d'appels.
    for (const op of ["fillText", "strokeText", "measureText"])
      expect(main.count(op)).toBe(0);
    expect(second).toEqual(first);
    expect(first[0]).toBe("clearRect");
    expect(main.of("drawImage")[0]).toEqual([
      // Le décor entier, en px CSS.
      expect.anything(),
      0,
      0,
      400,
      400,
    ]);
  });

  it("le palet choisi dessus, les autres pâles (moitié d'opacité), noms copiés de l'atlas", () => {
    const { painter, main } = setup(BINAURAL);
    painter.paint(frameOf([-15, 40, -60], [1.5, 1, 2], 1));
    const copies = main.calls.filter((c) => c.op === "drawImage").slice(1);
    // Deux copies par palet (pastille, nom) : 2 pâles puis le choisi.
    expect(copies.map((c) => c.alpha)).toEqual([0.5, 0.5, 0.5, 0.5, 1, 1]);
    // L'anneau blanc du choisi (pas de focus) : un trait, aucun remplissage.
    const g = placementGeometry(400, 400, "binaural");
    const p = pointOf(g, 40, 1, { x: 0, y: 0 });
    const ring = main.calls.find(
      (c) =>
        c.op === "arc" &&
        Math.abs(Number(c.args[0]) - p.x) < 1e-9 &&
        Math.abs(Number(c.args[2]) - (g.puck + g.font * 0.36)) < 1e-9,
    );
    expect(ring).toBeDefined();
    expect(main.count("fill")).toBe(0);
  });

  it("focus au clavier : plein rouge, bord blanc", () => {
    const { painter, main } = setup(BINAURAL);
    const frame = frameOf([30], [1], 0);
    frame.focused = true;
    painter.paint(frame);
    const fills = main.calls.filter((c) => c.op === "fill");
    expect(fills.map((c) => c.fillStyle)).toEqual([PLACEMENT_THEME.focus]);
    const g = placementGeometry(400, 400, "binaural");
    expect(
      main
        .of("arc")
        .some((a) => Math.abs(Number(a[2]) - (g.puck + g.font * 0.62)) < 1e-9),
    ).toBe(true);
    expect(
      main.calls.filter((c) => c.op === "stroke").map((c) => c.strokeStyle),
    ).toEqual([PLACEMENT_THEME.active]);
  });

  it("place d'avant le geste : un rond pointillé, toujours la même liste de pointillés", () => {
    const { painter, main } = setup(BINAURAL);
    const frame = frameOf([30], [1], 0);
    frame.ghost = true;
    frame.ghostAzimuth = -90;
    frame.ghostDistance = 2;
    painter.paint(frame);
    const g = placementGeometry(400, 400, "binaural");
    const ghost = main.calls.find(
      (c) =>
        c.op === "arc" && Math.abs(Number(c.args[2]) - g.puck * 0.8) < 1e-9,
    );
    expect(ghost?.args[0]).toBeCloseTo(g.cx - 2 * g.metre, 9);
    expect(ghost?.args[1]).toBeCloseTo(g.cy, 9);
    const dashed = main.calls.filter(
      (c) => c.op === "stroke" && c.dash.length > 0,
    );
    expect(dashed).toHaveLength(1);
    const before = dashed[0]?.dash;
    main.calls.length = 0;
    painter.paint(frame);
    const again = main.calls.find(
      (c) => c.op === "stroke" && c.dash.length > 0,
    );
    // Le même tableau d'une image à l'autre : rien n'est créé.
    expect(again?.dash).toBe(before);
  });

  it("7.1 : la paire active en blanc (arc + deux pavés allumés), le LFE en pointillé", () => {
    const { painter, main, back, lit } = setup(SEVEN);
    painter.paint(frameOf([55, -100], [1, 1], 0));
    const g = placementGeometry(400, 400, "speakers");
    // L'arc du cercle des enceintes, de R (30°) à SR (90°).
    const arc = main.calls.find(
      (c) => c.op === "arc" && Math.abs(Number(c.args[2]) - g.speakers) < 1e-9,
    );
    expect(arc?.args[3]).toBeCloseTo(((30 - 90) * Math.PI) / 180, 9);
    expect(arc?.args[4]).toBeCloseTo(0, 9);
    if (arc === undefined) throw new Error("arc de la paire absent");
    const after = main.calls.slice(main.calls.indexOf(arc));
    expect(after.find((c) => c.op === "stroke")?.strokeStyle).toBe(
      PLACEMENT_THEME.active,
    );
    // Deux copies du calque allumé, centrées sur R puis SR.
    const lits = main.of("drawImage").slice(1, 3);
    const centre = (a: readonly unknown[]) => [
      Number(a[5]) + Number(a[7]) / 2,
      Number(a[6]) + Number(a[8]) / 2,
    ];
    const exp = (az: number) => [
      g.cx + g.speakers * Math.sin((az * Math.PI) / 180),
      g.cy - g.speakers * Math.cos((az * Math.PI) / 180),
    ];
    // Marge de 4 px autour du pavé : son trait n'est pas coupé.
    expect(Number(lits[0]?.[7])).toBeCloseTo(g.font * 2.7 + 4, 9);
    for (const [i, az] of [30, 90].entries()) {
      const [x, y] = centre(lits[i] ?? []);
      const [ex, ey] = exp(az);
      expect(x).toBeCloseTo(ex ?? 0, 6);
      expect(y).toBeCloseTo(ey ?? 0, 6);
    }
    // Décor : huit pavés ; le LFE tracé en pointillé, les autres pleins.
    const codes = back.calls
      .filter((c) => c.op === "fillText")
      .map((c) => c.args[0]);
    expect(codes).toEqual(
      expect.arrayContaining(["L", "R", "C", "LFE", "BL", "BR", "SL", "SR"]),
    );
    const strokes = back.calls.filter((c) => c.op === "stroke");
    expect(
      strokes.filter(
        (c) => c.dash.length > 0 && c.strokeStyle === PLACEMENT_THEME.faint,
      ),
    ).toHaveLength(1);
    expect(lit.of("fillText").map((a) => a[0])).toHaveLength(8);
  });

  it("stéréo : l'arc avant seul, en pointillé, les deux enceintes à ±30°", () => {
    const { painter, back, main } = setup(STEREO);
    painter.paint(frameOf([20], [1], 0));
    const g = placementGeometry(400, 400, "stereo");
    const arcs = back.calls.filter(
      (c) => c.op === "arc" && Math.abs(Number(c.args[2]) - g.ring) < 1e-9,
    );
    // Rien derrière : deux enceintes n'y rendent rien (D14).
    expect(arcs.map((c) => [c.args[3], c.args[4]])).toEqual([[-Math.PI, 0]]);
    expect(back.of("fillText").map((a) => a[0])).toEqual(["DEVANT", "L", "R"]);
    // Pas de paire mise en évidence en stéréo : aucune copie du calque allumé.
    expect(main.count("drawImage")).toBe(1 + 2);
  });

  it("redessin seulement sur changement : décor (taille, densité, mode, thème), vignettes (noms, couleurs, thème)", () => {
    const { painter, back, atlas, canvas } = setup(BINAURAL);
    const frame = frameOf([0], [1], 0);
    painter.paint(frame);
    const n = () => [back.count("fillText"), atlas.count("fillText")];
    expect(n()).toEqual([3, 11]);
    painter.paint(frame);
    expect(n()).toEqual([3, 11]);
    // Mêmes noms et couleurs, objets neufs : rien (une place passe par l'image).
    painter.setSources([
      sprite("Hugo", "#6cc4ff"),
      sprite("Zola", "#6cc4ff"),
      sprite("Sand", "#6cc4ff"),
    ]);
    painter.paint(frame);
    expect(n()).toEqual([3, 11]);
    painter.setSources([sprite("Verne", "#6fbf73")]);
    painter.paint(frame);
    expect(n()).toEqual([3, 14]);
    painter.setSources([sprite("Verne", "#ff0000")]);
    painter.paint(frame);
    expect(n()).toEqual([3, 17]);
    painter.setTheme({ ...PLACEMENT_THEME, active: "#ff0" });
    painter.paint(frame);
    expect(n()).toEqual([6, 20]);
    // Le mode : le décor seul, les vignettes n'en dépendent pas.
    painter.setMode(STEREO);
    painter.paint(frame);
    expect(n()).toEqual([9, 20]);
    painter.setMode(STEREO);
    painter.paint(frame);
    expect(n()).toEqual([9, 20]);
    // Même taille, même densité : rien.
    expect(painter.resize()).toBe(true);
    painter.paint(frame);
    expect(n()).toEqual([9, 20]);
    canvas.rect.width = 300;
    painter.resize();
    painter.paint(frame);
    expect(n()).toEqual([12, 23]);
    vi.stubGlobal("devicePixelRatio", 1);
    painter.resize();
    painter.paint(frame);
    expect(n()).toEqual([15, 26]);
    expect(canvas.width).toBe(300);
  });

  it("densité bornée : 2 par défaut, `maxPixelRatio` au-delà ; atlas copié à la densité", () => {
    const a = setup(BINAURAL);
    vi.stubGlobal("devicePixelRatio", 3);
    a.canvas.rect.width = 401;
    a.painter.resize();
    expect(a.canvas.width).toBe(802);
    const b = setup(BINAURAL, { maxPixelRatio: 3 });
    vi.stubGlobal("devicePixelRatio", 3);
    b.canvas.rect.width = 401;
    b.painter.resize();
    expect(b.canvas.width).toBe(1203);
    b.painter.paint(frameOf([40], [1], 0));
    // Pastille et nom : source à ×3 (px d'atlas), destination en px CSS.
    for (const a3 of b.main.of("drawImage").slice(1)) {
      expect(Number(a3[3])).toBeCloseTo(3 * Number(a3[7]), 9);
      expect(Number(a3[4])).toBeCloseTo(3 * Number(a3[8]), 9);
    }
  });

  it("le nom : à droite, à gauche, au-dessus devant, au-dessous derrière ; gras pour la choisie ; au pixel", () => {
    const g = placementGeometry(400, 400, "binaural");
    const nameOf = (az: number, selected: number) => {
      const t = setup(BINAURAL, {}, ["Hugo"]);
      t.painter.paint(frameOf([az], [1.5], selected));
      const copies = t.main.of("drawImage");
      const name = copies.at(-1) ?? [];
      const p = pointOf(g, az, 1.5, { x: 0, y: 0 });
      return {
        sx: Number(name[1]),
        x: Number(name[5]),
        y: Number(name[6]),
        w: Number(name[7]),
        h: Number(name[8]),
        px: p.x,
        py: p.y,
      };
    };
    const right = nameOf(90, 0);
    expect(right.x).toBeGreaterThan(right.px + g.puck);
    const left = nameOf(-90, 0);
    expect(left.x + left.w).toBeLessThan(left.px - g.puck);
    const front = nameOf(0, 0);
    expect(front.y + front.h / 2).toBeLessThan(front.py - g.puck);
    expect(Math.abs(front.x + front.w / 2 - front.px)).toBeLessThan(1);
    const behind = nameOf(180, 0);
    expect(behind.y + behind.h / 2).toBeGreaterThan(behind.py + g.puck);
    // La choisie lit la colonne grasse de l'atlas, une pâle la colonne normale.
    expect(right.sx).toBeGreaterThan(nameOf(90, -1).sx);
    // Au pixel d'écran (×2).
    for (const n of [right, left, front, behind]) {
      expect(Number.isInteger(n.x * 2)).toBe(true);
      expect(Number.isInteger(n.y * 2)).toBe(true);
    }
  });

  it("aucun nom ne sort du canvas : azimuts × modes × échelles × formats ; un nom trop long est tronqué", () => {
    const names = [
      "Maupassant",
      "Batterie",
      "Une tranche au nom vraiment très long",
    ];
    for (const mode of [BINAURAL, SEVEN, STEREO])
      for (const textScale of [1, 1.2])
        for (const [w, h] of [
          [400, 400],
          [320, 480],
          [600, 340],
        ] as const) {
          const t = setup(mode, { geometry: { textScale } }, names, w, h);
          // La plus petite marge au bord du canvas, sur tout le balayage.
          let worst = Number.POSITIVE_INFINITY;
          for (let az = -180; az < 180; az += 10)
            for (const d of [1, 2.5]) {
              t.main.calls.length = 0;
              t.painter.paint(frameOf([az, az + 120, az + 240], [d, d, d], 0));
              const copies = t.main.of("drawImage");
              for (let k = 1; k < copies.length; k++) {
                const c = copies[k] ?? [];
                const x = Number(c[5]);
                const y = Number(c[6]);
                worst = Math.min(
                  worst,
                  x,
                  y,
                  w - x - Number(c[7]),
                  h - y - Number(c[8]),
                );
              }
            }
          expect(worst).toBeGreaterThanOrEqual(-0.01);
          const shown = t.atlas.of("fillText").map((a) => String(a[0]));
          expect(shown.some((n) => n.endsWith("…"))).toBe(true);
          expect(shown).not.toContain(names[2]);
        }
  });

  /** Les noms copiés de l'atlas (x, y, largeur, hauteur, px CSS) dans l'ordre de l'image. */
  const nameRects = (t: ReturnType<typeof setup>) =>
    t.main.calls
      .filter(
        (c) =>
          c.op === "drawImage" &&
          c.args[0] === t.atlasCanvas &&
          Number(c.args[1]) > 0,
      )
      .map((c) => ({
        x: Number(c.args[5]),
        y: Number(c.args[6]),
        w: Number(c.args[7]),
        h: Number(c.args[8]),
      }));
  /** Deux rectangles se recouvrent-ils (au-delà du pixel d'écran) ? */
  const overlap = (
    a: { x: number; y: number; w: number; h: number },
    b: { x: number; y: number; w: number; h: number },
  ) =>
    a.x < b.x + b.w - 1 &&
    b.x < a.x + a.w - 1 &&
    a.y < b.y + b.h - 1 &&
    b.y < a.y + a.h - 1;

  /** Largeur d'un texte au corps de la police posée (≈ 0,6 em par signe, gras). */
  const realistic = (cx: FakeContext) => {
    cx.measureText = (text: string) => {
      const px = Number(/(\d+(?:\.\d+)?)px/.exec(cx.font)?.[1] ?? 10);
      return { width: text.length * px * 0.6 };
    };
  };
  /** Les pavés d'enceinte du décor (gauche, haut, droite, bas), lus sur leurs `arcTo`. */
  const speakerRects = (back: FakeContext) => {
    const arcs = back.of("arcTo");
    const out: { x: number; y: number; w: number; h: number }[] = [];
    for (let k = 0; k + 3 < arcs.length; k += 4) {
      const first = arcs[k] ?? [];
      const third = arcs[k + 2] ?? [];
      const x = Number(third[0]);
      const y = Number(first[1]);
      out.push({ x, y, w: Number(first[0]) - x, h: Number(first[3]) - y });
    }
    return out;
  };

  // Le Blues multipiste : onze pistes, toutes au même endroit tant qu'on ne les place pas.
  const BLUES = [
    "Grosse caisse",
    "Caisse claire",
    "Tom",
    "Overheads",
    "Basse",
    "Guitare acoustique",
    "Dobro",
    "Guitare électrique",
    "Violon",
    "Piano",
    "Voix",
  ];
  /**
   * Les noms copiés de l'atlas, lus : le texte peint dans la source copiée
   * (`+N` compris), gras ou non, et la place à l'écran (px CSS, ×2).
   */
  const labelsOf = (t: ReturnType<typeof setup>) => {
    // L'atlas en service : depuis son dernier effacement.
    const from = t.atlas.calls.findLastIndex((c) => c.op === "clearRect");
    const texts = t.atlas.calls
      .slice(from)
      .filter((c) => c.op === "fillText")
      .map((c) => c.args);
    return t.main.calls
      .filter(
        (c) =>
          c.op === "drawImage" &&
          c.args[0] === t.atlasCanvas &&
          Number(c.args[1]) > 0,
      )
      .map((c) => {
        const sx = Number(c.args[1]) / 2;
        const sy = Number(c.args[2]) / 2;
        const w = Number(c.args[7]);
        const h = Number(c.args[8]);
        const hit = texts.find(
          (a) =>
            Number(a[1]) > sx &&
            Number(a[1]) < sx + w &&
            Number(a[2]) > sy &&
            Number(a[2]) < sy + h,
        );
        const first = hit?.[0];
        const text = typeof first === "string" ? first : "";
        // Le gras : la colonne la plus à droite des deux du même nom.
        const xs = texts
          .filter((a) => a[0] === text && Number(a[2]) === Number(hit?.[2]))
          .map((a) => Number(a[1]));
        return {
          text,
          bold: xs.length === 2 && Number(hit?.[1]) === Math.max(...xs),
          alpha: c.alpha,
          x: Number(c.args[5]),
          y: Number(c.args[6]),
          w,
          h,
        };
      });
  };
  /** Les palets copiés (colonne 0 de l'atlas) : leur centre, px CSS. */
  const pucksOf = (t: ReturnType<typeof setup>) =>
    t.main.calls
      .filter(
        (c) =>
          c.op === "drawImage" &&
          c.args[0] === t.atlasCanvas &&
          Number(c.args[1]) === 0,
      )
      .map((c) => ({
        x: Number(c.args[5]) + Number(c.args[7]) / 2,
        y: Number(c.args[6]) + Number(c.args[8]) / 2,
        alpha: c.alpha,
        /** La rangée de l'atlas : la tranche. */
        row: Number(c.args[2]),
      }));

  it("groupe : un seul nom pour des palets confondus — la choisie si elle en est, sinon le premier — suivi de « +N » ; chaque palet à sa place, la choisie dessus", () => {
    const t = setup(SEVEN, {}, BLUES);
    const same = BLUES.map(() => 0);
    const one = BLUES.map(() => 1);
    t.painter.paint(frameOf(same, one, -1));
    let shown = labelsOf(t);
    expect(shown.map((l) => [l.text, l.bold])).toEqual([
      ["Grosse caisse", false],
      ["+10", false],
    ]);
    // « +N » collé au nom, même rangée d'écran.
    const [name, plus] = shown;
    expect(plus?.x).toBe((name?.x ?? 0) + (name?.w ?? 0));
    expect(plus?.y).toBe(name?.y);
    // Onze palets copiés, tous au même point.
    const pucks = pucksOf(t);
    expect(pucks).toHaveLength(11);
    expect(new Set(pucks.map((p) => `${p.x},${p.y}`)).size).toBe(1);
    // Le palet du nom (le premier) dessus : copié en dernier.
    expect(pucks.at(-1)?.row).toBe(0);
    // La Basse choisie : son nom, en gras, et le palet choisi en dernier, plein.
    t.main.calls.length = 0;
    t.painter.paint(frameOf(same, one, 4));
    shown = labelsOf(t);
    expect(shown.map((l) => [l.text, l.bold, l.alpha])).toEqual([
      ["Basse", true, 1],
      ["+10", false, 1],
    ]);
    expect(pucksOf(t).at(-1)?.alpha).toBe(1);
    expect(pucksOf(t).at(0)?.alpha).toBe(0.5);
    // Deux groupes : la Basse avec deux autres, et huit ailleurs.
    const azs: number[] = BLUES.map((_, k) =>
      k === 4 || k === 9 || k === 10 ? -40 : 50,
    );
    t.main.calls.length = 0;
    t.painter.paint(frameOf(azs, one, 9));
    shown = labelsOf(t);
    expect(shown.map((l) => l.text)).toEqual([
      "Grosse caisse",
      "+7",
      "Piano",
      "+2",
    ]);
    expect(t.painter.crowd(frameOf(azs, one, 9), 9)).toBe(2);
    expect(t.painter.crowd(frameOf(azs, one, 9), 0)).toBe(7);
    // Une source qui quitte le groupe : recalculé (rien d'ancien ne reste).
    azs[10] = 150;
    t.main.calls.length = 0;
    t.painter.paint(frameOf(azs, one, 9));
    expect(labelsOf(t).map((l) => l.text)).toEqual([
      "Grosse caisse",
      "+7",
      "Voix",
      "Piano",
      "+1",
    ]);
  });

  it("groupe : jamais coupé, et devant la tête son nom reste devant — confondus et en arc, modes × échelles × formats", () => {
    let checked = 0;
    const bad: string[] = [];
    for (const mode of [BINAURAL, SEVEN, STEREO])
      for (const textScale of [1, 1.2])
        for (const [w, h] of [
          [400, 400],
          [320, 480],
          [600, 340],
        ] as const) {
          const t = setup(mode, { geometry: { textScale } }, BLUES, w, h);
          const geo = placementGeometry(w, h, mode.mode, { textScale });
          for (const az of [-150, -90, -60, -30, 0, 20, 60, 90, 180])
            for (const spread of [0, 2, 7, 12])
              for (const sel of [-1, 0, 4]) {
                t.main.calls.length = 0;
                // En arc autour de `az` (le rangement « Arc » de la console).
                const azs = BLUES.map((_, k) => az + (k - 5) * spread);
                const ds = BLUES.map(() => 1.2);
                t.painter.paint(frameOf(azs, ds, sel));
                const where = `${mode.mode} ×${textScale} ${w}×${h} ${az}° ±${spread} sel ${sel}`;
                const front = azs.every((a) => Math.abs(a) <= 60);
                for (const l of labelsOf(t)) {
                  if (
                    l.x < -0.01 ||
                    l.y < -0.01 ||
                    l.x + l.w > w + 0.01 ||
                    l.y + l.h > h + 0.01
                  )
                    bad.push(`${where} : ${l.text} coupé`);
                  if (front && l.y + l.h / 2 >= geo.cy)
                    bad.push(`${where} : ${l.text} derrière la tête`);
                }
                checked++;
              }
        }
    expect(bad).toEqual([]);
    expect(checked).toBe(3 * 2 * 3 * 9 * 4 * 3);
  });

  it("groupes voisins : le second nom s'écarte d'une ligne vers l'extérieur (au-dessus devant, au-dessous derrière), sinon ils se chevauchent", () => {
    const geo = placementGeometry(400, 400, "binaural");
    const line = geo.font * 1.6;
    /** Deux palets de part et d'autre de `az`, à `d` m, juste plus loin qu'un diamètre. */
    const pairAt = (az: number, d: number, selected = -1) => {
      let half = 0;
      for (
        let a = pointOf(geo, az, d, { x: 0, y: 0 }),
          b = pointOf(geo, az, d, { x: 0, y: 0 });
        Math.hypot(a.x - b.x, a.y - b.y) <= 2.1 * geo.puck;
        half += 0.25
      ) {
        a = pointOf(geo, az - half, d, { x: 0, y: 0 });
        b = pointOf(geo, az + half, d, { x: 0, y: 0 });
      }
      return frameOf([az - half, az + half], [d, d], selected);
    };
    // Dans l'axe : deux groupes, deux noms à la même hauteur avant l'écart.
    for (const [az, out] of [
      [0, -1],
      [180, 1],
    ] as const) {
      const t = setup(BINAURAL, {}, ["Basse", "Piano"]);
      t.painter.paint(pairAt(az, 1.6));
      const [a, b] = labelsOf(t);
      // Une ligne de texte (1,6 corps), au pixel d'écran près.
      expect(((b?.y ?? 0) - (a?.y ?? 0)) * out).toBeCloseTo(line, 0);
      expect(t.painter.crowd(pairAt(az, 1.6), 0)).toBe(0);
    }
    // La choisie ne bouge pas : c'est l'autre qui s'écarte.
    const t = setup(BINAURAL, {}, ["Basse", "Piano"]);
    t.painter.paint(pairAt(0, 1.6, 1));
    const shown = labelsOf(t);
    expect(shown.map((l) => l.text)).toEqual(["Basse", "Piano"]);
    expect((shown[1]?.y ?? 0) - (shown[0]?.y ?? 0)).toBeCloseTo(line, 0);
    // Pas de ligne libre au bord du canvas : le nom reste (chevauchement).
    for (let d = 1.6; d < 4; d += 0.05) {
      t.main.calls.length = 0;
      t.painter.paint(pairAt(0, d));
      const [a, b] = labelsOf(t);
      if ((a?.y ?? 0) - line >= 0) continue;
      expect(b?.y).toBe(a?.y);
      return;
    }
    throw new Error("aucun nom contre le bord");
  });

  it("groupes : aucun objet créé par image ; recalculés quand une place, la taille ou le mode change", () => {
    const t = setup(BINAURAL, {}, ["Basse", "Guitare", "Piano"]);
    const frame = frameOf([0, 0, 0], [1, 1, 1], 1);
    t.painter.paint(frame);
    const atlasCalls = t.atlas.calls.length;
    t.main.calls.length = 0;
    t.painter.paint(frame);
    const first = t.main.calls.map((c) => c.op);
    t.main.calls.length = 0;
    frame.azimuth[2] = 1;
    t.painter.paint(frame);
    expect(t.main.calls.map((c) => c.op)).toEqual(first);
    expect(t.atlas.calls.length).toBe(atlasCalls);
    for (const op of ["fillText", "strokeText", "measureText"])
      expect(t.main.count(op)).toBe(0);
    // Derrière : en stéréo, replié devant, sur les deux autres.
    frame.azimuth[2] = 180;
    t.main.calls.length = 0;
    t.painter.paint(frame);
    expect(labelsOf(t).map((l) => l.text)).toEqual(["Piano", "Guitare", "+1"]);
    t.painter.setMode(STEREO);
    t.main.calls.length = 0;
    t.painter.paint(frame);
    expect(labelsOf(t).map((l) => l.text)).toEqual(["Guitare", "+2"]);
    // Plus grand : palets et noms où les mettrait un peintre neuf.
    t.canvas.rect.width = 600;
    t.canvas.rect.height = 600;
    t.painter.resize();
    t.main.calls.length = 0;
    t.painter.paint(frame);
    const fresh = setup(STEREO, {}, ["Basse", "Guitare", "Piano"], 600, 600);
    fresh.painter.paint(frame);
    expect(labelsOf(t)).toEqual(labelsOf(fresh));
    expect(pucksOf(t)).toEqual(pucksOf(fresh));
  });

  it('noms des enceintes (`speakerLabels: "name"`) : la table des libellés — « Surround » en 5.1, « Latéral » en 7.1 —, pavés entiers, distincts, dans le canvas', () => {
    for (const layout of ["5.1", "7.1"] as const)
      for (const textScale of [1, 1.2])
        for (const [w, h] of [
          [400, 400],
          [320, 480],
          [600, 340],
          [900, 900],
        ] as const) {
          const offscreen = fakePage();
          const main = fakeContext();
          const painter = createPlacementPainter(
            asCanvas(fakeCanvas(main, w, h)),
            { speakerLabels: "name", geometry: { textScale } },
          );
          if (painter === null) throw new Error("peintre absent");
          const back = offscreen[0]?.context;
          if (back === undefined || back === null)
            throw new Error("décor absent");
          realistic(back);
          painter.setMode({ mode: "speakers", layout });
          painter.setSources([sprite("Hugo", "#6cc4ff")]);
          painter.resize();
          painter.paint(frameOf([30], [1], 0));
          const texts = back.of("fillText").map((a) => String(a[0]));
          expect(texts).toEqual(
            expect.arrayContaining([
              "Avant",
              "gauche",
              "droit",
              "Centre",
              "Caisson",
            ]),
          );
          expect(texts).toContain(layout === "5.1" ? "Surround" : "Latéral");
          expect(texts).not.toContain(
            layout === "5.1" ? "Latéral" : "Surround",
          );
          for (const code of ["L", "SR", "LFE"])
            expect(texts).not.toContain(code);
          const rects = speakerRects(back);
          expect(rects.length).toBe(layout === "5.1" ? 6 : 8);
          for (let i = 0; i < rects.length; i++) {
            const a = rects[i] ?? { x: 0, y: 0, w: 0, h: 0 };
            expect(a.x).toBeGreaterThanOrEqual(0);
            expect(a.y).toBeGreaterThanOrEqual(0);
            expect(a.x + a.w).toBeLessThanOrEqual(w);
            expect(a.y + a.h).toBeLessThanOrEqual(h);
            for (let j = i + 1; j < rects.length; j++)
              expect(
                overlap(a, rects[j] ?? { x: 0, y: 0, w: 0, h: 0 }),
                `${layout} ×${textScale} ${w}×${h} : pavés ${i} et ${j}`,
              ).toBe(false);
          }
        }
    // Un nom long d'application : le pavé reste entier dans le canvas.
    const offscreen = fakePage();
    const long = createPlacementPainter(
      asCanvas(fakeCanvas(fakeContext(), 300, 300)),
      {
        speakerLabels: "name",
        labels: {
          ...PLACEMENT_LABELS_FR,
          speakerMarks: {
            SL: "Enceinte d'effets latérale gauche",
            SR: "Enceinte d'effets latérale droite",
          },
        },
      },
    );
    const longBack = offscreen[0]?.context;
    if (long === null || longBack === undefined || longBack === null)
      throw new Error("peintre absent");
    realistic(longBack);
    long.setMode(SEVEN);
    long.setSources([sprite("Hugo", "#6cc4ff")]);
    long.resize();
    long.paint(frameOf([30], [1], 0));
    for (const r of speakerRects(longBack)) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(300);
    }
    // Par défaut : les codes, comme avant.
    const t = setup(SEVEN);
    t.painter.paint(frameOf([30], [1], 0));
    expect(t.back.of("fillText").map((a) => String(a[0]))).toEqual(
      expect.arrayContaining(["L", "R", "C", "LFE", "SL", "SR", "BL", "BR"]),
    );
  });

  it("noms des enceintes : une table d'application (une autre langue), une liste d'enceintes sans nom de disposition", () => {
    const labels: IPlacementLabels = {
      ...PLACEMENT_LABELS_FR,
      speakerMarks: {
        L: "Front\nleft",
        "5.1/SL": "Surround\nleft",
        SL: "Side\nleft",
      },
    };
    const run = (layout: "5.1" | "7.1" | readonly ISpeaker[]) => {
      const t = setup(
        { mode: "speakers", layout },
        { labels, speakerLabels: "name" },
      );
      t.painter.paint(frameOf([30], [1], 0));
      return t.back.of("fillText").map((a) => String(a[0]));
    };
    expect(run("5.1")).toEqual(
      expect.arrayContaining(["Front", "left", "Surround", "R"]),
    );
    expect(run("7.1")).toEqual(expect.arrayContaining(["Side", "BL"]));
    // Une liste : pas de clé `disposition/code`, la clé du code seule.
    expect(run(SPEAKER_LAYOUTS["5.1"])).toEqual(
      expect.arrayContaining(["Side"]),
    );
  });

  it("source qui parle (`active`) : deux anneaux à sa couleur sous les palets ; sans `active`, rien", () => {
    const t = setup(BINAURAL, {}, ["Hugo", "Zola", "Sand"]);
    t.painter.setSources([
      sprite("Hugo", "#6cc4ff"),
      sprite("Zola", "#d9a441"),
      sprite("Sand", "#9b7fd4"),
    ]);
    const frame = frameOf([-15, 40, -60], [1.5, 1, 2], 0);
    t.main.calls.length = 0;
    t.painter.paint(frame);
    const quiet = t.main.calls.length;
    t.main.calls.length = 0;
    frame.active = new Uint8Array([0, 1, 0]);
    t.painter.paint(frame);
    const rings = t.main.calls.filter(
      (c) => c.op === "stroke" && c.strokeStyle === "#d9a441",
    );
    expect(rings.map((c) => c.alpha)).toEqual([0.95, 0.45]);
    const g = placementGeometry(400, 400, "binaural");
    const p = pointOf(g, 40, 1, { x: 0, y: 0 });
    const radii = t.main
      .of("arc")
      .filter((a) => Math.abs(Number(a[0]) - p.x) < 1e-9)
      .map((a) => Number(a[2]));
    expect(radii).toEqual(
      expect.arrayContaining([g.puck + g.font * 0.95, g.puck + g.font * 1.45]),
    );
    // Coût : deux cercles de plus (chemin, arc, trait), ni texte ni repeint.
    expect(t.main.calls.length - quiet).toBe(6);
    for (const op of ["fillText", "measureText"])
      expect(t.main.count(op)).toBe(0);
    // Les anneaux passent sous les palets : avant la première copie de vignette.
    const firstRing = t.main.calls.findIndex(
      (c) => c.strokeStyle === "#d9a441",
    );
    const firstPuck = t.main.calls.findIndex(
      (c) => c.op === "drawImage" && c.args[0] === t.atlasCanvas,
    );
    expect(firstRing).toBeLessThan(firstPuck);
  });

  it("stéréo : une place derrière se montre repliée sur l'avant", () => {
    const { painter, main } = setup(STEREO, {}, ["Hugo"]);
    painter.paint(frameOf([150], [1], 0));
    const g = placementGeometry(400, 400, "stereo");
    const p = pointOf(g, 30, 1, { x: 0, y: 0 });
    const puckCopy = main.of("drawImage")[1] ?? [];
    expect(Number(puckCopy[5]) + Number(puckCopy[7]) / 2).toBeCloseTo(p.x, 0);
    expect(Number(puckCopy[6]) + Number(puckCopy[8]) / 2).toBeCloseTo(p.y, 0);
  });

  it("calque allumé : dimensionné sur enceintes seulement", () => {
    const t = setup(BINAURAL);
    t.painter.paint(frameOf([0], [1], 0));
    expect(t.lit.count("fillText")).toBe(0);
    expect([t.litCanvas.width, t.litCanvas.height]).toEqual([1, 1]);
    t.painter.setMode(SEVEN);
    t.painter.paint(frameOf([0], [1], 0));
    expect(t.lit.count("fillText")).toBe(8);
    expect(t.litCanvas.width).toBe(800);
  });

  it("LFE : à part, plus près de la tête (14° à droite, 0,66 du cercle des enceintes)", () => {
    const { painter, back } = setup(SEVEN);
    painter.paint(frameOf([0], [1], 0));
    const g = placementGeometry(400, 400, "speakers");
    const lfe = back.of("fillText").find((a) => a[0] === "LFE") ?? [];
    const r = g.speakers * 0.66;
    expect(Number(lfe[1])).toBeCloseTo(
      g.cx + r * Math.sin((14 * Math.PI) / 180),
      6,
    );
  });

  it("stéréo : les points pâles derrière aussi se montrent repliés", () => {
    const { painter, main } = setup(STEREO, {}, ["Hugo", "Zola"]);
    painter.paint(frameOf([0, 150], [1, 1], 0));
    const g = placementGeometry(400, 400, "stereo");
    const p = pointOf(g, 30, 1, { x: 0, y: 0 });
    const pale = main.of("drawImage")[1] ?? [];
    expect(Number(pale[5]) + Number(pale[7]) / 2).toBeCloseTo(p.x, 0);
    expect(Number(pale[6]) + Number(pale[8]) / 2).toBeCloseTo(p.y, 0);
  });

  it("enceinte haute : en pointillé comme le LFE (elle ne reçoit rien), jamais allumée", () => {
    const { painter, back, main } = setup({
      mode: "speakers",
      layout: [
        { channel: 0, azimuth: -30, label: "L" },
        { channel: 1, azimuth: 30, label: "R" },
        { channel: 2, azimuth: 0, lfe: true, label: "LFE" },
        { channel: 3, azimuth: 30, elevation: 45, label: "TR" },
      ],
    });
    painter.paint(frameOf([30], [1], 0));
    const dashed = back.calls.filter(
      (c) =>
        c.op === "stroke" &&
        c.dash.length > 0 &&
        c.strokeStyle === PLACEMENT_THEME.faint,
    );
    expect(dashed).toHaveLength(2);
    expect(main.of("drawImage").length).toBe(1 + 2 + 2);
  });

  it("disposition refusée depuis le casque : le décor repeint reste celui du casque", () => {
    const { painter, back } = setup(BINAURAL);
    painter.paint(frameOf([0], [1], 0));
    expect(() => painter.setMode({ mode: "speakers", layout: [] })).toThrow(
      SpatialError,
    );
    painter.setTheme(PLACEMENT_THEME);
    back.calls.length = 0;
    painter.paint(frameOf([0], [1], 0));
    expect(back.of("fillText").map((a) => a[0])).toEqual([
      "1 m",
      "2 m",
      "DEVANT",
    ]);
  });

  it("sans surface après coup : plus de géométrie, plus d'image", () => {
    const { painter, canvas, main } = setup(BINAURAL);
    canvas.rect.width = 0;
    expect(painter.resize()).toBe(false);
    expect(painter.geometry).toBeNull();
    main.calls.length = 0;
    painter.paint(frameOf([0], [1], 0));
    expect(main.calls).toEqual([]);
  });

  it("disposition refusée : `SpatialError`, et le fond en place ne change pas", () => {
    const { painter } = setup(SEVEN);
    expect(() =>
      painter.setMode({
        mode: "speakers",
        layout: [
          { channel: 0, azimuth: 30 },
          { channel: 0, azimuth: -30 },
        ],
      }),
    ).toThrow(SpatialError);
    expect(painter.speakers).toBe(SPEAKER_LAYOUTS["7.1"]);
    expect(painter.geometry?.backdrop).toBe("speakers");
  });

  it("sans contexte 2D, ou sans surface : rien", () => {
    fakePage();
    expect(
      createPlacementPainter(asCanvas(fakeCanvas(null, 400, 400))),
    ).toBeNull();
    const painter = createPlacementPainter(
      asCanvas(fakeCanvas(fakeContext(), 0, 0)),
    );
    expect(painter?.resize()).toBe(false);
    expect(painter?.geometry).toBeNull();
  });
});

// ───────────────────────── Contrôleur ─────────────────────────

describe("PlacementController — gestes, clavier, ARIA", () => {
  const SOURCES: readonly IPlacementSource[] = [
    { id: "hugo", name: "Hugo", color: "#6cc4ff", position: at(-15, 1.5, 10) },
    { id: "zola", name: "Zola", color: "#d9a441", position: at(-60, 1.5) },
    { id: "sand", name: "Sand", color: "#9b7fd4", position: at(90, 1) },
  ];

  function setup(
    mode: ListeningMode = BINAURAL,
    extra: Partial<IPlacementControllerOptions> = {},
    withSliders = true,
    withAzimuth = false,
  ) {
    const offscreen = fakePage();
    const main = fakeContext();
    const canvas = fakeCanvas(main, 400, 400);
    const azimuthEl = fakeElement("azimuth");
    const distanceEl = fakeElement("distance");
    const elevationEl = fakeElement("elevation");
    elevationEl.setAttribute("aria-label", "Élévation");
    const frames = new Map<number, () => void>();
    let requested = 0;
    let cancelled = 0;
    const placed: [string, IPlacementPatch][] = [];
    const patches: IPlacementPatch[] = [];
    const selected: string[] = [];
    const controller = createPlacementController(
      {
        canvas: asCanvas(canvas),
        ...(withAzimuth ? { azimuth: asElement(azimuthEl) } : {}),
        ...(withSliders
          ? {
              distance: asElement(distanceEl),
              elevation: asElement(elevationEl),
            }
          : {}),
      },
      {
        mode,
        sources: SOURCES,
        selected: "hugo",
        onPlace: (id, patch) => {
          patches.push(patch);
          placed.push([id, { ...patch }]);
        },
        onSelect: (id) => selected.push(id),
        requestFrame: (draw) => {
          requested++;
          frames.set(requested, draw);
          return requested;
        },
        cancelFrame: (id) => {
          if (frames.delete(id)) cancelled++;
        },
        ...extra,
      },
    );
    if (controller === null) throw new Error("contrôleur absent");
    const flush = () => {
      const due = [...frames.values()];
      frames.clear();
      for (const f of due) f();
      return due.length;
    };
    flush();
    const geo = placementGeometry(400, 400, mode.mode);
    /** Coordonnées CLIENT d'une position (le canvas est à 10, 20). */
    const client = (azimuth: number, distance: number) => {
      const p = pointOf(geo, azimuth, distance, { x: 0, y: 0 });
      return { clientX: p.x + 10, clientY: p.y + 20 };
    };
    let time = 1_000;
    const pointer = (
      type: string,
      where: { clientX: number; clientY: number },
      more: {
        pointerType?: string;
        dt?: number;
        pointerId?: number;
        buttons?: number;
      } = {},
    ) => {
      time += more.dt ?? 1_000;
      const e = {
        ...where,
        pointerId: more.pointerId ?? 7,
        pointerType: more.pointerType ?? "mouse",
        button: 0,
        buttons: more.buttons ?? (type === "pointerup" ? 0 : 1),
        timeStamp: time,
        prevented: false,
        preventDefault() {
          e.prevented = true;
        },
      };
      canvas.dispatch(type, e);
      return e;
    };
    const key = (
      el: ReturnType<typeof fakeElement> | FakeCanvas,
      k: string,
      shiftKey = false,
    ) => {
      const e = {
        key: k,
        shiftKey,
        prevented: false,
        preventDefault() {
          e.prevented = true;
        },
      };
      el.dispatch("keydown", e);
      return e;
    };
    return {
      controller,
      canvas,
      main,
      azimuthEl,
      distanceEl,
      elevationEl,
      placed,
      patches,
      selected,
      flush,
      client,
      pointer,
      key,
      geo,
      offscreen,
      get requested() {
        return requested;
      },
      get cancelled() {
        return cancelled;
      },
    };
  }

  it("ARIA posé à l'attache : trois curseurs, valeurs en clair, nom gardé s'il existe", () => {
    const t = setup(BINAURAL);
    const a = t.canvas.attrs;
    expect(a.get("role")).toBe("slider");
    expect(a.get("tabindex")).toBe("0");
    expect(a.get("aria-label")).toBe("Direction");
    expect([a.get("aria-valuemin"), a.get("aria-valuemax")]).toEqual([
      "-180",
      "180",
    ]);
    expect(a.get("aria-valuenow")).toBe("-15");
    expect(a.get("aria-valuetext")).toBe("15° à gauche, 1,5 m");
    expect(t.canvas.style.touchAction).toBe("none");
    const d = t.distanceEl.attrs;
    expect([
      d.get("role"),
      d.get("aria-label"),
      d.get("aria-valuenow"),
    ]).toEqual(["slider", "Distance", "1.5"]);
    expect(d.get("aria-valuetext")).toBe("1,5 m");
    expect([d.get("aria-valuemin"), d.get("aria-valuemax")]).toEqual([
      "0.5",
      "2.5",
    ]);
    const e = t.elevationEl.attrs;
    expect(e.get("aria-label")).toBe("Élévation");
    expect([e.get("aria-valuemin"), e.get("aria-valuemax")]).toEqual([
      "-90",
      "90",
    ]);
    expect(e.get("aria-valuetext")).toBe("10° au-dessus");
    expect(e.get("aria-orientation")).toBe("vertical");
    expect(e.get("aria-disabled")).toBe("false");
  });

  it("sur enceintes : hauteur réglable en 7.1 (D23), grisée sur une paire seule (valeur gardée), la paire dans le texte ; en stéréo, l'arc avant", () => {
    const t = setup(SEVEN);
    expect(t.elevationEl.attrs.get("aria-disabled")).toBe("false");
    expect(t.elevationEl.attrs.get("aria-valuenow")).toBe("10");
    expect(t.canvas.attrs.get("aria-valuetext")).toBe(
      "15° à gauche, 1,5 m, entre avant gauche et centre",
    );
    t.controller.setMode(PAIR);
    expect(t.elevationEl.attrs.get("aria-disabled")).toBe("true");
    expect(t.elevationEl.attrs.get("aria-valuenow")).toBe("10");
    t.controller.setMode(STEREO);
    expect(t.canvas.attrs.get("aria-valuemin")).toBe("-90");
    expect(t.canvas.attrs.get("aria-valuetext")).toBe("15° à gauche, 1,5 m");
    expect(t.elevationEl.attrs.get("aria-disabled")).toBe("true");
    t.controller.setMode(BINAURAL);
    expect(t.elevationEl.attrs.get("aria-disabled")).toBe("false");
  });

  it("glisser au casque : capture, demandes réutilisées (azimut ET distance), une image par lot, ARIA à la fin", () => {
    const t = setup(BINAURAL);
    const down = t.pointer("pointerdown", t.client(-15, 1.5));
    expect(down.prevented).toBe(true);
    expect(t.canvas.captured.has(7)).toBe(true);
    expect(t.canvas.focused).toBe(1);
    t.pointer("pointermove", t.client(90, 2), { dt: 5 });
    t.pointer("pointermove", t.client(120, 2.2), { dt: 5 });
    expect(t.placed).toEqual([
      ["hugo", { azimuth: 90, distance: 2 }],
      ["hugo", { azimuth: 120, distance: 2.2 }],
    ]);
    // Le même objet d'un mouvement à l'autre : aucune allocation.
    expect(t.patches[0]).toBe(t.patches[1]);
    // Pendant le geste, l'ARIA ne bouge pas ; une seule image demandée.
    expect(t.canvas.attrs.get("aria-valuenow")).toBe("-15");
    expect(t.flush()).toBe(1);
    // Même place : rien d'émis.
    t.pointer("pointermove", t.client(120, 2.2), { dt: 5 });
    expect(t.placed).toHaveLength(2);
    t.pointer("pointerup", t.client(120, 2.2), { dt: 5 });
    expect(t.canvas.captured.size).toBe(0);
    expect(t.canvas.attrs.get("aria-valuetext")).toBe("120° à droite, 2,2 m");
    // Le geste fini, la place d'avant reste : on peut l'annuler.
    expect(t.controller.canUndo).toBe(true);
    expect(t.controller.undo()).toBe(true);
    expect(t.placed.at(-1)).toEqual([
      "hugo",
      { azimuth: -15, distance: 1.5, elevation: 10 },
    ]);
    expect(t.controller.canUndo).toBe(false);
    expect(t.controller.undo()).toBe(false);
    // Un mouvement après le geste : rien.
    t.pointer("pointermove", t.client(0, 1), { dt: 5 });
    expect(t.placed).toHaveLength(3);
  });

  it("glisser sur enceintes : le palet tourne, la distance ne change pas", () => {
    const t = setup(SEVEN);
    t.pointer("pointerdown", t.client(-15, 1.5));
    // Au plus près de la tête, puis tout au bord : l'azimut seul.
    const geo = t.geo;
    t.pointer(
      "pointermove",
      { clientX: geo.cx + 10 + 30, clientY: geo.cy + 20 },
      { dt: 5 },
    );
    t.pointer("pointermove", t.client(-135, 2.4), { dt: 5 });
    expect(t.placed).toEqual([
      ["hugo", { azimuth: 90 }],
      ["hugo", { azimuth: -135 }],
    ]);
    t.pointer("pointerup", t.client(-135, 2.4), { dt: 5 });
    expect(t.canvas.attrs.get("aria-valuetext")).toBe(
      "135° à gauche, 1,5 m, entre arrière gauche et latéral gauche",
    );
  });

  it("glisser en stéréo : derrière se replie sur l'avant", () => {
    const t = setup(STEREO);
    t.pointer("pointerdown", t.client(-15, 1.5));
    t.pointer("pointermove", t.client(150, 1.5), { dt: 5 });
    expect(t.placed).toEqual([["hugo", { azimuth: 30 }]]);
  });

  it("toucher : la portée est plus large qu'à la souris", () => {
    const t = setup(BINAURAL);
    const p = t.client(-15, 1.5);
    const off = {
      clientX: p.clientX + t.geo.puck + t.geo.font,
      clientY: p.clientY,
    };
    t.pointer("pointerdown", off);
    expect(t.canvas.captured.size).toBe(0);
    t.pointer("pointerdown", off, { pointerType: "touch" });
    expect(t.canvas.captured.has(7)).toBe(true);
  });

  it("appui loin de tout palet, ou bouton droit : rien", () => {
    const t = setup(BINAURAL);
    const e = t.pointer("pointerdown", t.client(150, 0.6));
    expect(e.prevented).toBe(false);
    expect(t.canvas.captured.size).toBe(0);
    const right = {
      ...t.client(-15, 1.5),
      pointerId: 7,
      pointerType: "mouse",
      button: 2,
      timeStamp: 99_999,
      preventDefault: () => undefined,
    };
    t.canvas.dispatch("pointerdown", right);
    expect(t.canvas.captured.size).toBe(0);
    expect(t.placed).toEqual([]);
    expect(t.selected).toEqual([]);
  });

  it("clic sur un point pâle : `onSelect`, sans déplacer ; deux clics dessus ne le ramènent pas devant", () => {
    const t = setup(BINAURAL);
    t.pointer("pointerdown", t.client(-60, 1.5));
    t.pointer("pointerdown", t.client(-60, 1.5), { dt: 100 });
    expect(t.selected).toEqual(["zola", "zola"]);
    expect(t.placed).toEqual([]);
    // L'application change de tranche : l'ARIA suit.
    t.controller.select("zola");
    expect(t.controller.selected).toBe("zola");
    expect(t.canvas.attrs.get("aria-valuetext")).toBe("60° à gauche, 1,5 m");
  });

  it("double-clic : devant (l'azimut seul)", () => {
    const t = setup(BINAURAL);
    t.pointer("pointerdown", t.client(-15, 1.5));
    t.pointer("pointerup", t.client(-15, 1.5), { dt: 80 });
    const e = t.pointer("pointerdown", t.client(-15, 1.5), { dt: 120 });
    expect(e.prevented).toBe(true);
    expect(t.placed).toEqual([["hugo", { azimuth: 0 }]]);
    expect(t.canvas.attrs.get("aria-valuetext")).toBe("devant, 1,5 m");
    // Trop lents : deux clics, pas un double-clic.
    const u = setup(BINAURAL);
    u.pointer("pointerdown", u.client(-15, 1.5));
    u.pointer("pointerup", u.client(-15, 1.5), { dt: 80 });
    u.pointer("pointerdown", u.client(-15, 1.5), { dt: 500 });
    expect(u.placed).toEqual([]);
  });

  it("clavier par défaut (D14) : flèches, Maj, pages, Origine ; une touche sans effet n'est pas avalée", () => {
    const t = setup(BINAURAL);
    expect(t.key(t.canvas, "ArrowRight").prevented).toBe(true);
    expect(t.key(t.canvas, "ArrowLeft", true).prevented).toBe(true);
    t.key(t.distanceEl, "ArrowUp");
    t.key(t.elevationEl, "PageUp");
    t.key(t.canvas, "Home");
    expect(t.placed).toEqual([
      ["hugo", { azimuth: -10 }],
      ["hugo", { azimuth: -11 }],
      ["hugo", { distance: 1.6 }],
      ["hugo", { elevation: 15 }],
      ["hugo", { azimuth: 0 }],
    ]);
    expect(t.canvas.attrs.get("aria-valuetext")).toBe("devant, 1,6 m");
    expect(t.elevationEl.attrs.get("aria-valuetext")).toBe("15° au-dessus");
    // Origine déjà devant, touche inconnue : la page la garde.
    expect(t.key(t.canvas, "Home").prevented).toBe(false);
    expect(t.key(t.canvas, "Tab").prevented).toBe(false);
    // Le clavier garde aussi la place d'avant : annuler revient au départ.
    t.controller.undo();
    expect(t.placed.at(-1)).toEqual([
      "hugo",
      { azimuth: -15, distance: 1.5, elevation: 10 },
    ]);
  });

  it("clavier sur enceintes : hauteur grisée sur une paire seule, la touche reste à la page ; réglable en 7.1 (D23)", () => {
    const t = setup(PAIR);
    expect(t.key(t.elevationEl, "PageUp").prevented).toBe(false);
    expect(t.placed).toEqual([]);
    const u = setup(SEVEN);
    expect(u.key(u.elevationEl, "PageUp").prevented).toBe(true);
    expect(u.placed).toEqual([["hugo", { elevation: 15 }]]);
  });

  it("une table d'application (télécommande) : ↑/↓ autre tranche, OK devant, rien au bout", () => {
    const t = setup(BINAURAL, {
      keymap: {
        ArrowLeft: "left",
        ArrowRight: "right",
        ArrowUp: "previous",
        ArrowDown: "next",
        Enter: "front",
      },
    });
    expect(t.key(t.canvas, "ArrowDown").prevented).toBe(true);
    expect(t.selected).toEqual(["zola"]);
    expect(t.key(t.canvas, "ArrowUp").prevented).toBe(false);
    t.controller.select("sand");
    expect(t.key(t.canvas, "ArrowDown").prevented).toBe(false);
    expect(t.selected).toEqual(["zola"]);
    t.key(t.canvas, "Enter");
    expect(t.placed).toEqual([["sand", { azimuth: 0 }]]);
    // Home n'est plus dans la table.
    expect(t.key(t.canvas, "Home").prevented).toBe(false);
  });

  it("focus visible : au clavier seulement (plein rouge), pas après un clic", () => {
    const t = setup(BINAURAL);
    const focusFills = () =>
      t.main.calls.filter(
        (c) => c.op === "fill" && c.fillStyle === PLACEMENT_THEME.focus,
      ).length;
    t.pointer("pointerdown", t.client(-15, 1.5));
    t.pointer("pointerup", t.client(-15, 1.5), { dt: 5 });
    t.flush();
    expect(focusFills()).toBe(0);
    t.key(t.canvas, "ArrowRight");
    t.flush();
    expect(focusFills()).toBe(1);
    // Un clic après le clavier : le focus reste, mais ne se montre plus.
    t.main.calls.length = 0;
    t.pointer("pointerdown", t.client(-10, 1.5));
    t.pointer("pointerup", t.client(-10, 1.5), { dt: 5 });
    t.flush();
    expect(focusFills()).toBe(0);
    t.key(t.canvas, "ArrowRight");
    t.flush();
    expect(focusFills()).toBe(1);
    t.canvas.dispatch("blur", {});
    t.main.calls.length = 0;
    t.flush();
    expect(focusFills()).toBe(0);
  });

  it("une image au plus par changement : les changements d'une image fusionnés, aucune boucle", () => {
    const t = setup(BINAURAL);
    const before = t.requested;
    expect(t.flush()).toBe(0);
    t.controller.setPosition("zola", at(45, 2));
    t.controller.setPosition("sand", at(-45, 2));
    t.controller.select("zola");
    expect(t.requested - before).toBe(1);
    expect(t.flush()).toBe(1);
    // Rien ne change : rien n'est demandé.
    expect(t.flush()).toBe(0);
    expect(t.requested - before).toBe(1);
    expect(t.canvas.attrs.get("aria-valuetext")).toBe("45° à droite, 2,0 m");
    // Une tranche inconnue : rien.
    t.controller.setPosition("inconnue", at(0));
    expect(t.requested - before).toBe(1);
  });

  it("de nouvelles tranches : plus de cases, la place d'avant effacée au changement de tranche", () => {
    const t = setup(BINAURAL);
    t.key(t.canvas, "ArrowRight");
    expect(t.controller.canUndo).toBe(true);
    t.controller.setSources(
      [
        ...SOURCES,
        { id: "verne", name: "Verne", color: "#6fbf73", position: at(20, 1.2) },
      ],
      "verne",
    );
    expect(t.controller.canUndo).toBe(false);
    expect(t.canvas.attrs.get("aria-valuetext")).toBe("20° à droite, 1,2 m");
    t.key(t.canvas, "ArrowRight");
    expect(t.placed.at(-1)).toEqual(["verne", { azimuth: 25 }]);
  });

  it("sans curseurs fournis, le canvas porte seul l'ARIA et le clavier", () => {
    const t = setup(BINAURAL, {}, false);
    expect(t.canvas.attrs.get("role")).toBe("slider");
    t.key(t.canvas, "ArrowUp");
    expect(t.placed).toEqual([["hugo", { distance: 1.6 }]]);
  });

  it("`dispose` : plus aucun écouteur, l'image en attente annulée, la capture rendue", () => {
    const t = setup(BINAURAL);
    expect(t.canvas.listenerCount).toBeGreaterThan(0);
    t.pointer("pointerdown", t.client(-15, 1.5));
    t.key(t.canvas, "ArrowRight");
    t.controller.dispose();
    expect(t.cancelled).toBe(1);
    expect(t.canvas.captured.size).toBe(0);
    for (const el of [t.canvas, t.distanceEl, t.elevationEl])
      expect(el.listenerCount).toBe(0);
    expect(t.canvas.ownerDocument.listenerCount).toBe(0);
    t.controller.setPosition("hugo", at(10));
    expect(t.flush()).toBe(0);
    t.controller.dispose();
    expect(t.cancelled).toBe(1);
  });

  it("refus d'une disposition : `SpatialError`, le contrôleur garde son mode", () => {
    const t = setup(SEVEN);
    expect(() =>
      t.controller.setMode({ mode: "speakers", layout: [] }),
    ).toThrow(SpatialError);
    // Le 7.1 gardé : la hauteur y reste réglable (D23).
    expect(t.elevationEl.attrs.get("aria-disabled")).toBe("false");
    expect(t.canvas.attrs.get("aria-valuetext")).toContain("entre");
  });

  // ── Relecture : gestes du pointeur ──

  const offset = (
    p: { clientX: number; clientY: number },
    dx: number,
    dy: number,
  ) => ({ clientX: p.clientX + dx, clientY: p.clientY + dy });

  it("trackpad, « tape puis glisse » : rien sous le seuil ; au-delà, sans saut (décalage d'appui gardé)", () => {
    const t = setup(BINAURAL);
    const p = t.client(-15, 1.5);
    t.pointer("pointerdown", offset(p, 5, 3));
    t.pointer("pointermove", offset(p, 7, 4), { dt: 5 });
    expect(t.placed).toEqual([]);
    expect(t.controller.canUndo).toBe(false);
    t.pointer("pointermove", offset(t.client(90, 2), 5, 3), { dt: 5 });
    expect(t.placed).toEqual([["hugo", { azimuth: 90, distance: 2 }]]);
  });

  it("un simple clic : ni déplacement, ni place d'avant", () => {
    const t = setup(BINAURAL);
    t.pointer("pointerdown", t.client(-15, 1.5));
    t.pointer("pointerup", t.client(-15, 1.5), { dt: 5 });
    expect(t.placed).toEqual([]);
    expect(t.controller.canUndo).toBe(false);
    t.flush();
    expect(
      t.main.calls.some((c) => c.op === "stroke" && c.dash.length > 0),
    ).toBe(false);
  });

  it("azimut du glisser arrondi au degré", () => {
    const t = setup(BINAURAL);
    t.pointer("pointerdown", t.client(-15, 1.5));
    t.pointer("pointermove", t.client(90.4, 2), { dt: 5 });
    expect(t.placed).toEqual([["hugo", { azimuth: 90, distance: 2 }]]);
  });

  it("annuler après deux glisser : la place d'avant le DERNIER", () => {
    const t = setup(BINAURAL);
    t.pointer("pointerdown", t.client(-15, 1.5));
    t.pointer("pointermove", t.client(90, 2), { dt: 5 });
    t.pointer("pointerup", t.client(90, 2), { dt: 5 });
    t.pointer("pointerdown", t.client(90, 2), { dt: 1_000 });
    t.pointer("pointermove", t.client(120, 2.2), { dt: 5 });
    t.pointer("pointerup", t.client(120, 2.2), { dt: 5 });
    expect(t.controller.undo()).toBe(true);
    expect(t.placed.at(-1)).toEqual([
      "hugo",
      { azimuth: 90, distance: 2, elevation: 10 },
    ]);
  });

  it("un second pointeur ne vole pas le geste (appui, mouvement, fin)", () => {
    const t = setup(BINAURAL);
    t.pointer("pointerdown", t.client(-15, 1.5));
    t.pointer("pointerdown", t.client(-60, 1.5), { pointerId: 8, dt: 5 });
    expect(t.selected).toEqual([]);
    expect(t.canvas.captured.has(8)).toBe(false);
    t.pointer("pointermove", t.client(60, 2), { pointerId: 8, dt: 5 });
    expect(t.placed).toEqual([]);
    t.pointer("pointerup", t.client(60, 2), { pointerId: 8, dt: 5 });
    expect(t.canvas.captured.has(7)).toBe(true);
    t.pointer("pointermove", t.client(90, 2), { dt: 5 });
    expect(t.placed).toEqual([["hugo", { azimuth: 90, distance: 2 }]]);
  });

  for (const end of ["lostpointercapture", "pointercancel"] as const)
    it(`\`${end}\` termine le glisser : plus rien ne bouge, l'ARIA suit`, () => {
      const t = setup(BINAURAL);
      t.pointer("pointerdown", t.client(-15, 1.5));
      t.pointer("pointermove", t.client(90, 2), { dt: 5 });
      t.pointer(end, t.client(90, 2), { dt: 5 });
      expect(t.canvas.attrs.get("aria-valuenow")).toBe("90");
      t.pointer("pointermove", t.client(120, 2), { dt: 5 });
      expect(t.placed).toHaveLength(1);
    });

  it("bouton relâché sans `pointerup` (buttons = 0) : fin du glisser", () => {
    const t = setup(BINAURAL);
    t.pointer("pointerdown", t.client(-15, 1.5));
    t.pointer("pointermove", t.client(90, 2), { dt: 5, buttons: 0 });
    expect(t.placed).toEqual([]);
    expect(t.canvas.captured.size).toBe(0);
    t.pointer("pointermove", t.client(120, 2), { dt: 5 });
    expect(t.placed).toEqual([]);
  });

  it("la page défile pendant le glisser : le rectangle est relu", () => {
    const t = setup(BINAURAL);
    t.pointer("pointerdown", t.client(-15, 1.5));
    t.canvas.rect.top = -30;
    t.canvas.ownerDocument.dispatch("scroll", {});
    t.pointer("pointermove", offset(t.client(90, 2), 0, -50), { dt: 5 });
    expect(t.placed).toEqual([["hugo", { azimuth: 90, distance: 2 }]]);
  });

  it("double-clic : dans le vide, rien ; deux touchers loin l'un de l'autre sur le palet, rien", () => {
    const t = setup(BINAURAL);
    t.pointer("pointerdown", t.client(150, 0.6));
    t.pointer("pointerup", t.client(150, 0.6), { dt: 50 });
    t.pointer("pointerdown", t.client(150, 0.6), { dt: 50 });
    expect(t.placed).toEqual([]);
    const p = t.client(-15, 1.5);
    t.pointer("pointerdown", offset(p, -18, 0), { pointerType: "touch" });
    t.pointer("pointerup", offset(p, -18, 0), { pointerType: "touch", dt: 50 });
    t.pointer("pointerdown", offset(p, 18, 0), {
      pointerType: "touch",
      dt: 50,
    });
    expect(t.placed).toEqual([]);
  });

  it("palet, point pâle voisin, puis ce point devenu choisi : trois appuis rapides, pas de double-clic", () => {
    const t = setup(BINAURAL);
    t.controller.setPosition("zola", at(-25, 1.5));
    const h = t.client(-15, 1.5);
    const z = t.client(-25, 1.5);
    const along = (k: number) => ({
      clientX: h.clientX + k * (z.clientX - h.clientX),
      clientY: h.clientY + k * (z.clientY - h.clientY),
    });
    const len = Math.hypot(z.clientX - h.clientX, z.clientY - h.clientY);
    t.pointer("pointerdown", along(8 / len));
    t.pointer("pointerup", along(8 / len), { dt: 30 });
    t.pointer("pointerdown", along(17 / len), { dt: 30 });
    expect(t.selected).toEqual(["zola"]);
    t.controller.select("zola");
    t.pointer("pointerup", along(17 / len), { dt: 30 });
    t.pointer("pointerdown", along(17 / len), { dt: 30 });
    expect(t.placed).toEqual([]);
  });

  it("stéréo : une source derrière se prend là où elle se montre, repliée", () => {
    const t = setup(STEREO);
    t.controller.setPosition("zola", at(150, 1.5));
    t.pointer("pointerdown", t.client(30, 1.5));
    expect(t.selected).toEqual(["zola"]);
  });

  it("un appui dans le vide entre deux appuis sur le palet : jamais un double-clic", () => {
    const t = setup(BINAURAL);
    const g = t.geo;
    const h = t.client(-15, 1.5);
    // Vers l'extérieur, le long du rayon : 6 px (sur le palet), 17 px (dans le vide).
    const ux = Math.sin((-15 * Math.PI) / 180);
    const uy = -Math.cos((-15 * Math.PI) / 180);
    const out = (k: number) => offset(h, k * ux, k * uy);
    expect(g.puck + g.font * 0.4).toBeLessThan(17);
    t.pointer("pointerdown", out(6));
    t.pointer("pointerup", out(6), { dt: 30 });
    t.pointer("pointerdown", out(17), { dt: 30 });
    t.pointer("pointerup", out(17), { dt: 30 });
    t.pointer("pointerdown", out(6), { dt: 30 });
    expect(t.placed).toEqual([]);
    const u = setup(BINAURAL);
    u.pointer("pointerdown", out(17));
    u.pointer("pointerup", out(17), { dt: 30 });
    u.pointer("pointerdown", out(6), { dt: 30 });
    expect(u.placed).toEqual([]);
    expect(u.canvas.captured.has(7)).toBe(true);
  });

  it("`front()` : devant, annulable ; déjà devant, `false`", () => {
    const t = setup(BINAURAL);
    expect(t.controller.front()).toBe(true);
    expect(t.placed).toEqual([["hugo", { azimuth: 0 }]]);
    expect(t.canvas.attrs.get("aria-valuenow")).toBe("0");
    expect(t.controller.front()).toBe(false);
    expect(t.controller.undo()).toBe(true);
    expect(t.placed.at(-1)?.[1].azimuth).toBe(-15);
  });

  it("survol : halo et curseur, une image par changement de cible, aucune source déplacée", () => {
    const t = setup(BINAURAL);
    const before = t.requested;
    t.pointer("pointermove", t.client(-60, 1.5), { buttons: 0 });
    expect(t.canvas.style.cursor).toBe("pointer");
    expect(t.requested - before).toBe(1);
    t.main.calls.length = 0;
    t.flush();
    // Même cible : aucune image de plus.
    t.pointer("pointermove", offset(t.client(-60, 1.5), 1, 1), { buttons: 0 });
    expect(t.requested - before).toBe(1);
    expect(
      t.main.calls.some(
        (c) =>
          c.op === "stroke" &&
          c.alpha === 0.55 &&
          c.strokeStyle === PLACEMENT_THEME.active,
      ),
    ).toBe(true);
    t.pointer("pointermove", t.client(-15, 1.5), { buttons: 0 });
    expect(t.canvas.style.cursor).toBe("grab");
    t.pointer("pointermove", t.client(150, 0.6), { buttons: 0 });
    expect(t.canvas.style.cursor).toBe("");
    t.pointer("pointermove", t.client(-15, 1.5), { buttons: 0 });
    t.canvas.dispatch("pointerleave", {});
    expect(t.canvas.style.cursor).toBe("");
    expect(t.placed).toEqual([]);
    expect(t.selected).toEqual([]);
    // Pendant le glisser : `grabbing` ; après : `grab`.
    t.pointer("pointerdown", t.client(-15, 1.5));
    expect(t.canvas.style.cursor).toBe("grabbing");
    t.pointer("pointerup", t.client(-15, 1.5), { dt: 5 });
    expect(t.canvas.style.cursor).toBe("grab");
  });

  it("survol au doigt : ignoré", () => {
    const t = setup(BINAURAL);
    const before = t.requested;
    t.pointer("pointermove", t.client(-60, 1.5), {
      pointerType: "touch",
      buttons: 0,
    });
    expect(t.canvas.style.cursor).toBe("");
    expect(t.requested).toBe(before);
  });

  it("`hoverFocus` : le survol porte la tranche et le focus rouge ; désactivé par défaut", () => {
    const t = setup(BINAURAL, { hoverFocus: true });
    t.pointer("pointermove", t.client(-60, 1.5), { buttons: 0 });
    expect(t.selected).toEqual(["zola"]);
    t.controller.select("zola");
    t.main.calls.length = 0;
    t.flush();
    expect(
      t.main.calls.filter(
        (c) => c.op === "fill" && c.fillStyle === PLACEMENT_THEME.focus,
      ),
    ).toHaveLength(1);
    expect(t.placed).toEqual([]);
    const u = setup(BINAURAL);
    u.pointer("pointermove", u.client(-60, 1.5), { buttons: 0 });
    expect(u.selected).toEqual([]);
  });

  it("`grabRadius` : prise élargie, toujours le plus proche", () => {
    const g = placementGeometry(400, 400, "binaural");
    const h = pointOf(g, -15, 1.5, { x: 0, y: 0 });
    const z = pointOf(g, -60, 1.5, { x: 0, y: 0 });
    // Plus près de Zola que de Hugo (la choisie), à portée des deux.
    const near = {
      clientX: h.x + 0.7 * (z.x - h.x) + 10,
      clientY: h.y + 0.7 * (z.y - h.y) + 20,
    };
    const t = setup(BINAURAL, { grabRadius: 70 });
    t.pointer("pointerdown", near);
    expect(t.selected).toEqual(["zola"]);
    expect(t.canvas.captured.size).toBe(0);
    // 40 px vers la tête : seul Hugo est à portée.
    const k = 40 / Math.hypot(h.x - g.cx, h.y - g.cy);
    const inward = {
      clientX: h.x + k * (g.cx - h.x) + 10,
      clientY: h.y + k * (g.cy - h.y) + 20,
    };
    t.pointer("pointerdown", inward, { dt: 1_000 });
    expect(t.canvas.captured.has(7)).toBe(true);
    const u = setup(BINAURAL);
    u.pointer("pointerdown", near);
    u.pointer("pointerdown", inward, { dt: 1_000 });
    expect(u.selected).toEqual([]);
    expect(u.canvas.captured.size).toBe(0);
  });

  it("`snapDegrees` : l'azimut du glisser aimanté, la distance non, le clavier garde ses pas", () => {
    const t = setup(BINAURAL, { snapDegrees: 15 });
    t.pointer("pointerdown", t.client(-15, 1.5));
    t.pointer("pointermove", t.client(47, 1.73), { dt: 5 });
    t.pointer("pointermove", t.client(50, 1.8), { dt: 5 });
    t.pointer("pointerup", t.client(50, 1.8), { dt: 5 });
    expect(t.placed).toEqual([
      ["hugo", { azimuth: 45, distance: 1.73 }],
      ["hugo", { azimuth: 45, distance: 1.8 }],
    ]);
    t.key(t.canvas, "ArrowRight", true);
    expect(t.placed.at(-1)).toEqual(["hugo", { azimuth: 46 }]);
  });

  it("options invalides (pas, prise, aimant) : `SpatialError` avant toute attache", () => {
    for (const extra of [
      { steps: { azimuth: 0 } },
      { grabRadius: -1 },
      { grabRadius: Number.NaN },
      { snapDegrees: -5 },
      { snapDegrees: Number.POSITIVE_INFINITY },
    ])
      expect(() => setup(BINAURAL, extra)).toThrow(SpatialError);
  });

  // ── Relecture : clavier et focus ──

  it("Ctrl, Alt ou Cmd : la touche reste à la page", () => {
    const t = setup(BINAURAL);
    for (const mod of ["ctrlKey", "altKey", "metaKey"]) {
      const e = {
        key: "ArrowRight",
        shiftKey: false,
        [mod]: true,
        prevented: false,
        preventDefault() {
          e.prevented = true;
        },
      };
      t.canvas.dispatch("keydown", e);
      t.distanceEl.dispatch("keydown", e);
      expect(e.prevented).toBe(false);
    }
    expect(t.placed).toEqual([]);
  });

  it("focus au Tab : visible (repli sans `:focus-visible`) ; avec `:focus-visible`, le navigateur décide", () => {
    const t = setup(BINAURAL);
    const reds = () =>
      t.main.calls.filter(
        (c) => c.op === "fill" && c.fillStyle === PLACEMENT_THEME.focus,
      ).length;
    t.canvas.dispatch("focus", {});
    t.flush();
    expect(reds()).toBe(1);
    t.canvas.dispatch("blur", {});
    t.canvas.focusVisible = false;
    t.canvas.dispatch("focus", {});
    t.main.calls.length = 0;
    t.flush();
    expect(reds()).toBe(0);
    t.canvas.dispatch("blur", {});
    t.canvas.focusVisible = true;
    t.canvas.dispatch("focus", {});
    t.main.calls.length = 0;
    t.flush();
    expect(reds()).toBe(1);
  });

  it("stéréo, source derrière : ARIA repliée, la flèche part de l'arc avant", () => {
    const t = setup(STEREO);
    t.controller.setPosition("hugo", at(150, 1.5, 10));
    expect(t.canvas.attrs.get("aria-valuenow")).toBe("30");
    expect(t.canvas.attrs.get("aria-valuetext")).toContain("30° à droite");
    t.key(t.canvas, "ArrowRight");
    expect(t.placed).toEqual([["hugo", { azimuth: 35 }]]);
  });

  it("curseurs ARIA : chacun règle SON axe (APG) ; le palet garde la table de D14", () => {
    const t = setup(BINAURAL, {}, true, true);
    expect(t.azimuthEl.attrs.get("role")).toBe("slider");
    t.key(t.azimuthEl, "ArrowUp");
    expect(t.placed.at(-1)).toEqual(["hugo", { azimuth: -10 }]);
    t.key(t.azimuthEl, "PageUp");
    expect(t.placed.at(-1)).toEqual(["hugo", { azimuth: 0 }]);
    t.key(t.azimuthEl, "End");
    expect(t.placed.at(-1)).toEqual(["hugo", { azimuth: 180 }]);
    t.key(t.distanceEl, "ArrowRight");
    expect(t.placed.at(-1)).toEqual(["hugo", { distance: 1.6 }]);
    t.key(t.distanceEl, "ArrowDown");
    expect(t.placed.at(-1)).toEqual(["hugo", { distance: 1.5 }]);
    t.key(t.distanceEl, "PageUp");
    expect(t.placed.at(-1)).toEqual(["hugo", { distance: 2 }]);
    t.key(t.distanceEl, "Home");
    expect(t.placed.at(-1)).toEqual(["hugo", { distance: 0.5 }]);
    t.key(t.elevationEl, "ArrowLeft");
    expect(t.placed.at(-1)).toEqual(["hugo", { elevation: 5 }]);
    t.key(t.elevationEl, "End");
    expect(t.placed.at(-1)).toEqual(["hugo", { elevation: 90 }]);
    // Le palet (canvas) : ↑ éloigne, comme D14.
    t.key(t.canvas, "ArrowUp");
    expect(t.placed.at(-1)).toEqual(["hugo", { distance: 0.6 }]);
    const n = t.placed.length;
    expect(t.key(t.azimuthEl, "Enter").prevented).toBe(false);
    expect(t.placed).toHaveLength(n);
  });

  it("sur une paire seule : le curseur de hauteur ne règle rien, la touche reste à la page", () => {
    const t = setup(PAIR);
    for (const k of ["ArrowUp", "PageUp", "End"])
      expect(t.key(t.elevationEl, k).prevented).toBe(false);
    expect(t.placed).toEqual([]);
  });

  // ── Relecture : ARIA ──

  it("ARIA : suit `setPosition` et `setSources`, arrondie, normalisée", () => {
    const t = setup(BINAURAL);
    t.controller.setPosition("hugo", at(12.6, 1.234));
    expect(t.canvas.attrs.get("aria-valuenow")).toBe("13");
    expect(t.distanceEl.attrs.get("aria-valuenow")).toBe("1.23");
    t.controller.setSources(
      [
        {
          ...SOURCES[0],
          id: "hugo",
          name: "Hugo",
          color: "#6cc4ff",
          position: at(270, 1),
        },
      ],
      "hugo",
    );
    expect(t.canvas.attrs.get("aria-valuenow")).toBe("-90");
  });

  it("ARIA sans tranche choisie : curseurs vidés et désactivés ; de retour, réactivés", () => {
    const t = setup(BINAURAL);
    t.controller.select("inconnue");
    for (const el of [t.canvas, t.distanceEl, t.elevationEl]) {
      expect(el.attrs.get("aria-disabled")).toBe("true");
      expect(el.attrs.has("aria-valuenow")).toBe(false);
      expect(el.attrs.has("aria-valuetext")).toBe(false);
    }
    t.controller.select("hugo");
    expect(t.canvas.attrs.get("aria-disabled")).toBe("false");
    expect(t.distanceEl.attrs.get("aria-disabled")).toBe("false");
    expect(t.canvas.attrs.get("aria-valuenow")).toBe("-15");
  });

  it("ARIA : bornes de distance de la géométrie ; hauteur dans le texte sans curseur de hauteur", () => {
    const t = setup(BINAURAL, {
      geometry: { minDistance: 0.8, maxDistance: 4 },
    });
    expect(t.distanceEl.attrs.get("aria-valuemin")).toBe("0.8");
    expect(t.distanceEl.attrs.get("aria-valuemax")).toBe("4");
    const u = setup(BINAURAL, {}, false);
    expect(u.canvas.attrs.get("aria-valuetext")).toBe(
      `15° à gauche, 1,5 m, ${elevationText(10, PLACEMENT_LABELS_FR)}`,
    );
    const v = setup(PAIR, {}, false);
    expect(v.canvas.attrs.get("aria-valuetext")).not.toContain(
      elevationText(10, PLACEMENT_LABELS_FR),
    );
  });

  it("un rôle et un nom posés par l'application sont gardés", () => {
    fakePage();
    const canvas = fakeCanvas(fakeContext(), 400, 400);
    canvas.setAttribute("role", "application");
    const distance = fakeElement("distance");
    distance.setAttribute("role", "spinbutton");
    distance.setAttribute("aria-labelledby", "lbl");
    createPlacementController(
      { canvas: asCanvas(canvas), distance: asElement(distance) },
      {
        mode: BINAURAL,
        sources: SOURCES,
        selected: "hugo",
        onPlace: () => undefined,
        requestFrame: () => 1,
      },
    );
    expect(canvas.attrs.get("role")).toBe("application");
    expect(distance.attrs.get("role")).toBe("spinbutton");
    expect(distance.attrs.has("aria-label")).toBe(false);
  });

  it("`step` : un pas de l'application, rond pointillé au premier pas, `undo` au départ du geste", () => {
    let now = 10_000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      const t = setup(BINAURAL);
      const ghosts = () =>
        t.main.calls.filter((c) => c.op === "stroke" && c.dash.length > 0)
          .length;
      expect(t.controller.canUndo).toBe(false);
      expect(t.controller.step("azimuth", 1)).toBe(true);
      expect(t.controller.canUndo).toBe(true);
      t.main.calls.length = 0;
      t.flush();
      expect(ghosts()).toBe(1);
      now += 400;
      t.controller.step("azimuth", 1);
      now += 400;
      t.controller.step("distance", -1, "large");
      now += 400;
      t.controller.step("azimuth", -1, "fine");
      now += 400;
      t.controller.step("elevation", 1);
      expect(t.placed).toEqual([
        ["hugo", { azimuth: -10 }],
        ["hugo", { azimuth: -5 }],
        ["hugo", { distance: 1 }],
        ["hugo", { azimuth: -6 }],
        ["hugo", { elevation: 15 }],
      ]);
      // ARIA suit chaque pas.
      expect(t.canvas.attrs.get("aria-valuenow")).toBe("-6");
      // Un seul geste : annuler revient au départ.
      expect(t.controller.undo()).toBe(true);
      expect(t.placed.at(-1)).toEqual([
        "hugo",
        { azimuth: -15, distance: 1.5, elevation: 10 },
      ]);
      expect(t.controller.canUndo).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  it("`step` : une pause plus longue que `stepPauseMs`, une autre tranche, un glisser ouvrent un nouveau geste", () => {
    let now = 10_000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      const t = setup(BINAURAL, { stepPauseMs: 1000 });
      t.controller.step("azimuth", 1); // −15 → −10
      now += 999;
      t.controller.step("azimuth", 1); // −5, même geste
      now += 1001;
      t.controller.step("azimuth", 1); // 0, nouveau geste (place d'avant : −5)
      t.controller.undo();
      expect(t.placed.at(-1)).toEqual([
        "hugo",
        { azimuth: -5, distance: 1.5, elevation: 10 },
      ]);
      // Le clavier suit la même règle.
      now += 10;
      t.key(t.canvas, "ArrowRight"); // 0
      now += 5_000;
      t.key(t.canvas, "ArrowRight"); // 5, nouveau geste
      t.controller.undo();
      expect(t.placed.at(-1)?.[1].azimuth).toBe(0);
      // Une autre tranche, puis la première de nouveau, sans pause : nouveau geste.
      now += 10;
      t.controller.step("azimuth", 1); // hugo 0 → 5
      t.controller.select("zola");
      t.controller.step("azimuth", 1); // zola −60 → −55
      t.controller.select("hugo");
      now += 10;
      t.controller.step("azimuth", 1); // hugo 5 → 10
      t.controller.undo();
      expect(t.placed.at(-1)).toEqual([
        "hugo",
        { azimuth: 5, distance: 1.5, elevation: 10 },
      ]);
      // Un glisser entre deux pas : le pas suivant ouvre un geste.
      t.pointer("pointerdown", t.client(5, 1.5));
      t.pointer("pointermove", t.client(30, 1.5), { dt: 5 });
      t.pointer("pointerup", t.client(30, 1.5), { dt: 5 });
      const dragged = t.placed.at(-1)?.[1].azimuth ?? 0;
      now += 10;
      t.controller.step("azimuth", 1);
      t.controller.undo();
      expect(t.placed.at(-1)?.[1].azimuth).toBe(dragged);
    } finally {
      clock.mockRestore();
    }
  });

  it("`step` : rien sans tranche ni au-delà d'une borne ; hauteur grisée sur une paire seule ; `stepPauseMs` invalide refusé", () => {
    const t = setup(PAIR);
    expect(t.controller.step("elevation", 1)).toBe(false);
    t.controller.setPosition("hugo", at(-15, 2.5));
    expect(t.controller.step("distance", 1)).toBe(false);
    expect(t.controller.step("distance", -1)).toBe(true);
    t.controller.select("inconnue");
    expect(t.controller.step("azimuth", 1)).toBe(false);
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => setup(BINAURAL, { stepPauseMs: bad })).toThrow(
        expect.objectContaining({ name: "SpatialError", reason: "option" }),
      );
  });

  it("`setActive` : la source parle — une image par changement, ni décor ni vignettes repeints, gardée par `setSources`", () => {
    const t = setup(BINAURAL);
    const before = t.requested;
    const offscreenCalls = () =>
      t.offscreen.reduce((n, c) => n + (c.context?.calls.length ?? 0), 0);
    const kept = offscreenCalls();
    const rings = (color: string) =>
      t.main.calls.filter((c) => c.op === "stroke" && c.strokeStyle === color)
        .length;
    t.controller.setActive("zola", true);
    expect(t.requested - before).toBe(1);
    // Rien ne change : aucune image.
    t.controller.setActive("zola", true);
    expect(t.requested - before).toBe(1);
    t.main.calls.length = 0;
    t.flush();
    expect(rings("#d9a441")).toBe(2);
    expect(offscreenCalls()).toBe(kept);
    // Une tranche inconnue : retenue, sans image.
    t.controller.setActive("absente", true);
    expect(t.requested - before).toBe(1);
    // Nouvel ordre des tranches : l'activité suit l'identifiant.
    t.controller.setSources([...SOURCES].reverse(), "hugo");
    t.main.calls.length = 0;
    t.flush();
    expect(rings("#d9a441")).toBe(2);
    expect(rings("#6cc4ff")).toBe(0);
    t.controller.setActive("zola", false);
    t.main.calls.length = 0;
    t.flush();
    expect(rings("#d9a441")).toBe(0);
  });

  it("`showFocus` : le palet choisi en focus sans `:focus-visible` ; jamais par défaut (un clic ne le montre pas)", () => {
    const t = setup(BINAURAL);
    const focusFills = () =>
      t.main.calls.filter(
        (c) => c.op === "fill" && c.fillStyle === PLACEMENT_THEME.focus,
      ).length;
    t.canvas.focusVisible = false;
    t.pointer("pointerdown", t.client(-15, 1.5));
    t.pointer("pointerup", t.client(-15, 1.5), { dt: 5 });
    t.main.calls.length = 0;
    t.flush();
    expect(focusFills()).toBe(0);
    const before = t.requested;
    t.controller.showFocus(true);
    t.controller.showFocus(true);
    expect(t.requested - before).toBe(1);
    t.main.calls.length = 0;
    t.flush();
    expect(focusFills()).toBe(1);
    // Le focus du canvas perdu : toujours montré, c'est l'application qui le dit.
    t.canvas.dispatch("blur", {});
    t.main.calls.length = 0;
    t.flush();
    expect(focusFills()).toBe(1);
    t.controller.showFocus(false);
    t.main.calls.length = 0;
    t.flush();
    expect(focusFills()).toBe(0);
  });

  it("ARIA : palets confondus, « Hugo et 2 autres au même endroit » ; un seul nom peint", () => {
    const t = setup();
    for (const id of ["zola", "sand"])
      t.controller.setPosition(id, at(-15, 1.5));
    expect(t.canvas.attrs.get("aria-valuetext")).toBe(
      "Hugo et 2 autres au même endroit, 15° à gauche, 1,5 m",
    );
    t.controller.setPosition("sand", at(90, 1));
    expect(t.canvas.attrs.get("aria-valuetext")).toBe(
      "Hugo et une autre au même endroit, 15° à gauche, 1,5 m",
    );
    t.controller.setPosition("zola", at(-60, 1.5));
    expect(t.canvas.attrs.get("aria-valuetext")).toBe("15° à gauche, 1,5 m");
  });

  it("ARIA sur une disposition nommée : ses noms (« surround » en 5.1, « latéral » en 7.1)", () => {
    const t = setup({ mode: "speakers", layout: "5.1" });
    t.controller.setPosition("hugo", at(100, 1.5));
    expect(t.canvas.attrs.get("aria-valuetext")).toBe(
      "100° à droite, 1,5 m, entre avant droit et surround droit",
    );
    t.controller.setMode(SEVEN);
    t.controller.setPosition("hugo", at(60, 1.5));
    expect(t.canvas.attrs.get("aria-valuetext")).toBe(
      "60° à droite, 1,5 m, entre avant droit et latéral droit",
    );
  });

  it("sans contexte 2D : `null`", () => {
    fakePage();
    expect(
      createPlacementController(
        { canvas: asCanvas(fakeCanvas(null, 400, 400)) },
        { mode: BINAURAL, sources: [], selected: "", onPlace: () => undefined },
      ),
    ).toBeNull();
  });
});
