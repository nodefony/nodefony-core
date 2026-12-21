import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  entityRegistry,
  ormRegistry,
  RepositoryUnsubscribeStore,
  UNSUBSCRIBE_ENTITY,
} from "@nodefony/orm-core";
import type { IUnsubscribeRow } from "@nodefony/orm-core";
import { DrizzleOrm } from "../../nodefony/src/orm-core/index";
import { registerUnsubscribeEntity } from "../../nodefony/entity/unsubscribeEntity";
import type { SqlDialect } from "../../nodefony/interfaces/IDrizzleConfig";
import { runUnsubscribeStoreContract } from "../../../../../nodefony/src/tests/support/unsubscribeStoreContract";

/**
 * Enveloppe Drizzle du **banc de contrat UNIQUE** du registre des
 * désinscriptions (le banc vit au cœur, propriétaire de `IUnsubscribeStore`) :
 * cycle de vie ORM et harnais, **aucune assertion ici**.
 *
 * SQLite : un fichier temporaire, supprimé en fin de suite.
 */
export interface IUnsubscribeStoreContractOptions {
  dialect: SqlDialect;
  connector: string;
  /** URL du serveur ; absente = SQLite sur fichier temporaire. */
  url?: string | undefined;
}

export function runUnsubscribeStoreContractOn(
  opts: IUnsubscribeStoreContractOptions,
): void {
  const { dialect, connector } = opts;
  let dir: string | null = null;
  let orm: DrizzleOrm;
  let store: RepositoryUnsubscribeStore;

  const connection = (): { filename?: string; url?: string } => {
    if (opts.url !== undefined) return { url: opts.url };
    dir ??= mkdtempSync(path.join(tmpdir(), "nf-unsubscribe-"));
    return { filename: path.join(dir, "unsubscribe.db") };
  };

  beforeAll(async () => {
    registerUnsubscribeEntity(connector, dialect); // AVANT connect
    orm = new DrizzleOrm(connector, { dialect, ...connection() });
    await orm.connect();
    store = new RepositoryUnsubscribeStore(
      orm.getRepository<IUnsubscribeRow>(UNSUBSCRIBE_ENTITY),
    );
  });

  afterAll(async () => {
    await orm?.getRepository(UNSUBSCRIBE_ENTITY).delete({});
    await orm?.disconnect();
    entityRegistry.unregister(UNSUBSCRIBE_ENTITY, connector);
    ormRegistry.unregister(connector);
    if (dir !== null)
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
  });

  runUnsubscribeStoreContract({
    store: () => store,
    clear: async () => {
      await orm.getRepository(UNSUBSCRIBE_ENTITY).delete({});
    },
  });
}
