---
title: "Passation — tenir la lib média après son entrée dans le core"
lang: fr
publish: false
tags: [media, passation]
---

# Passation — tenir la lib média

La lib est née dans une application de l'auteur, puis est entrée ici avec son historique. **Depuis la
fusion, c'est ce dépôt qui en est responsable** : le code, les tests, les ADR, le skill, les tickets.
L'application d'origine devient une consommatrice, et reste le banc d'essai du terrain (télévision,
console, kiosque).

Cette page dit ce que le code ne dit pas : les exigences de l'auteur, les défauts des autres que la lib
contourne, ce qui n'a jamais été essayé en vrai, ce qu'il ne faut pas refaire. L'avancement, lui, vit dans les tickets.

## 1. Où est quoi

| Tu cherches                                         | C'est dans                                                   |
| --------------------------------------------------- | ------------------------------------------------------------ |
| une décision et sa raison (D1 à D29)                | ADR-0034 ; le lecteur : ADR-0035 ; la performance : ADR-0036 |
| ce qui a été lu avant de décider                    | les veilles, à côté de cette page                            |
| une norme, un article, un jeu de données : son lien | `references.md`                                              |
| pourquoi un budget vaut ce qu'il vaut               | `budgets-journal.md`                                         |
| se servir de la lib, ses pièges, les normes         | le skill `nodefony-media` du module                          |
| la documentation des personnes, français et anglais | `docs/` et `docs/en/` du module                              |
| refaire un dessin ou une courbe de la documentation | `scripts/figures/build.mjs` du module                        |
| quel outil lancer, comment lire son résultat        | le skill, `references/outils.md`                             |
| mesurer sans se tromper                             | le skill, `references/mesures.md`                            |
| lancer et comprendre les tests                      | `tests/README.md` du module                                  |
| la carte, les invariants, les nombres choisis       | `carte-et-invariants.md`                                     |
| ce qui a été essayé, les bancs, les tests instables | `essais-et-bancs.md`                                         |
| ce qui reste à faire                                | les tickets, sous l'épopée #459                              |

**La documentation.** Une page française changée périme sa traduction : la mettre à jour, puis son
`sourceHash`, sinon le site refuse de se bâtir. Les dessins et les courbes sont CALCULÉS par
`scripts/figures/` : ne pas les retoucher à la main, `docImages.test.ts` le voit. Les captures
`.webp` montrent la console de l'application d'origine, prises le 2026-12-31 : leur outil n'est pas
ici, une page de démonstration du core devra les refaire. Aucune image de télévision, aucun nom de
chaîne ; crédits des photos dans `NOTICE`.

## 2. Les exigences de l'auteur

Elles valent pour tout changement. La colonne de droite dit ce qui les garde.

| Exigence                                                                                                                                                                                                                 | Gardée par                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| **La lib est générique** : aucun réglage pensé pour une machine, un boîtier ou un fournisseur ; pas d'heuristique selon la mémoire de l'appareil. Un problème local se règle dans l'application, par une option publique | relecture                                            |
| **Chaque choix de format cite sa norme et sa section**, jamais « ffmpeg fait comme ça ». Non lu = « non vérifié ». Quand une norme définit un comportement, on le suit tel quel                                          | relecture ; copies hors ligne dans le skill          |
| **Ne rien interdire** : des couches interchangeables, des défauts dits « par défaut » ; une vraie limite est un refus codé (D11), avec sa sonde                                                                          | `reason` des erreurs                                 |
| **La performance ne se gagne jamais en retirant** une fonction, une piste ou de la qualité                                                                                                                               | bancs, budgets                                       |
| **Chemin chaud** : aucune allocation par image ni par bloc audio, chaque `VideoFrame` fermée sur tous les chemins, chaque file bornée                                                                                    | bancs ; relecture                                    |
| **Le navigateur travaille avant le serveur** quand il le peut                                                                                                                                                            | —                                                    |
| **Horloges à l'image près** : la lib doit pouvoir tenir une conduite de spectacle (D18)                                                                                                                                  | `run.mjs cued`, resté dans l'application             |
| **Une source qui a image et son est UNE tranche** ; une source et une sortie sont des objets typés, une source par norme (D25, D26)                                                                                      | types                                                |
| **Le binaural est le format d'une SORTIE**, jamais un mode global : la salle reste en enceintes pendant que le casque écoute                                                                                             | types (D25)                                          |
| **Changer d'écoute se prouve** : l'état affiché est RELU de ce qui est en service, jamais supposé                                                                                                                        | `listenWitness` côté application                     |
| **Trouver LA cause** avant de corriger : carte de tout le système, cas difficiles, une recommandation, puis le code                                                                                                      | —                                                    |
| **Un test qui rougit sous charge est un défaut du test**                                                                                                                                                                 | `machineWitness.ts`, projet `bench`                  |
| **Documents publics en termes techniques** : ni chaîne, ni émission, ni opérateur                                                                                                                                        | le script d'import les a retirés ; relecture ensuite |
| **Une maquette n'est pas une spécification**                                                                                                                                                                             | —                                                    |
| **Un outil de mesure se range avec sa documentation**, et ce qu'on apprend va dans le skill le jour même                                                                                                                 | `clientMediaSkill.test.ts`                           |
| **Un budget ne se relève qu'avec l'accord de l'auteur**, mesure en main                                                                                                                                                  | `size:check`                                         |
| Une démonstration livrée ici n'emploie que des sons CC0, du domaine public, ou une licence qui le permet                                                                                                                 | relecture                                            |

## 3. Les défauts des autres que la lib contourne

À relire à chaque version majeure d'un navigateur ou d'hls.js. Les reproductions autonomes sont dans
`tests/repros/` (`node tests/repros/serve.mjs`).

| Défaut                                                                                               | Ticket                                                                                                 | Contournement                                                                                                               | Quand le retirer                                                                                |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Chrome : `cancelAndHoldAtTime` puis une courbe → exception ou saut                                   | crbug 581931898 ; `chrome-cancel-and-hold.html`                                                        | courbes posées bout à bout, `web/spatial/Spatializer.ts`                                                                    | **à garder** : moins cher de toute façon                                                        |
| Chrome sur Mac Intel : l'encodeur H.264 matériel qui a reçu une image RGB écrête le sous-noir        | crbug 598655800 (enquête ouverte, non reproduit sur puce Apple par Google) ; `chrome-encoder-rgb.html` | un encodeur NEUF au passage RGB → YUV (`renew`, `web/capture/encoder.ts`)                                                   | la page rend 12 / 20 / 235 partout ; test « sous-noir » de `clientMediaCaptureChrome`           |
| Safari : une `VideoFrame` enveloppée deux fois à des dates différentes, puis encodée → la page tombe | WebKit #335907 ; `webkit-double-video-frame.html`                                                      | `clone()` dans `web/mixer/host.ts` ; `copyTo` en mémoire pour l'image tenue par l'enregistreur (`clone()` ne suffit pas là) | la page va au bout ; `clone()` peut rester, il ne coûte rien                                    |
| Safari : le son d'une `<video>` MSE est muet dans Web Audio                                          | WebKit 266922                                                                                          | le son décodé à côté, `openLiveAudio`                                                                                       | l'élément rend du son dans une prise Safari                                                     |
| Safari : un flux de son SANS FIN joue mais donne zéro à Web Audio                                    | aucun ticket                                                                                           | `httpStreamDriver` décode lui-même (`sound: "auto"`)                                                                        | idem                                                                                            |
| Chrome refuse un départ sans image IDR                                                               | crbug 424836493                                                                                        | réparation de l'image d'entrée (`planEntry`, `prepareEntry`)                                                                | jamais tant que la diffusion ouvre sur des images I                                             |
| hls.js : retour sur une langue déjà écoutée en direct, le son ne revient pas                         | hls.js #8236 (ticket seul, choix de l'auteur)                                                          | `selectAudio`, `web/player/engines/hlsjs.ts`                                                                                | essai « retour à chaud sur une langue déjà écoutée » de `clientMediaPlayerChrome` vert sans lui |
| hls.js : une unité NAL non spécifiée coupée entre deux PES arrête Chrome                             | hls.js, demande de fusion #8291 ; `hls-nal-split.mjs`                                                  | la lib écrit du remplissage (type 12), jamais un type 30, `format/mpegts.ts`                                                | peut rester : conforme et sans coût                                                             |
| ffmpeg : le muxeur HLS fMP4 date mal la première image de chaque segment                             | aucun ticket (vu en 9.0.1)                                                                             | `repairFirstDate`, `format/fragmentDates.ts`                                                                                | `fragment-dates.mjs` ne trouve plus de date en double                                           |
| Firefox : une vidéo à pixels non carrés est agrandie par le processeur à chaque envoi au GPU         | aucun ticket                                                                                           | envoi à la taille codée, `web/mixer/gl.ts`                                                                                  | cadence mesurée sans lui                                                                        |
| `node-web-audio-api` : `getChannelData()` rend de la mémoire libérée                                 | ticket #80 en amont                                                                                    | `copyFromChannel` partout (`tests/offlineRender.ts`)                                                                        | la reproduction du ticket passe                                                                 |

Deux juges à ne pas croire : **ComplianceWarden** signale à tort `mfro`/`mfra` sur tout MP4 fragmenté
(gpac/ComplianceWarden #114), il n'entre pas dans les tests avant correction ; et le partage d'**une
fenêtre** dans Safari échoue aussi sur la démonstration officielle de WebRTC : ce n'est pas la lib.

## 4. Les défauts connus de la lib

- « LUFS indisponible » dans Brave : cause non trouvée.
- Un petit claquement quand on lève le solo d'un sous-groupe (D14).
- Un changement de géométrie en plein flux, sans `emptied`, n'est pas vu par le désentrelaceur.
- Flash et blip d'une amorce : jusqu'à +22,7 ms dans Safari, accepté pour la première version.
- L'écran PRÊT lu noir 2 fois sur 6 dans un banc, jamais revu : cause non trouvée ; le banc distingue
  depuis une lecture vide d'un noir dessiné.
- Prise MP4 page cachée sous Firefox : l'image est tenue (#1274).
- Sonie au-delà de 48 kHz : ITU-R BS.1770-6 (12/2026), annexe 1, pièce jointe 2 (p. 17-18 ; https://www.itu.int/rec/R-REC-BS.1770), demande de couper au-dessus de 24 kHz avant la
  mesure ; `loudnessKernel` ne le fait pas. Sans effet à 48 kHz.
- `ILatencyReport.roundTrip` n'est jamais rempli par la lib : c'est à l'application de le faire.

## 5. Ce qui n'a JAMAIS été essayé en vrai

À ne pas présenter comme acquis. Les bancs prouvent le calcul, pas l'appareil.

- un ampli 5.1 ou 7.1 piloté par la console depuis un ordinateur (depuis une petite carte en HDMI, l'ordre
  des canaux a été écouté le 2026-12-10), et une carte à plus de deux canaux ;
- un appareil débranché pendant l'antenne ;
- l'iPhone : plein écran et son du lecteur dans sa dernière version ;
- un service WHIP du commerce ; un lecteur embarqué EN DIRECT ;
- la boîte de partage d'écran de Chrome par une personne (les bancs la contournent) ;
- plusieurs décisions de D26 dans Safari et Firefox : chacune porte « non essayé » dans l'ADR ;
- l'écho du son Web Audio en appel (#1096) : demande deux postes, micro et haut-parleurs ;
- l'image d'un écran AirPlay : son retard n'est pas mesuré (celui du son l'est : +325 ms, alors que
  Chrome annonçait 82 ms ; outil `airplayLatency.ts`).

## 6. Ce qui a été essayé et ÉCARTÉ — ne pas repayer

| Piste                                            | Pourquoi non                                                                                                |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| hls.js piloté à la main dans chaque écran        | relances, langue, entrée réparée : c'est `createPlayer`                                                     |
| un décodeur WebAssembly DANS la lib              | la lib n'embarque aucun codec ; le module de l'application se branche par `hlsAttach` et `frames`           |
| le calcul audio en WebAssembly ou en Worker      | le calcul n'est pas en cause : les nœuds natifs sont déjà en C++ ; le coût est dans les messages (ADR-0036) |
| `SharedArrayBuffer`                              | exige COOP et COEP, que toute l'application devrait porter                                                  |
| débrancher les étages neutres d'une tranche      | refusé par l'auteur : le cas défavorable est « tout actif »                                                 |
| une toile pour tenir l'image arrêtée d'une prise | Chrome change la description H.264, la prise tombe                                                          |
| `mergePaffSegment` pour Chrome                   | ne sert qu'à WebKit ; Chrome demande une variante désentrelacée                                             |
| des paquets npm « kits » par source              | refusés par l'auteur : une application ajoute SA source dans son code (`exampleSource.ts`)                  |
| égaliser l'écart gauche/droite de SADIE II       | il vient de la tête mesurée (tournée d'environ 0,7°), pas de la chaîne (D22)                                |
| extraire le flux d'un site de vidéos             | contraire à ses conditions ; seul le lecteur officiel embarqué (D28)                                        |

Avant d'accuser le code d'une image perdue : la charge (conteneurs, autre onglet), la **chaleur**
(`pmset -g therm` sur Mac), la barre de développement (#1277). Protocole : `mesures.md`.

## 7. Ce qui n'est PAS dans le dépôt, et pourquoi

| Quoi                                                     | Pourquoi                      | Comment s'en passer                                                             |
| -------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------- |
| les captures de vraies émissions                         | œuvres protégées              | les fixtures n'en gardent que les en-têtes ; `NF_PAFF_SAMPLE` désigne la tienne |
| les fichiers de conformité MPEG                          | non redistribuables           | téléchargés par le test (`tests/README.md`)                                     |
| les mesures SADIE II (117 Mo)                            | poids                         | `NF_SADIE_DIR` ; `ku100.ts` en est déjà calculé, licence dans `NOTICE`          |
| ITU-R BS.2127, ISO/IEC, 3GPP                             | droits : cités, jamais copiés | `normes.md` donne l'adresse                                                     |
| le calcul de référence BS.2127 (Python, moteur de l'UER) | pas de Python dans ce dépôt   | ses résultats sont les étalons JSON de `tests/bs2127/`                          |
| les maquettes HTML                                       | jetables, dans l'application  | l'ADR porte les décisions                                                       |

## 8. Les gestes courants

- **Ajouter une entrée** : `exports` avec sa condition `nodefony-source`, un budget, sa page dans
  `references/api/`, sa ligne au § 3 du `SKILL.md`. `clientMediaSkill` et `clientMediaIsomorphic`
  tombent si l'un manque.
- **Ajouter ou renommer un export** : son TSDoc, l'unité dans le nom ou dans le TSDoc, sa ligne dans la
  page d'API. `clientMediaTypes` et `clientMediaSkill` le vérifient.
- **Monter hls.js** : le § 3 ci-dessus, puis `clientMediaPlayerChrome` et `clientMediaServerLiveChrome`.
- **Un défaut du terrain** : le reproduire au banc AVANT de demander un nouvel essai à la personne.
- **Une cadence ou un poids annoncé** : le protocole de `mesures.md`, sinon le chiffre ne vaut rien.
