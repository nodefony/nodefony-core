// Un élément d'une liste, présent ou dit absent : le core compile avec
// `noUncheckedIndexedAccess`, et un banc qui lirait `undefined` rendrait un
// chiffre faux au lieu de tomber.

/** L'élément `i` de `list` ; absent, une erreur qui dit lequel (`what`). */
export function nth<T>(list: ArrayLike<T>, i: number, what: string): T {
  const x = list[i];
  if (x === undefined)
    throw new RangeError(
      `${what} : élément ${String(i)} absent (${String(list.length)} en tout)`,
    );
  return x;
}
