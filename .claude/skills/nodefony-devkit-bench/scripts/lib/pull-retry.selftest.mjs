#!/usr/bin/env node
/**
 * Auto-contrôle du réessai de téléchargement d'image : il relance sur une
 * panne RÉSEAU, et seulement sur elle.
 *
 * `--prove` ampute la reconnaissance de la panne réseau et exige que les cas
 * tombent : une sonde qui reste verte débranchée n'éprouve rien.
 *
 * Usage :
 *   node lib/pull-retry.selftest.mjs
 *   node lib/pull-retry.selftest.mjs --prove
 */
import { isTransientPullFailure, pullWithRetry } from "./pull-retry.mjs";

const PROVE = process.argv.includes("--prove");

/** La règle AMPUTÉE — ce qu'on avait avant : aucun réessai. */
const debranchee = () => false;
const reconnait = PROVE ? debranchee : isTransientPullFailure;

/** Le vécu exact, run 48284808767 (quay.io, image Keycloak). */
const EOF_VECU =
  "227bdb4b4505 Pull complete 0B\nshort read: expected 87520170 bytes but got 2097153: unexpected EOF";

/** Rejoue une suite d'essais ; rend le nombre d'essais consommés. */
function scenario(essais) {
  let i = 0;
  const pauses = [];
  const res = pullWithRetry(() => essais[Math.min(i++, essais.length - 1)], {
    sleep: (ms) => pauses.push(ms),
    log: () => {},
    isTransient: reconnait,
  });
  return { ...res, appels: i, pauses };
}

const ECHEC_RESEAU = { status: 1, output: EOF_VECU };
const ECHEC_NOM = {
  status: 1,
  output:
    "Error response from daemon: manifest for quay.io/keycloak/keycloak:99.0 not found: manifest unknown",
};
const SUCCES = { status: 0, output: "keycloak Pulled" };

const cas = [
  {
    quoi: "la coupure vécue (`short read … unexpected EOF`) est réseau",
    calcul: () => reconnait(EOF_VECU),
    attendu: true,
  },
  {
    quoi: "un délai TLS est réseau",
    calcul: () => reconnait("net/http: TLS handshake timeout"),
    attendu: true,
  },
  {
    quoi: "un 503 du registre est réseau",
    calcul: () =>
      reconnait("received unexpected HTTP status: 503 Service Unavailable"),
    attendu: true,
  },
  {
    quoi: "une étiquette inexistante N'EST PAS réseau",
    calcul: () => reconnait(ECHEC_NOM.output),
    attendu: false,
  },
  {
    quoi: "une coupure puis un succès → 2 essais, succès",
    calcul: () => {
      const r = scenario([ECHEC_RESEAU, SUCCES]);
      return `${r.status}/${r.appels}/${r.pauses.join(",")}`;
    },
    attendu: "0/2/10000",
  },
  {
    quoi: "trois coupures → s'arrête à 3 essais, échec rendu",
    calcul: () => {
      const r = scenario([ECHEC_RESEAU]);
      return `${r.status}/${r.appels}`;
    },
    attendu: "1/3",
  },
  {
    quoi: "un nom faux → 1 seul essai, aucun réessai",
    calcul: () => {
      const r = scenario([ECHEC_NOM, SUCCES]);
      return `${r.status}/${r.appels}`;
    },
    attendu: "1/1",
  },
];

let verts = 0;
let rouges = 0;
for (const c of cas) {
  const obtenu = c.calcul();
  const ok = obtenu === c.attendu;
  if (ok) verts += 1;
  else rouges += 1;
  process.stdout.write(
    `  ${ok ? "✅" : "❌"} ${c.quoi}${ok ? "" : ` (obtenu : ${String(obtenu)})`}\n`,
  );
}

if (PROVE) {
  // Débranchée, la reconnaissance rend toujours `false` : les trois motifs
  // réseau et les deux scénarios de réessai doivent tomber.
  const attendus = 5;
  if (rouges < attendus) {
    process.stdout.write(
      `\n❌ règle débranchée : ${rouges} cas tombé(s), ${attendus} attendus — la panne réseau n'est pas exercée\n`,
    );
    process.exit(2);
  }
  process.stdout.write(
    `\n✅ débranchée, la règle fait tomber ${rouges} cas — elle mord bien\n`,
  );
  process.exit(0);
}

process.stdout.write(
  `\n━━ ${verts}/${cas.length} : le réessai d'un téléchargement coupé\n`,
);
process.exit(rouges === 0 ? 0 : 1);
