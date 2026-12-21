// Un direct lu par hls.js NU, SANS la lib, dans un vrai Chrome : images
// montrées par 5 s, erreurs du lecteur. Sépare un défaut de la lib d'un défaut
// du navigateur ou du flux (2026-12-20 : ch8 HD, entrelacée, fait tomber
// le décodeur MATÉRIEL de Chrome sur Mac — PIPELINE_ERROR_DECODE à 4 s ; avec
// NO_HW=1, 25 i/s sans trou).
//
// Le direct doit être ouvert (et le rester) par son flux d'ouverture :
//   curl -sk -N "https://127.0.0.1:5152/api/box-tv/open/202/hd?v=sonde0001" &
//   NODEFONY_CHROME_HEADFUL=1 npx tsx frontend/src/tests/hlsBare.mts \
//     "https://127.0.0.1:5152/api/box-tv/hls/202/hd/live.m3u8?v=sonde0001" 60
// NO_HW=1 : décodage matériel de Chrome coupé (--disable-accelerated-video-decode).
import process from "node:process";
import { findChrome, launchChrome } from "./headlessChrome.ts";
const [url = "", secs = "60"] = process.argv.slice(2);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const found = findChrome();
if (found.path === null) throw new Error(found.reason);
const chrome = await launchChrome(found.path, [
  "--autoplay-policy=no-user-gesture-required",
  "--disable-web-security",
  "--allow-file-access-from-files",
  "--ignore-certificate-errors",
  ...(process.env["NO_HW"] === "1"
    ? ["--disable-accelerated-video-decode"]
    : []),
]);
try {
  await chrome.cdp("Page.navigate", {
    url: new URL("hlsBare.html", import.meta.url).href + "#" + url,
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
