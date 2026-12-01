/**
 * Le chat de l'agent, mis en page comme un chat d'assistant : à vide, la
 * marque et la saisie au centre de l'écran ; en conversation, une barre fine
 * en haut, le fil qui défile dans sa colonne et la saisie collée dessous. La
 * carte de saisie porte le CHOIX DU MODÈLE (Claude Code, Ollama), en bas à
 * gauche ; un bouton ouvre les « coulisses » — le schéma vivant de l'agent —
 * en panneau latéral.
 *
 * Tout passe par la socket Nodefony du module : `langchain:models` donne le
 * catalogue, `langchain:ask` porte la question et le modèle choisi,
 * `langchain:agent` rapporte chaque étape à CETTE page seule. La mémoire de la
 * conversation vit côté serveur (checkpointer LangGraph) : `langchain:reset`
 * en ouvre une nouvelle.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type SubmitEvent,
} from "react";
import { NodefonySocket } from "nodefony/client";
import {
  IconArrowUp,
  IconChevronDown,
  IconLayoutSidebarRight,
  IconMessagePlus,
  IconX,
} from "@tabler/icons-react";
import { NODEFONY_LOGO } from "./brand";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { AgentFlow, type AgentPhase, type IFlowLive } from "./AgentFlow";

/**
 * Le Markdown de l'agent, listes et tableaux GFM compris. Le HTML brut qu'il
 * écrirait n'est JAMAIS rendu (défaut de react-markdown) : sa sortie reste du
 * texte, jamais du balisage injecté dans la page.
 */
const REMARK_PLUGINS = [remarkGfm];

/** Un tableau trop large défile dans SON cadre, jamais la page entière. */
const MARKDOWN_COMPONENTS: Components = {
  table: ({ children }) => (
    <div className="lc-table">
      <table>{children}</table>
    </div>
  ),
};

/** La taille du contexte rendue par `langchain:ask` (`IAgentContext`). */
interface IContextView {
  messages: number;
  tokens: number;
  estimated: boolean;
  window: number | null;
}

/** Le contexte reçu, relu : un champ absent ou mal formé, et rien ne s'affiche. */
function readContext(value: unknown): IContextView | null {
  const messages = read(value, "messages");
  const tokens = read(value, "tokens");
  if (typeof messages !== "number" || typeof tokens !== "number") return null;
  const window = read(value, "window");
  return {
    messages,
    tokens,
    estimated: read(value, "estimated") === true,
    window: typeof window === "number" && window > 0 ? window : null,
  };
}

/** `4829` → `4,8 k` ; `1000000` → `1 M`. */
const COMPACT = new Intl.NumberFormat("fr-FR", {
  notation: "compact",
  maximumFractionDigits: 1,
});

/** La jauge du contexte, dans la carte de saisie : ce que porte la conversation. */
function ContextGauge({ context }: { context: IContextView | null }) {
  if (context === null) return null;
  const tokens = `${context.estimated ? "≈ " : ""}${COMPACT.format(context.tokens)}`;
  const share =
    context.window === null
      ? null
      : Math.min(1, context.tokens / context.window);
  return (
    <span
      className="lc-context"
      title={
        `Contexte envoyé au modèle à son dernier tour : consigne, outils et ` +
        `${context.messages} messages du fil` +
        (context.estimated
          ? " — estimé : ce modèle ne compte pas ses jetons."
          : ".")
      }
    >
      {share !== null && (
        <span className="lc-context-bar" aria-hidden="true">
          <span style={{ width: `${Math.max(3, share * 100)}%` }} />
        </span>
      )}
      {context.window === null
        ? `${tokens} jetons`
        : `${tokens} / ${COMPACT.format(context.window)} jetons`}
      {" · "}
      {context.messages} messages
    </span>
  );
}

/** Un modèle répond en quelques secondes ; une boucle à outils, plus. */
const ASK_TIMEOUT_MS = 120_000;

/** Le modèle choisi, retenu par CE navigateur (simple confort). */
const MODEL_KEY = "nf-langchain-model";

/** Les fournisseurs, dans l'ordre du sélecteur. */
const PROVIDERS = [
  ["claude-code", "Claude Code"],
  ["ollama", "Ollama"],
] as const;

/** Un modèle du catalogue servi par `langchain:models`. */
interface IModelChoice {
  id: string;
  provider: string;
  name: string;
}

/** Un outil appelé pendant une réponse : ses arguments, puis son résultat. */
interface IToolUse {
  id: number;
  name: string;
  args: string;
  result: string | null;
  isError: boolean;
}

/** Un message du fil. */
interface IMessage {
  id: number;
  role: "user" | "agent";
  text: string;
  tools: IToolUse[];
  pending: boolean;
  failure: string | null;
  /** Le modèle qui a répondu (messages de l'agent). */
  model: string | null;
}

/** Ce qui arrive du réseau n'est pas fiable : on lit, on ne présume pas. */
function read(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value
    ? Reflect.get(value, key)
    : undefined;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Attend que la socket soit OUVERTE. `connect()` seul ne suffit pas : appelé
 * pendant une connexion déjà en cours (double montage de React en
 * développement), il rend la main AVANT l'ouverture, et une requête partie
 * aussitôt échoue.
 */
async function whenConnected(socket: NodefonySocket): Promise<void> {
  await socket.connect();
  if (socket.state === "connected") return;
  await new Promise<void>((resolve, reject) => {
    const off = socket.onState((state) => {
      if (state === "connected") {
        off();
        resolve();
      } else if (state === "error" || state === "disconnected") {
        off();
        reject(new Error(`socket ${state}`));
      }
    });
  });
}

/** Le catalogue reçu, filtré : un modèle mal formé n'est pas proposé. */
function readCatalog(value: unknown): IModelChoice[] {
  const list = read(value, "models");
  if (!Array.isArray(list)) return [];
  return list.flatMap((item: unknown) => {
    const id = asText(read(item, "id"));
    const provider = asText(read(item, "provider"));
    const name = asText(read(item, "name"));
    return id === "" || name === "" ? [] : [{ id, provider, name }];
  });
}

function loadChoice(): string | null {
  try {
    return localStorage.getItem(MODEL_KEY);
  } catch {
    return null;
  }
}

function saveChoice(id: string): void {
  try {
    localStorage.setItem(MODEL_KEY, id);
  } catch {
    // stockage refusé (navigation privée) : le choix vaut pour la page
  }
}

/** `claude-code:haiku` → `Claude Code · haiku`. */
function modelLabel(id: string, models: readonly IModelChoice[]): string {
  const model = models.find((m) => m.id === id);
  if (model === undefined) return id;
  const provider = PROVIDERS.find(([key]) => key === model.provider);
  return `${provider?.[1] ?? model.provider} · ${model.name}`;
}

/** Les arguments d'un appel, lisibles d'un coup d'œil : `Lyon`, `Brest`. */
function argsSummary(args: string): string {
  try {
    const parsed: unknown = JSON.parse(args);
    if (typeof parsed === "object" && parsed !== null) {
      return Object.values(parsed).map(String).join(", ");
    }
  } catch {
    // illisible : on montre tel quel
  }
  return args;
}

/** Les chiffres de la conversation, montrés en direct dans les coulisses. */
interface IStats {
  questions: number;
  toolCalls: number;
  toolErrors: number;
  lastTool: string | null;
  lastToolOk: boolean;
  /** Durée du dernier tour du modèle (sa dernière décision). */
  decisionMs: number | null;
  /** Durée de la dernière réponse complète. */
  answerMs: number | null;
}

const NO_STATS: IStats = {
  questions: 0,
  toolCalls: 0,
  toolErrors: 0,
  lastTool: null,
  lastToolOk: true,
  decisionMs: null,
  answerMs: null,
};

/** `2140` → `2,1 s`. */
function seconds(ms: number | null): string {
  return ms === null ? "—" : `${(ms / 1000).toFixed(1).replace(".", ",")} s`;
}

const EXAMPLES = [
  "Quel temps fait-il à Lyon ?",
  "Compare la météo de Brest et de Marseille.",
  "Quel temps fait-il à Tombouctou ?",
] as const;

/** Une pastille d'outil, dépliable : arguments et résultat. */
function ToolPill({ tool }: { tool: IToolUse }) {
  const state =
    tool.result === null ? "en cours…" : tool.isError ? "échec métier" : "ok";
  return (
    <details className={tool.isError ? "lc-tool lc-tool-error" : "lc-tool"}>
      <summary>
        <span aria-hidden="true">🔧</span> <code>{tool.name}</code>{" "}
        <span className="lc-tool-args">{argsSummary(tool.args)}</span>{" "}
        <span className="lc-tool-state">{state}</span>
      </summary>
      <div className="lc-tool-body">
        <p>Arguments</p>
        <pre>{tool.args}</pre>
        {tool.result !== null && (
          <>
            <p>Résultat rendu au modèle</p>
            <pre>{tool.result}</pre>
          </>
        )}
      </div>
    </details>
  );
}

/** Le sélecteur de modèle, en bas à gauche de la carte de saisie. */
function ModelPicker({
  models,
  value,
  disabled,
  onChange,
}: {
  models: readonly IModelChoice[];
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  if (models.length === 0) {
    return <span className="lc-model lc-model-none">{value}</span>;
  }
  return (
    <label className="lc-model">
      <span className="lc-sr">Modèle</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {PROVIDERS.map(([provider, title]) => {
          const group = models.filter((m) => m.provider === provider);
          return group.length === 0 ? null : (
            <optgroup key={provider} label={title}>
              {group.map((m) => (
                <option key={m.id} value={m.id}>
                  {title} · {m.name}
                </option>
              ))}
            </optgroup>
          );
        })}
      </select>
      <IconChevronDown size={14} aria-hidden="true" />
    </label>
  );
}

/** Le chat complet : barre, fil, saisie, et les coulisses à la demande. */
export function AgentChat({ dark }: { dark: boolean }) {
  const socketRef = useRef<NodefonySocket | null>(null);
  const nextId = useRef(0);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const [messages, setMessages] = useState<IMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<AgentPhase>("idle");
  const [models, setModels] = useState<IModelChoice[]>([]);
  const [model, setModel] = useState("…");
  const [offline, setOffline] = useState(false);
  const [backstage, setBackstage] = useState(false);
  const [tools, setTools] = useState<string[]>([]);
  const [stats, setStats] = useState<IStats>(NO_STATS);
  const [context, setContext] = useState<IContextView | null>(null);
  /** Début de la question en cours, et du tour du modèle en cours. */
  const askStart = useRef(0);
  const turnStart = useRef(0);

  /** Applique un changement au DERNIER message de l'agent. */
  const patchAgent = (patch: (message: IMessage) => IMessage): void => {
    setMessages((list) => {
      const last = list.at(-1);
      if (last?.role !== "agent") return list;
      return [...list.slice(0, -1), patch(last)];
    });
  };

  useEffect(() => {
    const socket = NodefonySocket.shared({ url: "/api/langchain/realtime" });
    socketRef.current = socket;
    const off = socket.on("langchain:agent", (event: unknown) => {
      const type = read(event, "type");
      if (type === "token") {
        const piece = asText(read(event, "text"));
        patchAgent((m) => ({ ...m, text: m.text + piece }));
        return;
      }
      const name = asText(read(event, "name"));
      if (type === "tool-call") {
        setPhase("tool");
        const decisionMs = performance.now() - turnStart.current;
        setStats((s) => ({ ...s, toolCalls: s.toolCalls + 1, decisionMs }));
        nextId.current += 1;
        const tool: IToolUse = {
          id: nextId.current,
          name,
          args: JSON.stringify(read(event, "args") ?? {}),
          result: null,
          isError: false,
        };
        patchAgent((m) => ({ ...m, tools: [...m.tools, tool] }));
      } else if (type === "tool-result") {
        // L'outil a rendu : la main revient au modèle, qui relit le résultat.
        setPhase("model");
        const result = asText(read(event, "text"));
        const isError = read(event, "isError") === true;
        turnStart.current = performance.now();
        setStats((s) => ({
          ...s,
          toolErrors: s.toolErrors + (isError ? 1 : 0),
          lastTool: `${name} ${isError ? "échec" : "ok"}`,
          lastToolOk: !isError,
        }));
        patchAgent((m) => {
          const index = m.tools.findIndex(
            (t) => t.name === name && t.result === null,
          );
          const current = m.tools[index];
          if (current === undefined) return m;
          const updated = m.tools.slice();
          updated[index] = { ...current, result, isError };
          return { ...m, tools: updated };
        });
      }
    });
    // Un montage démonté (double montage de développement) ne touche plus à
    // l'état : seul le dernier fait foi.
    let alive = true;
    void whenConnected(socket)
      .then(() =>
        Promise.all([
          socket.request("langchain:models"),
          socket.request("langchain:status"),
        ]),
      )
      .then(([catalog, status]) => {
        if (!alive) return;
        const list = readCatalog(catalog);
        const stored = loadChoice();
        setModels(list);
        setModel(
          stored !== null && list.some((m) => m.id === stored)
            ? stored
            : asText(read(catalog, "current")) || "…",
        );
        const served = read(status, "tools");
        setTools(Array.isArray(served) ? served.map(String) : []);
      })
      .catch(() => {
        if (alive) setOffline(true);
      });
    return () => {
      alive = false;
      off();
    };
  }, []);

  // Le dernier message reste en vue pendant que l'agent écrit.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [messages]);

  const chooseModel = (id: string): void => {
    setModel(id);
    saveChoice(id);
    inputRef.current?.focus();
  };

  const send = async (text: string): Promise<void> => {
    const socket = socketRef.current;
    const question = text.trim();
    if (socket === null || question === "" || busy) return;
    setBusy(true);
    setDraft("");
    setPhase("model");
    askStart.current = performance.now();
    turnStart.current = askStart.current;
    setStats((s) => ({ ...s, questions: s.questions + 1 }));
    nextId.current += 2;
    // Catalogue pas encore reçu : le serveur prend son modèle par défaut.
    const chosen = models.some((m) => m.id === model) ? model : undefined;
    setMessages((list) => [
      ...list,
      {
        id: nextId.current - 1,
        role: "user",
        text: question,
        tools: [],
        pending: false,
        failure: null,
        model: null,
      },
      {
        id: nextId.current,
        role: "agent",
        text: "",
        tools: [],
        pending: true,
        failure: null,
        model: chosen === undefined ? null : modelLabel(chosen, models),
      },
    ]);
    try {
      const result = await socket.request(
        "langchain:ask",
        chosen === undefined ? { question } : { question, model: chosen },
        ASK_TIMEOUT_MS,
      );
      // La réponse finale fait foi : un modèle qui ne diffuse pas son texte
      // n'aurait rien écrit au fil de l'eau.
      const final = asText(read(result, "text"));
      patchAgent((m) => ({ ...m, text: final || m.text, pending: false }));
      const now = performance.now();
      setStats((s) => ({
        ...s,
        decisionMs: now - turnStart.current,
        answerMs: now - askStart.current,
      }));
      setContext(readContext(read(result, "context")));
      setPhase("answer");
    } catch (error) {
      setPhase("idle");
      const failure = error instanceof Error ? error.message : String(error);
      patchAgent((m) => ({ ...m, pending: false, failure }));
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  const reset = async (): Promise<void> => {
    if (busy) return;
    await socketRef.current?.request("langchain:reset").catch(() => null);
    setMessages([]);
    setStats(NO_STATS);
    setContext(null);
    setPhase("idle");
    inputRef.current?.focus();
  };

  // Les chiffres de chaque bloc des coulisses, recalculés à chaque étape.
  const live = useMemo<Record<string, IFlowLive>>(
    () => ({
      page: {
        metrics: [
          { label: "questions", value: String(stats.questions) },
          { label: "dernière réponse", value: seconds(stats.answerMs) },
        ],
      },
      service: {
        metrics: [{ label: "outils servis", value: tools.join(", ") || "—" }],
      },
      agent: {
        metrics: [
          {
            label: "mémoire du fil",
            value:
              context === null
                ? `${stats.questions} question(s)`
                : `${context.messages} messages`,
          },
          {
            label: "contexte",
            value:
              context === null
                ? "—"
                : `${context.estimated ? "≈ " : ""}${COMPACT.format(context.tokens)} jetons`,
          },
        ],
      },
      model: {
        metrics: [
          { label: "dernière décision", value: seconds(stats.decisionMs) },
        ],
      },
      call: {
        metrics: [
          { label: "appels", value: String(stats.toolCalls) },
          { label: "échecs métier", value: String(stats.toolErrors) },
        ],
        status: stats.toolErrors > 0 ? "warn" : "idle",
      },
      tool: {
        metrics: [{ label: "dernier", value: stats.lastTool ?? "—" }],
        status: stats.lastToolOk ? "idle" : "warn",
      },
    }),
    [stats, tools, context],
  );

  const onSubmit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void send(draft);
  };

  // Entrée envoie, Maj+Entrée va à la ligne — le geste de tout chat.
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void send(draft);
    }
  };

  const empty = messages.length === 0;
  const label = offline ? "socket indisponible" : modelLabel(model, models);

  const composer = (
    <form className="lc-composer" onSubmit={onSubmit}>
      <label className="lc-sr" htmlFor="lc-question">
        Question
      </label>
      <textarea
        id="lc-question"
        ref={inputRef}
        rows={empty ? 2 : 1}
        value={draft}
        maxLength={2000}
        placeholder={
          empty ? "Demande la météo d'une ville…" : "Répondre à l'agent…"
        }
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="lc-composer-row">
        <ModelPicker
          models={models}
          value={offline ? label : model}
          disabled={busy}
          onChange={chooseModel}
        />
        <ContextGauge context={context} />
        <button
          type="submit"
          className="lc-send"
          disabled={busy || draft.trim() === ""}
          aria-label="Envoyer"
          title="Envoyer (Entrée)"
        >
          <IconArrowUp size={18} stroke={2.4} aria-hidden="true" />
        </button>
      </div>
    </form>
  );

  return (
    <div className={backstage ? "lc-shell lc-shell-open" : "lc-shell"}>
      <section className="lc-chat" aria-label="Conversation avec l'agent">
        <header className="lc-chatbar">
          {!empty && (
            <h1 className="lc-chatbar-title">
              <img src={NODEFONY_LOGO} alt="" width={22} height={22} />
              Un agent LangChain dans Nodefony
            </h1>
          )}
          <div className="lc-chatbar-tools">
            {!empty && (
              <button
                type="button"
                className="lc-ghost"
                onClick={() => void reset()}
                disabled={busy}
              >
                <IconMessagePlus size={16} aria-hidden="true" />
                <span className="lc-ghost-text">Nouvelle conversation</span>
              </button>
            )}
            <button
              type="button"
              className="lc-ghost"
              aria-expanded={backstage}
              aria-controls="lc-backstage"
              onClick={() => setBackstage(!backstage)}
            >
              <IconLayoutSidebarRight size={16} aria-hidden="true" />
              <span className="lc-ghost-text">Coulisses</span>
            </button>
          </div>
        </header>

        {empty ? (
          <div className="lc-welcome">
            <img src={NODEFONY_LOGO} alt="" width={52} height={52} />
            <h1>Un agent LangChain dans Nodefony</h1>
            <p className="lc-welcome-lead">
              Nodefony fait le serveur et la gouvernance, LangChain fait l'IA.
            </p>
            {composer}
            <div className="lc-examples" role="group" aria-label="Exemples">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  disabled={busy || offline}
                  onClick={() => void send(example)}
                >
                  {example}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            <div className="lc-scroll">
              <ol className="lc-thread" aria-live="polite">
                {messages.map((message) =>
                  message.role === "user" ? (
                    <li key={message.id} className="lc-msg lc-msg-user">
                      <p>{message.text}</p>
                    </li>
                  ) : (
                    <li key={message.id} className="lc-msg lc-msg-agent">
                      <span className="lc-who">
                        <img
                          src={NODEFONY_LOGO}
                          alt=""
                          width={18}
                          height={18}
                        />
                        Agent
                        {message.model !== null && (
                          <span className="lc-who-model">{message.model}</span>
                        )}
                      </span>
                      {message.tools.map((tool) => (
                        <ToolPill key={tool.id} tool={tool} />
                      ))}
                      {message.text !== "" && (
                        <div className="lc-md">
                          <ReactMarkdown
                            remarkPlugins={REMARK_PLUGINS}
                            components={MARKDOWN_COMPONENTS}
                          >
                            {message.text}
                          </ReactMarkdown>
                        </div>
                      )}
                      {message.pending && message.text === "" && (
                        <p
                          className="lc-typing"
                          role="img"
                          aria-label="L'agent réfléchit"
                        >
                          <span />
                          <span />
                          <span />
                        </p>
                      )}
                      {message.failure !== null && (
                        <p className="lc-failure" role="alert">
                          {message.failure}
                        </p>
                      )}
                    </li>
                  ),
                )}
              </ol>
              <div ref={endRef} />
            </div>
            <div className="lc-dock">
              {composer}
              <p className="lc-note">
                L'agent n'appelle que les outils que vous avez le droit
                d'appeler
                {tools.length > 0 && (
                  <>
                    {" "}
                    : <code>{tools.join(", ")}</code>
                  </>
                )}
                .
              </p>
            </div>
          </>
        )}
      </section>

      {backstage && (
        <aside
          id="lc-backstage"
          className="lc-backstage"
          aria-label="Coulisses de l'agent"
        >
          <header className="lc-backstage-head">
            <h2>Coulisses</h2>
            <button
              type="button"
              className="lc-icon-button"
              onClick={() => setBackstage(false)}
              aria-label="Fermer les coulisses"
              title="Fermer"
            >
              <IconX size={16} aria-hidden="true" />
            </button>
          </header>
          <p className="lc-backstage-lead">
            Ce qui se passe pendant que l'agent répond — clique un bloc pour
            savoir ce qu'il fait.
          </p>
          <AgentFlow phase={phase} model={label} live={live} dark={dark} />
        </aside>
      )}
    </div>
  );
}
