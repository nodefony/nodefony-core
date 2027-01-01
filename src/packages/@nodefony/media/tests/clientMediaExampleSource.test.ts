/**
 * L'exemple « une source à soi » du skill : ce qui est écrit est ce qui est
 * éprouvé, et une application n'a besoin que de l'entrée publique.
 */
import { readFileSync } from "node:fs";
import { OfflineAudioContext, OscillatorNode } from "node-web-audio-api";
import { format } from "prettier";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SourcesHost } from "../src/web/sources/index";
import { openSources } from "./exampleSource";
import { renderChannels } from "./offlineRender";

const SR = 48_000;
const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const nothing = (): never => {
  throw new Error("aucun élément, aucun flux ici");
};
const hostOf = (context: BaseAudioContext): SourcesHost => ({
  context,
  element: nothing,
  input: nothing,
});

describe("une source à soi, dans l'application", () => {
  beforeEach(() => {
    vi.stubGlobal("OscillatorNode", OscillatorNode);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("le skill montre exactement ce fichier, au nom publié près", async () => {
    // Le nom publié est plus court : prettier peut recouper la ligne d'import.
    const example = await format(
      read("exampleSource.ts").replaceAll(
        "../src/web/sources/index",
        "@nodefony/media/web/sources",
      ),
      { parser: "typescript" },
    );
    expect(
      read("../skills/nodefony-media/references/api/web-sources.md"),
    ).toContain(`\`\`\`ts\n${example}\`\`\``);
  });

  it("s'offre, s'ouvre, sonne à sa fréquence, se retrouve et se ferme", async () => {
    const context = new OfflineAudioContext(1, SR, SR);
    const sources = openSources(hostOf(context));
    const { tone } = sources.types;
    const [offer] = (await tone.offers?.(new AbortController().signal)) ?? [];
    if (offer === undefined) throw new Error("rien d'offert");
    await tone.prepare();
    const source = await tone.open(offer.ask);
    expect([source.type, source.label, source.hz]).toEqual([
      "tone",
      "440 Hz",
      440,
    ]);
    expect(tone.holder({ hz: 440 })).toBe(source);
    await expect(tone.open({ hz: 440 })).rejects.toMatchObject({
      reason: "busy",
    });

    source.sound?.[0].node.connect(context.destination);
    const [heard = new Float32Array()] = await renderChannels(context);
    let rises = 0;
    for (let i = 1; i < heard.length; i++)
      if ((heard[i - 1] ?? 0) < 0 && (heard[i] ?? 0) >= 0) rises++;
    expect(Math.abs(rises - 440)).toBeLessThanOrEqual(1);

    await source.close();
    expect(source.state.phase).toBe("closed");
    expect(sources.list).toEqual([]);
    expect(tone.holder({ hz: 440 })).toBeNull();
  });
});
