import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

await test('production JavaScript chunks stay within budget and form an acyclic static import graph', { timeout: 30_000 }, async () => {
  const oversized = [];
  const importsByChunk = new Map();
  const result = await build({
    root: fileURLToPath(new URL('../', import.meta.url)),
    logLevel: 'warn',
    build: { write: false },
    plugins: [{
      name: 'assert-production-chunk-budget',
      generateBundle(_options, bundle) {
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== 'chunk') continue;
          importsByChunk.set(chunk.fileName, chunk.imports);
          if (Buffer.byteLength(chunk.code) > 500_000) {
            oversized.push(chunk.fileName);
          }
        }
      },
    }],
  });
  // Route layouts must be present in entry CSS, not fetched only on navigation.
  const assets = (Array.isArray(result) ? result : [result]).flatMap(output => output.output);
  const html = assets.find(asset => asset.type === 'asset' && asset.fileName === 'index.html');
  assert.ok(html, 'Missing production HTML');
  const cssLinks = new Set([...String(html.source).matchAll(/href="([^"]+\.css)"/g)].map(match => match[1].replace(/^\//, '')));
  const entryCss = assets.filter(asset => asset.type === 'asset' && cssLinks.has(asset.fileName)).map(asset => String(asset.source)).join('\n');
  for (const selector of ['.bs-inner','.bs-steps','.bb-page','.wa-premium-settings','.wa-funnel-page','.wa-owner-access-screen']) {
    assert.ok(entryCss.includes(selector), 'Entry styles missing ' + selector);
  }
  assert.deepEqual(oversized, []);

  // Remove chunks once all of their internal static imports have been removed.
  while (importsByChunk.size > 0) {
    const previousSize = importsByChunk.size;
    for (const [fileName, imports] of importsByChunk) {
      if (imports.every((dependency) => !importsByChunk.has(dependency))) {
        importsByChunk.delete(fileName);
      }
    }
    assert.ok(importsByChunk.size < previousSize,
      `Static chunk import cycle among: ${[...importsByChunk.keys()].join(', ')}`);
  }
});
