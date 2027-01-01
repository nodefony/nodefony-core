/** Les réglages, avec ce que `patch` en change ; une clé `undefined` ne change rien. */
export function patched<S extends object>(settings: S, patch: Partial<S>): S {
  const next = { ...settings };
  for (const key in patch) {
    const value = patch[key];
    if (value !== undefined) next[key] = value;
  }
  return next;
}
