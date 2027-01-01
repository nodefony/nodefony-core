// <nodefony-player> sur un HLS local : départ, pause, langue, zap, destruction.
import { defineNodefonyPlayer } from "../../../src/web/player/element/index";
import type { INodefonyPlayerElement } from "../../../src/web/player/element/index";
import type { Case } from "./page";
import { check, note, until, wait } from "./page";

/** Les adresses demandées depuis le début qui contiennent `part`. */
const asked = (part: string): number =>
  performance.getEntriesByType("resource").filter((e) => e.name.includes(part))
    .length;

const hls: Case = async () => {
  performance.setResourceTimingBufferSize(2000);
  defineNodefonyPlayer();
  const el = document.createElement(
    "nodefony-player",
  ) as INodefonyPlayerElement;
  let first = 0;
  const errors: string[] = [];
  el.addEventListener("firstframe", () => first++);
  el.addEventListener("error", () =>
    errors.push(String(el.state?.error?.reason)),
  );
  el.muted = true;
  el.autoplay = true;
  el.src = "/media/one/master.m3u8";
  document.body.append(el);
  void el.play().catch(() => undefined);

  check(
    "première image",
    await until(() => first === 1, 15_000),
    el.state?.phase,
  );
  check(
    "la lecture avance",
    await until(() => el.currentTime > 1, 8000),
    el.currentTime,
  );
  note("moteur", el.state?.engine);
  note("première image (ms)", el.state?.firstFrameMs);

  el.pause();
  await wait(300);
  const held = el.currentTime;
  await wait(1000);
  check(
    "en pause, le temps s'arrête",
    el.paused && el.currentTime === held,
    el.currentTime - held,
  );
  await el.play();
  check(
    "la reprise avance",
    await until(() => el.currentTime > held + 0.5, 5000),
    el.currentTime,
  );

  const langs = el.state?.audioTracks.map((t) => t.lang);
  check("deux langues", langs?.join() === "fr,en", langs);
  const before = asked("/one/en/");
  el.setAudioTrack("en");
  const langOf = (): string | undefined =>
    el.state?.audioTracks.find((t) => t.id === el.state?.audioTrack)?.lang;
  check(
    "la langue change",
    await until(() => langOf() === "en" && asked("/one/en/") > before, 8000),
    langOf(),
  );
  const at = el.currentTime;
  check(
    "et la lecture continue",
    await until(() => el.currentTime > at + 1.5, 8000),
    el.currentTime - at,
  );

  el.src = "/media/two/master.m3u8";
  check(
    "zap : une nouvelle première image",
    await until(() => first === 2, 15_000),
    first,
  );
  check(
    "zap : l'image de l'autre chaîne",
    await until(() => el.videoWidth === 480, 5000),
    el.videoWidth,
  );
  const from = el.currentTime;
  check(
    "zap : la lecture avance",
    await until(() => el.currentTime > from + 1, 8000),
    el.currentTime,
  );

  const { video } = el;
  el.remove();
  await wait(500);
  const requests = asked("/media/");
  await wait(2500);
  check(
    "détruit : plus une requête",
    asked("/media/") === requests,
    asked("/media/") - requests,
  );
  check(
    "détruit : la vidéo est vidée",
    video.readyState === 0 || video.paused,
    {
      readyState: video.readyState,
      paused: video.paused,
    },
  );
  check("détruit : plus de lecteur", el.player === null, el.player === null);
  check("aucune erreur", errors.length === 0, errors);
};

export const cases = { hls };
