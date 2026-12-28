# Product kit

Everything that a page people open needs beside its own work: a count of what people do, a way to send feedback, how
fast it loads, what broke, and what's new. nerd reads all of it, and shows it for each product.

A product is what people open and call by one name. A project with one page and a project with four take the same kit.

## Build with it when

Your project serves a page to people. Take it on the first day: nerd shows nothing for a page that sends nothing. A
new project from `nerd project new` has all of it already.

## What it gives, and what of yours it replaces

Each part stands alone. Take the ones that you need, and delete what does the same job in your project:

- **`telemetry`:** Your server's events, errors and panics, in the lines that nerd reads, and the addresses that pages
  post to, with a limit on how often each visitor may. Give `routes_with_check` your own check of a post, not a layer,
  which runs before the limit. It replaces an events endpoint, a logging format and a panic hook of your own.
- **`usage`:** Counts what `usage.json` lists: a page opened, a click, a change, something read to its end, time spent,
  or a call from your code. nerd draws the counts, who came back, and funnels. `heard.ts` tests the list. It replaces
  any code in a page that sends events. The code that knows when something happened stays yours, and calls `hit`.
- **`widget`:** The feedback card, with the last steps, errors and settings beside a person's words. It replaces a form,
  a `mailto:` link, or a second copy of `nerd-feedback.js`. You can draw a card of your own and still send with it.
- **`load`:** How long each real load took, sent as the person leaves: Web Vitals (TTFB, FCP, LCP, INP and CLS), and
  when the page was ready. It replaces timing code in a page.
- **`probe`:** The speed test, which nerd runs as you deploy and holds to your baseline: a page's bytes, requests,
  weight on a phone, the server's time to answer, and moments that the page marks. It replaces a script that weighs or
  times pages.
- **`product`:** Reads `products.json`, the list of your products, and says which one a page is of. Take it once your
  project has more than one, or a release log.
- **`releases`:** What's new: a log for each product, checked, served, and shown on its page by a dot and a card.
  `record.ts` films a page as a short clip. It replaces a changelog page.

## Take it

1. Run `nerd crux add telemetry usage widget load probe product releases`, less what you don't need. All but
   `telemetry` and `probe` are served by the part `server`, of the library Server, and `probe` measures in Chrome.
2. Add each Rust part to your workspace: all but `probe`.
3. Follow the guides, in this order:
   - `crux/product/GUIDE.md`: list your products, and attach the rest to them.
   - `crux/usage/GUIDE.md`: choose what to count, and test it.
   - `crux/releases/GUIDE.md`: write a release, and have a robot write the next ones.
   - The first lines of `crux/widget/src/lib.rs`, `crux/load/src/lib.rs` and `crux/telemetry/src/lib.rs`, and
     `crux/probe/speed.ts --help`: set each up.
4. Delete what it replaces, in the same commit. Keep the names of events that you already count, so that their history
   goes on.

## It isn't for

- **A tool that no one opens in a browser:** The part `telemetry` alone serves a server with no pages. A command-line
  tool needs none of it.
- **A person's data:** No count, kind or setting may hold what a person wrote or who they are.
- **Uptime and server load:** nerd reads those from Cloud Run by itself.
