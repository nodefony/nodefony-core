/**
 * Banc `embed` — la page qui joue la console : elle capture un lecteur
 * embarqué d'un autre site et mesure ce qu'elle en reçoit.
 *
 * Deux voies : `self` (le lecteur est dans cette page, on capture son propre
 * onglet) et `tab` (le lecteur est dans une scène, un second onglet à nous).
 * Les échantillons sont lus tels que le navigateur les livre
 * (MediaStreamTrackProcessor), sans passer par un AudioContext.
 */
/* oxlint-disable no-undef -- une page de navigateur : ses globaux sont les siens */
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const epoch = () => performance.timeOrigin + performance.now();
const dB = (a) => (a > 0 ? Math.round(200 * Math.log10(a)) / 10 : -Infinity);
const median = (list) => {
  if (list.length === 0) return null;
  const s = list.toSorted((a, b) => a - b);
  return Math.round(s[s.length >> 1] * 10) / 10;
};
const spread = (list) =>
  list.length === 0
    ? null
    : [
        Math.round(Math.min(...list) * 10) / 10,
        median(list),
        Math.round(Math.max(...list) * 10) / 10,
      ];

const flashes = [];
const visibility = [];
const playerEvents = [];
let onTargets = null;
addEventListener("message", (e) => {
  const d = e.data;
  if (d?.type === "flash") flashes.push(d);
  else if (d?.type === "targets") onTargets?.(d);
  else if (d?.type === "visibility") visibility.push(d);
  else if (d?.type === "player") playerEvents.push(d);
});

/** L'amplitude d'une fréquence dans un bloc (Goertzel, fenêtre de Hann). */
const amplitude = (x, from, length, hz, rate) => {
  const w = (2 * Math.PI * hz) / rate;
  let re = 0;
  let im = 0;
  let sum = 0;
  for (let i = 0; i < length; i++) {
    const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (length - 1));
    const v = x[from + i] * win;
    re += v * Math.cos(w * i);
    im -= v * Math.sin(w * i);
    sum += win;
  }
  return (2 * Math.hypot(re, im)) / sum;
};

const readVideo = async (track, stopAt, rect) => {
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  const c2 = new OffscreenCanvas(2, 1).getContext("2d", {
    willReadFrequently: true,
  });
  const frames = [];
  let width = 0;
  let height = 0;
  for (;;) {
    const left = stopAt - performance.now();
    if (left <= 0) break;
    const r = await Promise.race([reader.read(), wait(left).then(() => null)]);
    if (!r || r.done) break;
    const f = r.value;
    width = f.displayWidth;
    height = f.displayHeight;
    // `rect` : la part de l'image où se tient ce lecteur (capture entière, recadrée par qui la lit).
    const x0 = Math.round(rect.x * width);
    const y0 = Math.round(rect.y * height);
    const w = Math.round(rect.w * width);
    const h = Math.round(rect.h * height);
    c2.drawImage(f, x0 + (w >> 1), y0 + (h >> 1), 1, 1, 0, 0, 1, 1);
    c2.drawImage(f, x0 + 2, y0 + h - 3, 1, 1, 1, 0, 1, 1);
    const d = c2.getImageData(0, 0, 2, 1).data;
    frames.push({
      ts: f.timestamp / 1000,
      at: epoch(),
      white: d[0] > 200 && d[1] > 200 && d[2] > 200,
      corner: d[4] + "," + d[5] + "," + d[6],
      center: d[0] + "," + d[1] + "," + d[2],
    });
    f.close();
  }
  void reader.cancel().catch(() => undefined);
  return { frames, width, height };
};

const readAudio = async (track, stopAt) => {
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  const chunks = [];
  let rate = 0;
  let channels = 0;
  let format = null;
  for (;;) {
    const left = stopAt - performance.now();
    if (left <= 0) break;
    const r = await Promise.race([reader.read(), wait(left).then(() => null)]);
    if (!r || r.done) break;
    const a = r.value;
    rate = a.sampleRate;
    channels = a.numberOfChannels;
    format = a.format;
    const planes = [];
    for (let ch = 0; ch < channels; ch++) {
      const p = new Float32Array(a.numberOfFrames);
      a.copyTo(p, { planeIndex: ch, format: "f32-planar" });
      planes.push(p);
    }
    chunks.push({
      ts: a.timestamp / 1000,
      at: epoch(),
      planes,
      length: a.numberOfFrames,
    });
    a.close();
  }
  void reader.cancel().catch(() => undefined);
  return { chunks, rate, channels, format };
};

/** Ce que la capture rend pendant `seconds` : tailles, cadence, niveaux, canaux, décalages. */
const WHOLE = { x: 0, y: 0, w: 1, h: 1 };
const measure = async (
  video,
  audio,
  seconds,
  { main = 1000, beep = 2000, rect = WHOLE } = {},
) => {
  const stopAt = performance.now() + seconds * 1000;
  const firstFlash = flashes.length;
  const [v, a] = await Promise.all([
    video ? readVideo(video, stopAt, rect) : null,
    audio ? readAudio(audio, stopAt) : null,
  ]);
  const emitted = flashes.slice(firstFlash).filter((f) => f.main === main);
  const out = {};
  const videoOnsets = [];
  if (v) {
    const gaps = [];
    for (let i = 1; i < v.frames.length; i++) {
      gaps.push(v.frames[i].ts - v.frames[i - 1].ts);
      if (v.frames[i].white && !v.frames[i - 1].white)
        videoOnsets.push(v.frames[i]);
    }
    out.video = {
      size: v.width + "x" + v.height,
      frames: v.frames.length,
      perSecond: Math.round((v.frames.length / seconds) * 10) / 10,
      gapMs: spread(gaps),
      corner: v.frames.at(-1)?.corner ?? null,
      center: v.frames.findLast((f) => !f.white)?.center ?? null,
      flashes: videoOnsets.length,
    };
  } else out.video = null;
  const audioOnsets = [];
  if (a && a.chunks.length > 0) {
    const total = a.chunks.reduce((s, c) => s + c.length, 0);
    const data = Array.from(
      { length: a.channels },
      () => new Float32Array(total),
    );
    const starts = [];
    let at = 0;
    let breaks = 0;
    let breakMax = 0;
    let phaseJumps = 0;
    let lastPhase = null;
    for (let i = 0; i < a.chunks.length; i++) {
      const c = a.chunks[i];
      starts.push(at);
      for (let ch = 0; ch < a.channels; ch++) data[ch].set(c.planes[ch], at);
      at += c.length;
      // Une date qui ne suit pas la précédente à 1 ms près : un trou ou un doublon.
      if (i > 0) {
        const p = a.chunks[i - 1];
        const off = Math.abs(c.ts - (p.ts + (p.length * 1000) / a.rate));
        if (off > 1) breaks++;
        if (off > breakMax) breakMax = off;
      }
    }
    // Des échantillons perdus ou doublés décalent la phase du 440 Hz (canal gauche) d'un bloc de 1024 au suivant.
    const BLOCK = 1024;
    const w440 = (2 * Math.PI * 440) / a.rate;
    for (let b = 0; b + BLOCK <= total; b += BLOCK) {
      let re = 0;
      let im = 0;
      for (let k = 0; k < BLOCK; k++) {
        const x =
          data[0][b + k] *
          (0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (BLOCK - 1)));
        re += x * Math.cos(w440 * k);
        im -= x * Math.sin(w440 * k);
      }
      const phase = Math.atan2(im, re);
      if (lastPhase !== null) {
        let d = phase - lastPhase - w440 * BLOCK;
        d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
        if (Math.abs(d) > 0.2) phaseJumps++;
      }
      lastPhase = phase;
    }
    const length = Math.min(65536, total);
    const from = (total - length) >> 1;
    const level = (hz) =>
      data.map((x) => dB(amplitude(x, from, length, hz, a.rate)));
    let peak = 0;
    for (const x of data)
      for (let i = 0; i < total; i++)
        if (Math.abs(x[i]) > peak) peak = Math.abs(x[i]);
    const rms = data.map((x) => {
      let s = 0;
      for (let i = 0; i < total; i++) s += x[i] * x[i];
      return dB(Math.sqrt(s / total));
    });
    out.audio = {
      rate: a.rate,
      channels: a.channels,
      format: a.format,
      seconds: Math.round((total / a.rate) * 100) / 100,
      chunkFrames: a.chunks[0].length,
      // `breaks` : dates qui ne se suivent pas (à 1 ms) ; `phaseJumps` : échantillons vraiment perdus ou doublés.
      breaks,
      breakMaxMs: Math.round(breakMax * 10) / 10,
      phaseJumps,
      clockMinusSamplesMs:
        Math.round(
          (a.chunks.at(-1).ts +
            (a.chunks.at(-1).length * 1000) / a.rate -
            a.chunks[0].ts -
            (total * 1000) / a.rate) *
            10,
        ) / 10,
      peakDb: dB(peak),
      rmsDb: rms,
      // Émis : -60 dBFS chacune ; 440 à gauche seule, 660 à droite seule.
      levelsDb: Object.fromEntries(
        [100, 440, 660, main, 5000, 10000, 15000, 19000].map((hz) => [
          hz,
          level(hz),
        ]),
      ),
      ownDb: level(3000),
    };
    // Le début de chaque bip : fenêtre de 5 ms, pas de 1 ms, seuil à la moitié de son niveau.
    const x = data[0];
    const window = Math.round(a.rate * 0.005);
    const hop = Math.round(a.rate * 0.001);
    let quietSince = 0;
    let chunk = 0;
    for (let i = 0; i + window <= total; i += hop) {
      const loud = amplitude(x, i, window, beep, a.rate) > 0.0015;
      if (loud && i - quietSince > a.rate * 0.3 && i > 0) {
        while (chunk + 1 < starts.length && starts[chunk + 1] <= i + window)
          chunk++;
        const c = a.chunks[chunk];
        audioOnsets.push({
          ts: c.ts + ((i + window / 2 - starts[chunk]) * 1000) / a.rate,
          at: c.at,
        });
      }
      if (loud) quietSince = i + window;
    }
    out.audio.beeps = audioOnsets.length;
  } else out.audio = null;
  // Son moins image, pour le même flash : positif, le son est en retard.
  const byDate = [];
  const byArrival = [];
  for (const f of videoOnsets) {
    const b = audioOnsets.find((o) => Math.abs(o.ts - f.ts) < 400);
    if (b) byDate.push(b.ts - f.ts);
    const c = audioOnsets.find((o) => Math.abs(o.at - f.at) < 400);
    if (c) byArrival.push(c.at - f.at);
  }
  const lateness = (onsets) => {
    const list = [];
    for (const o of onsets) {
      const e = emitted.findLast((f) => f.at <= o.at && o.at - f.at < 900);
      if (e) list.push(o.at - e.at);
    }
    return spread(list);
  };
  out.sync = {
    soundMinusImageByTimestampMs: spread(byDate),
    soundMinusImageByArrivalMs: spread(byArrival),
    imageLatencyMs: lateness(videoOnsets),
    soundLatencyMs: lateness(audioOnsets),
    emitted: emitted.length,
    // Les dates des deux pistes ne sont comparables que si elles partent de la même horloge.
    firstTimestampsMs: {
      video: v?.frames[0]?.ts ?? null,
      audio: a?.chunks[0]?.ts ?? null,
    },
    playerAudio: emitted.at(-1)
      ? {
          state: emitted.at(-1).audioState,
          outputLatency: emitted.at(-1).outputLatency,
        }
      : null,
  };
  return out;
};

/** Sans borne, Chrome agrandit l'image de l'onglet (mesuré : 2800 × 1452 pour une fenêtre de 720 × 220). */
const SIZE = {
  width: { max: 1280 },
  height: { max: 720 },
  frameRate: { max: 30 },
};
const settingsOf = (track) =>
  track ? { label: track.label, ...track.getSettings() } : null;

let own = null;
/** Le son de la console elle-même : 3000 Hz, pour le retrouver (ou non) dans la capture. */
const startOwn = async (gain) => {
  if (own || gain === 0) return;
  own = new AudioContext();
  await own.resume();
  const osc = new OscillatorNode(own, { frequency: 3000 });
  osc.connect(new GainNode(own, { gain })).connect(own.destination);
  osc.start();
};

const playerUrl = (origin, i) =>
  origin +
  "/player.html?" +
  (i === 0
    ? "color=103050&main=1000&beep=2000"
    : "color=503010&main=1300&beep=2600");

let opened = null;
/** Ouvre la scène et attend les cibles de ses lecteurs. Un geste à lui seul : `window.open` consomme l'activation. */
const openStage = async (o) => {
  const count = o.players ?? 1;
  const urls = o.url
    ? [o.url]
    : Array.from({ length: count }, (_, i) => playerUrl(o.player, i));
  const answer = new Promise((r) => (onTargets = r));
  const features =
    o.popup === false
      ? ""
      : "popup,width=" + (40 + 340 * count) + ",height=220,left=40,top=520";
  const stage = window.open(
    "/stage.html?players=" +
      encodeURIComponent(JSON.stringify(urls)) +
      (o.fill ? "&fill=1" : "") +
      (o.api ? "&api=" + o.api : "") +
      (o.button ? "&button=1" : "") +
      (o.referrer ? "&referrer=" + o.referrer : ""),
    "_blank",
    features,
  );
  if (!stage) throw new Error("window.open refusé");
  const { targets, rects, error } = await answer;
  if (error) throw new Error(error);
  lastStage = stage;
  return { stage, targets, rects };
};
let lastStage = null;

const cases = {
  /** Le lecteur dans la page de la console ; on capture son propre onglet. */
  async self(o) {
    const box = document.createElement("div");
    box.style.cssText =
      "isolation:isolate;position:absolute;left:200px;top:150px;width:320px;height:180px";
    const frame = document.createElement("iframe");
    frame.allow = "autoplay";
    frame.style.cssText = "display:block;border:0;width:100%;height:100%";
    frame.src = playerUrl(o.player, 0);
    box.append(frame);
    document.body.append(box);
    await wait(1500);
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: o.audio ?? true,
      preferCurrentTab: true,
      selfBrowserSurface: "include",
    });
    const video = stream.getVideoTracks()[0];
    if (o.how === "crop")
      await video.cropTo(await CropTarget.fromElement(frame));
    if (o.how === "restrict")
      await video.restrictTo(await RestrictionTarget.fromElement(box));
    if (o.how === "restrictFrame")
      await video.restrictTo(await RestrictionTarget.fromElement(frame));
    if (o.how === "restrictFrameIsolated") {
      // L'iframe forme elle-même le contexte d'empilement que la norme exige.
      frame.style.isolation = "isolate";
      await wait(300);
      await video.restrictTo(await RestrictionTarget.fromElement(frame));
    }
    await wait(500);
    const audio = stream.getAudioTracks()[0] ?? null;
    const out = {
      videoSettings: settingsOf(video),
      audioSettings: settingsOf(audio),
      ...(await measure(video, audio, o.seconds ?? 6)),
    };
    for (const t of stream.getTracks()) t.stop();
    return out;
  },

  /** Le même son que le faux lecteur, fabriqué ici et lu sans capture : la référence des niveaux. */
  async reference(o) {
    const ctx = new AudioContext();
    await ctx.resume();
    const out = new MediaStreamAudioDestinationNode(ctx, { channelCount: 2 });
    const merger = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
    merger.connect(out);
    const tone = (hz, inputs) => {
      const osc = new OscillatorNode(ctx, { frequency: hz });
      const g = new GainNode(ctx, { gain: 0.001 });
      osc.connect(g);
      for (const i of inputs) g.connect(merger, 0, i);
      osc.start();
    };
    for (const hz of [100, 1000, 5000, 10000, 15000, 19000]) tone(hz, [0, 1]);
    tone(440, [0]);
    tone(660, [1]);
    await wait(500);
    return {
      contextRate: ctx.sampleRate,
      ...(await measure(null, out.stream.getAudioTracks()[0], o.seconds ?? 3)),
    };
  },

  /** Les lecteurs dans une scène à part ; une capture, un recadrage par lecteur. */
  async tab(o) {
    const count = o.players ?? 1;
    // Un seul geste (cas `tab-one-gesture`) : ouvrir la scène consomme l'activation, la capture est refusée.
    const { stage, targets } = opened ?? (await openStage(o));
    opened = null;
    await wait(1000);
    const asked = performance.now();
    let stream;
    let focus = null;
    if (o.by === "stage") {
      // La scène se capture elle-même (le lanceur y fait le geste) ; son flux se lit d'ici, même origine.
      for (let i = 0; i < (o.button ? 1200 : 150) && !stage.captured; i++)
        await wait(100);
      if (!stage.captured) throw new Error("la scène ne s'est pas capturée");
      stream = stage.captured;
    } else {
      const controller = new CaptureController();
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: "browser", ...SIZE },
        audio: o.audio ?? { suppressLocalAudioPlayback: true },
        controller,
        selfBrowserSurface: "exclude",
        surfaceSwitching: "exclude",
        monitorTypeSurfaces: "exclude",
      });
      // W3C Conditional Focus : la console reste devant. À dire tout de suite, sinon sans effet.
      try {
        controller.setFocusBehavior("focus-capturing-application");
        focus = "focus-capturing-application";
      } catch (e) {
        focus = String(e);
      }
    }
    const granted = Math.round(performance.now() - asked);
    const video = stream.getVideoTracks()[0];
    const audio = stream.getAudioTracks()[0] ?? null;
    const out = {
      grantedMs: granted,
      focus,
      crossWindow: o.by === "stage",
      videoSettings: settingsOf(video),
      audioSettings: settingsOf(audio),
      stageVisibility: [],
      players: [],
    };
    // Une piste par lecteur : un clone, recadré sur sa cible.
    const tracks = [];
    for (let i = 0; i < count; i++) {
      const t = count === 1 && !o.cloneFirst ? video : video.clone();
      try {
        if (o.how === "restrict")
          await t.restrictTo(
            o.by === "stage"
              ? await stage.RestrictionTarget.fromElement(
                  stage.document.querySelector("div"),
                )
              : targets[i].restrict,
          );
        else if (o.how === "crop") await t.cropTo(targets[i].crop);
        tracks.push(t);
      } catch (e) {
        out.players.push({ error: String(e) });
        tracks.push(null);
      }
    }
    await wait(500);
    if (o.hide) await o.hideStage?.();
    const slices = o.slices ?? 1;
    for (let s = 0; s < slices; s++) {
      const all = o.sequential
        ? async (jobs) => {
            const list = [];
            for (const job of jobs) list.push(await job());
            return list;
          }
        : (jobs) => Promise.all(jobs.map((job) => job()));
      const results = await all(
        tracks.map(
          (t, i) => () =>
            t
              ? measure(
                  t.clone(),
                  audio && (i === 0 || o.audioEach) ? audio.clone() : null,
                  o.seconds ?? 6,
                  {
                    ...(i === 0 ? {} : { main: 1300, beep: 2600 }),
                    ...(o.how === "rect"
                      ? { rect: stage.stageRects()[i] }
                      : {}),
                  },
                )
              : null,
        ),
      );
      if (slices === 1) out.players.push(...results);
      else
        out.players.push({
          slice: s,
          fps: results[0].video.perSecond,
          gapMax: results[0].video.gapMs?.[2],
          flashes: results[0].video.flashes,
          beeps: results[0].audio?.beeps,
          breaks: results[0].audio?.breaks,
          breakMaxMs: results[0].audio?.breakMaxMs,
          phaseJumps: results[0].audio?.phaseJumps,
          clockMinusSamplesMs: results[0].audio?.clockMinusSamplesMs,
          main: results[0].audio?.levelsDb[1000],
          sync: results[0].sync.soundMinusImageByArrivalMs,
          syncTs: results[0].sync.soundMinusImageByTimestampMs,
          imageLatency: results[0].sync.imageLatencyMs,
          soundLatency: results[0].sync.soundLatencyMs,
        });
    }
    if (o.how === "rect") {
      // Où sont vraiment les lecteurs dans l'image : une grille de 12 × 4 points d'une image entière.
      const reader = new MediaStreamTrackProcessor({
        track: video.clone(),
      }).readable.getReader();
      const { value: f } = await reader.read();
      const c2 = new OffscreenCanvas(12, 4).getContext("2d");
      c2.drawImage(f, 0, 0, 12, 4);
      const d = c2.getImageData(0, 0, 12, 4).data;
      const grid = [];
      for (let y = 0; y < 4; y++) {
        let row = "";
        for (let x = 0; x < 12; x++) {
          const i = (y * 12 + x) * 4;
          row +=
            d[i + 2] > 150 && d[i] < 60
              ? "."
              : d[i + 2] > d[i]
                ? "A"
                : d[i] > 200 && d[i + 2] > 200
                  ? "W"
                  : "B";
        }
        grid.push(row);
      }
      out.layout = {
        grid,
        frame: f.displayWidth + "x" + f.displayHeight,
        inner: stage.innerWidth + "x" + stage.innerHeight,
        ratio: stage.devicePixelRatio,
        rects: stage.stageRects(),
      };
      f.close();
      void reader.cancel().catch(() => undefined);
    }
    out.stageVisibility = [...visibility];
    out.playerEvents = playerEvents.slice(0, 20);
    out.ended = stream.getTracks().map((t) => t.kind + ":" + t.readyState);
    for (const t of stream.getTracks()) t.stop();
    if (o.keepStage !== true) stage.close();
    return out;
  },
};

globalThis.bench = {
  async prepare(options) {
    try {
      opened = await openStage(options);
      return true;
    } catch (e) {
      return { error: String(e) };
    }
  },
  async run(name, options) {
    try {
      await startOwn(options.own ?? 0.003);
      return await cases[name](options);
    } catch (e) {
      return { error: String(e), stack: e?.stack?.split("\n").slice(0, 3) };
    }
  },
  /** Glisse la scène sous la fenêtre de la console : le lanceur fait alors passer la console devant. */
  cover: () => lastStage?.moveTo(60, 80),
  support: () => ({
    userAgent: navigator.userAgent,
    cropTarget: "CropTarget" in self,
    restrictionTarget: "RestrictionTarget" in self,
    captureController: "CaptureController" in self,
    forwardWheel:
      "CaptureController" in self &&
      "forwardWheel" in CaptureController.prototype,
    documentPictureInPicture: "documentPictureInPicture" in self,
    trackProcessor: "MediaStreamTrackProcessor" in self,
    constraints: navigator.mediaDevices?.getSupportedConstraints?.() ?? null,
  }),
};
