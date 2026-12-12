/**
 * À COLLER dans la console du navigateur (outils de développement), page
 * ouverte, vidéo en lecture — ce n'est pas un script Node.
 *
 * 90 s : les images d'une `<video>` que le navigateur n'a jamais signalées
 * (`requestVideoFrameCallback`, WICG video-rvfc : écart de `mediaTime` plus
 * grand qu'une image), avec l'onglet de la page ouvert à ce moment-là, et les
 * blocages de la page de plus de 80 ms (`long-animation-frame`, avec le script
 * responsable). Répond à « des images manquent dans une prise : la page les
 * a-t-elle fournies ? » — si oui, c'est l'encodeur ou la machine, pas la page.
 *
 * Le sélecteur `section.tv video` est celui de l'application témoin : à
 * adapter. La cadence supposée est 25 i/s (`0.04`) : à adapter aussi.
 */
(() => {
  const v = document.querySelector("section.tv video");
  if (!v || v.readyState < 2) {
    console.warn("vidéo absente ou pas encore lue");
    return;
  }
  const t0 = performance.now(),
    gaps = [],
    loafs = [],
    tabs = [];
  let last = null,
    n = 0;
  const cb = (now, m) => {
    if (last !== null) {
      const miss = Math.round((m.mediaTime - last) / 0.04) - 1;
      if (miss > 0 && miss < 100)
        gaps.push({
          à: ((now - t0) / 1000).toFixed(1) + " s",
          manquées: miss,
          onglet: document.querySelector("[role=tab][aria-selected=true]")
            ?.textContent,
        });
    }
    last = m.mediaTime;
    n++;
    if (now - t0 < 90000) v.requestVideoFrameCallback(cb);
  };
  v.requestVideoFrameCallback(cb);
  const po = new PerformanceObserver((l) => {
    for (const e of l.getEntries())
      loafs.push({
        à: ((e.startTime - t0) / 1000).toFixed(1) + " s",
        ms: Math.round(e.duration),
        bloquant: Math.round(e.blockingDuration ?? 0),
        scripts: (e.scripts ?? [])
          .filter((s) => s.duration > 10)
          .map(
            (s) =>
              `${Math.round(s.duration)} ms ${s.invoker} ${(s.sourceURL || "").split("/").pop()}:${s.sourceFunctionName}`,
          )
          .slice(0, 3)
          .join(" | "),
      });
  });
  po.observe({ type: "long-animation-frame" });
  document.addEventListener(
    "click",
    (e) => {
      const t = e.target.closest?.("[role=tab]");
      if (t)
        tabs.push(
          ((performance.now() - t0) / 1000).toFixed(1) +
            " s → " +
            t.textContent,
        );
    },
    true,
  );
  console.log(
    "Mesure lancée pour 90 s : change d'onglet, tape des sous-titres…",
  );
  setTimeout(() => {
    po.disconnect();
    console.log(
      `Rappels d'image : ${n}, images manquées : ${gaps.reduce((s, g) => s + g.manquées, 0)}`,
    );
    console.log("Changements d'onglet :", tabs.join(", "));
    console.table(gaps);
    console.table(loafs.filter((l) => l.ms > 80));
    console.log(
      JSON.stringify(
        {
          n,
          manquées: gaps.reduce((s, g) => s + g.manquées, 0),
          tabs,
          longues: loafs.filter((l) => l.ms > 80).length,
          totalBloquéMs: loafs.reduce((s, l) => s + l.ms, 0),
          pires: loafs.toSorted((a, b) => b.ms - a.ms).slice(0, 8),
        },
        null,
        1,
      ),
    );
  }, 91000);
})();
