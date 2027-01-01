// Un direct HLS pris en MP4, page cachée au milieu (ADR 0034, D27).
import { createMp4Capture, memorySink } from "../../../src/web/capture/index";
import { createMixer } from "../../../src/web/mixer/index";
import { hlsParts } from "../../../src/web/sources/index";
import type { Case } from "./page";
import { check, note, setVisibility, until, upload, wait } from "./page";

const TAKE_S = 20;
const VISIBLE_S = 4;
const HIDDEN_S = 10;

const take =
  (image: "decode" | "element"): Case =>
  async () => {
    const ctx = new AudioContext({ sampleRate: 48_000 });
    await ctx.resume();
    const { openHls } = await hlsParts({ image });
    const { source } = await openHls(
      // Une adresse neuve : le direct commence avec la page.
      { url: `/live/${String(Date.now())}.m3u8`, label: "direct" },
      {
        id: "live",
        type: "hls",
        context: ctx,
        signal: new AbortController().signal,
        element: (el) => ctx.createMediaElementSource(el),
        input: () => {
          throw new Error("aucun flux ici");
        },
        rekey: () => () => undefined,
      },
    );
    const mixer = await createMixer({ width: 640, height: 360, fps: 25 });
    mixer.add("live", source.image.mixer);
    source.onChange((fact) => {
      if (fact === "image") mixer.add("live", source.image.mixer);
    });
    let outputs = 0;
    const off = mixer.output.subscribe((frame) => {
      outputs++;
      frame.close();
    });
    const flowing = await until(() => outputs > 25, 15_000);
    off();
    check("le direct est à l'antenne", flowing, outputs);

    const sink = memorySink();
    const [{ node }] = source.sound;
    const capture = createMp4Capture({
      sink,
      audio: { node, context: ctx },
      video: mixer.output,
    });
    await capture.start();
    await wait(VISIBLE_S * 1000);
    await setVisibility("hidden");
    const from = capture.seconds;
    await wait(HIDDEN_S * 1000);
    const to = capture.seconds;
    await setVisibility("visible");
    await wait(Math.max(0, TAKE_S - capture.seconds) * 1000);
    const result = await capture.stop();
    note("prise", result);
    check("la prise dure 20 s", result.seconds > TAKE_S - 1, result.seconds);
    check(
      "le direct n'est pas perdu",
      source.state.phase === "ready",
      source.state,
    );
    await upload("live.mp4", sink.blob());
    await upload("live.json", JSON.stringify({ image, from, to }));
    mixer.close();
    await source.close();
    await ctx.close();
  };

export const cases = { decode: take("decode"), element: take("element") };
