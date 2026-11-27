import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveConfig } from 'vite';

test('local development and preview proxy preserve the browser host for same-origin API protection', async () => {
  const config = await resolveConfig({}, 'serve');
  for (const proxy of [config.server.proxy, config.preview.proxy]) {
    assert.equal(proxy['/api'].changeOrigin, false);
  }
});
