//! The pages usage.test.mts opens in Chrome, served as a product would serve them: by the part `server`, on the port
//! in `PORT`, sending to the part `telemetry`, whose lines it prints on standard output, as nerd would read them. They
//! count what `examples/usage.json` lists.
//!
//! - `/`, which loads the script as a file, [`usage::file`];
//! - `/inline/`, which has it inline, [`usage::script`], under a policy that lets no script run but by [`usage::hash`];
//!   each with a button of its own, and an element whose shadow root holds another and a knob, in a shadow root of its
//!   own.
//!
//! `cargo run -p usage --example usage_page`, and it says where it listens.

use std::sync::Arc;

use axum::extract::Request;
use axum::middleware::{from_fn, Next};
use server::{header, Bytes, File, Site, Table};

const LIST: &str = include_str!("usage.json");

const HTML: &str = "text/html; charset=utf-8";

/// The page's own: a button that stops the click it takes, as a menu's does, and an element made of others, as
/// blazer's are, whose events reach the page as its own.
const BODY: &str = "<h1>Things</h1>
<button class=\"press\" id=\"press\" data-usage-kind=\"plain\">Press</button><x-panel></x-panel>";

const APP_JS: &str = "document.getElementById('press').addEventListener('click', (e) => e.stopPropagation());
const define = (name, html) => customElements.define(name, class extends HTMLElement {
  constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = html; }
});
define('x-knob', \"<input type='range' id='knob' data-usage-kind='wander'>\");
define('x-panel', \"<button class='press' id='inner' data-usage-kind='inner'><b>Press</b></button><x-knob></x-knob>\");
";

fn page(path: &str, script: &str) -> File {
    let page = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" \
         content=\"width=device-width, initial-scale=1\"><link rel=\"icon\" href=\"data:,\">{script}\
         <script src=\"/app.js\" defer></script><title>Things</title></head><body>{BODY}</body></html>"
    );
    File::new(path, HTML, page.into())
}

/// Each visit a client of its own to the part telemetry, which holds one to 60 posts a minute: the test's visits all
/// come from one address, in less time than a person's would.
async fn by_visit(mut request: Request, next: Next) -> axum::response::Response {
    let query = request.uri().query().unwrap_or_default();
    let visit = query
        .strip_prefix("visit=")
        .and_then(|visit| visit.get(..8));
    if let Some(Ok(visit)) = visit.map(|visit| u32::from_str_radix(visit, 16)) {
        let client = std::net::Ipv4Addr::from(visit).to_string();
        request
            .headers_mut()
            .insert("x-forwarded-for", client.parse().unwrap());
    }
    next.run(request).await
}

#[tokio::main]
async fn main() {
    let policy = |script: &str| {
        format!("default-src 'none'; script-src 'self' {script}; connect-src 'self'; img-src data:")
    };
    let hash = format!("'{}'", usage::hash(LIST));
    let files = vec![
        page("/", "<script src=\"/nerd-usage.js\"></script>")
            .with(header::CONTENT_SECURITY_POLICY, policy("")),
        page(
            "/inline/",
            &format!("<script>{}</script>", usage::script(LIST)),
        )
        .with(header::CONTENT_SECURITY_POLICY, policy(&hash)),
        File::new(
            "/app.js",
            usage::CONTENT_TYPE,
            Bytes::from_static(APP_JS.as_bytes()),
        ),
        usage::file(LIST),
    ];
    let not_found = File::new("", "text/plain", Bytes::from_static(b"not here"));
    let site = Arc::new(Site::new(Table::build(files, not_found)));
    let app = server::router(site).merge(telemetry::routes().layer(from_fn(by_visit)));
    if let Err(err) = server::serve(app).await {
        eprintln!("{err}");
        std::process::exit(1);
    }
}
