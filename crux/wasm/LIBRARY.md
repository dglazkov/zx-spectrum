# Wasm

Turns a Rust crate of yours into WebAssembly that a page runs: one command, and the same bytes on every machine.

## Build with it when

- Your page needs work that JavaScript is too slow for: a synthesizer, an emulator, a simulation, a codec.
- You want one engine in Rust that runs in the page and in your tests.

## What it gives, and what of yours it replaces

- **The build:** `cargo run -p wasm -- build CRATE --out FILE`. The same source makes the same file here and in the
  image, so your tests run the engine that ships. It strips symbols, optimizes with `--opt`, and builds a module that
  threads share where the crate asks. It replaces a `build-wasm.sh`, `wasm-pack`, and a list of compiler flags.
- **No optimizer run for nothing:** With `--opt`, a build of what hasn't changed skips the optimizer, which takes most
  of the time, and says so. Run it before each test. It replaces a check of your own for whether to build again.
- **`Dockerfile.wasm`:** An image that builds the engine, then the pages, then the Rust server, with no Node in what
  runs. It replaces a Dockerfile that you worked out by hand.

## Take it

1. Run `nerd crux add wasm`, and add `crux/wasm` to your Cargo workspace's members.
2. Make the engine a crate of the workspace, with `crate-type = ["cdylib", "rlib"]`, so that tests can call it too.
3. Build it with the command above, as a step before your page's build. The first lines of `crux/wasm/src/main.rs` say
   what each option does, and how a crate asks for shared memory.
4. For the image, copy `crux/wasm/Dockerfile.wasm` to the root as `Dockerfile`, and change the lines marked `PRODUCT`.
   Or build the engine in a layer of `[package]` in `nerd.toml` (`nerd guide manifest`).
5. Delete your own script, and the built file if it was committed.

## It isn't for

- **What the engine does:** It only builds. For sound, the library Audio has the engine's parts and its player in the
  page.
- **Bindings to JavaScript objects:** It makes a plain module with exported functions and memory, and no
  `wasm-bindgen` glue.
- **A server in WebAssembly, or a crate for the server:** Plain `cargo build` does that.
- **A page that is fast enough:** TypeScript is less to keep.
