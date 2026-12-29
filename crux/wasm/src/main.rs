//! The build of a product's engine to WebAssembly (crux#34), lifted from zx-spectrum's `scripts/build-wasm.sh`, in
//! place of the scripts polivoks, synth-exp and zx-spectrum each had. Run from the product's workspace:
//!
//!     cargo run -p wasm -- build CRATE --out FILE [--features F] [--opt] [--json]
//!
//! - CRATE, a member of the workspace whose lib is a `cdylib`, is built for wasm32-unknown-unknown in release, with
//!   Cargo.lock as it is (`--locked`) and its symbols stripped.
//! - The build is reproducible: the paths compiled in (a panic names its file) are written as `/workspace` for the
//!   workspace, `/cargo` for cargo's home and `/target` for where it builds, so the same sources with the same
//!   toolchain make the same bytes wherever they are built, in a Dockerfile's stage as on this machine. The remaps
//!   join the rustflags the workspace's `.cargo/config.toml` gives `target.wasm32-unknown-unknown`; RUSTFLAGS would
//!   take their place, so it is refused.
//! - A crate whose Cargo.toml says `[package.metadata.wasm] memory = "shared"` has no memory of its own: it is built
//!   against one it is handed, shared between threads, as synth-exp's render-mix: `+atomics,+bulk-memory` for it
//!   alone, the memory imported and shared, at most 4 GiB, with no stack (no two threads share one) and `__heap_base`
//!   exported.
//! - `--opt` runs wasm-opt -O3 (binaryen) on it. wasm-opt is `$WASM_OPT` where that is set, else `wasm-opt` on the
//!   PATH: one lookup, and where it finds none the build fails, rather than writing a module that was not optimised.
//! - wasm-opt takes nearly all of a build's time, so it is not run where it would make what is there (crux#845). A stamp
//!   for each FILE, in the target directory's `wasm-opt/`, holds four digests: of the module cargo made, of wasm-opt, of
//!   its flags, and of what it wrote. Where all four still hold, FILE is written again from its own bytes, so that it is
//!   as new as after a run, and stderr says `wasm-opt -O3 skipped`. No stamp, or one that cannot be read, is a run. A
//!   wasm-opt that is a script is known by the script's bytes, not by those of what it starts.
//! - FILE is written beside its place and moved in, so that two builds at once never leave half a file, and a build
//!   that fails leaves what was there.
//! - It says on stderr what it wrote; `--json` says it on stdout, as `{"crate", "out" (its whole path), "bytes",
//!   "sha256", "opt", "memory", "features"}`.
//!
//! It builds in the workspace's target directory, under `wasm/`, so that it never waits on the lock of a build of the
//! product's server, nor makes it build again. An exclusive lock at `wasm/.wasm-build.lock` stays held from `cargo rustc`
//! until the built module has been read, so another build sharing that target directory cannot unlink or replace the
//! artifact before it is read.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};

use serde::Deserialize;
use sha2::{Digest, Sha256};

const TARGET: &str = "wasm32-unknown-unknown";

const HELP: &str = "\
wasm: builds a crate of this workspace to WebAssembly, the same bytes wherever it is built (crux's part wasm).

usage: wasm build CRATE --out FILE [--features F] [--opt] [--json]

  CRATE          a member of the workspace whose lib is a cdylib; built for wasm32-unknown-unknown in release,
                 --locked, its symbols stripped, the paths compiled in written as /workspace, /cargo and /target.
                 [package.metadata.wasm] memory = \"shared\" in its Cargo.toml builds it against shared memory it
                 imports (+atomics,+bulk-memory, --shared-memory, no stack, __heap_base exported).
  --out FILE     where the module goes, written whole or not at all
  --features F   the crate's features, as cargo takes them
  --opt          runs wasm-opt -O3 on it. wasm-opt is $WASM_OPT where that is set, else wasm-opt on the PATH
                 (binaryen); where neither is there, the build fails. It is skipped, and stderr says so, where the
                 module, wasm-opt, its flags and FILE are all as the last run left them.
  --json         says what it built on stdout: crate, out, bytes, sha256, opt, memory, features

Run it from the product's workspace: cargo run -p wasm -- build CRATE --out FILE.
";

/// What `build` was asked for.
#[derive(Debug, Default, PartialEq)]
struct Ask {
    krate: String,
    out: PathBuf,
    features: Option<String>,
    opt: bool,
    json: bool,
}

/// The arguments after `build`, or what is wrong with them.
fn ask(args: &[String]) -> Result<Ask, String> {
    let mut a = Ask::default();
    let mut out = None;
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        let mut value = |name: &str| {
            it.next()
                .cloned()
                .ok_or_else(|| format!("{name} takes a value"))
        };
        match arg.as_str() {
            "--out" => out = Some(PathBuf::from(value("--out")?)),
            "--features" => a.features = Some(value("--features")?),
            "--opt" => a.opt = true,
            "--json" => a.json = true,
            flag if flag.starts_with('-') => return Err(format!("{flag}: not a flag of build")),
            name if a.krate.is_empty() => a.krate = name.to_string(),
            extra => return Err(format!("{extra}: build takes one crate")),
        }
    }
    if a.krate.is_empty() {
        return Err("build takes the crate to build".into());
    }
    a.out = out.ok_or("build takes --out FILE, where the module goes")?;
    Ok(a)
}

#[derive(Deserialize)]
struct Metadata {
    packages: Vec<Package>,
    workspace_root: PathBuf,
    target_directory: PathBuf,
}

#[derive(Deserialize)]
struct Package {
    name: String,
    targets: Vec<Target>,
    #[serde(default)]
    metadata: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct Target {
    name: String,
    crate_types: Vec<String>,
}

/// The crate as its workspace has it: the name its module is built under, and whether it builds against shared
/// memory.
struct Crate {
    lib: String,
    shared: bool,
}

/// Builds a `cargo` command, ignoring an empty `CARGO_BUILD_BUILD_DIR` that `nerd test` sets
/// for its cargo wrapper so direct `$CARGO` invocations do not fail on an empty build-dir (crux#531).
fn cargo_command(cargo: &str) -> Command {
    let mut cmd = Command::new(cargo);
    if std::env::var_os("CARGO_BUILD_BUILD_DIR").is_some_and(|v| v.is_empty()) {
        cmd.env_remove("CARGO_BUILD_BUILD_DIR");
    }
    cmd
}

/// The workspace's root and target directory, and the crate in it.
fn workspace(cargo: &str, krate: &str) -> Result<(Metadata, Crate), String> {
    let out = cargo_command(cargo)
        .args(["metadata", "--format-version", "1", "--no-deps", "--locked"])
        .stderr(Stdio::inherit())
        .output()
        .map_err(|e| format!("{cargo} metadata: {e}"))?;
    if !out.status.success() {
        return Err("cargo metadata failed: run this from the product's workspace".into());
    }
    let m: Metadata =
        serde_json::from_slice(&out.stdout).map_err(|e| format!("cargo metadata: {e}"))?;
    let p = m.packages.iter().find(|p| p.name == krate).ok_or_else(|| {
        format!(
            "{krate} is not a member of the workspace at {}",
            m.workspace_root.display()
        )
    })?;
    let lib = p
        .targets
        .iter()
        .find(|t| t.crate_types.iter().any(|c| c == "cdylib"))
        .ok_or_else(|| {
            format!("{krate} has no cdylib to build: its Cargo.toml says [lib] crate-type = [\"cdylib\"]")
        })?
        .name
        .replace('-', "_");
    let memory = p
        .metadata
        .as_ref()
        .and_then(|m| m.pointer("/wasm/memory"))
        .map(|v| v.as_str().unwrap_or_default().to_string());
    let shared = match memory.as_deref() {
        None | Some("own") => false,
        Some("shared") => true,
        Some(other) => {
            return Err(format!(
                "{krate}: [package.metadata.wasm] memory is {other:?}, where it is \"shared\" or \"own\""
            ))
        }
    };
    Ok((m, Crate { lib, shared }))
}

/// Where cargo's home is, as cargo finds it.
fn cargo_home() -> Option<PathBuf> {
    std::env::var_os("CARGO_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| Path::new(&h).join(".cargo")))
        .and_then(|h| h.canonicalize().ok())
}

/// The rustflags that make the build the same wherever it is built: each place a path compiled in can start from,
/// written as a name of its own, the most particular last, as the last that matches is the one rustc takes.
fn remaps(root: &Path, home: Option<&Path>, target: &Path) -> Vec<String> {
    let mut flags = vec![format!("--remap-path-prefix={}=/workspace", root.display())];
    if let Some(home) = home {
        flags.push(format!("--remap-path-prefix={}=/cargo", home.display()));
    }
    flags.push(format!("--remap-path-prefix={}=/target", target.display()));
    flags
}

/// What a crate built against shared memory takes, for it alone: synth-exp's render-mix's flags.
const SHARED: &[&str] = &[
    "-C",
    "target-feature=+atomics,+bulk-memory",
    "-C",
    "link-arg=--import-memory",
    "-C",
    "link-arg=--shared-memory",
    "-C",
    "link-arg=--max-memory=4294967296",
    "-C",
    "link-arg=-zstack-size=0",
    "-C",
    "link-arg=--export=__heap_base",
];

/// What wasm-opt is told the module may use: what rustc's wasm32 has on by default, SIMD, which polivoks and
/// synth-exp turn on, and threads, for a module of shared memory.
const FEATURES: &[&str] = &[
    "--enable-bulk-memory",
    "--enable-nontrapping-float-to-int",
    "--enable-sign-ext",
    "--enable-mutable-globals",
    "--enable-multivalue",
    "--enable-reference-types",
    "--enable-simd",
];

/// wasm-opt, as `--opt` finds it: `$WASM_OPT` where that is set, else on the PATH.
fn wasm_opt() -> Result<PathBuf, String> {
    if let Some(named) = std::env::var_os("WASM_OPT").filter(|v| !v.is_empty()) {
        let named = PathBuf::from(named);
        return match named.is_file() {
            true => Ok(named),
            false => Err(format!(
                "--opt: WASM_OPT names {}, which is not there",
                named.display()
            )),
        };
    }
    std::env::var_os("PATH")
        .iter()
        .flat_map(std::env::split_paths)
        .map(|dir| dir.join("wasm-opt"))
        .find(|p| p.is_file())
        .ok_or_else(|| {
            "--opt: wasm-opt is not on the PATH, and WASM_OPT is not set: install binaryen, or set WASM_OPT to its wasm-opt"
                .to_string()
        })
}

/// Runs a command to its end, all it prints on stderr, as `--json` keeps stdout for what was built.
fn run(what: &str, cmd: &mut Command) -> Result<(), String> {
    let status = cmd
        .stdout(std::io::stderr())
        .status()
        .map_err(|e| format!("{what}: {e}"))?;
    match status.success() {
        true => Ok(()),
        false => Err(format!("{what} failed ({status})")),
    }
}

/// A file written beside its place, removed unless it was moved in.
struct Temp(PathBuf);

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// What wasm-opt makes of a module, and the stamp to write once that is in its place: where it goes and what it says,
/// or none where wasm-opt was skipped, as the stamp there says it.
struct Optimised {
    bytes: Vec<u8>,
    stamp: Option<(PathBuf, String)>,
}

/// Runs wasm-opt on `module`, or takes what is at `out` where the stamp says a run would write that. `dir` is where the
/// stamps are, and `out` a whole path, so that two workspaces that share a target directory have a stamp each.
fn optimise(
    tool: &Path,
    shared: bool,
    module: &[u8],
    out: &Path,
    dir: &Path,
) -> Result<Optimised, String> {
    let mut flags = vec!["-O3"];
    flags.extend(FEATURES);
    if shared {
        flags.push("--enable-threads");
    }
    let program = std::fs::read(tool).map_err(|e| format!("{}: {e}", tool.display()))?;
    let given = format!(
        "module {}\nwasm-opt {}\nflags {}\n",
        sha256(module),
        sha256(&program),
        sha256(flags.join("\n").as_bytes())
    );
    let says = |out: &[u8]| format!("{given}out {}\n", sha256(out));
    let key = sha256(out.as_os_str().as_encoded_bytes());
    let stamp = dir.join(format!("{key}.stamp"));
    if let (Ok(was), Ok(bytes)) = (std::fs::read(&stamp), std::fs::read(out)) {
        if was == says(&bytes).as_bytes() {
            return Ok(Optimised { bytes, stamp: None });
        }
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    // wasm-opt is given the very bytes the digest is of: another build can replace cargo's own file meanwhile.
    let pid = std::process::id();
    let from = Temp(dir.join(format!("{key}.{pid}.in.wasm")));
    let to = Temp(dir.join(format!("{key}.{pid}.out.wasm")));
    std::fs::write(&from.0, module).map_err(|e| format!("{}: {e}", from.0.display()))?;
    let mut cmd = Command::new(tool);
    cmd.args(&flags).arg(&from.0).arg("-o").arg(&to.0);
    run(&format!("{} -O3", tool.display()), &mut cmd)?;
    let bytes = std::fs::read(&to.0).map_err(|e| format!("{}: {e}", to.0.display()))?;
    let stamp = Some((stamp, says(&bytes)));
    Ok(Optimised { bytes, stamp })
}

/// Writes a stamp by rename. Without it the module is as good, and the next build runs wasm-opt again: so one that
/// cannot be written is said, and fails nothing.
fn write_stamp(stamp: &Path, says: &str) {
    let temp = Temp(stamp.with_extension(format!("{}.tmp", std::process::id())));
    if let Err(e) = std::fs::write(&temp.0, says).and_then(|()| std::fs::rename(&temp.0, stamp)) {
        eprintln!(
            "wasm: {}: {e}: the next build runs wasm-opt again",
            stamp.display()
        );
    }
}

/// Holds an exclusive lock in `target` across `cargo rustc` and reading the module it wrote, so another `wasm build`
/// sharing that target directory cannot unlink or replace the artifact before it is read.
fn build_lock(target: &Path) -> Result<std::fs::File, String> {
    std::fs::create_dir_all(target).map_err(|e| format!("{}: {e}", target.display()))?;
    let path = target.join(".wasm-build.lock");
    let file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(&path)
        .map_err(|e| format!("{}: {e}", path.display()))?;
    file.lock()
        .map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(file)
}

fn read_module(built: &Path) -> Result<Vec<u8>, String> {
    if !built.is_file() {
        return Err(format!("cargo built no module at {}", built.display()));
    }
    std::fs::read(built).map_err(|e| format!("{}: {e}", built.display()))
}

fn build_and_read(
    target: &Path,
    built: &Path,
    build: impl FnOnce() -> Result<(), String>,
    read: impl FnOnce(&Path) -> Result<Vec<u8>, String>,
) -> Result<Vec<u8>, String> {
    let _lock = build_lock(target)?;
    build()?;
    read(built)
}

fn build(a: &Ask) -> Result<serde_json::Value, String> {
    for var in ["RUSTFLAGS", "CARGO_ENCODED_RUSTFLAGS"] {
        if std::env::var_os(var).is_some_and(|v| !v.is_empty()) {
            return Err(format!(
                "{var} is set: it would take the place of the workspace's rustflags and of the paths the build \
                 writes the same everywhere; unset it, or put what it says in .cargo/config.toml"
            ));
        }
    }
    let cargo = std::env::var("CARGO")
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "cargo".into());
    let (m, c) = workspace(&cargo, &a.krate)?;
    // Found before the build, so that a build asked to be optimised fails at once where it cannot be.
    let opt = match a.opt {
        true => Some(wasm_opt()?),
        false => None,
    };
    let target = m.target_directory.join("wasm");
    let rustflags = remaps(&m.workspace_root, cargo_home().as_deref(), &target);
    let rustflags: Vec<String> = rustflags
        .iter()
        .map(|f| serde_json::to_string(f).unwrap())
        .collect();
    let mut cmd = cargo_command(&cargo);
    cmd.args([
        "rustc",
        "-q",
        "--release",
        "--locked",
        "--target",
        TARGET,
        "-p",
        &a.krate,
        "--lib",
    ])
    .arg("--config")
    .arg(format!(
        "target.{TARGET}.rustflags=[{}]",
        rustflags.join(",")
    ))
    .args(["--config", "profile.release.strip=\"symbols\""])
    .env("CARGO_TARGET_DIR", &target)
    .current_dir(&m.workspace_root);
    if let Some(f) = &a.features {
        cmd.args(["--features", f]);
    }
    if c.shared {
        cmd.arg("--").args(SHARED);
    }
    let built = target
        .join(TARGET)
        .join("release")
        .join(format!("{}.wasm", c.lib));
    let dir = match a.out.parent() {
        Some(d) if !d.as_os_str().is_empty() => d.to_path_buf(),
        _ => PathBuf::from("."),
    };
    let name = a
        .out
        .file_name()
        .ok_or_else(|| format!("--out {}: not a file", a.out.display()))?;
    let module = build_and_read(
        &target,
        &built,
        || run(&format!("cargo rustc -p {}", a.krate), &mut cmd),
        read_module,
    )?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let optimised = match &opt {
        Some(tool) => {
            let whole = dir
                .canonicalize()
                .map_err(|e| format!("{}: {e}", dir.display()))?
                .join(name);
            let stamps = target.join("wasm-opt");
            Some(optimise(tool, c.shared, &module, &whole, &stamps)?)
        }
        None => None,
    };
    let bytes = optimised.as_ref().map_or(&module, |o| &o.bytes);
    if !bytes.starts_with(b"\0asm") {
        return Err(format!(
            "what {} wrote is not a module",
            opt.as_deref().unwrap_or(&built).display()
        ));
    }
    let temp = Temp(dir.join(format!(
        ".{}.{}.tmp",
        name.to_string_lossy(),
        std::process::id()
    )));
    std::fs::write(&temp.0, bytes).map_err(|e| format!("{}: {e}", temp.0.display()))?;
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&temp.0, std::fs::Permissions::from_mode(0o644))
            .map_err(|e| format!("{}: {e}", temp.0.display()))?;
    }
    std::fs::rename(&temp.0, &a.out).map_err(|e| format!("{}: {e}", a.out.display()))?;
    if let Some((stamp, says)) = optimised.as_ref().and_then(|o| o.stamp.as_ref()) {
        write_stamp(stamp, says);
    }
    eprintln!(
        "wasm: {} ({} bytes{})",
        a.out.display(),
        bytes.len(),
        match &optimised {
            Some(o) if o.stamp.is_none() => ", wasm-opt -O3 skipped: nothing changed since it ran",
            Some(_) => ", wasm-opt -O3",
            None => "",
        }
    );
    Ok(serde_json::json!({
        "crate": a.krate,
        "out": a.out.canonicalize().unwrap_or_else(|_| a.out.clone()),
        "bytes": bytes.len(),
        "sha256": sha256(bytes),
        "opt": a.opt,
        "memory": if c.shared { "shared" } else { "own" },
        "features": a.features.as_deref().unwrap_or(""),
    }))
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty()
        || args
            .iter()
            .any(|a| a == "--help" || a == "-h" || a == "help")
    {
        print!("{HELP}");
        return match args.is_empty() {
            true => ExitCode::FAILURE,
            false => ExitCode::SUCCESS,
        };
    }
    let done = match args[0].as_str() {
        "build" => ask(&args[1..]).and_then(|a| build(&a).map(|said| (a.json, said))),
        other => Err(format!("{other}: wasm's command is build (wasm --help)")),
    };
    match done {
        Ok((json, said)) => {
            if json {
                let mut out = std::io::stdout().lock();
                let _ = writeln!(out, "{said}");
            }
            ExitCode::SUCCESS
        }
        Err(err) => {
            eprintln!("wasm: {err}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(s: &str) -> Vec<String> {
        s.split_whitespace().map(String::from).collect()
    }

    #[test]
    fn build_takes_a_crate_and_where_it_goes() {
        let a = ask(&args(
            "engine --out web/engine.wasm --features loud --opt --json",
        ))
        .unwrap();
        assert_eq!(
            a,
            Ask {
                krate: "engine".into(),
                out: "web/engine.wasm".into(),
                features: Some("loud".into()),
                opt: true,
                json: true,
            }
        );
        assert!(ask(&args("engine")).is_err());
        assert!(ask(&args("--out x.wasm")).is_err());
        assert!(ask(&args("engine other --out x.wasm")).is_err());
        assert!(ask(&args("engine --out")).is_err());
        assert!(ask(&args("engine --out x.wasm --fast")).is_err());
    }

    #[test]
    fn the_most_particular_remap_is_last() {
        let flags = remaps(
            Path::new("/home/a/p"),
            Some(Path::new("/home/a/.cargo")),
            Path::new("/home/a/p/target/wasm"),
        );
        assert_eq!(
            flags,
            [
                "--remap-path-prefix=/home/a/p=/workspace",
                "--remap-path-prefix=/home/a/.cargo=/cargo",
                "--remap-path-prefix=/home/a/p/target/wasm=/target",
            ]
        );
    }

    #[test]
    fn build_and_read_holds_the_lock_until_after_read() {
        let target =
            std::env::temp_dir().join(format!("wasm-build-lock-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&target);
        struct Clean(PathBuf);
        impl Drop for Clean {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _clean = Clean(target.clone());
        let built = target.join("engine.wasm");
        let lock_path = target.join(".wasm-build.lock");
        let probe = || {
            let file = std::fs::OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(false)
                .open(&lock_path)
                .unwrap();
            file.try_lock_shared()
        };
        let bytes = build_and_read(
            &target,
            &built,
            || {
                assert!(
                    matches!(probe(), Err(std::fs::TryLockError::WouldBlock)),
                    "build lock was not held exclusively during build"
                );
                std::fs::write(&built, b"\0asmquiet").unwrap();
                Ok(())
            },
            |path| {
                assert!(
                    matches!(probe(), Err(std::fs::TryLockError::WouldBlock)),
                    "build lock was not held exclusively while reading the built module"
                );
                read_module(path)
            },
        )
        .unwrap();
        assert_eq!(bytes, b"\0asmquiet");
        assert!(probe().is_ok(), "build lock stayed held after read");
    }
}
