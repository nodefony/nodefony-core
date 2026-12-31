import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DELIVERY_OUTBOX_ENTITY,
  entityRegistry,
  ormRegistry,
  RepositoryDeliveryOutbox,
} from "@nodefony/orm-core";
import type { IDeliveryOutboxRow, ITransaction } from "@nodefony/orm-core";
import { DrizzleOrm } from "../../nodefony/src/orm-core/index";
import { registerDeliveryOutboxEntity } from "../../nodefony/entity/deliveryOutboxEntity";
import type { SqlDialect } from "../../nodefony/interfaces/IDrizzleConfig";
import { runDeliveryOutboxContract } from "../../../../../nodefony/src/tests/support/deliveryOutboxContract";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { execRaw } from "./kit-migration";

/**
 * Enveloppe Drizzle du **banc de contrat UNIQUE** de la boîte d'envoi (le banc
 * vit au cœur, propriétaire de `IDeliveryOutbox`) : cycle de vie ORM et harnais,
 * **aucune assertion du contrat ici**. Deux connexions sur la même base — la reprise
 * concurrente se joue entre deux pools, comme entre deux instances.
 *
 * SQLite : un fichier temporaire (une base `:memory:` ne se partage pas entre
 * deux connexions), supprimé en fin de suite.
 */
export interface IDeliveryOutboxContractOptions {
  dialect: SqlDialect;
  connector: string;
  /** URL du serveur ; absente = SQLite sur fichier temporaire. */
  url?: string | undefined;
}

/**
 * Retire l'attente du disque sur une connexion SQLite, et vérifie que c'est fait.
 *
 * Le contrat n'éprouve pas la survie à une coupure de courant. Avec l'attente,
 * le cas des gros corps (~5 Mo écrits) durait 0,4 s ou 24 s selon le disque de
 * la machine Windows de la CI, et dépassait le délai du test.
 */
async function skipDiskSync(orm: DrizzleOrm): Promise<void> {
  await execRaw(orm, "sqlite", "PRAGMA synchronous = OFF");
  const row = orm
    .getNativeConnection<{ get(query: SQL): unknown }>()
    .get(sql`PRAGMA synchronous`);
  assert.deepEqual(row, { synchronous: 0 });
}

export function runDeliveryOutboxContractOn(
  opts: IDeliveryOutboxContractOptions,
): void {
  const { dialect, connector } = opts;
  const peerConnector = `${connector}_peer`;
  let dir: string | null = null;
  let orm: DrizzleOrm;
  let peerOrm: DrizzleOrm;
  let outbox: RepositoryDeliveryOutbox;
  let peer: RepositoryDeliveryOutbox;

  const connection = (): { filename?: string; url?: string } => {
    if (opts.url !== undefined) return { url: opts.url };
    dir ??= mkdtempSync(path.join(tmpdir(), "nf-outbox-"));
    return { filename: path.join(dir, "outbox.db") };
  };

  beforeAll(async () => {
    registerDeliveryOutboxEntity(connector, dialect); // AVANT connect
    registerDeliveryOutboxEntity(peerConnector, dialect);
    const target = connection();
    orm = new DrizzleOrm(connector, { dialect, ...target });
    await orm.connect();
    peerOrm = new DrizzleOrm(peerConnector, { dialect, ...target });
    await peerOrm.connect();
    if (dialect === "sqlite") {
      await skipDiskSync(orm);
      await skipDiskSync(peerOrm);
    }
    outbox = new RepositoryDeliveryOutbox(
      orm.getRepository<IDeliveryOutboxRow>(DELIVERY_OUTBOX_ENTITY),
    );
    peer = new RepositoryDeliveryOutbox(
      peerOrm.getRepository<IDeliveryOutboxRow>(DELIVERY_OUTBOX_ENTITY),
    );
  });

  afterAll(async () => {
    await orm?.getRepository(DELIVERY_OUTBOX_ENTITY).delete({});
    await peerOrm?.disconnect();
    await orm?.disconnect();
    entityRegistry.unregister(DELIVERY_OUTBOX_ENTITY, connector);
    entityRegistry.unregister(DELIVERY_OUTBOX_ENTITY, peerConnector);
    ormRegistry.unregister(connector);
    ormRegistry.unregister(peerConnector);
    if (dir !== null)
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
  });

  runDeliveryOutboxContract<ITransaction>({
    outbox: () => outbox,
    peer: () => peer,
    clear: async () => {
      await orm.getRepository(DELIVERY_OUTBOX_ENTITY).delete({});
    },
    transaction: async (work) => {
      await orm.transaction(work);
    },
  });
}
