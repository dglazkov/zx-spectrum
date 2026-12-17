// A suite whose serve says what the harness chose for it (crux#620), as a suite that builds per group reads it.
export default {
  browser: false,
  async serve(chosen) {
    console.log(`serve was given ${JSON.stringify(chosen)}`);
    return { base: "http://127.0.0.1:9/", close: () => undefined };
  },
};
