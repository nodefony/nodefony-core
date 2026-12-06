#!/usr/bin/env node
/**
 * Vérifie un manifeste HLS contre les règles de la RFC 8216 qu'un lecteur
 * fait payer — en silence ou par un arrêt : durée cible, fin de liste, rendus
 * audio, disponibilité des segments, et, en direct, stabilité entre deux
 * relectures. Suit un manifeste principal jusqu'à ses listes de médias.
 *
 * Chaque défaut cite la section de la RFC 8216 qui le fonde. Un défaut
 * `error` viole un MUST ; un `warning` un SHOULD, ou une pratique dont un
 * lecteur répandu dépend.
 *
 * Ce qu'il ne dit PAS : si les segments se décodent (`decode-check.mjs`) ni
 * ce qu'ils contiennent (`probe.mjs`). Un manifeste sans défaut ici peut
 * encore annoncer des segments qu'aucun navigateur ne lit.
 *
 * @usage    node scripts/hls-check.mjs https://exemple.test/live/index.m3u8
 * @usage    node scripts/hls-check.mjs https://exemple.test/live/index.m3u8 --live 2
 * @usage    node scripts/hls-check.mjs https://media.exemple.test/index.m3u8 --origin https://app.exemple.test
 * @usage    node scripts/hls-check.mjs ./sortie/index.m3u8
 * @option   --live      relit chaque liste de médias N fois, une durée cible d'écart (direct)
 * @option   --segments  `off` : n'essaie pas de charger le premier et le dernier segment
 * @option   --origin    origine de la page qui lira le flux : vérifie que manifestes et segments l'autorisent (CORS)
 * @option   --timeout   délai d'une requête, en secondes (défaut 10)
 * @requires Node 18 ou plus (fetch) ; ni ffmpeg ni ffprobe
 * @output   JSON : `playlists` (une par manifeste lu), `findings` (`level`, `rule`, `where`, `message`) ; code 1 si une `error`, 2 si le manifeste de départ est illisible
 */
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fail, numberFlag, parseArgs, print } from "./lib/tools.mjs";

const USAGE =
  "node scripts/hls-check.mjs <url|fichier> [--live N] [--segments off] [--origin https://app] [--timeout s]";
const { flags, rest } = parseArgs(process.argv.slice(2), {
  valued: ["live", "segments", "origin", "timeout"],
  usage: USAGE,
});
const root = rest[0];
if (root === undefined) fail(`usage : ${USAGE}`);
const liveRounds = Math.round(numberFlag(flags, "live", 0));
const timeoutMs = numberFlag(flags, "timeout", 10, 1) * 1000;
const origin = typeof flags.origin === "string" ? flags.origin : null;
const isUrl = (s) => /^https?:\/\//iu.test(s);
if (origin !== null && !isUrl(root))
  fail("--origin ne vaut que pour un manifeste servi en HTTP(S).");

/** @type {{ level: "error" | "warning", rule: string, where: string, message: string }[]} */
const findings = [];
const report = (level, rule, where, message) =>
  findings.push({ level, rule, where, message });

const resolve = (base, uri) =>
  isUrl(uri)
    ? uri
    : isUrl(base)
      ? new URL(uri, base).href
      : path.resolve(path.dirname(base), uri);

/** Pourquoi une requête a échoué, cause réseau comprise (`fetch failed` seul ne dit rien). */
const reason = (e) =>
  e instanceof Error
    ? e.name === "TimeoutError"
      ? `pas de réponse en ${timeoutMs / 1000} s`
      : e.cause instanceof Error
        ? `${e.message} (${e.cause.message})`
        : e.message
    : String(e);

const request = (where, headers = {}) =>
  fetch(where, {
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { ...headers, ...(origin === null ? {} : { origin }) },
  });

/** L'origine de la page est-elle autorisée à lire cette réponse ? (CORS, sans identifiants) */
function checkCors(where, response, what) {
  if (origin === null || new URL(where).origin === origin) return;
  const allowed = response.headers.get("access-control-allow-origin");
  if (allowed !== "*" && allowed !== origin)
    report(
      "error",
      "CORS",
      where,
      `${what} illisible depuis ${origin} : Access-Control-Allow-Origin ${allowed === null ? "absent" : `vaut « ${allowed} »`} — un lecteur MSE ne pourra pas le charger, et Web Audio n'en recevrait que du silence.`,
    );
}

/** Types MIME d'un manifeste (RFC 8216 §4). */
const PLAYLIST_TYPES = /^(application\/vnd\.apple\.mpegurl|audio\/mpegurl)\b/iu;

async function load(where) {
  if (!isUrl(where)) return readFile(where, "utf8");
  const r = await request(where);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  checkCors(where, r, "manifeste");
  const type = r.headers.get("content-type") ?? "";
  if (!PLAYLIST_TYPES.test(type) && !/\.m3u8?$/iu.test(new URL(where).pathname))
    report(
      "error",
      "§4",
      where,
      `manifeste non reconnaissable : ni chemin en .m3u8, ni Content-Type application/vnd.apple.mpegurl (reçu « ${type} »).`,
    );
  return r.text();
}
async function reachable(where) {
  if (!isUrl(where)) {
    try {
      await access(where);
      return true;
    } catch {
      return false;
    }
  }
  try {
    const r = await request(where, { range: "bytes=0-187" });
    await r.body?.cancel();
    if (r.ok) checkCors(where, r, "segment");
    return r.ok;
  } catch {
    return false;
  }
}

/** Les attributs d'une balise (`CLE=valeur,CLE="valeur, avec virgule"`). */
function attributes(text) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const m of text.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/gu))
    out[m[1]] = m[2].replace(/^"|"$/gu, "");
  return out;
}

/** Lit un manifeste : balises, segments (durée, URI, discontinuité), variantes et rendus. */
function parse(text) {
  const lines = text
    .split(/\r?\n/u)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  const p = {
    header: lines[0] === "#EXTM3U",
    tags: new Map(),
    segments: [],
    variants: [],
    media: [],
  };
  let duration = null;
  let discontinuity = false;
  let pendingVariant = null;
  for (const l of lines.slice(1)) {
    if (l.startsWith("#EXTINF:")) duration = Number.parseFloat(l.slice(8));
    else if (l === "#EXT-X-DISCONTINUITY") discontinuity = true;
    else if (l.startsWith("#EXT-X-STREAM-INF:"))
      pendingVariant = attributes(l.slice(18));
    else if (l.startsWith("#EXT-X-MEDIA:"))
      p.media.push(attributes(l.slice(13)));
    else if (l.startsWith("#")) {
      const i = l.indexOf(":");
      p.tags.set(i < 0 ? l : l.slice(0, i), i < 0 ? "" : l.slice(i + 1));
    } else if (pendingVariant) {
      p.variants.push({ ...pendingVariant, uri: l });
      pendingVariant = null;
    } else {
      p.segments.push({ uri: l, duration, discontinuity });
      duration = null;
      discontinuity = false;
    }
  }
  return p;
}

function checkMedia(where, p) {
  const target = Number(p.tags.get("#EXT-X-TARGETDURATION"));
  if (!p.tags.has("#EXT-X-TARGETDURATION"))
    report(
      "error",
      "§4.3.3.1",
      where,
      "EXT-X-TARGETDURATION absent (REQUIRED).",
    );
  p.segments.forEach((s, i) => {
    if (s.duration === null)
      report("error", "§4.3.2.1", where, `segment ${i} sans EXTINF.`);
    else if (Number.isFinite(target) && Math.round(s.duration) > target)
      report(
        "error",
        "§4.3.3.1",
        where,
        `segment ${i} : EXTINF ${s.duration} s arrondi dépasse la durée cible ${target} s — risque de blocage du lecteur.`,
      );
  });
  const vod = p.tags.get("#EXT-X-PLAYLIST-TYPE") === "VOD";
  if (vod && !p.tags.has("#EXT-X-ENDLIST"))
    report(
      "error",
      "§6.2.1",
      where,
      "PLAYLIST-TYPE VOD sans EXT-X-ENDLIST : une liste qui contient le dernier segment MUST porter EXT-X-ENDLIST.",
    );
  if (
    !vod &&
    !p.tags.has("#EXT-X-ENDLIST") &&
    Number.isFinite(target) &&
    p.segments.reduce((t, x) => t + (x.duration ?? 0), 0) < 3 * target
  )
    report(
      "warning",
      "§6.3.3",
      where,
      `direct à ${p.segments.length} segment(s), moins de trois durées cibles : un lecteur ne démarre pas à moins de trois durées cibles de la fin (§6.3.3), il attend donc. Normal dans les premières secondes d'un direct ; au-delà, le serveur retire trop tôt (§6.2.2 : MUST NOT descendre sous trois durées cibles).`,
    );
  if (p.tags.has("#EXT-X-INDEPENDENT-SEGMENTS"))
    report(
      "warning",
      "§4.3.5.1",
      where,
      "EXT-X-INDEPENDENT-SEGMENTS annoncé : vrai seulement si CHAQUE segment commence par une image décodable seule (IDR) — à vérifier avec scripts/probe.mjs sur un segment.",
    );
  if (
    p.segments.some((s) => /\.(m4s|mp4|cmf[va])(\?|$)/iu.test(s.uri)) &&
    !p.tags.has("#EXT-X-MAP")
  )
    report(
      "error",
      "§3.3",
      where,
      "segments MP4 fragmentés sans EXT-X-MAP : un segment fMP4 ne se lit pas sans son segment d'initialisation (§3.3, §4.3.2.5).",
    );
  const version = Number(p.tags.get("#EXT-X-VERSION") ?? 1);
  if (
    p.tags.has("#EXT-X-MAP") &&
    !p.tags.has("#EXT-X-I-FRAMES-ONLY") &&
    version < 6
  )
    report(
      "error",
      "§7",
      where,
      `EXT-X-MAP avec EXT-X-VERSION ${version} : la liste MUST annoncer la version 6 ou plus.`,
    );
}

function checkMaster(where, p) {
  for (const m of p.media) {
    for (const key of ["TYPE", "GROUP-ID", "NAME"])
      if (!m[key])
        report(
          "error",
          "§4.3.4.1",
          where,
          `EXT-X-MEDIA sans ${key} (REQUIRED).`,
        );
    if (m.DEFAULT === "YES" && m.AUTOSELECT === "NO")
      report(
        "error",
        "§4.3.4.1",
        where,
        `rendu « ${m.NAME ?? "(sans nom)"} » : DEFAULT=YES avec AUTOSELECT=NO (si AUTOSELECT est présent, il MUST valoir YES).`,
      );
    if (m.TYPE === "AUDIO" && !m.LANGUAGE)
      report(
        "warning",
        "§4.3.4.1",
        where,
        `rendu audio « ${m.NAME ?? "(sans nom)"} » sans LANGUAGE : le lecteur ne saura pas le proposer par langue.`,
      );
    if (
      m.TYPE === "AUDIO" &&
      /^qad$/iu.test(m.LANGUAGE ?? "") &&
      !/describes-video/u.test(m.CHARACTERISTICS ?? "")
    )
      report(
        "warning",
        "§4.3.4.1",
        where,
        `rendu « ${m.NAME ?? "(sans nom)"} » en « qad » sans CHARACTERISTICS="public.accessibility.describes-video" : le code de langue n'est qu'une convention, l'attribut est le signal normatif de l'audiodescription.`,
      );
  }
  const names = new Set();
  for (const m of p.media) {
    if (!m.NAME) continue;
    const key = `${m.TYPE}\u0000${m["GROUP-ID"]}\u0000${m.NAME}`;
    if (names.has(key))
      report(
        "error",
        "§4.3.4.1.1",
        where,
        `groupe « ${m["GROUP-ID"]} » : deux rendus nommés « ${m.NAME} » (les NAME d'un groupe MUST différer).`,
      );
    names.add(key);
  }
  const groups = new Map();
  for (const m of p.media)
    if (m.TYPE === "AUDIO")
      groups.set(
        m["GROUP-ID"],
        (groups.get(m["GROUP-ID"]) ?? 0) + (m.DEFAULT === "YES" ? 1 : 0),
      );
  for (const [g, defaults] of groups)
    if (defaults > 1)
      report(
        "error",
        "§4.3.4.1.1",
        where,
        `groupe audio « ${g} » : ${defaults} rendus DEFAULT=YES (au plus un).`,
      );
  for (const v of p.variants) {
    if (!v.BANDWIDTH)
      report(
        "error",
        "§4.3.4.2",
        where,
        `variante ${v.uri} sans BANDWIDTH (REQUIRED).`,
      );
    if (!v.CODECS)
      report(
        "warning",
        "§4.3.4.2",
        where,
        `variante ${v.uri} sans CODECS (SHOULD) : le lecteur doit la charger pour savoir s'il la lit (RFC 6381 pour la syntaxe).`,
      );
    if (v.AUDIO && !groups.has(v.AUDIO))
      report(
        "error",
        "§4.3.4.2",
        where,
        `variante ${v.uri} : groupe AUDIO « ${v.AUDIO} » inconnu.`,
      );
  }
}

const playlists = [];
async function visit(where, depth) {
  let text;
  try {
    text = await load(where);
  } catch (e) {
    // Le manifeste de départ introuvable n'est pas un défaut du flux : c'est
    // un mauvais argument (ou un serveur éteint), dit comme tel.
    if (depth === 0) fail(`manifeste illisible : ${where} — ${reason(e)}`);
    report(
      "error",
      "§6.2.1",
      where,
      `manifeste annoncé mais illisible : ${reason(e)}`,
    );
    return;
  }
  const p = parse(text);
  if (!p.header)
    report("error", "§4.3.1.1", where, "la première ligne n'est pas #EXTM3U.");
  const master = p.variants.length > 0 || p.media.length > 0;
  playlists.push({
    where,
    kind: master ? "master" : "media",
    segments: p.segments.length,
    variants: p.variants.length,
    renditions: p.media.length,
  });
  if (master) {
    if (p.segments.length > 0)
      report(
        "error",
        "§4.3.4",
        where,
        "manifeste mêlant variantes et segments : les balises de manifeste principal MUST NOT apparaître dans une liste de médias.",
      );
    checkMaster(where, p);
    if (depth > 0) return;
    const children = [
      ...p.variants.map((v) => v.uri),
      ...p.media.filter((m) => m.URI).map((m) => m.URI),
    ];
    for (const uri of new Set(children))
      await visit(resolve(where, uri), depth + 1);
    return;
  }
  checkMedia(where, p);
  if (flags.segments !== "off" && p.segments.length > 0) {
    const ends = [p.segments[0], p.segments[p.segments.length - 1]];
    for (const s of new Set(ends)) {
      const u = resolve(where, s.uri);
      if (!(await reachable(u)))
        report(
          "error",
          "§6.2.1",
          where,
          `segment annoncé indisponible : ${s.uri} (tout segment listé MUST être téléchargeable aussitôt).`,
        );
    }
  }
  if (liveRounds > 0 && !p.tags.has("#EXT-X-ENDLIST"))
    await followLive(where, p);
}

/** Direct : la durée cible ne change pas, la séquence ne recule pas (§6.2.1, §6.2.2). */
async function followLive(where, first) {
  let before = first;
  for (let i = 0; i < liveRounds; i++) {
    await sleep(
      Math.max(1, Number(before.tags.get("#EXT-X-TARGETDURATION")) || 2) * 1000,
    );
    let now;
    try {
      now = parse(await load(where));
    } catch (e) {
      report(
        "error",
        "§6.2.1",
        where,
        `relecture ${i + 1} impossible : ${reason(e)} — un lecteur en direct relit le manifeste à chaque durée cible.`,
      );
      return;
    }
    if (
      now.tags.get("#EXT-X-TARGETDURATION") !==
      before.tags.get("#EXT-X-TARGETDURATION")
    )
      report(
        "error",
        "§6.2.1",
        where,
        "EXT-X-TARGETDURATION a changé entre deux relectures (MUST NOT).",
      );
    const seqBefore = Number(before.tags.get("#EXT-X-MEDIA-SEQUENCE") ?? 0);
    const seqNow = Number(now.tags.get("#EXT-X-MEDIA-SEQUENCE") ?? 0);
    if (seqNow < seqBefore)
      report(
        "error",
        "§6.2.2",
        where,
        `EXT-X-MEDIA-SEQUENCE a reculé (${seqBefore} → ${seqNow}) : le lecteur croit avoir déjà lu ces segments.`,
      );
    else if (
      seqNow === seqBefore &&
      now.segments.length === before.segments.length
    )
      report(
        "warning",
        "§6.2.1",
        where,
        "liste inchangée après une durée cible : le direct est-il arrêté ?",
      );
    before = now;
  }
}

await visit(root, 0);
print({ root, playlists, findings });
process.exitCode = findings.some((f) => f.level === "error") ? 1 : 0;
