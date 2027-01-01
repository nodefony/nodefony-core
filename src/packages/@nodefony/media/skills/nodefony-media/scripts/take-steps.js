/**
 * À COLLER dans la console du navigateur (outils de développement), page de
 * la console ouverte, source vidéo branchée, AVANT d'appuyer sur REC — ce
 * n'est pas un script Node.
 *
 * Découpe une prise en étapes, par tranche de 5 s : images MONTRÉES par la
 * `<video>`, tâches longues de la page, images ENVOYÉES au Worker d'encodage
 * et leurs accusés (`frame` → `took`), écritures des segments (`segment` →
 * `ack`), et ce que le cœur dit de lui-même (`stats` : `frames`, `dropped`,
 * `repeated`, `restarts`). Répond à « où se perdent les images d'une prise ? »
 * — la vidéo, la page, le passage au Worker, l'écriture, ou la file de
 * l'encodeur (`dropped` qui monte, le reste sain : ADR média, D15, « L'image
 * sautée console VISIBLE »).
 *
 * Il enveloppe le constructeur `Worker` de la page : seul un Worker créé
 * APRÈS le collage est suivi (d'où : coller, PUIS lancer la prise). Recharger
 * la page le retire. `SELECTOR` désigne la `<video>` : la première de la page
 * par défaut, à adapter.
 *
 * @usage    coller dans la console du navigateur AVANT de lancer la prise (`createMp4Capture`, Worker d'encodage) ; `window.stopTakeSteps()` l'arrête
 * @requires un navigateur qui a `requestVideoFrameCallback` et `longtask` (Chrome)
 * @output   une ligne dans la console toutes les 5 s : images montrées par la vidéo, tâches longues, images envoyées au Worker et accusées (médiane et pire, ms), durée des écritures (ms), compteurs du cœur (`frames`, `dropped`, `repeated`, `restarts`)
 */
(() => {
  const { document, window } = globalThis;
  const SELECTOR = "video";
  const v = document.querySelector(SELECTOR);
  if (!v) {
    console.warn("pas de <video> : branchez la source d'abord");
    return;
  }
  const st = {
    sent: 0,
    took: 0,
    lat: [],
    pend: [],
    seg: [],
    open: new Map(),
    stats: null,
  };
  const shown = [];
  const longs = [];
  const onFrame = (now, m) => {
    shown.push([now, m.presentedFrames]);
    v.requestVideoFrameCallback(onFrame);
  };
  v.requestVideoFrameCallback(onFrame);
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) longs.push([e.startTime, e.duration]);
  }).observe({ type: "longtask", buffered: false });
  const Base = window.Worker;
  window.Worker = class extends Base {
    constructor(...a) {
      super(...a);
      const post = this.postMessage.bind(this);
      this.postMessage = (m, t) => {
        if (m?.t === "frame") {
          st.sent++;
          st.pend.push(performance.now());
        }
        if (m?.t === "ack" && st.open.has(m.id)) {
          st.seg.push([
            performance.now(),
            performance.now() - st.open.get(m.id),
          ]);
          st.open.delete(m.id);
        }
        post(m, t);
      };
      this.addEventListener("message", (e) => {
        const m = e.data;
        if (m?.t === "took") {
          st.took++;
          // Accusés dans l'ordre des envois : le n-ième « took » répond au n-ième « frame ».
          const t0 = st.pend[st.took - 1];
          if (t0 !== undefined)
            st.lat.push([performance.now(), performance.now() - t0]);
        }
        if (m?.t === "stats") st.stats = m.stats;
        if (m?.t === "segment" || m?.t === "write")
          st.open.set(m.id, performance.now());
      });
    }
  };
  const recent = (a) => a.filter((x) => x[0] > performance.now() - 5000);
  const timer = setInterval(() => {
    const lat = recent(st.lat)
      .map((x) => x[1])
      .toSorted((a, b) => a - b);
    const seg = recent(st.seg).map((x) => Math.round(x[1]));
    const s = st.stats;
    console.log(
      `vidéo ${recent(shown).length} i/5s | tâches longues ${recent(longs).length} | ` +
        `au Worker ${st.sent} (accusées ${st.took}), accusé médian ${Math.round(lat[lat.length >> 1] ?? NaN)} ms, pire ${Math.round(lat.at(-1) ?? NaN)} | ` +
        `écritures ${seg.join(", ") || "—"} ms | ` +
        `cœur ${s === null ? "—" : `${s.frames} images, ${s.dropped} sautées, ${s.repeated} répétées, ${s.restarts} relances`}`,
    );
  }, 5000);
  window.stopTakeSteps = () => {
    clearInterval(timer);
    window.Worker = Base;
  };
  console.info(
    "suivi posé : lancez la prise ; window.stopTakeSteps() pour l'arrêter",
  );
})();
