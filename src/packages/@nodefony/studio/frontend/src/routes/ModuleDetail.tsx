import { observer } from "mobx-react-lite";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { jsonSchemaToSections } from "./config/jsonSchemaToSections";
import { withOverrideKeys } from "./config/configModel";
import { ConfigExplorer } from "./config/ConfigExplorer";
import { FieldHelp } from "./config/FieldHelp";
import { configErrorMessage } from "./config/configEdit";
import dayjs from "dayjs";
import {
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Code,
  Grid,
  Group,
  Loader,
  NavLink,
  Progress,
  rem,
  RingProgress,
  ScrollArea,
  SegmentedControl,
  SimpleGrid,
  Skeleton,
  Stack,
  Table,
  Tabs,
  Text,
  TextInput,
  ThemeIcon,
  Title,
  Tooltip,
} from "@mantine/core";
import {
  IconAppWindow,
  IconPuzzle,
  IconArrowLeft,
  IconInfoCircle,
  IconPackages,
  IconRoute,
  IconSettings,
  IconAffiliate,
  IconAlertTriangle,
  IconBook,
  IconCode,
  IconFileText,
  IconShieldCheck,
  IconFlask,
  IconPlayerPlay,
  IconPackage,
  IconExternalLink,
  IconRefresh,
  IconStack2,
  IconSitemap,
  IconSearch,
} from "@tabler/icons-react";
import { useStore } from "../stores";
import {
  PageLayout,
  StickyTabsList,
  ConfigSummaryCard,
  ConfigView,
  DocLayout,
  KeyValue,
  MarkdownDoc,
  TABS_PANEL_HEIGHT,
  DataGrid,
  type ConfigField,
  type DataGridColumn,
  type EditResult,
} from "../components/ui";
import { ModuleSymbolGraph } from "../components/SymbolGraph";
import { RoleSwitch } from "../components/RoleSwitch";

interface ModuleDetailData {
  key: string;
  name: string;
  version: string | null;
  isApp: boolean;
  path: string | null;
  dependencies: string[];
  services: { name: string; class: string | null }[];
  /** Absent pour un module qui n'expose aucune configuration. */
  config?: Record<string, unknown>;
  /** JSON Schema de la config (réglages documentés) si le module est migré Zod. */
  configSchema?: unknown;
  /** Origine de chaque valeur résolue (défaut/app/env/runtime) — badge provenance (ADR-0006). */
  provenance?: Record<string, "default" | "app" | "env" | "runtime"> | null;
  /** Segment d'adressage des overrides (`NF__<SEG>__…`) — pour la recette 12-factor. */
  seg?: string;
}
interface RouteRow {
  name: string;
  path: string | null;
  methods: string[];
  controller: string | null;
  action: string | null;
  module: string | null;
  bypassFirewall: boolean;
}
interface DocSummary {
  slug: string;
  title: string;
  /** Libellé court du menu (`navTitle`), avec repli sur `title` côté serveur. */
  navTitle?: string;
  status: string | null;
  since: string | null;
  updated: string | null;
  gitUpdated: string | null;
  order: number;
}
interface DocContent {
  slug: string;
  frontmatter: Record<string, unknown>;
  markdown: string;
  gitUpdated: string | null;
}
interface ModuleSymbol {
  name: string;
  kind: string;
  file: string;
  description: string | null;
  extends: string | null;
  implements: string[];
  decorators: string[];
}
interface CoverageFileRow {
  file: string;
  lines: number;
  statements: number;
  functions: number;
  branches: number;
}
interface CoverageReport {
  available: boolean;
  generated?: string | null;
  total?: {
    lines: number;
    statements: number;
    functions: number;
    branches: number;
  };
  files?: CoverageFileRow[];
}
interface DepInfo {
  name: string;
  kind: "nodefony" | "external";
  range: string | null;
  installed: string | null;
}
interface OutdatedInfo {
  name: string;
  installed: string | null;
  latest: string | null;
  outdated: boolean;
}
/** Un groupe de suites de tests (miroir de `TestGroup` back). */
interface TestGroup {
  category: string;
  files: string[];
  runnable: boolean;
}
interface TestsInfo {
  files: string[];
  devMode: boolean;
  /** Toutes les suites groupées (intégration/e2e/charge/mémoire…) — lecture seule. */
  groups?: TestGroup[];
}
interface TestRunResult {
  ok: boolean;
  code: number | null;
  passed: number;
  failed: number;
  durationMs: number;
  output: string;
  mode: string;
}

const METHOD_COLORS: Record<string, string> = {
  GET: "teal",
  POST: "blue",
  PUT: "yellow",
  PATCH: "grape",
  DELETE: "red",
  WEBSOCKET: "cyan",
  ANY: "gray",
};

const STATUS_COLORS: Record<string, string> = {
  stable: "teal",
  draft: "gray",
  deprecated: "red",
};

const KIND_COLORS: Record<string, string> = {
  class: "orange",
  interface: "blue",
  function: "teal",
  type: "grape",
  enum: "yellow",
};

/** Colonnes du tableau « Routes » d'un module (onglet Routes). */
const routeColumns: DataGridColumn<RouteRow>[] = [
  {
    key: "methods",
    header: "Méthodes",
    filterable: true,
    filterType: "multiselect",
    value: (r) => r.methods.join(","),
    render: (r) => (
      <Group gap={4}>
        {r.methods.map((m) => (
          <Badge
            key={m}
            size="xs"
            color={METHOD_COLORS[m] ?? "gray"}
            variant="light"
          >
            {m}
          </Badge>
        ))}
      </Group>
    ),
  },
  {
    key: "path",
    header: "Chemin",
    sortable: true,
    value: (r) => r.path ?? "",
    render: (r) => <Code>{r.path}</Code>,
  },
  {
    key: "controller",
    header: "Controller",
    sortable: true,
    value: (r) => r.controller ?? "",
    render: (r) => <Text size="xs">{r.controller ?? "—"}</Text>,
  },
  {
    key: "action",
    header: "Action",
    sortable: true,
    value: (r) => r.action ?? "",
    render: (r) => (
      <Text size="xs" c="dimmed">
        {r.action ?? "—"}
      </Text>
    ),
  },
];

/** Colonnes du tableau « API » (symboles TS d'un module, `.ai/symbols.json`). */
const symbolColumns: DataGridColumn<ModuleSymbol>[] = [
  {
    key: "kind",
    header: "Kind",
    size: 110,
    sortable: true,
    filterable: true,
    filterType: "multiselect",
    value: (s) => s.kind,
    render: (s) => (
      <Badge size="xs" variant="light" color={KIND_COLORS[s.kind] ?? "gray"}>
        {s.kind}
      </Badge>
    ),
  },
  {
    key: "name",
    header: "Nom",
    sortable: true,
    value: (s) => s.name,
    render: (s) => (
      <>
        <Code>{s.name}</Code>
        {s.extends && (
          <Text span size="xs" c="dimmed" ml={6}>
            extends {s.extends}
          </Text>
        )}
      </>
    ),
  },
  {
    key: "description",
    header: "Description",
    value: (s) => s.description ?? "",
    render: (s) => (
      <Text size="xs" c={s.description ? undefined : "dimmed"}>
        {s.description ?? "—"}
      </Text>
    ),
  },
];

/** Colonnes du tableau « Couverture par fichier » (onglet Coverage). */
const coverageColumns: DataGridColumn<CoverageFileRow>[] = [
  {
    key: "file",
    header: "Fichier",
    sortable: true,
    value: (f) => f.file,
    render: (f) => <Code>{f.file}</Code>,
  },
  {
    key: "lines",
    header: "Lines",
    sortable: true,
    size: 190,
    value: (f) => f.lines,
    render: (f) => (
      <Group gap="xs" wrap="nowrap">
        <Progress
          value={f.lines}
          color={covColor(f.lines)}
          w={110}
          size="sm"
          aria-label={`Couverture des lignes : ${Math.round(f.lines)} %`}
        />
        <Text size="xs" w={34} ta="right">
          {Math.round(f.lines)}%
        </Text>
      </Group>
    ),
  },
  {
    key: "functions",
    header: "Funcs",
    sortable: true,
    size: 80,
    value: (f) => f.functions,
    render: (f) => (
      <Text size="xs" c={covColor(f.functions)}>
        {Math.round(f.functions)}%
      </Text>
    ),
  },
  {
    key: "branches",
    header: "Branches",
    sortable: true,
    size: 90,
    value: (f) => f.branches,
    render: (f) => (
      <Text size="xs" c={covColor(f.branches)}>
        {Math.round(f.branches)}%
      </Text>
    ),
  },
];

/**
 * ModuleDetail — page d'un module (route `/nodefony/modules/:name`).
 * Onglets affichés UNIQUEMENT s'ils ont du contenu (un pseudo-module comme
 * `core` n'a ni Routes ni Config ni Services → ces onglets disparaissent).
 */
export const ModuleDetail = observer(() => {
  const { name = "" } = useParams();
  const navigate = useNavigate();
  const store = useStore();
  const [data, setData] = useState<ModuleDetailData | null>(null);
  const [routes, setRoutes] = useState<RouteRow[]>([]);
  const [docs, setDocs] = useState<DocSummary[]>([]);
  const [symbols, setSymbols] = useState<ModuleSymbol[]>([]);
  const [coverage, setCoverage] = useState<CoverageReport>({
    available: false,
  });
  const [tests, setTests] = useState<TestsInfo>({ files: [], devMode: false });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState<string | null>(() => searchParams.get("tab"));

  // Onglet piloté par l'URL (`?tab=config`) — deep-link depuis le dashboard config
  // (`/nodefony/config` → clic carte module). Sinon onglet par défaut (overview).
  useEffect(() => {
    setTab(searchParams.get("tab"));
  }, [name, searchParams]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([
      store.api.getAbsolute<ModuleDetailData>(
        `/nodefony/kernel/api/module/${encodeURIComponent(name)}`,
      ),
      store.api
        .getAbsolute<RouteRow[]>("/nodefony/framework/api/routes")
        .catch(() => [] as RouteRow[]),
      store.api
        .getAbsolute<{ docs?: DocSummary[] }>(
          `/nodefony/kernel/api/module/${encodeURIComponent(name)}/docs`,
        )
        .then((r) => r.docs ?? [])
        .catch(() => [] as DocSummary[]),
      store.api
        .getAbsolute<{ symbols?: ModuleSymbol[] }>(
          `/nodefony/kernel/api/module/${encodeURIComponent(name)}/symbols`,
        )
        .then((r) => r.symbols ?? [])
        .catch(() => [] as ModuleSymbol[]),
      store.api
        .getAbsolute<CoverageReport>(
          `/nodefony/kernel/api/module/${encodeURIComponent(name)}/coverage`,
        )
        .catch(() => ({ available: false })),
      store.api
        .getAbsolute<TestsInfo>(
          `/nodefony/kernel/api/module/${encodeURIComponent(name)}/tests`,
        )
        .catch(() => ({ files: [], devMode: false })),
    ])
      .then(([d, allRoutes, docList, symList, cov, testsInfo]) => {
        if (cancelled) return;
        setData(d);
        setRoutes(allRoutes.filter((r) => r.module === name));
        setDocs(docList);
        setSymbols(symList);
        setCoverage(cov);
        setTests(testsInfo);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [store, name]);

  // Refetch du module seul (best-effort) — après une édition live, pour refléter
  // la nouvelle valeur effective + provenance (« runtime »).
  const refetchModule = useCallback(async () => {
    try {
      const d = await store.api.getAbsolute<ModuleDetailData>(
        `/nodefony/kernel/api/module/${encodeURIComponent(name)}`,
      );
      setData(d);
    } catch {
      // l'édition a réussi côté serveur même si le refetch échoue.
    }
  }, [store, name]);

  // Édition LIVE d'un champ de config (dev) : le serveur reste AUTORITAIRE
  // (PATCH validé + dev-only) ; succès → toast + refetch, refus → message inline
  // (rollback géré par FieldEditor). Branché sur `ConfigLayout.onEdit`.
  const handleConfigEdit = useCallback(
    async (field: ConfigField, value: unknown): Promise<EditResult> => {
      try {
        await store.api.patchAbsolute(
          `/nodefony/kernel/api/config/${encodeURIComponent(name)}`,
          { path: field.key, value },
        );
        store.notifications.notify(
          "success",
          `${field.key} mis à jour (à chaud)`,
          { title: "Configuration" },
        );
        await refetchModule();
        return { ok: true };
      } catch (e) {
        const msg = configErrorMessage(e);
        store.notifications.notify("error", msg, { title: "Édition refusée" });
        return { ok: false, error: msg };
      }
    },
    [store, name, refetchModule],
  );

  if (loading) {
    return <ModuleDetailSkeleton />;
  }

  if (error || !data) {
    return (
      <Stack gap="md">
        <Button
          variant="subtle"
          leftSection={<IconArrowLeft size={16} />}
          onClick={() => void navigate("/nodefony/modules")}
          w="fit-content"
        >
          Modules
        </Button>
        <Alert
          color="red"
          icon={<IconAlertTriangle size={16} />}
          title="Module introuvable"
        >
          {error ?? `Aucun module "${name}".`}
        </Alert>
      </Stack>
    );
  }

  const hasDocs = docs.length > 0;
  const hasApi = symbols.length > 0;
  // `coverage` vient du réseau : le `=== true` refuse un `"true"` ou un `1`
  // qu'un serveur mal aligné renverrait, là où le type promet un booléen.
  // oxlint-disable-next-line typescript/no-unnecessary-boolean-literal-compare -- valeur venue du réseau : `=== true` refuse `"true"` ou `1`
  const hasCoverage = coverage.available === true;
  const hasTests = tests.files.length > 0;
  const hasDeps = data.dependencies.length > 0;
  const hasRoutes = routes.length > 0;
  const hasServices = data.services.length > 0;
  // Config RICHE (ConfigLayout + card synthèse) : la config EFFECTIVE est la
  // colonne vertébrale (montre TOUT ce qui tourne, connecteurs compris) ; le JSON
  // Schema (si le module est migré Zod) AJOUTE la doc (type/défaut/flags). Tout
  // module ayant une config en bénéficie ; ConfigView ne sert que de filet ultime.
  // Recette d'override `NF__…` (12-factor) + bouton copier injectés par champ →
  // cohérent avec la page globale `/nodefony/config` (colonne « Recette »).
  const cfgSections = withOverrideKeys(
    jsonSchemaToSections(
      data.configSchema ?? null,
      data.config,
      data.provenance ?? null,
    ),
    data.seg ?? name,
  );
  const richCfg = cfgSections.length ? cfgSections : null;
  const schemaStatus: "zod" | "none" = data.configSchema ? "zod" : "none";
  const hasConfig =
    !!richCfg || (!!data.config && Object.keys(data.config).length > 0);

  return (
    <PageLayout
      icon={
        <ThemeIcon
          variant="light"
          color={name === "core" ? "grape" : data.isApp ? "brand" : "gray"}
          size={36}
          radius="md"
        >
          {name === "core" ? (
            <IconStack2 size={22} />
          ) : data.isApp ? (
            <IconAppWindow size={22} />
          ) : (
            <IconPuzzle size={22} />
          )}
        </ThemeIcon>
      }
      title={name === "core" ? "Nodefony Core" : data.name}
      subtitle={
        <Group gap="sm" align="center">
          {data.version && <Badge variant="default">v{data.version}</Badge>}
          <Badge
            variant="light"
            color={name === "core" ? "grape" : data.isApp ? "brand" : "gray"}
          >
            {name === "core"
              ? "socle du framework"
              : data.isApp
                ? "application"
                : "package"}
          </Badge>
          <Text c="dimmed" size="sm" ff="monospace">
            {name === "core" ? "@nodefony/core · " : ""}
            {data.path ?? "—"}
          </Text>
        </Group>
      }
      actions={
        <Button
          variant="subtle"
          leftSection={<IconArrowLeft size={16} />}
          onClick={() => void navigate("/nodefony/modules")}
        >
          Modules
        </Button>
      }
    >
      <Tabs value={tab ?? "overview"} onChange={setTab}>
        <StickyTabsList>
          <Tabs.Tab value="overview" leftSection={<IconInfoCircle size={16} />}>
            Vue d'ensemble
          </Tabs.Tab>
          {hasDocs && (
            <Tabs.Tab
              value="docs"
              leftSection={<IconBook size={16} />}
              rightSection={<CountBadge n={docs.length} />}
            >
              Docs
            </Tabs.Tab>
          )}
          {hasApi && (
            <Tabs.Tab
              value="api"
              leftSection={<IconCode size={16} />}
              rightSection={<CountBadge n={symbols.length} />}
            >
              API
            </Tabs.Tab>
          )}
          {hasApi && (
            <Tabs.Tab value="graph" leftSection={<IconSitemap size={16} />}>
              Graphe
            </Tabs.Tab>
          )}
          {hasCoverage && (
            <Tabs.Tab
              value="coverage"
              leftSection={<IconShieldCheck size={16} />}
              rightSection={
                <Badge
                  size="xs"
                  variant="light"
                  color={covColor(coverage.total?.lines ?? 0)}
                >
                  {Math.round(coverage.total?.lines ?? 0)}%
                </Badge>
              }
            >
              Coverage
            </Tabs.Tab>
          )}
          {hasTests && (
            <Tabs.Tab
              value="tests"
              leftSection={<IconFlask size={16} />}
              rightSection={<CountBadge n={tests.files.length} />}
            >
              Tests
            </Tabs.Tab>
          )}
          {hasDeps && (
            <Tabs.Tab
              value="deps"
              leftSection={<IconPackages size={16} />}
              rightSection={<CountBadge n={data.dependencies.length} />}
            >
              Dépendances
            </Tabs.Tab>
          )}
          {hasRoutes && (
            <Tabs.Tab
              value="routes"
              leftSection={<IconRoute size={16} />}
              rightSection={<CountBadge n={routes.length} />}
            >
              Routes
            </Tabs.Tab>
          )}
          {hasServices && (
            <Tabs.Tab
              value="services"
              leftSection={<IconAffiliate size={16} />}
              rightSection={<CountBadge n={data.services.length} />}
            >
              Services
            </Tabs.Tab>
          )}
          {hasConfig && (
            <Tabs.Tab value="config" leftSection={<IconSettings size={16} />}>
              Config
            </Tabs.Tab>
          )}
        </StickyTabsList>

        <Box p="lg">
          <Tabs.Panel value="overview">
            <Stack gap="lg">
              <SimpleGrid cols={{ base: 2, sm: 3, lg: 5 }} spacing="md">
                {hasDocs && (
                  <OverviewStat
                    label="Docs"
                    value={docs.length}
                    color="cyan"
                    icon={<IconBook size={22} />}
                    onClick={() => setTab("docs")}
                  />
                )}
                {hasApi && (
                  <OverviewStat
                    label="API"
                    value={symbols.length}
                    color="grape"
                    icon={<IconCode size={22} />}
                    onClick={() => setTab("api")}
                  />
                )}
                {hasCoverage && (
                  <OverviewStat
                    label="Coverage"
                    value={`${Math.round(coverage.total?.lines ?? 0)}%`}
                    color={covColor(coverage.total?.lines ?? 0)}
                    icon={<IconShieldCheck size={22} />}
                    onClick={() => setTab("coverage")}
                  />
                )}
                {hasDeps && (
                  <OverviewStat
                    label="Dépendances"
                    value={data.dependencies.length}
                    color="orange"
                    icon={<IconPackages size={22} />}
                    onClick={() => setTab("deps")}
                  />
                )}
                {hasRoutes && (
                  <OverviewStat
                    label="Routes"
                    value={routes.length}
                    color="teal"
                    icon={<IconRoute size={22} />}
                    onClick={() => setTab("routes")}
                  />
                )}
                {hasServices && (
                  <OverviewStat
                    label="Services"
                    value={data.services.length}
                    color="blue"
                    icon={<IconAffiliate size={22} />}
                    onClick={() => setTab("services")}
                  />
                )}
              </SimpleGrid>
              <Grid>
                <Grid.Col span={{ base: 12, md: hasConfig ? 6 : 12 }}>
                  <Card withBorder radius="md" p="lg" h="100%">
                    <Group gap={6} mb="sm">
                      <IconInfoCircle size={18} />
                      <Title order={5}>Identité</Title>
                    </Group>
                    <Stack gap="xs">
                      <KeyValue k="Clé" v={data.key} mono />
                      <KeyValue k="Package" v={data.name} />
                      <KeyValue k="Version" v={data.version ?? "—"} />
                      <KeyValue
                        k="Type"
                        v={data.isApp ? "application" : "package"}
                      />
                      <KeyValue k="Services" v={String(data.services.length)} />
                      <KeyValue k="Routes" v={String(routes.length)} />
                      <KeyValue k="Chemin" v={data.path ?? "—"} mono />
                    </Stack>
                  </Card>
                </Grid.Col>
                {hasConfig && (
                  <Grid.Col span={{ base: 12, md: 6 }}>
                    {richCfg ? (
                      <ConfigSummaryCard
                        module={data.name}
                        schema={schemaStatus}
                        sections={richCfg}
                        onOpen={() => setTab("config")}
                      />
                    ) : (
                      <Card withBorder radius="md" p="lg" h="100%">
                        <Group justify="space-between" mb="sm">
                          <Group gap={6}>
                            <IconSettings size={18} />
                            <Title order={5}>Configuration</Title>
                          </Group>
                          <Button
                            variant="light"
                            size="xs"
                            onClick={() => setTab("config")}
                          >
                            Tout voir
                          </Button>
                        </Group>
                        <ScrollArea h={260} type="auto" offsetScrollbars>
                          <ConfigView value={data.config} />
                        </ScrollArea>
                      </Card>
                    )}
                  </Grid.Col>
                )}
              </Grid>
            </Stack>
          </Tabs.Panel>

          {hasDocs && (
            <Tabs.Panel value="docs">
              <DocsPanel moduleKey={name} version={data.version} docs={docs} />
            </Tabs.Panel>
          )}

          {hasApi && (
            <Tabs.Panel value="api">
              <ApiPanel symbols={symbols} />
            </Tabs.Panel>
          )}

          {hasApi && (
            <Tabs.Panel value="graph">
              <ModuleSymbolGraph symbols={symbols} height={TABS_PANEL_HEIGHT} />
            </Tabs.Panel>
          )}

          {hasCoverage && (
            <Tabs.Panel value="coverage">
              <CoveragePanel report={coverage} />
            </Tabs.Panel>
          )}

          {hasTests && (
            <Tabs.Panel value="tests">
              <TestsPanel moduleKey={name} tests={tests} />
            </Tabs.Panel>
          )}

          {hasDeps && (
            <Tabs.Panel value="deps">
              <DepsPanel
                moduleKey={name}
                onNavigate={(short) =>
                  void navigate(`/nodefony/modules/${short}`)
                }
              />
            </Tabs.Panel>
          )}

          {hasRoutes && (
            <Tabs.Panel value="routes">
              <DataGrid
                mode="client"
                data={routes}
                columns={routeColumns}
                getRowId={(r) => r.name}
                searchable
                searchPlaceholder="Rechercher une route…"
              />
            </Tabs.Panel>
          )}

          {hasServices && (
            <Tabs.Panel value="services">
              <Table.ScrollContainer minWidth={420}>
                <Table striped highlightOnHover withRowBorders={false}>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Nom (DI)</Table.Th>
                      <Table.Th>Classe</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {data.services.map((s) => (
                      <Table.Tr key={s.name}>
                        <Table.Td>
                          <Code>{s.name}</Code>
                        </Table.Td>
                        <Table.Td>
                          <Text size="xs" c="dimmed">
                            {s.class ?? "—"}
                          </Text>
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            </Tabs.Panel>
          )}

          {hasConfig && (
            <Tabs.Panel value="config">
              {richCfg ? (
                <ConfigExplorer
                  module={data.name}
                  seg={data.seg ?? name}
                  schema={schemaStatus}
                  sections={richCfg}
                  editable={import.meta.env.DEV}
                  onEdit={handleConfigEdit}
                  // `?key=` : arrivée depuis la recherche globale de la config.
                  focusKey={searchParams.get("key") ?? undefined}
                  renderHelp={(f) => (
                    <FieldHelp
                      field={f}
                      moduleName={data.name}
                      isApp={data.isApp}
                    />
                  )}
                />
              ) : (
                <ScrollArea h={520} type="auto" offsetScrollbars>
                  <ConfigView value={data.config} />
                </ScrollArea>
              )}
            </Tabs.Panel>
          )}
        </Box>
      </Tabs>
    </PageLayout>
  );
});

/**
 * Squelette de chargement — épouse la mise en page réelle (retour + en-tête +
 * barre d'onglets + KPIs + 2 cartes) plutôt qu'un simple spinner centré. Réduit
 * le décalage visuel à l'arrivée des données.
 */
function ModuleDetailSkeleton() {
  return (
    <Stack gap="md" aria-busy="true">
      <Skeleton height={28} width={90} radius="sm" />
      <Group gap="md" wrap="nowrap">
        <Skeleton height={54} width={54} radius="md" />
        <Stack gap={8} style={{ flex: 1 }}>
          <Skeleton height={26} width="38%" radius="sm" />
          <Skeleton height={13} width="55%" radius="sm" />
        </Stack>
      </Group>
      <Card withBorder radius="md" p="md">
        <Group gap="xs" mb="lg">
          {Array.from({ length: 5 }).map((_, i) => (
            // oxlint-disable-next-line react/no-array-index-key -- squelettes de chargement en nombre fixe
            <Skeleton key={i} height={30} width={104} radius="sm" />
          ))}
        </Group>
        <SimpleGrid cols={{ base: 2, sm: 3, lg: 5 }} spacing="md" mb="lg">
          {Array.from({ length: 5 }).map((_, i) => (
            // oxlint-disable-next-line react/no-array-index-key -- squelettes de chargement en nombre fixe
            <Skeleton key={i} height={84} radius="md" />
          ))}
        </SimpleGrid>
        <Grid>
          <Grid.Col span={{ base: 12, md: 6 }}>
            <Skeleton height={220} radius="md" />
          </Grid.Col>
          <Grid.Col span={{ base: 12, md: 6 }}>
            <Skeleton height={220} radius="md" />
          </Grid.Col>
        </Grid>
      </Card>
    </Stack>
  );
}

/** Hauteur de lecture inline = viewport moins l'en-tête de page + onglets. */
const READER_HEIGHT = TABS_PANEL_HEIGHT;

/**
 * DocsPanel — lecture fluide de la doc colocalisée.
 * Pleine hauteur (TOC + lecture occupent tout le viewport, scroll indépendant),
 * largeur de lecture bornée (confort), typo soignée, liens internes `.md`
 * cliquables, et **bouton plein écran** (schémas réseau/architecture en grand).
 */
function DocsPanel({
  moduleKey,
  version,
  docs,
}: {
  moduleKey: string;
  version: string | null;
  docs: DocSummary[];
}) {
  const store = useStore();
  const [active, setActive] = useState<string | null>(docs[0]?.slug ?? null);
  const [content, setContent] = useState<DocContent | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  // Prévisualisation par rôle (filtrage réel = `audience` frontmatter à venir).
  const [role, setRole] = useState<string>("admin");
  const [pageQuery, setPageQuery] = useState("");

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setDocLoading(true);
    setDocError(null);
    store.api
      .getAbsolute<DocContent>(
        `/nodefony/kernel/api/module/${encodeURIComponent(moduleKey)}/docs/${encodeURIComponent(active)}`,
      )
      .then((c) => {
        if (!cancelled) setContent(c);
      })
      .catch((e: unknown) => {
        if (!cancelled) setDocError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setDocLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [store, moduleKey, active]);

  const meta = docs.find((d) => d.slug === active);

  const pages =
    pageQuery.trim().length === 0
      ? docs
      : docs.filter((d) =>
          // Le libellé affiché ET le titre complet — chercher un mot qu'on voit
          // à l'écran doit le trouver.
          `${d.navTitle ?? ""} ${d.title}`
            .toLowerCase()
            .includes(pageQuery.trim().toLowerCase()),
        );

  const navList = (
    <Stack gap={2}>
      {pages.map((d) => (
        <NavLink
          key={d.slug}
          active={d.slug === active}
          label={d.navTitle ?? d.title}
          title={d.title}
          leftSection={<IconFileText size={16} />}
          onClick={() => setActive(d.slug)}
          styles={{ label: { fontSize: rem(13) } }}
        />
      ))}
      {!pages.length && (
        <Text size="xs" c="dimmed" px="xs">
          Aucune page ne correspond.
        </Text>
      )}
    </Stack>
  );

  const navSearch =
    docs.length > 6 ? (
      <TextInput
        size="xs"
        mb={6}
        placeholder="Rechercher une page…"
        value={pageQuery}
        onChange={(e) => setPageQuery(e.currentTarget.value)}
        leftSection={<IconSearch size={13} />}
        aria-label="Rechercher une page de doc"
      />
    ) : undefined;

  const docTitle = meta && (
    <Group gap="xs" wrap="nowrap">
      <Title order={3} style={{ minWidth: 0 }} lineClamp={1}>
        {meta.title}
      </Title>
      <RoleSwitch value={role} onChange={setRole} />
      {version && (
        <Badge variant="default" size="sm">
          v{version}
        </Badge>
      )}
      {meta.status && (
        <Badge
          size="sm"
          color={STATUS_COLORS[meta.status] ?? "gray"}
          variant="light"
        >
          {meta.status}
        </Badge>
      )}
      {(content?.gitUpdated ?? meta.gitUpdated) && (
        <Tooltip label="Dernier commit git de ce fichier (détecte la dérive doc↔code)">
          <Text size="xs" c="dimmed">
            maj{" "}
            {dayjs(content?.gitUpdated ?? meta.gitUpdated).format("YYYY-MM-DD")}
          </Text>
        </Tooltip>
      )}
    </Group>
  );

  const body = docLoading ? (
    <Group justify="center" py="xl">
      <Loader size="sm" />
    </Group>
  ) : docError ? (
    <Alert color="red" icon={<IconAlertTriangle size={16} />}>
      {docError}
    </Alert>
  ) : content ? (
    <MarkdownDoc
      markdown={content.markdown}
      onInternalLink={(slug) => {
        if (docs.some((d) => d.slug === slug)) {
          setActive(slug);
          return true;
        }
        return false;
      }}
    />
  ) : null;

  return (
    <DocLayout
      navTitle="Pages"
      navSearch={navSearch}
      nav={navList}
      title={docTitle}
      tocMarkdown={content?.markdown}
      mode="container"
      height={READER_HEIGHT}
    >
      {body}
    </DocLayout>
  );
}

/** ApiPanel — référence API auto (kind/nom/description) depuis `.ai/symbols.json`. */
function ApiPanel({ symbols }: { symbols: ModuleSymbol[] }) {
  return (
    <DataGrid
      mode="client"
      data={symbols}
      columns={symbolColumns}
      getRowId={(s) => `${s.kind}:${s.name}`}
      searchable
      searchPlaceholder="Rechercher un symbole…"
    />
  );
}

/** Carte KPI cliquable (Vue d'ensemble) → bascule vers l'onglet correspondant. */
function OverviewStat({
  label,
  value,
  color,
  icon,
  onClick,
}: {
  label: string;
  value: number | string;
  color: string;
  icon: ReactNode;
  onClick?: () => void;
}) {
  return (
    <Card
      withBorder
      radius="md"
      p="md"
      onClick={onClick}
      style={{ cursor: onClick ? "pointer" : "default" }}
    >
      <Group justify="space-between" wrap="nowrap">
        <Stack gap={2}>
          <Text size="xs" c="dimmed" tt="uppercase" fw={700}>
            {label}
          </Text>
          <Text fz={28} fw={700} lh={1}>
            {value}
          </Text>
        </Stack>
        <ThemeIcon variant="light" color={color} size={44} radius="md">
          {icon}
        </ThemeIcon>
      </Group>
    </Card>
  );
}

/** Carte d'une dépendance : nom + version installée + statut MAJ (si vérifié). */
function DepCard({
  dep,
  out,
  onClick,
}: {
  dep: DepInfo;
  out?: OutdatedInfo | undefined;
  onClick: () => void;
}) {
  return (
    <Card
      withBorder
      radius="md"
      p="sm"
      onClick={onClick}
      style={{ cursor: "pointer" }}
    >
      <Group gap="sm" wrap="nowrap">
        <ThemeIcon
          variant="light"
          color={dep.kind === "nodefony" ? "brand" : "gray"}
          size={34}
          radius="md"
        >
          <IconPackage size={18} />
        </ThemeIcon>
        <Stack gap={3} style={{ minWidth: 0, flex: 1 }}>
          <Text size="sm" fw={500} truncate>
            {dep.name}
          </Text>
          <Group gap={6} wrap="nowrap">
            {dep.installed ? (
              <Badge size="xs" variant="default">
                v{dep.installed}
              </Badge>
            ) : (
              <Badge size="xs" variant="light" color="gray">
                non installé
              </Badge>
            )}
            {dep.range && (
              <Text size="xs" c="dimmed" truncate>
                {dep.range}
              </Text>
            )}
          </Group>
        </Stack>
        {out &&
          (out.outdated ? (
            <Tooltip label={`Dernière version npm : ${out.latest}`}>
              <Badge
                size="xs"
                color="orange"
                variant="filled"
                style={{ flexShrink: 0 }}
              >
                ↑ {out.latest}
              </Badge>
            </Tooltip>
          ) : out.latest ? (
            <Badge
              size="xs"
              color="teal"
              variant="light"
              style={{ flexShrink: 0 }}
            >
              à jour
            </Badge>
          ) : null)}
        {dep.kind === "external" && !out && (
          <IconExternalLink size={13} style={{ opacity: 0.4, flexShrink: 0 }} />
        )}
      </Group>
    </Card>
  );
}

/**
 * DepsPanel — dépendances groupées (Nodefony vs externes) avec versions
 * installées + check MAJ on-demand (registry npm) via
 * `/module/{key}/dependencies` (+ `/outdated`). Carte Nodefony → page module,
 * externe → npmjs.com.
 */
function DepsPanel({
  moduleKey,
  onNavigate,
}: {
  moduleKey: string;
  onNavigate: (short: string) => void;
}) {
  const store = useStore();
  const [deps, setDeps] = useState<DepInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [outdated, setOutdated] = useState<Record<string, OutdatedInfo>>({});
  const [checking, setChecking] = useState(false);
  const base = `/nodefony/kernel/api/module/${encodeURIComponent(moduleKey)}/dependencies`;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setOutdated({});
    store.api
      .getAbsolute<{ deps?: DepInfo[] }>(base)
      .then((r) => {
        if (!cancelled) setDeps(r.deps ?? []);
      })
      .catch(() => {
        if (!cancelled) setDeps([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [store, base]);

  const check = async () => {
    setChecking(true);
    try {
      const r = await store.api.getAbsolute<{ outdated?: OutdatedInfo[] }>(
        `${base}/outdated`,
      );
      const map: Record<string, OutdatedInfo> = {};
      (r.outdated ?? []).forEach((o) => {
        map[o.name] = o;
      });
      setOutdated(map);
    } catch {
      /* registre indispo */
    } finally {
      setChecking(false);
    }
  };

  if (loading)
    return (
      <Group justify="center" py="xl">
        <Loader size="sm" />
      </Group>
    );

  const nf = deps.filter((d) => d.kind === "nodefony");
  const ext = deps.filter((d) => d.kind === "external");
  const shortOf = (n: string) =>
    n === "nodefony" ? "core" : n.replace("@nodefony/", "");
  const nbOutdated = Object.values(outdated).filter((o) => o.outdated).length;
  const checked = Object.keys(outdated).length > 0;

  return (
    <Stack gap="xl">
      <Group justify="space-between" wrap="nowrap">
        <Text size="xs" c="dimmed">
          Versions installées (node_modules). Le check interroge le registry npm
          (deps externes).
        </Text>
        <Button
          size="xs"
          variant="light"
          color={nbOutdated > 0 ? "orange" : undefined}
          leftSection={<IconRefresh size={14} />}
          loading={checking}
          onClick={() => void check()}
        >
          {checked
            ? nbOutdated > 0
              ? `${nbOutdated} MAJ dispo`
              : "Tout à jour"
            : "Vérifier les MAJ"}
        </Button>
      </Group>

      {nf.length > 0 && (
        <Stack gap="sm">
          <Group gap="xs">
            <Text size="sm" fw={700}>
              Nodefony
            </Text>
            <Badge size="sm" variant="light" color="brand">
              {nf.length}
            </Badge>
          </Group>
          <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="sm">
            {nf.map((d) => (
              <DepCard
                key={d.name}
                dep={d}
                onClick={() => onNavigate(shortOf(d.name))}
              />
            ))}
          </SimpleGrid>
        </Stack>
      )}

      {ext.length > 0 && (
        <Stack gap="sm">
          <Group gap="xs">
            <Text size="sm" fw={700}>
              Externes
            </Text>
            <Badge size="sm" variant="light" color="gray">
              {ext.length}
            </Badge>
          </Group>
          <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="sm">
            {ext.map((d) => (
              <DepCard
                key={d.name}
                dep={d}
                out={outdated[d.name]}
                onClick={() =>
                  window.open(
                    `https://www.npmjs.com/package/${d.name}`,
                    "_blank",
                    "noopener",
                  )
                }
              />
            ))}
          </SimpleGrid>
        </Stack>
      )}
    </Stack>
  );
}

/** Badge résultat d'un run de tests. */
function ResultBadge({ res }: { res: TestRunResult }) {
  return (
    <Group gap={6} wrap="nowrap">
      <Badge color={res.ok ? "teal" : "red"} variant="light">
        {res.ok ? "✓" : "✗"} {res.passed} passed
        {res.failed ? ` / ${res.failed} failed` : ""}
      </Badge>
      <Text size="xs" c="dimmed">
        {(res.durationMs / 1000).toFixed(1)}s
      </Text>
    </Group>
  );
}

/**
 * TestsPanel — lance les tests du module (un fichier ou toute la suite) via
 * `POST /nodefony/kernel/api/module/{key}/test/run` (gardé DEV-ONLY côté
 * backend). « Lancer tous » = `npm run coverage` (rafraîchit aussi le coverage).
 */
function TestsPanel({
  moduleKey,
  tests,
}: {
  moduleKey: string;
  tests: TestsInfo;
}) {
  const store = useStore();
  const ALL = "__all__";
  // Indexé par fichier : absent tant que la suite n'a pas été lancée.
  const [results, setResults] = useState<
    Partial<Record<string, TestRunResult | "running">>
  >({});
  // Catégories de suites (depuis groups ; repli sur les unit lançables). Une seule
  // catégorie visible à la fois (sélecteur) → pas de scroll, pas de Tabs imbriqués.
  const groups: TestGroup[] =
    tests.groups && tests.groups.length > 0
      ? tests.groups
      : tests.files.length > 0
        ? [{ category: "unit", files: tests.files, runnable: true }]
        : [];
  const [cat, setCat] = useState<string>("unit");
  const current = groups.find((g) => g.category === cat) ?? groups.at(0);

  const fail = (k: string, msg: string) =>
    setResults((r) => ({
      ...r,
      [k]: {
        ok: false,
        code: null,
        passed: 0,
        failed: 0,
        durationMs: 0,
        output: msg,
        mode: "",
      },
    }));

  // Run ASYNCHRONE : POST démarre + rend jobId, puis on poll GET ?jobId (les
  // requêtes restent courtes → robuste, pas de "Failed to fetch" sur un run long).
  const run = async (file?: string) => {
    const k = file ?? ALL;
    const base = `/nodefony/kernel/api/module/${encodeURIComponent(moduleKey)}/test/run`;
    setResults((r) => ({ ...r, [k]: "running" }));
    try {
      const start = await store.api.postAbsolute<{ jobId?: string }>(
        base,
        file ? { file } : {},
      );
      const jobId = start.jobId;
      if (!jobId) {
        fail(k, "pas de jobId renvoyé");
        return;
      }
      for (let i = 0; i < 120; i++) {
        await new Promise((res) => setTimeout(res, 1500));
        const st = await store.api.getAbsolute<
          { done: boolean } & TestRunResult
        >(`${base}?jobId=${encodeURIComponent(jobId)}`);
        if (st.done) {
          setResults((r) => ({ ...r, [k]: st }));
          return;
        }
      }
      fail(k, "timeout (run trop long)");
    } catch (e) {
      fail(k, e instanceof Error ? e.message : String(e));
    }
  };

  if (!tests.devMode) {
    return (
      <Alert
        color="yellow"
        icon={<IconAlertTriangle size={16} />}
        title="Lancement désactivé"
      >
        Le lancement des tests depuis Studio n'est autorisé qu'en mode{" "}
        <Code>development</Code>.
      </Alert>
    );
  }

  const allRes = results[ALL];
  const failures = Object.entries(results).filter(
    ([, r]) => r !== undefined && r !== "running" && !r.ok,
  ) as [string, TestRunResult][];

  return (
    <Stack gap="md">
      {/* Sélecteur affiché dès qu'il y a des suites (même une seule catégorie) →
          structure identique sur TOUS les modules. La plupart n'ont que `unit` ;
          http/drizzle/mongoose ont aussi intégration/e2e/charge. */}
      {groups.length > 0 && (
        <SegmentedControl
          value={current?.category ?? cat}
          onChange={setCat}
          data={groups.map((g) => ({
            value: g.category,
            label: `${TEST_GROUP_LABELS[g.category] ?? g.category} (${g.files.length})`,
          }))}
        />
      )}

      {current?.runnable ? (
        <Stack gap="md">
          <Group>
            <Button
              leftSection={<IconPlayerPlay size={16} />}
              loading={allRes === "running"}
              onClick={() => void run()}
            >
              Lancer tous (+ coverage)
            </Button>
            {allRes && allRes !== "running" && <ResultBadge res={allRes} />}
            <Text size="xs" c="dimmed">
              « Lancer tous » régénère aussi le coverage (recharge la page pour
              le voir à jour).
            </Text>
          </Group>

          <Table.ScrollContainer minWidth={560}>
            <Table striped highlightOnHover withRowBorders={false}>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Fichier de test</Table.Th>
                  <Table.Th w={90}>Action</Table.Th>
                  <Table.Th>Résultat</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {current.files.map((f) => {
                  const res = results[f];
                  return (
                    <Table.Tr key={f}>
                      <Table.Td>
                        <Code>{f}</Code>
                      </Table.Td>
                      <Table.Td>
                        <Button
                          size="xs"
                          variant="light"
                          leftSection={<IconPlayerPlay size={14} />}
                          loading={res === "running"}
                          onClick={() => void run(f)}
                        >
                          Run
                        </Button>
                      </Table.Td>
                      <Table.Td>
                        {res && res !== "running" ? (
                          <ResultBadge res={res} />
                        ) : null}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>

          {failures.map(([k, r]) => (
            <Alert
              key={k}
              color="red"
              icon={<IconAlertTriangle size={16} />}
              title={`Échec : ${k === ALL ? "suite complète" : k}`}
            >
              <ScrollArea.Autosize mah={240}>
                <Code block>{r.output || "(pas de sortie)"}</Code>
              </ScrollArea.Autosize>
            </Alert>
          ))}
        </Stack>
      ) : current ? (
        <Stack gap="xs">
          <Text size="xs" c="dimmed">
            Suite « {TEST_GROUP_LABELS[current.category] ?? current.category} »
            — lecture seule. Lancée en CLI (serveur live / base / config dédiée
            requis), pas depuis Studio.
          </Text>
          <Stack gap={2}>
            {current.files.map((f) => (
              <Code key={f} style={{ fontSize: 11 }}>
                {f}
              </Code>
            ))}
          </Stack>
        </Stack>
      ) : (
        <Text size="sm" c="dimmed">
          Aucune suite de tests.
        </Text>
      )}
    </Stack>
  );
}

/** Libellé FR d'une catégorie de suite de tests. */
const TEST_GROUP_LABELS: Record<string, string> = {
  unit: "Unit",
  integration: "Intégration",
  e2e: "E2E",
  websockets: "WebSockets",
  routing: "Routing",
  load: "Charge",
  memory: "Mémoire",
  other: "Autre",
};

/** Seuil couleur couverture : ≥80 teal, ≥50 jaune, sinon rouge. */
function covColor(pct: number): string {
  if (pct >= 80) return "teal";
  if (pct >= 50) return "yellow";
  return "red";
}

/**
 * CoveragePanel — affiche le dernier rapport de couverture (vitest+v8,
 * json-summary servi par `/nodefony/kernel/api/module/{key}/coverage`).
 * Studio AFFICHE le rapport, il ne lance pas les tests.
 */
function CoveragePanel({ report }: { report: CoverageReport }) {
  const t = report.total;
  const files = report.files ?? [];
  const ring = (pct: number, label: string) => (
    <Stack gap={4} align="center">
      <RingProgress
        size={92}
        thickness={8}
        roundCaps
        sections={[{ value: pct, color: covColor(pct) }]}
        label={
          <Text ta="center" fw={700} size="sm">
            {Math.round(pct)}%
          </Text>
        }
      />
      <Text size="xs" c="dimmed">
        {label}
      </Text>
    </Stack>
  );
  return (
    <Stack gap="md">
      <Group gap="xl" wrap="wrap" align="flex-start">
        {ring(t?.lines ?? 0, "Lines")}
        {ring(t?.statements ?? 0, "Statements")}
        {ring(t?.functions ?? 0, "Functions")}
        {ring(t?.branches ?? 0, "Branches")}
        {report.generated && (
          <Tooltip label="Date du dernier rapport (npm run coverage)">
            <Text size="xs" c="dimmed" mt="md">
              généré {dayjs(report.generated).format("YYYY-MM-DD HH:mm")}
            </Text>
          </Tooltip>
        )}
      </Group>
      <Text size="xs" c="dimmed">
        Couverture des tests <b>unit</b> (vitest + @vitest/coverage-v8).
        L'intégration tape un serveur séparé → non mesurée ici.
      </Text>
      <DataGrid
        mode="client"
        data={files}
        columns={coverageColumns}
        getRowId={(f) => f.file}
        searchable
        searchPlaceholder="Rechercher un fichier…"
      />
    </Stack>
  );
}

function CountBadge({ n }: { n: number }) {
  return (
    <Badge size="xs" variant="light" color="gray">
      {n}
    </Badge>
  );
}

export default ModuleDetail;
