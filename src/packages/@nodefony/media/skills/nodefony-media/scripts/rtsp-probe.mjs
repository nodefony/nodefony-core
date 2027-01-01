#!/usr/bin/env node
/**
 * Écoute un direct RTSP SANS ffmpeg (RFC 2326, transport RTP sur UDP) : ce que
 * la source annonce (pistes, délai de session), ce qu'elle répond aux signes
 * de vie, quand les paquets s'arrêtent et reprennent, combien se perdent, et si
 * elle dit au revoir (RTCP BYE, RFC 3550 §6.6). Répond à « la source coupe-t-elle
 * la session, au bout de combien, et le dit-elle ? » — ce qu'ffmpeg ne montre
 * pas : il s'arrête, ou se tait.
 *
 * Le journal daté va sur la sortie d'erreur au fil de l'écoute ; le bilan, en
 * JSON, sur la sortie standard à la fin. La première piste annoncée est
 * écoutée (`SETUP` de la première ligne `m=` du SDP). `--dump` garde la charge
 * RTP telle quelle : du MPEG-TS quand la source en envoie (RFC 2250), lisible
 * par `probe.mjs`.
 *
 * Il ouvre UNE session : une source à quota de flux la compte. Il la ferme
 * toujours (`TEARDOWN`), y compris sur Ctrl-C.
 *
 * @usage    node scripts/rtsp-probe.mjs rtsp://source.exemple.test/flux
 * @usage    node scripts/rtsp-probe.mjs rtsp://source.exemple.test/flux --duration 180 --keepalive 0
 * @usage    node scripts/rtsp-probe.mjs rtsp://source.exemple.test/flux --duration 20 --dump extrait.ts
 * @option   --duration   durée de l'écoute, en secondes (défaut 60, au plus 3600)
 * @option   --keepalive  un signe de vie (`GET_PARAMETER`) toutes les N secondes (défaut 20) ; 0 : jamais, pour mesurer le délai de la source
 * @option   --dump       fichier où garder la charge RTP reçue
 * @option   --timeout    délai d'une réponse RTSP, en secondes (défaut 10)
 * @requires Node 18 ou plus ; la source joignable en TCP (RTSP) et en UDP (RTP) ; ni ffmpeg ni ffprobe
 * @output   JSON : `describe`, `media`, `setup` (`status`, `transport`, `sessionTimeoutS`), `play`, `packets`, `lost`, `rtcpReports`, `bye`, `silences` (`atS`, `ms`), `keepalives` (`sent`, `refused`), `alive`, `findings` ; code 1 si la source refuse, se tait ou dit au revoir, 2 si l'usage est en cause ou si elle ne répond pas
 */
import dgram from "node:dgram";
import { createWriteStream } from "node:fs";
import net from "node:net";
import process from "node:process";
import { fail, numberFlag, parseArgs, print } from "./lib/tools.mjs";

const USAGE =
  "rtsp-probe.mjs <rtsp://…> [--duration s] [--keepalive s] [--dump fichier.ts] [--timeout s]";
/** Au-delà, les paquets sont dits arrêtés (ms). */
const SILENCE_MS = 500;

const { flags, rest } = parseArgs(process.argv.slice(2), {
  valued: ["duration", "keepalive", "dump", "timeout"],
  usage: USAGE,
});
const url = rest[0];
if (url === undefined) fail(`usage : ${USAGE}`);
if (!/^rtsp:\/\//iu.test(url)) fail(`adresse rtsp:// attendue (reçu : ${url})`);
const durationS = numberFlag(flags, "duration", 60, 1);
if (durationS > 3600) fail("--duration : 3600 s au plus.");
const keepaliveS = numberFlag(flags, "keepalive", 20, 0);
const timeoutMs = numberFlag(flags, "timeout", 10, 1) * 1000;
const dump =
  typeof flags.dump === "string" ? createWriteStream(flags.dump) : null;
dump?.on("error", (e) => fail(`--dump : ${e.message}`));

const target = new URL(url);
const t0 = Date.now();
const elapsedS = () => Math.round((Date.now() - t0) / 100) / 10;
const say = (...words) =>
  process.stderr.write(
    `${elapsedS().toFixed(1).padStart(6)}s ${words.join(" ")}\n`,
  );

/** @type {{ level: "error" | "warning", message: string }[]} */
const findings = [];
const report = {
  url,
  describe: null,
  media: [],
  setup: { status: null, transport: null, sessionTimeoutS: null },
  play: null,
  packets: 0,
  lost: 0,
  rtcpReports: 0,
  bye: false,
  /** @type {{ atS: number; ms: number | null }[]} */
  silences: [],
  keepalives: { sent: 0, refused: [] },
  alive: false,
  findings,
};

const socket = net.connect(Number(target.port || 554), target.hostname);
let connected = false;
socket.once("connect", () => {
  connected = true;
});
socket.on("error", (e) => {
  if (!connected) fail(`source injoignable : ${e.message}`);
  say("TCP erreur", e.message);
});
let closed = false;
socket.on("close", () => {
  closed = true;
  say("TCP fermé");
});
let pending = "";
const waiting = [];
socket.setEncoding("latin1");
socket.on("data", (chunk) => {
  pending += String(chunk);
  for (;;) {
    const end = pending.indexOf("\r\n\r\n");
    if (end < 0) return;
    const head = pending.slice(0, end);
    const length = Number(/content-length: *(\d+)/iu.exec(head)?.[1] ?? 0);
    if (pending.length < end + 4 + length) return;
    const body = pending.slice(end + 4, end + 4 + length);
    pending = pending.slice(end + 4 + length);
    if (!head.startsWith("RTSP/"))
      say("DEMANDE DE LA SOURCE", head.split("\r\n")[0]);
    else waiting.shift()?.({ head, body });
  }
});
let sequence = 0;
let session = "";
const statusOf = (head) => head.split("\r\n")[0];
/** Une requête RTSP et sa réponse ; `null` si elle n'arrive pas à temps. */
const ask = (method, to, extra = []) =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    waiting.push((reply) => {
      clearTimeout(timer);
      resolve(reply);
    });
    socket.write(
      [
        `${method} ${to} RTSP/1.0`,
        `CSeq: ${++sequence}`,
        ...(session === "" ? [] : [`Session: ${session}`]),
        ...extra,
        "",
        "",
      ].join("\r\n"),
    );
  });
const bind = (port) =>
  new Promise((resolve, reject) => {
    const udp = dgram.createSocket("udp4");
    udp.once("error", reject);
    udp.bind(port, () => {
      udp.setRecvBufferSize(4_000_000);
      resolve(udp);
    });
  });
/** Une réponse attendue : absente, la source ne parle pas RTSP ou ne répond plus. */
const need = (reply, step) => {
  if (reply === null)
    fail(`${step} : pas de réponse en ${timeoutMs / 1000} s.`);
  return reply;
};

const described = need(
  await ask("DESCRIBE", url, ["Accept: application/sdp"]),
  "DESCRIBE",
);
report.describe = statusOf(described.head);
say("DESCRIBE", report.describe);
const base = /content-base: *(\S+)/iu.exec(described.head)?.[1] ?? url;
const media = described.body.split(/\r?\n(?=m=)/u).slice(1);
report.media = media.map((m) => m.split(/\r?\n/u)[0]);
if (!report.describe.includes(" 200 ") || media.length === 0) {
  findings.push({
    level: "error",
    message: `la source ne décrit aucun flux (${report.describe}) : adresse, droits ou quota de flux`,
  });
  print(report);
  process.exit(1);
}
const control = /a=control:(\S+)/u.exec(media[0])?.[1] ?? "";
const track = control.startsWith("rtsp")
  ? control
  : control === ""
    ? url
    : `${base.replace(/\/$/u, "")}/${control}`;
const port = 40000 + 2 * Math.floor(Math.random() * 5000);
const rtp = await bind(port);
const rtcp = await bind(port + 1);
const setup = need(
  await ask("SETUP", track, [
    `Transport: RTP/AVP/UDP;unicast;client_port=${port}-${port + 1}`,
  ]),
  "SETUP",
);
report.setup.status = statusOf(setup.head);
report.setup.transport =
  /transport: *([^\r\n]+)/iu.exec(setup.head)?.[1] ?? null;
const sessionLine = /session: *([^\r\n]+)/iu.exec(setup.head)?.[1] ?? "";
session = sessionLine.split(";")[0].trim();
// RFC 2326 §12.37 : sans `timeout`, le délai de session est de 60 s.
report.setup.sessionTimeoutS = Number(
  /timeout=(\d+)/iu.exec(sessionLine)?.[1] ?? 60,
);
say("SETUP", report.setup.status, sessionLine);
const played = need(await ask("PLAY", base, ["Range: npt=0.000-"]), "PLAY");
report.play = statusOf(played.head);
say("PLAY", report.play);
if (!report.setup.status.includes(" 200 ") || !report.play.includes(" 200 "))
  findings.push({
    level: "error",
    message: `la source refuse l'ouverture (SETUP : ${report.setup.status} ; PLAY : ${report.play})`,
  });

let lastAt = Date.now();
let previous = -1;
let silent = false;
rtp.on("message", (packet) => {
  const now = Date.now();
  if (silent) {
    const hole = report.silences.at(-1);
    if (hole !== undefined) hole.ms = now - lastAt;
    say("les paquets REPRENNENT après", String(now - lastAt), "ms");
  }
  silent = false;
  report.packets++;
  // La charge RTP, après l'en-tête et ses sources contributrices (RFC 3550 §5.1).
  dump?.write(packet.subarray(12 + 4 * (packet[0] & 15)));
  const number = packet.readUInt16BE(2);
  if (previous >= 0) report.lost += (number - previous - 1 + 65536) % 65536;
  previous = number;
  lastAt = now;
});
rtcp.on("message", (packet) => {
  for (
    let o = 0;
    o + 4 <= packet.length;
    o += 4 * (packet.readUInt16BE(o + 2) + 1)
  ) {
    if (packet[o + 1] === 203) {
      report.bye = true;
      say("RTCP BYE : la source dit au revoir");
    }
    if (packet[o + 1] === 200) report.rtcpReports++;
  }
});
const watch = setInterval(() => {
  if (silent || Date.now() - lastAt <= SILENCE_MS) return;
  silent = true;
  // `ms` : `null` tant que les paquets n'ont pas repris.
  report.silences.push({ atS: elapsedS(), ms: null });
  say(
    "PLUS DE PAQUETS : reçus",
    String(report.packets),
    "perdus",
    String(report.lost),
  );
}, 100);
const keepalive =
  keepaliveS > 0
    ? setInterval(() => {
        report.keepalives.sent++;
        void ask("GET_PARAMETER", base).then((reply) => {
          const line = reply === null ? "sans réponse" : statusOf(reply.head);
          if (line.includes(" 200 ")) return;
          report.keepalives.refused.push({ atS: elapsedS(), status: line });
          say("signe de vie :", line);
        });
      }, keepaliveS * 1000)
    : null;

let finishing = false;
const finish = async () => {
  if (finishing) return;
  finishing = true;
  clearInterval(watch);
  if (keepalive !== null) clearInterval(keepalive);
  report.alive = !silent && report.packets > 0 && !closed;
  if (report.packets === 0)
    findings.push({
      level: "error",
      message:
        "aucun paquet RTP reçu : UDP filtré entre la source et cette machine, ou source muette",
    });
  else if (!report.alive)
    findings.push({
      level: "error",
      message:
        keepaliveS === 0 && report.silences.length > 0
          ? `sans signe de vie, les paquets s'arrêtent à ${report.silences[0].atS} s (délai annoncé : ${report.setup.sessionTimeoutS} s) : en envoyer un plus souvent que ce délai`
          : "les paquets se sont arrêtés et n'ont pas repris",
    });
  if (report.bye)
    findings.push({
      level: "error",
      message: "la source a fermé le flux (RTCP BYE)",
    });
  if (report.keepalives.refused.length > 0)
    findings.push({
      level: "warning",
      message:
        "la source refuse GET_PARAMETER : essayer OPTIONS comme signe de vie",
    });
  if (report.lost > 0)
    findings.push({
      level: "warning",
      message: `${report.lost} paquet(s) perdu(s) sur ${report.packets + report.lost} : réseau, ou tampon de réception trop petit`,
    });
  // TEARDOWN, borné : une source qui ne répond plus ne retient pas le script.
  if (!closed)
    await Promise.race([
      ask("TEARDOWN", base),
      new Promise((resolve) => setTimeout(resolve, 1000)),
    ]);
  dump?.end();
  print(report);
  process.exit(findings.some((f) => f.level === "error") ? 1 : 0);
};
process.once("SIGINT", () => void finish());
setTimeout(() => void finish(), durationS * 1000);
