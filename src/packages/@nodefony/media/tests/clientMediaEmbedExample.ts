/**
 * Un second fournisseur du pilote `embed`, pour les tests : un faux lecteur
 * local. Il prouve que le contrat ne doit rien à un site — ses capacités
 * diffèrent exprès de celles du premier (ni position, ni changement de
 * média, aucune condition d'usage).
 */
import type {
  IEmbedProvider,
  IEmbedProviderEntry,
} from "../src/web/sources/index";

/** Ce que le faux lecteur (`benches/embed/player.html`) dit à sa page hôte. */
const isSaid = (
  v: unknown,
): v is { readonly type: string; readonly playing?: boolean } =>
  typeof v === "object" &&
  v !== null &&
  "type" in v &&
  typeof v.type === "string";

/** `playerUrl` : l'adresse du faux lecteur, sur une AUTRE origine que la scène. */
export const exampleProvider = (playerUrl: string): IEmbedProvider => ({
  frameOrigins: [new URL(playerUrl).origin],
  minSize: { width: 100, height: 100 },
  parse(text) {
    const m = /^https:\/\/player\.example\/v\/([a-z\d]+)$/u.exec(text.trim());
    return m?.[1] === undefined ? null : { id: m[1], startS: null };
  },
  mount(media, box, tell) {
    const frame = document.createElement("iframe");
    frame.allow = "autoplay";
    frame.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;border:0";
    let playing = true;
    const { origin } = new URL(playerUrl);
    const onMessage = (e: MessageEvent<unknown>): void => {
      if (e.source !== frame.contentWindow || !isSaid(e.data)) return;
      if (e.data.type !== "state") return;
      playing = e.data.playing === true;
      tell({ type: "status" });
    };
    addEventListener("message", onMessage);
    const order = (cmd: string) => () => {
      frame.contentWindow?.postMessage({ cmd }, origin);
    };
    return new Promise((resolve) => {
      frame.addEventListener(
        "load",
        () => {
          resolve({
            status: () => ({
              state: playing ? "playing" : "paused",
              positionS: null,
              durationS: null,
              live: true,
              title: `Exemple ${media.id}`,
              ad: null,
            }),
            play: order("play"),
            pause: order("pause"),
            // Ce lecteur ne sait ni se déplacer ni changer de média.
            seek: null,
            load: null,
            destroy: () => {
              removeEventListener("message", onMessage);
              frame.remove();
            },
          });
        },
        { once: true },
      );
      frame.src = `${playerUrl}${playerUrl.includes("?") ? "&" : "?"}id=${media.id}`;
      box.append(frame);
    });
  },
});
export const exampleEmbed = (playerUrl: string): IEmbedProviderEntry => ({
  name: "example",
  label: "Exemple",
  // Rien d'interdit : la source prend le type de tranche qu'on lui demande.
  restrictions: {
    noRecording: false,
    noRebroadcast: false,
    noProcessing: false,
    holder: "Exemple",
    terms: "https://player.example/terms",
  },
  load: () => Promise.resolve(exampleProvider(playerUrl)),
});
