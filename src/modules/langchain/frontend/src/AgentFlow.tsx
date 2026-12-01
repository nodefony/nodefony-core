/**
 * Les « coulisses » de l'agent — ce qui se passe entre la page et l'outil, en
 * DIRECT : le bloc en cours s'allume et pulse, chaque bloc porte ses chiffres
 * (durée du modèle, appels d'outil, dernier résultat), et un clic dit son rôle
 * et son fichier.
 *
 * Même langage visuel que les graphes vivants de la console d'administration
 * (`FlowGraph` de Studio) : React Flow, mise en page automatique par dagre,
 * cartes teintées à leur couleur avec icône, voyant d'état, liens colorés,
 * mini-carte et plein écran. Le composant de Studio n'est pas réutilisable
 * ici (Mantine, non exporté) : c'est son DESSIN qui est repris.
 *
 * La molette fait défiler la PAGE, jamais le schéma — une zone qui retient la
 * molette piège le lecteur.
 */
import {
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import dagre from "dagre";
import {
  IconArrowsMaximize,
  IconBrain,
  IconBrowser,
  IconCloudRain,
  IconDoorEnter,
  IconPlugConnected,
  IconRoute,
  IconRobot,
  IconShieldCheck,
  IconTerminal2,
  IconX,
} from "@tabler/icons-react";

/** Où en est l'agent — ce qui décide de ce qui s'allume. */
export type AgentPhase = "idle" | "model" | "tool" | "answer";

/** Une ligne de chiffres sous un bloc. */
export interface IFlowMetric {
  label: string;
  value: string;
}

/** Ce que le chat sait d'un bloc, en direct. */
export interface IFlowLive {
  metrics?: readonly IFlowMetric[] | undefined;
  status?: "ok" | "warn" | "idle" | undefined;
}

/** Ce qu'un bloc dit de lui. */
interface IBlock {
  id: string;
  title: string;
  sub: string;
  icon: ReactNode;
  /** Couleur d'accent — une valeur CSS (variable du thème ou teinte fixe). */
  color: string;
  role: string;
  file: string;
  outside?: boolean;
}

const VIOLET = "#8b5cf6";
const ORANGE = "#f59e0b";
const SLATE = "#64748b";

const BLOCKS: readonly IBlock[] = [
  {
    id: "page",
    title: "Page",
    sub: "ce chat",
    icon: <IconBrowser size={18} />,
    color: "var(--blue)",
    role: "Pose la question et affiche le travail de l'agent au fil de l'eau.",
    file: "frontend/src/AgentChat.tsx",
  },
  {
    id: "socket",
    title: "Socket Nodefony",
    sub: "langchain:ask · langchain:agent",
    icon: <IconPlugConnected size={18} />,
    color: "var(--cyan)",
    role: "L'action porte la question ; la notification rapporte chaque étape à CETTE page seule. Le fil de la conversation est lié à la connexion.",
    file: "nodefony/controllers/LangchainController.ts",
  },
  {
    id: "service",
    title: "Gouvernance",
    sub: "collectMcpTools(appelant)",
    icon: <IconShieldCheck size={18} />,
    color: "var(--green)",
    role: "Ramasse les outils que CET appelant a le droit d'appeler — un outil retenu n'est même pas montré au modèle.",
    file: "nodefony/service/LangchainService.ts",
  },
  {
    id: "agent",
    title: "Agent LangChain",
    sub: "createAgent + checkpointer",
    icon: <IconRobot size={18} />,
    color: VIOLET,
    role: "La boucle : demander au modèle, exécuter l'outil qu'il choisit, lui rendre le résultat. La conversation est gardée par le checkpointer LangGraph.",
    file: "nodefony/src/runAgent.ts",
  },
  {
    id: "model",
    title: "Modèle",
    sub: "…",
    icon: <IconBrain size={18} />,
    color: ORANGE,
    role: "Le cerveau : il décide d'appeler un outil ou de répondre. Il ne voit jamais le code, seulement le nom, la description et le schéma des outils.",
    file: "nodefony/src/ClaudeCodeChatModel.ts",
  },
  {
    id: "call",
    title: "callMcpTool",
    sub: "la voie de la porte MCP",
    icon: <IconRoute size={18} />,
    color: "var(--link)",
    role: "Arguments inconnus refusés, scopes exigés vérifiés, échec métier rendu en texte. Jamais le handler en direct.",
    file: "nodefony/src/toLangchainTool.ts",
  },
  {
    id: "tool",
    title: "Outil weather",
    sub: "outil MCP de l'application",
    icon: <IconCloudRain size={18} />,
    color: "var(--green)",
    role: "Un outil MCP ordinaire de l'application : l'agent hébergé et tout agent extérieur s'en servent, sans une ligne de plus.",
    file: "nodefony/mcp/mcp-tools.ts",
  },
  {
    id: "external",
    title: "Agent extérieur",
    sub: "Claude Code, Cursor…",
    icon: <IconTerminal2 size={18} />,
    color: SLATE,
    role: "Le second consommateur du MÊME outil, par la porte MCP en HTTP.",
    file: "tests/mcp-gate.test.ts",
    outside: true,
  },
  {
    id: "gate",
    title: "Porte MCP /langchain/mcp",
    sub: "générée : --kind mcp",
    icon: <IconDoorEnter size={18} />,
    color: SLATE,
    role: "La porte que voit un agent extérieur. Locale : la machine seulement.",
    file: "nodefony/mcp/mcp-gate.ts",
    outside: true,
  },
];

/** Les liens : [source, cible, libellé, couleur, pointillé]. */
const LINKS: readonly (readonly [string, string, string, string, boolean])[] = [
  ["page", "socket", "question", "var(--blue)", false],
  ["socket", "service", "", "var(--cyan)", false],
  ["service", "agent", "outils servis", "var(--green)", false],
  ["agent", "model", "décide ?", ORANGE, false],
  ["agent", "call", "appel d'outil", VIOLET, false],
  ["call", "tool", "", "var(--link)", false],
  ["external", "gate", "HTTP", SLATE, true],
  ["gate", "tool", "même outil", SLATE, true],
];

/** Ce qui s'allume à chaque phase : bloc en cours et chemin parcouru. */
const ACTIVE: Readonly<
  Record<AgentPhase, { node: string | null; edges: readonly string[] }>
> = {
  idle: { node: null, edges: [] },
  model: {
    node: "model",
    edges: ["page-socket", "socket-service", "service-agent", "agent-model"],
  },
  tool: { node: "tool", edges: ["agent-call", "call-tool"] },
  answer: { node: "page", edges: [] },
};

const NODE_W = 196;
const NODE_H = 104;

/** Données d'un bloc rendu. */
type BlockData = {
  title: string;
  sub: string;
  icon: ReactNode;
  color: string;
  active: boolean;
  selected: boolean;
  outside: boolean;
  live: IFlowLive | undefined;
};
type BlockNode = Node<BlockData, "block">;

/** Un bloc : carte teintée, icône, titre, voyant, chiffres en direct. */
function Block({ data }: NodeProps<BlockNode>) {
  const metrics = data.live?.metrics ?? [];
  const status = data.active ? "ok" : (data.live?.status ?? "idle");
  const accent: CSSProperties = { ["--lc-accent" as string]: data.color };
  return (
    <>
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <div
        className={[
          "lc-card",
          data.active ? "lc-card-active" : "",
          data.selected ? "lc-card-selected" : "",
          data.outside ? "lc-card-outside" : "",
        ].join(" ")}
        style={accent}
      >
        <div className="lc-card-head">
          <span className="lc-card-icon">{data.icon}</span>
          <span className="lc-card-text">
            <strong>{data.title}</strong>
            <small>{data.sub}</small>
          </span>
          <span
            className={`lc-dot is-${status}${data.active ? " is-pulse" : ""}`}
            role="img"
            aria-label={`État : ${status}`}
          />
        </div>
        {metrics.length > 0 && (
          <dl className="lc-card-metrics">
            {metrics.map((metric) => (
              <div key={metric.label}>
                <dt>{metric.label}</dt>
                <dd>{metric.value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </>
  );
}

const NODE_TYPES = { block: Block };

/** Positions des blocs par dagre (de haut en bas) — calculées une fois. */
function layout(): ReadonlyMap<string, { x: number; y: number }> {
  const graph = new dagre.graphlib.Graph();
  graph.setDefaultEdgeLabel(() => ({}));
  graph.setGraph({
    rankdir: "TB",
    nodesep: 36,
    ranksep: 58,
    marginx: 12,
    marginy: 12,
  });
  for (const block of BLOCKS) {
    graph.setNode(block.id, { width: NODE_W, height: NODE_H });
  }
  for (const [source, target] of LINKS) graph.setEdge(source, target);
  dagre.layout(graph);
  const positions = new Map<string, { x: number; y: number }>();
  for (const block of BLOCKS) {
    const point = graph.node(block.id);
    positions.set(block.id, {
      x: point.x - NODE_W / 2,
      y: point.y - NODE_H / 2,
    });
  }
  return positions;
}

/** Le schéma : phase, modèle en service, chiffres en direct, thème. */
export function AgentFlow({
  phase,
  model,
  live,
  dark,
}: {
  phase: AgentPhase;
  model: string;
  live: Readonly<Record<string, IFlowLive>>;
  dark: boolean;
}) {
  const [selected, setSelected] = useState("service");
  const [full, setFull] = useState(false);
  const active = ACTIVE[phase];
  const positions = useMemo(() => layout(), []);

  // Plein écran : Échap referme, comme toute fenêtre.
  useEffect(() => {
    if (!full) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setFull(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full]);

  const nodes = useMemo<BlockNode[]>(
    () =>
      BLOCKS.map((block) => ({
        id: block.id,
        type: "block",
        position: positions.get(block.id) ?? { x: 0, y: 0 },
        data: {
          title: block.title,
          sub: block.id === "model" ? model : block.sub,
          icon: block.icon,
          color: block.color,
          active: block.id === active.node,
          selected: block.id === selected,
          outside: block.outside === true,
          live: live[block.id],
        },
      })),
    [positions, active.node, selected, model, live],
  );

  const edges = useMemo<Edge[]>(
    () =>
      LINKS.map(([source, target, label, color, dashed]) => {
        const id = `${source}-${target}`;
        const lit = active.edges.includes(id);
        return {
          id,
          source,
          target,
          label,
          type: "smoothstep",
          animated: lit,
          style: {
            stroke: color,
            strokeWidth: lit ? 3 : 1.6,
            strokeDasharray: dashed ? "5 5" : undefined,
            opacity: lit || phase === "idle" ? 1 : 0.45,
          },
          labelStyle: { fontSize: 10, fontWeight: 600 },
          labelBgPadding: [5, 2] as [number, number],
          labelBgBorderRadius: 5,
          markerEnd: { type: MarkerType.ArrowClosed, color },
        };
      }),
    [active.edges, phase],
  );

  const info = BLOCKS.find((block) => block.id === selected);

  return (
    <figure
      className={full ? "lc-flow lc-flow-full" : "lc-flow"}
      aria-label="Schéma des coulisses de l'agent"
    >
      <button
        type="button"
        className="lc-flow-full-toggle"
        onClick={() => setFull(!full)}
        aria-label={full ? "Fermer le plein écran" : "Agrandir le schéma"}
        title={full ? "Fermer (Échap)" : "Plein écran"}
      >
        {full ? <IconX size={16} /> : <IconArrowsMaximize size={16} />}
      </button>
      <div className="lc-flow-canvas">
        <ReactFlow
          key={full ? "full" : "panel"}
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          forceColorMode={dark ? "dark" : "light"}
          fitView
          fitViewOptions={{ padding: 0.06 }}
          zoomOnScroll={false}
          panOnScroll={false}
          preventScrolling={false}
          nodesConnectable={false}
          onNodeClick={(_event, node) => setSelected(node.id)}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
          <Controls showInteractive={false} />
          {full && <MiniMap pannable zoomable nodeStrokeWidth={3} />}
        </ReactFlow>
      </div>
      {info !== undefined && (
        <figcaption className="lc-flow-info">
          <strong>{info.title}</strong> — {info.role} <code>{info.file}</code>
        </figcaption>
      )}
    </figure>
  );
}
