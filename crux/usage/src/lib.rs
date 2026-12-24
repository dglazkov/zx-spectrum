//! What people do on a product's pages, counted as its `usage.json` lists it (crux#761). `GUIDE.md`, beside this
//! directory's `Cargo.toml`, says how a product uses it: read it before writing a list. This is what serves the script.
//!
//! `nerd-usage.js`, beside it too, is `usage.ts` and `reach.ts` built and minified, a line each, committed so that a
//! product's build needs no Node: build it again where either changes, as `usage.ts` says, and `usage.test.mts` fails
//! while it is not what they build to. The second line is served only with a list that has a probe on a `reach`
//! (crux#789).
//!
//! A product takes it with `nerd crux add usage`, beside the parts `server` and `telemetry`, and:
//!
//! - says where the parts `server` and `telemetry` are, in its workspace's `Cargo.toml`, as this crate depends on the
//!   one, and its tests on the other: `[workspace.dependencies] server = { path = "crux/server" }`; and adds
//!   `crux/usage` to its members;
//! - merges the part `telemetry`'s routes into its router, where the events go: `app.merge(telemetry::routes())`;
//! - gives the list as text, `include_str!("../../usage.json")`, to [`file`], for the server's table, and loads it in
//!   each page's `<head>`, after the feedback widget: `<script src="/nerd-usage.js"></script>`; or to [`script`], and
//!   puts what it gives inline there, `<script>…</script>`;
//! - where its pages have a content security policy, allows the script by its [`hash`], `script-src '{hash}'`, where it
//!   is inline, and lets it send home, `connect-src 'self'`.
//!
//! Each of the three checks the list first, and panics where [`check`] refuses it, as the server starts: a list that
//! counts nothing would otherwise go live unseen.

use base64::Engine;
use serde_json::{json, Map, Value};
use server::{Bytes, File};

/// Where the script is served, for a page that loads it as a file.
pub const PATH: &str = "/nerd-usage.js";

/// What it is served as.
pub const CONTENT_TYPE: &str = "text/javascript; charset=utf-8";

/// The most probes a list may have.
pub const PROBES: usize = 40;

/// The most funnels a list may have.
pub const FUNNELS: usize = 5;

/// How many steps a funnel may have: this many at least, and at most.
pub const STEPS: (usize, usize) = (2, 8);

const BUILT: &str = include_str!("../nerd-usage.js");

/// What a page whose list has these probes needs of the script: all of it, two lines, where one is on a `reach`, and
/// else its first, as every home page has a limit of its size (crux#789).
fn built(probes: &[Map<String, Value>]) -> &'static str {
    let whole = BUILT.trim_end();
    let reads = |probe| text(probe, "on").is_some_and(|on| on.starts_with("reach "));
    match whole.split_once('\n') {
        Some((first, _)) if !probes.iter().any(reads) => first,
        _ => whole,
    }
}

/// The script with the project's list, minified, as it goes inline in a page: only what the list needs of it. Of the
/// list it has what a page needs, each probe's `name`, `on`, `count` and `page`; the titles and the funnels are nerd's
/// to read.
pub fn script(list: &str) -> String {
    let list = read(list).unwrap_or_else(|wrong| panic!("{wrong}"));
    let built = built(&list);
    let probes: Vec<Value> = list
        .iter()
        .map(|probe| {
            let needed = ["name", "on", "count", "page"];
            let said = needed
                .iter()
                .filter_map(|&key| Some((key.to_string(), probe.get(key)?.clone())));
            Value::Object(said.collect())
        })
        .collect();
    // `<` can only be in a string of it, where an escape says the same: so nothing in it ends the element it is in.
    let list = json!({ "probes": probes })
        .to_string()
        .replace('<', "\\u003c");
    format!("{built}nerdUsage.start({list});")
}

/// The hash a page's policy allows the script by, inline: `sha256-` and its digest in base64, in quotes in the
/// policy, as `script-src 'sha256-…'`.
pub fn hash(list: &str) -> String {
    hash_of(&script(list))
}

fn hash_of(script: &str) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, script.as_bytes());
    format!(
        "sha256-{}",
        base64::engine::general_purpose::STANDARD.encode(digest)
    )
}

/// The script with the project's list, for the product's table: served at [`PATH`], with its type, and compressed as
/// the table compresses any text.
pub fn file(list: &str) -> File {
    File::new(PATH, CONTENT_TYPE, Bytes::from(script(list)))
}

/// Whether the list is as `GUIDE.md` says one is; where it is not, all that is wrong with it, a line each, naming the
/// probe or the funnel. A selector is read by the browser alone, which says one it can't read as the page opens.
pub fn check(list: &str) -> Result<(), String> {
    read(list).map(|_| ())
}

/// The list's probes, or all that is wrong with it.
fn read(list: &str) -> Result<Vec<Map<String, Value>>, String> {
    let mut wrong = Vec::new();
    let mut probes = Vec::new();
    match serde_json::from_str(list) {
        Ok(Value::Object(list)) => {
            known(&list, "the list", &["probes", "funnels"], &mut wrong);
            probes = checked_probes(&list, &mut wrong);
            checked_funnels(&list, &probes, &mut wrong);
        }
        Ok(_) => wrong.push("it is not an object with a list of probes".to_string()),
        Err(err) => wrong.push(format!("it is not JSON: {err}")),
    }
    if wrong.is_empty() {
        return Ok(probes);
    }
    Err(format!(
        "usage.json is wrong, and crux/usage/GUIDE.md says how to write it:\n- {}",
        wrong.join("\n- ")
    ))
}

fn checked_probes(list: &Map<String, Value>, wrong: &mut Vec<String>) -> Vec<Map<String, Value>> {
    let Some(given) = list.get("probes").and_then(Value::as_array) else {
        wrong.push("it has no list of probes".to_string());
        return Vec::new();
    };
    if given.len() > PROBES {
        wrong.push(format!(
            "it has {} probes, where {PROBES} is the most",
            given.len()
        ));
    }
    let mut probes: Vec<Map<String, Value>> = Vec::new();
    for (at, probe) in given.iter().enumerate() {
        let who = named("probe", at, probe.get("name"));
        let Value::Object(probe) = probe else {
            wrong.push(format!("{who} is not an object"));
            continue;
        };
        let known_keys = ["name", "title", "on", "count", "page"];
        known(probe, &who, &known_keys, wrong);
        match text(probe, "name") {
            None => wrong.push(format!("{who} has no name")),
            Some(name) if !shaped(name) => wrong.push(format!(
                "{who}'s name is not an event's: lower-case letters, digits, dots, dashes and underscores, the first a \
                 letter or a digit, 64 at most"
            )),
            Some(name) if name.starts_with("load.") => wrong.push(format!(
                "{who}'s name begins with load., as only the part load's events do"
            )),
            Some(name) if probes.iter().any(|other| text(other, "name") == Some(name)) => {
                wrong.push(format!("{who} is there twice"));
            }
            Some(_) => {}
        }
        titled(probe, &who, wrong);
        let on = text(probe, "on");
        if !on.is_some_and(goes_off) {
            wrong.push(format!(
                "{who}'s on is not open, click SELECTOR, input SELECTOR, reach SELECTOR or code"
            ));
        }
        match probe.get("count").map(|count| count.as_str()) {
            None | Some(Some("visit" | "every")) => {}
            Some(Some("time")) if on == Some("code") => {}
            Some(Some("time")) => wrong.push(format!(
                "{who} is counted by time, which takes on: code, as only a call says when it is on and off"
            )),
            Some(_) => wrong.push(format!("{who}'s count is not visit, every or time")),
        }
        if let Some(page) = probe.get("page") {
            let path = page.as_str().unwrap_or_default();
            if !path.starts_with('/') || path.contains(['?', '#']) {
                wrong.push(format!(
                    "{who}'s page is not the start of a path, as /dusk/ is"
                ));
            }
        }
        probes.push(probe.clone());
    }
    probes
}

fn checked_funnels(
    list: &Map<String, Value>,
    probes: &[Map<String, Value>],
    wrong: &mut Vec<String>,
) {
    let funnels = match list.get("funnels") {
        None => return,
        Some(Value::Array(funnels)) => funnels,
        Some(_) => return wrong.push("its funnels are not a list".to_string()),
    };
    if funnels.len() > FUNNELS {
        wrong.push(format!(
            "it has {} funnels, where {FUNNELS} is the most",
            funnels.len()
        ));
    }
    for (at, funnel) in funnels.iter().enumerate() {
        let who = named("funnel", at, funnel.get("title"));
        let Value::Object(funnel) = funnel else {
            wrong.push(format!("{who} is not an object"));
            continue;
        };
        known(funnel, &who, &["title", "steps"], wrong);
        titled(funnel, &who, wrong);
        let steps = funnel.get("steps").and_then(Value::as_array);
        let steps = steps.map(Vec::as_slice).unwrap_or_default();
        if !(STEPS.0..=STEPS.1).contains(&steps.len()) {
            wrong.push(format!(
                "{who} has {} steps, where a funnel has {} to {}",
                steps.len(),
                STEPS.0,
                STEPS.1
            ));
        }
        for step in steps {
            let name = step.as_str();
            if name.is_none() || !probes.iter().any(|probe| text(probe, "name") == name) {
                wrong.push(format!("{who} has a step {step}, which no probe is named"));
            }
        }
    }
}

/// What to call the probe or the funnel at `at`: by its name, or where it stands.
fn named(what: &str, at: usize, name: Option<&Value>) -> String {
    match name.and_then(Value::as_str) {
        Some(name) if !name.is_empty() => format!("{what} {name:?}"),
        _ => format!("{what} number {}", at + 1),
    }
}

/// Says each key that is none of `keys`, as a misspelt `count` would otherwise be a count by visit.
fn known(object: &Map<String, Value>, who: &str, keys: &[&str], wrong: &mut Vec<String>) {
    for key in object.keys().filter(|key| !keys.contains(&key.as_str())) {
        wrong.push(format!(
            "{who} has a {key:?}, where it may have {}",
            keys.join(", ")
        ));
    }
}

fn titled(object: &Map<String, Value>, who: &str, wrong: &mut Vec<String>) {
    if !text(object, "title").is_some_and(|title| !title.trim().is_empty()) {
        wrong.push(format!("{who} has no title, which nerd calls it by"));
    }
}

fn text<'a>(object: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    object.get(key).and_then(Value::as_str)
}

/// Whether an `on` is one the script knows: `open`, `code`, or `click`, `input` or `reach`, a space and a selector on
/// one line.
fn goes_off(on: &str) -> bool {
    let selector = ["click ", "input ", "reach "]
        .iter()
        .find_map(|&act| on.strip_prefix(act));
    matches!(on, "open" | "code")
        || selector.is_some_and(|selector| {
            !selector.trim().is_empty() && !selector.contains(char::is_control)
        })
}

/// Whether a name is an event's, as nerd reads one: `^[a-z0-9][a-z0-9._-]{0,63}$`.
fn shaped(name: &str) -> bool {
    let word = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    name.len() <= 64
        && name.bytes().next().is_some_and(word)
        && name
            .bytes()
            .all(|b| word(b) || matches!(b, b'.' | b'-' | b'_'))
}

#[cfg(test)]
mod tests;
