/**
 * `media/generate` — les sources générées (ADR `0034-media-contrat.md`, D19) :
 * la mire de barres en Y'CbCr (SMPTE RP 219-1, UER 100/0/75/0) et le son
 * d'alignement (UER R 68, R 49, Tech 3304 ; SMPTE RP 155). Isomorphe, des
 * tableaux typés et rien d'autre : la page, le Worker du mélangeur ou un
 * serveur l'emploient de même.
 */
export * from "./errors";
export * from "./look";
export * from "./bars";
export * from "./pluge";
export * from "./lineup";
export * from "./noise";
