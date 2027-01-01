// Le Worker du banc ownDecode.mts : décode la TV lui-même (VideoDecoder) ou
// reçoit les images d'une <video>, et tient une antenne à la cadence.
const { EncodedVideoChunk, OffscreenCanvas, VideoDecoder } = globalThis;
const send = (m) => globalThis.postMessage(m, []);
/**
 * L'avance donnée au décodeur (s). 0,24 ou 0,5 : même résultat ; les images
 * « sautées » viennent de l'extrait (deux images à la même date, puis 80 ms).
 */
const LEAD_S = 0.5;
const canvas = new OffscreenCanvas(1280, 720);
const g = canvas.getContext("2d");
let seconds = [];
let t0 = 0;
let last = NaN;
const S = {
  out: 0,
  shown: 0,
  skipped: 0,
  errors: [],
  refused: 0,
  late: 0,
  format: "",
  size: "",
};

/** Une image nouvelle à l'antenne. */
const air = (frame) => {
  g.drawImage(frame, 0, 0, 1280, 720);
  if (S.size === "") {
    S.format = String(frame.format);
    S.size =
      frame.codedWidth +
      "x" +
      frame.codedHeight +
      " montrée " +
      frame.displayWidth +
      "x" +
      frame.displayHeight;
  }
  frame.close();
  const now = performance.now();
  if (t0 === 0) t0 = now;
  S.shown++;
  const s = Math.floor((now - t0) / 1000);
  const c = (seconds[s] ??= { n: 0, worst: 0 });
  c.n++;
  if (!Number.isNaN(last)) c.worst = Math.max(c.worst, now - last);
  last = now;
};

const own = async ({ url, meta, hw }) => {
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const { packets, avcC, codec, start } = meta;
  const config = {
    codec,
    description: Uint8Array.from(avcC),
    hardwareAcceleration: hw,
  };
  const support = await VideoDecoder.isConfigSupported(config).catch(
    (/** @type {unknown} */ e) => ({ supported: String(e) }),
  );
  send({ t: "support", v: support.supported });
  const ready = [];
  let i = start;
  let decoder = null;
  let needKey = true;
  const open = () => {
    needKey = true;
    const d = new VideoDecoder({
      output(frame) {
        if (d !== decoder) {
          frame.close();
          return;
        }
        S.out++;
        ready.push(frame);
        ready.sort((a, b) => a.timestamp - b.timestamp);
      },
      error(e) {
        S.errors.push("image " + (i - start) + " : " + e.message);
        if (d === decoder) decoder = null;
      },
    });
    d.configure(config);
    decoder = d;
  };
  const base = packets[start][0];
  const began = performance.now() + 400;
  const tick = () => {
    const t = (performance.now() - began) / 1000; // s de média depuis l'entrée
    while (i < packets.length && (packets[i][1] - base) / 90000 < t + LEAD_S) {
      const [pts, , pos, size, key] = packets[i];
      if (decoder === null && S.errors.length < 40) open();
      if (decoder !== null && (!needKey || key)) {
        try {
          decoder.decode(
            new EncodedVideoChunk({
              type: key ? "key" : "delta",
              timestamp: Math.round(((pts - base) / 90000) * 1e6),
              data: bytes.subarray(pos, pos + size),
            }),
          );
          needKey = false;
        } catch (e) {
          S.refused++;
          if (S.refused < 4)
            S.errors.push("refus image " + (i - start) + " : " + e.message);
        }
      }
      i++;
    }
    let due = null;
    while (ready.length > 0 && ready[0].timestamp <= t * 1e6) {
      if (due !== null) {
        due.close();
        S.skipped++;
      }
      due = ready.shift();
    }
    if (due !== null) air(due);
  };
  setInterval(tick, 5);
};

globalThis.addEventListener("message", (e) => {
  const m = e.data;
  if (m.t === "own") void own(m);
  else if (m.t === "frame") air(m.frame);
  else if (m.t === "reset") {
    seconds = [];
    t0 = last = 0;
    last = NaN;
    S.out = S.shown = S.skipped = 0;
  } else if (m.t === "read")
    send({ t: "stats", ...S, seconds: seconds.slice(0, -1) });
});
