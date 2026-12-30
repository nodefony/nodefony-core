#!/usr/bin/env node
/**
 * Bâtit les noyaux Rust de `native/` en WebAssembly.
 *
 *   node native/build.mjs           reconstruit et remplace les .wasm versionnés
 *   node native/build.mjs --check   reconstruit et COMPARE, sans rien écrire (CI)
 *
 * Le .wasm est versionné : installer ou bâtir le paquet n'exige pas Rust.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const HERE = import.meta.dirname;
const TARGET = "wasm32-unknown-unknown";

/** Noyau → où va son .wasm. */
const KERNELS = { gain: "../tests/fixtures/client/native/gain.wasm" };

/** Séparateur que cargo attend entre deux options (code 31). */
const FLAG_SEPARATOR = String.fromCharCode(31);
const RUSTFLAGS = [
  "-Ctarget-feature=+simd128",
  "-Clink-arg=-zstack-size=65536",
  // Aucun chemin du poste dans le binaire.
  `--remap-path-prefix=${HERE}=/native`,
];

/** `rustup` pose ses outils dans `~/.cargo/bin`, parfois absent du PATH. */
function tool(name) {
  const file = process.platform === "win32" ? `${name}.exe` : name;
  const local = path.join(homedir(), ".cargo", "bin", file);
  return existsSync(local) ? local : name;
}

function run(name, args, options = {}) {
  const result = spawnSync(tool(name), args, {
    cwd: HERE,
    encoding: "utf8",
    ...options,
  });
  if (result.error)
    throw new Error(
      `${name} introuvable : installer rustup (https://rustup.rs)`,
      { cause: result.error },
    );
  if (result.status !== 0)
    throw new Error(`${name} ${args.join(" ")} : code ${result.status}`);
  return result.stdout ?? "";
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const pinned = /channel = "([^"]+)"/u.exec(
  readFileSync(path.join(HERE, "rust-toolchain.toml"), "utf8"),
)?.[1];
const actual = run("rustc", ["--version"]).split(" ")[1];
if (actual !== pinned)
  throw new Error(`rustc ${actual} : rust-toolchain.toml exige ${pinned}`);

const check = process.argv.includes("--check");
let stale = 0;
for (const [name, destination] of Object.entries(KERNELS)) {
  run(
    "cargo",
    ["build", "--release", "--locked", "--target", TARGET, "-p", name],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        CARGO_ENCODED_RUSTFLAGS: RUSTFLAGS.join(FLAG_SEPARATOR),
      },
    },
  );
  const built = readFileSync(
    path.join(HERE, "target", TARGET, "release", `${name}.wasm`),
  );
  const file = path.join(HERE, destination);
  if (!check) writeFileSync(file, built);
  else if (!existsSync(file) || !built.equals(readFileSync(file))) stale++;
  console.log(`${name}.wasm : ${built.length} octets, sha256 ${sha256(built)}`);
}
if (stale > 0) {
  console.error(
    `${stale} .wasm versionné ne correspond pas à ses sources : relancer « npm run native:build ».`,
  );
  process.exitCode = 1;
}
