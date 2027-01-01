// Voir upload.page.ts : le socle (upload.core.ts) dans un Worker.
import { createUploader } from "./upload.core";
import type {
  UploadSource,
  IUploader,
  IUploaderOptions,
  UploadPath,
} from "./upload.core";

type Ask =
  | { canvas: OffscreenCanvas; options: IUploaderOptions }
  | { i: number; f: UploadSource }
  | {
      n: number;
      run: UploadPath;
      ms: number;
      finish: boolean;
      onArrival: boolean;
    }
  | { n: number; pixels: UploadPath; i: number };

let uploader: IUploader | null = null;
self.addEventListener("message", (e: MessageEvent<Ask>) => {
  const m = e.data;
  if ("canvas" in m) {
    uploader = createUploader(
      m.canvas,
      (frame) => self.postMessage({ frame }, { transfer: [frame] }),
      m.options,
    );
    return;
  }
  if (uploader === null) return;
  if ("f" in m) uploader.set(m.i, m.f);
  else if ("run" in m)
    void uploader
      .run(m.run, m.ms, m.finish, m.onArrival)
      .then((result) => self.postMessage({ n: m.n, result }, { transfer: [] }));
  else
    void uploader
      .pixels(m.pixels, m.i)
      .then((result) => self.postMessage({ n: m.n, result }, { transfer: [] }));
});
