/**
 * Le banc de conformité d'un pilote de source (ADR `0034-media-contrat.md`, D26) :
 * ce que le registre et la console attendent de TOUT pilote, vérifié sans rien
 * savoir du type. Rend la liste des manquements, vide si tout tient.
 */
import { SourceError } from "../src/web/sources/index";
import type {
  IConsoleSource,
  ISourceDriver,
  ISourceHost,
  SourcesHost,
} from "../src/web/sources/index";

const LATE = Symbol("trop tard");
const within = async <T>(
  p: Promise<T>,
  ms: number,
): Promise<T | typeof LATE> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<typeof LATE>((r) => {
        timer = setTimeout(() => {
          r(LATE);
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

export async function driverFaults<Ask, Live extends IConsoleSource>(
  driver: ISourceDriver<Ask, Live>,
  ask: Ask,
  host: SourcesHost,
  options: { readonly cycles?: number; readonly ms?: number } = {},
): Promise<string[]> {
  const ms = options.ms ?? 1000;
  const faults: string[] = [];
  const must = (ok: boolean, fault: string): void => {
    if (!ok && !faults.includes(fault)) faults.push(fault);
  };
  const hostOf = (n: number, signal: AbortSignal): ISourceHost => ({
    ...host,
    id: `banc:${String(n)}`,
    type: "banc",
    signal,
    rekey: () => () => undefined,
  });
  const free = driver.room();

  // Annulée en route, code pas encore chargé puis chargé : la demande se règle.
  for (const loaded of [false, true]) {
    const stop = new AbortController();
    const asked = driver.open(ask, hostOf(0, stop.signal)).then(
      (s) => s.close(),
      (e: unknown) => {
        must(
          e instanceof SourceError && e.reason === "aborted",
          "annulée : le refus n'est pas `aborted`",
        );
      },
    );
    stop.abort();
    must(
      (await within(asked, ms)) !== LATE,
      `sourde au signal (code ${loaded ? "chargé" : "pas chargé"})`,
    );
    must(driver.room() === free, "annulée : la place n'est pas rendue");
    await driver.prepare();
  }

  for (let n = 1; n <= (options.cycles ?? 1); n++) {
    const asked = driver.open(ask, hostOf(n, new AbortController().signal));
    must(
      free === null || driver.room() === free - 1,
      "la place n'est pas prise dans l'appel d'`open`",
    );
    const s = await asked;
    must(
      s.id === `banc:${String(n)}` && s.type === "banc",
      "`id` ou `type` changé",
    );
    must(s.state.phase !== "closed", "arrivée déjà fermée");
    const nodes = s.sound?.map((t) => t.node);
    must(
      s.sound === null ||
        new Set(s.sound.map((t) => t.id)).size === s.sound.length,
      "deux pistes au même `id`",
    );
    must(
      s.sound?.every((t, i) => t.node === nodes?.[i]) ?? true,
      "un nœud neuf à chaque lecture de `sound`",
    );
    let told = 0;
    const again: Promise<void>[] = [];
    s.onChange((fact) => {
      if (fact !== "state" || s.state.phase !== "closed") return;
      told++;
      // Un écouteur qui referme : la même fermeture, pas une seconde.
      again.push(s.close());
    });
    const muted = s.onChange(() => {
      must(false, "un écouteur retiré est encore prévenu");
    });
    muted();
    const closing = s.close();
    must((await within(closing, ms)) !== LATE, "`close` ne finit pas");
    must(
      told === 1,
      "la fermeture n'est pas annoncée une fois, avant sa promesse",
    );
    must(
      (await within(Promise.all(again), ms)) !== LATE,
      "refermer ne finit pas",
    );
    must(
      (await within(s.close(), ms)) !== LATE,
      "`close` n'est pas idempotent",
    );
    must(driver.room() === free, "fermée : la place n'est pas rendue");
  }
  return faults;
}
