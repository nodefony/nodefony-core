import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DOCS, compile, split } from "./mediaExamples";
import type { IBlock } from "./mediaExamples";

/**
 * Un exemple de la documentation se recopie : chaque bloc `ts` des pages de
 * `docs/`, et de leur traduction (`docs/en/`), compile, tel quel, contre la
 * lib, sous les options strictes du paquet (la méthode et la table des entrées
 * du banc du skill). Un fragment qui ne se compile pas seul se met en `js` ou
 * en texte.
 */

const BLOCKS: readonly IBlock[] = ["", "en/"]
  .flatMap((dir) => readdirSync(path.join(DOCS, dir)).map((f) => dir + f))
  .filter((f) => f.endsWith(".md"))
  .flatMap((page) =>
    split(page, readFileSync(path.join(DOCS, page), "utf8")).blocks.filter(
      (b) => b.language === "ts",
    ),
  );

describe("les exemples de la documentation média", () => {
  it("chaque bloc ts compile sous les options strictes du paquet", () => {
    expect(BLOCKS.length).toBeGreaterThan(0);
    expect(compile(BLOCKS).errors).toEqual([]);
  }, 120_000);

  it("témoin : un bloc faux est vu", () => {
    const wrong: IBlock = {
      page: "témoin",
      line: 0,
      language: "ts",
      code: 'import type { IConsole } from "@nodefony/media/web";\nexport const open = (desk: IConsole): void => desk.noSuchMethod();',
    };
    expect(compile([wrong]).errors).toHaveLength(1);
  }, 120_000);
});
