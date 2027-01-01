import type { Container } from "nodefony";
import type { IUserProvider } from "@nodefony/user";
import type { IAuditEventDraft } from "../../contracts/IAuditEvent";

/** Part d'un brouillon d'audit qui dit QUI a tenté de s'authentifier. */
export type AuditedIdentity = Pick<IAuditEventDraft, "actor" | "metadata">;

const ANONYMOUS: AuditedIdentity = Object.freeze({ actor: null });

/**
 * Traduit un identifiant SAISI et non prouvé en acteur d'audit : seul un compte
 * existant est nommé.
 *
 * Un identifiant qui ne désigne aucun compte peut être un mot de passe tapé dans
 * le mauvais champ : il n'est jamais recopié. L'événement porte alors `actor: null`
 * et `metadata.identityUnresolved` ; l'IP et l'id de requête restent pour corréler.
 * Un annuaire en panne donne le même résultat : dans le doute, on ne recopie pas.
 *
 * Réservé aux chemins d'ÉCHEC : une lecture de l'annuaire, la même que le compte
 * existe ou non. Audit inactif → aucune lecture. Ne lève jamais.
 *
 * @param container - container du service émetteur.
 * @param resolveUsers - accès à l'annuaire, appelé seulement s'il faut lire.
 * @param identifier - identifiant tel que saisi (`null` ou vide : rien de saisi).
 */
export async function auditedIdentity(
  container: Container | null | undefined,
  resolveUsers: () => IUserProvider,
  identifier: string | null,
): Promise<AuditedIdentity> {
  if (identifier === null || identifier.length === 0) return ANONYMOUS;
  const audit = container?.get("auditService") as
    { isEnabled?: () => boolean } | null | undefined;
  if (!audit || audit.isEnabled?.() === false) return ANONYMOUS;
  try {
    const user = await resolveUsers().loadUserByIdentifier(identifier);
    return { actor: user.identifier };
  } catch {
    return { actor: null, metadata: { identityUnresolved: true } };
  }
}
