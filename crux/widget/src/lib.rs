//! nerd's feedback widget, served by the part `server` (crux#3).
//!
//! `nerd-feedback.js`, beside this directory's `Cargo.toml`, is the widget's source, and crux's part `widget` is its
//! one home (crux#818): mend it in crux, at `ts/widget/nerd-feedback.js`, never in a product's copy, which takes the
//! change with `nerd crux update`. What a feedback line holds is nerd's to say (`nerd machine telemetry events`), and
//! the part `telemetry` prints the line's own fields alone: a field nerd does not read, or `telemetry` does not
//! print, is lost. So a new one goes to nerd first, then to `telemetry`'s `routes.rs`, then here. crux's own
//! `widget.test.mts`, which no product takes, holds each line the widget posts to what nerd reads, in Chrome, with
//! the card's look, its keys and its calls.
//!
//! The file keeps its comments, and is served without its whole-line ones (crux#815): they were 1,050 of the
//! 4,374 bytes in brotli that every page of every product fetched. [`SCRIPT`] is what is served, so a product's test
//! holds what its server answers to [`SCRIPT`], never to the file.
//!
//! A product takes it with `nerd crux add widget`, beside the part `server`, and:
//!
//! - says where the part `server` is, in its workspace's `Cargo.toml`, as this crate depends on it:
//!   `[workspace.dependencies] server = { path = "crux/server" }`; and adds `crux/widget` to its members;
//! - adds [`file`] to the files its server's table is built from, which serves it at [`PATH`],
//!   compressed as any other text;
//! - loads it first in each page's `<head>`, before its own script, so that it hears the console
//!   from the start: `<script src="/nerd-feedback.js"></script>`;
//! - gives it its entry where the person would look for Feedback, a Feedback item in its menu, its
//!   settings or its help, which calls `nerdFeedback.open()`, and beside it
//!   `nerdFeedback.shortcut("Alt+Shift+F")`; the widget has no button of its own;
//! - tells it of each event the product emits, `nerdFeedback.event(name)`, so that the last few go
//!   with what the person sends to `/nerd/feedback`, which the part `telemetry` answers; but for what the
//!   product's `usage.json` lists, which the part `usage` tells it of, each time and with its kind;
//! - where it has settings worth knowing with the words, gives it a function that answers with them as text,
//!   `nerdFeedback.settings(() => "tempo=128")`, asked as words are sent: its own values and names, never a name a
//!   person gave something;
//! - where it draws a card of its own, sends the words with `await nerdFeedback.send(words)` in place of
//!   `nerdFeedback.open()`: null once the server has them, or why not, in a few words.

use server::{Bytes, File};

/// Where the widget is served.
pub const PATH: &str = "/nerd-feedback.js";

/// What it is served as.
pub const CONTENT_TYPE: &str = "text/javascript; charset=utf-8";

/// The widget, as it is written.
const SOURCE: &[u8] = include_bytes!("../nerd-feedback.js");

/// The widget as it is served: as it is written, without the lines that are only a comment (crux#815).
pub const SCRIPT: &[u8] = &uncommented::<{ uncommented_len(SOURCE) }>(SOURCE);

/// Where the line of `text` that starts at `start` ends, past its line feed, and whether it is only a `//` comment.
const fn line(text: &[u8], start: usize) -> (usize, bool) {
    let mut at = start;
    while at < text.len() && (text[at] == b' ' || text[at] == b'\t') {
        at += 1;
    }
    let comment = at + 1 < text.len() && text[at] == b'/' && text[at + 1] == b'/';
    while at < text.len() && text[at] != b'\n' {
        at += 1;
    }
    (if at < text.len() { at + 1 } else { at }, comment)
}

/// How long `text` is without the lines that are only a comment.
const fn uncommented_len(text: &[u8]) -> usize {
    let (mut start, mut len) = (0, 0);
    while start < text.len() {
        let (end, comment) = line(text, start);
        if !comment {
            len += end - start;
        }
        start = end;
    }
    len
}

/// `text` without the lines that are only a comment, made as the crate is built, so that serving it costs nothing. It
/// reads lines and not JavaScript: `only_comments_are_left_out` holds the widget to having no such line in a text.
const fn uncommented<const N: usize>(text: &[u8]) -> [u8; N] {
    let mut kept = [0; N];
    let (mut start, mut len) = (0, 0);
    while start < text.len() {
        let (end, comment) = line(text, start);
        while !comment && start < end {
            kept[len] = text[start];
            len += 1;
            start += 1;
        }
        start = end;
    }
    kept
}

/// The widget, for the product's table: served at [`PATH`], with its type, and compressed as the
/// table compresses any text.
pub fn file() -> File {
    File::new(PATH, CONTENT_TYPE, Bytes::from_static(SCRIPT))
}

#[cfg(test)]
mod tests;
