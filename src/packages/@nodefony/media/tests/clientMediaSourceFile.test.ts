/**
 * Un fichier comme source (ADR `0034-media-contrat.md`, D26, étape 5), sur un faux
 * conteneur : la traduction des états, des pannes et des langues. Le vrai est
 * jugé dans Chrome (`clientMediaSourcesChrome.test.ts`).
 */
import { OfflineAudioContext } from "node-web-audio-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContainerSourceState } from "../src/web/container/source";
import { createSources, fileDriver } from "../src/web/sources/index";
import type { IFileSource } from "../src/web/sources/index";

const context = new OfflineAudioContext(2, 128, 48_000);

/** Le conteneur vu de la source : ce qu'il annonce, ce qu'on lui commande. */
const container = () => {
  const states = new Set<(s: ContainerSourceState) => void>();
  const errors = new Set<(e: Error) => void>();
  const asked: string[] = [];
  const src = {
    state: "paused" as ContainerSourceState,
    asked,
    tracks: ["fra", "ger", "und", undefined, "?!"].map((language, id) => ({
      id,
      language,
      layout: "stereo",
      node: context.createGain(),
    })),
    info: { tracks: [] },
    skipped: [],
    video: null,
    durationS: 10,
    endS: 10,
    positionS: 0,
    buffered: 2,
    timeAt: () => 0,
    contextTimeAt: () => 0,
    say(state: ContainerSourceState) {
      src.state = state;
      for (const f of states) f(state);
    },
    fail(e: Error) {
      src.say("error");
      for (const f of errors) f(e);
    },
    play() {
      asked.push("play");
      src.say("playing");
    },
    pause() {
      asked.push("pause");
      src.say("paused");
    },
    seek(to: number) {
      asked.push("seek");
      return Promise.resolve(to);
    },
    close() {
      asked.push(`close:${src.state}`);
      return Promise.resolve();
    },
    on(type: "state" | "error", f: never) {
      const set: Set<never> =
        type === "state" ? (states as Set<never>) : (errors as Set<never>);
      set.add(f);
      return () => set.delete(f);
    },
  };
  return src;
};
let current = container();
let opening: () => Promise<unknown> = () => Promise.resolve(current);
vi.mock("../src/web/container/source", () => ({
  openContainerSource: () => opening(),
}));

const open = (name = "essai.son.mp4"): Promise<IFileSource> =>
  createSources(
    {
      context,
      element: () => {
        throw new Error("aucun élément ici");
      },
      input: () => {
        throw new Error("aucun flux ici");
      },
    },
    { file: fileDriver() },
  ).types.file.open({ media: new File(["x"], name) });
const named = (name: string, reason?: string): Error =>
  Object.assign(
    new Error("dit"),
    { name },
    reason === undefined ? {} : { reason },
  );

beforeEach(() => {
  current = container();
  opening = () => Promise.resolve(current);
});

describe("un fichier comme source", () => {
  it("son nom, ses pistes, leurs langues en RFC 5646", async () => {
    const f = await open();
    expect(f.label).toBe("essai.son");
    expect(f.sound.map((t) => t.lang)).toEqual(["fr", "de", null, null, null]);
    expect(f.sound[1]?.label).toBe("Piste 2");
    expect([f.kind, f.image, f.transport.durationS]).toEqual([
      "music",
      null,
      10,
    ]);
  });

  it("ses états : prêt, en attente ; la lecture s'annonce, le saut aussi", async () => {
    const f = await open();
    const facts: string[] = [];
    f.onChange((x) => facts.push(x === "state" ? f.state.phase : x));
    current.say("waiting");
    current.say("playing");
    current.say("ended");
    await f.transport.seek(3);
    expect(facts).toEqual([
      "waiting",
      "transport",
      "ready",
      "transport",
      "transport",
      "transport",
    ]);
  });

  it.each([
    [named("FormatError", "truncated"), "format"],
    [named("ContainerSourceError", "decoder"), "format"],
    [new TypeError("Failed to fetch"), "network"],
  ])("tombée en lecture (%s) : %s", async (cause, loss) => {
    const f = await open();
    current.fail(cause);
    expect(f.state).toEqual({ phase: "lost", loss });
  });

  it("tombée avant d'être rendue : perdue dès l'ouverture", async () => {
    current.state = "error";
    expect((await open()).state.phase).toBe("lost");
  });

  it.each([
    [named("FormatError", "truncated"), "format"],
    [named("ContainerSourceError", "decoder"), "format"],
    [named("ContainerSourceError", "unsupported"), "unsupported"],
    [named("ContainerSourceError", "limit"), "unsupported"],
    [named("ContainerSourceError", "state"), "failed"],
    [new DOMException("parti", "NotFoundError"), "missing"],
  ])("refusée (%s) : %s", async (cause, reason) => {
    opening = () => Promise.reject(cause);
    await expect(open()).rejects.toMatchObject({ reason });
  });

  it("fermée en pleine lecture : un fondu que rien ne défait, puis tout est rendu", async () => {
    const f = await open();
    f.transport.play();
    const done = f.close();
    f.transport.play();
    await expect(f.transport.seek(1)).rejects.toMatchObject({
      reason: "aborted",
    });
    await done;
    expect(current.asked).toEqual(["play", "pause", "close:paused"]);
  });
});
