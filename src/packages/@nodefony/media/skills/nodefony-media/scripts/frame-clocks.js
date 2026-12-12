/**
 * À COLLER dans la console du navigateur (outils de développement), page
 * ouverte, vidéo en lecture — ce n'est pas un script Node.
 *
 * 20 s : pour chaque image signalée par `requestVideoFrameCallback`, compare
 * son `mediaTime` (WICG video-rvfc) au `timestamp` d'un `new VideoFrame(video)`
 * (WebCodecs §9.4.2) et à `currentTime`. Répond à « les deux horloges d'une
 * image divergent-elles ? » (mesuré sur un direct HLS lu par hls.js, Chrome
 * 158 : écart 0,000 s sur 496 images).
 *
 * Le sélecteur `section.tv video` est celui de l'application témoin : à adapter.
 */
(() => {
  const v = document.querySelector("section.tv video");
  if (!v || v.readyState < 2) {
    console.warn("vidéo absente ou pas encore lue");
    return;
  }
  const t0 = performance.now(),
    rows = [];
  const cb = (now, m) => {
    let ts = NaN;
    try {
      const f = new VideoFrame(v);
      ts = f.timestamp / 1e6;
      f.close();
    } catch {}
    rows.push({ t: (now - t0) / 1000, mt: m.mediaTime, ts, ct: v.currentTime });
    if (now - t0 < 20000) v.requestVideoFrameCallback(cb);
    else {
      const d = rows.map((r) => r.ts - r.mt);
      const jumps = [];
      for (let i = 1; i < rows.length; i++)
        if (Math.abs(d[i] - d[i - 1]) > 0.02)
          jumps.push({
            à: rows[i].t.toFixed(2),
            avant: d[i - 1].toFixed(3),
            après: d[i].toFixed(3),
          });
      const out = {
        images: rows.length,
        premier: rows[0],
        dernier: rows.at(-1),
        ecartMin: Math.min(...d).toFixed(3),
        ecartMax: Math.max(...d).toFixed(3),
        sauts: jumps.slice(0, 15),
        nbSauts: jumps.length,
      };
      console.log(JSON.stringify(out, null, 1));
    }
  };
  v.requestVideoFrameCallback(cb);
  console.log("Mesure des horloges lancée pour 20 s : ne touche à rien.");
})();
