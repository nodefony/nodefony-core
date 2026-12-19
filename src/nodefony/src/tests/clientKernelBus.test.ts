/**
 * Bus du noyau client (#916) : une application y PUBLIE ses propres événements,
 * typés par augmentation, et n'émet JAMAIS ceux du noyau.
 *
 * Les assertions de TYPE (`expectTypeOf`, `@ts-expect-error`) mordent au
 * typecheck du dépôt ; les assertions d'exécution, au run vitest.
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import { NodefonyKernel } from "../client/NodefonyKernel";
import { Event, Service } from "../client/index";
import type {
  INodefonyKernel,
  NodefonyKernelIdentity,
} from "../client/INodefonyKernel";

declare module "../client/INodefonyKernel" {
  interface NodefonyAppEvents {
    onCartChange: [count: number, currency: string];
    // Un nom du noyau redéclaré par l'application : ignoré, jamais émissible.
    onTerminate: [spoof: string];
  }
}

const quiet = () => new NodefonyKernel({ banner: false, browserEvents: false });

describe("NodefonyKernel — bus ouvert à l'application (#916)", () => {
  it("un service publie, un autre service reçoit — arguments intacts", () => {
    const kernel = quiet();
    const received: Array<[number, string]> = [];
    const cart = new Service("cart");
    const badge = new Service("badge");
    kernel.on("onCartChange", (count, currency) => {
      expectTypeOf(count).toEqualTypeOf<number>();
      expectTypeOf(currency).toEqualTypeOf<string>();
      received.push([count, currency]);
      badge.log(`panier : ${count}`);
    });
    cart.log("ajout");
    expect(kernel.fire("onCartChange", 3, "EUR")).toBe(true);
    expect(received).toEqual([[3, "EUR"]]);
  });

  it("fire rend false sans abonné, et off retire le handler", () => {
    const kernel = quiet();
    expect(kernel.fire("onCartChange", 1, "EUR")).toBe(false);
    let n = 0;
    const h = (): void => {
      n++;
    };
    kernel.on("onCartChange", h).off("onCartChange", h);
    kernel.fire("onCartChange", 1, "EUR");
    expect(n).toBe(0);
  });

  it("REFUSE d'émettre un événement du noyau — un faux onTerminate ne trompe personne", () => {
    const kernel = quiet();
    let fooled = 0;
    kernel.on("onTerminate", () => {
      fooled++;
    });
    // @ts-expect-error — un nom réservé au noyau n'est pas émissible, même redéclaré
    expect(() => kernel.fire("onTerminate", "x")).toThrow(TypeError);
    // Code JavaScript non typé : la garde d'exécution tient seule.
    for (const name of [
      "onBoot",
      "onReady",
      "onIdentityChange",
      "onVisibility",
      "onOnline",
      "onTerminate",
    ]) {
      expect(() => Reflect.apply(kernel.fire, kernel, [name])).toThrow(
        /réservé au noyau/,
      );
    }
    expect(fooled).toBe(0);
    expect(kernel.state).toBe("created");
  });

  it("noyau terminé : fire n'émet plus rien et ne lève pas", async () => {
    const kernel = quiet();
    await kernel.terminate();
    expect(kernel.fire("onCartChange", 1, "EUR")).toBe(false);
  });

  it("les événements du noyau sont typés de bout en bout", () => {
    const kernel = quiet();
    kernel.on("onVisibility", (visible) => {
      expectTypeOf(visible).toEqualTypeOf<boolean>();
    });
    kernel.on("onOnline", (online) => {
      expectTypeOf(online).toEqualTypeOf<boolean>();
    });
    kernel.on("onIdentityChange", (identity, previous) => {
      expectTypeOf(identity).toEqualTypeOf<NodefonyKernelIdentity | null>();
      expectTypeOf(previous).toEqualTypeOf<NodefonyKernelIdentity | null>();
    });
    kernel.on("onBoot", (k) => {
      expectTypeOf(k).toEqualTypeOf<INodefonyKernel>();
    });
    // L'argument redéclaré par l'application ne retype PAS l'événement du noyau.
    kernel.on("onTerminate", (k) => {
      expectTypeOf(k).toEqualTypeOf<INodefonyKernel>();
    });
    // @ts-expect-error — un nom inconnu du bus est refusé à l'abonnement
    kernel.on("onNothing", () => undefined);
    // @ts-expect-error — mauvais type d'argument à l'émission
    expect(() => kernel.fire("onCartChange", "3", "EUR")).not.toThrow();
  });

  it("Event est publié par nodefony/client", () => {
    const ev = new Event();
    const got: unknown[] = [];
    ev.on("onPing", (v: unknown) => got.push(v));
    ev.fire("onPing", 1);
    expect(got).toEqual([1]);
  });
});
