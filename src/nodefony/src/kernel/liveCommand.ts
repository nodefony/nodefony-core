/**
 * L'exécuteur de `command.execute` dans le serveur vivant (ADR-0013 §6,
 * amendement #538 lot 3) : il retrouve la commande par son nom et appelle son
 * `readState()` — jamais `generate()`, qui terminerait le serveur, écraserait
 * `kernel.command` et écrirait sur sa sortie standard. Il porte aussi Tab
 * (`command.complete`), servi par `complete()`.
 */
import type Command from "../command/Command";
import type { IReadStateContext } from "../command/readState";
import { NOT_LIVE, type CommandExecuteResult } from "../service/dev/devChannel";
import type { IRpcCall } from "../realtime/JsonRpcPeer";
import type { LiveCommandExecutor } from "./supervisorLink";
import {
  localOperatorCaller,
  type IAdminCaller,
} from "./adminPlane/adminCaller";

/**
 * Ce que l'exécuteur touche du CLI — `CliKernel.findCommand` le satisfait :
 * intégrées ET commandes de module, que `Cli.getCommand` ne voit pas. D'une
 * commande, il ne lit que `readState` et `complete`.
 */
export interface ICommandLookup {
  findCommand(name: string): Pick<Command, "readState" | "complete"> | null;
}

/** Le contexte d'un `readState()` servi par un appel du pair. */
class CallReadStateContext implements IReadStateContext {
  constructor(
    readonly columns: number,
    readonly call: IRpcCall,
  ) {}

  /** Lu à la demande : le signal du pair ne naît qu'à la première lecture. */
  get signal(): AbortSignal {
    return this.call.signal;
  }

  /** L'invite du superviseur : l'opérateur, devant son propre process. */
  get caller(): IAdminCaller {
    return localOperatorCaller();
  }

  progress(update: Parameters<IRpcCall["progress"]>[0]): boolean {
    return this.call.progress(update);
  }
}

/**
 * Construit l'exécuteur du serveur vivant.
 *
 * @param cli - le CLI qui porte les commandes (intégrées et de module) ;
 *   `null` (noyau sans CLI) : rien ne se sert en direct.
 * @returns l'exécuteur : `{ live: false }` quand la commande est inconnue, n'a
 *   pas de `readState()`, ou le refuse pour ces arguments (`null`).
 */
export function liveCommandExecutor(
  cli: ICommandLookup | null,
): LiveCommandExecutor {
  const execute = async (
    ...[params, call]: Parameters<LiveCommandExecutor>
  ): Promise<CommandExecuteResult> => {
    const command = cli?.findCommand(params.command);
    if (command?.readState === undefined) return NOT_LIVE;
    const result = await command.readState(
      params.arguments,
      new CallReadStateContext(params.columns, call),
    );
    return result === null
      ? NOT_LIVE
      : { live: true, code: result.code, parts: result.parts };
  };
  const complete: NonNullable<LiveCommandExecutor["complete"]> = async (
    params,
    call,
  ) => {
    const command = cli?.findCommand(params.command);
    if (command?.complete === undefined) return NOT_LIVE;
    const items = await command.complete(params.arguments, call);
    return items === null ? NOT_LIVE : { live: true, items };
  };
  return Object.assign(execute, { complete });
}
