import { describe, it, expect } from "vitest";
import {
  orderPages,
  sectionHubs,
  type OrderablePage,
} from "../../src/pageOrder";

const page = (
  relPath: string,
  navTitle: string,
  order?: string,
): OrderablePage => ({
  relPath,
  navTitle,
  meta: order === undefined ? {} : { order },
});
const paths = (pages: OrderablePage[]): string[] =>
  orderPages(pages).map((p) => p.relPath);

describe("orderPages — l'ordre des menus, console et site", () => {
  it("l'accueil, puis le rang déclaré, comparé en nombre", () => {
    expect(
      paths([
        page("c.md", "A", "100"),
        page("b.md", "B", "20"),
        page("a.md", "C", "3"),
        page("index.md", "Z", "999"),
      ]),
    ).toEqual(["index.md", "a.md", "b.md", "c.md"]);
  });

  it("sans rang ou rang illisible : rang 100, départagé par le libellé affiché", () => {
    expect(
      paths([
        page("tard.md", "A", "110"),
        page("x.md", "Zèbre"),
        page("y.md", "Écran", "bientôt"),
        page("tot.md", "Z", "10"),
      ]),
    ).toEqual(["tot.md", "y.md", "x.md", "tard.md"]);
  });

  it("README n'est l'accueil qu'en l'absence d'index", () => {
    const index = page("index.md", "Accueil");
    const readme = page("README.md", "Lisez-moi");
    expect([...sectionHubs([readme, index])]).toEqual([index]);
    expect([...sectionHubs([page("a.md", "A"), readme])]).toEqual([readme]);
  });

  it("ne modifie pas la liste reçue", () => {
    const pages = [page("b.md", "B"), page("a.md", "A")];
    orderPages(pages);
    expect(pages[0]?.relPath).toBe("b.md");
  });
});
