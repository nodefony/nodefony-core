// D'où vient le coût d'un dessin à deux images 1080p (ADR D16, l'incrustation
// dans Firefox) : chaque VOIE d'envoi d'une image à la carte graphique, étape
// par étape — préparation (copie, ImageBitmap), appel WebGL, dessin, attente
// de la carte ("finish=1" : gl.finish), image de sortie tirée du canvas, et sa
// copie dans un canvas 2D de la page (une sur cinq). D'abord les PIXELS : les
// deux vidéos arrêtées sur une image, chaque voie comparée à la voie "frame"
// (texImage2D d'une VideoFrame, celle de la lib) sur l'image entière.
//
// Requête : thread=worker (défaut) ou page ; paths=frame.sub.bitmap.small.yuv.rgba
// (et video, dans la page) ; s=5 (secondes par voie) ; finish=1 ; onarrival=1 (l'envoi
// dès l'arrivée de l'image) ; init=1 (l'image prise avec sa taille affichée).
import { createUploader, UPLOAD_PATHS } from "./upload.core";
import type {
  IUploader,
  IUploadPixels,
  IUploadRun,
  UploadPath,
} from "./upload.core";
import { nth } from "./nth";
import { playVideos, query, stageCanvas, start, wait } from "./page";

const inPage = query.get("thread") === "page";
const seconds = Number(query.get("s") ?? 5);
const finish = query.get("finish") === "1";
/** L'envoi dès l'arrivée de l'image, et l'image prise avec sa taille affichée : ce que fait la lib. */
const onArrival = query.get("onarrival") === "1";
const sized = query.get("init") === "1";
/** Les essais sur la sortie : alpha=1, keep=1 (preserveDrawingBuffer), output=transfer|pixels. */
const options = {
  alpha: query.get("alpha") === "1",
  keep: query.get("keep") === "1",
  output: query.get("output") ?? "canvas",
};
const asked = (
  query.get("paths") ??
  (inPage ? "frame.video.yuv" : "frame.sub.bitmap.small.yuv.rgba")
).split(".");
const paths = UPLOAD_PATHS.filter((v) => asked.includes(v));

start(async () => {
  const videos = await playVideos("a.mp4", "b.mp4");
  const canvas = stageCanvas(1920, 1080);
  const copy = stageCanvas(1920, 1080).getContext("2d");
  let outputs = 0;
  let copies = 0;
  let copyMs = 0;
  const seen: string[] = [];
  const onOutput = (frame: VideoFrame): void => {
    if (outputs++ % 5 === 0 && copy !== null) {
      const t0 = performance.now();
      copy.drawImage(frame, 0, 0);
      copyMs += performance.now() - t0;
      // Un point de la sortie (dans l'image du haut à gauche) : elle n'est ni vide ni périmée.
      if (copies % 20 === 0)
        seen.push(copy.getImageData(100, 100, 1, 1).data.slice(0, 3).join(","));
      copies++;
    }
    frame.close();
  };

  let uploader: IUploader;
  if (inPage) uploader = createUploader(canvas, onOutput, options);
  else {
    const worker = new Worker(new URL("./upload.worker.ts", import.meta.url), {
      type: "module",
    });
    const offscreen = canvas.transferControlToOffscreen();
    worker.postMessage({ canvas: offscreen, options }, [offscreen]);
    let n = 0;
    const pending = new Map<number, (result: unknown) => void>();
    worker.addEventListener(
      "message",
      (
        e: MessageEvent<{ frame?: VideoFrame; n?: number; result?: unknown }>,
      ) => {
        if (e.data.frame !== undefined) onOutput(e.data.frame);
        else if (e.data.n !== undefined) {
          pending.get(e.data.n)?.(e.data.result);
          pending.delete(e.data.n);
        }
      },
    );
    const ask = <T>(message: Record<string, unknown>): Promise<T> =>
      new Promise((resolve) => {
        const k = ++n;
        // Le Worker rend ce que le socle rend : le type est celui de la demande.
        pending.set(k, (result) => resolve(result as T));
        worker.postMessage({ ...message, n: k }, []);
      });
    uploader = {
      set: (i, f) =>
        worker.postMessage({ i, f }, f instanceof VideoFrame ? [f] : []),
      run: (run, ms, f, early) =>
        ask<IUploadRun>({ run, ms, finish: f, onArrival: early === true }),
      pixels: (pixels, i) => ask<IUploadPixels>({ pixels, i }),
    };
  }
  let wrapMs = 0;
  let wraps = 0;
  const send = (i: number, path: UploadPath): void => {
    const v = nth(videos, i, "vidéos");
    if (path === "video") {
      uploader.set(i, v);
      return;
    }
    const t0 = performance.now();
    const f = sized
      ? new VideoFrame(v, {
          displayWidth: v.videoWidth,
          displayHeight: v.videoHeight,
        })
      : new VideoFrame(v);
    wrapMs += performance.now() - t0;
    wraps++;
    uploader.set(i, f);
  };

  // Les pixels : une image arrêtée, la même pour toutes les voies.
  await wait(500);
  await Promise.all(
    videos.map(
      (v) =>
        new Promise<void>((resolve) => {
          v.pause();
          v.addEventListener("seeked", () => resolve(), { once: true });
          v.currentTime = 2;
        }),
    ),
  );
  await wait(500);
  const pixels: IUploadPixels[][] = [];
  for (const path of paths) {
    const both: IUploadPixels[] = [];
    for (let i = 0; i < 2; i++) {
      send(i, path);
      both.push(await uploader.pixels(path, i));
    }
    pixels.push(both);
  }

  // La cadence : les vidéos jouent, chaque voie à son tour.
  let current: UploadPath = "frame";
  const shown = [0, 0];
  videos.forEach((v, i) => {
    const on = (): void => {
      shown[i] = (shown[i] ?? 0) + 1;
      send(i, current);
      v.requestVideoFrameCallback(on);
    };
    v.requestVideoFrameCallback(on);
  });
  await Promise.all(videos.map((v) => v.play()));
  await wait(1000);
  const runs: unknown[] = [];
  for (const path of paths) {
    current = path;
    await wait(300);
    const before = [
      outputs,
      shown[0] ?? 0,
      shown[1] ?? 0,
      copies,
      copyMs,
      wraps,
      wrapMs,
    ] as const;
    const t0 = performance.now();
    const run = await uploader.run(path, seconds * 1000, finish, onArrival);
    const s = (performance.now() - t0) / 1000;
    const per = (k: number, now: number): number =>
      Math.round(((now - (before[k] ?? 0)) / s) * 10) / 10;
    const each = (sum: number, count: number): number =>
      count === 0 ? 0 : Math.round((sum / count) * 100) / 100;
    runs.push({
      ...run,
      outputsPerS: per(0, outputs),
      videosShown: [per(1, shown[0] ?? 0), per(2, shown[1] ?? 0)],
      frameWrapMs: each(wrapMs - before[6], wraps - before[5]),
      pageCopyMs: each(copyMs - before[4], copies - before[3]),
    });
  }
  return {
    thread: inPage ? "page" : "worker",
    finish,
    onArrival,
    sized,
    options,
    pixels,
    runs,
    outputSeen: seen,
  };
});
