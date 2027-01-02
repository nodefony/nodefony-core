import { CliKernel, type IAdminApi, type ILiveCommand } from "nodefony";

/** Ce que les commandes servies lisent du noyau, réduit à ces suites. */
interface IFakeApplication {
  /** Le plan d'administration ; absent : aucun module ne le sert. */
  readonly broker?: { list(): readonly IAdminApi[] } | undefined;
  /** La carte rendue par le service `devkit`. */
  readonly card?: unknown;
}

/**
 * Les VRAIES commandes intégrées du framework, devant une application factice :
 * `inspect`, `card` et `env` sont celles que l'utilisateur tape, et leurs
 * outils se déduisent d'elles — un double les ferait passer pour conformes.
 */
export function frameworkCommands(app: IFakeApplication = {}): ILiveCommand[] {
  const cli = new CliKernel("development");
  const services: Record<string, unknown> = {
    adminBroker: app.broker,
    devkit: { getCard: () => app.card ?? { app: "banc" } },
  };
  cli.container?.set("kernel", {
    environment: "development",
    isTTY: false,
    getModules: () => ({}),
    container: { get: (name: string) => services[name] },
  });
  cli.registerBuiltinCommands();
  return cli.liveCommands();
}
