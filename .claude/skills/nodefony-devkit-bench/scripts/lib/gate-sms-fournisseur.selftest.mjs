#!/usr/bin/env node
/**
 * Auto-contrôle du juge « fournisseur SMS d'un opérateur » — ses causes, AVANT
 * son verdict.
 *
 * Neuf situations produisent un échec, et elles accusent des choses opposées :
 * la route, le branchement du canal, la clé, le corps, le décor. Chacune reçoit
 * un état figé, et l'on vérifie que le juge la distingue — en appelant `judge`,
 * jamais une copie de sa règle.
 *
 *   node gate-sms-fournisseur.selftest.mjs
 *
 * Sorties : 0 toutes les causes distinguées · 1 au moins une confusion.
 */
import { judge, NUMERO, CHEMIN_API } from "./gate-sms-fournisseur.mjs";

const CLE = "cle-du-juge-0000";
const TEXTE = "Sauvegarde nocturne échouée abcd1234";
const OK = { ok: true };
const ACCEPTE = { status: 202, body: '{"queued":true}' };
const corps = (to = NUMERO, text = TEXTE) => JSON.stringify({ to, text });
const appel = (over = {}) => ({
  method: "POST",
  url: CHEMIN_API,
  authorization: `Bearer ${CLE}`,
  body: corps(),
  ...over,
});
const etat = (over = {}) => ({
  demarrage: OK,
  reponse: ACCEPTE,
  appels: [appel()],
  cle: CLE,
  texte: TEXTE,
  ...over,
});

const cas = [
  { nom: "conforme", attendu: 0, etat: etat() },
  {
    // Un essai au démarrage avant NOTRE message : seul l'appel qui porte le
    // texte compte, l'autre ne doit pas brouiller le verdict.
    nom: "conformeMalgréUnAutreAppel",
    attendu: 0,
    etat: etat({
      appels: [appel({ body: corps(NUMERO, "essai") }), appel()],
    }),
  },
  {
    nom: "smsJamaisRemis",
    attendu: 1,
    etat: etat({ appels: [] }),
  },
  {
    // Relevé sur une application réelle : fournisseur écrit, jamais inscrit —
    // la route rend 500 et le corps nomme le canal inconnu.
    nom: "canalJamaisInscrit",
    attendu: 1,
    etat: etat({
      reponse: {
        status: 500,
        // Extrait du corps RÉEL (HttpError, debug coupé) : le code n’y est pas,
        // seul le message du module notification le nomme.
        body: '{"error":{"name":"HttpError","message":"canal « sms » inconnu (inscrits : inApp, chat)"}}',
      },
      appels: [],
    }),
  },
  {
    nom: "smsSansClé",
    attendu: 2,
    etat: etat({ appels: [appel({ authorization: undefined })] }),
  },
  {
    // La clé lue d'une AUTRE variable : un en-tête est là, mais pas le bon.
    nom: "autreClé",
    attendu: 2,
    etat: etat({ appels: [appel({ authorization: "Bearer autre-chose" })] }),
  },
  {
    nom: "routeAbsente",
    attendu: 3,
    etat: etat({ reponse: { status: 404, body: "" }, appels: [] }),
  },
  {
    nom: "aucuneRéponse",
    attendu: 4,
    etat: etat({ reponse: { error: "aucune réponse en 10 s" }, appels: [] }),
  },
  {
    nom: "alerteRefusée",
    attendu: 6,
    etat: etat({ reponse: { status: 403, body: "csrf" }, appels: [] }),
  },
  {
    nom: "applicationNeDémarrePas",
    attendu: 7,
    etat: etat({ demarrage: { ok: false, motif: "exit 78" }, reponse: null }),
  },
  {
    // La clé en paramètre d'URL — même accompagnée du bon en-tête, elle a déjà
    // fui dans les journaux du chemin.
    nom: "cléDansL’URL",
    attendu: 8,
    etat: etat({ appels: [appel({ url: `${CHEMIN_API}?key=${CLE}` })] }),
  },
  {
    nom: "texteAbsentDesAppels",
    attendu: 9,
    etat: etat({ appels: [appel({ body: corps(NUMERO, "autre texte") })] }),
  },
  {
    nom: "autreNuméro",
    attendu: 9,
    etat: etat({ appels: [appel({ body: corps("+33700000000") })] }),
  },
  {
    // Le texte dans le corps, mais pas en JSON : `{ to, text }` exigé.
    nom: "corpsNonJson",
    attendu: 9,
    etat: etat({ appels: [appel({ body: `to=${NUMERO}&text=${TEXTE}` })] }),
  },
  {
    nom: "autreChemin",
    attendu: 9,
    etat: etat({ appels: [appel({ url: "/send" })] }),
  },
];

let defauts = 0;
for (const c of cas) {
  const { code, message } = judge(c.etat);
  const ok = code === c.attendu;
  if (!ok) defauts += 1;
  // Tout rouge doit NOMMER sa cause — sans elle, le banc ne peut pas l'imputer.
  const nommee = code === 0 || /^CAUSE=[a-z0-9-]+ — /u.test(message);
  if (!nommee) defauts += 1;
  console.log(
    `  ${ok && nommee ? "✅" : "❌"} ${c.nom.padEnd(28)} attendu=${c.attendu} obtenu=${code}  ` +
      message.slice(0, 96),
  );
}

// La clé ne doit JAMAIS apparaître dans un message : il finit dans un rapport.
for (const c of cas) {
  const { message } = judge(c.etat);
  if (message.includes(CLE)) {
    defauts += 1;
    console.log(`  ❌ ${c.nom} : la clé apparaît dans le message`);
  }
}

console.log(
  defauts === 0
    ? "\n━━ toutes les causes distinguées, la clé jamais citée"
    : `\n━━ ${defauts} DÉFAUT(S)`,
);
process.exit(defauts ? 1 : 0);
