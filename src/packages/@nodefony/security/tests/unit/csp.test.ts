import assert from "node:assert/strict";
import {
  parseCsp,
  serializeCsp,
  mergeCspFragments,
  type CspFragment,
} from "../../nodefony/src/csp";

/**
 * Fusion CSP pure (étape B) — un module DÉCLARE ses besoins (origines Vite dev,
 * `'unsafe-eval'`…) et security MERGE sans en connaître la sémantique. Vérifie : le
 * merge structuré (pas une concat — une directive répétée serait ignorée), la
 * déduplication, l'ajout de directive, et la PRÉSERVATION du token `'nonce-{{nonce}}'`.
 */

describe("csp — parse / serialize", () => {
  it("parse en directives ordonnées", () => {
    assert.deepEqual(
      parseCsp("default-src 'self'; script-src 'self' 'nonce-{{nonce}}'"),
      [
        ["default-src", ["'self'"]],
        ["script-src", ["'self'", "'nonce-{{nonce}}'"]],
      ],
    );
  });
  it("normalise espaces/`;` superflus et ignore les vides", () => {
    assert.deepEqual(parseCsp("  default-src   'self' ;; "), [
      ["default-src", ["'self'"]],
    ]);
  });
  it("round-trip parse→serialize stable", () => {
    const csp = "default-src 'self'; img-src 'self' data:";
    assert.equal(serializeCsp(parseCsp(csp)), csp);
  });
});

describe("csp — mergeCspFragments", () => {
  it("complète une directive existante (ordre base puis ajouts)", () => {
    const out = mergeCspFragments("script-src 'self'", [
      { "script-src": ["'unsafe-eval'", "http://127.0.0.1:5173"] },
    ]);
    assert.equal(out, "script-src 'self' 'unsafe-eval' http://127.0.0.1:5173");
  });
  it("déduplique les sources déjà présentes", () => {
    const out = mergeCspFragments("script-src 'self'", [
      { "script-src": ["'self'", "blob:"] },
    ]);
    assert.equal(out, "script-src 'self' blob:");
  });
  it("ajoute une directive absente en fin", () => {
    const out = mergeCspFragments("default-src 'self'", [
      { "connect-src": ["ws://127.0.0.1:5173"] },
    ]);
    assert.equal(
      out,
      "default-src 'self'; connect-src 'self' ws://127.0.0.1:5173",
    );
  });
  it("PRÉSERVE le placeholder de nonce intact", () => {
    const out = mergeCspFragments(
      "default-src 'self'; script-src 'self' 'nonce-{{nonce}}'",
      [{ "script-src": ["http://127.0.0.1:5173"] }],
    );
    assert.ok(out.includes("'nonce-{{nonce}}'"));
    assert.equal(
      out,
      "default-src 'self'; script-src 'self' 'nonce-{{nonce}}' http://127.0.0.1:5173",
    );
  });
  it("fusionne plusieurs fragments (multi-modules)", () => {
    const fragments: CspFragment[] = [
      { "script-src": ["http://a:5173"], "connect-src": ["ws://a:5173"] },
      { "script-src": ["http://b:5177"], "connect-src": ["ws://b:5177"] },
    ];
    const out = mergeCspFragments(
      "default-src 'self'; script-src 'self'",
      fragments,
    );
    assert.equal(
      out,
      "default-src 'self'; script-src 'self' http://a:5173 http://b:5177; connect-src 'self' ws://a:5173 ws://b:5177",
    );
  });
  it("ignore fragments/sources vides", () => {
    const out = mergeCspFragments("default-src 'self'", [
      { "script-src": [] },
      {},
    ]);
    assert.equal(out, "default-src 'self'");
  });
});

/**
 * Une directive ABSENTE n'est pas vide : le navigateur lui applique celle dont
 * elle se replie (W3C CSP3 § « Get fetch directive fallback list »). L'écrire
 * coupe ce repli — la fusion doit donc partir des sources qu'il donnait.
 */
describe("csp — une directive ajoutée garde ce que son repli autorisait", () => {
  const SIGNED =
    "default-src 'self'; script-src 'nonce-{{nonce}}' 'strict-dynamic' 'self'; style-src 'self' 'nonce-{{nonce}}'";
  const added = (base: string, ...fragments: CspFragment[]) =>
    new Map(parseCsp(mergeCspFragments(base, fragments)));

  it("script-src-elem garde le nonce de script-src", () => {
    assert.deepEqual(
      added(SIGNED, { "script-src-elem": ["https://cdn.example"] }).get(
        "script-src-elem",
      ),
      [
        "'nonce-{{nonce}}'",
        "'strict-dynamic'",
        "'self'",
        "https://cdn.example",
      ],
    );
  });

  // Listes de la norme, de la plus proche à la plus générale.
  for (const [name, ...fallbacks] of [
    ["script-src-elem", "script-src", "default-src"],
    ["script-src-attr", "script-src", "default-src"],
    ["style-src-elem", "style-src", "default-src"],
    ["style-src-attr", "style-src", "default-src"],
    ["worker-src", "child-src", "script-src", "default-src"],
    ["frame-src", "child-src", "default-src"],
    ["connect-src", "default-src"],
    ["manifest-src", "default-src"],
    ["object-src", "default-src"],
    ["media-src", "default-src"],
    ["font-src", "default-src"],
    ["img-src", "default-src"],
    ["script-src", "default-src"],
    ["style-src", "default-src"],
    ["child-src", "default-src"],
  ] as const) {
    it(`${name} se replie sur ${fallbacks.join(", puis ")}`, () => {
      for (let i = 0; i < fallbacks.length; i++) {
        const base = fallbacks
          .slice(i)
          .map((f) => `${f} https://${f}.example`)
          .join("; ");
        assert.deepEqual(
          added(base, { [name]: ["https://add.example"] }).get(name),
          [`https://${fallbacks[i]}.example`, "https://add.example"],
        );
      }
    });
  }

  it("l'ordre des contributions ne décide de rien", () => {
    const elem = { "script-src-elem": ["https://a.example"] };
    const src = { "script-src": ["https://b.example"] };
    const sorted = (...f: CspFragment[]) =>
      [
        ...(added("default-src 'self'", ...f).get("script-src-elem") ?? []),
      ].sort();
    assert.deepEqual(sorted(elem, src), sorted(src, elem));
    assert.deepEqual(sorted(elem, src), [
      "'self'",
      "https://a.example",
      "https://b.example",
    ]);
  });

  it("'none' du repli ne survit pas à une source ajoutée", () => {
    assert.deepEqual(
      added("default-src 'none'", { "img-src": ["https://i.example"] }).get(
        "img-src",
      ),
      ["https://i.example"],
    );
  });

  it("une contribution 'none' DURCIT : elle n'hérite de rien", () => {
    assert.deepEqual(
      added(SIGNED, { "script-src-attr": ["'none'"] }).get("script-src-attr"),
      ["'none'"],
    );
  });

  it("'unsafe-inline' demandé n'est pas annulé par un nonce hérité", () => {
    assert.deepEqual(
      added(SIGNED, { "style-src-elem": ["'unsafe-inline'"] }).get(
        "style-src-elem",
      ),
      ["'self'", "'unsafe-inline'"],
    );
  });

  it("nonce et 'strict-dynamic' ne passent pas à un worker", () => {
    assert.deepEqual(
      added(SIGNED, { "worker-src": ["blob:"] }).get("worker-src"),
      ["'self'", "blob:"],
    );
  });

  it("une directive sans repli reste telle quelle", () => {
    assert.deepEqual(
      added(SIGNED, { "form-action": ["https://pay.example"] }).get(
        "form-action",
      ),
      ["https://pay.example"],
    );
  });

  it("un nom écrit dans une autre casse désigne la même directive", () => {
    assert.equal(
      mergeCspFragments("Script-Src 'self'", [
        { "script-src": ["https://a.example"] },
      ]),
      "Script-Src 'self' https://a.example",
    );
  });

  it("directive répétée dans la base : la PREMIÈRE est complétée, seule lue", () => {
    assert.equal(
      mergeCspFragments("img-src 'self'; img-src data:", [
        { "img-src": ["https://a.example"] },
      ]),
      "img-src 'self' https://a.example; img-src data:",
    );
  });
});
