import { describe, expect, it } from "vitest";
import { Kernel } from "nodefony";
import { defineMediaConfig } from "../nodefony/config/defineModuleConfig";
import MediaModule from "../index";
import manifest from "../package.json";

type Fragment = Readonly<Record<string, readonly string[]>>;

/** Pare-feu réduit à ce que le module lui demande. */
class FirewallSpy {
  readonly calls: Array<[string, Fragment]> = [];
  registerCspOrigins(name: string, fragment: Fragment): void {
    this.calls.push([name, fragment]);
  }
}

/** Le module sur un vrai noyau, journal coupé, config passée par `use()`. */
async function bootModule(
  options: Record<string, unknown>,
  firewall: FirewallSpy | null,
): Promise<Kernel> {
  const kernel = new Kernel("development", null, { log: { active: false } });
  if (firewall !== null) kernel.container?.set("firewall", firewall);
  const module = new MediaModule(kernel);
  module.options = options;
  await module.onKernelRegister();
  return kernel;
}

describe("media — configuration", () => {
  it("autorise la lecture des blob: par défaut", () => {
    expect(defineMediaConfig({}).blobMedia).toBe(true);
  });

  it("refuse une clé INCONNUE plutôt que de l'ignorer", () => {
    expect(() => defineMediaConfig({ blobMedias: true })).toThrow(
      /blobMedias/u,
    );
  });
});

describe("media — politique de contenu", () => {
  it("déclare media-src blob: au pare-feu, une fois le noyau prêt", async () => {
    const firewall = new FirewallSpy();
    const kernel = await bootModule({}, firewall);
    expect(firewall.calls).toEqual([]);
    kernel.emit("onReady");
    expect(firewall.calls).toEqual([
      ["media", { "media-src": ["'self'", "blob:"] }],
    ]);
  });

  it("wasm:true : autorise la compilation de WebAssembly", async () => {
    const firewall = new FirewallSpy();
    const kernel = await bootModule({ blobMedia: false, wasm: true }, firewall);
    kernel.emit("onReady");
    expect(firewall.calls).toEqual([
      ["media", { "script-src": ["'wasm-unsafe-eval'"] }],
    ]);
  });

  it("blobMedia:false : l'application garde la main, rien n'est déclaré", async () => {
    const firewall = new FirewallSpy();
    const kernel = await bootModule({ blobMedia: false }, firewall);
    kernel.emit("onReady");
    expect(firewall.calls).toEqual([]);
  });

  it("sans pare-feu (application sans @nodefony/security), démarre", async () => {
    const kernel = await bootModule({}, null);
    expect(() => kernel.emit("onReady")).not.toThrow();
  });
});

describe("media — démarrage d'une commande", () => {
  it("reste chargé par le run allégé : une application injecte ses services (ADR-0032, #1455)", () => {
    expect(manifest).not.toHaveProperty("nodefony.servesTraffic");
  });
});
