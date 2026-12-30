import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUDIO_KERNEL_ABI,
  addProcessor,
  compileWasm,
  createAudioKernel,
} from "../src/runtime";

const gain = new Uint8Array(
  readFileSync(
    path.join(import.meta.dirname, "fixtures", "client", "native", "gain.wasm"),
  ),
);
const HEADER = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
/** Importe la fonction `a.b`. */
const IMPORTING = new Uint8Array([
  ...HEADER,
  // section des types : une fonction sans argument ni résultat
  0x01,
  0x04,
  0x01,
  0x60,
  0x00,
  0x00,
  // section des imports : la fonction a.b, de ce type
  0x02,
  0x07,
  0x01,
  0x01,
  0x61,
  0x01,
  0x62,
  0x00,
  0x00,
]);

const wasmResponse = (type: string, status = 200): Response =>
  new Response(gain, { status, headers: { "content-type": type } });

describe("compileWasm", () => {
  const sources: Array<[string, () => Parameters<typeof compileWasm>[0]]> = [
    ["des octets", () => gain],
    ["une réponse application/wasm", () => wasmResponse("application/wasm")],
    ["un type avec paramètre", () => wasmResponse("application/wasm; a=b")],
    ["un type faux", () => wasmResponse("application/octet-stream")],
    [
      "une URL data:",
      () =>
        `data:application/wasm;base64,${Buffer.from(gain).toString("base64")}`,
    ],
  ];
  for (const [name, source] of sources) {
    it(`compile ${name}`, async () => {
      const module = await compileWasm(source());
      expect(WebAssembly.Module.exports(module).length).toBeGreaterThan(0);
    });
  }

  it("rend tel quel un module déjà compilé", async () => {
    const module = await WebAssembly.compile(gain);
    expect(await compileWasm(module)).toBe(module);
  });

  it("nomme la cause d'un refus", async () => {
    await expect(
      compileWasm(wasmResponse("application/wasm", 404)),
    ).rejects.toMatchObject({ reason: "unreachable" });
    await expect(compileWasm(new Uint8Array([1, 2]))).rejects.toMatchObject({
      reason: "wasm-invalid",
    });
  });

  it("laisse passer l'abandon demandé par l'appelant", async () => {
    await expect(
      compileWasm("http://127.0.0.1:9/x.wasm", {
        signal: AbortSignal.abort(),
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("contrat des noyaux audio — gain.wasm versionné", () => {
  const module = new WebAssembly.Module(gain);

  it("n'importe rien", () => {
    expect(WebAssembly.Module.imports(module)).toEqual([]);
  });

  it("traite 8 canaux planaires, au bit près, sans grandir", () => {
    const channels = 8;
    const kernel = createAudioKernel(module, { channels, maxFrames: 1024 });
    kernel.setParameter(0, 0.3);
    kernel.process(1024); // le gain glisse de 1 à 0,3 pendant ce bloc
    const before = kernel.inputs[0]?.buffer.byteLength;
    for (const frames of [1, 127, 128, 1024]) {
      kernel.inputs.forEach((samples, channel) => {
        for (let i = 0; i < frames; i++) samples[i] = Math.sin(i + channel);
      });
      kernel.process(frames);
      kernel.outputs.forEach((samples, channel) => {
        const expected = kernel.inputs[channel]
          ?.subarray(0, frames)
          .map((sample) => sample * Math.fround(0.3));
        expect(samples.subarray(0, frames)).toEqual(expected);
      });
    }
    expect(before).toBeGreaterThan(0);
    expect(kernel.inputs[0]?.buffer.byteLength).toBe(before);
  });

  it("deux instances ne partagent pas leur état", () => {
    const options = { channels: 1, maxFrames: 4 };
    const first = createAudioKernel(module, options);
    const second = createAudioKernel(module, options);
    first.inputs[0]?.fill(1);
    first.process(4);
    second.process(4);
    expect(first.outputs[0]).toEqual(new Float32Array([1, 1, 1, 1]));
    expect(second.outputs[0]).toEqual(new Float32Array(4));
  });

  it("refuse un format hors limites et un bloc trop grand", () => {
    for (const options of [
      { channels: 9, maxFrames: 128 },
      { channels: 0, maxFrames: 128 },
      { channels: 2, maxFrames: 4097 },
    ])
      expect(() => createAudioKernel(module, options)).toThrow(
        /non pris en charge/u,
      );
    const kernel = createAudioKernel(module, { channels: 1, maxFrames: 128 });
    expect(() => kernel.process(129)).toThrow(RangeError);
  });

  it("refuse un module qui importe, ou à qui il manque un export", () => {
    const options = { channels: 1, maxFrames: 128 };
    expect(() => createAudioKernel(IMPORTING, options)).toThrow(/a\.b/u);
    expect(() => createAudioKernel(new Uint8Array(HEADER), options)).toThrow(
      /memory/u,
    );
  });

  it("annonce la version du contrat", () => {
    const { exports } = new WebAssembly.Instance(module);
    const version = exports["abi_version"];
    expect(typeof version === "function" && version()).toBe(AUDIO_KERNEL_ABI);
  });
});

describe("addProcessor", () => {
  function fakeContext(accept: (url: string) => boolean): {
    context: BaseAudioContext;
    calls: string[];
  } {
    const calls: string[] = [];
    const audioWorklet = {
      addModule(url: string): Promise<void> {
        calls.push(url.replace(/^blob:.*/u, "blob:"));
        return accept(url)
          ? Promise.resolve()
          : Promise.reject(new Error("refusé"));
      },
    };
    const context: BaseAudioContext = Object.create(null, {
      audioWorklet: { value: audioWorklet },
    });
    return { context, calls };
  }

  it("charge le fichier une seule fois, repli non touché", async () => {
    const { context, calls } = fakeContext(() => true);
    await Promise.all([
      addProcessor(context, "/a.js", () => ""),
      addProcessor(context, "/a.js", () => ""),
    ]);
    expect(calls).toEqual(["/a.js"]);
  });

  it("passe au repli quand le fichier est refusé", async () => {
    const { context, calls } = fakeContext((url) => url.startsWith("blob:"));
    await addProcessor(context, "/a.js", () => "");
    expect(calls).toEqual(["/a.js", "blob:"]);
  });

  it("dit le refus, et réessaie à l'appel suivant", async () => {
    let open = false;
    const { context } = fakeContext(() => open);
    await expect(addProcessor(context, "/a.js")).rejects.toMatchObject({
      reason: "processor-refused",
    });
    await expect(
      addProcessor(context, "/a.js", () => ""),
    ).rejects.toMatchObject({ reason: "processor-refused" });
    open = true;
    await addProcessor(context, "/a.js");
  });

  it("nomme le contexte non sécurisé", async () => {
    const context: BaseAudioContext = Object.create(null);
    await expect(addProcessor(context, "/a.js")).rejects.toMatchObject({
      reason: "insecure-context",
    });
  });
});
