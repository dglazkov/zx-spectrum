import { serve } from "../../serve.mjs";

export default { serve, limit: 0.25, open: (page, base) => page.goto(base) };
