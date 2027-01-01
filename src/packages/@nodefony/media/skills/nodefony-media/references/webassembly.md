# WebAssembly — quand oui, quand non

> **La réponse courte : non pour le son, non pour manipuler des flux, non pour désentrelacer. Oui
> pour UN cas : décoder une vidéo que le navigateur refuse, sur un ordinateur.** Le son et le
> décodage ont été écrits et mesurés ; le reste est écarté par raisonnement, et le tableau le dit.
> Ne refais pas ces essais sans une raison nouvelle (§ 4).

## 1. Le verdict, par usage

| Tu veux accélérer…                       | WebAssembly ? | Ce qui a été mesuré                                                                                                     | À faire à la place                                                         |
| ---------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| les tranches d'une console               | **non**       | hors ligne ×1,9 plus vite ; **en temps réel aucun gain** : 83 % du budget contre 81 à 87 %                              | les nœuds natifs de Web Audio (ceux de la lib)                             |
| la même console, au silence              | **pire**      | 72 % contre 41 % : un worklet calcule sur du silence, un nœud natif non. Revu sur l'écran réel : 87 % contre 57 %       | idem                                                                       |
| les vumètres (noyau SIMD)                | **non**       | hors ligne 285 µs contre 390 par bloc ; **en temps réel** 99 % contre 100, puis 105 contre 107                          | moins de points et moins de messages : `createPeakBank`, `createMeterFeed` |
| la conversion d'un flux (TS, MP4)        | **non**       | pas mesuré : ce sont des octets déplacés, hls.js et `format/` le font en TypeScript                                     | `…/format`, dans un Worker si c'est long                                   |
| le désentrelacement                      | **non**       | pas mesuré en WebAssembly : le GPU rend la même image que bwdif, sans prendre de processeur                             | `deinterlace` ([`api/web-video.md`](api/web-video.md))                     |
| décoder une vidéo que le navigateur lit  | **non**       | le décodeur du navigateur est matériel, ou natif                                                                        | `<video>`, sinon `VideoDecoder` dans un Worker                             |
| décoder un H.264 PAFF refusé, ordinateur | **oui**       | images identiques à ffmpeg (267 sur 267), 58,8 images/s sur un cœur de 2018, soit 2,35 fois le temps réel ; 380 Ko gzip | § 3                                                                        |
| le même, sur une petite carte ARM        | **non**       | pas mesuré : le ré-encodage natif y prend déjà 2,2 à 2,4 cœurs                                                          | ré-encoder sur le serveur                                                  |

Les pour cent sont ceux du budget du fil audio, sur un Raspberry Pi 3 B+ ; le protocole est dans
[`mesures.md`](mesures.md). Sur un ordinateur, le
temps réel n'a pas été comparé ; la console native y a de la marge, donc peu à gagner.

## 2. Pourquoi ça ne paie pas pour le son

- **Le calcul n'est pas le coût.** Ce qui coûte : faire entrer les canaux dans le worklet (environ
  10 points pour 27 entrées, quel que soit le langage) et poster des messages (≈ 300 µs dans le
  bloc qui poste). WebAssembly n'enlève ni l'un ni l'autre.
- **Le code exécuté par V8, JavaScript ou WebAssembly, coûte environ deux fois plus en temps réel
  qu'hors ligne** sur cette carte ; le C++ du navigateur, non. La cause n'est pas connue.
- **Le hors ligne a menti deux fois** (tranches, puis vumètres) : un `OfflineAudioContext` compare
  deux noyaux, il ne décide jamais.

## 3. Le cas qui paie : un décodeur vidéo de secours

La lib n'en livre pas ; elle offre les portes pour le brancher ([`video.md`](video.md) « Un décodeur
à soi »). Ce qui a été construit et mesuré : le décodeur `h264` de ffmpeg seul, compilé en
WebAssembly SIMD à un fil, dans un Worker ; hls.js garde le son, l'horloge du son commande l'image.

- **Tenue** : 10 min de direct, 0 erreur ; écart image et son : médiane +3,5 ms, de −6,3 à +14,4 ms.
- **Marge mince** : 1,9 à 2,5 fois le temps réel dans la page. Une machine chargée tombe à
  15 images/s : il faut un essai réel, puis un repli sur le ré-encodage.
- **Juger après 50 images** : V8 commence par son compilateur rapide, plus lent à l'exécution.
- **Avant de l'écrire, essaie `VideoDecoder`** (WebCodecs) sur le vrai flux : s'il passe, pas de
  WebAssembly du tout.
- **Ce que ça coûte** : la LGPL de ffmpeg (module chargé à part, sources fournies), les brevets du
  H.264, le plein écran et l'image dans l'image natifs perdus.

## 4. Avant d'essayer quand même

1. Écris ce qui a changé depuis ces mesures : autre cible, autre moteur, autre calcul.
2. Mesure **en temps réel, sur la cible, avec écran**, variantes entrelacées ; sous 4 points
   d'écart, c'est du bruit.
3. Compte aussi **le silence**, la mémoire et le poids téléchargé.
4. Vérifie que le module est bien celui qui tourne : au premier essai, le `.wasm` répondait 404 et
   c'est la version native qui était mesurée.

Seule piste jamais essayée : toute la console dans UN worklet (tranches, bus et vumètres), pour
supprimer les entrées de mesure. Estimée, pas prouvée.

## 5. Si tu en écris un

- **Charger** : `compileWasm`, `addProcessor`, `createAudioKernel`, expérimentaux
  ([`api/web.md`](api/web.md), `@nodefony/media/runtime`).
- **CSP** : `'wasm-unsafe-eval'` dans `script-src`, sinon refus ([`pieges.md`](pieges.md)).
- **Une seule instance** par `AudioWorkletGlobalScope` : chacune réserve environ 10 Go d'adresses,
  et une cinquantaine épuise un ARM 64 bits.
- **Plusieurs fils** : `SharedArrayBuffer`, donc une page isolée (COOP et COEP).
- **Prouver le son** : la même sortie que la version native, à 1e-5 près, avant de parler de vitesse.
