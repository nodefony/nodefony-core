// Aiguillage : `?bench=<nom>` charge `<nom>.page.(js|ts)`. Une seule page
// d'entrée, construite une fois par Vite (run.mjs).
const { location } = globalThis;
const pages = import.meta.glob("./*.page.{js,ts}");
const name = new URLSearchParams(location.search).get("bench") ?? "";
const load = pages[`./${name}.page.js`] ?? pages[`./${name}.page.ts`];
if (load === undefined) {
  globalThis.R = { ready: true, done: true, error: `banc inconnu : ${name}` };
} else {
  await load();
}
