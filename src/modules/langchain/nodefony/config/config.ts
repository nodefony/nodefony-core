import { z } from "zod";

/**
 * @nodefony/langchain — CONFIGURATION DU MODULE (schéma Zod = source unique).
 *
 * ⭐ TL;DR : CE SCHÉMA EST LA CONFIG. Chaque `.default(...)` est la valeur d'usine ;
 * changer un défaut du module = ÉDITER ICI (et nulle part ailleurs). L'app, elle,
 * ne surcharge que ses écarts, via `use("@nodefony/langchain", { … })`.
 *
 * RÈGLE D'OR (ADR-0006) : ce fichier porte le schéma commenté (type + validation +
 * défaut + doc) ET matérialise les défauts par `parse({})`. Le builder
 * (`defineLangchainConfig`) importe le schéma d'ici et ne retape aucune valeur —
 * un défaut écrit à deux endroits finit toujours par diverger.
 *
 * SURCHARGE (précédence croissante) :
 *   • défauts du schéma (ce fichier) ;
 *   • app : `use("@nodefony/langchain", { … })` dans `nodefony.config.ts` ;
 *   • déploiement : un NOM COURT, si le champ en déclare un — `.meta({ env: "NF_LANGCHAIN_MODEL" })`
 *     sur le champ suffit : le Kernel l'applique, `nodefony env` et `.env.example`
 *     le montrent. C'est le contrat de PRODUCTION (nom stable, documenté) ;
 *   • banc, dépannage : `NF__LANGCHAIN__<CHEMIN>=valeur` (override générique, `__` = niveau).
 *
 * Le schéma reste **PUR** : aucune lecture de `process.env`, aucun accès au kernel
 * (il est évalué à l'import — le kernel n'existe pas encore).
 *
 * Champ sensible (clé, mot de passe) → `.meta({ secret: true })` EN DERNIER de la
 * chaîne : chaque méthode zod clone, une `.default()` posée après `.meta()` perdrait
 * la métadonnée. Ces flags ressortent dans le JSON Schema lu par Studio.
 */
/**
 * ⚠️ `strictObject`, et non `object` : une clé INCONNUE doit être REFUSÉE, pas
 * retirée en silence. C'est le défaut par défaut de Zod, et il coûte cher —
 * `use("@nodefony/langchain", { gretting: "…" })` produisait une application qui
 * démarre en IGNORANT ce que l'utilisateur a écrit, sans un mot. Le typage du
 * registre `NodefonyModuleConfig` attrape la faute de frappe à la COMPILATION ;
 * ceci l'attrape au DÉMARRAGE, pour tout ce qui contourne le compilateur — une
 * config chargée d'un fichier, un `as never`, un override d'environnement.
 */
export const langchainConfigSchema = z.strictObject({
  /** Interrupteur du module — l'app peut le charger sans l'activer. */
  enabled: z
    .boolean()
    .default(true)
    .describe("Active les fonctionnalités du module langchain"),

  /**
   * Qui fait le cerveau de l'agent : Ollama en local (défaut, sans clé), ou
   * Claude Code (`claude -p`, installé et connecté sur le poste — mode de
   * développement). L'agent, ses outils et la page ne changent pas.
   *
   * ⚠️ `claude-code` jamais en production : les conditions d'Anthropic
   * interdisent de servir les demandes d'autres personnes par un abonnement
   * claude.ai — un produit utilise une clé d'API (voir `ClaudeCodeChatModel`).
   */
  provider: z
    .enum(["ollama", "claude-code"])
    .default("ollama")
    .describe(
      "Modèle de l'agent : `ollama` (local) ou `claude-code` (`claude -p`). " +
        "Env `NF_LANGCHAIN_PROVIDER`.",
    )
    .meta({ env: "NF_LANGCHAIN_PROVIDER" }),

  /** Modèle Claude quand `provider` vaut `claude-code` — alias ou nom complet. */
  claudeModel: z
    .string()
    .min(1)
    .default("haiku")
    .describe(
      "Modèle Claude interrogé par `claude -p` (`haiku`, `sonnet`…). " +
        "Env `NF_LANGCHAIN_CLAUDE_MODEL`.",
    )
    .meta({ env: "NF_LANGCHAIN_CLAUDE_MODEL" }),

  /**
   * Les modèles Claude Code proposés dans le sélecteur de la page — la liste
   * PERMISE : un client ne peut pas en demander un autre.
   */
  claudeModels: z
    .array(z.string().min(1))
    .min(1)
    .default(["haiku", "sonnet"])
    .describe("Modèles Claude Code proposés au choix (alias ou noms)."),

  /**
   * Propose les modèles Ollama INSTALLÉS qui savent appeler un outil
   * (capacité constatée par `/api/show`). `false` : seul `model` est proposé.
   */
  ollamaDiscovery: z
    .boolean()
    .default(true)
    .describe(
      "Découvre les modèles Ollama installés capables d'appeler un outil.",
    ),

  /** L'exécutable Claude Code — à changer s'il n'est pas dans le `PATH`. */
  claudeCommand: z
    .string()
    .min(1)
    .default("claude")
    .describe("Exécutable Claude Code lancé par le provider `claude-code`."),

  /**
   * Les outils MCP d'AUTRES modules que l'agent peut appeler, nommés un par un
   * (`["nodefony_inspect"]` : celui du devkit). Vide par défaut : l'agent ne
   * voit que les outils de son module. Jamais « tous » : 13 outils et ~3 500
   * jetons de définitions faisaient taire un modèle local.
   *
   * ⚠️ Un outil ouvert ici est servi à QUICONQUE parle à l'agent, sous la seule
   * règle des scopes de l'outil. Une protection de PORTE n'est pas rejouée :
   * la porte du devkit n'accepte qu'un appelant local, l'agent, lui, répond à
   * la page — qui peut être jointe de loin.
   *
   * Un nom qu'aucun module chargé ne déclare (le devkit est absent en
   * production) est signalé au journal, jamais fatal.
   */
  tools: z
    .array(z.string().min(1))
    .default([])
    .describe(
      "Outils MCP d'autres modules ouverts à l'agent, nommés un par un (ex. nodefony_inspect).",
    ),

  /**
   * Le modèle servi par Ollama, en local, sans clé. Un modèle qui sait appeler
   * des outils est requis : `llama3.2` le fait (3B, tient sur un processeur).
   */
  model: z
    .string()
    .min(1)
    .default("llama3.2:latest")
    .describe(
      "Modèle Ollama interrogé par l'agent — il doit savoir appeler des outils. " +
        "Env `NF_LANGCHAIN_MODEL`.",
    )
    .meta({ env: "NF_LANGCHAIN_MODEL" }),

  /** Où joindre Ollama — le port par défaut de son installation locale. */
  ollamaUrl: z
    .url()
    .default("http://127.0.0.1:11434")
    .describe("URL du serveur Ollama. Env `NF_LANGCHAIN_OLLAMA_URL`.")
    .meta({ env: "NF_LANGCHAIN_OLLAMA_URL" }),

  /** 0 = les réponses les plus stables : une démonstration doit se rejouer. */
  temperature: z
    .number()
    .min(0)
    .max(2)
    .default(0)
    .describe("Température du modèle (0 = réponses les plus reproductibles)."),

  /**
   * La consigne permanente. Elle ne GARANTIT rien — un petit modèle appelle
   * parfois un outil sans raison : ce qui doit être garanti (qui a droit à
   * quel outil) vit dans le code, à la collecte des outils.
   */
  systemPrompt: z
    .string()
    .min(1)
    .default(
      "Tu es l'assistant d'une application Nodefony. Réponds en français, " +
        "brièvement. Ne te sers d'un outil que si la question l'exige.",
    )
    .describe("Consigne permanente donnée au modèle."),
});

/** Config telle que l'APP l'écrit dans `use()` — tous les champs optionnels. */
export type ILangchainConfigInput = z.input<typeof langchainConfigSchema>;

/** Config telle que le CODE la lit — défauts appliqués, rien d'optionnel. */
export type ILangchainConfig = z.output<typeof langchainConfigSchema>;

/**
 * Défauts matérialisés (passés au `super()` du Module), et la ZONE du module
 * posée chez `@nodefony/security` (`module-security`, consommée par le Kernel
 * avant la validation du schéma).
 *
 * 🔴 Sans zone, la poignée de main de la socket ne lit JAMAIS la session :
 * `this.user` vaut `null` même connecté, et l'agent sert tout le monde comme
 * un anonyme — un outil qui exige un rôle (`nodefony_inspect` sur les routes)
 * refusait l'administrateur. Mode « first » : la session identifie qui en a
 * une, l'anonyme passe toujours. La porte `/langchain/mcp` reste HORS zone :
 * elle est son propre mécanisme d'accès.
 */
const defaults = {
  ...langchainConfigSchema.parse({}),
  "module-security": {
    areas: {
      langchain: {
        pattern: "^/api/langchain/",
        authenticators: ["session", "anonymous"],
      },
    },
  },
};

export default defaults;
