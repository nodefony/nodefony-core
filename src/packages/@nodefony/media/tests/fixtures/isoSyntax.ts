/**
 * La SYNTAXE OFFICIELLE des boîtes MP4, appliquée mécaniquement à un fichier.
 *
 * Source : `skill/references/mpeg/` — la syntaxe que publie le groupe MPEG
 * (cadre de conformité d'ISO/IEC 14496-32, licence Clear BSD) : pour chaque
 * boîte, entrée d'échantillon, groupe, marque et gestionnaire de 14496-12,
 * -14, -15 et -30, son code, ses conteneurs, ses versions et drapeaux, et sa
 * classe normative (`syntax`). `auditIso(octets)` parcourt le fichier et rend
 * chaque écart, `chemin : problème` :
 *
 * - code inconnu de la norme ET des specs de codec (`EXTRA`, chacune citée) ;
 * - boîte dans un conteneur que sa syntaxe ne permet pas ;
 * - version hors de celles permises ; drapeaux hors de ceux déclarés, ou
 *   différents de la valeur fixe de `FullBox('xxxx', v, 0)` ;
 * - champs : la classe est INTERPRÉTÉE (champs `int`/`bit` de toute largeur,
 *   tableaux, `utf8string`, `if`, `for`, blocs répétés, champs facultatifs
 *   selon les drapeaux de `tfhd`/`trun`, entrées de groupe) ; la taille lue
 *   doit être celle de la boîte, chaque champ `const` doit avoir sa valeur ;
 * - marques de `ftyp` inconnues ; type de `hdlr` inconnu ;
 * - `AudioSampleEntryV1` : dans un `stsd` de version 1, `entry_version` 1, et
 *   `SamplingRateBox` en tête de ses boîtes (l'ordre de la classe).
 *
 * Ce qui ne s'y vérifie PAS, faute de texte : la sémantique (ce que veut dire
 * un champ, les « shall » du texte ISO, payant) ; la syntaxe de ce que le
 * JSON ne porte pas (`SampleEntry`, `GeneralTypeBox`, `sidx`, `esds`,
 * `pcmC`…), dite dans `NO_SYNTAX` ou `EXTRA` avec sa raison.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MPEG = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../skills/nodefony-media/references/mpeg",
);

/** Une boîte, une entrée d'échantillon ou un groupe, tel que le décrit sa source. */
export interface ISpec {
  readonly fourcc: string;
  /** `Box`, `FullBox`, ou la classe d'une entrée d'échantillon (`AudioSampleEntry`…). */
  readonly type: string;
  readonly containers: readonly string[];
  readonly versions: readonly number[] | null;
  readonly flags: readonly { readonly name: string; readonly value: number }[];
  readonly syntax: string | null;
  /** D'où vient la règle : fichier `mpeg/…`, ou spec de codec et section. */
  readonly source: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Les conteneurs d'une entrée JSON : chaînes, ou `{ Classe: [codes] }`. */
function containersOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c: unknown) => {
    if (typeof c === "string") return [c];
    if (!isRecord(c)) return [];
    const out: string[] = [];
    for (const [k, list] of Object.entries(c)) {
      out.push(k);
      if (Array.isArray(list))
        for (const x of list) if (typeof x === "string") out.push(x);
    }
    return out;
  });
}

function load(file: string): ISpec[] {
  const parsed: unknown = JSON.parse(readFileSync(join(MPEG, file), "utf8"));
  const entries =
    isRecord(parsed) && Array.isArray(parsed.entries) ? parsed.entries : [];
  return entries.filter(isRecord).map((e) => ({
    fourcc: typeof e.fourcc === "string" ? e.fourcc : "",
    type: typeof e.type === "string" ? e.type : "",
    containers: containersOf(e.containers),
    versions: Array.isArray(e.versions)
      ? e.versions.filter((x): x is number => typeof x === "number")
      : null,
    flags: Array.isArray(e.flags)
      ? e.flags.filter(isRecord).map((f) => ({
          name: typeof f.name === "string" ? f.name : "",
          value: parseInt(String(f.value), 16),
        }))
      : [],
    syntax: typeof e.syntax === "string" ? e.syntax : null,
    source: `mpeg/${file}`,
  }));
}

const extra = (
  fourcc: string,
  type: string,
  containers: readonly string[],
  source: string,
  versions: readonly number[] | null = null,
): ISpec => ({
  fourcc,
  type,
  containers,
  versions,
  flags: [],
  syntax: null,
  source,
});

/**
 * Ce que le JSON de MPEG ne porte pas, et que la lib écrit ou lit : la spec
 * de chaque codec dit le code, le conteneur et Box/FullBox. Leurs champs ne
 * sont pas interprétés ici (licence de copie non établie, ou norme payante).
 */
export const EXTRA: readonly ISpec[] = [
  extra(
    "mp4a",
    "AudioSampleEntry",
    ["stsd"],
    "ISO/IEC 14496-14 (14496-14/user_defined.json « mp4a sample entry ») [NV]",
  ),
  extra(
    "mp4v",
    "VisualSampleEntry",
    ["stsd"],
    "ISO/IEC 14496-14 (14496-14/user_defined.json « mp4v sample entry ») [NV]",
  ),
  extra(
    "mp4s",
    "SampleEntry",
    ["stsd"],
    "ISO/IEC 14496-14 (14496-14/user_defined.json « mp4s sample entry ») [NV]",
  ),
  extra(
    "esds",
    "FullBox",
    ["mp4a", "mp4v", "mp4s", "enca", "encv"],
    "ISO/IEC 14496-14 [NV : syntaxe hors JSON] ; dans `enca`/`encv`, l'entrée d'origine garde ses boîtes (14496-12 §8.12)",
    [0],
  ),
  extra("ipcm", "AudioSampleEntry", ["stsd"], "ISO/IEC 23003-5 [NV]"),
  extra("fpcm", "AudioSampleEntry", ["stsd"], "ISO/IEC 23003-5 [NV]"),
  extra("pcmC", "FullBox", ["ipcm", "fpcm"], "ISO/IEC 23003-5 [NV]", [0]),
  extra("fLaC", "AudioSampleEntry", ["stsd"], "FLAC dans ISO BMFF §3.3.1"),
  extra("dfLa", "FullBox", ["fLaC"], "FLAC dans ISO BMFF §3.3.2", [0]),
  extra("Opus", "AudioSampleEntry", ["stsd"], "Opus dans ISO BMFF §4.3.1"),
  extra("dOps", "Box", ["Opus"], "Opus dans ISO BMFF §4.3.2"),
  extra("av01", "VisualSampleEntry", ["stsd"], "AV1 dans ISO BMFF §2.2"),
  extra("av1C", "Box", ["av01"], "AV1 dans ISO BMFF §2.3"),
  extra("vp09", "VisualSampleEntry", ["stsd"], "VP dans ISO BMFF"),
  extra("vp08", "VisualSampleEntry", ["stsd"], "VP dans ISO BMFF"),
  extra("vpcC", "FullBox", ["vp08", "vp09"], "VP dans ISO BMFF", [1]),
  extra(
    "fiel",
    "Box",
    ["VisualSampleEntry"],
    "QuickTime File Format (Apple) : hors ISO, permis comme « autre boîte »",
  ),
  // 3GPP Timed Text (TS 26.245 V19.0.0) : champs vérifiés par `tx3gEntry`.
  extra("tx3g", "SampleEntry", ["stsd"], "3GPP TS 26.245 §5.16"),
  extra("ftab", "Box", ["tx3g"], "3GPP TS 26.245 §5.16 (FontTableBox)"),
];

/**
 * Gestionnaires hors de `handlers.json` : `text` (3GPP TS 26.245 §5.13 :
 * « the handler-type […] shall be 'text' »), `sbtl` (QuickTime File Format,
 * « Subtitle media » : « It has a media type of 'sbtl' »).
 */
const EXTRA_HANDLERS: Readonly<Record<string, string>> = {
  text: "3GPP TS 26.245 §5.13",
  sbtl: "QuickTime File Format (Apple), « Subtitle media »",
};

/** Codes du JSON sans syntaxe utilisable (l'entrée est celle de la boîte compressée). */
export const NO_SYNTAX: Readonly<Record<string, string>> = {
  sidx: "boxes.json ne porte que `CompressedSegmentIndexBox`",
  ftyp: "`GeneralTypeBox` absente du JSON : marques vérifiées à part",
  styp: "`GeneralTypeBox` absente du JSON : marques vérifiées à part",
  uuid: "le contenu dépend de `usertype`",
};

/**
 * Trous connus du JSON, comblés par une autre phrase du même JSON : `stsd` de
 * version 1 — « shall be in an stsd with version ==1 » (`AudioSampleEntryV1`,
 * 14496-12/codecs.json), quand `boxes.json` ne déclare que la version 0.
 */
const VERSIONS: ReadonlyMap<string, readonly number[]> = new Map([
  ["stsd", [0, 1]],
]);

/** Marques hors des `brands.json`, exigées par une spec de codec. */
const EXTRA_BRANDS: Readonly<Record<string, string>> = {
  av01: "AV1 dans ISO BMFF §2.1",
};

const BOXES: readonly ISpec[] = [
  ...load("14496-12/boxes.json"),
  ...load("14496-15/boxes.json"),
  ...load("14496-30/boxes.json"),
  ...load("14496-12/codecs.json"),
  ...load("14496-15/codecs.json"),
  ...load("14496-12/track_references.json"),
  ...load("14496-15/track_references.json"),
  ...load("14496-12/track_groups.json"),
  ...load("14496-15/track_groups.json"),
  ...load("14496-12/entity_groups.json"),
  ...load("14496-15/entity_groups.json"),
  ...load("14496-12/item_references.json"),
  ...load("14496-12/item_properties.json"),
  ...EXTRA,
];
const GROUPS: readonly ISpec[] = [
  ...load("14496-12/sample_groups.json"),
  ...load("14496-15/sample_groups.json"),
];
const BRANDS = new Set(
  [
    ...load("14496-12/brands.json"),
    ...load("14496-14/brands.json"),
    ...load("14496-15/brands.json"),
  ].map((b) => b.fourcc),
);
const HANDLERS = new Set([
  ...load("14496-12/handlers.json").map((h) => h.fourcc),
  ...Object.keys(EXTRA_HANDLERS),
]);

/** Les spécifications d'un code (plusieurs : une classe par variante). */
export const specsOf = (fourcc: string): readonly ISpec[] =>
  BOXES.filter((b) => b.fourcc === fourcc);

/** Les classes d'un texte de syntaxe : nom → corps entre accolades. */
function classes(syntax: string): Map<string, string> {
  const out = new Map<string, string>();
  const text = syntax
    // Deux commentaires de la syntaxe ont un sens : des boîtes suivent, ou
    // un contenu propre au type.
    .replace(/\/\/[^\n]*boxes may follow[^\n]*/giu, "Box ();")
    .replace(/\/\/[^\n]*remaining data[^\n]*/giu, "remaining_data;")
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/\/\/[^\n]*/gu, "");
  const head = /class\s+(\w+)/gu;
  for (let m = head.exec(text); m !== null; m = head.exec(text)) {
    const open = text.indexOf("{", m.index);
    if (open < 0) break;
    let depth = 0;
    let end = open;
    for (; end < text.length; end++) {
      if (text[end] === "{") depth++;
      else if (text[end] === "}" && --depth === 0) break;
    }
    out.set(m.at(1) ?? "", text.slice(open + 1, end));
    head.lastIndex = end;
  }
  return out;
}

/**
 * Le corps de la classe d'un code : celle dont l'en-tête le nomme
 * (`extends Box('sdp ')`) — un texte en porte souvent plusieurs —, sinon la
 * première.
 */
function classFor(syntax: string | null, fourcc: string): string | undefined {
  const all = classes(syntax ?? "");
  const text = (syntax ?? "").replace(/\/\/[^\n]*/gu, "");
  for (const [name, body] of all) {
    const head = new RegExp(`class\\s+${name}\\b[^{]*`, "u").exec(text)?.[0];
    if (head?.includes(`'${fourcc}'`) === true) return body;
  }
  return [...all.values()][0];
}

/** Les filiations de classes : `class A(...) extends B`. */
const PARENT = new Map<string, string>([
  // Les classes de base des entrées d'échantillon (14496-12 §8.5.2, absentes du JSON).
  ["AudioSampleEntry", "SampleEntry"],
  ["AudioSampleEntryV1", "AudioSampleEntry"],
  ["VisualSampleEntry", "SampleEntry"],
  ["MetaDataSampleEntry", "SampleEntry"],
  ["PlainTextSampleEntry", "SampleEntry"],
  ["SubtitleSampleEntry", "SampleEntry"],
]);
for (const spec of [...BOXES, ...GROUPS]) {
  const extend = /class\s+(\w+)\s*(?:\([^)]*\))?\s*extends\s+(\w+)/gu;
  for (const m of (spec.syntax ?? "").matchAll(extend)) {
    const child = m.at(1) ?? "";
    if (!PARENT.has(child)) PARENT.set(child, m.at(2) ?? "");
  }
}

/** La lignée d'une entrée d'échantillon : ses classes, de la plus précise à `SampleEntry`. */
function lineage(fourcc: string): string[] {
  const out: string[] = [];
  for (const spec of specsOf(fourcc))
    for (
      let c: string | undefined = spec.type;
      c !== undefined;
      c = PARENT.get(c)
    )
      if (!out.includes(c)) out.push(c);
  return out;
}

/** La syntaxe de base d'une famille d'entrées, prise dans le JSON. */
function baseClass(name: string): string {
  for (const spec of load("14496-12/codecs.json")) {
    const body = classes(spec.syntax ?? "").get(name);
    if (body !== undefined) return body;
  }
  // `VisualSampleEntry` n'est écrite qu'en `class VisualSampleEntry('resv')` : la même.
  const resv = specsOf("resv").find((s) => s.type === "RestrictedSampleEntry");
  return classes(resv?.syntax ?? "").get("VisualSampleEntry") ?? "";
}
const AUDIO = baseClass("AudioSampleEntry");
const AUDIO_V1 = baseClass("AudioSampleEntryV1");
const VISUAL = baseClass("VisualSampleEntry");

// ——— Le petit interprète de la syntaxe (SDL d'ISO/IEC 14496-1 §8) ———

type Node =
  | { readonly kind: "stmt"; readonly text: string }
  | {
      readonly kind: "if";
      readonly cond: string;
      readonly yes: Node[];
      readonly no: Node[];
    }
  | { readonly kind: "for"; readonly head: string; readonly body: Node[] }
  | {
      readonly kind: "block";
      readonly body: Node[];
      readonly repeat: string | null;
    };

/** Découpe le corps d'une classe en instructions, `if`, `for` et blocs. */
function parse(body: string): Node[] {
  let at = 0;
  const space = (): void => {
    while (at < body.length && /\s/u.test(body[at] ?? "")) at++;
  };
  const paren = (): string => {
    space();
    let depth = 0;
    const start = at;
    for (; at < body.length; at++) {
      if (body[at] === "(") depth++;
      else if (body[at] === ")" && --depth === 0) break;
    }
    at++;
    return body.slice(start + 1, at - 1);
  };
  const one = (): Node[] => {
    space();
    if (body[at] === "{") {
      at++;
      const inner = list();
      at++;
      const rest = /^\s*\[\s*([^\]]+?)\s*\]/u.exec(body.slice(at));
      if (rest !== null) at += rest[0].length;
      return rest === null
        ? inner
        : [{ kind: "block", body: inner, repeat: rest.at(1) ?? null }];
    }
    const word = /^(if|for)\b/u.exec(body.slice(at));
    if (word !== null) {
      at += word[0].length;
      const head = paren();
      const then = one();
      if (word[1] === "for") return [{ kind: "for", head, body: then }];
      space();
      let other: Node[] = [];
      if (/^else\b/u.test(body.slice(at))) {
        at += 4;
        other = one();
      }
      return [{ kind: "if", cond: head, yes: then, no: other }];
    }
    let end = at;
    const open = (): boolean => body.slice(at, end).trim().endsWith("=");
    for (; end < body.length; end++) {
      const c = body[end] ?? "";
      // Une valeur `=` peut passer à la ligne : `matrix =\n { … }`.
      if (c === ";" || c === "}" || (c === "\n" && !open())) break;
      if (c === "{") {
        // `= { … }` : la valeur d'un champ, pas un bloc.
        if (!body.slice(at, end).includes("=")) break;
        end = body.indexOf("}", end);
        if (end < 0) end = body.length;
      }
    }
    const text = body.slice(at, end).trim();
    at = body[end] === ";" || body[end] === "\n" ? end + 1 : end;
    return text === "" ? [] : [{ kind: "stmt", text }];
  };
  const list = (): Node[] => {
    const out: Node[] = [];
    for (;;) {
      space();
      if (at >= body.length || body[at] === "}") return out;
      out.push(...one());
    }
  };
  return list();
}

/** Un champ que la classe ne définit pas (`sample_count` de `sdtp` vient de `stsz`). */
class Unknown extends Error {
  constructor(readonly identifier: string) {
    super(`identifiant inconnu : ${identifier}`);
  }
}

/** Évalue une expression de la syntaxe : nombres, `'abcd'`, champs, opérateurs. */
function evaluate(expr: string, vars: ReadonlyMap<string, number>): number {
  const tokens =
    expr.match(
      /0x[0-9a-f]+|\d+|'[^']{4}'|\w+|==|!=|<=|>=|&&|\|\||[-+*/<>&|!()]/giu,
    ) ?? [];
  let i = 0;
  /** Sous un `&&`/`||` déjà décidé : un champ que la branche n'a pas lu vaut 0. */
  let dead = 0;
  const peek = (): string => tokens[i] ?? "";
  const primary = (): number => {
    const t = tokens[i++] ?? "";
    if (t === "(") {
      const v = binary(0);
      i++;
      return v;
    }
    if (t === "!") return primary() === 0 ? 1 : 0;
    if (t === "-") return -primary();
    if (/^0x/iu.test(t)) return parseInt(t, 16);
    if (/^\d+$/u.test(t)) return Number(t);
    if (t.startsWith("'")) {
      let n = 0;
      for (let k = 1; k < 5; k++) n = n * 256 + t.charCodeAt(k);
      return n;
    }
    if ((t === "floor" || t === "ceil") && peek() === "(") {
      i++;
      const v = binary(0);
      i++;
      return t === "floor" ? Math.floor(v) : Math.ceil(v);
    }
    const v = vars.get(t);
    if (v !== undefined) return v;
    if (dead > 0) return 0;
    throw new Unknown(t);
  };
  const LEVELS: readonly (readonly string[])[] = [
    ["||"],
    ["&&"],
    ["|"],
    ["&"],
    ["==", "!="],
    ["<", "<=", ">", ">="],
    ["+", "-"],
    ["*", "/"],
  ];
  const apply = (op: string, a: number, b: number): number => {
    switch (op) {
      case "||":
        return a !== 0 || b !== 0 ? 1 : 0;
      case "&&":
        return a !== 0 && b !== 0 ? 1 : 0;
      case "|":
        return a | b;
      case "&":
        return a & b;
      case "==":
        return a === b ? 1 : 0;
      case "!=":
        return a !== b ? 1 : 0;
      case "<":
        return a < b ? 1 : 0;
      case "<=":
        return a <= b ? 1 : 0;
      case ">":
        return a > b ? 1 : 0;
      case ">=":
        return a >= b ? 1 : 0;
      case "+":
        return a + b;
      case "-":
        return a - b;
      case "*":
        return a * b;
      default:
        return Math.floor(a / b);
    }
  };
  const binary = (level: number): number => {
    if (level >= LEVELS.length) return primary();
    let left = binary(level + 1);
    while (LEVELS[level]?.includes(peek())) {
      const op = tokens[i++] ?? "";
      const decided =
        (op === "&&" && left === 0) || (op === "||" && left !== 0);
      if (decided) dead++;
      const right = binary(level + 1);
      if (decided) dead--;
      left = apply(op, left, right);
    }
    return left;
  };
  return binary(0);
}

/** L'état d'une classe en cours d'interprétation sur le corps d'une boîte. */
class Run {
  bit = 0;
  /** Les indices de boucle : `x[i]` lit UN élément. */
  readonly loops = new Set<string>();
  /** Où l'interprétation s'arrête : sur des boîtes filles, ou sur un contenu non décrit. */
  stop: "children" | "opaque" | null = null;
  readonly vars: Map<string, number>;

  constructor(
    readonly v: DataView,
    readonly from: number,
    readonly to: number,
    readonly problems: string[],
    vars: ReadonlyMap<string, number>,
    readonly optional: readonly {
      readonly name: string;
      readonly value: number;
    }[],
  ) {
    this.vars = new Map(vars);
  }

  /** L'interprétation continue (aucune boîte fille, aucun contenu opaque atteint). */
  running(): boolean {
    return this.stop === null;
  }

  /** Lit `width` bits ; `null` au-delà de la boîte. */
  read(width: number): number | null {
    if (this.from * 8 + this.bit + width > this.to * 8) return null;
    let value = 0;
    for (let k = 0; k < width; k++) {
      const p = this.from * 8 + this.bit + k;
      value = value * 2 + ((this.v.getUint8(p >> 3) >> (7 - (p & 7))) & 1);
    }
    this.bit += width;
    return value;
  }

  get at(): number {
    return this.from + Math.ceil(this.bit / 8);
  }

  exec(nodes: readonly Node[]): void {
    for (const node of nodes) {
      if (this.stop !== null) return;
      if (node.kind === "stmt") this.statement(node.text);
      else if (node.kind === "if")
        this.exec(evaluate(node.cond, this.vars) !== 0 ? node.yes : node.no);
      else if (node.kind === "block") {
        const n = node.repeat === null ? 1 : evaluate(node.repeat, this.vars);
        for (let k = 0; k < n && this.running(); k++) this.exec(node.body);
      } else {
        const [init = "", cond = ""] = node.head.split(";");
        const index =
          init
            .split("=")[0]
            ?.trim()
            .replace(/^int\s+/u, "") ?? "";
        const start = evaluate(init.split("=")[1] ?? "0", this.vars);
        const m = /(<=|<)\s*(.+)$/u.exec(cond);
        let n: number;
        try {
          const bound = evaluate(m?.[2] ?? "0", this.vars);
          n = bound - start + (m?.[1] === "<=" ? 1 : 0);
        } catch (error) {
          // Borne tenue par une autre boîte : jusqu'à la fin de celle-ci.
          if (!(error instanceof Unknown)) throw error;
          n = Infinity;
        }
        this.loops.add(index);
        for (let k = 0; k < n && this.running(); k++) {
          if (n === Infinity && this.at >= this.to) break;
          this.vars.set(index, start + k);
          this.exec(node.body);
        }
      }
    }
  }

  statement(line: string): void {
    let text = line;
    if (/^int\s+\w+$/u.test(text)) return;
    const string = /^(utf8string|boxstring|utf8list)\s+(\w+)/u.exec(text);
    if (string !== null) {
      // `boxstring` : jusqu'à la fin de la boîte ; les autres : terminées par un zéro.
      let end = this.at;
      if (string[1] === "boxstring") end = this.to - 1;
      else while (end < this.to && this.v.getUint8(end) !== 0) end++;
      if (end >= this.to)
        this.problems.push(`${string[2]} : chaîne sans zéro final`);
      this.bit = (Math.min(end + 1, this.to) - this.from) * 8;
      return;
    }
    // `char x[]` : un octet par caractère, jusqu'à la fin de la boîte.
    text = text.replace(/^char\b/u, "unsigned int(8)");
    const field =
      /^(?:(const|template)\s+)?(?:(unsigned|signed)\s+)?(int|bit|uint)\s*\(/u.exec(
        text,
      );
    if (field === null) {
      // `Box ()`, `TextConfigBox ()`, `CleanApertureBox clap`, `ChannelLayout()` :
      // des boîtes filles suivent. Un enregistrement (`…Record`), un profil
      // ICC : un contenu que le JSON ne décrit pas.
      const name = /^([A-Z]\w*)/u.exec(text)?.[1] ?? "";
      if (name === "SampleGroupDescriptionEntry") this.stop = this.group();
      else if (name === "" || name.endsWith("Record") || name.includes("_"))
        this.stop = "opaque";
      else this.stop = "children";
      return;
    }
    // La largeur : une expression entre parenthèses (éventuellement imbriquées).
    let depth = 0;
    let p = field[0].length - 1;
    const open = p;
    for (; p < text.length; p++) {
      if (text[p] === "(") depth++;
      else if (text[p] === ")" && --depth === 0) break;
    }
    const width = evaluate(text.slice(open + 1, p), this.vars);
    const rest = text.slice(p + 1).trim();
    const m =
      /^(?:\[\s*([^\]]*?)\s*\])?\s*(\w+)\s*(?:\[\s*([^\]]*?)\s*\])?\s*(?:=\s*([\s\S]+))?$/u.exec(
        rest,
      );
    if (m === null) {
      this.problems.push(`instruction non interprétée : ${text}`);
      this.stop = "opaque";
      return;
    }
    // Groupes facultatifs : `at` les rend `undefined` quand ils manquent.
    const before = m.at(1);
    const name = m.at(2) ?? "";
    const after = m.at(3);
    const value = m.at(4);
    // Champ facultatif selon les drapeaux (`tfhd`, `trun`) : `xxx-present`.
    const gate = this.optional.find((f) => {
      const derived = f.name.replace(/-present$/u, "").replaceAll("-", "_");
      return derived === name || derived === `${name}s`;
    });
    if (
      gate !== undefined &&
      ((this.vars.get("flags") ?? 0) & gate.value) === 0
    )
      return;
    if (after === "") {
      // `data[]` : jusqu'à la fin de la boîte.
      this.bit = (this.to - this.from) * 8;
      return;
    }
    // `int(8)[3] x`, `int(8) x[count]` : un tableau ; `x[i]` dans une boucle : un élément.
    const count =
      before ??
      (after !== undefined && !this.loops.has(after) ? after : undefined);
    let n: number;
    try {
      n = count === undefined ? 1 : evaluate(count, this.vars);
    } catch (error) {
      if (!(error instanceof Unknown)) throw error;
      n = Infinity;
    }
    if (n === Infinity) {
      // Taille tenue par une autre boîte : jusqu'à la fin de celle-ci.
      this.bit = (this.to - this.from) * 8;
      return;
    }
    const expected =
      field[1] === "const" && value !== undefined && /^\d+$/u.test(value.trim())
        ? Number(value.trim())
        : null;
    for (let k = 0; k < n; k++) {
      const got = this.read(width);
      if (got === null) {
        this.problems.push(`${name} : au-delà de la boîte`);
        this.stop = "opaque";
        return;
      }
      if (expected !== null && got !== expected)
        this.problems.push(`${name} = ${got}, la syntaxe fixe ${expected}`);
      if (field[2] === "signed" && got >= 2 ** (width - 1))
        this.vars.set(name, got - 2 ** width);
      else this.vars.set(name, got);
    }
  }

  /** `SampleGroupDescriptionEntry (grouping_type)` : la classe du groupe, si le JSON la donne. */
  group(): "opaque" | null {
    const type = this.vars.get("grouping_type") ?? 0;
    const fourcc = String.fromCharCode(
      (type >>> 24) & 255,
      (type >>> 16) & 255,
      (type >>> 8) & 255,
      type & 255,
    );
    const spec = GROUPS.find((g) => g.fourcc === fourcc && g.syntax !== null);
    const body = [...classes(spec?.syntax ?? "").values()].at(0);
    if (body === undefined) return "opaque";
    this.exec(parse(body));
    return null;
  }
}

const fourccAt = (v: DataView, at: number): string =>
  String.fromCharCode(
    v.getUint8(at),
    v.getUint8(at + 1),
    v.getUint8(at + 2),
    v.getUint8(at + 3),
  );

const FULL = new Set(["FullBox", "DataEntryBaseBox"]);

/** Le contexte d'une boîte : son chemin, la lignée de son parent, ce qu'il sait. */
interface IContext {
  readonly path: string;
  readonly parent: string;
  readonly parentClasses: readonly string[];
  /** `stsd` : sa version ; entrée audio : son nombre de canaux. */
  readonly vars: ReadonlyMap<string, number>;
}

/** Les boîtes de `[from, to)` : chacune vérifiée, et ses filles. */
function walk(
  v: DataView,
  from: number,
  to: number,
  context: IContext,
  out: string[],
): string[] {
  const types: string[] = [];
  for (let at = from; at < to;) {
    if (at + 8 > to) {
      out.push(`${context.path} : ${to - at} octets après la dernière boîte`);
      break;
    }
    let size = v.getUint32(at);
    let header = 8;
    if (size === 1) {
      size = v.getUint32(at + 8) * 2 ** 32 + v.getUint32(at + 12);
      header = 16;
    } else if (size === 0) size = to - at;
    const type = fourccAt(v, at + 4);
    if (type === "uuid") header += 16;
    const path = `${context.path}/${type}`;
    if (size < header || at + size > to) {
      out.push(`${path} : taille ${size} hors du parent`);
      break;
    }
    types.push(type);
    box(v, at + header, at + size, type, { ...context, path }, out);
    at += size;
  }
  return types;
}

/** Une boîte : son code, son conteneur, sa version, ses drapeaux, ses champs, ses filles. */
function box(
  v: DataView,
  body: number,
  end: number,
  type: string,
  context: IContext,
  out: string[],
): void {
  const { path, parent, parentClasses } = context;
  const specs = specsOf(type);
  if (specs.length === 0) {
    out.push(`${path} : code inconnu (ni la norme, ni une spec de codec)`);
    return;
  }
  const fitting = specs.filter((s) =>
    s.containers.some(
      (c) => c === "*" || c === parent || parentClasses.includes(c),
    ),
  );
  if (fitting.length === 0)
    out.push(
      `${path} : conteneur ${parent} non permis (${specs.flatMap((s) => s.containers).join(", ")})`,
    );
  // Toute boîte d'un `stsd` est une entrée d'échantillon (14496-12 §8.5.2).
  const entry = parent === "stsd";
  const full = !entry && specs.some((s) => FULL.has(s.type));
  let start = body;
  const vars = new Map<string, number>();
  if (full) {
    if (end - body < 4) {
      out.push(`${path} : boîte complète sans version ni drapeaux`);
      return;
    }
    const version = v.getUint8(body);
    const flags = v.getUint32(body) & 0xffffff;
    vars.set("version", version);
    vars.set("flags", flags);
    start = body + 4;
    const versions =
      VERSIONS.get(type) ?? specs.find((s) => s.versions !== null)?.versions;
    if (versions && versions.length > 0 && !versions.includes(version))
      out.push(`${path} : version ${version} hors de ${versions.join(", ")}`);
    const spec = specs.find((s) => s.syntax !== null) ?? specs.at(0);
    const fixed =
      /FullBox\s*\(\s*'[^']*'\s*,[^,]*,\s*(?:\w+\s*=\s*)?(\d+)\s*\)/iu.exec(
        spec?.syntax ?? "",
      );
    const declared = specs
      .flatMap((s) => s.flags)
      .reduce((m, f) => m | f.value, 0);
    if (fixed !== null && flags !== Number(fixed[1]))
      out.push(
        `${path} : drapeaux 0x${flags.toString(16)}, la syntaxe fixe ${fixed[1]}`,
      );
    else if (declared !== 0 && (flags & ~declared) !== 0)
      out.push(
        `${path} : drapeaux 0x${flags.toString(16)} hors de ceux déclarés`,
      );
  }
  const problems: string[] = [];
  const childContext = (
    classesOf: readonly string[],
    more: ReadonlyMap<string, number>,
  ): IContext => ({
    path,
    parent: type,
    parentClasses: classesOf,
    vars: more,
  });
  if (entry) {
    sampleEntry(v, body, end, type, context, out);
    return;
  }
  if (type === "ftyp" || type === "styp") {
    for (let p = body; p + 4 <= end; p += p === body ? 8 : 4) {
      const brand = fourccAt(v, p);
      if (!BRANDS.has(brand) && !(brand in EXTRA_BRANDS))
        out.push(`${path} : marque inconnue ${brand}`);
    }
    return;
  }
  if (type in NO_SYNTAX) return;
  if (
    type === "hdlr" &&
    end - start >= 8 &&
    !HANDLERS.has(fourccAt(v, start + 4))
  )
    out.push(`${path} : gestionnaire inconnu ${fourccAt(v, start + 4)}`);
  // `url `/`urn ` à drapeau `same-file-media` : sans chaîne (14496-12 §8.7.2.3
  // [NV] ; tous les fichiers de conformité l'écrivent ainsi).
  if (
    (type === "url " || type === "urn ") &&
    ((vars.get("flags") ?? 0) & 1) === 1
  ) {
    if (end !== start)
      out.push(`${path} : chaîne présente malgré same-file-media`);
    return;
  }
  const spec =
    fitting.find((s) => s.syntax !== null && classes(s.syntax).size > 0) ??
    specs.find((s) => s.syntax !== null && classes(s.syntax).size > 0);
  const classBody = classFor(spec?.syntax ?? null, type);
  if (classBody === undefined) return;
  const nodes = parse(classBody);
  // Une classe sans champ, de type `Box` : un pur conteneur.
  if (nodes.length === 0 && !full) {
    walk(v, body, end, childContext([type], context.vars), out);
    return;
  }
  const run = new Run(
    v,
    start,
    end,
    problems,
    new Map([...context.vars, ...vars]),
    spec?.flags ?? [],
  );
  try {
    run.exec(nodes);
  } catch (error) {
    problems.push(String(error));
    run.stop = "opaque";
  }
  for (const p of problems) out.push(`${path} : ${p}`);
  if (run.stop === "children")
    walk(v, run.at, end, childContext([type], run.vars), out);
  else if (run.stop === null && run.at !== end)
    out.push(
      `${path} : ${run.at - start} octets décrits, ${end - start} présents`,
    );
}

/** Une entrée d'échantillon : l'en-tête de `SampleEntry`, la classe de sa famille, ses boîtes. */
function sampleEntry(
  v: DataView,
  body: number,
  end: number,
  type: string,
  context: IContext,
  out: string[],
): void {
  const { path } = context;
  // `SampleEntry` (14496-12 §8.5.2.2, absente du JSON [NV]) : 6 octets réservés nuls, data_reference_index.
  for (let p = body; p < body + 6; p++)
    if (v.getUint8(p) !== 0) out.push(`${path} : SampleEntry.reserved non nul`);
  if (v.getUint16(body + 6) === 0) out.push(`${path} : data_reference_index 0`);
  if (type === "tx3g") {
    tx3gEntry(v, body + 8, end, path, out);
    return;
  }
  const family = lineage(type);
  const stsdVersion = context.vars.get("version") ?? 0;
  const v1 = family.includes("AudioSampleEntry") && stsdVersion === 1;
  const text = family.includes("AudioSampleEntry")
    ? v1
      ? AUDIO_V1
      : AUDIO
    : family.includes("VisualSampleEntry")
      ? VISUAL
      : (classFor(
          specsOf(type).find((s) => s.syntax !== null)?.syntax ?? null,
          type,
        ) ?? "");
  const problems: string[] = [];
  const run = new Run(v, body + 8, end, problems, new Map(), []);
  try {
    run.exec(parse(text));
  } catch (error) {
    problems.push(String(error));
  }
  if (v1 && run.vars.get("entry_version") !== 1)
    problems.push("entry_version ≠ 1 dans un stsd de version 1");
  for (const p of problems) out.push(`${path} : ${p}`);
  // Après les champs, des boîtes, quelle que soit la classe (14496-12
  // §8.5.2 [NV]) : ce qui n'en est pas se voit dans leurs tailles.
  const classesOf = v1 ? ["AudioSampleEntryV1", ...family] : family;
  const children = walk(
    v,
    run.at,
    end,
    {
      path,
      parent: type,
      parentClasses: classesOf,
      vars: new Map([
        ...context.vars,
        ["layout_channel_count", run.vars.get("channelcount") ?? 0],
      ]),
    },
    out,
  );
  // `AudioSampleEntryV1` : `SamplingRateBox()` en tête des boîtes de la classe.
  if (v1 && children.includes("srat") && children[0] !== "srat")
    out.push(
      `${path} : srat après ${children[0] ?? ""} (AudioSampleEntryV1 le met en tête)`,
    );
}

/**
 * `TextSampleEntry('tx3g')` (3GPP TS 26.245 §5.16, hors des JSON de MPEG),
 * champ par champ après l'en-tête de `SampleEntry` : `displayFlags` (bits
 * hors de ceux que nomme §5.16), justifications (0, 1 ou −1), fond, boîte
 * par défaut (`BoxRecord`, top ≤ bottom et left ≤ right), style par défaut
 * (`StyleRecord`, §5.15 : startChar = endChar = 0 « in a sample
 * description »), puis la table des polices (« A font table shall
 * follow ») : `ftab` en tête des boîtes, ses enregistrements remplissant
 * exactement sa taille, et la police du style par défaut dedans.
 */
function tx3gEntry(
  v: DataView,
  at: number,
  end: number,
  path: string,
  out: string[],
): void {
  if (end - at < 30) {
    out.push(`${path} : ${end - at} octets, TextSampleEntry en demande 30`);
    return;
  }
  // scroll In/Out, direction, karaoké continu, vertical, remplir la région.
  const flags = v.getUint32(at);
  if ((flags & ~(0x20 | 0x40 | 0x180 | 0x800 | 0x20000 | 0x40000)) !== 0)
    out.push(`${path} : displayFlags 0x${flags.toString(16)} hors de §5.16`);
  for (const j of [v.getInt8(at + 4), v.getInt8(at + 5)])
    if (![0, 1, -1].includes(j))
      out.push(`${path} : justification ${j} hors de 0, 1, −1`);
  const top = v.getInt16(at + 10);
  const left = v.getInt16(at + 12);
  const bottom = v.getInt16(at + 14);
  const right = v.getInt16(at + 16);
  if (bottom < top || right < left)
    out.push(`${path} : default-text-box inversée`);
  if (v.getUint16(at + 18) !== 0 || v.getUint16(at + 20) !== 0)
    out.push(`${path} : StyleRecord startChar/endChar non nuls (§5.16)`);
  const font = v.getUint16(at + 22);
  const p = at + 30;
  if (p + 8 > end || fourccAt(v, p + 4) !== "ftab") {
    out.push(`${path} : pas de ftab après les champs (§5.16)`);
    return;
  }
  const size = v.getUint32(p);
  const count = v.getUint16(p + 8);
  const ids: number[] = [];
  let q = p + 10;
  for (let k = 0; k < count && q + 3 <= p + size; k++) {
    ids.push(v.getUint16(q));
    q += 3 + v.getUint8(q + 2);
  }
  if (q !== p + size || ids.length !== count)
    out.push(`${path}/ftab : ${q - p} octets décrits, ${size} présents`);
  if (!ids.includes(font))
    out.push(`${path} : police ${font} du style par défaut absente de ftab`);
  // Après `ftab`, d'autres boîtes (`disp`, §5.16) : leurs tailles se vérifient.
  walk(
    v,
    p + size,
    end,
    { path, parent: "tx3g", parentClasses: ["tx3g"], vars: new Map() },
    out,
  );
}

/**
 * Les écarts d'un fichier ISO BMFF à la syntaxe officielle ; vide = aucun
 * écart que le JSON permette de voir.
 */
export function auditIso(bytes: Uint8Array): string[] {
  const out: string[] = [];
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  walk(
    v,
    0,
    bytes.length,
    {
      path: "",
      parent: "file",
      parentClasses: ["file"],
      // `chnl` : les valeurs de `stream_structure` (14496-12 §12.2.4 [NV]).
      vars: new Map([
        ["channelStructured", 1],
        ["objectStructured", 2],
      ]),
    },
    out,
  );
  return out;
}
