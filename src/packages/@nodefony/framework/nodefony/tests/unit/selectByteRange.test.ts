/// <reference types="node" />
import { expect } from "vitest";
import { contentRange, selectByteRange } from "../../src/byteRange";
import type { IValidators } from "../../src/conditionalRequest";

// La décision « 200, 206 ou 416 » de RFC 9110 §14, partagée par
// `renderMediaStream` (fichier) et `renderBytes` (octets en mémoire). La
// syntaxe de `Range` est éprouvée par `parseByteRange.test.ts` ; ici, ce qui
// s'ajoute : la méthode et `If-Range`.

const LEN = 1000;
const NONE: IValidators = {
  etag: null,
  lastModified: null,
  lastModifiedStrong: false,
};
const STRONG: IValidators = {
  etag: '"v1"',
  lastModified: Date.UTC(2026, 0, 1),
  lastModifiedStrong: true,
};

describe("selectByteRange — RFC 9110 §14", () => {
  it("sans Range → null (200 entier)", () => {
    expect(selectByteRange("GET", {}, NONE, LEN)).toBeNull();
  });

  it("GET + Range valide → la tranche (206)", () => {
    expect(
      selectByteRange("GET", { range: "bytes=0-99" }, NONE, LEN),
    ).toStrictEqual({ start: 0, end: 99 });
  });

  it('GET + Range hors représentation → "unsatisfiable" (416)', () => {
    expect(selectByteRange("GET", { range: "bytes=1000-" }, NONE, LEN)).toBe(
      "unsatisfiable",
    );
  });

  it("§14.2 : HEAD (ou toute méthode autre que GET) ignore Range → null", () => {
    for (const method of ["HEAD", "POST", "PUT", ""]) {
      expect(
        selectByteRange(method, { range: "bytes=0-99" }, STRONG, LEN),
      ).toBeNull();
    }
  });

  it("§13.1.5 : If-Range égale à l'ETag forte → la tranche", () => {
    expect(
      selectByteRange(
        "GET",
        { range: "bytes=0-99", "if-range": '"v1"' },
        STRONG,
        LEN,
      ),
    ).toStrictEqual({ start: 0, end: 99 });
  });

  it("§13.1.5 : If-Range différente, ou faible → null (la représentation part entière)", () => {
    for (const ifRange of ['"v2"', 'W/"v1"']) {
      expect(
        selectByteRange(
          "GET",
          { range: "bytes=0-99", "if-range": ifRange },
          STRONG,
          LEN,
        ),
      ).toBeNull();
    }
  });

  it("§13.1.5 : If-Range sans validateur ne tient jamais → null", () => {
    expect(
      selectByteRange(
        "GET",
        { range: "bytes=0-99", "if-range": '"v1"' },
        NONE,
        LEN,
      ),
    ).toBeNull();
  });

  it("If-Range fausse l'emporte même sur une plage hors représentation : 200, jamais 416", () => {
    expect(
      selectByteRange(
        "GET",
        { range: "bytes=5000-", "if-range": '"v2"' },
        STRONG,
        LEN,
      ),
    ).toBeNull();
  });

  it("If-Range par date : seulement si la date est un validateur FORT", () => {
    const date = new Date(Date.UTC(2026, 0, 1)).toUTCString();
    const request = { range: "bytes=0-99", "if-range": date };
    expect(selectByteRange("GET", request, STRONG, LEN)).toStrictEqual({
      start: 0,
      end: 99,
    });
    expect(
      selectByteRange(
        "GET",
        request,
        { ...STRONG, lastModifiedStrong: false },
        LEN,
      ),
    ).toBeNull();
  });
});

describe("contentRange — RFC 9110 §14.4", () => {
  it("tranche servie : bytes <start>-<end>/<length>", () => {
    expect(contentRange({ start: 0, end: 99 }, LEN)).toBe("bytes 0-99/1000");
  });

  it("refus (416) : bytes */<length>", () => {
    expect(contentRange(null, LEN)).toBe("bytes */1000");
    expect(contentRange(null, 0)).toBe("bytes */0");
  });
});
