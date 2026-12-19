/**
 * Cycle de vie des services du noyau client (#917) : le noyau PRÉVIENT ses
 * services quand il démarre et quand il s'arrête, dans un ordre constaté.
 *
 * Ce que ces cas tiennent, et que la lecture du code ne prouve pas :
 *
 * - **L'ordre** : `onBoot` dans l'ordre d'enregistrement, entre l'événement
 *   `onBoot` et l'événement `onReady` du noyau ; `onTerminate` puis `clean()`
 *   en ordre INVERSE, après l'événement `onTerminate`.
 * - **L'attente** : chaque `onBoot` est attendu avant le suivant, et avant
 *   `onReady` ; rien n'est attendu à l'arrêt (`pagehide` n'accorde aucun délai).
 * - **L'isolement des échecs** : un point d'entrée qui lève ou rejette est
 *   journalisé en `ERROR` en nommant le service, et les autres sont appelés.
 * - **Les bords** : arrêt pendant le démarrage, arrêt sans démarrage, service
 *   enregistré en retard, service remplacé, socket hors du cycle.
 *
 * Aucun DOM, aucun réseau : les services sont des sondes qui écrivent dans un
 * journal commun, et la socket un double dont on compte les appels.
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import { NodefonyKernel } from "../client/NodefonyKernel";
import type {
  INodefonyKernel,
  INodefonyKernelService,
} from "../client/INodefonyKernel";
import type { INodefonyKernelService as PublicService } from "../client";
import Pdu from "../syslog/Pdu";

declare module "../client/INodefonyKernel" {
  interface NodefonyKernelServices {
    alpha?: INodefonyKernelService;
    beta?: INodefonyKernelService;
    gamma?: INodefonyKernelService;
    delta?: INodefonyKernelService;
  }
}

/** Une promesse qu'on résout à la main — pour tenir un point d'entrée ouvert. */
const deferred = (): { promise: Promise<void>; resolve: () => void } => {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

/** Laisse passer les tâches en attente (promesses chaînées comprises). */
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

interface ProbeOptions {
  boot?: "throw" | "reject" | Promise<void>;
  terminate?: "throw" | Promise<void>;
  clean?: "reject";
}

/** Un service qui écrit chaque appel reçu dans le journal commun. */
const probe = (
  name: string,
  log: string[],
  opts: ProbeOptions = {},
): INodefonyKernelService & { kernels: INodefonyKernel[] } => {
  const kernels: INodefonyKernel[] = [];
  return {
    kernels,
    onBoot(kernel): void | Promise<void> {
      kernels.push(kernel);
      log.push(`${name}.onBoot`);
      if (opts.boot === "throw") throw new Error(`${name} refuse de démarrer`);
      if (opts.boot === "reject")
        return Promise.reject(new Error(`${name} rejette son démarrage`));
      return opts.boot;
    },
    onTerminate(kernel): void | Promise<void> {
      kernels.push(kernel);
      log.push(`${name}.onTerminate`);
      if (opts.terminate === "throw")
        throw new Error(`${name} refuse de s'arrêter`);
      return opts.terminate;
    },
    clean(): void | Promise<void> {
      log.push(`${name}.clean`);
      if (opts.clean === "reject")
        return Promise.reject(new Error(`${name} rejette sa libération`));
      return undefined;
    },
  };
};

/** Noyau nu, muet, dont on suit les événements dans le journal commun. */
const kernelLogging = (log: string[]): NodefonyKernel => {
  const k = new NodefonyKernel({ browserEvents: false, banner: false });
  k.on("onBoot", () => log.push("kernel.onBoot"));
  k.on("onReady", () => log.push("kernel.onReady"));
  k.on("onTerminate", () => log.push("kernel.onTerminate"));
  return k;
};

/** Les messages `ERROR` du journal du noyau. */
const errorsOf = (k: NodefonyKernel): string[] => {
  const errors: string[] = [];
  k.syslog.on("onLog", (pdu: Pdu) => {
    if (pdu.severityName === "ERROR") errors.push(String(pdu.payload));
  });
  return errors;
};

describe("NodefonyKernel — cycle de vie des services (#917)", () => {
  it("démarre les services dans l'ordre d'enregistrement, entre onBoot et onReady", async () => {
    const log: string[] = [];
    const k = kernelLogging(log);
    const alpha = probe("alpha", log);
    k.set("alpha", alpha);
    k.set("beta", probe("beta", log));
    k.set("gamma", {}); // aucun point d'entrée : passe sans rien coûter
    await k.boot();
    expect(log).toEqual([
      "kernel.onBoot",
      "alpha.onBoot",
      "beta.onBoot",
      "kernel.onReady",
    ]);
    expect(alpha.kernels[0]).toBe(k);
  });

  it("attend chaque onBoot avant le suivant, et avant onReady", async () => {
    const log: string[] = [];
    const k = kernelLogging(log);
    const slow = deferred();
    k.set("alpha", probe("alpha", log, { boot: slow.promise }));
    k.set("beta", probe("beta", log));
    const booting = k.boot();
    await flush();
    expect(log).toEqual(["kernel.onBoot", "alpha.onBoot"]);
    expect(k.state).toBe("booting");
    slow.resolve();
    await booting;
    expect(log.slice(2)).toEqual(["beta.onBoot", "kernel.onReady"]);
    expect(k.state).toBe("ready");
  });

  it("s'arrête en ordre INVERSE — onTerminate puis clean, après l'événement du noyau", async () => {
    const log: string[] = [];
    const k = kernelLogging(log);
    const alpha = probe("alpha", log);
    k.set("alpha", alpha);
    k.set("beta", probe("beta", log));
    k.set("gamma", {});
    await k.boot();
    log.length = 0;
    await k.terminate();
    expect(log).toEqual([
      "kernel.onTerminate",
      "beta.onTerminate",
      "beta.clean",
      "alpha.onTerminate",
      "alpha.clean",
    ]);
    expect(alpha.kernels[1]).toBe(k);
  });

  it("un point d'entrée qui lève ou rejette n'arrête pas les autres, et l'erreur est journalisée", async () => {
    const log: string[] = [];
    const k = kernelLogging(log);
    const errors = errorsOf(k);
    k.set("alpha", probe("alpha", log, { boot: "throw" }));
    k.set("beta", probe("beta", log, { boot: "reject", clean: "reject" }));
    k.set("gamma", probe("gamma", log, { terminate: "throw" }));
    await k.boot();
    expect(k.state).toBe("ready");
    expect(log).toContain("gamma.onBoot");
    expect(log).toContain("kernel.onReady");
    await k.terminate();
    await flush();
    expect(log.slice(log.indexOf("kernel.onTerminate"))).toEqual([
      "kernel.onTerminate",
      "gamma.onTerminate",
      "gamma.clean",
      "beta.onTerminate",
      "beta.clean",
      "alpha.onTerminate",
      "alpha.clean",
    ]);
    expect(errors).toHaveLength(4);
    expect(errors[0]).toMatch(
      /« alpha » : onBoot a échoué — alpha refuse de démarrer/,
    );
    expect(errors[1]).toMatch(
      /« beta » : onBoot a échoué — beta rejette son démarrage/,
    );
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/« gamma » : onTerminate a échoué/),
        expect.stringMatching(/« beta » : clean a échoué/),
      ]),
    );
  });

  it("un onTerminate asynchrone ne retarde que le clean de SON service", async () => {
    const log: string[] = [];
    const k = kernelLogging(log);
    const flushing = deferred();
    k.set("alpha", probe("alpha", log));
    k.set("beta", probe("beta", log, { terminate: flushing.promise }));
    await k.boot();
    log.length = 0;
    await k.terminate();
    expect(log).toEqual([
      "kernel.onTerminate",
      "beta.onTerminate",
      "alpha.onTerminate",
      "alpha.clean",
    ]);
    flushing.resolve();
    await flush();
    expect(log.at(-1)).toBe("beta.clean");
  });

  it("un service enregistré APRÈS le démarrage reçoit onBoot aussitôt, et s'arrête le premier", async () => {
    const log: string[] = [];
    const k = kernelLogging(log);
    k.set("alpha", probe("alpha", log));
    await k.boot();
    k.set("delta", probe("delta", log));
    expect(log.at(-1)).toBe("delta.onBoot");
    log.length = 0;
    await k.terminate();
    expect(log).toEqual([
      "kernel.onTerminate",
      "delta.onTerminate",
      "delta.clean",
      "alpha.onTerminate",
      "alpha.clean",
    ]);
  });

  it("un service enregistré PENDANT le démarrage (par un onBoot) démarre une seule fois", async () => {
    const log: string[] = [];
    const k = kernelLogging(log);
    k.set("alpha", {
      onBoot(kernel): void {
        log.push("alpha.onBoot");
        kernel.set("delta", probe("delta", log));
      },
    });
    k.set("beta", probe("beta", log));
    await k.boot();
    expect(log).toEqual([
      "kernel.onBoot",
      "alpha.onBoot",
      "delta.onBoot",
      "beta.onBoot",
      "kernel.onReady",
    ]);
  });

  it("un terminate() PENDANT un onBoot : les suivants ne démarrent pas, tous sont libérés", async () => {
    const log: string[] = [];
    const k = kernelLogging(log);
    const slow = deferred();
    k.set("alpha", probe("alpha", log, { boot: slow.promise }));
    k.set("beta", probe("beta", log));
    const booting = k.boot();
    await flush();
    await k.terminate();
    slow.resolve();
    await booting;
    expect(log).toEqual([
      "kernel.onBoot",
      "alpha.onBoot",
      "kernel.onTerminate",
      "beta.clean", // jamais démarré : pas d'onTerminate, mais libéré
      "alpha.onTerminate",
      "alpha.clean",
    ]);
    expect(k.state).toBe("terminated");
  });

  it("terminate() sans boot() : rien ne démarre, tout est libéré", async () => {
    const log: string[] = [];
    const k = kernelLogging(log);
    k.set("alpha", probe("alpha", log));
    k.set("beta", probe("beta", log));
    await k.terminate();
    expect(log).toEqual(["kernel.onTerminate", "beta.clean", "alpha.clean"]);
  });

  it("remplacer un service arrête l'ancien et démarre le nouveau ; la même instance ne bouge pas", async () => {
    const log: string[] = [];
    const k = kernelLogging(log);
    const alpha = probe("alpha", log);
    k.set("alpha", alpha);
    await k.boot();
    log.length = 0;
    k.set("alpha", alpha);
    expect(log).toEqual([]);
    k.set("alpha", probe("alpha2", log));
    expect(log).toEqual(["alpha.onTerminate", "alpha.clean", "alpha2.onBoot"]);
    expect(k.get("alpha")).not.toBe(alpha);
  });

  it("set() sur un noyau terminé n'enregistre rien — il n'arrêterait plus ce qu'on lui confie", async () => {
    const log: string[] = [];
    const k = kernelLogging(log);
    await k.terminate();
    k.set("alpha", probe("alpha", log));
    expect(k.has("alpha")).toBe(false);
    expect(log).toEqual(["kernel.onTerminate"]);
  });

  it("la socket n'entre pas dans le cycle : le noyau la connecte et la déconnecte, rien d'autre", async () => {
    const calls: string[] = [];
    const socket = {
      connect: (): Promise<void> => {
        calls.push("connect");
        return Promise.resolve();
      },
      disconnect: (): void => {
        calls.push("disconnect");
      },
      onBoot: (): void => {
        calls.push("onBoot");
      },
      onTerminate: (): void => {
        calls.push("onTerminate");
      },
      clean: (): void => {
        calls.push("clean");
      },
    };
    const k = new NodefonyKernel({ browserEvents: false, banner: false });
    // La socket du registre est typée sur la classe : le double passe par
    // `Reflect`, comme le ferait un code non typé.
    Reflect.apply(k.set, k, ["realtime", socket]);
    await k.boot();
    await k.terminate();
    expect(calls).toEqual(["connect", "disconnect"]);
  });

  it("le contrat est structurel, optionnel, et publié par nodefony/client", () => {
    expectTypeOf<{}>().toExtend<INodefonyKernelService>();
    expectTypeOf<PublicService>().toEqualTypeOf<INodefonyKernelService>();
    expectTypeOf<INodefonyKernelService["onBoot"]>().toEqualTypeOf<
      ((kernel: INodefonyKernel) => void | Promise<void>) | undefined
    >();
  });
});
