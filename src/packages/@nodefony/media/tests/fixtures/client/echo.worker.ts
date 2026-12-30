import { double } from "./shared";

self.addEventListener("message", (event: MessageEvent<number>) => {
  void import("./lazy").then(({ triple }) => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un Worker répond à sa page : pas de targetOrigin
    self.postMessage([double(event.data), triple(event.data)]);
  });
});
