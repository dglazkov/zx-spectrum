import { serve } from "../../serve.mjs";

let browser;
export const chrome = () => browser;

// No Chrome of the harness's: its parts share one the suite starts itself, by launch (crux#776).
export default {
  browser: false,
  serve: async () => {
    const { launch } = await import("../../../launch.ts");
    browser = await launch();
    return serve();
  },
  after: () => browser.close(),
  limit: 0.5,
  opening: 2,
  waiting: 0.4,
};
