import type { IComposedMessage } from "../../interfaces/IComposedMessage";
import { NotificationError } from "../errors/NotificationError";
import type { IEmailCheckVerdict } from "./checkEmail";
import type { ITemplatePreview, ITemplateSummary } from "./TemplateComposer";

/** Le contrôle d'un gabarit dans une langue. */
export interface ITemplateCheck {
  /** `nom` ou `module:nom`. */
  readonly ref: string;
  /** Langue rendue ; `null` si le gabarit ne se charge pas du tout. */
  readonly locale: string | null;
  /** Les défauts du courriel rendu ; vide s'il n'a pas pu être rendu. */
  readonly verdicts: readonly IEmailCheckVerdict[];
  /** Pourquoi le gabarit n'a pas pu être rendu (fichier, `preview.json`, variable absente), sinon `null`. */
  readonly error: NotificationError | null;
}

/** Ce que le contrôle lit des gabarits — `TemplateComposer` le fournit. */
export interface ITemplateCheckSource {
  list(): Promise<ITemplateSummary[]>;
  preview(ref: string, locale?: string | null): Promise<ITemplatePreview>;
}

/** Restriction du contrôle à un gabarit et/ou à une langue. */
export interface ITemplateCheckFilter {
  readonly template?: string | null;
  readonly locale?: string | null;
}

/**
 * Contrôle des gabarits de courriel, chacun dans chacune de ses langues, rendu
 * avec ses données d'exemple (`preview.json`) — par le même chemin que
 * l'aperçu, donc que l'envoi. Un gabarit qui ne se rend pas est un résultat
 * (son erreur), jamais une exception qui cacherait les suivants.
 *
 * @param source - le composeur.
 * @param check - le contrôle d'un courriel rendu (dégradations de l'application comprises).
 * @param filter - un gabarit, une langue ; absent = tous.
 * @returns un résultat par gabarit et par langue, dans l'ordre de la liste.
 */
export async function checkTemplates(
  source: ITemplateCheckSource,
  check: (message: IComposedMessage) => IEmailCheckVerdict[],
  filter: ITemplateCheckFilter = {},
): Promise<ITemplateCheck[]> {
  const wanted = filter.locale ?? null;
  const out: ITemplateCheck[] = [];
  const failed = (
    ref: string,
    locale: string | null,
    error: NotificationError,
  ) => out.push({ ref, locale, verdicts: [], error });
  const listed = await source.list();
  const named = filter.template ?? null;
  // Un gabarit nommé prend ses langues dans la liste — jamais d'un aperçu dans
  // la langue de l'application, qu'il n'a peut-être pas. Absent de la liste :
  // l'aperçu dans la langue demandée dit pourquoi (introuvable, nom invalide).
  const summaries: readonly ITemplateSummary[] =
    named === null
      ? listed
      : [
          listed.find((summary) => summary.ref === named) ?? {
            ref: named,
            locales: [wanted ?? ""],
            error: null,
          },
        ];
  for (const summary of summaries) {
    if (summary.error !== null) {
      failed(summary.ref, null, summary.error);
      continue;
    }
    const locales: readonly string[] =
      wanted === null ? summary.locales : [wanted];
    try {
      for (const locale of locales) {
        const preview = await source.preview(summary.ref, locale);
        if (preview.message === null) {
          failed(
            summary.ref,
            preview.locale,
            preview.error ??
              new NotificationError(
                `gabarit « ${summary.ref} » : rien à contrôler`,
                "NOTIFICATION_TEMPLATE_INVALID",
              ),
          );
        } else {
          out.push({
            ref: summary.ref,
            locale: preview.locale,
            verdicts: check(preview.message),
            error: null,
          });
        }
      }
    } catch (error) {
      if (!(error instanceof NotificationError)) throw error;
      failed(summary.ref, wanted, error);
    }
  }
  return out;
}
