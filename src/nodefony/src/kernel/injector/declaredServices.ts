import Injector from "./injector";
import type { ServiceConstructor } from "../Kernel";

/** Construit et enregistre UN service déclaré, avec la politique d'échec de son module. */
type ServiceBuild = () => Promise<void>;

/** Une déclaration : `started` passe à `true` AVANT la construction (cf cycles). */
interface IDeclaration {
  started: boolean;
  run: ServiceBuild;
}

/** Un registre par kernel ; il disparaît avec lui. */
const registries = new WeakMap<object, DeclaredServices>();

/**
 * Services déclarés par `@services([...])`, TOUS modules confondus.
 *
 * `orderServicesByDependencies` range la liste d'UN module ; il ne sait rien des
 * autres. Or un service peut réclamer celui d'un module dont le tour n'est pas
 * venu : l'injecteur le construisait alors sans son module, et son constructeur
 * cassait. Ici, chaque dépendance déclarée ailleurs est construite d'abord, par
 * SON module, donc avec son argument, son `init` et sa politique d'échec.
 *
 * Seul ce qui est réclamé trop tôt change de place : sans dépendance entre
 * modules, l'ordre de démarrage est inchangé.
 */
export class DeclaredServices {
  readonly #byClass = new Map<ServiceConstructor, IDeclaration>();

  /**
   * Le registre d'un kernel, créé à la première demande.
   *
   * @param kernel - le kernel dont les modules déclarent des services.
   * @returns le registre unique de ce kernel.
   */
  static of(kernel: object): DeclaredServices {
    let registry = registries.get(kernel);
    if (registry === undefined) {
      registry = new DeclaredServices();
      registries.set(kernel, registry);
    }
    return registry;
  }

  /**
   * Déclare un service, sans rien construire.
   *
   * @param service - la classe déclarée.
   * @param build - sa construction par le module qui la déclare.
   * @returns la construction à lancer au tour du module : elle ne s'exécute
   *   qu'une fois, et rend à chaque appel le même résultat, échec compris.
   */
  declare(service: ServiceConstructor, build: ServiceBuild): ServiceBuild {
    let result: Promise<void> | null = null;
    const declaration: IDeclaration = {
      started: false,
      run: () => {
        if (result === null) {
          declaration.started = true;
          result = this.prepare(service).then(build);
        }
        return result;
      },
    };
    // La même classe déclarée par deux modules : la première fait foi pour qui
    // la réclame ; la seconde garde son comportement (remplacement averti).
    if (!this.#byClass.has(service)) this.#byClass.set(service, declaration);
    return declaration.run;
  }

  /**
   * Construit d'abord les services déclarés dont `service` dépend.
   *
   * Une dépendance déjà commencée est laissée : soit elle est prête, soit elle
   * attend celle-ci — un cycle, que l'injecteur nomme en le refusant.
   *
   * @param service - la classe sur le point d'être construite.
   * @param visited - classes déjà parcourues (dépendances non déclarées).
   */
  async prepare(
    service: ServiceConstructor,
    visited = new Set<ServiceConstructor>(),
  ): Promise<void> {
    for (const name of Injector.dependencyNamesOf(service)) {
      if (!Injector.isRegistered(name)) continue;
      const dependency = Injector.get(name);
      if (visited.has(dependency)) continue;
      visited.add(dependency);
      const declaration = this.#byClass.get(dependency);
      if (declaration === undefined) {
        // Non déclarée : l'injecteur la construira à la demande, et lui
        // cherchera ses propres dépendances.
        await this.prepare(dependency, visited);
      } else if (!declaration.started) {
        await declaration.run();
      }
    }
  }
}
