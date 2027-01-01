/**
 * Programmes — nodefony-core#1099. Un PROGRAMME est une piste audio finie
 * proposée au public (mixage principal, ambiance, version originale), parmi
 * plusieurs qu'apporte une même SOURCE.
 *
 * {@link listPrograms} range des {@link ITrackDescriptor} en sources (même
 * `deviceId`, sinon même `programId`) et chaque piste d'une source en un
 * programme. Deux règles du terrain :
 *  - l'ordre et l'ensemble des pistes changent d'une ouverture et d'une
 *    qualité à l'autre : un programme ne se désigne JAMAIS par son rang,
 *    mais par sa langue (`fra`, `qaa`…), ou à défaut par son nom ;
 *  - le rôle (`main`, `original`, `description`) se déduit de la langue par
 *    convention (`trackRole`) : aucun diffuseur observé ne le signale.
 *
 * Fonctions pures : aucun nœud, aucun navigateur.
 */
import { canonicalLang, trackRole } from "./tracks";
import type { IProgram, ITrackDescriptor, TrackRole } from "./types";

/** Une source et les programmes qu'elle apporte, dans un ordre stable. */
export interface IProgramSource {
  /** `deviceId`, sinon `programId`, sinon l'identifiant de la piste. */
  readonly id: string;
  /** Ses programmes, un par piste, dans un ordre stable. */
  readonly programs: IProgram[];
}

/** Ordre de présentation : le programme principal d'abord. */
const ROLE_RANK: Readonly<Record<TrackRole, number>> = Object.freeze({
  main: 0,
  original: 1,
  description: 2,
  alternate: 3,
});

const norm = (s: string | undefined) => (s ?? "").trim().toLowerCase();

/**
 * La clé d'un programme dans sa source : sa langue sous forme canonique
 * (`fr`, `fre`, `fr-FR` → `fra`), sinon son nom.
 */
function programKey(track: ITrackDescriptor): string {
  const lang = canonicalLang(track.lang ?? "");
  if (lang !== "" && lang !== "und") return lang;
  const label = norm(track.label);
  return label === "" ? track.id : label;
}

const roleOf = (t: ITrackDescriptor): TrackRole =>
  t.role ?? (t.lang === undefined ? "main" : trackRole(t.lang));

/**
 * Range les pistes en sources, et chaque piste d'une source en un programme.
 * Sources et programmes sortent dans un ordre qui ne dépend PAS de l'ordre
 * d'arrivée : sources par identifiant, programmes par rôle puis par nom.
 *
 * L'identifiant d'un programme, `source/clé`, se retrouve d'une ouverture à
 * l'autre : la clé est la langue, sinon le nom ; deux pistes de même clé
 * dans une source sont départagées par leur identifiant de piste.
 */
export function listPrograms(
  tracks: readonly ITrackDescriptor[],
): IProgramSource[] {
  const bySource = new Map<string, ITrackDescriptor[]>();
  for (const t of tracks) {
    const source = t.deviceId ?? t.programId ?? t.id;
    const list = bySource.get(source);
    if (list === undefined) bySource.set(source, [t]);
    else list.push(t);
  }
  const sources: IProgramSource[] = [];
  for (const [id, list] of bySource) {
    // ES2022 (lib du paquet) : `toSorted` (ES2023) n'existe pas ; trié sur une copie.
    // oxlint-disable-next-line unicorn/no-array-sort -- `toSorted` est ES2023, hors de la lib ES2022 du paquet
    const sorted = [...list].sort(
      (a, b) =>
        ROLE_RANK[roleOf(a)] - ROLE_RANK[roleOf(b)] ||
        a.label.localeCompare(b.label, "fr") ||
        a.id.localeCompare(b.id),
    );
    const seen = new Map<string, number>();
    for (const t of sorted) {
      const k = programKey(t);
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
    const programs = sorted.map((t): IProgram => {
      const k = programKey(t);
      const key = (seen.get(k) ?? 0) > 1 ? `${k}#${t.id}` : k;
      return { id: `${id}/${key}`, label: t.label, tracks: [t] };
    });
    sources.push({ id, programs });
  }
  // ES2022 (lib du paquet) : pas de `toSorted` ; tableau propre à cette fonction, trié en place.
  // oxlint-disable-next-line unicorn/no-array-sort -- `toSorted` est ES2023, hors de la lib ES2022 du paquet
  return sources.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Le programme d'une source qui répond à un souhait : son identifiant exact,
 * sinon la même clé (langue ou nom) — ce qu'on retient d'une ouverture à
 * l'autre —, sinon `null`.
 */
export function findProgram(
  source: IProgramSource,
  wanted: string,
): IProgram | null {
  const exact = source.programs.find((p) => p.id === wanted);
  if (exact !== undefined) return exact;
  const keyOf = (id: string): string => {
    const k = norm(id.slice(id.lastIndexOf("/") + 1));
    return k.includes("#") ? k : canonicalLang(k);
  };
  const key = keyOf(wanted);
  return source.programs.find((p) => keyOf(p.id) === key) ?? null;
}
