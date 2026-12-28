//! `/nerd/event` and `/nerd/feedback`: what a product's pages send, printed as one line made of its own fields alone.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{ConnectInfo, DefaultBodyLimit, Request};
use axum::http::{header, Extensions, HeaderMap, HeaderValue, StatusCode, Uri};
use axum::middleware::{from_fn, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::Router;
use serde::Serialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use crate::event::{shaped, Event, Sender};

/// The most a body sent to either path may be: 64 KB. A longer one is refused, 413, and nothing of it printed.
pub const LIMIT: usize = 64 * 1024;

/// The most events one body sent to `/nerd/event` may hold, as a list: a page's load is six. A longer list is
/// refused, 400, and nothing of it printed.
pub const EVENTS: usize = 16;

/// How many posts a minute one client may send to the two paths, together: a page sends a few a visit.
pub const RATE: u32 = 60;

/// How many posts one client may send at once, before it waits on `RATE`.
pub const BURST: u32 = 30;

/// The most of a person's words `/nerd/feedback` prints, counted as the widget counts them, in UTF-16 code units
/// (a JavaScript string's `length`): the widget's `WORDS_UP_TO`, which its box holds them to and its post cuts them
/// to. Longer words are cut to this many, as the widget cuts them, at the last whole character within it.
pub const WORDS_UP_TO: usize = 4000;

/// The most of the console's errors `/nerd/feedback` prints, the last ones sent: the widget's `ERRORS`.
pub const ERRORS: usize = 10;

/// The most of one console error `/nerd/feedback` prints, in UTF-16 code units: the widget's `ERROR_UP_TO`. A longer
/// one is cut as the widget cuts it, to one less and an ellipsis.
pub const ERROR_UP_TO: usize = 300;

/// The most of a product's events `/nerd/feedback` prints, the last ones sent: the widget's `EVENTS`.
pub const FEEDBACK_EVENTS: usize = 10;

/// The most of a product's settings `/nerd/feedback` prints, in UTF-16 code units: the widget's `SETTINGS_UP_TO`.
/// Longer settings are cut as the words are, at the last whole character within it.
pub const SETTINGS_UP_TO: usize = 2000;

/// The longest page `/nerd/feedback` prints, in bytes; a longer one, or one that is not a path, is left out.
pub const PAGE_UP_TO: usize = 2048;

/// How few characters a feedback note's ID may have, and how many (crux#827): nerd's own limits of one.
pub const NOTE_ID: std::ops::RangeInclusive<usize> = 8..=64;

/// How many trusted proxy hops sit in front of the server by default: Cloud Run's load balancer appends one
/// address at the end of `X-Forwarded-For`.
pub const TRUSTED_HOPS: usize = 1;

/// The cookie that holds a browser's ID, which the server alone draws, sets and reads (crux#760).
const BROWSER: &str = "nerd_browser";

/// How long a browser keeps its ID, in seconds: 365 days from when it was set, never renewed.
const BROWSER_KEEPS: u32 = 365 * 24 * 60 * 60;

/// How many digits a visit's ID has, which a page draws: lowercase hexadecimal, as all of an ID is.
const VISIT_DIGITS: usize = 16;

/// How many digits a browser's ID has.
const BROWSER_DIGITS: usize = 32;

/// The cookie that holds a person's feedback mark, set by the board for `/nerd/feedback` alone (crux#864, nerd#3125).
const MARK: &str = "nerd_mark";

/// How many lowercase hexadecimal digits a mark has.
const MARK_DIGITS: usize = 64;

/// Where a line goes: standard output, but in the tests.
type Print = Arc<dyn Fn(&str) + Send + Sync>;

/// What time it is: the machine's, but in the tests.
type Clock = Arc<dyn Fn() -> Instant + Send + Sync>;

/// Whether a post may go on, by where it was sent and what it says: the project's own, or one that passes all.
type Check = Arc<dyn Fn(&Uri, &Value) -> bool + Send + Sync>;

fn trusted_hops_from(value: Option<&str>) -> usize {
    match value.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => s.parse().unwrap_or(TRUSTED_HOPS),
        None => TRUSTED_HOPS,
    }
}

/// The two paths, for a product's router to take (`app.merge(telemetry::routes())`): each a POST of a JSON object,
/// up to `LIMIT`, printed on standard output as one line built again from its own fields, never the body as it came,
/// and answered 204; one whose name nerd would drop is answered 204 too, and printed not at all. `/nerd/event` takes a
/// list of up to `EVENTS` too, each its own line, so that what a page sends as it is torn down arrives whole or not at
/// all, as the part `load` sends a load's (crux#8). A body that is neither is answered 400, and nothing of it printed.
/// An event sent by a browser a probe drives, its user agent `HeadlessChrome`, a load's or the product's own, is
/// answered 204 and printed not at all, so that what nerd counts is a reader's (crux#23, crux#55); its feedback is
/// printed, as a person's words. A client posting more than `RATE` a minute, past a burst of
/// `BURST`, is answered 429, before its body is read, and printed not at all (crux#38); an IPv6 client is its /64
/// (crux#660). Feedback is held to the widget's own limits, `WORDS_UP_TO`, `ERRORS`, `ERROR_UP_TO`,
/// `FEEDBACK_EVENTS` and `SETTINGS_UP_TO`, its page kept only where it is a path (crux#660), and its ID only where it has
/// an ID's shape, `NOTE_ID` (crux#827).
///
/// `/nerd/event?visit=ID` prints `visit` last on each line of the post, where `ID` is 16 lowercase hexadecimal digits,
/// and `/nerd/event?visit=ID&browser=1` prints `browser` after it: the ID of the cookie `nerd_browser`, or, where the
/// request has none, one drawn at random and set by the answer. A post that does not ask has its cookie neither read
/// nor set, and neither field is ever taken from a body (crux#760).
///
/// `/nerd/feedback` prints `sender` last on its line (after `product` where both appear): the SHA-256 of the signed-in
/// address returned by [`sender`], else of the cookie `nerd_mark` when it is 64 lowercase hexadecimal digits, else no
/// field (crux#864). Neither field is ever read from a body, and neither the address nor the mark is printed.
/// [`routes_with_check`] and [`routes_with_hops`] share the same behavior.
pub fn routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    let hops = trusted_hops_from(std::env::var("TRUSTED_PROXY_HOPS").ok().as_deref());
    routes_with_hops(hops)
}

/// As [`routes`], with a check of the project's own, for one that refuses what crux would take, as an event its pages
/// never send (crux#851):
///
/// ```text
/// app.merge(telemetry::routes_with_check(|uri, body| match uri.path() {
///     "/nerd/feedback" => note(body),
///     _ => uri.query().is_none() && events(body),
/// }))
/// ```
///
/// `check` is asked of each post to either path that is within the limits, `RATE`, `BURST` and `LIMIT`, and whose body is
/// JSON. It has the address, its path and its query, and the body as it was read: any JSON value, as crux holds it to a
/// post's shape only after. A post is one body, though it be a list of events, and is asked of once. Where it answers
/// false, the post is answered 400, nothing of it printed and no cookie set. Where it answers true, the post goes on as
/// with `routes`, its lines made from the same value.
///
/// A layer that a project puts on these routes, by `route_layer` or `layer`, runs before the limits instead: one that
/// reads the body reads it for a client that the limit would refuse.
pub fn routes_with_check<S: Clone + Send + Sync + 'static>(
    check: impl Fn(&Uri, &Value) -> bool + Send + Sync + 'static,
) -> Router<S> {
    routes_checked(
        Arc::new(stdout),
        Arc::new(Instant::now),
        trusted_hops_from(std::env::var("TRUSTED_PROXY_HOPS").ok().as_deref()),
        Arc::new(check),
    )
}

/// As [`routes`], trusting `trusted_hops` proxy hops at the end of `X-Forwarded-For` (`0` ignores
/// `X-Forwarded-For` and keys on the socket address alone).
pub fn routes_with_hops<S: Clone + Send + Sync + 'static>(trusted_hops: usize) -> Router<S> {
    routes_to(Arc::new(stdout), Arc::new(Instant::now), trusted_hops)
}

fn stdout(line: &str) {
    crate::write(std::io::stdout().lock(), line)
}

fn routes_to<S: Clone + Send + Sync + 'static>(
    print: Print,
    clock: Clock,
    trusted_hops: usize,
) -> Router<S> {
    routes_checked(print, clock, trusted_hops, Arc::new(|_, _| true))
}

fn routes_checked<S: Clone + Send + Sync + 'static>(
    print: Print,
    clock: Clock,
    trusted_hops: usize,
    check: Check,
) -> Router<S> {
    let (to, passes) = (print.clone(), check.clone());
    let limit = Arc::new(Limit::new(clock));
    let limited = from_fn(move |request: Request, next: Next| {
        let limit = limit.clone();
        async move {
            if limit.allows(&client(&request, trusted_hops)) {
                next.run(request).await
            } else {
                StatusCode::TOO_MANY_REQUESTS.into_response()
            }
        }
    });
    Router::new()
        .route(
            "/nerd/event",
            post(
                move |uri: Uri, headers: HeaderMap, body: Bytes| async move {
                    event(&uri, &headers, &body, &passes, &to)
                },
            )
            .route_layer(limited.clone()),
        )
        .route(
            "/nerd/feedback",
            post(
                move |uri: Uri, headers: HeaderMap, extensions: Extensions, body: Bytes| async move {
                    let sender = layer::sender_of(&extensions)
                        .or_else(|| cookie(&headers, MARK, MARK_DIGITS).map(sha256_hex));
                    answer(
                        &body,
                        |body| check(&uri, body),
                        |body| {
                            body.as_object().map(|body| {
                                feedback(body, sender.as_deref()).into_iter().collect()
                            })
                        },
                        &print,
                    )
                },
            )
            .route_layer(limited),
        )
        .layer(DefaultBodyLimit::max(LIMIT))
}

/// Who sent a request: the address `trusted_hops` from the end of `X-Forwarded-For`, where Cloud Run's load
/// balancer appends the real client address (`TRUSTED_HOPS` = 1), or else the socket's, where the server was
/// served with it (as the part `server` serves); "?" where neither is known.
fn client(request: &Request, trusted_hops: usize) -> String {
    if trusted_hops > 0 {
        let hops = forwarded_hops(request.headers());
        if let Some(start) = hops.len().checked_sub(trusted_hops) {
            let tail = &hops[start..];
            if let Some(Some(client_ip)) = tail.first().filter(|_| tail.iter().all(Option::is_some))
            {
                return keyed(*client_ip);
            }
        }
    }
    match request.extensions().get::<ConnectInfo<SocketAddr>>() {
        Some(ConnectInfo(socket)) => keyed(socket.ip()),
        None => "?".to_string(),
    }
}

/// The client an address is to the limit: an IPv4 address itself, an IPv4-mapped IPv6 address as IPv4, and any
/// other IPv6 address its /64, the first 64 bits, as one subscriber is usually given a /64 and may send from any
/// address of it (crux#660).
fn keyed(ip: IpAddr) -> String {
    match ip.to_canonical() {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => {
            let s = v6.segments();
            format!("{}/64", Ipv6Addr::new(s[0], s[1], s[2], s[3], 0, 0, 0, 0))
        }
    }
}

/// Comma-separated entries across all `X-Forwarded-For` header lines in order, preserving non-empty
/// unparseable entries as `None` so they cannot be skipped to shift an earlier spoofed address right.
fn forwarded_hops(headers: &HeaderMap) -> Vec<Option<IpAddr>> {
    let mut hops = Vec::new();
    for value in headers.get_all("x-forwarded-for") {
        for part in value.as_bytes().split(|&b| b == b',') {
            let parsed = match std::str::from_utf8(part) {
                Ok(s) => {
                    let s = s.trim();
                    if s.is_empty() {
                        continue;
                    }
                    s.parse::<IpAddr>().ok().map(|ip| ip.to_canonical())
                }
                Err(_) => {
                    if part.iter().all(|b| b.is_ascii_whitespace()) {
                        continue;
                    }
                    None
                }
            };
            hops.push(parsed);
        }
    }
    hops
}

/// Each client's share of the two paths, as a token bucket: `BURST` at most, refilled at `RATE` a minute.
struct Limit {
    clock: Clock,
    buckets: Mutex<Buckets>,
}

struct Buckets {
    by_client: HashMap<String, Bucket>,
    swept: Instant,
}

struct Bucket {
    tokens: f64,
    at: Instant,
}

impl Limit {
    fn new(clock: Clock) -> Self {
        let swept = clock();
        Limit {
            clock,
            buckets: Mutex::new(Buckets {
                by_client: HashMap::new(),
                swept,
            }),
        }
    }

    /// Whether `client` may post now, taking one from its share where it may.
    fn allows(&self, client: &str) -> bool {
        let now = (self.clock)();
        let mut buckets = self
            .buckets
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // A client whose bucket has filled again is as one never heard from: forgotten, once a minute, so that
        // clients come and gone do not pile up.
        let full = Duration::from_secs_f64(f64::from(BURST) * 60.0 / f64::from(RATE));
        if now.saturating_duration_since(buckets.swept) >= Duration::from_secs(60) {
            buckets.swept = now;
            buckets
                .by_client
                .retain(|_, bucket| now.saturating_duration_since(bucket.at) < full);
        }
        let bucket = buckets
            .by_client
            .entry(client.to_string())
            .or_insert(Bucket {
                tokens: f64::from(BURST),
                at: now,
            });
        let since = now.saturating_duration_since(bucket.at).as_secs_f64();
        bucket.tokens = (bucket.tokens + since * f64::from(RATE) / 60.0).min(f64::from(BURST));
        bucket.at = now;
        if bucket.tokens < 1.0 {
            return false;
        }
        bucket.tokens -= 1.0;
        true
    }
}

/// Prints the lines of a body, or answers 400 where `check` refuses it, or `lines` finds it not of its shape.
fn answer(
    body: &[u8],
    check: impl Fn(&Value) -> bool,
    lines: impl Fn(&Value) -> Option<Vec<String>>,
    print: &Print,
) -> StatusCode {
    let Some(lines) = serde_json::from_slice::<Value>(body)
        .ok()
        .filter(check)
        .and_then(|body| lines(&body))
    else {
        return StatusCode::BAD_REQUEST;
    };
    for line in lines {
        print(&line);
    }
    StatusCode::NO_CONTENT
}

/// Answers a post of events, each line of it with the visit and the browser its query asks for; the cookie of a
/// browser's ID is set only where one was drawn, and the body is not refused.
fn event(uri: &Uri, headers: &HeaderMap, body: &[u8], check: &Check, print: &Print) -> Response {
    let query = uri.query().unwrap_or_default();
    let probe = driven(headers);
    let visit = asked(query, "visit").filter(|id| hex(id, VISIT_DIGITS));
    let browser = visit.is_some() && asked(query, "browser") == Some("1") && !probe;
    let kept = if browser {
        cookie(headers, BROWSER, BROWSER_DIGITS)
    } else {
        None
    };
    let drawn = if browser && kept.is_none() {
        draw()
    } else {
        None
    };
    let sender = Sender {
        visit,
        browser: kept.or(drawn.as_deref()),
    };
    let status = answer(
        body,
        |body| check(uri, body),
        |body| events(body, probe, sender),
        print,
    );
    let mut response = status.into_response();
    if let Some(id) = drawn.filter(|_| status == StatusCode::NO_CONTENT) {
        response
            .headers_mut()
            .insert(header::SET_COOKIE, set(&id, headers));
    }
    response
}

/// What a query says of `name`, the first time it does, as it is written: an ID and a `1` need no decoding.
fn asked<'a>(query: &'a str, name: &str) -> Option<&'a str> {
    query
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .find_map(|(said, value)| (said == name).then_some(value))
}

/// Whether `id` is `digits` lowercase hexadecimal digits.
fn hex(id: &str, digits: usize) -> bool {
    id.len() == digits && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The value of cookie `named`, where it is `digits` lowercase hexadecimal digits. HTTP/2 may split the cookies over
/// several headers.
fn cookie<'a>(headers: &'a HeaderMap, named: &str, digits: usize) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|cookies| cookies.to_str().ok())
        .flat_map(|cookies| cookies.split(';'))
        .filter_map(|cookie| cookie.trim().split_once('='))
        .find_map(|(name, id)| (name == named && hex(id, digits)).then_some(id))
}

/// Lowercase SHA-256 hex digest of `text`'s UTF-8 bytes.
fn sha256_hex(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

/// Lowercase SHA-256 hex digest of a trimmed, ASCII-lowercased address, or `None` when blank.
fn address_hash(address: &str) -> Option<String> {
    let address = address.trim().to_ascii_lowercase();
    (!address.is_empty()).then(|| sha256_hex(&address))
}

/// A new browser's ID, from the system's random source: none where it gives nothing, and the events are then printed
/// without one, as a count is never worth a page's error.
fn draw() -> Option<String> {
    let mut bytes = [0u8; BROWSER_DIGITS / 2];
    getrandom::getrandom(&mut bytes).ok()?;
    Some(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// The `Set-Cookie` of a new browser's ID: read by no script, sent to `/nerd/event` alone and from the site's own
/// pages alone, and, where the request came by https, by https alone. `X-Forwarded-Proto` says how it came, as Cloud
/// Run and the boxes' proxy set it; a product tried on this machine by http has none.
fn set(id: &str, headers: &HeaderMap) -> HeaderValue {
    let https = headers
        .get("x-forwarded-proto")
        .and_then(|proto| proto.to_str().ok())
        .and_then(|proto| proto.split(',').next())
        .is_some_and(|proto| proto.trim().eq_ignore_ascii_case("https"));
    let secure = if https { "; Secure" } else { "" };
    let cookie = format!(
        "{BROWSER}={id}; Max-Age={BROWSER_KEEPS}; Path=/nerd/event; HttpOnly; SameSite=Strict{secure}"
    );
    HeaderValue::from_str(&cookie).expect("an ID's digits are a header's")
}

/// Whether the request came from a browser a probe drives: Chrome headless, as blog's probes and crux's open a page,
/// says so in its user agent (`HeadlessChrome/154.0.0.0`), with `--headless=new` as with the old headless.
fn driven(headers: &HeaderMap) -> bool {
    let agent = headers
        .get(header::USER_AGENT)
        .map(|agent| agent.as_bytes());
    agent.is_some_and(|agent| agent.windows(14).any(|word| word == b"HeadlessChrome"))
}

/// The lines of the events of a body: one object, or a list of up to `EVENTS` of them; those nerd would drop left out,
/// and, where a probe sent them, all. Each says the `sender` of the post.
fn events(body: &Value, probe: bool, sender: Sender) -> Option<Vec<String>> {
    let line = |body| {
        if probe {
            return None;
        }
        Event::from_body(body).line_from(sender)
    };
    match body {
        Value::Object(body) => Some(line(body).into_iter().collect()),
        Value::Array(list) if list.len() <= EVENTS => {
            let list: Option<Vec<_>> = list.iter().map(Value::as_object).collect();
            Some(list?.into_iter().filter_map(line).collect())
        }
        _ => None,
    }
}

/// The line of the person's feedback, from the widget: their words, as they wrote them, the page's path, the
/// product's last events, its console's last errors and its settings, each held to the widget's own limits
/// (`WORDS_UP_TO`, `ERRORS`, `ERROR_UP_TO`, `FEEDBACK_EVENTS`, `SETTINGS_UP_TO`; crux#660), so that a caller who is not
/// the widget puts no more before nerd than the widget would. What is over a limit is cut as the widget cuts it, not
/// refused, so that the person's words reach nerd whatever sent them; a page that is not a path (`PAGE_UP_TO`) is left
/// out, and so are settings that are blank or no string, and an ID that is none as the widget draws one for each note, by
/// which What's new says that something was asked for (`NOTE_ID`, crux#827). The product and the sender are the
/// server's to say, whatever the body has of them (crux#824, crux#864). None where it has no words, which nerd would
/// drop.
fn feedback(body: &Map<String, Value>, sender: Option<&str>) -> Option<String> {
    #[derive(Serialize)]
    struct Line<'a> {
        nerd: &'static str,
        words: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        page: Option<&'a str>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        events: Vec<&'a str>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        errors: Vec<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        settings: Option<&'a str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<&'a str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        product: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        sender: Option<&'a str>,
    }
    let texts = |field| -> Vec<&str> {
        let list = body.get(field).and_then(Value::as_array);
        list.into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect()
    };
    let words = body.get("words").and_then(Value::as_str)?;
    if words.trim().is_empty() {
        return None;
    }
    let events: Vec<&str> = texts("events")
        .into_iter()
        .filter(|name| shaped(name))
        .collect();
    let errors: Vec<&str> = texts("errors")
        .into_iter()
        .filter(|said| !said.trim().is_empty())
        .collect();
    let line = Line {
        nerd: "feedback",
        words: up_to(words, WORDS_UP_TO),
        page: body
            .get("page")
            .and_then(Value::as_str)
            .filter(|page| path(page)),
        events: last(events, FEEDBACK_EVENTS),
        errors: last(errors, ERRORS)
            .into_iter()
            .map(|said| {
                if units(said) > ERROR_UP_TO {
                    format!("{}…", up_to(said, ERROR_UP_TO - 1))
                } else {
                    said.to_string()
                }
            })
            .collect(),
        settings: body
            .get("settings")
            .and_then(Value::as_str)
            .filter(|settings| !settings.trim().is_empty())
            .map(|settings| up_to(settings, SETTINGS_UP_TO)),
        id: body.get("id").and_then(Value::as_str).filter(|id| note(id)),
        product: crate::product_now(),
        sender,
    };
    Some(serde_json::to_string(&line).expect("a feedback's line is JSON"))
}

/// Whether `id` has the shape of a note's: letters, digits, dashes and underscores, as many as `NOTE_ID` says.
fn note(id: &str) -> bool {
    let plain = |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_';
    NOTE_ID.contains(&id.len()) && id.bytes().all(plain)
}

/// How long `text` is to the widget: its UTF-16 code units, a JavaScript string's `length`.
fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// The start of `text` of at most `most` UTF-16 code units, ending on a whole character.
fn up_to(text: &str, most: usize) -> &str {
    let mut count = 0;
    for (at, c) in text.char_indices() {
        count += c.len_utf16();
        if count > most {
            return &text[..at];
        }
    }
    text
}

/// The last `most` of `list`, as the widget keeps the last it heard.
fn last<T>(mut list: Vec<T>, most: usize) -> Vec<T> {
    let over = list.len().saturating_sub(most);
    list.drain(..over);
    list
}

/// Whether `page` is a page's path, as the widget sends `location.pathname`: it begins with `/`, holds no
/// whitespace or control character, and is at most `PAGE_UP_TO` bytes.
fn path(page: &str) -> bool {
    page.starts_with('/')
        && page.len() <= PAGE_UP_TO
        && !page.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// Which of a project's products a request's lines are about (crux#824): `"product":"dusk"`, last on each event,
/// feedback note and error printed while it is answered.
mod layer {
    use std::future::Future;
    use std::mem::swap;
    use std::pin::Pin;
    use std::sync::Arc;
    use std::task::{Context, Poll};

    use axum::extract::Request;
    use axum::http::{Extensions, HeaderMap};
    use axum::middleware::{from_fn, FromFnLayer, Next};
    use axum::response::Response;

    use super::address_hash;
    use crate::PRODUCT;

    type Answer = Pin<Box<dyn Future<Output = Response> + Send>>;

    /// The SHA-256 hex digest of the signed-in address that [`sender`] attached to the request.
    /// Kept private so only [`sender`] can write it, and only the hash is carried down the stack.
    #[derive(Clone)]
    struct SignedIn(String);

    /// The layer that tells `/nerd/feedback` who is signed in, for the whole of a project's router, as [`product`]
    /// tells it which product a request is of (crux#864):
    ///
    /// ```text
    /// let app = server::router(site)
    ///     .merge(telemetry::routes())
    ///     .layer(telemetry::sender(move |headers| {
    ///         let cookies = headers.get("cookie")?.to_str().ok()?;
    ///         auth.address(cookies)
    ///     }));
    /// ```
    ///
    /// `of` is given the request's headers and returns the signed-in address, or `None`. The address is trimmed,
    /// ASCII-lowercased, and hashed immediately with SHA-256; only the 64-character lowercase hex digest is kept on
    /// the request, so the address itself is never printed. A blank address counts as `None`, letting `/nerd/feedback`
    /// fall back to the `nerd_mark` cookie.
    pub fn sender<F>(
        of: F,
    ) -> FromFnLayer<impl Fn(Request, Next) -> Answer + Clone + Send + Sync + 'static, (), (Request,)>
    where
        F: Fn(&HeaderMap) -> Option<String> + Send + Sync + 'static,
    {
        let of = Arc::new(of);
        from_fn(move |mut request: Request, next: Next| {
            let hash = of(request.headers()).and_then(|address| address_hash(&address));
            match hash {
                Some(hash) => {
                    request.extensions_mut().insert(SignedIn(hash));
                }
                None => {
                    request.extensions_mut().remove::<SignedIn>();
                }
            }
            Box::pin(next.run(request)) as Answer
        })
    }

    pub(super) fn sender_of(extensions: &Extensions) -> Option<String> {
        extensions.get::<SignedIn>().map(|signed| signed.0.clone())
    }

    /// The layer that has each line say its product, for the whole of a project's router, nerd's paths merged into it
    /// already:
    ///
    /// ```text
    /// let app = server::router(site)
    ///     .merge(telemetry::routes())
    ///     .layer(telemetry::product(move |path| products.of(path)));
    /// ```
    ///
    /// `of` says the id of the product that a page is of, by its path as the address has it, or none: the part
    /// `product`'s `Products::of`, or a function of the project's own.
    ///
    /// A request for a page, by its `Sec-Fetch-Dest`, is of that page. Any other is of the page it came from, by its
    /// `Referer`, where that is a page of the same site: from another site a browser sends the site alone, which would read
    /// as this one's front page. A request with no page to go by has no product, and its lines none.
    ///
    /// The lines are those printed by the handler as it runs, a panic's among them. Work that it hands to another task or
    /// thread, as by `tokio::spawn`, and the rest of a body sent bit by bit, are not the request's any more: log what comes
    /// of such work in the handler.
    pub fn product<F>(
        of: F,
    ) -> FromFnLayer<impl Fn(Request, Next) -> Answer + Clone + Send + Sync + 'static, (), (Request,)>
    where
        F: Fn(&str) -> Option<String> + Send + Sync + 'static,
    {
        let of = Arc::new(of);
        from_fn(move |request: Request, next: Next| {
            let product = page(&request).and_then(|path| of(path));
            let work = Box::pin(next.run(request));
            Box::pin(About { product, work }) as Answer
        })
    }

    /// The path of the page a request is of.
    fn page(request: &Request) -> Option<&str> {
        let headers = request.headers();
        match said(headers, "sec-fetch-dest") {
            Some("document" | "iframe" | "frame") => Some(request.uri().path()),
            _ => came_from(headers),
        }
    }

    /// The path of the page of this site that a request came from. `Sec-Fetch-Site` says whether it is this site's; where a
    /// browser sends none, as an old one, or by http, its host is the one that was asked, which a proxy may have written
    /// as `X-Forwarded-Host`.
    fn came_from(headers: &HeaderMap) -> Option<&str> {
        let from = said(headers, "referer")?;
        let from = from
            .strip_prefix("https://")
            .or_else(|| from.strip_prefix("http://"))?;
        let (host, path) = from.split_at(from.find('/')?);
        let ours = match said(headers, "sec-fetch-site") {
            Some(site) => site == "same-origin",
            None => ["host", "x-forwarded-host"]
                .into_iter()
                .filter_map(|name| said(headers, name))
                .flat_map(|hosts| hosts.split(','))
                .any(|asked| asked.trim().eq_ignore_ascii_case(host)),
        };
        ours.then(|| path.split(['?', '#']).next().unwrap_or(path))
    }

    fn said<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
        headers.get(name)?.to_str().ok()
    }

    /// The work of answering a request, about a product: the thread's own each time that it is run, and no longer.
    struct About<F> {
        product: Option<String>,
        work: Pin<Box<F>>,
    }

    impl<F: Future> Future for About<F> {
        type Output = F::Output;

        fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<F::Output> {
            let About { product, work } = self.get_mut();
            let _running = Running::new(product);
            work.as_mut().poll(cx)
        }
    }

    /// While it stands, the thread's product is the one it was given; as it goes, by a panic too, what was there is again.
    struct Running<'a>(&'a mut Option<String>);

    impl<'a> Running<'a> {
        fn new(product: &'a mut Option<String>) -> Self {
            PRODUCT.with_borrow_mut(|now| swap(now, product));
            Running(product)
        }
    }

    impl Drop for Running<'_> {
        fn drop(&mut self) {
            PRODUCT.with_borrow_mut(|now| swap(now, self.0));
        }
    }
}

pub use layer::{product, sender};

#[cfg(test)]
mod tests {
    use super::*;

    use std::sync::Mutex;

    use axum::body::Body;
    use axum::http::{Method, Request};
    use tower::ServiceExt;

    /// What the routes answer to a request, and the lines they printed for it.
    async fn send(method: Method, path: &str, body: impl Into<Body>) -> (StatusCode, Vec<String>) {
        send_as(None, method, path, body).await
    }

    /// The same, sent by a browser whose user agent is `agent`.
    async fn send_as(
        agent: Option<&str>,
        method: Method,
        path: &str,
        body: impl Into<Body>,
    ) -> (StatusCode, Vec<String>) {
        let printed = Arc::new(Mutex::new(Vec::new()));
        let to = printed.clone();
        let app: Router = routes_to(
            Arc::new(move |line: &str| to.lock().unwrap().push(line.to_string())),
            Arc::new(Instant::now),
            TRUSTED_HOPS,
        );
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header("content-type", "application/json");
        if let Some(agent) = agent {
            request = request.header("user-agent", agent);
        }
        let request = request.body(body.into()).unwrap();
        let status = app.oneshot(request).await.unwrap().status();
        let printed = printed.lock().unwrap().clone();
        (status, printed)
    }

    async fn post(path: &str, body: &str) -> (StatusCode, Vec<String>) {
        send(Method::POST, path, body.to_string()).await
    }

    #[tokio::test]
    async fn an_event_is_printed_from_its_fields_alone() {
        let body = r#"{"nerd":"event","name":"song.made","kind":"drums","n":4,"ms":18.5,
            "severity":"ERROR","message":"Error: no","user":"anna@example.com","nested":{"name":"x"}}"#;
        assert_eq!(
            post("/nerd/event", body).await,
            (
                StatusCode::NO_CONTENT,
                vec![
                    r#"{"nerd":"event","name":"song.made","kind":"drums","n":4,"ms":18.5}"#
                        .to_string()
                ]
            )
        );
    }

    #[tokio::test]
    async fn a_field_of_another_type_is_left_out() {
        let body = r#"{"name":"take.kept","kind":3,"n":"4","ms":null}"#;
        assert_eq!(
            post("/nerd/event", body).await,
            (
                StatusCode::NO_CONTENT,
                vec![r#"{"nerd":"event","name":"take.kept"}"#.to_string()]
            )
        );
        let body = r#"{"name":"take.kept","kind":"Milk","n":-2}"#;
        assert_eq!(
            post("/nerd/event", body).await,
            (
                StatusCode::NO_CONTENT,
                vec![r#"{"nerd":"event","name":"take.kept","n":-2}"#.to_string()]
            )
        );
    }

    #[tokio::test]
    async fn an_event_nerd_would_drop_is_not_printed() {
        for body in [
            r#"{}"#,
            r#"{"severity":"ERROR","message":"Error: made up"}"#,
            r#"{"name":"Anna.opened","kind":"drums"}"#,
            r#"{"name":["song.made"]}"#,
            r#"{"name":"song made"}"#,
        ] {
            assert_eq!(
                post("/nerd/event", body).await,
                (StatusCode::NO_CONTENT, vec![]),
                "{body}"
            );
        }
    }

    #[tokio::test]
    async fn a_list_of_events_is_a_line_each() {
        let body = r#"[{"name":"load.lcp","kind":"post.phone","ms":1830,"severity":"ERROR"},
            {"name":"Anna.opened"},{"name":"load.cls","kind":"post.phone","n":42}]"#;
        assert_eq!(
            post("/nerd/event", body).await,
            (
                StatusCode::NO_CONTENT,
                vec![
                    r#"{"nerd":"event","name":"load.lcp","kind":"post.phone","ms":1830}"#
                        .to_string(),
                    r#"{"nerd":"event","name":"load.cls","kind":"post.phone","n":42}"#.to_string(),
                ]
            )
        );
        assert_eq!(
            post("/nerd/event", "[]").await,
            (StatusCode::NO_CONTENT, vec![])
        );
        // As navigator.sendBeacon sends it: text, not JSON, by its type.
        let request = Request::builder()
            .method(Method::POST)
            .uri("/nerd/event")
            .header("content-type", "text/plain;charset=UTF-8")
            .body(Body::from(
                r#"[{"name":"load.ready","kind":"home.desktop","ms":120}]"#,
            ))
            .unwrap();
        let printed = Arc::new(Mutex::new(Vec::new()));
        let to = printed.clone();
        let app: Router = routes_to(
            Arc::new(move |line: &str| to.lock().unwrap().push(line.to_string())),
            Arc::new(Instant::now),
            TRUSTED_HOPS,
        );
        assert_eq!(
            app.oneshot(request).await.unwrap().status(),
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            *printed.lock().unwrap(),
            [r#"{"nerd":"event","name":"load.ready","kind":"home.desktop","ms":120}"#]
        );
    }

    /// A load's list, as the part `load` sends it, with an event of the product's own among it.
    const LOAD: &str = r#"[{"name":"load.ttfb","kind":"post.phone","ms":80},
        {"name":"load.lcp","kind":"post.phone","ms":1830},{"name":"load.cls","kind":"post.phone","n":42},
        {"name":"song.made","kind":"drums"},{"name":"load.ready","kind":"post.phone","ms":900}]"#;

    /// Chrome headless, as blog's probe/weigh.mjs and crux's probe open a page, new and old.
    const HEADLESS: [&str; 3] = [
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/154.0.0.0 Mobile Safari/537.36",
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/154.0.0.0 Safari/537.36",
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/111.0.5563.64 Safari/537.36",
    ];

    /// Readers' browsers, and a crawler, as blog's request log has them; and a request that says no agent at all.
    const READERS: [Option<&str>; 6] = [
        Some("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36"),
        Some("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36"),
        Some("Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1"),
        Some("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0"),
        Some("Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/154.0.0.0 Safari/537.36"),
        None,
    ];

    /// A product's own key events, one alone, as a page sends it, as stitch-watch-face, reynolds-number and polivoks
    /// sent theirs from the probe's browser (crux#55).
    const KEYS: [&str; 3] = [
        r#"{"name":"prompt.seen"}"#,
        r#"{"name":"tunnel.started","kind":"wing","n":3}"#,
        r#"{"name":"midi.blocked","kind":"no.access","ms":12}"#,
    ];

    #[tokio::test]
    async fn an_event_a_probe_sent_is_not_printed() {
        for agent in HEADLESS {
            // A load's list, the product's own event among it, as the part `load` sends it.
            assert_eq!(
                send_as(Some(agent), Method::POST, "/nerd/event", LOAD).await,
                (StatusCode::NO_CONTENT, vec![]),
                "{agent}"
            );
            // One event alone, as a page sends it outside a load: a load's, or a key event of the product's own.
            let one = r#"{"name":"load.lcp","kind":"home.desktop","ms":700}"#;
            for body in [one].into_iter().chain(KEYS) {
                assert_eq!(
                    send_as(Some(agent), Method::POST, "/nerd/event", body).await,
                    (StatusCode::NO_CONTENT, vec![]),
                    "{agent} {body}"
                );
            }
            // Still refused where it is not of an event's shape, as a reader's would be.
            assert_eq!(
                send_as(Some(agent), Method::POST, "/nerd/event", "not json").await,
                (StatusCode::BAD_REQUEST, vec![]),
                "{agent}"
            );
            // Feedback is a person's words, whatever their browser.
            assert_eq!(
                send_as(
                    Some(agent),
                    Method::POST,
                    "/nerd/feedback",
                    r#"{"words":"Slow."}"#
                )
                .await,
                (
                    StatusCode::NO_CONTENT,
                    vec![r#"{"nerd":"feedback","words":"Slow."}"#.to_string()]
                ),
                "{agent}"
            );
        }
    }

    #[tokio::test]
    async fn an_event_a_reader_sent_is_printed_whole() {
        let whole = vec![
            r#"{"nerd":"event","name":"load.ttfb","kind":"post.phone","ms":80}"#.to_string(),
            r#"{"nerd":"event","name":"load.lcp","kind":"post.phone","ms":1830}"#.to_string(),
            r#"{"nerd":"event","name":"load.cls","kind":"post.phone","n":42}"#.to_string(),
            r#"{"nerd":"event","name":"song.made","kind":"drums"}"#.to_string(),
            r#"{"nerd":"event","name":"load.ready","kind":"post.phone","ms":900}"#.to_string(),
        ];
        let keys = [
            r#"{"nerd":"event","name":"prompt.seen"}"#,
            r#"{"nerd":"event","name":"tunnel.started","kind":"wing","n":3}"#,
            r#"{"nerd":"event","name":"midi.blocked","kind":"no.access","ms":12}"#,
        ];
        for agent in READERS {
            assert_eq!(
                send_as(agent, Method::POST, "/nerd/event", LOAD).await,
                (StatusCode::NO_CONTENT, whole.clone()),
                "{agent:?}"
            );
            for (body, line) in KEYS.into_iter().zip(keys) {
                assert_eq!(
                    send_as(agent, Method::POST, "/nerd/event", body).await,
                    (StatusCode::NO_CONTENT, vec![line.to_string()]),
                    "{agent:?} {body}"
                );
            }
        }
    }

    #[tokio::test]
    async fn a_list_is_whole_or_not_at_all() {
        let event = r#"{"name":"load.ttfb","ms":80}"#;
        let list = |n: usize| format!("[{}]", vec![event; n].join(","));
        assert_eq!(EVENTS, 16);
        assert_eq!(post("/nerd/event", &list(EVENTS)).await.1.len(), EVENTS);
        for body in [
            list(EVENTS + 1),
            format!(r#"[{event},"load.fcp"]"#),
            format!("[{event},[{event}]]"),
            format!("[{event},null]"),
        ] {
            assert_eq!(
                post("/nerd/event", &body).await,
                (StatusCode::BAD_REQUEST, vec![]),
                "{body}"
            );
        }
        // Feedback is one, never a list.
        let body = r#"[{"words":"Slow."}]"#;
        assert_eq!(
            post("/nerd/feedback", body).await,
            (StatusCode::BAD_REQUEST, vec![])
        );
    }

    #[tokio::test]
    async fn feedback_is_printed_from_its_fields_alone() {
        let body = r#"{"nerd":"feedback","words":"The kick is too quiet after the drop.","page":"/song",
            "events":["take.kept","song.made"],"errors":["TypeError: x is undefined"],
            "severity":"ERROR","email":"anna@example.com"}"#;
        assert_eq!(
            post("/nerd/feedback", body).await,
            (
                StatusCode::NO_CONTENT,
                vec![concat!(
                    r#"{"nerd":"feedback","words":"The kick is too quiet after the drop.","page":"/song","#,
                    r#""events":["take.kept","song.made"],"errors":["TypeError: x is undefined"]}"#
                )
                .to_string()]
            )
        );
    }

    #[tokio::test]
    async fn feedback_keeps_only_what_is_of_its_shape() {
        let body = r#"{"words":"Slow.","page":7,"events":["take.kept","Anna",3,"x y"],"errors":"Error: one"}"#;
        assert_eq!(
            post("/nerd/feedback", body).await,
            (
                StatusCode::NO_CONTENT,
                vec![r#"{"nerd":"feedback","words":"Slow.","events":["take.kept"]}"#.to_string()]
            )
        );
        for body in [
            r#"{"page":"/"}"#,
            r#"{"words":"  \n"}"#,
            r#"{"words":4,"severity":"ERROR"}"#,
        ] {
            assert_eq!(
                post("/nerd/feedback", body).await,
                (StatusCode::NO_CONTENT, vec![]),
                "{body}"
            );
        }
    }

    #[tokio::test]
    async fn feedback_has_the_products_settings_up_to_the_widgets_limit() {
        assert_eq!(SETTINGS_UP_TO, 2000);
        let sent = |settings: Value| {
            serde_json::json!({"words": "Slow.", "errors": ["x"], "settings": settings}).to_string()
        };
        // At the limit, as it came: 999 characters of two units each, and two of one. Past it, cut to the last whole
        // character within it, never inside a surrogate pair.
        let full = format!("{}\n\"", "😀".repeat(999));
        assert_eq!(units(&full), SETTINGS_UP_TO);
        for (settings, kept) in [
            (
                "tempo=128 key=Am".to_string(),
                "tempo=128 key=Am".to_string(),
            ),
            (full.clone(), full),
            ("é".repeat(SETTINGS_UP_TO + 1), "é".repeat(SETTINGS_UP_TO)),
            (
                format!("{}😀", "a".repeat(SETTINGS_UP_TO - 1)),
                "a".repeat(SETTINGS_UP_TO - 1),
            ),
        ] {
            assert_eq!(
                post("/nerd/feedback", &sent(settings.into())).await,
                (
                    StatusCode::NO_CONTENT,
                    vec![format!(
                        r#"{{"nerd":"feedback","words":"Slow.","errors":["x"],"settings":{}}}"#,
                        serde_json::to_string(&kept).unwrap()
                    )]
                )
            );
        }
        // Blank, or no string: the line is the one it was before there were settings.
        for settings in [
            serde_json::json!(""),
            serde_json::json!(" \n"),
            serde_json::json!(null),
            serde_json::json!(128),
            serde_json::json!(["tempo=128"]),
            serde_json::json!({"tempo": 128}),
        ] {
            assert_eq!(
                post("/nerd/feedback", &sent(settings.clone())).await,
                (
                    StatusCode::NO_CONTENT,
                    vec![r#"{"nerd":"feedback","words":"Slow.","errors":["x"]}"#.to_string()]
                ),
                "{settings}"
            );
        }
    }

    #[tokio::test]
    async fn feedback_has_its_notes_id_and_one_of_another_shape_is_left_out() {
        let sent = |id: Value| {
            serde_json::json!({"words": "Slow.", "settings": "x=1", "id": id, "product": "dusk"})
                .to_string()
        };
        let printed =
            |id: &str| format!(r#"{{"nerd":"feedback","words":"Slow.","settings":"x=1"{id}}}"#);
        for id in ["2v6hq0t9wd1xk", "q3VbZx81_mNc", "a-b_C-12", &"z".repeat(64)] {
            assert_eq!(
                post("/nerd/feedback", &sent(id.into())).await,
                (
                    StatusCode::NO_CONTENT,
                    vec![printed(&format!(r#","id":"{id}""#))]
                )
            );
        }
        for id in [
            serde_json::json!(""),
            serde_json::json!("1234567"),
            serde_json::json!("z".repeat(65)),
            serde_json::json!("2v6hq0t9 wd1xk"),
            serde_json::json!("anna@example.com"),
            serde_json::json!("éééééééé"),
            serde_json::json!(12345678),
            serde_json::json!(["2v6hq0t9wd1xk"]),
            serde_json::json!(null),
        ] {
            assert_eq!(
                post("/nerd/feedback", &sent(id.clone())).await,
                (StatusCode::NO_CONTENT, vec![printed("")]),
                "{id}"
            );
        }
    }

    /// The line `feedback` printed before it held the widget's limits (crux#660): each field as it came, in order.
    fn as_it_came(words: &str, page: &str, events: &[String], errors: &[String]) -> String {
        format!(
            r#"{{"nerd":"feedback","words":{},"page":{},"events":{},"errors":{}}}"#,
            serde_json::to_string(words).unwrap(),
            serde_json::to_string(page).unwrap(),
            serde_json::to_string(events).unwrap(),
            serde_json::to_string(errors).unwrap()
        )
    }

    fn body(words: &str, page: &str, events: &[String], errors: &[String]) -> String {
        serde_json::json!({"words": words, "page": page, "events": events, "errors": errors})
            .to_string()
    }

    #[tokio::test]
    async fn feedback_at_the_widgets_limits_is_printed_as_it_came() {
        assert_eq!(
            (WORDS_UP_TO, ERRORS, ERROR_UP_TO, FEEDBACK_EVENTS),
            (4000, 10, 300, 10)
        );
        // 4000 UTF-16 code units, as the widget counts them: 1999 characters of two units each, and two of one.
        let words = format!("{}ab", "😀".repeat(1999));
        assert_eq!(words.encode_utf16().count(), WORDS_UP_TO);
        // An error as the widget cuts one: 299 units and an ellipsis; and one of exactly 300.
        let errors: Vec<String> = (0..ERRORS)
            .map(|i| match i % 2 {
                0 => format!("{}…", "e".repeat(ERROR_UP_TO - 1)),
                _ => format!("Error {i}: {}", "x".repeat(ERROR_UP_TO - 9)),
            })
            .collect();
        assert!(errors
            .iter()
            .all(|e| e.encode_utf16().count() == ERROR_UP_TO));
        let events: Vec<String> = (0..FEEDBACK_EVENTS)
            .map(|i| format!("song.made{i}"))
            .collect();
        for page in [
            "/",
            "/song/a%20b",
            "/x?",
            &format!("/{}", "p".repeat(PAGE_UP_TO - 1)),
        ] {
            assert_eq!(
                post("/nerd/feedback", &body(&words, page, &events, &errors)).await,
                (
                    StatusCode::NO_CONTENT,
                    vec![as_it_came(&words, page, &events, &errors)]
                ),
                "{page}"
            );
        }
    }

    #[tokio::test]
    async fn feedback_over_the_widgets_limits_is_cut_as_the_widget_cuts_it() {
        // Words: past 4000 units cut to 4000, at the last whole character, never inside a surrogate pair.
        let one =
            |words: &str| serde_json::to_string(&serde_json::json!({"words": words})).unwrap();
        let printed = |words: &str| {
            format!(
                r#"{{"nerd":"feedback","words":{}}}"#,
                serde_json::to_string(words).unwrap()
            )
        };
        for (sent, kept) in [
            ("a".repeat(WORDS_UP_TO + 1), "a".repeat(WORDS_UP_TO)),
            ("a".repeat(LIMIT / 2), "a".repeat(WORDS_UP_TO)),
            (
                format!("{}😀", "a".repeat(WORDS_UP_TO - 1)),
                "a".repeat(WORDS_UP_TO - 1),
            ),
            ("é".repeat(WORDS_UP_TO + 5), "é".repeat(WORDS_UP_TO)),
        ] {
            assert_eq!(
                post("/nerd/feedback", &one(&sent)).await,
                (StatusCode::NO_CONTENT, vec![printed(&kept)]),
                "{} units",
                sent.encode_utf16().count()
            );
        }

        // Errors: the last 10 kept, each past 300 units cut to 299 and an ellipsis; events, the last 10.
        let errors: Vec<String> = (0..ERRORS + 3)
            .map(|i| format!("Error {i:02}: {}", "x".repeat(LIMIT / 40)))
            .collect();
        let cut: Vec<String> = errors[3..]
            .iter()
            .map(|e| format!("{}…", &e[..ERROR_UP_TO - 1]))
            .collect();
        let events: Vec<String> = (0..FEEDBACK_EVENTS + 5)
            .map(|i| format!("song.made{i}"))
            .collect();
        let body =
            serde_json::json!({"words": "Slow.", "events": events, "errors": errors}).to_string();
        assert!(body.len() < LIMIT);
        let (status, lines) = post("/nerd/feedback", &body).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert_eq!(
            lines,
            vec![format!(
                r#"{{"nerd":"feedback","words":"Slow.","events":{},"errors":{}}}"#,
                serde_json::to_string(&events[5..]).unwrap(),
                serde_json::to_string(&cut).unwrap()
            )]
        );
        // 302 units, the 299th the first half of a pair: cut before the pair, never inside it.
        let long = format!("{}😀😀", "x".repeat(ERROR_UP_TO - 2));
        let (_, lines) = post(
            "/nerd/feedback",
            &serde_json::json!({"words": "Slow.", "errors": [long]}).to_string(),
        )
        .await;
        assert_eq!(
            lines,
            vec![format!(
                r#"{{"nerd":"feedback","words":"Slow.","errors":["{}…"]}}"#,
                "x".repeat(ERROR_UP_TO - 2)
            )]
        );

        // A page that is not a path is left out, and the rest printed.
        for page in [
            "song",
            "https://evil.example/",
            "javascript:alert(1)",
            "",
            "/a b",
            r"/a\tb",
            r"/a\nb",
            r"/a\u0007b",
            r"/a\u00a0b",
            r"/a\u2028b",
            &format!("/{}", "p".repeat(PAGE_UP_TO)),
        ] {
            let body = format!(r#"{{"words":"Slow.","page":"{page}"}}"#);
            assert_eq!(
                post("/nerd/feedback", &body).await,
                (
                    StatusCode::NO_CONTENT,
                    vec![r#"{"nerd":"feedback","words":"Slow."}"#.to_string()]
                ),
                "{page}"
            );
        }
    }

    #[tokio::test]
    async fn a_body_that_is_not_an_object_is_refused() {
        for path in ["/nerd/event", "/nerd/feedback"] {
            for body in [
                "",
                "not json",
                r#"["song.made"]"#,
                r#""song.made""#,
                r#"{"name":"song.made""#,
            ] {
                assert_eq!(
                    post(path, body).await,
                    (StatusCode::BAD_REQUEST, vec![]),
                    "{path} {body:?}"
                );
            }
        }
    }

    /// A body of `size` bytes, an event whose name is song.made, padded out with spaces.
    fn sized(size: usize) -> String {
        let body = r#"{"name":"song.made"}"#;
        format!("{body}{}", " ".repeat(size - body.len()))
    }

    #[tokio::test]
    async fn a_body_over_64_kb_is_refused() {
        assert_eq!(LIMIT, 65536);
        let line = r#"{"nerd":"event","name":"song.made"}"#.to_string();
        assert_eq!(
            post("/nerd/event", &sized(LIMIT)).await,
            (StatusCode::NO_CONTENT, vec![line])
        );
        assert_eq!(
            post("/nerd/event", &sized(LIMIT + 1)).await,
            (StatusCode::PAYLOAD_TOO_LARGE, vec![])
        );
        assert_eq!(
            post("/nerd/feedback", &sized(LIMIT + 1)).await.0,
            StatusCode::PAYLOAD_TOO_LARGE
        );

        // Sent in pieces, with no length said ahead, as a stream is.
        let pieces: Vec<Result<String, std::io::Error>> =
            (0..65).map(|_| Ok(" ".repeat(1024))).collect();
        let stream = Body::from_stream(futures_util::stream::iter(pieces));
        assert_eq!(
            send(Method::POST, "/nerd/event", stream).await,
            (StatusCode::PAYLOAD_TOO_LARGE, vec![])
        );
    }

    /// What a project's check was asked of: each post's address and body.
    type Asked = Arc<Mutex<Vec<(String, Value)>>>;

    /// The routes on a clock of the test's, which moves only as it says, and the lines they printed.
    struct Clocked {
        app: Router,
        now: Arc<Mutex<Instant>>,
        printed: Arc<Mutex<Vec<String>>>,
    }

    impl Clocked {
        fn new() -> Self {
            Self::with_hops(TRUSTED_HOPS)
        }

        fn with_hops(trusted_hops: usize) -> Self {
            let now = Arc::new(Mutex::new(Instant::now()));
            let printed = Arc::new(Mutex::new(Vec::new()));
            let (to, at) = (printed.clone(), now.clone());
            let app = routes_to(
                Arc::new(move |line: &str| to.lock().unwrap().push(line.to_string())),
                Arc::new(move || *at.lock().unwrap()),
                trusted_hops,
            );
            Clocked { app, now, printed }
        }

        /// The routes with a project's own check, which answers `passes`, and what it was asked of.
        fn with_check(passes: bool) -> (Self, Asked) {
            let now = Arc::new(Mutex::new(Instant::now()));
            let printed = Arc::new(Mutex::new(Vec::new()));
            let asked = Arc::new(Mutex::new(Vec::new()));
            let (to, at, of) = (printed.clone(), now.clone(), asked.clone());
            let app = routes_checked(
                Arc::new(move |line: &str| to.lock().unwrap().push(line.to_string())),
                Arc::new(move || *at.lock().unwrap()),
                TRUSTED_HOPS,
                Arc::new(move |uri: &Uri, body: &Value| {
                    of.lock().unwrap().push((uri.to_string(), body.clone()));
                    passes
                }),
            );
            (Clocked { app, now, printed }, asked)
        }

        fn wait(&self, seconds: u64) {
            *self.now.lock().unwrap() += Duration::from_secs(seconds);
        }

        /// What a client answers to: `forwarded` header lines as X-Forwarded-For, `socket` as the address it
        /// connected from.
        async fn send_forwarded(
            &self,
            forwarded: &[&[u8]],
            socket: Option<&str>,
            method: Method,
            path: &str,
            body: impl Into<Body>,
        ) -> (StatusCode, Vec<String>) {
            let before = self.printed.lock().unwrap().len();
            let mut request = Request::builder().method(method).uri(path);
            for &header in forwarded {
                request = request.header("x-forwarded-for", header);
            }
            let mut request = request.body(body.into()).unwrap();
            if let Some(socket) = socket {
                let socket: SocketAddr = socket.parse().unwrap();
                request.extensions_mut().insert(ConnectInfo(socket));
            }
            let status = self.app.clone().oneshot(request).await.unwrap().status();
            let printed = self.printed.lock().unwrap()[before..].to_vec();
            (status, printed)
        }

        /// What a client answers to: `forwarded` as X-Forwarded-For, `socket` as the address it connected from.
        async fn send(
            &self,
            forwarded: Option<&str>,
            socket: Option<&str>,
            method: Method,
            path: &str,
            body: impl Into<Body>,
        ) -> (StatusCode, Vec<String>) {
            let headers = forwarded.map(|f| vec![f.as_bytes()]).unwrap_or_default();
            self.send_forwarded(&headers, socket, method, path, body)
                .await
        }

        async fn post(&self, forwarded: &str, path: &str) -> (StatusCode, Vec<String>) {
            let body = match path {
                "/nerd/event" => r#"{"name":"song.made"}"#,
                _ => r#"{"words":"Slow."}"#,
            };
            self.send(Some(forwarded), None, Method::POST, path, body)
                .await
        }

        /// How many of `n` posts in an instant, from `forwarded`, were answered 204 and printed.
        async fn let_in(&self, forwarded: &str, n: usize) -> usize {
            let mut answered = 0;
            for i in 0..n {
                let path = ["/nerd/event", "/nerd/feedback"][i % 2];
                match self.post(forwarded, path).await {
                    (StatusCode::NO_CONTENT, printed) if printed.len() == 1 => answered += 1,
                    (StatusCode::TOO_MANY_REQUESTS, printed) if printed.is_empty() => {}
                    other => panic!("{forwarded} {path}: {other:?}"),
                }
            }
            answered
        }
    }

    const EVENT: &str = r#"{"name":"song.made"}"#;
    const LINE: &str = r#"{"nerd":"event","name":"song.made"}"#;

    /// 40 posts at once from one client, all of which the project's check refuses (crux#851): it is asked of the 30
    /// within the limit alone, so a client over it has none of its bodies read.
    #[tokio::test]
    async fn a_projects_check_is_asked_only_within_the_rate_limit() {
        let (routes, asked) = Clocked::with_check(false);
        let mut answers = Vec::new();
        for i in 0..40 {
            let path = ["/nerd/event", "/nerd/feedback"][i % 2];
            let (status, printed) = routes.post("203.0.113.7", path).await;
            assert_eq!(printed, [""; 0]);
            answers.push(status);
        }
        assert_eq!(answers[..30], [StatusCode::BAD_REQUEST; 30]);
        assert_eq!(answers[30..], [StatusCode::TOO_MANY_REQUESTS; 10]);
        let asked = asked.lock().unwrap();
        assert_eq!(asked.len(), 30);
        for (i, (uri, body)) in asked.iter().enumerate() {
            let (path, sent) = [
                ("/nerd/event", serde_json::json!({"name": "song.made"})),
                ("/nerd/feedback", serde_json::json!({"words": "Slow."})),
            ][i % 2]
                .clone();
            assert_eq!((uri.as_str(), body), (path, &sent));
        }
    }

    #[tokio::test]
    async fn a_projects_check_is_not_asked_of_a_body_too_long_or_not_json() {
        let (routes, asked) = Clocked::with_check(true);
        for path in ["/nerd/event", "/nerd/feedback"] {
            for (body, status) in [
                (sized(LIMIT + 1), StatusCode::PAYLOAD_TOO_LARGE),
                ("not json".to_string(), StatusCode::BAD_REQUEST),
                (String::new(), StatusCode::BAD_REQUEST),
            ] {
                assert_eq!(
                    routes.send(None, None, Method::POST, path, body).await,
                    (status, vec![]),
                    "{path}"
                );
            }
        }
        assert_eq!(*asked.lock().unwrap(), []);
    }

    /// A check that passes all changes nothing: the answer, its headers and its lines are those of the routes without
    /// one, what crux itself refuses among them. It is asked of each post once, with its whole address.
    #[tokio::test]
    async fn a_check_that_passes_all_leaves_each_answer_as_it_was() {
        let cookie = format!("nerd_browser={KEPT}");
        let ask = format!("/nerd/event?visit={VISIT}&browser=1");
        let note = r#"{"words":" Slow. ","page":"/songs","events":["song.made","No"],"errors":["Error: x"],
            "settings":"tempo 90","id":"2v6hq0t9wd1xk","product":"dusk","extra":1}"#;
        let long = format!("[{}]", vec![EVENT; EVENTS + 1].join(","));
        let phone: &[(&str, &str)] = &[("cookie", &cookie)];
        let probe: &[(&str, &str)] = &[("user-agent", HEADLESS[0])];
        for (path, headers, body) in [
            ("/nerd/event", phone, EVENT),
            ("/nerd/event", phone, LOAD),
            ("/nerd/event", phone, r#"{"name":"Anna.opened"}"#),
            ("/nerd/event", phone, "[]"),
            ("/nerd/event", phone, "3"),
            ("/nerd/event", phone, &long),
            ("/nerd/event", probe, LOAD),
            (&ask, phone, LOAD),
            ("/nerd/feedback", phone, note),
            ("/nerd/feedback", probe, note),
            ("/nerd/feedback", phone, r#"{"words":" "}"#),
            ("/nerd/feedback", phone, "[]"),
        ] {
            let (checked, asked) = Clocked::with_check(true);
            assert_eq!(
                whole_of(&checked.app, &checked.printed, path, headers, body).await,
                whole(path, headers, body).await,
                "{path} {body}"
            );
            assert_eq!(
                *asked.lock().unwrap(),
                [(path.to_string(), serde_json::from_str(body).unwrap())]
            );
        }
        // A browser with no ID is given one, unless the check refuses its post.
        for passes in [true, false] {
            let (routes, _) = Clocked::with_check(passes);
            let (status, headers, lines) =
                whole_of(&routes.app, &routes.printed, &ask, &[], EVENT).await;
            if passes {
                let id = given(&headers, "");
                assert_eq!(
                    lines,
                    [format!(
                        r#"{{"nerd":"event","name":"song.made","visit":"{VISIT}","browser":"{id}"}}"#
                    )]
                );
            } else {
                assert_eq!(
                    (status, headers, lines),
                    (StatusCode::BAD_REQUEST, vec![EMPTY.to_string()], vec![])
                );
            }
        }
    }

    /// `routes_with_check` itself hands the project's check on, and has the limits of `routes`.
    #[tokio::test]
    async fn routes_with_check_asks_the_projects_check() {
        let app: Router = routes_with_check(|uri, body| {
            uri.path() == "/nerd/feedback" && body["words"] == "Anna.opened"
        });
        for (path, body, status) in [
            (
                "/nerd/event",
                r#"{"words":"Anna.opened"}"#,
                StatusCode::BAD_REQUEST,
            ),
            (
                "/nerd/feedback",
                r#"{"words":"Slow."}"#,
                StatusCode::BAD_REQUEST,
            ),
            (
                "/nerd/feedback",
                r#"{"words":"Anna.opened"}"#,
                StatusCode::NO_CONTENT,
            ),
        ] {
            let request = Request::post(path).body(Body::from(body)).unwrap();
            let answer = app.clone().oneshot(request).await.unwrap();
            assert_eq!(answer.status(), status, "{path} {body}");
        }
        for i in 3..=BURST {
            let request = Request::post("/nerd/event").body(Body::from("{}")).unwrap();
            let answer = app.clone().oneshot(request).await.unwrap();
            let status = if i < BURST {
                StatusCode::BAD_REQUEST
            } else {
                StatusCode::TOO_MANY_REQUESTS
            };
            assert_eq!(answer.status(), status, "{i}");
        }
    }

    #[tokio::test]
    async fn a_client_posting_too_often_is_refused_and_let_back_in_as_its_minute_goes_on() {
        assert_eq!((RATE, BURST), (60, 30));
        let routes = Clocked::new();
        // Cloud Run appends the real client address at the end; both paths share one bucket.
        let anna = "10.0.0.1, 203.0.113.7";
        assert_eq!(routes.let_in(anna, BURST as usize).await, 30);
        for path in ["/nerd/event", "/nerd/feedback"] {
            assert_eq!(
                routes.post(anna, path).await,
                (StatusCode::TOO_MANY_REQUESTS, vec![]),
                "{path}"
            );
        }
        // Refused before its body is read: one over the limit is 429, not 413.
        assert_eq!(
            routes
                .send(
                    Some(anna),
                    None,
                    Method::POST,
                    "/nerd/event",
                    sized(LIMIT + 1)
                )
                .await,
            (StatusCode::TOO_MANY_REQUESTS, vec![])
        );
        // The same client with no leading hop or a different spoofed leading hop; what is not a post is still 405.
        assert_eq!(
            routes.post("203.0.113.7", "/nerd/event").await,
            (StatusCode::TOO_MANY_REQUESTS, vec![])
        );
        assert_eq!(
            routes
                .post("198.51.100.99, 203.0.113.7", "/nerd/event")
                .await,
            (StatusCode::TOO_MANY_REQUESTS, vec![])
        );
        assert_eq!(
            routes
                .send(Some(anna), None, Method::GET, "/nerd/event", Body::empty())
                .await,
            (StatusCode::METHOD_NOT_ALLOWED, vec![])
        );

        // Another client is its own, whatever the address of the balancer's socket.
        let ben = "10.0.0.1, 198.51.100.2";
        assert_eq!(
            routes
                .send(
                    Some(ben),
                    Some("10.0.0.1:41000"),
                    Method::POST,
                    "/nerd/event",
                    EVENT
                )
                .await,
            (StatusCode::NO_CONTENT, vec![LINE.to_string()])
        );

        // A second later, one more; five seconds later, five; half a minute later, the whole burst again.
        routes.wait(1);
        assert_eq!(routes.let_in(anna, 3).await, 1);
        routes.wait(5);
        assert_eq!(routes.let_in(anna, 8).await, 5);
        routes.wait(30);
        assert_eq!(routes.let_in(anna, 40).await, 30);
        routes.wait(600);
        assert_eq!(routes.let_in(anna, 40).await, 30);
        assert_eq!(routes.let_in(ben, 40).await, 30);
    }

    #[tokio::test]
    async fn spoofed_leading_forwarded_addresses_cannot_bypass_rate_limit() {
        let routes = Clocked::new();
        let real = "203.0.113.9";
        // Rotate spoofed leading forwarded addresses across the burst on both routes, keeping one real trailing address.
        for i in 0..BURST as usize {
            let path = ["/nerd/event", "/nerd/feedback"][i % 2];
            let forwarded = format!("192.0.2.{}, 10.0.0.{}, {real}", (i % 250) + 1, i);
            assert_eq!(
                routes.post(&forwarded, path).await.0,
                StatusCode::NO_CONTENT,
                "request {i} from {forwarded}"
            );
        }
        // Excess requests with fresh spoofed leading values, multiple header lines, trailing commas, or non-UTF-8
        // leading garbage are still blocked on both paths.
        for (i, path) in ["/nerd/event", "/nerd/feedback"].into_iter().enumerate() {
            let forwarded = format!("198.51.100.{}, 172.16.0.{}, {real}", i + 10, i + 20);
            assert_eq!(
                routes.post(&forwarded, path).await,
                (StatusCode::TOO_MANY_REQUESTS, vec![]),
                "{forwarded} {path}"
            );
        }
        assert_eq!(
            routes
                .send_forwarded(
                    &[b"198.51.100.55", b"203.0.113.9, "],
                    Some("10.0.0.1:5000"),
                    Method::POST,
                    "/nerd/event",
                    EVENT
                )
                .await,
            (StatusCode::TOO_MANY_REQUESTS, vec![])
        );
        assert_eq!(
            routes
                .send_forwarded(
                    &[b"\xff\xfe, 203.0.113.9"],
                    Some("10.0.0.1:5000"),
                    Method::POST,
                    "/nerd/event",
                    EVENT
                )
                .await,
            (StatusCode::TOO_MANY_REQUESTS, vec![])
        );
        // IPv6 canonicalization: unshortened leading-zero forms share the same bucket as the canonical address.
        for i in 0..BURST {
            let forwarded = format!("192.0.2.{i}, 2001:0db8:0000:0000::0001");
            assert_eq!(
                routes.post(&forwarded, "/nerd/event").await.0,
                StatusCode::NO_CONTENT
            );
        }
        assert_eq!(
            routes
                .post("198.51.100.88, 2001:db8::1", "/nerd/event")
                .await,
            (StatusCode::TOO_MANY_REQUESTS, vec![])
        );
        // A different real trailing address still gets its own share.
        assert_eq!(
            routes
                .post("198.51.100.88, 198.51.100.2", "/nerd/event")
                .await,
            (StatusCode::NO_CONTENT, vec![LINE.to_string()])
        );
    }

    #[tokio::test]
    async fn trusted_proxy_hops_select_client_from_right_or_fall_back_to_socket() {
        // Two trusted proxy hops: "<spoof>, <real_client>, <outer_proxy>".
        let two_hops = Clocked::with_hops(2);
        for i in 0..BURST as usize {
            let forwarded = format!("192.0.2.{}, 203.0.113.10, 10.0.0.{}", i + 1, i % 3);
            assert_eq!(
                two_hops
                    .send(
                        Some(&forwarded),
                        Some("10.0.0.9:4000"),
                        Method::POST,
                        "/nerd/event",
                        EVENT
                    )
                    .await
                    .0,
                StatusCode::NO_CONTENT
            );
        }
        assert_eq!(
            two_hops
                .send(
                    Some("198.51.100.1, 203.0.113.10, 10.0.0.99"),
                    Some("10.0.0.9:4000"),
                    Method::POST,
                    "/nerd/event",
                    EVENT
                )
                .await,
            (StatusCode::TOO_MANY_REQUESTS, vec![])
        );
        // Too few hops or a non-IP token in the trusted tail falls back to the socket address rather than
        // trusting an unverified header.
        for _ in 0..BURST {
            assert_eq!(
                two_hops
                    .send(
                        Some("203.0.113.10, not-an-ip"),
                        Some("192.0.2.50:4001"),
                        Method::POST,
                        "/nerd/event",
                        EVENT
                    )
                    .await
                    .0,
                StatusCode::NO_CONTENT
            );
        }
        assert_eq!(
            two_hops
                .send(
                    Some("198.51.100.5"),
                    Some("192.0.2.50:4002"),
                    Method::POST,
                    "/nerd/event",
                    EVENT
                )
                .await,
            (StatusCode::TOO_MANY_REQUESTS, vec![])
        );

        // Zero trusted hops: ignore X-Forwarded-For completely and key on the socket address.
        let direct = Clocked::with_hops(0);
        for i in 0..BURST {
            let spoofed = format!("198.51.100.{i}");
            assert_eq!(
                direct
                    .send(
                        Some(&spoofed),
                        Some("192.0.2.77:5000"),
                        Method::POST,
                        "/nerd/event",
                        EVENT
                    )
                    .await
                    .0,
                StatusCode::NO_CONTENT
            );
        }
        assert_eq!(
            direct
                .send(
                    Some("203.0.113.200"),
                    Some("192.0.2.77:5001"),
                    Method::POST,
                    "/nerd/event",
                    EVENT
                )
                .await,
            (StatusCode::TOO_MANY_REQUESTS, vec![])
        );
    }

    #[tokio::test]
    async fn probe_one_ipv6_subscriber_is_one_client() {
        let routes = Clocked::new();
        let mut answered = 0;
        for i in 0..1000u32 {
            let from = format!("2001:db8:1:2::{i:x}");
            answered += routes.let_in(&from, 1).await;
        }
        assert!(
            answered <= BURST as usize,
            "{answered} of 1000 posts in one instant from one /64 were let in, the burst is {BURST}"
        );
    }

    #[tokio::test]
    async fn an_ipv6_client_is_its_64() {
        let routes = Clocked::new();
        // Any address of one /64, forwarded or as the socket, in any spelling, draws on the one share.
        let one = [
            "2001:db8:1:2::1",
            "2001:db8:1:2:ffff:ffff:ffff:ffff",
            "2001:0DB8:0001:0002:abcd::9",
        ];
        for i in 0..BURST as usize {
            assert_eq!(routes.let_in(one[i % one.len()], 1).await, 1, "post {i}");
        }
        assert_eq!(routes.let_in("2001:db8:1:2:1234::", 1).await, 0);
        assert_eq!(
            routes
                .send(
                    None,
                    Some("[2001:db8:1:2::77]:443"),
                    Method::POST,
                    "/nerd/event",
                    EVENT
                )
                .await,
            (StatusCode::TOO_MANY_REQUESTS, vec![])
        );
        // Another /64, even its neighbour, which shares the first 63 bits, has a share of its own.
        assert_eq!(routes.let_in("2001:db8:1:3::1", BURST as usize).await, 30);
        assert_eq!(routes.let_in("2001:db8:1:3::2", 1).await, 0);
        assert_eq!(routes.let_in("2001:db8:2:2::1", 1).await, 1);
        assert_eq!(
            routes
                .send(
                    None,
                    Some("[2001:db8:9:9::1]:443"),
                    Method::POST,
                    "/nerd/event",
                    EVENT
                )
                .await,
            (StatusCode::NO_CONTENT, vec![LINE.to_string()])
        );

        // An IPv4-mapped address stays IPv4: each its own, as its IPv4 address, not the /64 ::ffff:0:0 they share.
        assert_eq!(routes.let_in("::ffff:192.0.2.1", BURST as usize).await, 30);
        assert_eq!(routes.let_in("192.0.2.1", 1).await, 0);
        assert_eq!(routes.let_in("::ffff:192.0.2.2", 1).await, 1);
        assert_eq!(
            routes
                .send(
                    None,
                    Some("[::ffff:192.0.2.1]:443"),
                    Method::POST,
                    "/nerd/event",
                    EVENT
                )
                .await,
            (StatusCode::TOO_MANY_REQUESTS, vec![])
        );
        assert_eq!(
            routes
                .send(
                    None,
                    Some("192.0.2.3:443"),
                    Method::POST,
                    "/nerd/event",
                    EVENT
                )
                .await,
            (StatusCode::NO_CONTENT, vec![LINE.to_string()])
        );
    }

    #[test]
    fn a_client_is_keyed_by_its_address_or_its_64() {
        let key = |ip: &str| keyed(ip.parse().unwrap());
        assert_eq!(key("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2::/64");
        assert_eq!(key("2001:db8::1"), "2001:db8::/64");
        assert_eq!(key("::1"), "::/64");
        assert_eq!(key("::ffff:203.0.113.7"), "203.0.113.7");
        assert_eq!(key("203.0.113.7"), "203.0.113.7");
    }

    #[test]
    fn trusted_hops_config_parses_count_with_default() {
        assert_eq!(trusted_hops_from(None), 1);
        assert_eq!(trusted_hops_from(Some("")), 1);
        assert_eq!(trusted_hops_from(Some("  ")), 1);
        assert_eq!(trusted_hops_from(Some("0")), 0);
        assert_eq!(trusted_hops_from(Some(" 2 ")), 2);
        assert_eq!(trusted_hops_from(Some("invalid")), 1);
        assert_eq!(trusted_hops_from(Some("-1")), 1);
    }

    #[tokio::test]
    async fn a_client_not_forwarded_is_its_socket_address() {
        let routes = Clocked::new();
        let post = |socket| routes.send(None, socket, Method::POST, "/nerd/event", EVENT);
        for _ in 0..BURST {
            assert_eq!(post(Some("192.0.2.9:5000")).await.0, StatusCode::NO_CONTENT);
        }
        // Another connection from the same address is the same client; another address is another.
        assert_eq!(
            post(Some("192.0.2.9:5001")).await,
            (StatusCode::TOO_MANY_REQUESTS, vec![])
        );
        assert_eq!(
            post(Some("[2001:db8::1]:5000")).await,
            (StatusCode::NO_CONTENT, vec![LINE.to_string()])
        );
        // An empty X-Forwarded-For says no one: the socket is the client.
        assert_eq!(
            routes
                .send(
                    Some(" "),
                    Some("192.0.2.9:5002"),
                    Method::POST,
                    "/nerd/event",
                    EVENT
                )
                .await,
            (StatusCode::TOO_MANY_REQUESTS, vec![])
        );
        // Where neither is known, every such request is the one client.
        for _ in 0..BURST {
            assert_eq!(post(None).await.0, StatusCode::NO_CONTENT);
        }
        assert_eq!(post(None).await, (StatusCode::TOO_MANY_REQUESTS, vec![]));
    }

    #[test]
    fn a_client_whose_share_is_whole_again_is_forgotten() {
        let now = Arc::new(Mutex::new(Instant::now()));
        let at = now.clone();
        let limit = Limit::new(Arc::new(move || *at.lock().unwrap()));
        let wait = |seconds| *now.lock().unwrap() += Duration::from_secs(seconds);
        for client in 0..1000 {
            assert!(limit.allows(&format!("198.51.100.{client}")));
        }
        assert!(limit.allows("anna"));
        wait(40);
        assert!(limit.allows("ben"));
        assert_eq!(limit.buckets.lock().unwrap().by_client.len(), 1002);
        // A minute on, those last heard from more than half a minute ago are full again, and forgotten.
        wait(20);
        assert!(limit.allows("ben"));
        assert_eq!(limit.buckets.lock().unwrap().by_client.len(), 1);
        // One refused is not forgotten while its share fills.
        for _ in 0..BURST {
            limit.allows("anna");
        }
        assert!(!limit.allows("anna"));
        wait(60);
        for _ in 0..BURST - 1 {
            assert!(limit.allows("anna"));
        }
    }

    /// An answer read whole: its status, its headers, each as it is written, and the lines printed for it.
    type Whole = (StatusCode, Vec<String>, Vec<String>);

    /// What fresh routes answer to a post to `path` with these headers, read whole.
    async fn whole(path: &str, headers: &[(&str, &str)], body: &str) -> Whole {
        let printed = Arc::new(Mutex::new(Vec::new()));
        let to = printed.clone();
        let app: Router = routes_to(
            Arc::new(move |line: &str| to.lock().unwrap().push(line.to_string())),
            Arc::new(Instant::now),
            TRUSTED_HOPS,
        );
        whole_of(&app, &printed, path, headers, body).await
    }

    /// The same, of routes the test keeps.
    async fn whole_of(
        app: &Router,
        printed: &Mutex<Vec<String>>,
        path: &str,
        headers: &[(&str, &str)],
        body: &str,
    ) -> Whole {
        let before = printed.lock().unwrap().len();
        let mut request = Request::builder().method(Method::POST).uri(path);
        for &(name, value) in headers {
            request = request.header(name, value);
        }
        let request = request.body(Body::from(body.to_string())).unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        let headers = response
            .headers()
            .iter()
            .map(|(name, value)| format!("{name}: {}", value.to_str().unwrap()))
            .collect();
        let printed = printed.lock().unwrap()[before..].to_vec();
        (response.status(), headers, printed)
    }

    const VISIT: &str = "0123456789abcdef";
    const KEPT: &str = "00112233445566778899aabbccddeeff";

    /// The one header an answer with no body has, which axum gives it.
    const EMPTY: &str = "content-length: 0";

    /// An answer 204 that sets no cookie, its headers whole.
    fn quiet(lines: &[&str]) -> Whole {
        let lines = lines.iter().map(|line| line.to_string()).collect();
        (StatusCode::NO_CONTENT, vec![EMPTY.to_string()], lines)
    }

    /// The ID of the one `Set-Cookie` an answer has, its header held whole to `s-id` of crux#759.
    fn given(headers: &[String], secure: &str) -> String {
        let [set, EMPTY] = &headers.iter().map(String::as_str).collect::<Vec<_>>()[..] else {
            panic!("the cookie's header and no other: {headers:?}")
        };
        let id = set
            .strip_prefix("set-cookie: nerd_browser=")
            .and_then(|rest| rest.split(';').next())
            .unwrap_or_else(|| panic!("no cookie: {set}"));
        assert_eq!(id.len(), 32, "{set}");
        assert!(
            id.bytes().all(|b| b"0123456789abcdef".contains(&b)),
            "{set}"
        );
        assert_eq!(
            *set,
            format!(
                "set-cookie: nerd_browser={id}; Max-Age=31536000; Path=/nerd/event; HttpOnly; SameSite=Strict{secure}"
            )
        );
        id.to_string()
    }

    #[tokio::test]
    async fn a_visit_is_on_each_line_of_its_post() {
        let body = r#"[{"name":"song.made","kind":"drums","n":4,"ms":18.5},{"name":"Anna.opened"},{"name":"take.kept"}]"#;
        let cookie = format!("nerd_browser={KEPT}");
        for headers in [vec![], vec![("cookie", cookie.as_str())]] {
            // Only `browser=1` asks for a browser's ID.
            for query in [
                "visit=0123456789abcdef",
                "a=b&visit=0123456789abcdef&",
                "visit=0123456789abcdef&browser",
                "visit=0123456789abcdef&browser=",
                "visit=0123456789abcdef&browser=0",
                "visit=0123456789abcdef&browser=true",
            ] {
                assert_eq!(
                    whole(&format!("/nerd/event?{query}"), &headers, body).await,
                    quiet(&[
                        r#"{"nerd":"event","name":"song.made","kind":"drums","n":4,"ms":18.5,"visit":"0123456789abcdef"}"#,
                        r#"{"nerd":"event","name":"take.kept","visit":"0123456789abcdef"}"#,
                    ]),
                    "{query}"
                );
            }
        }
    }

    #[tokio::test]
    async fn a_visit_not_of_its_shape_is_left_out_and_asks_for_no_browser() {
        let cookie = format!("nerd_browser={KEPT}");
        for visit in [
            "",
            "visit",
            "visit=",
            "visit=0123456789abcde",
            "visit=0123456789abcdef0",
            "visit=0123456789ABCDEF",
            "visit=0123456789abcdeg",
            "visit=0123456789abcde%66",
            "visit=%220123456789abcd",
            "Visit=0123456789abcdef",
            "visits=0123456789abcdef",
        ] {
            for query in [
                visit.to_string(),
                format!("{visit}&browser=1"),
                format!("browser=1&{visit}"),
            ] {
                for headers in [vec![], vec![("cookie", cookie.as_str())]] {
                    assert_eq!(
                        whole(&format!("/nerd/event?{query}"), &headers, EVENT).await,
                        quiet(&[LINE]),
                        "{query}"
                    );
                }
            }
        }
    }

    #[tokio::test]
    async fn a_browser_with_no_id_is_given_one_and_keeps_it() {
        let printed = Arc::new(Mutex::new(Vec::new()));
        let to = printed.clone();
        let app: Router = routes_to(
            Arc::new(move |line: &str| to.lock().unwrap().push(line.to_string())),
            Arc::new(Instant::now),
            TRUSTED_HOPS,
        );
        let ask = format!("/nerd/event?visit={VISIT}&browser=1");
        let list = r#"[{"name":"song.made","n":4},{"name":"take.kept","ms":7}]"#;
        let (status, headers, lines) = whole_of(&app, &printed, &ask, &[], list).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        let id = given(&headers, "");
        // One post's events all have the one ID, the one it is given.
        let with = |id: &str| {
            [
                format!(
                    r#"{{"nerd":"event","name":"song.made","n":4,"visit":"{VISIT}","browser":"{id}"}}"#
                ),
                format!(
                    r#"{{"nerd":"event","name":"take.kept","ms":7,"visit":"{VISIT}","browser":"{id}"}}"#
                ),
            ]
        };
        assert_eq!(lines, with(&id));
        // From then on it is that one, on another visit too, and the cookie is never set again.
        let cookie = format!("nerd_browser={id}");
        for _ in 0..3 {
            assert_eq!(
                whole_of(&app, &printed, &ask, &[("cookie", &cookie)], list).await,
                (
                    StatusCode::NO_CONTENT,
                    vec![EMPTY.to_string()],
                    with(&id).to_vec()
                )
            );
        }
        let next = "/nerd/event?browser=1&visit=fedcba9876543210";
        assert_eq!(
            whole_of(&app, &printed, next, &[("cookie", &cookie)], EVENT).await,
            quiet(&[&format!(
                r#"{{"nerd":"event","name":"song.made","visit":"fedcba9876543210","browser":"{id}"}}"#
            )])
        );
        // Another browser gets another, as two posts do that both arrive before either is answered.
        let (_, headers, lines) = whole_of(&app, &printed, &ask, &[], list).await;
        let other = given(&headers, "");
        assert_ne!(other, id);
        assert_eq!(lines, with(&other));
    }

    #[tokio::test]
    async fn a_browsers_id_is_read_from_its_cookie_where_it_is_of_its_shape() {
        let ask = format!("/nerd/event?visit={VISIT}&browser=1");
        let line = |id: &str| {
            format!(r#"{{"nerd":"event","name":"song.made","visit":"{VISIT}","browser":"{id}"}}"#)
        };
        for cookies in [
            vec![format!("nerd_browser={KEPT}")],
            vec![format!("theme=dark; nerd_browser={KEPT}; __session=a=b")],
            // Over HTTP/2 a browser may send each cookie in a header of its own.
            vec!["theme=dark".to_string(), format!("nerd_browser={KEPT}")],
            vec![format!("nerd_browser=no; nerd_browser={KEPT}")],
        ] {
            let headers: Vec<_> = cookies.iter().map(|c| ("cookie", c.as_str())).collect();
            assert_eq!(
                whole(&ask, &headers, EVENT).await,
                quiet(&[&line(KEPT)]),
                "{cookies:?}"
            );
        }
        for cookie in [
            "nerd_browser=".to_string(),
            "nerd_browser".to_string(),
            format!("nerd_browser={}", &KEPT[1..]),
            format!("nerd_browser={KEPT}0"),
            format!("nerd_browser={}", KEPT.to_uppercase()),
            format!("nerd_browser={}g", &KEPT[1..]),
            format!(r#"nerd_browser="{}""#, &KEPT[2..]),
            format!("Nerd_Browser={KEPT}"),
            format!("nerd_browsers={KEPT}"),
            format!("my_nerd_browser={KEPT}"),
        ] {
            let (status, headers, lines) = whole(&ask, &[("cookie", &cookie)], EVENT).await;
            assert_eq!(status, StatusCode::NO_CONTENT, "{cookie}");
            let id = given(&headers, "");
            assert_ne!(id, KEPT, "{cookie}");
            assert_eq!(lines, [line(&id)], "{cookie}");
        }
    }

    #[tokio::test]
    async fn the_cookie_is_secure_where_the_request_came_by_https() {
        let ask = format!("/nerd/event?visit={VISIT}&browser=1");
        for (proto, secure) in [
            (None, ""),
            (Some("http"), ""),
            (Some(""), ""),
            (Some("http, https"), ""),
            (Some("https"), "; Secure"),
            (Some("HTTPS"), "; Secure"),
            (Some("https, http"), "; Secure"),
        ] {
            let headers: Vec<_> = proto
                .into_iter()
                .map(|proto| ("x-forwarded-proto", proto))
                .collect();
            let (_, headers, _) = whole(&ask, &headers, EVENT).await;
            given(&headers, secure);
        }
    }

    #[tokio::test]
    async fn a_visit_or_a_browser_in_a_body_is_never_printed() {
        let own = format!(
            r#"{{"name":"song.made","visit":"ffffffffffffffff","browser":"{}"}}"#,
            "f".repeat(32)
        );
        let cookie = format!("nerd_browser={KEPT}");
        let headers = [("cookie", cookie.as_str())];
        for body in [own.clone(), format!("[{own}]")] {
            for path in [
                "/nerd/event",
                "/nerd/event?visit=no&browser=1",
                "/nerd/event?browser=1",
            ] {
                assert_eq!(
                    whole(path, &headers, &body).await,
                    quiet(&[LINE]),
                    "{path} {body}"
                );
            }
            assert_eq!(
                whole(&format!("/nerd/event?visit={VISIT}"), &headers, &body).await,
                quiet(&[r#"{"nerd":"event","name":"song.made","visit":"0123456789abcdef"}"#]),
                "{body}"
            );
            assert_eq!(
                whole(
                    &format!("/nerd/event?visit={VISIT}&browser=1"),
                    &headers,
                    &body
                )
                .await,
                quiet(&[
                    r#"{"nerd":"event","name":"song.made","visit":"0123456789abcdef","browser":"00112233445566778899aabbccddeeff"}"#
                ]),
                "{body}"
            );
        }
    }

    #[tokio::test]
    async fn a_post_not_counted_gets_no_cookie() {
        let ask = format!("/nerd/event?visit={VISIT}&browser=1");
        // A body refused.
        let long = format!("[{}]", vec![EVENT; EVENTS + 1].join(","));
        for body in ["", "not json", r#"["song.made"]"#, &long] {
            assert_eq!(
                whole(&ask, &[], body).await,
                (StatusCode::BAD_REQUEST, vec![EMPTY.to_string()], vec![]),
                "{body}"
            );
        }
        let (status, headers, lines) = whole(&ask, &[], &sized(LIMIT + 1)).await;
        assert_eq!((status, lines), (StatusCode::PAYLOAD_TOO_LARGE, vec![]));
        assert!(
            !headers.iter().any(|h| h.starts_with("set-cookie")),
            "{headers:?}"
        );
        // A browser a probe drives.
        for agent in HEADLESS {
            assert_eq!(
                whole(&ask, &[("user-agent", agent)], LOAD).await,
                quiet(&[]),
                "{agent}"
            );
        }
        // A client over its rate.
        let routes = Clocked::new();
        for i in 0..=BURST {
            let (status, headers, lines) =
                whole_of(&routes.app, &routes.printed, &ask, &[], EVENT).await;
            if i < BURST {
                given(&headers, "");
                assert_eq!((status, lines.len()), (StatusCode::NO_CONTENT, 1));
            } else {
                assert_eq!(
                    (status, headers, lines),
                    (
                        StatusCode::TOO_MANY_REQUESTS,
                        vec![EMPTY.to_string()],
                        vec![]
                    )
                );
            }
        }
        // Feedback, which is a person's words and never counted by browser.
        assert_eq!(
            whole(
                &format!("/nerd/feedback?visit={VISIT}&browser=1"),
                &[],
                r#"{"words":"Slow.","visit":"0123456789abcdef"}"#
            )
            .await,
            quiet(&[r#"{"nerd":"feedback","words":"Slow."}"#])
        );
    }

    /// What a post that asks for nothing is answered and prints, as it was before crux#760, byte for byte, whatever
    /// cookie it brings: this test passes on the code before it too.
    #[tokio::test]
    async fn a_post_that_does_not_ask_is_as_it_was() {
        let six = r#"[{"name":"load.ttfb","kind":"post.phone","ms":80},{"name":"load.fcp","kind":"post.phone","ms":640},{"name":"load.lcp","kind":"post.phone","ms":1830},{"name":"load.cls","kind":"post.phone","n":42},{"name":"load.inp","kind":"post.phone","ms":24},{"name":"load.ready","kind":"post.phone","ms":900}]"#;
        let six_lines = [
            r#"{"nerd":"event","name":"load.ttfb","kind":"post.phone","ms":80}"#,
            r#"{"nerd":"event","name":"load.fcp","kind":"post.phone","ms":640}"#,
            r#"{"nerd":"event","name":"load.lcp","kind":"post.phone","ms":1830}"#,
            r#"{"nerd":"event","name":"load.cls","kind":"post.phone","n":42}"#,
            r#"{"nerd":"event","name":"load.inp","kind":"post.phone","ms":24}"#,
            r#"{"nerd":"event","name":"load.ready","kind":"post.phone","ms":900}"#,
        ];
        let cookie = format!("theme=dark; nerd_browser={KEPT}");
        for extra in [
            vec![],
            vec![("cookie", cookie.as_str())],
            vec![
                ("cookie", "nerd_browser=no"),
                ("x-forwarded-proto", "https"),
            ],
        ] {
            for (body, lines) in [
                (six, &six_lines[..]),
                (KEYS[0], &[r#"{"nerd":"event","name":"prompt.seen"}"#]),
                (
                    KEYS[1],
                    &[r#"{"nerd":"event","name":"tunnel.started","kind":"wing","n":3}"#],
                ),
                (
                    KEYS[2],
                    &[r#"{"nerd":"event","name":"midi.blocked","kind":"no.access","ms":12}"#],
                ),
                // As the fetch of `nerd machine telemetry server` sends one, which says `nerd` itself.
                (
                    r#"{"nerd":"event","name":"take.kept","kind":"drums","ms":18.5}"#,
                    &[r#"{"nerd":"event","name":"take.kept","kind":"drums","ms":18.5}"#],
                ),
                (r#"{"name":"Anna.opened"}"#, &[]),
                ("[]", &[]),
            ] {
                for path in ["/nerd/event", "/nerd/event?", "/nerd/event?v=2"] {
                    for kind in ["application/json", "text/plain;charset=UTF-8"] {
                        let mut headers = vec![("content-type", kind)];
                        headers.extend(&extra);
                        assert_eq!(
                            whole(path, &headers, body).await,
                            quiet(lines),
                            "{path} {headers:?} {body}"
                        );
                    }
                }
            }
            assert_eq!(
                whole("/nerd/event", &extra, "not json").await,
                (StatusCode::BAD_REQUEST, vec![EMPTY.to_string()], vec![])
            );
        }
    }

    #[tokio::test]
    async fn only_a_post_is_answered() {
        for path in ["/nerd/event", "/nerd/feedback"] {
            assert_eq!(
                send(Method::GET, path, Body::empty()).await,
                (StatusCode::METHOD_NOT_ALLOWED, vec![])
            );
        }
        assert_eq!(
            post("/nerd/other", r#"{"name":"song.made"}"#).await,
            (StatusCode::NOT_FOUND, vec![])
        );
    }
}

#[cfg(test)]
mod layer_tests {
    use axum::body::Body;
    use axum::http::Request;
    use axum::Router;
    use tower::ServiceExt;

    use super::product;
    use crate::product_now as now;

    /// The page that the layer goes by for a request to `/api/make` with these headers, which it is given back as a
    /// product.
    async fn page(headers: &[(&str, &str)]) -> Option<String> {
        let app = Router::new()
            .fallback(|| async { now().unwrap_or_default() })
            .layer(product(|path| Some(path.to_string())));
        let mut request = Request::builder().uri("/api/make?song=/dusk/");
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let request = request.body(Body::empty()).unwrap();
        let answer = app.oneshot(request).await.unwrap().into_body();
        let path = axum::body::to_bytes(answer, 4096).await.unwrap();
        let path = String::from_utf8(path.to_vec()).unwrap();
        assert_eq!(
            now(),
            None,
            "a request's product is there once it is answered"
        );
        (!path.is_empty()).then_some(path)
    }

    #[tokio::test]
    async fn a_request_for_a_page_is_of_that_page_and_any_other_of_the_page_it_came_from() {
        let from = ("referer", "https://lab.test/dusk/?tempo=128");
        let host = ("host", "lab.test");
        for dest in ["document", "iframe", "frame"] {
            let headers = [("sec-fetch-dest", dest), from, host];
            assert_eq!(page(&headers).await.as_deref(), Some("/api/make"), "{dest}");
        }
        for dest in ["empty", "script", "image", "audio", "worker", ""] {
            let headers = [("sec-fetch-dest", dest), from, host];
            assert_eq!(page(&headers).await.as_deref(), Some("/dusk/"), "{dest}");
        }
        assert_eq!(page(&[from, host]).await.as_deref(), Some("/dusk/"));
        assert_eq!(page(&[host]).await, None);
        assert_eq!(page(&[]).await, None);
    }

    #[tokio::test]
    async fn another_sites_page_is_none_of_ours() {
        // What Chrome sends of another site's page: the site alone, which reads as a front page.
        let theirs = ("referer", "https://news.test/");
        let ours = ("referer", "https://lab.test/dusk/");
        let host = ("host", "lab.test");
        for site in ["cross-site", "same-site", "none"] {
            for from in [theirs, ours] {
                let headers = [("sec-fetch-site", site), from, host];
                assert_eq!(page(&headers).await, None, "{site} {from:?}");
            }
        }
        assert_eq!(page(&[theirs, host]).await, None);
        // Behind a proxy that asks by a name of its own, the browser's word is enough, or the proxy's.
        let inner = ("host", "lab-abc123.run.app");
        let same = ("sec-fetch-site", "same-origin");
        assert_eq!(page(&[same, ours, inner]).await.as_deref(), Some("/dusk/"));
        assert_eq!(page(&[ours, inner]).await, None);
        let forwarded = ("x-forwarded-host", "front.test, Lab.test");
        let headers = [ours, inner, forwarded];
        assert_eq!(page(&headers).await.as_deref(), Some("/dusk/"));
    }

    #[tokio::test]
    async fn a_referer_that_is_no_page_is_none() {
        for from in [
            "",
            "about:blank",
            "/dusk/",
            "https://lab.test",
            "ftp://lab.test/dusk/",
        ] {
            let headers = [("referer", from), ("sec-fetch-site", "same-origin")];
            assert_eq!(page(&headers).await, None, "{from:?}");
        }
        for (from, path) in [
            ("http://localhost:8080/", "/"),
            ("https://lab.test/jam/#room", "/jam/"),
            ("https://lab.test/?next=/dusk/", "/"),
        ] {
            let headers = [("referer", from), ("sec-fetch-site", "same-origin")];
            assert_eq!(page(&headers).await.as_deref(), Some(path), "{from:?}");
        }
    }
}

#[cfg(test)]
mod sender_tests {
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    use axum::body::Body;
    use axum::http::{HeaderMap, Request, StatusCode};
    use axum::Router;
    use tower::ServiceExt;

    use super::{product, routes_checked, routes_to, sender, sha256_hex, TRUSTED_HOPS};

    const MARK: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const OTHER_MARK: &str = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
    const ADDRESS: &str = "  Alice@Example.COM  ";
    const LOWER_ADDRESS: &str = "alice@example.com";

    fn check_clean(lines: &[String]) {
        for line in lines {
            assert!(!line.contains(ADDRESS), "raw address leaked: {line}");
            assert!(
                !line.contains(LOWER_ADDRESS),
                "lowercase address leaked: {line}"
            );
            assert!(
                !line.contains("Alice@Example.COM"),
                "address leaked: {line}"
            );
            assert!(!line.contains(MARK), "raw mark leaked: {line}");
            assert!(!line.contains(OTHER_MARK), "other raw mark leaked: {line}");
        }
    }

    async fn post_to(
        app: &Router,
        printed: &Mutex<Vec<String>>,
        path: &str,
        headers: &[(&str, &str)],
        body: &str,
    ) -> (StatusCode, Vec<String>) {
        let before = printed.lock().unwrap().len();
        let mut request = Request::builder().method("POST").uri(path);
        for &(name, value) in headers {
            request = request.header(name, value);
        }
        let request = request.body(Body::from(body.to_string())).unwrap();
        let status = app.clone().oneshot(request).await.unwrap().status();
        let lines = printed.lock().unwrap()[before..].to_vec();
        check_clean(&lines);
        (status, lines)
    }

    fn app_with_sender(
        of: impl Fn(&HeaderMap) -> Option<String> + Send + Sync + 'static,
    ) -> (Router, Arc<Mutex<Vec<String>>>) {
        let printed = Arc::new(Mutex::new(Vec::new()));
        let to = printed.clone();
        let app = routes_to(
            Arc::new(move |line: &str| to.lock().unwrap().push(line.to_string())),
            Arc::new(Instant::now),
            TRUSTED_HOPS,
        )
        .layer(sender(of));
        (app, printed)
    }

    #[test]
    fn sha256_hex_matches_known_vector() {
        assert_eq!(
            sha256_hex("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[tokio::test]
    async fn feedback_prints_sender_from_layer_else_cookie_else_none() {
        let mark_hash = sha256_hex(MARK);
        let addr_hash = sha256_hex(LOWER_ADDRESS);
        assert_eq!(mark_hash.len(), 64);
        assert_eq!(addr_hash.len(), 64);
        assert_ne!(mark_hash, addr_hash);

        let (app, printed) = app_with_sender(|headers| {
            headers
                .get("x-test-user")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
        });
        let body = r#"{"words":"Too quiet.","page":"/song","id":"q3VbZx81_mNc"}"#;
        let base = r#"{"nerd":"feedback","words":"Too quiet.","page":"/song","id":"q3VbZx81_mNc""#;
        let cookie = format!("nerd_mark={MARK}");

        // Cookie alone -> hash of the cookie, last on line.
        assert_eq!(
            post_to(
                &app,
                &printed,
                "/nerd/feedback",
                &[("cookie", &cookie)],
                body
            )
            .await,
            (
                StatusCode::NO_CONTENT,
                vec![format!(r#"{base},"sender":"{mark_hash}"}}"#)]
            )
        );
        // Layer address in mixed case with whitespace -> hash of trimmed lowercase address.
        assert_eq!(
            post_to(
                &app,
                &printed,
                "/nerd/feedback",
                &[("x-test-user", ADDRESS)],
                body
            )
            .await,
            (
                StatusCode::NO_CONTENT,
                vec![format!(r#"{base},"sender":"{addr_hash}"}}"#)]
            )
        );
        // Both address and cookie -> address wins.
        assert_eq!(
            post_to(
                &app,
                &printed,
                "/nerd/feedback",
                &[("x-test-user", ADDRESS), ("cookie", &cookie)],
                body
            )
            .await,
            (
                StatusCode::NO_CONTENT,
                vec![format!(r#"{base},"sender":"{addr_hash}"}}"#)]
            )
        );
        // Neither -> no sender field.
        assert_eq!(
            post_to(&app, &printed, "/nerd/feedback", &[], body).await,
            (StatusCode::NO_CONTENT, vec![format!("{base}}}")])
        );
        // Blank address from layer falls back to cookie, or none without cookie.
        assert_eq!(
            post_to(
                &app,
                &printed,
                "/nerd/feedback",
                &[("x-test-user", "   "), ("cookie", &cookie)],
                body
            )
            .await,
            (
                StatusCode::NO_CONTENT,
                vec![format!(r#"{base},"sender":"{mark_hash}"}}"#)]
            )
        );
        assert_eq!(
            post_to(
                &app,
                &printed,
                "/nerd/feedback",
                &[("x-test-user", "   ")],
                body
            )
            .await,
            (StatusCode::NO_CONTENT, vec![format!("{base}}}")])
        );
    }

    #[tokio::test]
    async fn sender_and_nerd_mark_in_body_never_reach_the_line() {
        let mark_hash = sha256_hex(MARK);
        let addr_hash = sha256_hex(LOWER_ADDRESS);
        let (app, printed) = app_with_sender(|headers| {
            headers
                .get("x-test-user")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
        });
        let cookie = format!("nerd_mark={MARK}");
        for body in [
            format!(r#"{{"words":"Slow.","sender":"{OTHER_MARK}"}}"#),
            format!(r#"{{"words":"Slow.","nerd_mark":"{OTHER_MARK}"}}"#),
            format!(r#"{{"words":"Slow.","sender":"{ADDRESS}","nerd_mark":"{MARK}"}}"#),
        ] {
            // Neither header nor cookie -> no sender field.
            assert_eq!(
                post_to(&app, &printed, "/nerd/feedback", &[], &body).await,
                (
                    StatusCode::NO_CONTENT,
                    vec![r#"{"nerd":"feedback","words":"Slow."}"#.to_string()]
                ),
                "{body}"
            );
            // Cookie -> cookie's hash, not body's.
            assert_eq!(
                post_to(
                    &app,
                    &printed,
                    "/nerd/feedback",
                    &[("cookie", &cookie)],
                    &body
                )
                .await,
                (
                    StatusCode::NO_CONTENT,
                    vec![format!(
                        r#"{{"nerd":"feedback","words":"Slow.","sender":"{mark_hash}"}}"#
                    )]
                ),
                "{body}"
            );
            // Layer address -> address's hash, not body's.
            assert_eq!(
                post_to(
                    &app,
                    &printed,
                    "/nerd/feedback",
                    &[("x-test-user", ADDRESS)],
                    &body
                )
                .await,
                (
                    StatusCode::NO_CONTENT,
                    vec![format!(
                        r#"{{"nerd":"feedback","words":"Slow.","sender":"{addr_hash}"}}"#
                    )]
                ),
                "{body}"
            );
        }
    }

    #[tokio::test]
    async fn malformed_nerd_mark_cookie_is_ignored() {
        let printed = Arc::new(Mutex::new(Vec::new()));
        let to = printed.clone();
        let app: Router = routes_to(
            Arc::new(move |line: &str| to.lock().unwrap().push(line.to_string())),
            Arc::new(Instant::now),
            TRUSTED_HOPS,
        );
        let body = r#"{"words":"Slow."}"#;
        let mark_hash = sha256_hex(MARK);
        for bad in [
            "nerd_mark=".to_string(),
            "nerd_mark".to_string(),
            format!("nerd_mark={}", &MARK[1..]),
            format!("nerd_mark={MARK}0"),
            format!("nerd_mark={}", MARK.to_uppercase()),
            format!("nerd_mark={}g", &MARK[1..]),
            format!(r#"nerd_mark="{}""#, &MARK[2..]),
            format!("Nerd_Mark={MARK}"),
            format!("nerd_marks={MARK}"),
            format!("my_nerd_mark={MARK}"),
        ] {
            let (status, lines) =
                post_to(&app, &printed, "/nerd/feedback", &[("cookie", &bad)], body).await;
            assert_eq!(status, StatusCode::NO_CONTENT, "{bad}");
            assert_eq!(lines, [r#"{"nerd":"feedback","words":"Slow."}"#], "{bad}");
        }
        // Valid cookie among other cookies, across split Cookie headers, or after an invalid one.
        for cookies in [
            vec![format!("theme=dark; nerd_mark={MARK}; other=1")],
            vec!["theme=dark".to_string(), format!("nerd_mark={MARK}")],
            vec![format!("nerd_mark=short; nerd_mark={MARK}")],
        ] {
            let headers: Vec<_> = cookies.iter().map(|c| ("cookie", c.as_str())).collect();
            assert_eq!(
                post_to(&app, &printed, "/nerd/feedback", &headers, body).await,
                (
                    StatusCode::NO_CONTENT,
                    vec![format!(
                        r#"{{"nerd":"feedback","words":"Slow.","sender":"{mark_hash}"}}"#
                    )]
                ),
                "{cookies:?}"
            );
        }
    }

    #[tokio::test]
    async fn sender_comes_after_product_and_leaves_event_unchanged() {
        let mark_hash = sha256_hex(MARK);
        let addr_hash = sha256_hex(LOWER_ADDRESS);
        let cookie = format!("nerd_mark={MARK}");
        let note = r#"{"words":"Slow.","id":"q3VbZx81_mNc"}"#;
        let event_body = r#"{"name":"song.made","kind":"drums"}"#;
        let event_line = r#"{"nerd":"event","name":"song.made","kind":"drums","product":"dusk"}"#;

        for sender_outer in [true, false] {
            let printed = Arc::new(Mutex::new(Vec::new()));
            let to = printed.clone();
            let base = routes_to(
                Arc::new(move |line: &str| to.lock().unwrap().push(line.to_string())),
                Arc::new(Instant::now),
                TRUSTED_HOPS,
            );
            let app = if sender_outer {
                base.layer(product(|_| Some("dusk".into())))
                    .layer(sender(|headers| {
                        headers
                            .get("x-test-user")
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string)
                    }))
            } else {
                base.layer(sender(|headers| {
                    headers
                        .get("x-test-user")
                        .and_then(|v| v.to_str().ok())
                        .map(str::to_string)
                }))
                .layer(product(|_| Some("dusk".into())))
            };
            assert_eq!(
                post_to(
                    &app,
                    &printed,
                    "/nerd/feedback",
                    &[
                        ("sec-fetch-site", "same-origin"),
                        ("referer", "https://lab.test/dusk/"),
                        ("x-test-user", ADDRESS),
                        ("cookie", &cookie),
                    ],
                    note
                )
                .await,
                (
                    StatusCode::NO_CONTENT,
                    vec![format!(
                        r#"{{"nerd":"feedback","words":"Slow.","id":"q3VbZx81_mNc","product":"dusk","sender":"{addr_hash}"}}"#
                    )]
                ),
                "sender_outer={sender_outer}"
            );
            assert_eq!(
                post_to(
                    &app,
                    &printed,
                    "/nerd/feedback",
                    &[
                        ("sec-fetch-site", "same-origin"),
                        ("referer", "https://lab.test/dusk/"),
                        ("cookie", &cookie),
                    ],
                    note
                )
                .await,
                (
                    StatusCode::NO_CONTENT,
                    vec![format!(
                        r#"{{"nerd":"feedback","words":"Slow.","id":"q3VbZx81_mNc","product":"dusk","sender":"{mark_hash}"}}"#
                    )]
                ),
                "sender_outer={sender_outer}"
            );
            // `/nerd/event` never gets `sender`, even with the layer and cookie.
            assert_eq!(
                post_to(
                    &app,
                    &printed,
                    "/nerd/event",
                    &[
                        ("sec-fetch-site", "same-origin"),
                        ("referer", "https://lab.test/dusk/"),
                        ("x-test-user", ADDRESS),
                        ("cookie", &cookie),
                    ],
                    event_body
                )
                .await,
                (StatusCode::NO_CONTENT, vec![event_line.to_string()]),
                "sender_outer={sender_outer}"
            );
        }
    }

    #[tokio::test]
    async fn inner_sender_layer_returning_none_clears_outer_sender() {
        let printed = Arc::new(Mutex::new(Vec::new()));
        let to = printed.clone();
        let app: Router = routes_to(
            Arc::new(move |line: &str| to.lock().unwrap().push(line.to_string())),
            Arc::new(Instant::now),
            TRUSTED_HOPS,
        )
        .layer(sender(|_| None))
        .layer(sender(|_| Some(ADDRESS.to_string())));

        assert_eq!(
            post_to(&app, &printed, "/nerd/feedback", &[], r#"{"words":"Hi."}"#).await,
            (
                StatusCode::NO_CONTENT,
                vec![r#"{"nerd":"feedback","words":"Hi."}"#.to_string()]
            )
        );
    }

    #[tokio::test]
    async fn routes_with_check_prints_sender_when_allowed_and_none_when_refused() {
        let addr_hash = sha256_hex(LOWER_ADDRESS);
        let mark_hash = sha256_hex(MARK);
        let cookie = format!("nerd_mark={MARK}");
        let printed = Arc::new(Mutex::new(Vec::new()));
        let to = printed.clone();
        let app: Router = routes_checked(
            Arc::new(move |line: &str| to.lock().unwrap().push(line.to_string())),
            Arc::new(Instant::now),
            TRUSTED_HOPS,
            Arc::new(|_, body| body["words"] == "Keep."),
        )
        .layer(sender(|headers| {
            headers
                .get("x-test-user")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
        }));

        assert_eq!(
            post_to(
                &app,
                &printed,
                "/nerd/feedback",
                &[("x-test-user", ADDRESS)],
                r#"{"words":"Keep."}"#
            )
            .await,
            (
                StatusCode::NO_CONTENT,
                vec![format!(
                    r#"{{"nerd":"feedback","words":"Keep.","sender":"{addr_hash}"}}"#
                )]
            )
        );
        assert_eq!(
            post_to(
                &app,
                &printed,
                "/nerd/feedback",
                &[("cookie", &cookie)],
                r#"{"words":"Drop."}"#
            )
            .await,
            (StatusCode::BAD_REQUEST, vec![])
        );
        assert_eq!(
            post_to(
                &app,
                &printed,
                "/nerd/feedback",
                &[("cookie", &cookie)],
                r#"{"words":"Keep."}"#
            )
            .await,
            (
                StatusCode::NO_CONTENT,
                vec![format!(
                    r#"{{"nerd":"feedback","words":"Keep.","sender":"{mark_hash}"}}"#
                )]
            )
        );
    }
}
