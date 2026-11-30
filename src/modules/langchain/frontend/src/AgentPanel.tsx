/**
 * Le panneau de l'agent : une question, et son travail affiché EN DIRECT —
 * le texte qui s'écrit, chaque outil de l'application qu'il appelle, et ce que
 * l'outil a rendu.
 *
 * Tout passe par la socket Nodefony du module : l'action `langchain:ask` porte
 * la question, la notification `langchain:agent` rapporte chaque étape à CETTE
 * page seule.
 */
import { useEffect, useRef, useState, type SubmitEvent } from "react";
import { NodefonySocket } from "nodefony/client";

/** Un modèle local répond en quelques secondes ; une boucle à outils, plus. */
const ASK_TIMEOUT_MS = 120_000;

/** Une étape montrée à l'écran — un appel d'outil, ou son résultat. */
interface IStep {
  id: number;
  kind: "call" | "result";
  name: string;
  text: string;
  isError: boolean;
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

const EXAMPLES = [
  "Quel temps fait-il à Lyon ?",
  "Compare la météo de Brest et de Marseille.",
  "Quel temps fait-il à Tombouctou ?",
] as const;

/** Le panneau : formulaire, étapes de l'agent, réponse. */
export function AgentPanel() {
  const socketRef = useRef<NodefonySocket | null>(null);
  const stepId = useRef(0);
  const [question, setQuestion] = useState<string>(EXAMPLES[0]);
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState<IStep[]>([]);
  const [answer, setAnswer] = useState("");
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    const socket = NodefonySocket.shared({ url: "/api/langchain/realtime" });
    socketRef.current = socket;
    const off = socket.on("langchain:agent", (event: unknown) => {
      const type = read(event, "type");
      if (type === "token") {
        const piece = asText(read(event, "text"));
        setAnswer((previous) => previous + piece);
        return;
      }
      if (type !== "tool-call" && type !== "tool-result") return;
      stepId.current += 1;
      const step: IStep = {
        id: stepId.current,
        kind: type === "tool-call" ? "call" : "result",
        name: asText(read(event, "name")),
        text:
          type === "tool-call"
            ? JSON.stringify(read(event, "args") ?? {})
            : asText(read(event, "text")),
        isError: read(event, "isError") === true,
      };
      setSteps((previous) => [...previous, step]);
    });
    void socket.connect().catch(() => {
      setFailure("La socket de l'agent ne répond pas.");
    });
    return off;
  }, []);

  const ask = async (event: SubmitEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const socket = socketRef.current;
    const text = question.trim();
    if (socket === null || text === "" || busy) return;
    setBusy(true);
    setSteps([]);
    setAnswer("");
    setFailure(null);
    try {
      const result = await socket.request(
        "langchain:ask",
        { question: text },
        ASK_TIMEOUT_MS,
      );
      // La réponse finale fait foi : un modèle qui ne diffuse pas son texte
      // n'aurait rien écrit au fil de l'eau.
      const final = asText(read(result, "text"));
      if (final !== "") setAnswer(final);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="lc-panel" aria-labelledby="lc-title">
      <h2 id="lc-title">Pose une question à l'agent</h2>
      <p className="lc-hint">
        L'agent LangChain vit dans l'application. Il ne voit pas le monde : il
        appelle les outils MCP que l'application lui prête — ici{" "}
        <code>weather</code>.
      </p>
      <form className="lc-form" onSubmit={(event) => void ask(event)}>
        <label className="lc-sr" htmlFor="lc-question">
          Question
        </label>
        <input
          id="lc-question"
          value={question}
          maxLength={2000}
          onChange={(event) => setQuestion(event.target.value)}
          disabled={busy}
        />
        <button type="submit" disabled={busy || question.trim() === ""}>
          {busy ? "L'agent réfléchit…" : "Demander"}
        </button>
      </form>
      <div className="lc-examples" role="group" aria-label="Exemples">
        {EXAMPLES.map((example) => (
          <button
            key={example}
            type="button"
            disabled={busy}
            onClick={() => setQuestion(example)}
          >
            {example}
          </button>
        ))}
      </div>

      {steps.length > 0 && (
        <ol className="lc-steps" aria-label="Outils appelés par l'agent">
          {steps.map((step) => (
            <li
              key={step.id}
              className={step.isError ? "lc-step lc-error" : "lc-step"}
            >
              <span className="lc-kind">
                {step.kind === "call" ? "🔧 appelle" : "↩ rend"}
              </span>{" "}
              <code>{step.name}</code>{" "}
              <code className="lc-data">{step.text}</code>
            </li>
          ))}
        </ol>
      )}

      <div className="lc-answer" aria-live="polite">
        {answer}
      </div>
      {failure !== null && (
        <p className="lc-failure" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}
