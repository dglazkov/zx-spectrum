import { serve } from "../../serve.mjs";

export default {
  serve,
  opening: 2,
  waiting: 0.5,
  start: (page) => (page.url().endsWith("#hangs") ? page.waitForSelector("#never") : null),
};
