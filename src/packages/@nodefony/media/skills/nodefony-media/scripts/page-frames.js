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
 * À adapter en tête : `SELECTOR` (la `<video>` ; la première de la page par
 * défaut), `FRAME_S` (la durée d'une image : 0,04 s à 25 images/s) et
 * `TAB_SELECTOR` (l'onglet ouvert de TA page, s'il y en a : ARIA `tab`).
 *
 * @usage    coller dans la console du navigateur, vidéo en lecture, puis agir sur la page pendant 90 s
 * @requires un navigateur qui a `requestVideoFrameCallback` ; `long-animation-frame` : Chrome 123 ou plus
 * @output   dans la console, après 91 s : deux tables (images manquées, blocages de plus de 80 ms) puis un JSON : `callbacks`, `missed`, `tabs`, `longFrames`, `totalBlockedMs`, `worst` (les 8 blocages les plus longs : `at`, `ms`, `blocking`, `scripts`)
 */
(() => {
  const { document } = globalThis;
  const SELECTOR = "video";
  const FRAME_S = 0.04;
  const TAB_SELECTOR = "[role=tab][aria-selected=true]";
  const video = document.querySelector(SELECTOR);
  if (!video || video.readyState < 2) {
    console.warn("vidéo absente ou pas encore lue");
    return;
  }
  const t0 = performance.now(),
    gaps = [],
    longFrames = [],
    tabs = [];
  let last = null,
    callbacks = 0;
  const onFrame = (now, metadata) => {
    if (last !== null) {
      const missed = Math.round((metadata.mediaTime - last) / FRAME_S) - 1;
      if (missed > 0 && missed < 100)
        gaps.push({
          at: ((now - t0) / 1000).toFixed(1) + " s",
          missed,
          tab: document.querySelector(TAB_SELECTOR)?.textContent,
        });
    }
    last = metadata.mediaTime;
    callbacks++;
    if (now - t0 < 90000) video.requestVideoFrameCallback(onFrame);
  };
  video.requestVideoFrameCallback(onFrame);
  const observer = new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      longFrames.push({
        at: ((e.startTime - t0) / 1000).toFixed(1) + " s",
        ms: Math.round(e.duration),
        blocking: Math.round(e.blockingDuration ?? 0),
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
  observer.observe({ type: "long-animation-frame" });
  document.addEventListener(
    "click",
    (e) => {
      const tab = e.target.closest?.("[role=tab]");
      if (tab)
        tabs.push(
          ((performance.now() - t0) / 1000).toFixed(1) +
            " s → " +
            tab.textContent,
        );
    },
    true,
  );
  console.log(
    "Mesure lancée pour 90 s : change d'onglet, tape des sous-titres…",
  );
  setTimeout(() => {
    observer.disconnect();
    const missed = gaps.reduce((sum, g) => sum + g.missed, 0);
    console.log(`Rappels d'image : ${callbacks}, images manquées : ${missed}`);
    console.log("Changements d'onglet :", tabs.join(", "));
    console.table(gaps);
    console.table(longFrames.filter((f) => f.ms > 80));
    console.log(
      JSON.stringify(
        {
          callbacks,
          missed,
          tabs,
          longFrames: longFrames.filter((f) => f.ms > 80).length,
          totalBlockedMs: longFrames.reduce((sum, f) => sum + f.ms, 0),
          worst: longFrames.toSorted((a, b) => b.ms - a.ms).slice(0, 8),
        },
        null,
        1,
      ),
    );
  }, 91000);
})();
