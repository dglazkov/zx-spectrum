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
- **Container packaging:** Builds into a project's container image through `[package]` layers in `nerd.toml` and
  `crux-pack`, running the build in a `cmd` layer and copying only the built web files alongside the Rust server
  built with `profile = "server"`. No Node ships in the image.

## Take it

1. Run `nerd crux add wasm`, and add `crux/wasm` to your Cargo workspace's members.
2. Make the engine a crate of the workspace, with `crate-type = ["cdylib", "rlib"]`, so that tests can call it too.
3. Build it with the command above, as a step before your page's build. The first lines of `crux/wasm/src/main.rs` say
   what each option does, and how a crate asks for shared memory.
4. For the image, declare `[package]` layers in `nerd.toml` (`nerd guide manifest`): build the engine and web assets
   in a `cmd` layer, copy the built web directory into the image, build the Rust server with `profile = "server"` (so a
   request panic unwinds and returns 500), and copy `releases`.
5. Delete your own script, and the built file if it was committed.

## It isn't for

- **What the engine does:** It only builds. For sound, the library Audio has the engine's parts and its player in the
  page.
- **Bindings to JavaScript objects:** It makes a plain module with exported functions and memory, and no
  `wasm-bindgen` glue.
- **A server in WebAssembly, or a crate for the server:** Plain `cargo build` does that.
- **A page that is fast enough:** TypeScript is less to keep.
