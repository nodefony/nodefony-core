/**
 * `<nodefony-player>` sous Node (ADR `0035-media-lecteur-generique.md`, D2) : ce qui se
 * prouve sans DOM — la télécommande (fonction pure), les libellés, et le
 * manifeste `custom-elements.json` tenu d'accord avec le code. L'élément
 * lui-même se prouve au banc Chrome (`clientMediaPlayerElementChrome.test.ts`).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  NODEFONY_PLAYER_ATTRIBUTES,
  NODEFONY_PLAYER_EVENTS,
  NODEFONY_PLAYER_LABELS,
  NODEFONY_PLAYER_LANGUAGES,
  playerLabels,
  NODEFONY_PLAYER_PARTS,
  NODEFONY_PLAYER_TAG,
  clock,
  playerKeyAction,
} from "../src/web/player/element/index";
import type {
  INodefonyPlayerElement,
  IPlayerKeyContext,
} from "../src/web/player/element/index";

const screen: IPlayerKeyContext = {
  zone: "screen",
  live: false,
  controls: true,
  fullscreen: false,
};

describe("player/element — télécommande et clavier", () => {
  it("écran : OK, Espace et k lisent ou mettent en pause", () => {
    for (const key of ["Enter", " ", "k"])
      expect(playerKeyAction(key, screen)).toBe("toggle");
  });

  it("écran : gauche et droite reculent ou avancent en VOD, rien en direct", () => {
    expect(playerKeyAction("ArrowLeft", screen)).toBe("back");
    expect(playerKeyAction("j", screen)).toBe("back");
    expect(playerKeyAction("ArrowRight", screen)).toBe("forward");
    expect(playerKeyAction("l", screen)).toBe("forward");
    const live = { ...screen, live: true };
    expect(playerKeyAction("ArrowLeft", live)).toBeNull();
    expect(playerKeyAction("ArrowRight", live)).toBeNull();
  });

  it("écran : bas descend dans les commandes, seulement si elles sont montrées", () => {
    expect(playerKeyAction("ArrowDown", screen)).toBe("focus-controls");
    expect(
      playerKeyAction("ArrowDown", { ...screen, controls: false }),
    ).toBeNull();
    expect(playerKeyAction("ArrowUp", screen)).toBeNull();
  });

  it("commandes : gauche et droite passent d'une commande à l'autre, haut remonte, OK reste le clic natif", () => {
    const button = { ...screen, zone: "button" as const };
    expect(playerKeyAction("ArrowLeft", button)).toBe("focus-previous");
    expect(playerKeyAction("ArrowRight", button)).toBe("focus-next");
    expect(playerKeyAction("ArrowUp", button)).toBe("focus-screen");
    expect(playerKeyAction("Enter", button)).toBeNull();
    expect(playerKeyAction(" ", button)).toBeNull();
  });

  it("barre de position : les flèches font le pas de l'écran, haut remonte, bas va aux boutons", () => {
    const seek = { ...screen, zone: "seek" as const };
    expect(playerKeyAction("ArrowLeft", seek)).toBe("back");
    expect(playerKeyAction("ArrowRight", seek)).toBe("forward");
    expect(playerKeyAction("ArrowUp", seek)).toBe("focus-screen");
    expect(playerKeyAction("ArrowDown", seek)).toBe("focus-controls");
  });

  it("volume : gauche et droite restent au curseur, haut remonte", () => {
    const volume = { ...screen, zone: "volume" as const };
    expect(playerKeyAction("ArrowLeft", volume)).toBeNull();
    expect(playerKeyAction("ArrowRight", volume)).toBeNull();
    expect(playerKeyAction("ArrowUp", volume)).toBe("focus-screen");
  });

  it("partout : touches média, muet, plein écran, langue, volume", () => {
    for (const zone of ["screen", "button", "seek", "volume"] as const) {
      const c = { ...screen, zone };
      expect(playerKeyAction("MediaPlayPause", c)).toBe("toggle");
      expect(playerKeyAction("MediaPlay", c)).toBe("play");
      expect(playerKeyAction("MediaPause", c)).toBe("pause");
      expect(playerKeyAction("MediaStop", c)).toBe("pause");
      expect(playerKeyAction("m", c)).toBe("mute");
      expect(playerKeyAction("f", c)).toBe("fullscreen");
      expect(playerKeyAction("a", c)).toBe("next-audio");
      expect(playerKeyAction("c", c)).toBe("next-text");
      expect(playerKeyAction("+", c)).toBe("volume-up");
      expect(playerKeyAction("-", c)).toBe("volume-down");
    }
  });

  it("Retour sort du plein écran ; hors plein écran, il est laissé à l'application", () => {
    for (const key of ["Escape", "GoBack", "BrowserBack"]) {
      expect(playerKeyAction(key, { ...screen, fullscreen: true })).toBe(
        "exit-fullscreen",
      );
      expect(playerKeyAction(key, screen)).toBeNull();
    }
  });

  it("une touche inconnue n'est jamais prise", () => {
    expect(playerKeyAction("x", screen)).toBeNull();
    expect(playerKeyAction("Tab", { ...screen, zone: "button" })).toBeNull();
  });
});

describe("player/element — libellés", () => {
  it("la langue de la page choisit : `fr-CA` le français, une langue inconnue l'anglais, une langue ajoutée la sienne", () => {
    expect(playerLabels("")).toBe(NODEFONY_PLAYER_LABELS);
    expect(playerLabels("fr-CA").play).toBe("Lire");
    expect(playerLabels("en-US").play).toBe("Play");
    expect(playerLabels("de").play).toBe("Play");
    NODEFONY_PLAYER_LANGUAGES.set("de", {
      ...NODEFONY_PLAYER_LABELS,
      play: "Abspielen",
    });
    expect(playerLabels("de-AT").play).toBe("Abspielen");
    NODEFONY_PLAYER_LANGUAGES.delete("de");
  });

  it("horloge : m:ss, h:mm:ss, et --:-- sans durée", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(65.9)).toBe("1:05");
    expect(clock(3725)).toBe("1:02:05");
    expect(clock(Number.NaN)).toBe("--:--");
    expect(clock(Number.POSITIVE_INFINITY)).toBe("--:--");
    expect(clock(-1)).toBe("--:--");
  });

  it("un libellé par code d'erreur, et une position à deux marques", () => {
    expect(Object.keys(NODEFONY_PLAYER_LABELS.errors).toSorted()).toEqual([
      "decode",
      "network",
      "no-picture",
      "stalled",
      "unsupported",
    ]);
    expect(NODEFONY_PLAYER_LABELS.position).toContain("{current}");
    expect(NODEFONY_PLAYER_LABELS.position).toContain("{duration}");
  });
});

interface IManifest {
  modules: {
    declarations: {
      kind: string;
      tagName?: string;
      attributes?: { name: string }[];
      events?: { name: string }[];
      cssParts?: { name: string }[];
      slots?: { name: string }[];
    }[];
  }[];
}

describe("player/element — custom-elements.json tenu d'accord avec le code", () => {
  const manifest = JSON.parse(
    readFileSync(
      path.join(
        import.meta.dirname,
        "../src",
        "web",
        "player",
        "element",
        "custom-elements.json",
      ),
      "utf8",
    ),
  ) as IManifest;
  const element = manifest.modules
    .flatMap((m) => m.declarations)
    .find((d) => d.tagName !== undefined);
  const names = (list: { name: string }[] | undefined) =>
    (list ?? []).map((x) => x.name).toSorted();

  it("la balise, les attributs, les événements, les parts et le slot", () => {
    expect(element?.tagName).toBe(NODEFONY_PLAYER_TAG);
    expect(names(element?.attributes)).toEqual(
      [...NODEFONY_PLAYER_ATTRIBUTES].toSorted(),
    );
    expect(names(element?.events)).toEqual(
      [...NODEFONY_PLAYER_EVENTS, "error"].toSorted(),
    );
    expect(names(element?.cssParts)).toEqual(
      [...NODEFONY_PLAYER_PARTS].toSorted(),
    );
    expect(names(element?.slots)).toEqual([
      "controls",
      "end",
      "overlay",
      "start",
    ]);
  });
});

describe("player/element — types publiés", () => {
  it("document.createElement('nodefony-player') est typé par HTMLElementTagNameMap", () => {
    expectTypeOf<
      HTMLElementTagNameMap["nodefony-player"]
    >().toEqualTypeOf<INodefonyPlayerElement>();
    expectTypeOf<Parameters<INodefonyPlayerElement["play"]>>().toEqualTypeOf<
      []
    >();
  });
});
