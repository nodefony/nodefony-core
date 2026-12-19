import { openPage } from "nodefony/testing";
import { describe, expect, it } from "vitest";
import { appBaseUrl } from "./e2e.setup";

/**
 * Le front tel qu'un visiteur le reçoit : le bundle BÂTI, servi par le serveur
 * de la suite, sous sa politique de sécurité du contenu, ouvert dans un vrai
 * navigateur.
 *
 * C'est ce que `npm test` ne voit pas : un composant qui lève au montage, un
 * import cassé au build, une ressource que la CSP refuse. Le serveur répond
 * pourtant 200 — seule la page, ouverte, montre qu'elle est vide.
 *
 * Le navigateur est celui de la machine (Chrome, Edge, ou le Chromium du
 * pilote). Le pilote se pose UNE fois, hors du projet — ni `package.json` ni
 * verrou ne changent :
 *
 *   npx nodefony see --install
 *
 * Une page de plus = un `it` de plus, avec le texte que SEULE cette page
 * affiche une fois montée. Une page protégée exige une session : ouvre-la par
 * `nodefony see` (`NF_BROWSER_USER`) pour la regarder, et éprouve ses données
 * par les tests HTTP de `tests/e2e.test.ts`.
 */
describe("front — la page d'accueil, dans un navigateur", () => {
  it("monte l'application, sans erreur JavaScript ni ressource refusée", async () => {
    // Le titre que rend le composant de la page : absent de la coquille HTML,
    // il n'apparaît que si le composant s'est MONTÉ.
    const page = await openPage(`${appBaseUrl()}/`, {
      expect: "<%= it.appName %>",
    });
    expect(page.uncaughtErrors).toEqual([]);
    expect(page.cspViolations).toEqual([]);
    expect(page.failedRequests).toEqual([]);
  });
});
