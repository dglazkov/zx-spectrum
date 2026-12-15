// Each way a part ends. Whatever a part leaves in `document.title` the suite's check finds.
import { serve } from "../../serve.mjs";

const open = { "access-control-allow-origin": "*" };
export default {
  serve,
  limit: 20,
  open: (page, base) => page.goto(base),
  start: (page) => page.title(),
  neutral: async (page, title) => ((await page.title()) === title ? [] : [`the title is ${await page.title()}`]),
  neutralName: "the stand-in",
  recordings: [
    { url: "https://api.example/first", body: "the first", headers: open },
    { url: "https://api.example/*", body: "any other", headers: open },
    { url: /elsewhere\.example\/file/, path: "../../fixtures/recording.txt", headers: open },
    { url: "https://elsewhere.example/made/*", headers: open, answer: (request) => ({ body: `made for ${request.url().split("/").pop()}`, headers: open }) },
  ],
};
