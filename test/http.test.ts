import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { test } from "node:test";
import { trusted } from "../server/http.ts";

const ask = (method: string, url: string, headers: Record<string, string>) => trusted({ method, url, headers: { host: "127.0.0.1:4317", ...headers } } as unknown as IncomingMessage, 4317);
const visit = { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

test("the app's own page may read and change", () => {
  assert.ok(ask("GET", "/api/state", { "sec-fetch-site": "same-origin" }));
  assert.ok(ask("POST", "/api/topics", { origin: "http://127.0.0.1:4317", "x-elenchus": "1" }));
});
test("a link from elsewhere opens the page but reaches no data", () => {
  assert.ok(ask("GET", "/", visit));
  assert.ok(!ask("GET", "/api/state", visit));
  assert.ok(!ask("GET", "/api/topics/1/export", visit));
  assert.ok(!ask("GET", "/", { ...visit, "sec-fetch-dest": "iframe" }));
});
test("other sites can't change anything", () => {
  assert.ok(!ask("POST", "/api/topics", {}));
  assert.ok(!ask("POST", "/api/topics", { origin: "https://example.com", "x-elenchus": "1" }));
  assert.ok(!ask("GET", "/api/state", { host: "example.com:4317" }));
  assert.ok(!ask("GET", "/api/state", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" }));
});
