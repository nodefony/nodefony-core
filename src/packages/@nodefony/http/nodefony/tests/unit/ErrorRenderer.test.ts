/// <reference types="node" />
import { expect } from "vitest";
import { Nodefony, SchemaValidationError } from "nodefony";
import DefaultErrorRenderer, {
  schemaMismatchOf,
  toValidationFields,
} from "../../service/error-renderer.js";
import HttpError from "../../src/errors/httpError.js";

// Minimal context shape — DefaultErrorRenderer.renderHttp only touches
// context.metaData. We don't need a real HttpContext here.
function fakeHttpContext(): { metaData: Record<string, unknown> } {
  return {
    metaData: {
      nodefony: {
        requestId: "test-req-id",
        scheme: "https",
      },
      result: null,
    },
  };
}

function fakeWsContext(opts: { rejected: boolean }): { rejected: boolean } {
  return { rejected: opts.rejected };
}

describe("DefaultErrorRenderer — unit tests (P1.5)", () => {
  const renderer = new DefaultErrorRenderer();

  describe("renderHttp", () => {
    it("preserves error code as status when valid", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(
        new HttpError("Forbidden", 403),
        ctx as never,
      );
      expect(r.status).to.equal(403);
      expect(r.message).to.equal("Forbidden");
    });

    it("normalises code=200 to 500 (legacy quirk)", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(new HttpError("oops", 200), ctx as never);
      expect(r.status).to.equal(500);
    });

    it("defaults to 500 when no code", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(new Error("plain error"), ctx as never);
      expect(r.status).to.equal(500);
    });

    it("body is the context.metaData (mutated with error/code/message)", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(
        new HttpError("Not Found", 404),
        ctx as never,
      );
      expect(r.body).to.equal(ctx.metaData);
      const m = ctx.metaData as {
        code: number;
        message: string;
        error: unknown;
        nodefony: unknown;
      };
      expect(m.code).to.equal(404);
      expect(m.message).to.equal("Not Found");
      expect(m.error).to.be.an("object");
      // legacy contract: requestId stays under nodefony.*
      expect(m.nodefony).to.have.property("requestId", "test-req-id");
    });

    it("wraps native Error into HttpError-like shape with error.toJSON()", () => {
      const ctx = fakeHttpContext();
      renderer.renderHttp(new TypeError("native"), ctx as never);
      const m = ctx.metaData as { error: { message?: string } };
      expect(m.error.message).to.include("native");
    });
  });

  describe("renderWebsocket", () => {
    it("clamps HTTP-style code in connected phase to 1011", () => {
      const ctx = fakeWsContext({ rejected: false });
      const r = renderer.renderWebsocket(
        new HttpError("server fail", 500),
        ctx as never,
      );
      expect(r.code).to.equal(1011);
    });

    it("keeps valid WS code in connected phase", () => {
      const ctx = fakeWsContext({ rejected: false });
      const r = renderer.renderWebsocket(
        new HttpError("policy", 1008),
        ctx as never,
      );
      expect(r.code).to.equal(1008);
    });

    // Régression J3b : un refus d'AUTH au handshake (401/403) DOIT fermer en
    // 1008 (Policy Violation) → le NodefonySocket n'essaie PAS de reconnecter.
    // Le clamp brut `< 1000 → 1011` (corrigé) écrasait 401 en 1011 (Internal
    // Error) → reconnexion en boucle → Studio bloquée au chargement anonyme.
    it("auth refusal 401 in connected phase → 1008 (Policy Violation, no reconnect)", () => {
      const ctx = fakeWsContext({ rejected: false });
      const r = renderer.renderWebsocket(
        new HttpError("Authentication required", 401),
        ctx as never,
      );
      expect(r.code).to.equal(1008);
    });

    it("forbidden 403 in connected phase → 1008", () => {
      const ctx = fakeWsContext({ rejected: false });
      const r = renderer.renderWebsocket(
        new HttpError("forbidden", 403),
        ctx as never,
      );
      expect(r.code).to.equal(1008);
    });

    it("not found 404 in connected phase → 4004 (privé app, pas 1011)", () => {
      const ctx = fakeWsContext({ rejected: false });
      const r = renderer.renderWebsocket(
        new HttpError("not found", 404),
        ctx as never,
      );
      expect(r.code).to.equal(4004);
    });

    it("clamps code > 599 to 500 in reject phase", () => {
      const ctx = fakeWsContext({ rejected: true });
      const r = renderer.renderWebsocket(
        new HttpError("weird", 9999),
        ctx as never,
      );
      expect(r.code).to.equal(500);
    });

    it("reason carries the error message", () => {
      const ctx = fakeWsContext({ rejected: false });
      const r = renderer.renderWebsocket(
        new HttpError("custom reason", 1002),
        ctx as never,
      );
      expect(r.reason).to.equal("custom reason");
    });
  });

  // Une donnée refusée par un schéma n'est pas une requête malformée : le corps a été
  // parsé, c'est son CONTENU qui viole le contrat → 422 (RFC 9110 §15.5.21), et le
  // client doit savoir QUEL champ corriger.
  describe("erreur de validation (Zod) → 422", () => {
    /**
     * Erreur telle que la produit zod. Reconstituée à la main (et non `z.parse()`) :
     * la reconnaissance est STRUCTURELLE côté renderer — une app peut embarquer sa
     * propre copie de zod, et un `instanceof` échouerait alors en silence.
     */
    function zodError(
      issues: { path: string[]; message: string; code: string }[],
    ): Error {
      const e = new Error("validation") as Error & { issues: unknown };
      e.name = "ZodError";
      e.issues = issues;
      return e;
    }

    it("rend 422 (pas 400, pas 500)", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(
        zodError([
          {
            path: ["title"],
            message: "String must contain at least 3",
            code: "too_small",
          },
        ]),
        ctx as never,
      );
      expect(r.status).to.equal(422);
    });

    it("nomme les champs fautifs dans le corps", () => {
      const ctx = fakeHttpContext();
      renderer.renderHttp(
        zodError([
          { path: ["title"], message: "trop court", code: "too_small" },
          {
            path: ["author", "email"],
            message: "email invalide",
            code: "invalid_string",
          },
        ]),
        ctx as never,
      );
      const error = ctx.metaData.error as { fields?: unknown };
      expect(error.fields).to.deep.equal([
        { field: "title", message: "trop court", rule: "too_small" },
        {
          field: "author.email",
          message: "email invalide",
          rule: "invalid_string",
        },
      ]);
    });

    it("résume les champs dans le message", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(
        zodError([{ path: ["slug"], message: "déjà pris", code: "custom" }]),
        ctx as never,
      );
      expect(r.message).to.contain("slug: déjà pris");
    });

    it("l'erreur d'une route à schéma est reconnue comme une ZodError, avec la partie de chaque champ", () => {
      // Le chemin 422 du rendu (`toHttpError`) est celui de la ZodError
      // ci-dessus : seule la reconnaissance diffère, c'est elle qu'on prouve.
      const fields = toValidationFields(
        new SchemaValidationError([
          { message: "trop court", path: ["title"], in: "body" },
          { message: "entier attendu", path: ["limit"], in: "query" },
        ]),
      );
      expect(fields).to.deep.equal([
        { field: "title", message: "trop court", rule: undefined, in: "body" },
        {
          field: "limit",
          message: "entier attendu",
          rule: undefined,
          in: "query",
        },
      ]);
    });

    it("une erreur ordinaire reste 500 — la détection ne déborde pas", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(new Error("boom"), ctx as never);
      expect(r.status).to.equal(500);
    });

    it("un homonyme sans `issues` n'est PAS traité comme une validation", () => {
      const ctx = fakeHttpContext();
      const impostor = new Error("faux") as Error & { name: string };
      impostor.name = "ZodError"; // nom seul : pas de tableau d'anomalies
      const r = renderer.renderHttp(impostor, ctx as never);
      expect(r.status).to.equal(500);
    });

    it("sur WebSocket aussi : le 422 est mappé en code de fermeture (pas 1011)", () => {
      const ctx = fakeWsContext({ rejected: false });
      const r = renderer.renderWebsocket(
        zodError([
          { path: ["qty"], message: "doit être positif", code: "too_small" },
        ]),
        ctx as never,
      );
      // 4xx → 4004 côté WS (cf toWsCloseCode) : le client ne doit pas reconnecter
      // en boucle comme sur une erreur serveur (1011).
      expect(r.code).to.not.equal(1011);
      expect(r.reason).to.contain("qty");
    });
  });

  // Écrire deux fois la même valeur unique n'est pas une panne : c'est un refus
  // d'état, et le client peut agir dessus (proposer un autre identifiant). Rendu
  // en 500, il n'avait aucun moyen de faire la différence avec un serveur cassé.
  describe("identifiant mal formé → 404 dans le chemin, 400 ailleurs", () => {
    // SQLite et MySQL rangent la clé en texte : `GET /api/posts/abc` y rend
    // 404. PostgreSQL (`22P02`) et MongoDB (`CastError`) levaient — 500. Le
    // même appel doit rendre le même statut quel que soit le moteur (#466).
    function withUrl(url: string) {
      return { ...fakeHttpContext(), url };
    }
    function pgInvalid(type: string, value: string): Error {
      const inner = new Error(
        `invalid input syntax for type ${type}: "${value}"`,
      ) as Error & { code: string };
      Object.assign(inner, { code: "22P02" });
      const outer = new Error("Failed query: select …") as Error & {
        cause: unknown;
      };
      outer.name = "DrizzleQueryError";
      outer.cause = inner;
      return outer;
    }
    function castError(value: string): Error {
      const e = new Error(
        `Cast to ObjectId failed for value "${value}" (type string) at path "_id"`,
      ) as Error & { kind: string; value: string };
      e.name = "CastError";
      e.kind = "ObjectId";
      Object.assign(e, { value });
      return e;
    }

    it("PostgreSQL — uuid mal formé dans le CHEMIN → 404", () => {
      const r = renderer.renderHttp(
        pgInvalid("uuid", "abc"),
        withUrl("https://h/api/posts/abc") as never,
      );
      expect(r.status).to.equal(404);
    });

    it("PostgreSQL — entier mal formé dans le chemin → 404", () => {
      const r = renderer.renderHttp(
        pgInvalid("integer", "abc"),
        withUrl("https://h/api/posts/abc?include=author") as never,
      );
      expect(r.status).to.equal(404);
    });

    it("MongoDB — CastError dans le chemin → 404, segment ENCODÉ compris", () => {
      const r = renderer.renderHttp(
        castError("a b"),
        withUrl("https://h/api/posts/a%20b") as never,
      );
      expect(r.status).to.equal(404);
    });

    it("valeur venue d'un FILTRE (hors chemin) → 400", () => {
      for (const error of [pgInvalid("uuid", "abc"), castError("abc")]) {
        const r = renderer.renderHttp(
          error,
          withUrl("https://h/api/posts?author=abc") as never,
        );
        expect(r.status).to.equal(400);
      }
    });

    it("le message du pilote ne franchit pas la frontière (type de colonne)", () => {
      const r = renderer.renderHttp(
        pgInvalid("uuid", "abc"),
        withUrl("https://h/api/posts/abc") as never,
      );
      expect(r.message).to.not.contain("uuid");
      expect(r.message).to.not.contain("invalid input syntax");
    });

    it("22P02 sur un type NON identifiant (date, json) reste 500", () => {
      const r = renderer.renderHttp(
        pgInvalid("json", "abc"),
        withUrl("https://h/api/posts/abc") as never,
      );
      expect(r.status).to.equal(500);
    });

    /** Refus du kit de colonnes portable (`ColumnValueError` de `@nodefony/drizzle`), reconnu à sa FORME. */
    function kitRefusal(kind: string, value: string): Error {
      const e = new Error(
        `colKit "posts.id": "${value}" is not a UUID.`,
      ) as Error & {
        kind: string;
        value: string;
      };
      e.name = "ColumnValueError";
      e.kind = kind;
      Object.assign(e, { value });
      return e;
    }

    it("kit portable (SQLite, MySQL) — uuid refusé dans le chemin → 404, comme PostgreSQL", () => {
      const r = renderer.renderHttp(
        kitRefusal("uuid", "pas-un-uuid"),
        withUrl("https://h/api/posts/pas-un-uuid") as never,
      );
      expect(r.status).to.equal(404);
      expect(r.message).to.not.contain("colKit");
    });

    it("kit portable — uuid refusé dans un FILTRE → 400", () => {
      const r = renderer.renderHttp(
        kitRefusal("uuid", "abc"),
        withUrl("https://h/api/posts?author=abc") as never,
      );
      expect(r.status).to.equal(400);
    });

    it("kit portable — un décimal refusé n'est pas un identifiant : 500", () => {
      const r = renderer.renderHttp(
        kitRefusal("decimal", "abc"),
        withUrl("https://h/api/posts/abc") as never,
      );
      expect(r.status).to.equal(500);
    });

    it("CastError sur un autre type qu'un identifiant reste 500", () => {
      const e = castError("abc") as Error & { kind: string };
      e.kind = "Number";
      const r = renderer.renderHttp(
        e,
        withUrl("https://h/api/posts/abc") as never,
      );
      expect(r.status).to.equal(500);
    });

    it("sans URL (contexte inconnu) → 400, jamais un 404 deviné", () => {
      const r = renderer.renderHttp(
        pgInvalid("uuid", "abc"),
        fakeHttpContext() as never,
      );
      expect(r.status).to.equal(400);
    });
  });

  describe("violation de contrainte unique → 409", () => {
    /**
     * Erreur telle qu'un pilote la produit, ENVELOPPÉE comme le fait Drizzle.
     *
     * L'enveloppe n'est pas un détail de mise en scène : `DrizzleQueryError`
     * porte un `code` à `undefined` et range l'erreur réelle dans `cause`. Un
     * test qui poserait le code au premier niveau validerait un renderer
     * incapable de reconnaître le cas réel.
     */
    function driverError(code: string | number, wrapped = true): Error {
      const inner = new Error(
        "UNIQUE constraint failed: posts.slug",
      ) as Error & {
        code: unknown;
      };
      Object.assign(inner, { code });
      if (!wrapped) return inner;
      const outer = new Error("Failed query: insert into posts") as Error & {
        cause: unknown;
      };
      outer.name = "DrizzleQueryError";
      outer.cause = inner;
      return outer;
    }

    it("SQLite — doublon enveloppé par Drizzle → 409", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(
        driverError("SQLITE_CONSTRAINT_UNIQUE"),
        ctx as never,
      );
      expect(r.status).to.equal(409);
    });

    it("PostgreSQL — 23505 → 409", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(driverError("23505"), ctx as never);
      expect(r.status).to.equal(409);
    });

    it("MySQL — ER_DUP_ENTRY → 409", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(driverError("ER_DUP_ENTRY"), ctx as never);
      expect(r.status).to.equal(409);
    });

    it("MongoDB — E11000 (code numérique) → 409", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(driverError(11000), ctx as never);
      expect(r.status).to.equal(409);
    });

    it("erreur de pilote NUE (sans enveloppe) → 409 aussi", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(driverError("23505", false), ctx as never);
      expect(r.status).to.equal(409);
    });

    it("le message du pilote ne franchit PAS la frontière (ni table ni colonne)", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(
        driverError("SQLITE_CONSTRAINT_UNIQUE"),
        ctx as never,
      );
      expect(r.message).to.not.contain("posts");
      expect(r.message).to.not.contain("slug");
      expect(r.message.toLowerCase()).to.contain("conflict");
    });

    // Contrôle négatif : le générique couvre AUSSI NOT NULL, CHECK et les clés
    // étrangères. Le confondre avec l'unicité rendrait 409 sur une donnée qui
    // viole le schéma — le client corrigerait la mauvaise chose.
    it("SQLITE_CONSTRAINT générique n'est PAS un conflit d'unicité", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(
        driverError("SQLITE_CONSTRAINT"),
        ctx as never,
      );
      expect(r.status).to.equal(500);
    });

    it("une erreur ordinaire reste 500 — la détection ne déborde pas", () => {
      const ctx = fakeHttpContext();
      const r = renderer.renderHttp(driverError("ECONNREFUSED"), ctx as never);
      expect(r.status).to.equal(500);
    });

    // Suppression d'un parent encore référencé (MongoDB, #467) : l'ORM lève une
    // erreur de DONNÉES, reconnue ici par sa forme — http n'importe pas orm-core.
    function referencedError(): Error {
      const e = new Error(
        'Cannot delete "Author": still referenced by "Post.author"',
      ) as Error & { referencedBy: string; entity: string; field: string };
      e.name = "ReferencedEntityError";
      e.entity = "Author";
      e.referencedBy = "Post";
      e.field = "author";
      return e;
    }

    it("ReferencedEntityError → 409, en nommant l'entité qui référence", () => {
      const r = renderer.renderHttp(
        referencedError(),
        fakeHttpContext() as never,
      );
      expect(r.status).to.equal(409);
      expect(r.message).to.contain("Post");
    });

    it("ReferencedEntityError enveloppée (`cause`) → 409 aussi", () => {
      const wrapped = new Error("service", { cause: referencedError() });
      const r = renderer.renderHttp(wrapped, fakeHttpContext() as never);
      expect(r.status).to.equal(409);
    });

    it("le nom seul ne suffit pas : sans `referencedBy`, reste 500", () => {
      const e = new Error("x");
      e.name = "ReferencedEntityError";
      const r = renderer.renderHttp(e, fakeHttpContext() as never);
      expect(r.status).to.equal(500);
    });

    it("un `cause` cyclique ne fait pas boucler le rendu", () => {
      const ctx = fakeHttpContext();
      const a = new Error("a") as Error & { cause: unknown };
      const b = new Error("b") as Error & { cause: unknown };
      a.cause = b;
      b.cause = a;
      const r = renderer.renderHttp(a, ctx as never);
      expect(r.status).to.equal(500);
    });
  });

  // Un `code` d'erreur n'est pas un statut HTTP. `nodefonyError.parseMessage`
  // recopie celui de l'erreur source, et Node comme les pilotes en produisent
  // des textuels — qui partaient tels quels dans `setStatusCode()`.
  describe("un code non numérique ne devient jamais un statut", () => {
    it("une erreur Node (`ENOENT`) rend 500, pas la chaîne", () => {
      const ctx = fakeHttpContext();
      const e = new Error("no such file") as Error & { code: unknown };
      Object.assign(e, { code: "ENOENT" });
      const r = renderer.renderHttp(e, ctx as never);
      expect(r.status).to.equal(500);
      expect(ctx.metaData.code).to.equal(500);
    });

    it("un code hors plage HTTP retombe sur 500", () => {
      const ctx = fakeHttpContext();
      const e = new Error("bizarre") as Error & { code: unknown };
      Object.assign(e, { code: 9999 });
      const r = renderer.renderHttp(e, ctx as never);
      expect(r.status).to.equal(500);
    });

    it("sur WebSocket, un code textuel ferme en 1011 (panne), pas en NaN", () => {
      const ctx = fakeWsContext({ rejected: false });
      const e = new Error("socket") as Error & { code: unknown };
      Object.assign(e, { code: "ECONNRESET" });
      const r = renderer.renderWebsocket(e, ctx as never);
      expect(r.code).to.equal(1011);
    });
  });
});

/**
 * F189 — ce qui sort d'une panne, en production.
 *
 * Le renderer est le point de passage UNIQUE des deux transports : ce qu'on
 * scelle ici vaut pour la réponse HTTP et pour la trame de fermeture WS. En WS
 * l'enjeu est plus vif encore — le controller est instancié au handshake, donc
 * AVANT le firewall : une exception de son `initialize()` ferme la socket d'un
 * client anonyme.
 */
describe("DefaultErrorRenderer — ce qui fuit en production (F189)", () => {
  const renderer = new DefaultErrorRenderer();
  let previous: unknown;

  /** Erreur de validation à la forme d'un `ZodError` (reconnaissance structurelle). */
  const zodError = (
    issues: { path: string[]; message: string; code: string }[],
  ): Error => {
    const e = new Error("validation") as Error & { issues: unknown };
    e.name = "ZodError";
    e.issues = issues;
    return e;
  };

  /** Fait croire au singleton qu'un kernel tourne dans l'environnement demandé. */
  const pretendEnvironment = (environment: string): void => {
    (Nodefony as unknown as { setKernel(k: unknown): void }).setKernel({
      environment,
    });
  };

  beforeEach(() => {
    previous = (Nodefony as unknown as { getKernel(): unknown }).getKernel();
  });

  afterEach(() => {
    (Nodefony as unknown as { setKernel(k: unknown): void }).setKernel(
      previous,
    );
  });

  it("HTTP 500 : le message de l'exception ne franchit pas la frontière", () => {
    pretendEnvironment("production");
    const ctx = fakeHttpContext();
    const r = renderer.renderHttp(
      new Error("connect ECONNREFUSED 10.0.0.7:5432 — table users_secret"),
      ctx as never,
    );
    expect(r.status).to.equal(500);
    expect(r.message).to.equal("Internal Server Error");
    expect(JSON.stringify(r.body)).to.not.contain("users_secret");
    expect(JSON.stringify(r.body)).to.not.contain("10.0.0.7");
  });

  it("HTTP 500 : la stack ne franchit pas la frontière", () => {
    pretendEnvironment("production");
    const ctx = fakeHttpContext();
    renderer.renderHttp(new Error("boom"), ctx as never);
    const body = ctx.metaData as { error: Record<string, unknown> };
    expect(body.error).to.not.have.property("stack");
    expect(body.error).to.not.have.property("controller");
    expect(body.error).to.not.have.property("action");
  });

  it("HTTP 404 : la pile n'est jamais LUE en production — son formatage serait jeté", () => {
    // Lire `stack` déclenche le formatage de V8 (`prepareStackTrace`, plusieurs
    // µs). Le lire pour le supprimer ensuite, c'était payer ce formatage sur
    // chaque 404 — mesuré au profil comparé 404/200. L'accesseur compte les
    // lectures : la clé doit être écartée AVANT d'être lue.
    const reads = (environment: string): number => {
      pretendEnvironment(environment);
      const error = new HttpError("Not Found", 404);
      let count = 0;
      Object.defineProperty(error, "stack", {
        configurable: true,
        enumerable: false,
        get() {
          count++;
          return "HttpError: Not Found\n    at /srv/app/x.js:1:1";
        },
      });
      const ctx = fakeHttpContext();
      renderer.renderHttp(error, ctx as never);
      const body = ctx.metaData as { error: Record<string, unknown> };
      expect(body.error).to.have.property("message", "Not Found");
      if (environment === "production") {
        expect(body.error).to.not.have.property("stack");
      } else {
        expect(body.error).to.have.property("stack");
      }
      return count;
    };
    expect(reads("production")).to.equal(0);
    // Témoin : hors production la pile est servie, donc lue — l'accesseur
    // compte bien, le zéro ci-dessus n'est pas un instrument aveugle.
    expect(reads("development")).to.be.greaterThan(0);
  });

  it("HTTP 4xx : le message VOULU par le framework passe (403 n'est pas une fuite)", () => {
    pretendEnvironment("production");
    const ctx = fakeHttpContext();
    const r = renderer.renderHttp(
      new HttpError("Forbidden", 403),
      ctx as never,
    );
    expect(r.status).to.equal(403);
    expect(r.message).to.equal("Forbidden");
  });

  it("HTTP 404 et 403 : ni stack ni chemin du serveur (red-team #547, A1)", () => {
    // Vu en développement sur `/login;x` : la réponse d'un 404 portait la
    // stack, donc `/Users/<compte>/…`. En production, AUCUN statut ne la porte.
    pretendEnvironment("production");
    for (const status of [404, 403]) {
      const ctx = fakeHttpContext();
      renderer.renderHttp(new HttpError("refus", status), ctx as never);
      const body = JSON.stringify(ctx.metaData);
      expect(body, String(status)).to.not.contain('"stack"');
      expect(body, String(status)).to.not.contain(process.cwd());
      expect(body, String(status)).to.not.contain("file://");
    }
  });

  it("HTTP 422 : les champs fautifs restent lisibles (le client doit corriger)", () => {
    pretendEnvironment("production");
    const ctx = fakeHttpContext();
    const r = renderer.renderHttp(
      zodError([{ path: ["email"], message: "invalide", code: "invalid" }]),
      ctx as never,
    );
    expect(r.status).to.equal(422);
    expect(JSON.stringify(r.body)).to.contain("email");
  });

  it("WS 1011 : la raison de fermeture n'emporte pas le message d'exception", () => {
    pretendEnvironment("production");
    const ctx = fakeWsContext({ rejected: false });
    const r = renderer.renderWebsocket(
      new Error("boom: controller initialize() crashed at /srv/app/secret.ts"),
      ctx as never,
    );
    expect(r.code).to.equal(1011);
    expect(r.reason).to.equal("Internal Server Error");
    expect(r.reason).to.not.contain("secret.ts");
  });

  it("WS 1008 : un refus de policy garde son motif (le client doit renoncer)", () => {
    pretendEnvironment("production");
    const ctx = fakeWsContext({ rejected: false });
    const r = renderer.renderWebsocket(
      new HttpError("Forbidden", 403),
      ctx as never,
    );
    expect(r.code).to.equal(1008);
    expect(r.reason).to.equal("Forbidden");
  });

  it("DÉVELOPPEMENT : le détail reste servi, sinon on débogue à l'aveugle", () => {
    pretendEnvironment("development");
    const ctx = fakeHttpContext();
    const r = renderer.renderHttp(
      new Error("boom au fond du puits"),
      ctx as never,
    );
    expect(r.message).to.equal("boom au fond du puits");
    const body = ctx.metaData as { error: Record<string, unknown> };
    expect(body.error).to.have.property("stack");
  });

  it("describe : statut et message d'une route HTTP, sans RIEN écrire (ADR-0026 D7)", () => {
    // Le transport gRPC n'a pas de corps : il lit ce que la route HTTP aurait
    // rendu. Même classement (422, 409, code numérique), même opacité.
    pretendEnvironment("production");
    expect(renderer.describe(new HttpError("introuvable", 404))).to.deep.equal({
      status: 404,
      message: "introuvable",
    });
    expect(
      renderer.describe(
        zodError([{ path: ["email"], message: "invalide", code: "invalid" }]),
      ).status,
    ).to.equal(422);
    expect(
      renderer.describe(Object.assign(new Error("conflit"), { code: 409 })),
    ).to.deep.equal({ status: 409, message: "conflit" });
    expect(
      renderer.describe(new Error("table users_secret injoignable")),
    ).to.deep.equal({ status: 500, message: "Internal Server Error" });
    pretendEnvironment("development");
    expect(renderer.describe(new Error("brut")).message).to.equal("brut");
  });

  it("`prod` écrit à la main est normalisé par le kernel — la garde ne teste QUE `production`", () => {
    // Kernel.setEnv() réduit toujours l'environnement à development|production.
    // Ce test scelle la raison pour laquelle la garde ne compare pas à "prod" :
    // un kernel réel ne porte jamais cette valeur.
    pretendEnvironment("prod");
    const ctx = fakeHttpContext();
    const r = renderer.renderHttp(new Error("brut"), ctx as never);
    expect(r.message).to.equal("brut");
  });
});

/**
 * #98 §3.7 (c) — le front ne voit JAMAIS une erreur SQL nue.
 *
 * Le développeur qui tire une branche où le back a modifié une entité reçoit un
 * « column … does not exist » au milieu d'un travail qui n'est pas le sien. Le
 * message du pilote dit CE QUI a échoué, jamais POURQUOI ni quoi faire : c'est
 * le rôle du `hint`.
 */
describe("DefaultErrorRenderer — base en retard sur le code → hint (#98)", () => {
  const renderer = new DefaultErrorRenderer();
  let previous: unknown;

  /** Erreur de pilote ENVELOPPÉE comme le fait Drizzle (`code` indéfini au premier niveau). */
  function driverError(code: string | number, wrapped = true): Error {
    const inner = new Error('column "severity" does not exist') as Error & {
      code: unknown;
    };
    Object.assign(inner, { code });
    if (!wrapped) return inner;
    const outer = new Error(
      "Failed query: select from audit_event",
    ) as Error & {
      cause: unknown;
    };
    outer.name = "DrizzleQueryError";
    outer.cause = inner;
    return outer;
  }

  const hintOf = (
    body: unknown,
  ): { kind?: string; actions?: string[] } | undefined =>
    (body as { hint?: { kind?: string; actions?: string[] } }).hint;

  const pretendEnvironment = (environment: string): void => {
    (Nodefony as unknown as { setKernel(k: unknown): void }).setKernel({
      environment,
    });
  };

  beforeEach(() => {
    previous = (Nodefony as unknown as { getKernel(): unknown }).getKernel();
    pretendEnvironment("development");
  });

  afterEach(() => {
    (Nodefony as unknown as { setKernel(k: unknown): void }).setKernel(
      previous,
    );
  });

  it("PostgreSQL — colonne inconnue (42703) porte le hint", () => {
    const r = renderer.renderHttp(
      driverError("42703"),
      fakeHttpContext() as never,
    );
    expect(hintOf(r.body)?.kind).to.equal("schema-mismatch");
  });

  it("PostgreSQL — table inconnue (42P01) porte le hint", () => {
    const r = renderer.renderHttp(
      driverError("42P01"),
      fakeHttpContext() as never,
    );
    expect(hintOf(r.body)?.kind).to.equal("schema-mismatch");
  });

  it("MySQL — ER_BAD_FIELD_ERROR et son errno 1054 portent le hint", () => {
    for (const code of ["ER_BAD_FIELD_ERROR", 1054] as const) {
      const r = renderer.renderHttp(
        driverError(code),
        fakeHttpContext() as never,
      );
      expect(hintOf(r.body)?.kind, String(code)).to.equal("schema-mismatch");
    }
  });

  it("MySQL — ER_NO_SUCH_TABLE et son errno 1146 portent le hint", () => {
    for (const code of ["ER_NO_SUCH_TABLE", 1146] as const) {
      const r = renderer.renderHttp(
        driverError(code),
        fakeHttpContext() as never,
      );
      expect(hintOf(r.body)?.kind, String(code)).to.equal("schema-mismatch");
    }
  });

  it("erreur de pilote NUE (sans enveloppe Drizzle) porte le hint aussi", () => {
    const r = renderer.renderHttp(
      driverError("42703", false),
      fakeHttpContext() as never,
    );
    expect(hintOf(r.body)?.kind).to.equal("schema-mismatch");
  });

  // Le hint donne des GESTES : sans eux il ne fait que renommer le problème.
  it("le hint porte les gestes, copiables tels quels", () => {
    const r = renderer.renderHttp(
      driverError("42703"),
      fakeHttpContext() as never,
    );
    const actions = hintOf(r.body)?.actions ?? [];
    expect(actions.length).to.be.greaterThan(0);
    expect(actions.join(" ")).to.contain("orm:migrate:status");
    expect(actions.join(" ")).to.contain("orm:reset");
  });

  // ── Ce que le hint ne doit SURTOUT pas faire ──────────────────────────────

  it("PRODUCTION — aucun hint, même sur un code reconnu", () => {
    pretendEnvironment("production");
    const r = renderer.renderHttp(
      driverError("42703"),
      fakeHttpContext() as never,
    );
    expect(hintOf(r.body)).to.equal(undefined);
    // Une aide nomme des tables et des colonnes : c'est de la cartographie de
    // schéma, et elle ne franchit pas la frontière.
    expect(JSON.stringify(r.body)).to.not.contain("schema-mismatch");
  });

  it("SQLite — SQLITE_ERROR générique : PAS de hint (on ne devine pas)", () => {
    const r = renderer.renderHttp(
      driverError("SQLITE_ERROR"),
      fakeHttpContext() as never,
    );
    expect(hintOf(r.body)).to.equal(undefined);
  });

  it("une panne qui n'a rien à voir ne porte pas de hint", () => {
    const r = renderer.renderHttp(
      driverError("ECONNREFUSED"),
      fakeHttpContext() as never,
    );
    expect(hintOf(r.body)).to.equal(undefined);
  });

  it("un doublon reste un 409 SANS hint — ce n'est pas un schéma en retard", () => {
    const r = renderer.renderHttp(
      driverError("23505"),
      fakeHttpContext() as never,
    );
    expect(r.status).to.equal(409);
    expect(hintOf(r.body)).to.equal(undefined);
  });

  it("un `cause` cyclique ne fait pas boucler la reconnaissance", () => {
    const a = new Error("a") as Error & { cause?: unknown };
    const b = new Error("b") as Error & { cause?: unknown };
    a.cause = b;
    b.cause = a;
    const r = renderer.renderHttp(a, fakeHttpContext() as never);
    expect(hintOf(r.body)).to.equal(undefined);
  });

  // Le corps d'erreur n'accepte QUE le niveau `certain` : il nomme des tables à
  // un client, et une aide qui se trompe de cause coûte plus cher que pas
  // d'aide. Un message SQLite sans équivoque ne change donc rien ICI — il sert
  // ailleurs, là où l'appelant sait déjà ce qu'il a demandé.
  it("🔴 SQLite au message SANS ÉQUIVOQUE : toujours pas de hint", () => {
    const e = new Error("no such table: webhook_endpoint") as Error & {
      code: string;
    };
    Object.assign(e, { code: "SQLITE_ERROR" });
    expect(schemaMismatchOf(e), "le détecteur doit le voir").to.equal(
      "probable",
    );
    const r = renderer.renderHttp(e, fakeHttpContext() as never);
    expect(
      hintOf(r.body),
      "le corps d'erreur ne descend pas au probable",
    ).to.equal(undefined);
  });
});

/**
 * Le détecteur lui-même — UNIQUE dans le framework, et GRADUÉ (#107).
 *
 * Il a plusieurs lecteurs qui n'ont pas le même coût d'erreur : le corps
 * d'erreur, qui publie, et le rechargement d'un instantané au démarrage, qui
 * décide seulement de ne pas hurler. La graduation est ce qui leur permet de
 * partager UNE reconnaissance sans partager le même seuil.
 */
describe("schemaMismatchOf — un détecteur, deux forces de signal", () => {
  const withCode = (code: unknown, message = "boom"): Error => {
    const e = new Error(message) as Error & { code: unknown };
    Object.assign(e, { code });
    return e;
  };

  it("un code dédié rend `certain` — PostgreSQL et MySQL", () => {
    for (const code of ["42703", "42P01", "ER_NO_SUCH_TABLE", "1146"]) {
      expect(schemaMismatchOf(withCode(code)), code).to.equal("certain");
    }
  });

  it("un errno dédié rend `certain` lui aussi", () => {
    const e = new Error("boom") as Error & { errno: number };
    Object.assign(e, { errno: 1054 });
    expect(schemaMismatchOf(e)).to.equal("certain");
  });

  it("SQLite rend `probable` — et SEULEMENT sur sa signature figée", () => {
    expect(
      schemaMismatchOf(
        withCode("SQLITE_ERROR", "no such table: webhook_endpoint"),
      ),
    ).to.equal("probable");
    expect(
      schemaMismatchOf(withCode("SQLITE_ERROR", "no such column: metadata")),
    ).to.equal("probable");
    // Le code générique de SQLite couvre aussi la syntaxe invalide : sans la
    // signature du message, on ne conclut PAS.
    expect(
      schemaMismatchOf(withCode("SQLITE_ERROR", 'near "SELCT": syntax error')),
      "une faute de syntaxe n'est pas un schéma en retard",
    ).to.equal(null);
  });

  it("descend dans les causes — Drizzle enveloppe tout", () => {
    const inner = withCode("SQLITE_ERROR", "no such table: webhook_endpoint");
    const outer = new Error("Failed query") as Error & { cause: unknown };
    outer.cause = inner;
    expect(schemaMismatchOf(outer)).to.equal("probable");
  });

  it("ce qui n'a rien à voir rend `null`", () => {
    expect(schemaMismatchOf(withCode("ECONNREFUSED"))).to.equal(null);
    expect(schemaMismatchOf(new Error("nu"))).to.equal(null);
    expect(schemaMismatchOf("pas une erreur")).to.equal(null);
    expect(schemaMismatchOf(null)).to.equal(null);
  });
});
