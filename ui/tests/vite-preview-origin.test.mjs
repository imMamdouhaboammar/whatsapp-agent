import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveConfig } from 'vite';
import { fileURLToPath } from 'node:url';

void test('local development and preview proxy preserve the browser host for same-origin API protection', async () => {
  const config = await resolveConfig({root:fileURLToPath(new URL('../',import.meta.url))}, 'serve');
  for (const proxy of [config.server.proxy, config.preview.proxy]) {
    assert.equal(proxy['/api'].changeOrigin, false);
  }
});
