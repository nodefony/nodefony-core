# Noyaux natifs de `@nodefony/media`

Du calcul audio écrit en Rust, livré en WebAssembly. Le `.wasm` est versionné : installer ou bâtir
le paquet n'exige pas Rust. Ce dossier n'est pas publié.

```bash
npm run native:build   # rebâtit les .wasm versionnés
npm run native:check   # rebâtit et compare, sans écrire
cd native && cargo fmt --all --check && cargo test -p gain-core
```

Rust s'installe par [rustup](https://rustup.rs) ; `rust-toolchain.toml` fixe la version.

## Organisation

- `<nom>-core/` : le calcul. Pur, sans dépendance, sans allocation, sans `unsafe`, testé par
  `cargo test`. Il ignore qu'il finira en WebAssembly.
- `<nom>/` : la couche WebAssembly, qui expose le contrat ci-dessous et rien d'autre.
- `gain` est le témoin de la chaîne : il sert aux tests et n'est pas livré.

## Le contrat — version 1

JavaScript ne connaît que ce contrat, jamais le langage : un noyau écrit en C ou dans un autre
langage se branche sans changer une ligne de la bibliothèque. `src/runtime/audioKernel.ts` le vérifie.

| Export                        | Rôle                                                                      |
| ----------------------------- | ------------------------------------------------------------------------- |
| `memory`                      | la mémoire du noyau                                                       |
| `abi_version() -> u32`        | `1`                                                                       |
| `init(channels, max_frames)`  | `0` si le format est accepté, `1` sinon                                   |
| `input_ptr(channel) -> u32`   | adresse de `max_frames` échantillons `f32` ; `0` si le canal n'existe pas |
| `output_ptr(channel) -> u32`  | idem, en sortie                                                           |
| `set_parameter(index, value)` | règle un paramètre ; un numéro inconnu est ignoré                         |
| `process(frames)`             | traite `frames` échantillons par canal, `frames` ≤ `max_frames`           |
| `_initialize()`               | facultatif : appelé une fois avant tout, s'il existe                      |

- **Aucun import** : ni horloge, ni journal, ni fonction JavaScript.
- **La mémoire ne grandit jamais** après `init` : agrandir détache les vues prises par JavaScript.
- **Canaux séparés** (planaires), `f32`, jusqu'à 8. Ni stéréo ni blocs de 128 supposés.
- **Rien n'est alloué dans `process`** : il tourne sur le fil audio.
- Une rupture du contrat augmente `abi_version` ET `AUDIO_KERNEL_ABI`.

## Compilation

SIMD est toujours actif : Chrome, Firefox et Safari 16.4 le prennent en charge. Il n'y a pas de
variante sans SIMD. La comparaison octet pour octet fait foi sur le système de l'intégration continue.
