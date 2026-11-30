/**
 * Le chat de l'agent — une conversation, comme un vrai chat : vos messages à
 * droite, ceux de l'agent à gauche, chaque outil qu'il appelle en pastille
 * dépliable, et la zone de saisie en bas. À droite, les « coulisses » : le
 * schéma de ce qui se passe, qui s'anime pendant que l'agent travaille.
 *
 * Tout passe par la socket Nodefony du module : `langchain:ask` porte la
 * question, `langchain:agent` rapporte chaque étape à CETTE page seule. La
 * mémoire de la conversation vit côté serveur (checkpointer LangGraph) :
 * `langchain:reset` en ouvre une nouvelle.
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
import { NODEFONY_LOGO } from "./brand";
import { AgentFlow, type AgentPhase, type IFlowLive } from "./AgentFlow";

/** Un modèle répond en quelques secondes ; une boucle à outils, plus. */
const ASK_TIMEOUT_MS = 120_000;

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

/** Le chat complet : en-tête, fil, saisie, et les coulisses à côté. */
export function AgentChat({ dark }: { dark: boolean }) {
  const socketRef = useRef<NodefonySocket | null>(null);
  const nextId = useRef(0);
  const endRef = useRef<HTMLDivElement | null>(null);
  const [messages, setMessages] = useState<IMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<AgentPhase>("idle");
  const [model, setModel] = useState("…");
  const [backstage, setBackstage] = useState(false);
  const [tools, setTools] = useState<string[]>([]);
  const [stats, setStats] = useState<IStats>(NO_STATS);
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
          if (index < 0) return m;
          const updated = m.tools.slice();
          updated[index] = { ...m.tools[index], result, isError };
          return { ...m, tools: updated };
        });
      }
    });
    void socket
      .connect()
      .then(() => socket.request("langchain:status"))
      .then((status) => {
        setModel(asText(read(status, "model")) || "…");
        const served = read(status, "tools");
        setTools(Array.isArray(served) ? served.map(String) : []);
      })
      .catch(() => setModel("socket indisponible"));
    return off;
  }, []);

  // Le dernier message reste en vue pendant que l'agent écrit.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [messages]);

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
    setMessages((list) => [
      ...list,
      {
        id: nextId.current - 1,
        role: "user",
        text: question,
        tools: [],
        pending: false,
        failure: null,
      },
      {
        id: nextId.current,
        role: "agent",
        text: "",
        tools: [],
        pending: true,
        failure: null,
      },
    ]);
    try {
      const result = await socket.request(
        "langchain:ask",
        { question },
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
      setPhase("answer");
    } catch (error) {
      setPhase("idle");
      const failure = error instanceof Error ? error.message : String(error);
      patchAgent((m) => ({ ...m, pending: false, failure }));
    } finally {
      setBusy(false);
    }
  };

  const reset = async (): Promise<void> => {
    if (busy) return;
    await socketRef.current?.request("langchain:reset").catch(() => null);
    setMessages([]);
    setStats(NO_STATS);
    setPhase("idle");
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
          { label: "mémoire du fil", value: `${stats.questions} question(s)` },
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
    [stats, tools],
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

  return (
    <div className={backstage ? "lc-shell lc-shell-open" : "lc-shell"}>
      <section className="lc-chat" aria-label="Conversation avec l'agent">
        <header className="lc-hero">
          <img src={NODEFONY_LOGO} alt="" width={56} height={56} />
          <h1>Un agent LangChain dans Nodefony</h1>
          <p>
            Nodefony fait le serveur et la gouvernance, LangChain fait l'IA.
          </p>
        </header>

        <ol className="lc-thread" aria-live="polite">
          {messages.map((message) =>
            message.role === "user" ? (
              <li key={message.id} className="lc-msg lc-msg-user">
                <span className="lc-who">Vous</span>
                <p>{message.text}</p>
              </li>
            ) : (
              <li key={message.id} className="lc-msg lc-msg-agent">
                <span className="lc-who">Agent</span>
                {message.tools.map((tool) => (
                  <ToolPill key={tool.id} tool={tool} />
                ))}
                {message.text !== "" && <p>{message.text}</p>}
                {message.pending && message.text === "" && (
                  <p className="lc-typing" aria-label="L'agent réfléchit">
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

        <div className="lc-dock">
          {messages.length === 0 && (
            <div className="lc-examples" role="group" aria-label="Exemples">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  disabled={busy}
                  onClick={() => void send(example)}
                >
                  {example}
                </button>
              ))}
            </div>
          )}
          <form className="lc-composer" onSubmit={onSubmit}>
            <label className="lc-sr" htmlFor="lc-question">
              Question
            </label>
            <textarea
              id="lc-question"
              rows={1}
              value={draft}
              maxLength={2000}
              placeholder="Demande la météo d'une ville…"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
            />
            <button
              type="submit"
              disabled={busy || draft.trim() === ""}
              aria-label="Envoyer"
              title="Envoyer"
            >
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M12 19V5M5 12l7-7 7 7"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </form>
          <p className="lc-meta">
            <span>
              Modèle : <code>{model}</code>
            </span>
            <button
              type="button"
              onClick={() => void reset()}
              disabled={busy || messages.length === 0}
            >
              Nouvelle conversation
            </button>
            <button
              type="button"
              className="lc-backstage-toggle"
              aria-expanded={backstage}
              onClick={() => setBackstage(!backstage)}
            >
              {backstage ? "Masquer les coulisses" : "Voir les coulisses"}
            </button>
          </p>
        </div>
      </section>

      <aside className="lc-backstage" aria-label="Coulisses de l'agent">
        <h2>Coulisses</h2>
        <p className="lc-backstage-lead">
          Ce qui se passe pendant que l'agent répond — clique un bloc pour
          savoir ce qu'il fait.
        </p>
        <AgentFlow phase={phase} model={model} live={live} dark={dark} />
      </aside>
    </div>
  );
}
