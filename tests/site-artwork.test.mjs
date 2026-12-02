import test from "node:test";
import assert from "node:assert/strict";
import { createArtworkLoader, oembedUrl } from "../site/lib/artwork.js";

const ID_A = "0qAxtxztAqS2P3FHM8c842";
const ID_B = "53TN5LWqa6xUWHOXA7f40h";

test("oembedUrl encodes the track URL", () => {
  assert.equal(
    oembedUrl(ID_A),
    `https://open.spotify.com/oembed?url=https%3A%2F%2Fopen.spotify.com%2Ftrack%2F${ID_A}`
  );
});

test("load returns thumbnail_url and caches per track id", async () => {
  const calls = [];
  const loader = createArtworkLoader({
    fetch: async (url) => {
      calls.push(url);
      return { ok: true, json: async () => ({ thumbnail_url: "https://i.scdn.co/image/a" }) };
    }
  });
  const [first, second] = await Promise.all([loader.load(ID_A), loader.load(ID_A)]);
  assert.equal(first, "https://i.scdn.co/image/a");
  assert.equal(second, first);
  assert.equal(await loader.load(ID_A), first);
  assert.equal(calls.length, 1);
});

test("load ignores invalid ids, failures and non-https thumbnails", async () => {
  const replies = [
    { ok: false, json: async () => ({}) },
    { ok: true, json: async () => ({ thumbnail_url: "http://insecure" }) }
  ];
  let calls = 0;
  const loader = createArtworkLoader({
    fetch: async () => {
      calls += 1;
      return replies.shift();
    }
  });
  assert.equal(await loader.load("nope"), "");
  assert.equal(calls, 0);
  assert.equal(await loader.load(ID_A), "");
  assert.equal(await loader.load(ID_B), "");
  const throwing = createArtworkLoader({ fetch: async () => { throw new Error("offline"); } });
  assert.equal(await throwing.load(ID_A), "");
});

test("no more than `concurrency` requests run at once", async () => {
  let active = 0;
  let peak = 0;
  const loader = createArtworkLoader({
    concurrency: 2,
    fetch: async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return { ok: true, json: async () => ({ thumbnail_url: "https://i.scdn.co/x" }) };
    }
  });
  const ids = Array.from({ length: 7 }, (_, i) => `${"A".repeat(21)}${i}`);
  const results = await Promise.all(ids.map((id) => loader.load(id)));
  assert.equal(peak, 2);
  assert.ok(results.every((url) => url === "https://i.scdn.co/x"));
  assert.equal(loader.pending, 0);
});
