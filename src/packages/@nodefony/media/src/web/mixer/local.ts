/**
 * Le cœur du mélangeur sur place, sur un canvas de la page (ou à elle) : le
 * repli quand le Worker ne démarre pas. Un morceau à part (`import()`) : une
 * page dont le Worker démarre — le cas courant — n'en charge rien.
 */
import type { IMixerCoreOptions } from "./core";
import { createRenderer } from "./gl";
import { browserCore } from "./host";
import type { IBrowserCore } from "./host";
import type { IEngineIo, IEngineLink } from "./link";
import { createOutlets } from "./outlets";
import { MixerError } from "./sources";

const epoch = (pageMs: number): number => performance.timeOrigin + pageMs;

/** Le cœur sur place, sur un canvas de la page (ou à elle). */
export const localLink = (
  canvas: HTMLCanvasElement | OffscreenCanvas,
  options: IMixerCoreOptions,
  webgl1: boolean,
  shown: boolean,
  io: IEngineIo,
): IEngineLink => {
  const renderer = createRenderer(canvas, { webgl1 });
  if (renderer === null) throw new MixerError("webgl");
  const now = (): number => performance.now();
  let mixer: IBrowserCore | null = null;
  const outlets = createOutlets(
    (frame, at, repeat) => io.output(frame, at, repeat),
    epoch,
    (on, repeats, joined) => mixer?.want(on, repeats, joined),
  );
  const core = browserCore(
    canvas,
    renderer,
    options,
    shown,
    now,
    {
      state: (st) => io.state(st),
      take: (t) => io.take(t),
      armed: (e) => io.armed(e),
      output: (frame, at, repeat) => outlets.send(frame, at, repeat),
      fault: (id, f) => io.fault(id, f),
    },
    (target) => createRenderer(target, { webgl1 }),
  );
  mixer = core;
  return {
    inWorker: false,
    api: renderer.api,
    add: (id, watched) => core.core.add(id, watched),
    preview: (display) => Promise.resolve(core.preview(display)),
    remove: (id) => core.core.remove(id),
    generate: (id, image) => core.generate(id, image),
    frame: (id, frame, at, when) => core.frame(id, frame, at, now(), when),
    want: (on, repeats, joined) => outlets.setPage(on, repeats, joined),
    pipe: (k, port, repeats) => outlets.pipe(k, port, repeats),
    unpipe: (k) => outlets.unpipe(k),
    gesture: (g) => {
      core.core.gesture(g);
    },
    define: (kind, spec) => Promise.resolve(core.core.define(kind, spec)),
    clock: (perfMs, regieS, rate) => core.core.clock(perfMs, regieS, rate),
    stats: () =>
      Promise.resolve({
        ...core.stats(),
        pageDropped: 0,
        pipeDropped: outlets.dropped,
      }),
    stop: () => {
      outlets.close();
      core.stop();
    },
  };
};
