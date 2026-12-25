// Only imported by isolated tests. Production always uses api.github.com.
const originalFetch = globalThis.fetch;
const base = new URL(process.env.POS_TEST_GITHUB_URL);
if (base.hostname !== "127.0.0.1" || base.protocol !== "http:") throw new Error("Tests require a loopback mock");
globalThis.fetch = (input, init) => {
  const url = new URL(input);
  if (url.origin !== "https://api.github.com") throw new Error("Unexpected network access in backup test");
  return originalFetch(new URL(url.pathname + url.search, base), init);
};
