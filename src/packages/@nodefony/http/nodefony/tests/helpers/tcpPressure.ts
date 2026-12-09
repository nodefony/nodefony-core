/// <reference types="node" />
/**
 * Pression sur les ports TCP de la machine — connexions en `TIME_WAIT` et
 * plage de ports éphémères —, relevée pour qu'un banc de charge qui échoue en
 * `EADDRINUSE` sur un `connect` dise s'il a épuisé les ports locaux (#1167).
 *
 * Node n'expose ni la table TCP du système ni la plage éphémère : on lit les
 * outils du système. La capacité se CONSTATE (axiome 4) : chaque outil est
 * essayé, le premier qui répond l'emporte, et l'absence de tout outil se dit
 * (`supported: false`) au lieu de rendre un zéro qu'on croirait mesuré. Les
 * grammaires sont lues par des fonctions PURES, éprouvées sur les sorties des
 * trois systèmes sans avoir à les lancer.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** États comptés dans une table TCP. */
export interface ITcpStateCount {
  /** Connexions en `TIME_WAIT` (toutes adresses). */
  readonly timeWait: number;
  /** Dont celles dont une extrémité est `port`. */
  readonly timeWaitOnPort: number;
  /** Connexions établies (toutes adresses). */
  readonly established: number;
}

/** Plage des ports locaux éphémères. */
export interface IEphemeralRange {
  readonly first: number;
  readonly count: number;
}

/** Relevé de pression, et d'où il vient. */
export interface ITcpPressure {
  readonly states: ITcpStateCount | null;
  readonly range: IEphemeralRange | null;
  /** Outils qui ont répondu, ou la raison de leur silence. */
  readonly source: string;
}

/** Verdict de capacité : un relevé n'existe que si un outil a répondu. */
export interface ITcpPressureVerdict {
  readonly supported: boolean;
  readonly data: ITcpPressure;
}

/**
 * Compte les états d'une table TCP, quelle que soit sa grammaire : `ss -tan`
 * (`TIME-WAIT`, `ESTAB`), `netstat` de macOS (`127.0.0.1.5152`) ou de Windows
 * (`127.0.0.1:5152`, `TIME_WAIT`, `ESTABLISHED` — non localisés).
 *
 * @param table - la sortie brute de l'outil.
 * @param port - le port dont on isole les `TIME_WAIT`.
 * @returns les comptes.
 */
export function countTcpStates(table: string, port: number): ITcpStateCount {
  const onPort = new RegExp(`[:.]${port}(?:\\s|$)`);
  let timeWait = 0;
  let timeWaitOnPort = 0;
  let established = 0;
  for (const line of table.split(/\r?\n/)) {
    if (/\bTIME[_-]WAIT\b/.test(line)) {
      timeWait++;
      if (onPort.test(line)) timeWaitOnPort++;
    } else if (/\bESTAB(?:LISHED)?\b/.test(line)) {
      established++;
    }
  }
  return { timeWait, timeWaitOnPort, established };
}

/**
 * Lit la plage éphémère dans l'une des trois grammaires : Linux
 * (`/proc/sys/net/ipv4/ip_local_port_range`, « premier dernier »), macOS
 * (`sysctl -n` des bornes, une par ligne), Windows
 * (`netsh int ipv4 show dynamicport tcp`, « Start Port » / « Number of Ports »).
 *
 * @param text - la sortie brute.
 * @returns la plage, ou `null` si la grammaire n'est pas reconnue.
 */
export function parseEphemeralRange(text: string): IEphemeralRange | null {
  const start = /Start Port\s*:\s*(\d+)/i.exec(text);
  const number = /Number of Ports\s*:\s*(\d+)/i.exec(text);
  if (start !== null && number !== null) {
    return { first: Number(start[1]), count: Number(number[1]) };
  }
  const bounds = /^\s*(\d+)\s+(\d+)\s*$/.exec(text);
  if (bounds === null) return null;
  const first = Number(bounds[1]);
  const last = Number(bounds[2]);
  return last >= first ? { first, count: last - first + 1 } : null;
}

/** Une sortie d'outil, ou `null` si l'outil manque ou échoue. */
function run(file: string, args: readonly string[]): string | null {
  try {
    return execFileSync(file, args, {
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
  } catch {
    return null;
  }
}

/** Un fichier lu, ou `null`. */
function read(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * Relève la pression sur les ports, par le premier outil qui répond.
 *
 * Coût : deux à quatre processus courts — à appeler une fois par cas, jamais
 * dans une boucle de mesure.
 *
 * @param port - le port du serveur visé par le banc.
 * @returns le verdict de capacité et le relevé.
 */
export function measureTcpPressure(port: number): ITcpPressureVerdict {
  const tables: Array<[string, () => string | null]> = [
    ["ss -tan", () => run("ss", ["-tan"])],
    ["netstat -an -p tcp", () => run("netstat", ["-an", "-p", "tcp"])],
  ];
  const ranges: Array<[string, () => string | null]> = [
    [
      "ip_local_port_range",
      () => read("/proc/sys/net/ipv4/ip_local_port_range"),
    ],
    [
      "sysctl portrange",
      () => {
        const out = run("sysctl", [
          "-n",
          "net.inet.ip.portrange.first",
          "net.inet.ip.portrange.last",
        ]);
        return out === null ? null : out.trim().split(/\s+/).join(" ");
      },
    ],
    [
      "netsh dynamicport",
      () => run("netsh", ["int", "ipv4", "show", "dynamicport", "tcp"]),
    ],
  ];
  let states: ITcpStateCount | null = null;
  let range: IEphemeralRange | null = null;
  const sources: string[] = [];
  for (const [name, probe] of tables) {
    const out = probe();
    if (out === null) continue;
    states = countTcpStates(out, port);
    sources.push(name);
    break;
  }
  for (const [name, probe] of ranges) {
    const out = probe();
    const parsed = out === null ? null : parseEphemeralRange(out);
    if (parsed === null) continue;
    range = parsed;
    sources.push(name);
    break;
  }
  return {
    supported: states !== null,
    data: {
      states,
      range,
      source:
        sources.length > 0 ? sources.join(", ") : "aucun outil n'a répondu",
    },
  };
}

/**
 * Le relevé en une ligne, pour un journal ou le message d'un échec.
 *
 * @param verdict - le relevé de {@link measureTcpPressure}.
 * @param port - le port isolé dans le relevé.
 * @returns la ligne.
 */
export function describeTcpPressure(
  verdict: ITcpPressureVerdict,
  port: number,
): string {
  const { states, range, source } = verdict.data;
  if (!verdict.supported || states === null) {
    return `[ports] non mesurable — ${source}`;
  }
  const span =
    range === null
      ? "plage éphémère inconnue"
      : `plage éphémère ${range.first}+${range.count}`;
  return (
    `[ports] TIME_WAIT ${states.timeWait} (dont ${states.timeWaitOnPort} sur ${port}), ` +
    `établies ${states.established} — ${span} (${source})`
  );
}

/**
 * Ports éphémères encore libres : la plage moins les connexions en
 * `TIME_WAIT`. Sur la boucle locale, chacune immobilise un port de la plage,
 * côté client ou dans le tuple côté serveur.
 *
 * @param verdict - le relevé de {@link measureTcpPressure}.
 * @returns le nombre de ports libres, ou `null` si la table ou la plage n'a
 *   pas pu être lue — jamais une estimation.
 */
export function ephemeralHeadroom(verdict: ITcpPressureVerdict): number | null {
  const { states, range } = verdict.data;
  if (!verdict.supported || states === null || range === null) return null;
  return range.count - states.timeWait;
}

/** Ce que {@link waitForPortHeadroom} consulte, injectable pour l'éprouver. */
export interface IHeadroomDeps {
  readonly measure?: (port: number) => ITcpPressureVerdict;
  readonly now?: () => number;
  readonly delay?: (ms: number) => Promise<void>;
}

/**
 * Attend que la machine ait `needed` ports éphémères libres avant un banc qui
 * ouvre des connexions en rafale (#1167).
 *
 * Sous Windows, la plage compte 16 384 ports et une connexion fermée garde le
 * sien 120 s en `TIME_WAIT` : après `memory.test.ts`, qui ouvre une connexion
 * neuve par itération, 70 % de la plage était prise (mesuré sur la forge), et
 * un `connect` tombait en `EADDRINUSE`. On attend le FAIT — des ports rendus —,
 * jamais un délai fixe, et l'attente est bornée : passé `timeoutMs`, la
 * saturation est une erreur qui porte son relevé. Sans outil de mesure, rien
 * n'est attendu, et la ligne rendue le dit.
 *
 * @param port - le port du serveur visé, isolé dans le relevé.
 * @param needed - les ports libres exigés.
 * @param timeoutMs - l'attente maximale ; 150 s couvre un `TIME_WAIT` de 120 s.
 * @param deps - mesure, horloge et attente, injectables.
 * @returns la ligne du dernier relevé, préfixée de l'attente s'il y en a eu une.
 * @throws Error si les ports ne se libèrent pas à temps.
 */
export async function waitForPortHeadroom(
  port: number,
  needed: number,
  timeoutMs = 150_000,
  deps: IHeadroomDeps = {},
): Promise<string> {
  const measure = deps.measure ?? measureTcpPressure;
  const now = deps.now ?? ((): number => Date.now());
  const delay =
    deps.delay ??
    ((ms: number): Promise<void> =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }));
  const start = now();
  // L'attente se dit quand il y en a EU une : le temps de la mesure seule
  // (`netstat` met une seconde sous Windows) n'en est pas une.
  let delayed = false;
  for (;;) {
    const verdict = measure(port);
    const line = describeTcpPressure(verdict, port);
    const free = ephemeralHeadroom(verdict);
    const waited = now() - start;
    if (free === null || free >= needed) {
      return delayed
        ? `${line} — ${Math.round(waited / 1000)} s d'attente pour ${needed} ports libres`
        : line;
    }
    if (waited >= timeoutMs) {
      throw new Error(
        `ports éphémères saturés : ${free} libres, ${needed} exigés, après ` +
          `${Math.round(waited / 1000)} s — ${line}`,
      );
    }
    await delay(2_000);
    delayed = true;
  }
}
