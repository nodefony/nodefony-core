// L'antenne figée sans défaut (constaté le 2026-12-22, Safari 27.2) : un flux
// en direct (une webcam, un participant de visio) dont le navigateur date les
// images sur une AUTRE horloge que son rappel d'image — on le prend à
// l'antenne, on le quitte (AUTO), et l'antenne doit SUIVRE : des sorties, la
// bonne image, aucun défaut. Puis la source d'en face est rechargée sur la
// même `<video>` (un changement de chaîne), et on revient.
//
// Sans caméra : un canvas animé passe par une boucle WebRTC locale — sa piste
// d'arrivée porte de vraies dates de flux (dans Safari : l'horloge de la
// machine).
//
// Requête : case=stream (`fromTrack` de la piste : sa `<video>` dans Safari, son
// flux dans Chrome), case=video (`fromVideo` d'une `<video>` qui montre la
// piste), case=canvas (`fromVideo` d'une `<video>` qui montre le canvas même :
// un flux SANS dates) ; worker=0 (rendu dans la page).
import {
  createMixer,
  fromTrack,
  fromVideo,
} from "../../../src/web/mixer/index";
import { nth } from "./nth";
import { playVideos, query, stageCanvas, start, wait } from "./page";

interface IPhase {
  readonly outputs: number;
  readonly image: string;
}

/** La piste d'arrivée d'une boucle WebRTC locale qui envoie `track`. */
async function looped(track: MediaStreamTrack): Promise<MediaStreamTrack> {
  const a = new RTCPeerConnection();
  const b = new RTCPeerConnection();
  a.addEventListener("icecandidate", (e) => {
    if (e.candidate !== null) void b.addIceCandidate(e.candidate);
  });
  b.addEventListener("icecandidate", (e) => {
    if (e.candidate !== null) void a.addIceCandidate(e.candidate);
  });
  const arrived = new Promise<MediaStreamTrack>((resolve) => {
    b.addEventListener("track", (e) => {
      resolve(e.track);
    });
  });
  a.addTrack(track, new MediaStream([track]));
  const offer = await a.createOffer();
  await a.setLocalDescription(offer);
  await b.setRemoteDescription(offer);
  const answer = await b.createAnswer();
  await b.setLocalDescription(answer);
  await a.setRemoteDescription(answer);
  return arrived;
}

/** Une `<video>` muette qui montre `track`. */
async function shows(track: MediaStreamTrack): Promise<HTMLVideoElement> {
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.srcObject = new MediaStream([track]);
  document.getElementById("stage")?.append(v);
  await v.play();
  return v;
}

start(async () => {
  const tv = nth(await playVideos("a.mp4"), 0, "vidéos");
  const scenario = query.get("case") ?? "stream";

  // La « webcam » : magenta, un trait blanc qui bouge.
  const scene = stageCanvas(640, 360);
  const ctx = scene.getContext("2d");
  if (ctx === null) throw new Error("canvas 2D absent");
  let n = 0;
  const paint = (): void => {
    ctx.fillStyle = "#c0c";
    ctx.fillRect(0, 0, 640, 360);
    ctx.fillStyle = "#fff";
    ctx.fillRect((n++ * 8) % 640, 120, 40, 120);
  };
  paint();
  const painting = setInterval(paint, 40);
  const local = scene.captureStream(25).getVideoTracks().at(0);
  if (local === undefined) throw new Error("piste du canvas absente");
  const track = scenario === "canvas" ? local : await looped(local);

  const mixer = await createMixer({
    canvas: stageCanvas(320, 180),
    worker: query.get("worker") !== "0",
  });
  const faults: string[] = [];
  const t0 = performance.now();
  mixer.on("fault", (f) =>
    faults.push(
      `${String(Math.round(performance.now() - t0))} ${f.id}=${String(f.fault)}`,
    ),
  );

  // Chaque sortie : sa date, et QUI est à l'image (le magenta de la webcam, ou non).
  const outs: number[] = [];
  let who = "";
  const probe = new OffscreenCanvas(64, 36);
  const pctx = probe.getContext("2d", { willReadFrequently: true });
  mixer.output.subscribe((frame, at) => {
    outs.push(at);
    if (pctx !== null) {
      pctx.drawImage(frame, 0, 0, 64, 36);
      const [r = 0, g = 0, b = 0] = pctx.getImageData(2, 18, 1, 1).data;
      who = r > 150 && g < 90 && b > 150 ? "cam" : "tv";
    }
    frame.close();
  });

  mixer.add(
    "cam",
    scenario === "stream"
      ? fromTrack(track)
      : fromVideo(await shows(track), { mode: "display" }),
  );
  mixer.add("tv", fromVideo(tv));
  mixer.setDuration(0.5);

  /** Les sorties de la fenêtre qui commence maintenant, et qui est à l'image à sa fin. */
  const during = async (ms: number): Promise<IPhase> => {
    const from = outs.length;
    await wait(ms);
    return { outputs: outs.length - from, image: who };
  };

  const cam = await during(2000);
  mixer.auto();
  await wait(1000);
  const onTv = await during(2000);
  // Un changement de chaîne : la même `<video>`, une autre source.
  tv.src = "/media/b.mp4";
  await tv.play();
  await wait(500);
  const reloaded = await during(2000);
  mixer.auto();
  await wait(1000);
  const back = await during(2000);

  const stats = await mixer.stats();
  const program = mixer.state.program;
  const worker = mixer.inWorker;
  clearInterval(painting);
  mixer.close();
  // 2 s à 25 images/s : 50 sorties machine au calme. Le critère ne juge pas
  // la cadence (elle dépend de la charge) : une antenne figée n'en sort
  // AUCUNE, dix disent qu'elle suit.
  const follows = (p: IPhase, image: string): boolean =>
    p.outputs >= 10 && p.image === image;
  return {
    ok:
      follows(cam, "cam") &&
      follows(onTv, "tv") &&
      follows(reloaded, "tv") &&
      follows(back, "cam") &&
      faults.length === 0,
    scenario,
    worker,
    phases: { cam, tv: onTv, reloaded, back },
    faults,
    program,
    received: stats?.received,
    monotone: outs.slice(1).every((t, i) => t > (outs[i] ?? t)),
  };
});
