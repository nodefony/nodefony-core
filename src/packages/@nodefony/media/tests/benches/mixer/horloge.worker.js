// Le minuteur d'un mélangeur (`core.ts`, tic à 40 ms, même rattrapage),
// dans un Worker : le retard de chaque tic sur son échéance, par phase de
// l'onglet (dite par la page). Rendu à « stop ».
const now = () => performance.timeOrigin + performance.now();
const late = { visible: [], cachée: [] };
let phase = "visible";
let period = 40;
let next = 0;
let timer = 0;
let running = false;
const tick = () => {
  if (!running) return;
  const t = now();
  late[phase].push(t - next);
  next += period;
  if (t - next > period) next = t + period;
  timer = setTimeout(tick, Math.max(0, next - t));
};
self.addEventListener("message", ({ data }) => {
  if (data.t === "start") {
    period = data.period;
    phase = data.phase;
    running = true;
    next = now();
    tick();
  } else if (data.t === "phase") phase = data.phase;
  else if (data.t === "stop") {
    running = false;
    clearTimeout(timer);
    self.postMessage({ late }, []);
  }
});
