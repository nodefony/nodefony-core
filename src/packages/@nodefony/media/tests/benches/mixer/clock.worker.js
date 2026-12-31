// Le minuteur d'un mélangeur (`core.ts`, tic à 40 ms, même rattrapage),
// dans un Worker : le retard de chaque tic sur son échéance, par phase de
// l'onglet (dite par la page). Rendu à « stop ».
const now = () => performance.timeOrigin + performance.now();
// Préalloué : 25 tics/s pendant 2 h au plus.
const CAP = 25 * 7200;
const buf = new Float64Array(CAP);
const hid = new Uint8Array(CAP);
let n = 0;
let phase = "visible";
let period = 40;
let next = 0;
let timer = 0;
let running = false;
const tick = () => {
  if (!running) return;
  const t = now();
  if (n < CAP) {
    buf[n] = t - next;
    hid[n] = phase === "hidden" ? 1 : 0;
    n++;
  }
  next += period;
  if (t - next > period) next = t + period;
  timer = setTimeout(tick, Math.max(0, next - t));
};
globalThis.addEventListener("message", ({ data }) => {
  if (data.t === "ping") globalThis.postMessage({ epoch: now() }, []);
  else if (data.t === "start") {
    period = data.period;
    phase = data.phase;
    running = true;
    next = now();
    tick();
  } else if (data.t === "phase") phase = data.phase;
  else if (data.t === "stop") {
    running = false;
    clearTimeout(timer);
    const late = { visible: [], hidden: [] };
    for (let i = 0; i < n; i++)
      (hid[i] === 1 ? late.hidden : late.visible).push(buf[i]);
    globalThis.postMessage({ late }, []);
  }
});
