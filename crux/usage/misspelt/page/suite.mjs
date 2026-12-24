export default { serve: async () => ({ base: process.env.USAGE_BASE, close: () => {} }), open: (page, base) => page.goto(base) };
