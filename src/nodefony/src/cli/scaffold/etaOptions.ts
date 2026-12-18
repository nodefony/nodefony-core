/**
 * Options du moteur de gabarits, **écrites une seule fois** : sept rendus les
 * instanciaient à l'identique, et une divergence entre deux d'entre eux serait
 * passée inaperçue jusqu'au fichier produit.
 *
 * - `autoEscape: false` — on génère du CODE, pas du HTML : échapper les entités
 *   corromprait chaque fichier.
 * - `useWith: false` + `varName: "it"` — accès strict par `it.`, aucune variable
 *   implicite.
 * - `autoTrim: false` — **le défaut d'eta AVALE la ligne vide qui suit une
 *   balise en fin de ligne.** Un `# <%= it.appName %>` suivi d'une ligne vide et
 *   d'un paragraphe rendait le titre COLLÉ au paragraphe ; et en markdown, un
 *   paragraphe qui suit une liste sans ligne vide devient une continuation de la
 *   dernière puce. Le rendu n'était donc pas seulement mal formaté, il était mal
 *   STRUCTURÉ — et le formateur que l'application embarque le refusait. Ce que
 *   le gabarit écrit est ce qui sort.
 */
export const ETA_OPTIONS = {
  useWith: false,
  varName: "it",
  autoEscape: false,
  autoTrim: false,
} as const;
