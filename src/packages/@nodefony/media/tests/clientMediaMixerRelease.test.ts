/**
 * Ce que le rendu WebGL du mélangeur d'images REND une fois détruit : chaque
 * objet supprimé, le contexte aussi. Sans navigateur : un WebGL factice. Le
 * vrai Chrome est dans `clientMediaMixerContextChrome.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRenderer } from "../src/web/mixer/gl";

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- le type visé est le seul sens de l'appel
const as = <T>(v: unknown): T => v as T;

/** Un WebGL 2 factice : il compte ce qui est créé, supprimé, perdu. */
function countedGl() {
  const count = { shaders: 0, programs: 0, textures: 0, buffers: 0, lost: 0 };
  const flags = { compiles: true, throws: false };
  class Gl {
    readonly COMPILE_STATUS = 1;
    readonly LINK_STATUS = 2;
    createShader() {
      count.shaders++;
      return {};
    }
    deleteShader() {
      count.shaders--;
    }
    createProgram() {
      count.programs++;
      return {};
    }
    deleteProgram() {
      count.programs--;
    }
    createTexture() {
      count.textures++;
      return {};
    }
    deleteTexture() {
      count.textures--;
    }
    createBuffer() {
      count.buffers++;
      return {};
    }
    deleteBuffer() {
      count.buffers--;
    }
    getShaderParameter() {
      return flags.compiles;
    }
    getProgramParameter() {
      return true;
    }
    getShaderInfoLog() {
      return "refusé";
    }
    getExtension() {
      return { loseContext: () => count.lost++ };
    }
    texImage2D(...args: readonly unknown[]) {
      // Six arguments : l'image d'une source (neuf : des points).
      if (flags.throws && args.length === 6) throw new Error("envoi refusé");
    }
  }
  const quiet = [
    "shaderSource compileShader attachShader bindAttribLocation linkProgram",
    "useProgram getUniformLocation uniform1i uniform1f uniform2f uniform4fv",
    "bindBuffer bufferData enableVertexAttribArray vertexAttribPointer",
    "blendFunc viewport bindTexture texParameteri activeTexture drawArrays deleteFramebuffer",
  ].flatMap((l) => l.split(" "));
  for (const name of quiet)
    Object.defineProperty(Gl.prototype, name, { value: () => null });
  class Canvas extends EventTarget {
    readonly width = 1920;
    readonly height = 1080;
    readonly #gl = new Gl();
    getContext() {
      return this.#gl;
    }
  }
  vi.stubGlobal("WebGL2RenderingContext", Gl);
  vi.stubGlobal("OffscreenCanvas", Canvas);
  return { count, flags, canvas: () => as<OffscreenCanvas>(new Canvas()) };
}

describe("mélangeur — ce que le rendu WebGL rend", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("détruit : tout est supprimé, et le contexte rendu sans attendre le ramasse-miettes", () => {
    const b = countedGl();
    const r = createRenderer(b.canvas());
    r?.upload("a", as<VideoFrame>({}), 640, 360);
    r?.destroy();
    expect(b.count).toEqual({
      shaders: 0,
      programs: 0,
      textures: 0,
      buffers: 0,
      lost: 1,
    });
  });

  it("un canvas de la page garde son contexte : rebranché, il sert encore", () => {
    const b = countedGl();
    const canvas = Object.assign(b.canvas(), { style: {} });
    createRenderer(canvas)?.destroy();
    expect(b.count.lost).toBe(0);
  });
});
