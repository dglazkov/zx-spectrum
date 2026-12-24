// What the page counts of its use, and nerd's feedback card. The counting is crux's part usage (crux/usage/GUIDE.md): its
// script is in each page's head before this runs (crates/app, and vite.config.ts for the dev server), with usage.json,
// the list of what is counted. It sends each to the server's /nerd/event, and tells the card, so that the last few go
// with what the person sends. The page's part is to know when a thing happened, and to call `window.nerdUsage?.hit`.
//
// Events are counted, never of anyone: no title, no file name, no number of an entry, only the kinds the page names.
//
//   home.opened     the Spectrum's page was opened, how.opened the build log's: the script's own, with no call
//   game.loaded     a game is in the machine (kind: shelf, search, link, file, snapshot; ms: fetching it)
//   game.failed     a game asked for did not get there (kind: fetch, refused)
//   game.started    its play has begun (kind: button, the Start button got there; hand, the person started it;
//                   ms: from loaded)
//   game.played     how long it was played (ms), as the person goes on to another game or leaves the page: the page's own
//                   timing (app.ts), as the script's would be of the whole visit
//   slot.saved      the machine kept in a save slot (kind: quick, slot)
//   slot.restored   a save slot put back (kind: quick, slot)
//   rewind.used     back to a moment kept for rewinding
//   machine.stopped the machine stopped (the module trapped, a frame threw)

declare global {
  interface Window {
    nerdFeedback?: { open(): void; close(): void; shortcut(keys: string): void };
    nerdUsage?: { hit(name: string, more?: { kind?: string; n?: number; ms?: number }): void };
  }
}

/** nerd's feedback card, from the page's own entries (Settings, the Keys sheet, F7). */
export function openFeedback(): void {
  window.nerdFeedback?.open();
}

/** The key that opens it: one the Spectrum's keyboard has not got, and the page uses for nothing else. */
export const FEEDBACK_KEY = 'F7';
