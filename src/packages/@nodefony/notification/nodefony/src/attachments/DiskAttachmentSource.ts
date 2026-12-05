import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import path from "node:path";
import type {
  IAttachmentReadOptions,
  IAttachmentSource,
} from "../../interfaces/IAttachmentSource";
import { isObject } from "../Notifier";
import { NotificationError } from "../errors/NotificationError";

/** Nom du lecteur disque livré par le module, au registre des lecteurs. */
export const DISK_ATTACHMENT_SOURCE = "disk";

/**
 * Vrai si `target` est STRICTEMENT sous `root` — chemins déjà absolus et
 * normalisés. La racine elle-même n'est pas une pièce. Grammaire injectable
 * (`path.win32`) : un autre lecteur (`D:`) donne un chemin relatif absolu,
 * refusé.
 *
 * @param root - racine absolue.
 * @param target - chemin absolu à contrôler.
 * @param paths - grammaire des chemins ; celle de la plateforme par défaut.
 */
export function isInsideRoot(
  root: string,
  target: string,
  paths: typeof path = path,
): boolean {
  const relative = paths.relative(root, target);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${paths.sep}`) &&
    !paths.isAbsolute(relative)
  );
}

/** Erreur système d'un fichier qui n'existe pas (ou d'un dossier attendu qui est un fichier). */
function isMissing(error: unknown): boolean {
  return (
    isObject(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

/**
 * Erreur d'OUVERTURE qui vaut pièce absente : disparue entre `realpath` et
 * `open`, remplacée par un lien (`ELOOP`, refusé par `O_NOFOLLOW`), ou dossier
 * (`EISDIR`, que Windows rend à l'ouverture là où POSIX ouvre).
 */
function isUnreadable(error: unknown): boolean {
  return (
    isMissing(error) ||
    (isObject(error) && (error.code === "ELOOP" || error.code === "EISDIR"))
  );
}

/**
 * `O_NOFOLLOW` quand le système le fournit — CONSTATÉ, pas déduit de la
 * plateforme : Windows ne le définit pas, et ses liens exigent un droit que
 * l'application n'a pas d'ordinaire.
 */
const flag: unknown = Reflect.get(constants, "O_NOFOLLOW");
const OPEN_FLAGS = constants.O_RDONLY | (typeof flag === "number" ? flag : 0);

/**
 * Lecteur de pièces jointes sur un disque — local, ou partagé entre les pods
 * (NFS, volume) : une clé est un chemin RELATIF à la racine déclarée, relu au
 * moment de l'envoi (ADR-0031 N13-D1).
 *
 * - Une clé qui sort de la racine (`../`, chemin absolu, autre lecteur sous
 *   Windows) est refusée au DÉPÔT par {@link DiskAttachmentSource.check}.
 * - Un lien symbolique qui mène hors de la racine se lit comme une pièce
 *   absente : l'appartenance se contrôle sur le chemin RÉEL.
 * - La taille se lit avant le contenu : jamais plus de `maxBytes + 1` octets en
 *   mémoire, même derrière une clé qui désigne une vidéo de 2 Go (S-notif-34).
 * - Racine introuvable (volume non monté) → exception, donc nouvel essai.
 *
 * Inscrit par le module sous le nom `disk` quand
 * `notification.mail.attachments.root` est posé ; une application en inscrit
 * d'autres sous ses propres noms.
 *
 * @example
 * ```ts
 * notifications.registerAttachmentSource(
 *   new DiskAttachmentSource("/srv/archives", "archives"),
 * );
 * ```
 */
export class DiskAttachmentSource implements IAttachmentSource {
  readonly name: string;
  readonly #root: string;
  #realRoot: Promise<string> | null = null;

  /**
   * @param root - racine ; relative, elle se résout depuis le dossier courant.
   * @param name - nom du lecteur au registre (`disk` par défaut).
   */
  constructor(root: string, name: string = DISK_ATTACHMENT_SOURCE) {
    this.name = name;
    this.#root = path.resolve(root);
  }

  /** {@inheritDoc IAttachmentSource.check} */
  check(key: string): void {
    if (!this.#accepts(key)) {
      throw new NotificationError(
        `pièce jointe : la clé sort de la racine du lecteur « ${this.name} »`,
        "NOTIFICATION_ATTACHMENT_KEY_REFUSED",
        { source: this.name },
      );
    }
  }

  /** {@inheritDoc IAttachmentSource.read} */
  async read(
    key: string,
    { maxBytes }: IAttachmentReadOptions,
  ): Promise<Uint8Array | null> {
    if (!this.#accepts(key)) return null;
    // La racine d'abord : un volume non monté est une panne (réessai), pas une
    // pièce absente.
    const root = await this.#resolveRoot();
    let real: string;
    try {
      real = await realpath(path.resolve(this.#root, key));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    if (!isInsideRoot(root, real)) return null;
    // Ouvrir PUIS constater, sur le descripteur : nature et taille sont celles
    // du fichier qu'on lit, jamais celles d'un chemin qui a pu changer entre
    // deux appels (CWE-367). Le chemin ouvert est le chemin réel, contrôlé.
    let handle;
    try {
      handle = await open(real, OPEN_FLAGS);
    } catch (error) {
      if (isUnreadable(error)) return null;
      throw error;
    }
    try {
      const info = await handle.stat();
      if (!info.isFile()) return null;
      // Un octet de plus que permis : de quoi constater qu'une pièce est trop
      // grosse — ou qu'elle grossit pendant la lecture — sans la lire entière.
      const capacity = Math.min(info.size, maxBytes) + 1;
      const buffer = Buffer.allocUnsafe(capacity);
      let filled = 0;
      while (filled < capacity) {
        const { bytesRead } = await handle.read(
          buffer,
          filled,
          capacity - filled,
          filled,
        );
        if (bytesRead === 0) break;
        filled += bytesRead;
      }
      return buffer.subarray(0, filled);
    } finally {
      await handle.close();
    }
  }

  /** Clé lisible : non vide, sans octet nul, sous la racine après normalisation. */
  #accepts(key: string): boolean {
    return (
      key.length > 0 &&
      !key.includes("\0") &&
      isInsideRoot(this.#root, path.resolve(this.#root, key))
    );
  }

  /** Chemin réel de la racine, calculé une fois ; un échec se retente au prochain essai. */
  async #resolveRoot(): Promise<string> {
    const pending = (this.#realRoot ??= realpath(this.#root));
    try {
      return await pending;
    } catch (error) {
      this.#realRoot = null;
      throw error;
    }
  }
}
