/**
 * `media/web/sources/embed` — le lecteur officiel d'un site, embarqué, comme
 * source de la console (ADR `0034-media-contrat.md`, D28 ; veille
 * `veille-sources-embarquees-2026-12-31.md`).
 *
 * Le lecteur vit dans une SCÈNE : une page de l'application, de la même
 * origine que la console, dans une fenêtre à part, qui ne porte que lui. La
 * scène capture son propre onglet (W3C Screen Capture) : l'image du lecteur
 * et le son de cet onglet seul. Rien n'est extrait du site, rien n'est
 * contourné : ce qui passe est ce que le lecteur montre, publicité comprise.
 *
 * Trois parts : le pilote (`embedDriver`), qui ne connaît aucun site ; un
 * FOURNISSEUR par site ({@link IEmbedProvider}), qui reconnaît ses adresses
 * et monte son lecteur ; la scène (`mountEmbedStage`), qui porte le lecteur
 * et se capture.
 */
import type { SourceKind } from "../../../model/types";
import type {
  IConsoleSource,
  IReloadable,
  ISourceImage,
  SourceLoss,
  SourceTracks,
} from "../types";

/**
 * Ce que les conditions d'un site interdisent de faire de ce que son lecteur
 * montre. La source le DÉCLARE ; l'application décide quoi en faire, en un
 * point. `true` : interdit.
 */
export interface ISourceRestrictions {
  /** Garder une copie (une prise, un enregistrement du mix qui la contient). */
  readonly noRecording: boolean;
  /** Renvoyer vers un public (une diffusion du mix qui la contient). */
  readonly noRebroadcast: boolean;
  /** Transformer le son ou l'image : la source naît alors en `broadcast`, sans autre choix. */
  readonly noProcessing: boolean;
  /** À qui sont ces conditions : « YouTube ». */
  readonly holder: string;
  /** L'adresse du texte. */
  readonly terms: string;
}

/** Ce qu'une adresse désigne chez un fournisseur. Passe de la console à la scène : du JSON, rien d'autre. */
export interface IEmbedMedia {
  /**
   * L'identifiant du média chez le site : même média, même `id`. Sa forme est
   * l'affaire du fournisseur (un code, « chaîne:nom », une adresse entière).
   */
  readonly id: string;
  /** Où commencer, en secondes ; `null` : au début (ou au direct). */
  readonly startS: number | null;
}

/**
 * L'état d'un lecteur embarqué, ramené à cinq mots communs à tous les sites.
 */
export type EmbedPlayerState =
  "idle" | "playing" | "paused" | "buffering" | "ended";
/**
 * Ce que le lecteur dit de lui. `null` : ce lecteur ne le dit pas. `idle` :
 * rien ne joue — ou le lecteur ne dit rien de sa lecture.
 */
export interface IEmbedStatus {
  /** Ce que fait le lecteur. */
  readonly state: EmbedPlayerState;
  /** En secondes. */
  readonly positionS: number | null;
  /** En secondes ; `null` aussi pour un direct. */
  readonly durationS: number | null;
  /** Le média est un direct. */
  readonly live: boolean | null;
  /** Le titre du média. */
  readonly title: string | null;
  /** Une publicité passe (elle est dans l'image et le son, comme le reste). */
  readonly ad: boolean | null;
}
/** Une erreur du lecteur, avec le code du site tel quel. */
export interface IEmbedFault {
  /** Le code du site (« 150 »). */
  readonly code: string;
  /** Ce que la console en retient (`origin` : le site refuse l'embarquement ici). */
  readonly loss: SourceLoss;
  /** Pour la personne ; pas du contrat. */
  readonly message: string;
}

/**
 * Le lecteur monté dans la scène. Tout ce qui n'existe pas chez tous les
 * sites est une CAPACITÉ : `null`, ce lecteur ne sait pas — la personne se
 * sert alors de ses commandes, dans la scène.
 */
export interface IEmbedPlayer {
  /**
   * Rendu tout de suite : un lecteur qui ne répond que par promesse ou par
   * événement garde ici le dernier état qu'il a annoncé.
   */
  readonly status: () => IEmbedStatus;
  /** Lit, ou reprend. */
  readonly play: (() => void) | null;
  /** Met en pause. */
  readonly pause: (() => void) | null;
  /** Va à `seconds`. */
  readonly seek: ((seconds: number) => void) | null;
  /** Un autre média dans le même lecteur, sans le remonter. */
  readonly load: ((media: IEmbedMedia) => void) | null;
  // Une capacité peut dépendre du média (aller à une position : pas dans un
  // direct) : elle est relue à chaque usage, jamais gardée.
  /** Retire le lecteur et tout ce qu'il a posé. */
  readonly destroy: () => void;
}
/** Ce que le lecteur annonce à la scène. */
export type EmbedPlayerEvent =
  | { readonly type: "status" }
  | { readonly type: "fault"; readonly fault: IEmbedFault | null };

/**
 * Le CODE d'un site, chargé à la demande : ses adresses, son lecteur
 * officiel. Il tourne des deux côtés : `parse` dans la console, `mount` dans
 * la scène.
 */
export interface IEmbedProvider {
  /** Les origines que la page de la scène doit autoriser en `frame-src` (CSP Level 3, §6.1.5). */
  readonly frameOrigins: readonly string[];
  /** La plus petite taille que le site admet pour son lecteur, en pixels CSS. */
  readonly minSize: { readonly width: number; readonly height: number };
  /** Le média de cette adresse ; `null` : elle n'est pas de ce site. */
  readonly parse: (url: string) => IEmbedMedia | null;
  /**
   * Monte le lecteur officiel dans `box`, qu'il remplit ; tenue quand il est
   * prêt à recevoir des ordres. Rejetée (`SourceError`) s'il ne se charge pas.
   */
  readonly mount: (
    media: IEmbedMedia,
    box: HTMLElement,
    tell: (event: EmbedPlayerEvent) => void,
  ) => Promise<IEmbedPlayer>;
}
/**
 * Un site, tel qu'on le déclare au pilote et à la scène : ce qu'on sait de lui
 * SANS charger son code — son nom, ses conditions d'usage — et de quoi le
 * charger. Un site qui demande un réglage (un identifiant de lecteur, une
 * clé d'application) s'écrit en fonction qui rend cette fiche.
 */
export interface IEmbedProviderEntry {
  /** En minuscules, stable : il passe dans l'adresse de la scène. */
  readonly name: string;
  /** Le nom du site, à montrer. */
  readonly label: string;
  /** Ce que ses conditions interdisent : lu avant de charger son code. */
  readonly restrictions: ISourceRestrictions;
  /** Charge son code (`import()`). */
  readonly load: () => Promise<IEmbedProvider>;
}

/** Ce qu'on demande pour embarquer un média. */
export interface IEmbedAsk {
  /** L'adresse publique collée, ou celle d'un embarquement. */
  readonly url: string;
  /** Absent : le titre que le lecteur donne, sinon le nom du fournisseur. */
  readonly label?: string | undefined;
  /** `broadcast` par défaut ; ignoré si le fournisseur interdit de transformer. */
  readonly kind?: SourceKind | undefined;
}

/**
 * Pourquoi l'ouverture est refusée, plus finement que `reason` :
 * - `address` : aucun fournisseur ne reconnaît l'adresse (`missing`) ;
 * - `browser` : ce navigateur ne capture pas un onglet avec son son (`unsupported`) ;
 * - `blocked` : la fenêtre de la scène n'a pas pu s'ouvrir (`denied`) ;
 * - `declined` : la personne a refusé le partage (`denied`) ;
 * - `surface` : autre chose que l'onglet de la scène a été choisi (`denied`) ;
 * - `closed` : la scène a été fermée avant la fin (`aborted`) ;
 * - `silent` : la page de la scène n'a pas répondu (`failed`) ;
 * - `player` : le lecteur ne s'est pas monté (`network`, `format`).
 */
export type EmbedRefusal =
  | "address"
  | "browser"
  | "blocked"
  | "declined"
  | "surface"
  | "closed"
  | "silent"
  | "player";

/** Les ordres au lecteur, depuis la console ; `null` : ce lecteur ne sait pas. */
export type EmbedControls = Pick<IEmbedPlayer, "play" | "pause" | "seek">;

/**
 * Une tranche : l'image et le son du lecteur, ensemble. Fermée quand la
 * personne arrête le partage ou ferme la scène : elle seule peut la rouvrir.
 * Une erreur du lecteur la met en `lost` ; `load` change de média sans
 * nouvelle demande au navigateur.
 */
export interface IEmbedSource extends IConsoleSource, IReloadable<IEmbedAsk> {
  /** L'image de l'onglet de la scène. */
  readonly image: ISourceImage;
  /** `null` : le partage a été accordé sans le son de l'onglet. */
  readonly sound: SourceTracks | null;
  /** Les dates d'un lecteur embarqué ne sont pas celles de la console : pas de transport calé. */
  readonly transport: null;
  /** Le `name` de son fournisseur. */
  readonly provider: string;
  /** Le média en cours ; `load` en change. */
  readonly media: IEmbedMedia;
  /**
   * Ce que les conditions du site interdisent : à respecter avant de traiter ou
   * d'enregistrer.
   */
  readonly restrictions: ISourceRestrictions;
  /** L'état du lecteur, relu à chaque lecture ; il change au fait `transport`. */
  readonly status: IEmbedStatus;
  /** Relus à chaque lecture : ils changent avec le média (`load`). */
  readonly controls: EmbedControls;
  /** L'erreur du lecteur en cours ; elle change au fait `state`. */
  readonly fault: IEmbedFault | null;
}

/** Réglages de `embedDriver`. */
export interface IEmbedDriverOptions {
  /**
   * L'adresse de la page de scène de l'application, de la MÊME origine que la
   * console ; cette page appelle `mountEmbedStage` avec les mêmes fournisseurs.
   */
  readonly stageUrl: string;
  /**
   * Les sites acceptés ; la première fiche qui reconnaît l'adresse la prend.
   */
  readonly providers: readonly IEmbedProviderEntry[];
  /** Le nom du type, à l'écran. */
  readonly label?: string | undefined;
  /** Combien de temps attendre la page de la scène, en ms (20 000 par défaut). */
  readonly stageTimeoutMs?: number | undefined;
}
