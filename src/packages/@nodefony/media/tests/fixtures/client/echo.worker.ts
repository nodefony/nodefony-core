import { compileWasm, MediaRuntimeError } from "../../../src/runtime";
import { double } from "./shared";

/** Un Worker chargé par URL obéit à la politique de SA réponse, pas à celle de la page. */
async function compileHere(): Promise<string> {
  try {
    await compileWasm(new URL("./native/gain.wasm", import.meta.url));
    return "ok";
  } catch (error) {
    return error instanceof MediaRuntimeError ? error.reason : String(error);
  }
}

self.addEventListener("message", (event: MessageEvent<number>) => {
  void Promise.all([import("./lazy"), compileHere()]).then(
    ([{ triple }, wasm]) => {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un Worker répond à sa page : pas de targetOrigin
      self.postMessage([double(event.data), triple(event.data), wasm]);
    },
  );
});
