# Server

A Rust web server's two shared pieces: one that serves your pages from memory, fast, and one that says who may sign
in.

## Build with it when

- **`server`:** Your project serves pages or files to a browser. This is how each project here does it, whether the
  pages are drawn on the server or built by Vite.
- **`auth`:** Some of your pages or answers are only for people who sign in with Firebase, by address or by domain.

## What it gives, and what of yours it replaces

- **`server`:** Compression (brotli and gzip), tags and "not modified" answers (ETag and 304), parts of a file for video
  (ranges), a year's cache for hashed files, an app's page for its routes, the headers that each answer needs, such as
  COOP and COEP, a line for each request off Cloud Run, and a panic that ends one request and not the server. It
  replaces a Node server, nginx or `serve` in the image, compression and cache middleware, and code that ends slow
  connections. Your own routes stay yours: merge them into its router.
- **`auth`:** Checks a Firebase ID token against Google's keys, lets in the addresses, domains and sign-in providers
  that you name, gives you the token's claims, and keeps a session in a cookie. It replaces a JWT library, your own key
  fetch and cache, and a session table.

## Take it

1. Run `nerd crux add server telemetry widget load`. `server` prints its errors by `telemetry`, and its own tests use
   the other two, which are in the library Product kit. Add `auth` where people sign in.
2. Add each to your Cargo workspace's members and dependencies.
3. Give `Table::build` your files, or `Dir` a built directory. Then `server::router`, your own routes, and
   `server::serve`. `crux/server/src/lib.rs` begins with how the pieces fit, and `crux/server/examples/dir.rs` is a
   whole server for a built directory.
4. For sign-in, the first lines of `crux/auth/src/lib.rs` say what a token must have. The page signs in with Firebase,
   posts the token to a route of yours, and that route calls `Auth::check`.
5. Delete the server that it replaces, and its stage of the image.

## It isn't for

- **A server in another language:** It's a Rust crate on axum.
- **Data:** It keeps nothing. Records and files that people add are the library Store's.
- **Calls that your server makes to Google:** Signing those in is the library Google's. `auth` is for people who come
  in.
- **Sign-in with no Firebase:** `auth` reads Firebase's tokens alone.
