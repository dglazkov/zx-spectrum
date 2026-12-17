// A suite whose serve takes nothing, as every suite's did before serve was given the choice (crux#620): it runs as before.
export default {
  browser: false,
  serve: () => Promise.resolve({ base: "http://127.0.0.1:9/plain/", close: () => undefined }),
};
