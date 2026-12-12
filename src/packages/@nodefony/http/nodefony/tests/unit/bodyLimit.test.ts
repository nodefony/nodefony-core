/// <reference types="node" />
/**
 * #1270 — `BodyLimitStream` : borne un corps lu en flux par l'action.
 */
import { expect } from "vitest";
import { PassThrough } from "node:stream";
import { BodyLimitStream } from "../../src/context/http/bodyLimit";

/** Lit tout le flux ; rend les octets reçus, ou l'erreur levée. */
async function drain(
  stream: BodyLimitStream,
): Promise<{ bytes: number; error: unknown }> {
  let bytes = 0;
  try {
    for await (const chunk of stream) {
      if (chunk instanceof Uint8Array) bytes += chunk.length;
    }
    return { bytes, error: null };
  } catch (error) {
    return { bytes, error };
  }
}

describe("BodyLimitStream", () => {
  it("rend le corps tel quel sous la borne", async () => {
    const source = new PassThrough();
    const limited = new BodyLimitStream(source, 10);
    source.end(Buffer.alloc(10, 1));
    const { bytes, error } = await drain(limited);
    expect(error).to.equal(null);
    expect(bytes).to.equal(10);
  });

  it("au-delà de la borne : 413, source détachée et remise en marche sans lecteur", async () => {
    const source = new PassThrough();
    const limited = new BodyLimitStream(source, 10);
    source.write(Buffer.alloc(8, 1));
    source.write(Buffer.alloc(8, 1));
    const { error } = await drain(limited);
    expect(error).toHaveProperty("code", 413);
    expect(source.listenerCount("data")).to.equal(0);
    expect(source.listenerCount("end")).to.equal(0);
    expect(source.listenerCount("close")).to.equal(0);
    // Le reste du corps est jeté au fil de l'eau, jamais retenu.
    expect(source.readableFlowing).to.equal(true);
    source.end();
  });

  it("action qui abandonne la lecture pendant une contre-pression : la source reprend, le reste est jeté", async () => {
    const source = new PassThrough();
    const limited = new BodyLimitStream(source, 1_000_000);
    // Un bloc plus gros que le tampon de l'enveloppe : la source est suspendue,
    // et l'action abandonne avant de lire — rien ne la relancerait.
    source.write(Buffer.alloc(64 * 1024, 1));
    await new Promise<void>((resolve) =>
      limited.once("readable", () => {
        expect(source.readableFlowing).to.equal(false);
        limited.destroy();
        resolve();
      }),
    );
    expect(source.readableFlowing).to.equal(true);
    expect(source.listenerCount("data")).to.equal(0);
    source.end();
  });

  it("ne touche pas la source tant que l'action ne lit pas", () => {
    const source = new PassThrough();
    new BodyLimitStream(source, 10);
    source.write(Buffer.alloc(4, 1));
    expect(source.readableFlowing).to.equal(null);
    expect(source.listenerCount("data")).to.equal(0);
  });

  it("client parti avant la fin : le flux de l'action échoue au lieu d'attendre", async () => {
    const source = new PassThrough();
    const limited = new BodyLimitStream(source, 100);
    source.write(Buffer.alloc(4, 1));
    setImmediate(() => source.destroy());
    const { error } = await drain(limited);
    expect(error).to.be.instanceOf(Error);
  });
});
