# Chrome

Tests of your pages in a real Chrome: one way to start it, and a runner for tests made of many small checks.

## Build with it when

- You test what a page does or how it looks, by opening it.
- Any script of yours starts Chrome: a screenshot, a smoke test after a deploy, a picture for an app's store.

## What it gives, and what of yours it replaces

- **`launch`:** Starts the Chrome that nerd names, with its sandbox on and a fresh profile, and leaves no process
  behind. You get Playwright's `Browser`, so the rest of a script that uses Playwright stays. With
  `{ reader: true }`, the page can't tell it from a person's Chrome. It replaces Puppeteer, the browsers that
  Playwright downloads, a DevTools client of your own, and the list of flags that you copied from another project.
- **`harness.ts`:** Runs suites of checks in one Chrome, four side by side. It runs only the checks that a change
  touches, fails a check on an error in the page's console, and tells a slow machine from a slow page. It also answers
  requests to other servers from recordings (`recordings`), starts Vite (`vite`) and stops the page's clock (`pause`).
  It replaces a test runner of your own, `sleep` in tests, and scripts that choose what to run.
- **`report.mjs`:** For tests that you write with Node's own `node:test`, without the harness: names each one to nerd,
  so that a failure says which.

## Take it

1. Run `nerd crux add chrome`. It has its own `package.json`: begin the test's `run` in `nerd.toml` with
   `sh crux/chrome/ready.sh`, which installs it once.
2. To start Chrome, call `launch()` from `crux/chrome/launch.ts`. The top of that file shows how.
3. For checks of a page, write `tests/run.mjs`, and a folder for each suite. The top of `crux/chrome/harness.ts` shows
   a runner, a suite, a check, and the test's entry in `nerd.toml`. `nerd device browser` says more.
4. Have the test in `nerd.toml` cover `crux/chrome` whole, as the harness fails a suite that covers only some of it.
5. Move one suite at a time, and delete the old runner and its packages with the last.

`nerd project new` gives a new project a runner and a first suite, in `tests/`.

## It isn't for

- **Code with no page:** Test that in its own language, which takes far less time.
- **How fast your pages are:** The part `probe`, of the library Product kit, measures that, and nerd keeps its
  history.
- **One look at a live page:** `nerd device look ADDRESS` does it, with no script to keep.
- **Android:** `nerd device apps` says how an app is tested.
- **Comparing a page with a saved picture of it:** It has no such check. Playwright takes the picture, and your check
  says what to look for.
- **What goes into your image:** Nothing of it ships.
