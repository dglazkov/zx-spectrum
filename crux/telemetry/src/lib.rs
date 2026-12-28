//! What a product's server records of its use, as nerd reads it (`nerd guide telemetry`): its key events, its
//! errors with their stacks, and the person's feedback, each one JSON line that Cloud Logging keeps and nerd reads.
//!
//! - An event, printed where it happens: `Event::new("song.made").kind("drums").n(4).print()`.
//! - The paths a product's pages send to, `/nerd/event` and `/nerd/feedback`: `app.merge(telemetry::routes())`.
//! - What of theirs the project itself refuses, where it takes less than crux does (crux#851):
//!   `app.merge(telemetry::routes_with_check(|uri, body| ...))`, which is asked after the rate and size limits. A layer
//!   put on `routes()` runs before them, so never read a body in one.
//! - Whose events they are, only where a page asks (crux#760), so that two events of one browser are told from two
//!   browsers' own. A page posts to `/nerd/event?visit=ID`, `ID` being 16 lowercase hexadecimal digits it draws for
//!   each opening, and each line then has `visit`. With `&browser=1` after it, each has `browser` too, 32 digits the
//!   server draws and keeps in the cookie `nerd_browser` for 365 days: `HttpOnly`, `SameSite=Strict`,
//!   `Path=/nerd/event`, and `Secure` where `X-Forwarded-Proto` says `https`, so that a proxy in front must set it
//!   and pass `Cookie` and `Set-Cookie` on. That stores an ID in a person's browser: the part `usage`, which every
//!   product's pages count with, asks for it on every page, but where the browser's time zone is Europe's or names no
//!   place (crux#765). A page that asks for neither gets no cookie, and its lines have neither field, as page speed's.
//! - Which of the project's products each is about (crux#824), where it has several: `app.layer(telemetry::product(of))`,
//!   around the whole router, puts `"product":"dusk"` last on each line printed while a request is answered. `of` says
//!   the product of a page by its path, as the part `product` does from the project's list. The layer finds the page by
//!   the request's own headers, and no body says a product. A project without the layer has the lines it had.
//! - Who sent a feedback note (crux#864), where a server knows who is signed in or the board's mark is sent:
//!   `/nerd/feedback` puts `"sender"` last on its line (after `product` where both appear), as the lowercase SHA-256 hex
//!   of the signed-in address, else of the cookie `nerd_mark` (64 lowercase hexadecimal digits), else no field. Never from
//!   the body, and neither address nor mark is printed. Put `app.layer(telemetry::sender(of))` around the router, as
//!   `telemetry::product`: `of` reads the request's headers and returns the signed-in address or `None`. `/nerd/event`
//!   does not change.
//! - An error the server cannot mend: a handler returns `Result<_, telemetry::Error>`, and `?` keeps the error and
//!   its stack, logged once, at severity ERROR, as the request is answered 500; or `telemetry::error(&err)` where
//!   it is caught outside a request, as in a job.
//! - A panic: `telemetry::panics()` says each as an error is said, once, with its stack, in place of Rust's own words.

mod error;
mod event;
#[cfg(feature = "routes")]
mod routes;

pub use error::{error, panics, Error};
pub use event::{sanitize_kind, Event};
#[cfg(feature = "routes")]
pub use routes::{
    product, routes, routes_with_check, routes_with_hops, sender, BURST, ERRORS, ERROR_UP_TO,
    EVENTS, FEEDBACK_EVENTS, LIMIT, PAGE_UP_TO, RATE, SETTINGS_UP_TO, TRUSTED_HOPS, WORDS_UP_TO,
};

use std::cell::RefCell;
use std::io::Write;
use std::sync::{Arc, Mutex, MutexGuard};

thread_local! {
    /// The product of the request whose work this thread is running now: none where it has none, or there is no request.
    /// `product` keeps it there, beside the request's own work, and so a handler's events and errors have it with nothing
    /// passed to them (crux#824).
    static PRODUCT: RefCell<Option<String>> = const { RefCell::new(None) };
}

/// The product a line printed now is about.
pub(crate) fn product_now() -> Option<String> {
    // A panic's line is said by its hook, wherever it came: with no product rather than a second panic.
    PRODUCT
        .try_with(|now| now.try_borrow().ok()?.clone())
        .ok()
        .flatten()
}

/// Whether a client emits shared nerd telemetry events and errors automatically (`Server`) or
/// stays quiet for local CLI tools (`Silent`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TelemetryMode {
    /// Emits `Event` and `Error` lines through the configured [`TelemetrySink`].
    Server,
    /// Emits nothing.
    Silent,
}

/// Destination for telemetry events and errors emitted in [`TelemetryMode::Server`].
pub trait TelemetrySink: Send + Sync {
    fn emit_event(&self, event: &Event);
    fn emit_error(&self, error: &Error);
}

/// Default production telemetry sink printing events to stdout and logging errors to stderr.
#[derive(Clone, Copy, Debug, Default)]
pub struct StdTelemetrySink;

impl TelemetrySink for StdTelemetrySink {
    fn emit_event(&self, event: &Event) {
        event.print();
    }

    fn emit_error(&self, error: &Error) {
        error.log();
    }
}

/// In-memory telemetry sink capturing serialized event and error JSON lines for unit tests.
#[derive(Clone, Default)]
pub struct RecordingTelemetrySink {
    events: Arc<Mutex<Vec<String>>>,
    errors: Arc<Mutex<Vec<String>>>,
}

impl RecordingTelemetrySink {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn events(&self) -> Vec<String> {
        lock_unpoison(&self.events).clone()
    }

    pub fn errors(&self) -> Vec<String> {
        lock_unpoison(&self.errors).clone()
    }

    pub fn clear(&self) {
        lock_unpoison(&self.events).clear();
        lock_unpoison(&self.errors).clear();
    }
}

fn lock_unpoison<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl std::fmt::Debug for RecordingTelemetrySink {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RecordingTelemetrySink")
            .field("events", &self.events().len())
            .field("errors", &self.errors().len())
            .finish()
    }
}

impl TelemetrySink for RecordingTelemetrySink {
    fn emit_event(&self, event: &Event) {
        if let Some(line) = event.line() {
            lock_unpoison(&self.events).push(line);
        }
    }

    fn emit_error(&self, error: &Error) {
        lock_unpoison(&self.errors).push(error.line());
    }
}

/// Writes a line whole, at once, so that no other line is written into the middle of it.
fn write(mut to: impl Write, line: &str) {
    let mut text = String::with_capacity(line.len() + 1);
    text.push_str(line);
    text.push('\n');
    let _ = to.write_all(text.as_bytes());
    let _ = to.flush();
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn recording_sink_captures_valid_events_and_errors_and_clears() {
        let sink = Arc::new(RecordingTelemetrySink::new());
        let dyn_sink: Arc<dyn TelemetrySink> = sink.clone();

        dyn_sink.emit_event(
            &Event::new("live.session")
                .kind(sanitize_kind("Gemini/4-Live"))
                .n(3)
                .ms(45),
        );
        // Invalid event names are dropped just like Event::print() does.
        dyn_sink.emit_event(&Event::new("Invalid Name"));
        dyn_sink.emit_error(&Error::msg("session failed"));

        let events = sink.events();
        assert_eq!(events.len(), 1);
        let ev: Value = serde_json::from_str(&events[0]).unwrap();
        assert_eq!(ev["nerd"], "event");
        assert_eq!(ev["name"], "live.session");
        assert_eq!(ev["kind"], "gemini-4-live");
        assert_eq!(ev["n"], 3);
        assert_eq!(ev["ms"], 45);

        let errors = sink.errors();
        assert_eq!(errors.len(), 1);
        let err: Value = serde_json::from_str(&errors[0]).unwrap();
        assert_eq!(err["severity"], "ERROR");
        assert!(err["message"].as_str().unwrap().contains("session failed"));

        // Cloned sinks share the underlying buffers.
        let cloned = sink.clone();
        assert_eq!(cloned.events().len(), 1);
        assert!(format!("{sink:?}").contains("RecordingTelemetrySink"));

        sink.clear();
        assert!(sink.events().is_empty());
        assert!(sink.errors().is_empty());
        assert!(cloned.events().is_empty());
    }

    #[test]
    fn telemetry_mode_and_std_sink_implement_expected_traits() {
        assert_ne!(TelemetryMode::Server, TelemetryMode::Silent);
        let std_sink = StdTelemetrySink;
        assert_eq!(format!("{std_sink:?}"), "StdTelemetrySink");
        let _dyn_sink: Arc<dyn TelemetrySink> = Arc::new(std_sink);
        fn assert_send_sync<T: Send + Sync>() {}
        assert_send_sync::<StdTelemetrySink>();
        assert_send_sync::<RecordingTelemetrySink>();
        assert_send_sync::<TelemetryMode>();
    }
}
