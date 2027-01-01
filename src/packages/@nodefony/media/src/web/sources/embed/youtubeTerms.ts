import type { ISourceRestrictions } from "./types";

/**
 * Ce que YouTube interdit de faire de ce que son lecteur montre — YouTube API
 * Services, Developer Policies
 * (<https://developers.google.com/youtube/terms/developer-policies>) :
 * - III.E.1.a : « download, import, backup, cache, or store copies of
 *   YouTube audiovisual content without YouTube's prior written approval » ;
 * - III.G.1.a : « redistribute, or sublicense all or any portion of YouTube
 *   API Services, including YouTube audiovisual content » ;
 * - III.I.7 : « separate, isolate, or modify the audio or video components
 *   of any YouTube audiovisual content ».
 */
export const YOUTUBE_RESTRICTIONS: ISourceRestrictions = {
  noRecording: true,
  noRebroadcast: true,
  noProcessing: true,
  holder: "YouTube",
  terms: "https://developers.google.com/youtube/terms/developer-policies",
};
