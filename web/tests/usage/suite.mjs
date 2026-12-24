// What the page counts of what people do on it (usage.json, crux/usage/GUIDE.md), in a reader's Chrome, as the script
// counts nothing in one that automation drives: each part a tab of its own, as only such a tab is hidden as a reader's is.
// The page is served, and the network answered, as for the page test (../page/suite.mjs), but for nerd's paths, which go
// through to the server (crates/app), so that what it answers is its own.

import page from '../page/suite.mjs';
import { recordings } from '../harness.mjs';

export default {
  limit: 30,
  each: true,
  tab: true,
  chrome: { reader: true, args: page.chrome.args },
  recordings: recordings.filter(({ url }) => url !== '**/nerd/*'),
  serve: page.serve,
};
