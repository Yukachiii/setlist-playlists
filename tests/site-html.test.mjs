import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../site/app.js", import.meta.url), "utf8");

test("every #id that app.js looks up exists in index.html", () => {
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));
  const used = new Set([...app.matchAll(/\$\("#([A-Za-z0-9_-]+)/g)].map((match) => match[1]));
  const missing = [...used].filter((id) => !ids.has(id));
  assert.deepEqual(missing, []);
});

test("index.html keeps the Worker meta, external links and relative asset paths", () => {
  assert.match(html, /<meta name="setlist-playlist-api" content="https:\/\/setlist-playlists-api\.ew-project\.workers\.dev"/);
  assert.match(html, /href="https:\/\/marshmallow-qa\.com\/abwyzu4ah3yhb24/);
  assert.match(html, /href="https:\/\/x\.com\/Cocona_Kona"/);
  assert.match(html, /<script type="module" src="\.\/app\.js"><\/script>/);
  assert.match(html, /href="\.\/style\.css"/);
  assert.match(app, /"\.\/data\/catalog\.json"/);
  assert.doesNotMatch(app, /localStorage|sessionStorage/);
});
