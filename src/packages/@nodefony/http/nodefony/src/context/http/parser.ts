import HttpRequest from "./Request";
import Http2Request from "../http2/Request";
import QS from "qs";
import { escapeRegExp } from "nodefony";
import type {
  Parser as XmlParser,
  ParserOptions as XmlParserOptions,
} from "xml2js";
import HttpError from "../../errors/httpError";

/** Constructeur du parseur de `xml2js`, chargé à la demande. */
type XmlParserCtor = typeof XmlParser;

/**
 * Import de `xml2js` PARTAGÉ, lancé au premier corps XML reçu : une
 * application qui ne reçoit jamais de XML ne le charge pas (~19 ms de
 * démarrage, +7 Mo de RSS par process, mesurés sur une app `complete`).
 * La promesse — pas le module — est mémorisée : deux requêtes XML arrivées
 * pendant le premier chargement attendent le MÊME import.
 */
let xmlParserLoading: Promise<XmlParserCtor> | null = null;

const loadXmlParser = (): Promise<XmlParserCtor> => {
  xmlParserLoading ??= import("xml2js").then((xml2js) => xml2js.Parser);
  return xmlParserLoading;
};

class Parser {
  request: HttpRequest | Http2Request;
  chunks: Buffer[];
  // Compteur de taille du corps (anti DoS RAM). `write` accumulait les chunks
  // SANS borne → un POST JSON/urlencoded/XML/brut de N Go bufferisait N Go en
  // RAM avant parse. On borne au `maxBodySize` (config http) : au dépassement on
  // libère les chunks, on coupe la lecture du socket et on rejette `parse()` en
  // 413. (Le multipart a son propre budget busboy — exclu de ce compteur.)
  private received: number = 0;
  private aborted: boolean = false;
  // Cause de l'interruption (413 dépassement, 408 délai de réception), lue par
  // `ended()` quand elle précède l'attente.
  private failure: HttpError | null = null;
  // Rejecter de la promesse `ended()` quand l'interruption survient PENDANT
  // l'attente (les chunks arrivent après l'appel à `parse()`). `null` hors attente.
  private onFailure: ((err: HttpError) => void) | null = null;
  constructor(request: HttpRequest | Http2Request) {
    this.request = request;
    this.chunks = [];
    // Pas de `throw` dans le handler 'data' : un throw dans un callback
    // EventEmitter ne remonte PAS à l'appelant (→ uncaughtException). `write`
    // signale l'overflow par un drapeau, consommé par `ended()` / `parse()`.
    this.request.request.on("data", (data: Buffer) => {
      this.write(data);
    });
  }

  write(buffer: Buffer): Buffer {
    if (this.aborted) {
      // Déjà au-dessus du seuil : on jette (RAM bornée) en attendant la coupure.
      return buffer;
    }
    const max = this.request.maxBodySize;
    this.received += buffer.length;
    if (max > 0 && this.received > max) {
      this.fail(
        new HttpError(
          `Request body exceeds maxBodySize (${max} bytes)`,
          413,
          this.request.context,
        ),
      );
      return buffer;
    }
    this.chunks.push(buffer);
    return buffer;
  }

  /**
   * Interrompt la réception du corps : `parse()` rejette avec `error`, que
   * l'interruption survienne avant ou pendant l'attente de la fin du flux.
   *
   * La RAM déjà bufferisée est libérée et la lecture du flux suspendue ; la
   * réponse d'erreur peut encore partir. Sans effet si le corps est déjà
   * entièrement reçu, ou déjà interrompu.
   *
   * @param error - la cause rendue au client (413 dépassement, 408 délai)
   * @returns vrai si la réception a été interrompue
   */
  fail(error: HttpError): boolean {
    const req = this.request.request as {
      readableEnded?: boolean;
      complete?: boolean;
      pause?: () => void;
    };
    if (this.aborted || req.readableEnded === true || req.complete === true) {
      return false;
    }
    this.aborted = true;
    // Libère immédiatement la RAM déjà bufferisée — c'est LA fuite qu'on tue.
    this.chunks.length = 0;
    this.failure = error;
    // Coupe la lecture du flux (la réponse d'erreur pourra encore partir ; Node
    // fermera la connexion après la réponse puisque le corps n'est pas drainé).
    req.pause?.();
    if (this.onFailure) {
      this.onFailure(error);
    }
    return true;
  }

  /**
   * Résout quand le flux requête est **entièrement reçu** (`end`). No-op si déjà
   * terminé (corps vide / déjà drainé) → pas de hang d'un `once("end")` tardif.
   * Indispensable avant de concaténer les chunks pour un corps à décoder
   * (JSON…) : sinon on lit un buffer encore incomplet. (formidable drainait via
   * son `await form.parse()` ; ses remplaçants doivent drainer explicitement.)
   * Rejette avec la cause de {@link Parser.fail} (413 dépassement de
   * `maxBodySize`, 408 délai de réception), avant ou pendant l'attente.
   */
  protected ended(): Promise<void> {
    // Interruption déjà survenue avant l'attente (chunks arrivés avant `parse()`).
    if (this.failure) {
      return Promise.reject(this.failure);
    }
    const req = this.request.request as {
      readableEnded?: boolean;
      complete?: boolean;
      once(ev: string, cb: (...args: unknown[]) => void): unknown;
      removeListener(ev: string, cb: (...args: unknown[]) => void): unknown;
    };
    return new Promise((resolve, reject) => {
      if (req.readableEnded || req.complete) {
        return resolve();
      }
      // Listeners JUMEAUX (end/error) + rejecter d'interruption : `once` n'auto-
      // détache QUE celui qui fire → on retire les autres à la main (règle perf,
      // sinon 1 listener fantôme/requête jusqu'au GC).
      const cleanup = () => {
        req.removeListener("end", onEnd);
        req.removeListener("error", onError);
        this.onFailure = null;
      };
      const onEnd = () => {
        cleanup();
        resolve();
      };
      const onError = (e: unknown) => {
        cleanup();
        reject(e instanceof Error ? e : new Error(String(e)));
      };
      // Interruption survenant PENDANT l'attente → rejette avec sa cause.
      this.onFailure = (err: HttpError) => {
        cleanup();
        reject(err);
      };
      req.once("end", onEnd);
      req.once("error", onError);
    });
  }

  async parse() {
    // DRAIN OBLIGATOIRE avant de concaténer : attendre `end` garantit que TOUS
    // les chunks sont arrivés (le listener `on("data")` du constructeur les
    // accumule). Sans ça, `Buffer.concat(this.chunks)` lisait un corps partiel/
    // vide (les Parser Qs/Xml/brut étaient invoqués sans attendre la fin du flux)
    // → `body` vide pour urlencoded/xml. (ParserJson drainait déjà ; le
    // drain est désormais mutualisé ici pour tous les parsers.)
    await this.ended();
    this.request.data = Buffer.concat(this.chunks);
    // Corps reçu : signale la fin de réception (comme ParserQs/Xml/Json). Gate
    // le démarrage synchrone de session (Controller.startSession) — sans ça, un
    // corps passant par le Parser brut (ex: DELETE sans Content-Type) laissait
    // requestEnded=false → session en auto-start différé → getSession() null.
    this.request.context.requestEnded = true;
    return this;
  }
}

/**
 * Corps d'un type que le framework ne décode pas : livré TEL QU'IL EST REÇU,
 * jamais remplacé par un objet vide qui mentirait.
 *
 * - `text/*` → une chaîne, décodée au `charset` du `Content-Type` (UTF-8 par
 *   défaut) — comme une trame texte RFC 6455 ;
 * - tout autre type, et un corps sans `Content-Type` (RFC 9110 §8.3 : supposé
 *   `application/octet-stream`) → les OCTETS : le `Buffer` déjà assemblé dans
 *   `request.data`, sans copie — donc un `Uint8Array`, le type d'octets que
 *   la socket livrera aussi (#618). Un même schéma passe par les deux portes.
 *
 * Un corps VIDE laisse `body` tel quel : une requête sans charge ne change pas.
 */
class ParserRaw extends Parser {
  override async parse() {
    await super.parse();
    const data = this.request.data;
    if (data.length > 0) {
      this.request.body = this.request.contentType?.startsWith("text/")
        ? data.toString(this.request.charset)
        : data;
    }
    return this;
  }
}

class ParserQs extends Parser {
  parserOptions: QS.IParseOptions;
  charset: BufferEncoding = "utf8";
  constructor(request: HttpRequest | Http2Request) {
    super(request);
    this.parserOptions = this.request.queryStringOptions ?? {};
    // Honore le charset détecté sur la requête (Content-Type charset=…) au lieu
    // d'un "utf8" hardcodé — sinon le corps latin1/etc. était mal décodé.
    this.charset = this.request.charset;
  }

  override async parse() {
    await super.parse();
    this.request.body = QS.parse(
      this.request.data.toString(this.charset),
      this.parserOptions,
    );
    this.request.context.requestEnded = true;
    return this;
  }
}

class ParserXml extends Parser {
  charset: BufferEncoding = "utf8";
  private readonly settingsXml: XmlParserOptions | undefined;
  constructor(
    request: HttpRequest | Http2Request,
    settingsXml?: XmlParserOptions,
  ) {
    super(request);
    this.settingsXml = settingsXml;
    // Honore le charset de la requête (cf ParserQs) plutôt qu'un "utf8" figé.
    this.charset = this.request.charset;
  }

  override async parse(): Promise<this> {
    await super.parse();
    // Un parseur par requête : celui de xml2js garde un état de lecture. Seul
    // le PREMIER corps XML du process attend l'import ; les suivants
    // reçoivent la promesse déjà résolue.
    const xmlParser = new (await loadXmlParser())(this.settingsXml);
    return new Promise<this>((resolve, reject) => {
      xmlParser.parseString(
        this.request.data.toString(this.charset),
        (err, result) => {
          if (err) {
            return reject(err);
          }
          // Arbre XML rendu par xml2js (objet racine).
          this.request.body = result as Record<string, unknown>;
          this.request.context.requestEnded = true;
          return resolve(this);
        },
      );
    });
  }
}

/**
 * Vrai pour un objet ou un tableau JSON — ce que `body` peut porter.
 * Un tableau passe : `@Body()` le rend tel quel (envoi en lot).
 */
function isJsonContainer(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Parse un corps `application/json` (ou `*+json`) en objet → `body`
 * (source lue par le décorateur `@Body`). Reprend le rôle de l'ancien plugin
 * `json` de formidable, supprimé avec le passage à busboy (multipart seul).
 * Lenient : un corps JSON malformé est ignoré (pas de throw — `parse()` est
 * invoqué non-awaité par `initialize`, un rejet serait non géré) ; le brut
 * reste disponible dans `request.data`.
 */
class ParserJson extends Parser {
  charset: BufferEncoding = "utf8";
  constructor(request: HttpRequest | Http2Request) {
    super(request);
    // Honore le charset de la requête (cf ParserQs/ParserXml).
    this.charset = this.request.charset;
  }

  override async parse() {
    await super.parse(); // base draine (ended()) puis concatène avant de parser
    const text = this.request.data.toString(this.charset).trim();
    if (text) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (isJsonContainer(parsed)) {
          this.request.body = parsed;
        }
        /* scalaire ou `null` : ignoré comme un JSON malformé — `body`
           reste un objet (brut conservé dans request.data) */
      } catch {
        /* JSON malformé : ignoré (brut conservé dans request.data) */
      }
    }
    this.request.context.requestEnded = true;
    return this;
  }
}

// const acceptParser = function (
//   acc: string
// ): { type: RegExp; subtype: RegExp }[] {
//   if (!acc) {
//     return [
//       {
//         type: new RegExp(".*"),
//         subtype: new RegExp(".*"),
//       },
//     ];
//   }
//   const obj = {};
//   try {
//     const types = acc.split(",");
//     for (let i = 0; i < types.length; i++) {
//       const type = types[i].split(";");
//       const mine = type.shift();
//       if (!mine) {
//         throw new Error(`acceptParser error mine `);
//       }
//       const dec = mine.split("/");
//       const ele1 = dec.shift();
//       const ele2 = dec.shift();
//       obj[mine] = {
//         type: new RegExp(ele1 === "*" ? ".*" : ele1),
//         subtype: new RegExp(ele2 === "*" ? ".*" : ele2),
//       };
//       for (let j = 0; j < type.length; j++) {
//         const params = type[j].split("=");
//         const name = params.shift();
//         obj[mine][name] = params.shift();
//       }
//     }
//     // sort
//     const tab = [];
//     const qvalue = [];
//     for (const ele in obj) {
//       const line = obj[ele];
//       if (line.q) {
//         qvalue.push(obj[ele]);
//       } else {
//         tab.push(obj[ele]);
//       }
//     }
//     if (qvalue.length) {
//       return tab.concat(
//         qvalue.sort((a, b) => {
//           if (a.q > b.q) {
//             return -1;
//           }
//           if (a.q < b.q) {
//             return 1;
//           }
//           return 0;
//         })
//       );
//     }
//     return tab;
//   } catch (e) {
//     throw e;
//   }
// };

/** Media-range « accepte tout » (wildcard type + sous-type) — repli sûr, jamais throw. */
/**
 * Une entrée d'en-tête `Accept` analysée : le type et le sous-type compilés en
 * expressions régulières, plus les paramètres bruts du segment (`q`, `charset`,
 * `level`…). L'index est ouvert parce que le client choisit ces noms — mais ses
 * valeurs, elles, sont connues : une regex pour le type, un nombre pour `q`, une
 * chaîne pour le reste.
 */
type AcceptEntry = {
  type: RegExp;
  subtype: RegExp;
  q?: number | undefined;
  [key: string]: RegExp | number | string | undefined;
};

const ACCEPT_ANY: AcceptEntry[] = [{ type: /.*/, subtype: /.*/ }];

/**
 * Construit le matcher d'un composant de media-range `Accept` (`type` ou `subtype`).
 * Le wildcard `*` devient `.*` ; **tout autre token est ÉCHAPPÉ puis ancré** avant
 * `new RegExp` — jamais passé brut.
 *
 * ⚠️ Sécurité : le `Accept` est un en-tête CLIENT arbitraire. Le passer brut à
 * `new RegExp` (ancien code) faisait **throw** sur un métacaractère non balancé —
 * ex. un token à `*` en tête (`*x`) → `SyntaxError: Nothing to repeat` — throw NON
 * rattrapé remontant dans le constructeur de la requête = **crash / DoS trivial via
 * un simple en-tête**. L'échappement rend `new RegExp` infaillible ; l'ancrage
 * corrige aussi la négociation (match du token ENTIER, pas d'une sous-chaîne).
 */
const acceptMatcher = (token: string | undefined): RegExp =>
  !token || token === "*" ? /.*/ : new RegExp(`^${escapeRegExp(token)}$`);

/** Qualité `q` d'une entrée `Accept` : sa valeur si c'est un nombre fini, 1 sinon. */
const qualityOf = (entry: AcceptEntry): number =>
  typeof entry.q === "number" && Number.isFinite(entry.q) ? entry.q : 1;

const acceptParser = function (acc?: string): AcceptEntry[] {
  if (!acc) {
    // Singleton (lecture seule chez tous les consommateurs) — pas d'array +
    // 2 regex neufs par requête sans en-tête Accept.
    return ACCEPT_ANY;
  }
  const arr = [];
  try {
    const types = acc.split(",");
    for (const segment of types) {
      const type = segment.split(";");
      const mine = type.shift();
      if (!mine) {
        continue; // segment vide (ex. « , ,text/html ») → ignoré, jamais throw.
      }
      const dec = mine.trim().split("/");
      const ele1 = dec.shift();
      const ele2 = dec.shift();
      const obj: AcceptEntry = {
        type: acceptMatcher(ele1),
        subtype: acceptMatcher(ele2),
      };
      for (const param of type) {
        const params = param.split("=");
        const name = params.shift();
        const value = params.shift();
        obj[name as string] =
          name === "q" ? parseFloat(value as string) : value;
      }
      arr.push(obj);
    }
    if (arr.length === 0) {
      return ACCEPT_ANY;
    }
    // Tri par qualité décroissante. `q=0` veut dire « non acceptable »
    // (RFC 9110 §12.4.2) : il reste 0 et passe en dernier — `q || 1` le
    // relevait au rang maximal. Un `q` absent ou illisible (NaN) vaut 1 : un
    // NaN dans le comparateur rendrait un ordre indéfini.
    return arr.sort((a, b) => qualityOf(b) - qualityOf(a));
  } catch {
    // Un `Accept` malformé ne doit JAMAIS faire échouer une requête (Zero Trust
    // sur l'entrée client) → repli « accepte tout » plutôt que de propager.
    return ACCEPT_ANY;
  }
};

export { Parser, ParserRaw, ParserXml, ParserQs, ParserJson, acceptParser };
