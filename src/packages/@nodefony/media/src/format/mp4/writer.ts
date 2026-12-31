import { viewOf } from "../core/bytes";

/** Un tampon qui grandit, et les boîtes qu'on y écrit. */
export class Writer {
  #bytes = new Uint8Array(1024);
  #view = viewOf(this.#bytes);
  length = 0;

  /** Réserve `count` octets et rend leur adresse — à prendre AVANT de toucher à la vue, qu'un agrandissement remplace. */
  #room(count: number): number {
    const at = this.length;
    if (at + count > this.#bytes.length) {
      const grown = new Uint8Array(
        Math.max(at + count, this.#bytes.length * 2),
      );
      grown.set(this.#bytes);
      this.#bytes = grown;
      this.#view = viewOf(grown);
    }
    this.length += count;
    return at;
  }
  u8(value: number): this {
    const at = this.#room(1);
    this.#view.setUint8(at, value);
    return this;
  }
  u16(value: number): this {
    const at = this.#room(2);
    this.#view.setUint16(at, value);
    return this;
  }
  u32(value: number): this {
    const at = this.#room(4);
    this.#view.setUint32(at, value >>> 0);
    return this;
  }
  u64(value: number): this {
    return this.u32(Math.floor(value / 2 ** 32)).u32(value % 2 ** 32);
  }
  zeros(count: number): this {
    this.#room(count);
    return this;
  }
  bytes(value: Uint8Array): this {
    const at = this.#room(value.length);
    this.#bytes.set(value, at);
    return this;
  }
  /** Du texte en UTF-8, sans terminaison. */
  text(value: string): this {
    return this.bytes(new TextEncoder().encode(value));
  }
  /** Écrit une valeur de 32 bits à une adresse déjà écrite. */
  patch(at: number, value: number): void {
    this.#view.setUint32(at, value);
  }
  box(type: string, body: () => void): this {
    const at = this.length;
    this.u32(0).text(type);
    body();
    this.patch(at, this.length - at);
    return this;
  }
  /** Une boîte complète : version et drapeaux devant son contenu. */
  full(type: string, version: number, flags: number, body: () => void): this {
    return this.box(type, () => {
      this.u32(version * 2 ** 24 + flags);
      body();
    });
  }
  done(): Uint8Array<ArrayBuffer> {
    return this.#bytes.subarray(0, this.length);
  }
}
