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
 * `SELECTOR` désigne la `<video>` : la première de la page par défaut, à
 * adapter. Dans un `<nodefony-player>`, la vidéo est dans son arbre fantôme :
 * `document.querySelector("nodefony-player").video`.
 *
 * @usage    coller dans la console du navigateur, vidéo en lecture
 * @requires un navigateur qui a `requestVideoFrameCallback` et WebCodecs (`VideoFrame`)
 * @output   JSON dans la console, après 20 s : `frames`, `first`, `last` (`t`, `mediaTime`, `frameTime`, `currentTime`, en s), `gapMin`, `gapMax` (`frameTime − mediaTime`), `jumps` (les 15 premiers sauts de cet écart de plus de 20 ms), `jumpCount`
 */
(() => {
  const { document, VideoFrame } = globalThis;
  const SELECTOR = "video";
  const video = document.querySelector(SELECTOR);
  if (!video || video.readyState < 2) {
    console.warn("vidéo absente ou pas encore lue");
    return;
  }
  const t0 = performance.now(),
    rows = [];
  const onFrame = (now, metadata) => {
    let frameTime = NaN;
    try {
      const frame = new VideoFrame(video);
      frameTime = frame.timestamp / 1e6;
      frame.close();
    } catch {}
    rows.push({
      t: (now - t0) / 1000,
      mediaTime: metadata.mediaTime,
      frameTime,
      currentTime: video.currentTime,
    });
    if (now - t0 < 20000) video.requestVideoFrameCallback(onFrame);
    else {
      const gaps = rows.map((r) => r.frameTime - r.mediaTime);
      const jumps = [];
      for (let i = 1; i < rows.length; i++)
        if (Math.abs(gaps[i] - gaps[i - 1]) > 0.02)
          jumps.push({
            at: rows[i].t.toFixed(2),
            before: gaps[i - 1].toFixed(3),
            after: gaps[i].toFixed(3),
          });
      const report = {
        frames: rows.length,
        first: rows[0],
        last: rows.at(-1),
        gapMin: Math.min(...gaps).toFixed(3),
        gapMax: Math.max(...gaps).toFixed(3),
        jumps: jumps.slice(0, 15),
        jumpCount: jumps.length,
      };
      console.log(JSON.stringify(report, null, 1));
    }
  };
  video.requestVideoFrameCallback(onFrame);
  console.log("Mesure des horloges lancée pour 20 s : ne touche à rien.");
})();
