// D'où vient le coût d'un dessin à deux images 1080p (ADR D16, l'incrustation
// dans Firefox) : chaque VOIE d'envoi d'une image à la carte graphique, étape
// par étape — préparation (copie, ImageBitmap), appel WebGL, dessin, attente
// de la carte ("fin=1" : gl.finish), image de sortie tirée du canvas, et sa
// copie dans un canvas 2D de la page (une sur cinq). D'abord les PIXELS : les
// deux vidéos arrêtées sur une image, chaque voie comparée à la voie "frame"
// (texImage2D d'une VideoFrame, celle de la lib) sur l'image entière.
//
// Requête : fil=worker (défaut) ou page ; voies=frame.sub.bitmap.petit.yuv.rgba
// (et video, dans la page) ; s=5 (secondes par voie) ; fin=1 ; tot=1 (l'envoi
// dès l'arrivée de l'image) ; init=1 (l'image prise avec sa taille affichée).
import { createEnvoi, VOIES } from "./envoi.core";
import type { IEnvoi, IEnvoiPixels, IEnvoiRun, Voie } from "./envoi.core";
import { playVideos, query, stageCanvas, start, wait } from "./page";

const inPage = query.get("fil") === "page";
const seconds = Number(query.get("s") ?? 5);
const fin = query.get("fin") === "1";
/** L'envoi dès l'arrivée de l'image, et l'image prise avec sa taille affichée : ce que fait la lib. */
const tot = query.get("tot") === "1";
const sized = query.get("init") === "1";
/** Les essais sur la sortie : alpha=1, garde=1 (preserveDrawingBuffer), sortie=transfert|pixels. */
const options = {
  alpha: query.get("alpha") === "1",
  garde: query.get("garde") === "1",
  sortie: query.get("sortie") ?? "canvas",
};
const asked = (
  query.get("voies") ??
  (inPage ? "frame.video.yuv" : "frame.sub.bitmap.petit.yuv.rgba")
).split(".");
const voies = VOIES.filter((v) => asked.includes(v));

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

  let envoi: IEnvoi;
  if (inPage) envoi = createEnvoi(canvas, onOutput, options);
  else {
    const worker = new Worker(new URL("./envoi.worker.ts", import.meta.url), {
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
    envoi = {
      set: (i, f) =>
        worker.postMessage({ i, f }, f instanceof VideoFrame ? [f] : []),
      run: (run, ms, f, early) =>
        ask<IEnvoiRun>({ run, ms, fin: f, tot: early === true }),
      pixels: (pixels, i) => ask<IEnvoiPixels>({ pixels, i }),
    };
  }
  let wrapMs = 0;
  let wraps = 0;
  const send = (i: number, voie: Voie): void => {
    const v = videos[i];
    if (voie === "video") {
      envoi.set(i, v);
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
    envoi.set(i, f);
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
  const pixels: IEnvoiPixels[][] = [];
  for (const voie of voies) {
    const both: IEnvoiPixels[] = [];
    for (let i = 0; i < 2; i++) {
      send(i, voie);
      both.push(await envoi.pixels(voie, i));
    }
    pixels.push(both);
  }

  // La cadence : les vidéos jouent, chaque voie à son tour.
  let current: Voie = "frame";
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
  for (const voie of voies) {
    current = voie;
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
    const run = await envoi.run(voie, seconds * 1000, fin, tot);
    const s = (performance.now() - t0) / 1000;
    const per = (k: number, now: number): number =>
      Math.round(((now - (before[k] ?? 0)) / s) * 10) / 10;
    const each = (sum: number, count: number): number =>
      count === 0 ? 0 : Math.round((sum / count) * 100) / 100;
    runs.push({
      ...run,
      sortiesParS: per(0, outputs),
      videosMontrees: [per(1, shown[0] ?? 0), per(2, shown[1] ?? 0)],
      enveloppeMs: each(wrapMs - before[6], wraps - before[5]),
      copiePageMs: each(copyMs - before[4], copies - before[3]),
    });
  }
  return {
    fil: inPage ? "page" : "worker",
    fin,
    tot,
    sized,
    options,
    pixels,
    runs,
    sortieVue: seen,
  };
});
