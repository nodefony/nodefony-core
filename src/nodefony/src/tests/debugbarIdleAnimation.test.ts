/**
 * Unit — la barre de debug ne produit AUCUNE image au repos (#1108).
 *
 * Mesuré sur une application réelle : le filet animait `background-position`
 * à l'infini, soit 60 recalculs de style et repeints par seconde pendant toute
 * la session de développement — 40 à 70 ms du fil principal par seconde, que
 * l'audit de l'application lui a d'abord attribués.
 *
 * jsdom ne joue aucune animation : ce banc éprouve la FEUILLE (aucune
 * animation infinie hors d'un état d'activité, et seulement des propriétés que
 * le compositeur anime sans repeindre) et la MÉCANIQUE de la classe qui porte
 * le balayage. Que le navigateur rende bien `getAnimations()` vide au repos se
 * constate dans un vrai navigateur.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from "vitest";
import { DebugBar, STYLES } from "../client/debugbar/DebugBar";
import { HMR_EVENT } from "../client/debugbar/hmr";
import { fakeSocket } from "./debugbarFakeSocket";

/** Les règles de la feuille, `[sélecteur, corps]`, @media déplié. */
function regles(css: string): [string, string][] {
  const out: [string, string][] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    out.push([(m[1] ?? "").trim(), m[2] ?? ""]);
  }
  return out;
}

/** Les propriétés qu'écrit chaque étape d'un `@keyframes`. */
function proprietesAnimees(css: string, nom: string): Set<string> {
  const debut = css.indexOf(`@keyframes ${nom} {`);
  expect(debut, `@keyframes ${nom} absent`).toBeGreaterThan(-1);
  let profondeur = 0;
  let fin = debut;
  for (let i = css.indexOf("{", debut); i < css.length; i++) {
    if (css[i] === "{") profondeur++;
    else if (css[i] === "}" && --profondeur === 0) {
      fin = i;
      break;
    }
  }
  const props = new Set<string>();
  for (const [, corps] of regles(css.slice(css.indexOf("{", debut) + 1, fin))) {
    for (const decl of corps.split(";")) {
      const nomProp = decl.split(":")[0]?.trim();
      if (nomProp) props.add(nomProp);
    }
  }
  return props;
}

describe("STYLES — rien n'anime au repos, rien ne repeint", () => {
  const animations = regles(STYLES).filter(([, corps]) =>
    /animation\s*:\s*[a-z]/.test(corps),
  );

  it("toute animation infinie est portée par un état d'activité", () => {
    const auRepos = animations
      .filter(([, corps]) => corps.includes("infinite"))
      .map(([sel]) => sel)
      .filter((sel) => !/\.flowing|\.connected|\.live/.test(sel));
    expect(auRepos).toEqual([]);
  });

  it("le filet est immobile : plus aucune animation sur `.bar::before`", () => {
    const filet = regles(STYLES).find(([sel]) => sel === ".bar::before");
    expect(filet?.[1]).toBeDefined();
    expect(filet?.[1]).not.toMatch(/animation/);
  });

  it("chaque animation n'écrit que transform et opacity (compositeur)", () => {
    const noms = new Set<string>();
    for (const [, corps] of animations) {
      const m = /animation\s*:\s*([a-z][\w-]*)/.exec(corps);
      if (m?.[1] && m[1] !== "none") noms.add(m[1]);
    }
    expect([...noms].sort()).toEqual(["nf-ring", "nf-sweep"]);
    for (const nom of noms) {
      expect([...proprietesAnimees(STYLES, nom)].sort(), nom).toEqual([
        "opacity",
        "transform",
      ]);
    }
  });

  it("prefers-reduced-motion coupe le balayage et les halos", () => {
    const reduit = [
      ...STYLES.matchAll(
        /@media \(prefers-reduced-motion: reduce\) \{([^]*?)\}\s*\}/g,
      ),
    ]
      .map((m) => m[1] ?? "")
      .join("\n");
    for (const sel of [
      ".bar.flowing::after",
      ".dot.connected::after",
      ".rt.live .rt-dot::after",
    ]) {
      expect(reduit, sel).toContain(sel);
    }
  });
});

let bar: DebugBar | null = null;
afterEach(() => {
  bar?.unmount();
  bar = null;
});

function monter(): HTMLElement {
  bar = new DebugBar({
    client: fakeSocket(),
    network: false,
    frontend: { framework: "svelte5", name: "app", viteOrigin: "" },
  });
  bar.mount();
  const host = document.getElementById("nodefony-debugbar");
  const el = host?.shadowRoot?.querySelector<HTMLElement>(".bar");
  if (!el) throw new Error("barre non montée");
  return el;
}

const hmr = (): boolean =>
  window.dispatchEvent(
    new CustomEvent(HMR_EVENT, { detail: { kind: "update", path: "/a.ts" } }),
  );

/** Fin d'un tour d'animation, telle que le navigateur la remonte. */
function finDeTour(cible: Element, nom = "nf-sweep"): void {
  const ev = new Event("animationiteration", { bubbles: true });
  Object.defineProperty(ev, "animationName", { value: nom });
  cible.dispatchEvent(ev);
}

describe("le filet balaie pendant une activité, puis s'immobilise", () => {
  it("au repos : aucune classe d'activité", () => {
    expect(monter().classList.contains("flowing")).toBe(false);
  });

  it("une mise à jour HMR lance le balayage ; un tour sans activité l'arrête", () => {
    const el = monter();
    hmr();
    expect(el.classList.contains("flowing")).toBe(true);
    finDeTour(el);
    expect(el.classList.contains("flowing")).toBe(false);
  });

  it("une activité pendant le tour reconduit UN tour, pas davantage", () => {
    const el = monter();
    hmr();
    hmr();
    finDeTour(el);
    expect(el.classList.contains("flowing")).toBe(true);
    finDeTour(el);
    expect(el.classList.contains("flowing")).toBe(false);
  });

  it("le tour d'une AUTRE animation de la barre ne l'arrête pas", () => {
    const el = monter();
    hmr();
    const enfant = el.querySelector(".strip") ?? el.firstElementChild;
    if (!enfant) throw new Error("barre vide");
    finDeTour(enfant, "nf-ring");
    finDeTour(el, "nf-ring");
    expect(el.classList.contains("flowing")).toBe(true);
  });

  it("un pont HMR mal formé est ignoré, sans lever", () => {
    const el = monter();
    window.dispatchEvent(new CustomEvent(HMR_EVENT, { detail: { kind: 42 } }));
    window.dispatchEvent(new CustomEvent(HMR_EVENT, { detail: null }));
    window.dispatchEvent(new Event(HMR_EVENT));
    expect(el.classList.contains("flowing")).toBe(false);
  });
});
