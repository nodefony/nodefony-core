//
// Une porte protégée en http hors du poste se dit AU DÉMARRAGE (#1481) : au
// bilan (écran de développement, `nodefony status --json`) ET au journal, seul
// lu en production.
//
// Débrancher : l'appel `cleartextResourceNotice` dans `Framework.onKernelReady`.
//
import { expect, vi } from "vitest";
import { Kernel } from "nodefony";
import Framework from "../../../index.js";

const boot = async (resource: string) => {
  const kernel = new Kernel("production", null, { log: { active: false } });
  kernel.container?.set("porte", {
    publishedProtectedResources: () => [
      { resource, authorizationServers: ["https://auth.example"] },
    ],
  });
  const framework = new Framework(kernel);
  const log = vi.spyOn(framework, "log");
  await framework.onKernelReady();
  return {
    codes: kernel.getBootReport().notices.map((n) => n.code),
    warnings: log.mock.calls
      .filter(([, severity]) => severity === "WARNING")
      .map(([message]) => String(message)),
  };
};

describe("démarrage — porte protégée publiée en http", () => {
  it("🔴 hors du poste : un point au bilan, un WARNING qui nomme l'adresse, et le démarrage continue", async () => {
    const seen = await boot("http://monsite.fr/mcp");
    expect(seen.codes).toContain("PROTECTED_RESOURCE_CLEARTEXT");
    expect(seen.warnings).toHaveLength(1);
    expect(seen.warnings[0]).toContain("http://monsite.fr/mcp");
  });

  it.each(["https://monsite.fr/mcp", "http://localhost:5151/mcp"])(
    "%s : rien",
    async (resource) => {
      const seen = await boot(resource);
      expect(seen.codes).not.toContain("PROTECTED_RESOURCE_CLEARTEXT");
      expect(seen.warnings).toEqual([]);
    },
  );
});
