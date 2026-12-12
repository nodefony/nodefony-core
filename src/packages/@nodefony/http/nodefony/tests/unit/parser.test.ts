/// <reference types="node" />
import { expect } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createRequire } from "node:module";
import {
  Parser,
  ParserJson,
  ParserQs,
  ParserRaw,
  ParserXml,
  acceptParser,
} from "../../src/context/http/parser.js";
import type HttpRequest from "../../src/context/http/Request.js";
import HttpError from "../../src/errors/httpError.js";

// Stub minimal d'une HttpRequest : le flux `request.request` est un EventEmitter
// (le Parser y attache .on("data")), + les champs lus par les parsers concrets.
function makeReq(): { req: HttpRequest; stream: EventEmitter } {
  const stream = new EventEmitter();
  // Les tests livrent le corps en synchrone (stream.emit("data", …)) AVANT
  // d'appeler parse(). `Parser.parse()` attend désormais la fin du flux via
  // `ended()` → on marque le stub « déjà terminé » pour que `ended()` résolve
  // immédiatement sur les chunks accumulés (sinon parse() attendrait un "end"
  // jamais émis). Reflète une requête entièrement reçue.
  (stream as unknown as { readableEnded: boolean }).readableEnded = true;
  const req = {
    request: stream,
    data: Buffer.alloc(0),
    query: {},
    body: {},
    queryStringOptions: {},
    charset: "utf8",
    context: { requestEnded: false },
  } as unknown as HttpRequest;
  return { req, stream };
}

// Négociation de contenu — parsing du header `Accept` (RFC 9110 §12.5.1).
// acceptParser(str) → tableau d'entrées { type: RegExp, subtype: RegExp, q?, … }
// trié par qualité `q` décroissante. Fonction pure (string → tableau).
describe("acceptParser — négociation de contenu (Accept header)", () => {
  it("sans argument → wildcard par défaut */*", () => {
    const r = acceptParser();
    expect(r).to.have.length(1);
    expect(r[0]!.type.test("text")).to.equal(true);
    expect(r[0]!.subtype.test("html")).to.equal(true);
  });

  it("sans argument → SINGLETON (0 alloc/req, lot D) : même référence à chaque appel", () => {
    // wrk et bien des clients n'envoient pas d'Accept → ce chemin est le hot
    // path du banc. Le singleton est en lecture seule chez tous les
    // consommateurs (accepts() ne fait que .test()).
    expect(acceptParser()).to.equal(acceptParser());
    // Le repli « accepte tout » (Accept dont AUCUN segment n'est exploitable,
    // ex. virgules nues) rend la MÊME instance.
    expect(acceptParser(",")).to.equal(acceptParser());
  });

  it("type/subtype concret → regex correspondantes", () => {
    const r = acceptParser("text/html");
    expect(r[0]!.type.test("text")).to.equal(true);
    expect(r[0]!.subtype.test("html")).to.equal(true);
    expect(r[0]!.type.test("image")).to.equal(false);
  });

  it("'*/*' → wildcards qui matchent tout", () => {
    const r = acceptParser("*/*");
    expect(r[0]!.type.test("anything")).to.equal(true);
    expect(r[0]!.subtype.test("anything")).to.equal(true);
  });

  it("type wildcardé 'image/*'", () => {
    const r = acceptParser("image/*");
    expect(r[0]!.type.test("image")).to.equal(true);
    expect(r[0]!.subtype.test("png")).to.equal(true);
  });

  it("liste multiple → un objet par type", () => {
    const r = acceptParser("text/html,application/json");
    expect(r).to.have.length(2);
  });

  it("trie par q décroissant (qualité)", () => {
    const r = acceptParser("text/html;q=0.3,application/json;q=0.9");
    expect(r[0]!.subtype.test("json")).to.equal(true);
    expect(r[1]!.subtype.test("html")).to.equal(true);
    expect(r[0]!.q).to.equal(0.9);
  });

  it("q par défaut = 1 quand absent (passe avant un q explicite < 1)", () => {
    const r = acceptParser("text/html,application/json;q=0.5");
    expect(r[0]!.subtype.test("html")).to.equal(true);
  });

  // RFC 9110 §12.4.2 : `q=0` signifie « non acceptable ». Le tri faisait
  // `a.q || 1`, qui relevait ce 0 au rang de la qualité MAXIMALE : le type
  // refusé passait en tête, devant ce que le client préférait.
  it("q=0 (non acceptable) trie EN DERNIER, jamais relevé à 1", () => {
    const r = acceptParser("text/html;q=0,application/json");
    expect(r[0]!.subtype.test("json")).to.equal(true);
    expect(r[1]!.subtype.test("html")).to.equal(true);
    expect(r[1]!.q).to.equal(0);
  });

  // Un `q` illisible (`parseFloat` → NaN) vaut 1, comme un `q` absent : un NaN
  // dans le comparateur rendrait un ordre indéfini.
  it("q malformé (`q=abc`) → traité comme absent (1), ordre stable", () => {
    const r = acceptParser("application/json;q=0.5,text/html;q=abc");
    expect(r[0]!.subtype.test("html")).to.equal(true);
    expect(r[1]!.subtype.test("json")).to.equal(true);
  });

  it("parse les paramètres additionnels (charset)", () => {
    const r = acceptParser("text/html;charset=utf-8");
    expect(r[0]!.charset).to.equal("utf-8");
  });

  // Un `Accept` est un en-tête CLIENT arbitraire : le parseur ne doit JAMAIS
  // throw (sinon crash de la construction de la requête = DoS trivial). Il replie
  // sur « accepte tout » (`*/*`) au lieu de propager.
  it("media-range vide (`;q=1`) → repli accepte-tout, JAMAIS throw", () => {
    let r!: ReturnType<typeof acceptParser>;
    expect(() => (r = acceptParser(";q=1"))).to.not.throw();
    expect(r).to.have.lengthOf(1);
    expect(r[0]!.type.test("anything")).to.equal(true);
    expect(r[0]!.subtype.test("whatever")).to.equal(true);
  });

  // Régression : un token avec un métacaractère regex NON balancé (`*` en tête,
  // parenthèse, crochet…) faisait `new RegExp(token)` → SyntaxError NON rattrapé
  // → crash de `new HttpRequest`. Le token est désormais ÉCHAPPÉ (match littéral).
  it("token à métacaractère regex (`*x`, `a(`, `[`) → 0 throw (échappé)", () => {
    for (const bad of [
      "*x/y",
      "a(/b",
      "[/]",
      "*/*x",
      "text/ht(ml",
      "+/*",
      "a{2}/b",
    ]) {
      let r!: ReturnType<typeof acceptParser>;
      expect(() => (r = acceptParser(bad)), bad).to.not.throw();
      expect(r.length, bad).to.be.greaterThan(0);
    }
  });

  it("token échappé = match LITTÉRAL ancré, pas une regex", () => {
    // `*x` n'est PAS le wildcard `*` → matche littéralement la chaîne "*x",
    // et RIEN d'autre (ancré) : pas d'interprétation regex.
    const r = acceptParser("*x/plain");
    expect(r[0]!.type.test("*x")).to.equal(true);
    expect(r[0]!.type.test("x")).to.equal(false); // pas `*` = « zéro ou plus »
    expect(r[0]!.type.test("y*xz")).to.equal(false); // ancré ^…$
  });

  it("wildcard `*` (type ET sous-type) reste `.*`", () => {
    const any = acceptParser("*/*");
    expect(any[0]!.type.test("application")).to.equal(true);
    expect(any[0]!.subtype.test("json")).to.equal(true);
    const img = acceptParser("image/*");
    expect(img[0]!.type.test("image")).to.equal(true);
    expect(img[0]!.type.test("text")).to.equal(false); // `image` ancré ≠ substring
    expect(img[0]!.subtype.test("png")).to.equal(true);
  });
});

describe("Parser — accumulation des chunks de corps", () => {
  it("concatène les chunks 'data' dans request.data", async () => {
    const { req, stream } = makeReq();
    const p = new Parser(req);
    stream.emit("data", Buffer.from("hel"));
    stream.emit("data", Buffer.from("lo"));
    await p.parse();
    expect(req.data.toString()).to.equal("hello");
  });
});

// Régression — `ended()` attache des listeners JUMEAUX once("end")+once("error").
// Bug : `once` n'auto-détache QUE celui qui fire → l'autre fuyait (1 listener
// fantôme par requête à corps). Le fix retire explicitement le jumeau.
describe("Parser.ended() — cleanup des listeners jumeaux end/error", () => {
  // Flux RÉEL non terminé (`readableEnded`/`complete` faux) → ended() attache
  // les jumeaux et attend ; `fail()` peut le suspendre (`pause`).
  function makePendingReq(): { req: HttpRequest; stream: EventEmitter } {
    const stream = new PassThrough();
    const req = {
      request: stream,
      data: Buffer.alloc(0),
      query: {},
      body: {},
      queryStringOptions: {},
      charset: "utf8",
      context: { requestEnded: false },
    } as unknown as HttpRequest;
    return { req, stream };
  }

  it("'end' résout parse() ET détache le listener 'error' jumeau", async () => {
    const { req, stream } = makePendingReq();
    const p = new Parser(req);
    const done = p.parse();
    expect(stream.listenerCount("end")).to.equal(1);
    expect(stream.listenerCount("error")).to.equal(1);
    stream.emit("data", Buffer.from("x"));
    stream.emit("end");
    await done;
    expect(stream.listenerCount("end")).to.equal(0);
    expect(stream.listenerCount("error")).to.equal(0); // jumeau retiré (fix)
  });

  it("'error' rejette parse() ET détache le listener 'end' jumeau", async () => {
    const { req, stream } = makePendingReq();
    const p = new Parser(req);
    const done = p.parse();
    expect(stream.listenerCount("end")).to.equal(1);
    expect(stream.listenerCount("error")).to.equal(1);
    const boom = new Error("stream boom");
    let threw = false;
    stream.emit("error", boom);
    try {
      await done;
    } catch (e) {
      threw = (e as Error).message === "stream boom";
    }
    expect(threw).to.equal(true);
    expect(stream.listenerCount("end")).to.equal(0); // jumeau retiré (fix)
    expect(stream.listenerCount("error")).to.equal(0);
  });

  // #765 — le délai de réception HTTP/2 interrompt la lecture par `fail()`,
  // le chemin du dépassement de taille (413).
  it("fail() PENDANT l'attente rejette parse() avec sa cause ET détache les jumeaux", async () => {
    const { req, stream } = makePendingReq();
    const p = new Parser(req);
    const done = p.parse();
    stream.emit("data", Buffer.from("x"));
    const timeout = new HttpError("Request Timeout", 408);
    expect(p.fail(timeout)).to.equal(true);
    let caught: unknown = null;
    try {
      await done;
    } catch (e) {
      caught = e;
    }
    expect(caught).to.equal(timeout);
    expect(stream.listenerCount("end")).to.equal(0);
    expect(stream.listenerCount("error")).to.equal(0);
    // RAM déjà bufferisée libérée ; une seconde interruption ne fait rien.
    expect(p.chunks).to.have.length(0);
    expect(p.fail(new HttpError("again", 408))).to.equal(false);
  });

  it("fail() AVANT l'attente : parse() rejette aussitôt avec la cause", async () => {
    const { req } = makePendingReq();
    const p = new Parser(req);
    const timeout = new HttpError("Request Timeout", 408);
    expect(p.fail(timeout)).to.equal(true);
    let caught: unknown = null;
    try {
      await p.parse();
    } catch (e) {
      caught = e;
    }
    expect(caught).to.equal(timeout);
  });

  it("fail() sur un corps DÉJÀ reçu ne fait rien", () => {
    const { req, stream } = makePendingReq();
    (stream as EventEmitter & { complete?: boolean }).complete = true;
    const p = new Parser(req);
    expect(p.fail(new HttpError("Request Timeout", 408))).to.equal(false);
  });
});

describe("ParserRaw — corps d'un type non décodé : livré tel qu'il est reçu", () => {
  it("octet-stream : les OCTETS, le Buffer assemblé lui-même (sans copie)", async () => {
    const { req, stream } = makeReq();
    req.contentType = "application/octet-stream";
    const p = new ParserRaw(req);
    stream.emit("data", Buffer.from([0, 255, 7]));
    await p.parse();
    expect(req.body).to.be.instanceOf(Uint8Array);
    expect(req.body).to.equal(req.data);
    expect([...req.data]).to.deep.equal([0, 255, 7]);
  });

  it("sans Content-Type : des octets aussi (RFC 9110 §8.3 → octet-stream)", async () => {
    const { req, stream } = makeReq();
    req.contentType = null;
    const p = new ParserRaw(req);
    stream.emit("data", Buffer.from("brut"));
    await p.parse();
    expect(req.body).to.be.instanceOf(Uint8Array);
  });

  it("text/* : une chaîne, décodée au charset déclaré", async () => {
    const { req, stream } = makeReq();
    req.contentType = "text/plain";
    req.charset = "latin1";
    const p = new ParserRaw(req);
    stream.emit("data", Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    await p.parse();
    expect(req.body).to.equal("café");
  });

  it("corps VIDE : body inchangé (une requête sans charge ne change pas)", async () => {
    const { req } = makeReq();
    req.contentType = "application/octet-stream";
    const before = req.body;
    await new ParserRaw(req).parse();
    expect(req.body).to.equal(before);
  });
});

describe("ParserQs — corps application/x-www-form-urlencoded", () => {
  it("parse le corps urlencoded dans body, sans toucher à query (paramètres d'URL)", async () => {
    const { req, stream } = makeReq();
    const url = { a: "url" };
    req.query = url;
    const p = new ParserQs(req);
    stream.emit("data", Buffer.from("a=1&b=2"));
    await p.parse();
    expect(req.body).to.deep.equal({ a: "1", b: "2" });
    // Même objet, même contenu : le corps n'écrase ni n'enrichit l'URL.
    expect(req.query).to.equal(url);
    expect(req.query).to.deep.equal({ a: "url" });
    expect(req.context.requestEnded).to.equal(true);
  });

  it("supporte les structures imbriquées (qs)", async () => {
    const { req, stream } = makeReq();
    const p = new ParserQs(req);
    stream.emit("data", Buffer.from("user[name]=bob&user[age]=3"));
    await p.parse();
    expect(req.body).to.deep.equal({
      user: { name: "bob", age: "3" },
    });
  });

  it("hérite du charset de la requête (honoré, pas figé utf8)", () => {
    const { req } = makeReq();
    (req as unknown as { charset: string }).charset = "latin1";
    const p = new ParserQs(req);
    expect(p.charset).to.equal("latin1");
  });

  it("décode le corps selon le charset (latin1)", async () => {
    const { req, stream } = makeReq();
    (req as unknown as { charset: string }).charset = "latin1";
    const p = new ParserQs(req);
    // "name=" + 0xE9 (é en latin1) — en utf8 ce serait un caractère de remplacement.
    stream.emit("data", Buffer.from([0x6e, 0x61, 0x6d, 0x65, 0x3d, 0xe9]));
    await p.parse();
    expect((req.body as { name?: string }).name).to.equal("é");
  });
});

describe("ParserXml — corps application/xml", () => {
  it("parse le XML dans body", async () => {
    const { req, stream } = makeReq();
    const p = new ParserXml(req);
    stream.emit("data", Buffer.from("<root><a>1</a></root>"));
    await p.parse();
    expect(req.body).to.have.property("root");
    expect(req.context.requestEnded).to.equal(true);
  });

  it("rejette un XML malformé", async () => {
    const { req, stream } = makeReq();
    const p = new ParserXml(req);
    stream.emit("data", Buffer.from("<root><a>1</root>"));
    let threw = false;
    try {
      await p.parse();
    } catch {
      threw = true;
    }
    expect(threw).to.equal(true);
  });

  it("hérite du charset de la requête (honoré, pas figé utf8)", () => {
    const { req } = makeReq();
    (req as unknown as { charset: string }).charset = "latin1";
    const p = new ParserXml(req);
    expect(p.charset).to.equal("latin1");
  });

  it("deux corps XML simultanés partagent le chargement de xml2js, chacun son arbre", async () => {
    const a = makeReq();
    const b = makeReq();
    // Le parseur écoute le flux dès sa construction : il précède le corps.
    const pa = new ParserXml(a.req);
    const pb = new ParserXml(b.req);
    a.stream.emit("data", Buffer.from("<a><v>1</v></a>"));
    b.stream.emit("data", Buffer.from("<b><v>2</v></b>"));
    await Promise.all([pa.parse(), pb.parse()]);
    expect(a.req.body).to.deep.equal({ a: { v: ["1"] } });
    expect(b.req.body).to.deep.equal({ b: { v: ["2"] } });
  });

  it("un corps XML reçu charge xml2js (le chargement paresseux a bien lieu)", async () => {
    const { req, stream } = makeReq();
    const p = new ParserXml(req);
    stream.emit("data", Buffer.from("<root/>"));
    await p.parse();
    const require = createRequire(import.meta.url);
    expect(require.resolve("xml2js") in require.cache).to.equal(true);
  });
});

// Frontière réseau (#572) : `JSON.parse` rend n'importe quelle valeur, alors que
// `body` est lu comme un objet (`this.body.nom`). Un corps `null` ou
// scalaire y laissait `null`/`42` → TypeError → 500 dans le contrôleur.
describe("ParserJson — corps application/json", () => {
  async function parseJson(
    body: string,
    query: Record<string, unknown> = {},
  ): Promise<HttpRequest> {
    const { req, stream } = makeReq();
    req.query = query;
    const p = new ParserJson(req);
    stream.emit("data", Buffer.from(body));
    await p.parse();
    return req;
  }

  it("parse un objet dans body, sans toucher à query (paramètres d'URL)", async () => {
    const req = await parseJson('{"a":1}', { a: "url" });
    expect(req.body).to.deep.equal({ a: 1 });
    expect(req.query).to.deep.equal({ a: "url" });
    expect(req.context.requestEnded).to.equal(true);
  });

  it("garde un tableau tel quel (envoi en lot lu par @Body), jamais étalé dans query", async () => {
    const req = await parseJson("[1,2]");
    expect(req.body).to.deep.equal([1, 2]);
    expect(req.query).to.deep.equal({});
  });

  for (const body of ["null", "42", '"texte"', "true"]) {
    it(`ignore un corps ${body} : request.body reste un objet`, async () => {
      const req = await parseJson(body);
      expect(req.body).to.deep.equal({});
      expect(req.query).to.deep.equal({});
      expect(req.data.toString()).to.equal(body);
      expect(req.context.requestEnded).to.equal(true);
    });
  }
});
