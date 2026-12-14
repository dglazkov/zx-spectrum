import { serve } from "../../serve.mjs";

// As many side by side as the harness says when none is given: its four. STANDIN_BROWSER=0 skips Chrome for scheduling checks.
export default process.env.STANDIN_BROWSER === "0"
  ? { browser: false, parallel: 4 }
  : { serve, open: (page, base) => page.goto(base) };
