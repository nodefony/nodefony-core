/**
 * Les captures ouvertes dans la page. WebKit n'en tient qu'UNE par type : une
 * seconde couperait la première, à l'antenne peut-être. Interne : personne
 * d'autre ne doit pouvoir l'écrire.
 */
export const captures = { mic: 0, camera: 0 };
