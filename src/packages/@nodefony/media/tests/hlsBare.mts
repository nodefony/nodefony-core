// Un direct lu par hls.js NU, SANS la lib, dans un vrai Chrome : images
// montrées par 5 s, erreurs du lecteur. Sépare un défaut de la lib d'un défaut
// du navigateur ou du flux (vécu : une 1080i en images entières que le décodeur
// MATÉRIEL de Chrome refuse sur Mac, et qui tient à 25 i/s avec NF_NO_HW=1).
//
//   NF_CHROME_HEADFUL=1 npx tsx frontend/src/tests/hlsBare.mts <adresse .m3u8> [secondes, 60]
//
// Le direct doit déjà être ouvert côté serveur, et le rester.
// NF_NO_HW=1 : décodage matériel de Chrome coupé (--disable-accelerated-video-decode).
import { createRequire } from "node:module";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { findChrome, launchChrome } from "./headlessChrome.ts";
const [url = "", secs = "60"] = process.argv.slice(2);
if (url === "")
  throw new Error("usage : hlsBare.mts <adresse .m3u8> [secondes]");
/** hls.js, là où l'installation l'a mis. */
const player = pathToFileURL(
  createRequire(import.meta.url).resolve("hls.js/dist/hls.min.js"),
).href;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const found = findChrome();
if (found.path === null) throw new Error(found.reason);
const chrome = await launchChrome(found.path, [
  "--autoplay-policy=no-user-gesture-required",
  "--disable-web-security",
  "--allow-file-access-from-files",
  "--ignore-certificate-errors",
  ...(process.env["NF_NO_HW"] === "1"
    ? ["--disable-accelerated-video-decode"]
    : []),
]);
try {
  await chrome.cdp("Page.navigate", {
    url:
      new URL("hlsBare.html", import.meta.url).href +
      "?hls=" +
      encodeURIComponent(player) +
      "#" +
      url,
  });
  for (let t = 5; t <= Number(secs); t += 5) {
    await sleep(5000);
    const r = await chrome.evaluate<{
      n: number;
      e: string[];
      w: number;
      h: number;
      ct: number;
    }>(
      "(() => { const r = { n: window.frames5, e: window.errs.splice(0), w: v.videoWidth, h: v.videoHeight, ct: v.currentTime }; window.frames5 = 0; return r; })()",
    );
    console.log(
      `${t} s | images ${r.n}/5s | ${r.w}×${r.h} | t=${r.ct.toFixed(1)} | ${r.e.join(" ; ")}`,
    );
  }
} finally {
  await chrome.close();
}
