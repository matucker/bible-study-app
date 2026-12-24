// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../../offline-worker.js', import.meta.url), 'utf8');
const origin = 'https://example.test';
const assets = { '/index.html': 'page', '/assets/main.js': 'script' };

function worker() {
  const handlers = {};
  const cache = { match: vi.fn(), put: vi.fn() };
  const caches = { open: async () => cache, match: vi.fn(), delete: vi.fn() };
  const fetch = vi.fn();
  const self = { location: { origin }, addEventListener: (name, fn) => { handlers[name] = fn; } };
  runInNewContext(source, { self, assets, version: 'new', caches, fetch, URL, AbortController, AbortSignal, setTimeout, clearTimeout });
  function request(path, method = 'GET', mode = 'navigate') {
    let response;
    handlers.fetch({
      request: { url: new URL(path, origin).href, method, mode },
      respondWith(value) { response = value; },
    });
    return response;
  }
  return { handlers, cache, caches, fetch, request };
}

it('ignores private, unknown, third party, API and mutation requests', () => {
  const { request, fetch, caches } = worker();
  for (const path of ['/api/auth/me', '/api/bible/demo', '/api/sword-data/a', '/uploads/file',
    '/notes', '/notes-publish.html', '/settings', '/admin', '/cell/missing', '/missing.js',
    '/scriptoriums', '/index.html', 'https://other.test/cell']) {
    expect(request(path)).toBeUndefined();
    expect(request(path, 'GET', 'cors')).toBeUndefined();
  }
  expect(request('/cell', 'POST')).toBeUndefined();
  expect(request('/assets/main.js?other', 'GET', 'cors')).toBeUndefined();
  expect(caches.match).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('falls back only after transport failure and only to the canonical page', async () => {
  const { request, fetch, caches } = worker();
  for (const status of [401, 403, 404, 500]) {
    fetch.mockResolvedValueOnce({ status });
    expect(await request('/')).toEqual({ status });
  }
  expect(caches.match).not.toHaveBeenCalled();
  fetch.mockRejectedValue(new Error());
  caches.match.mockResolvedValue('shell');
  expect(await request('/cell?ref=example')).toBe('shell');
  expect(caches.match).toHaveBeenCalledWith('/index.html', { cacheName: 'scriptkata-startup-new' });
});

it.each(['text/html', 'redirect', 'quota'])('rejects incomplete installs on %s and preserves the active cache', async fault => {
  const { handlers, cache, caches, fetch } = worker();
  fetch.mockImplementation(async path => ({
    status: 200, type: 'basic', redirected: fault === 'redirect',
    headers: new Headers({ 'Content-Type': path.endsWith('html') || fault === 'text/html' ? 'text/html' : 'text/javascript' }),
  }));
  if (fault === 'quota') cache.put.mockRejectedValue(new Error());
  let install;
  handlers.install({ waitUntil(value) { install = value; } });
  await expect(install).rejects.toThrow();
  expect(fetch).toHaveBeenCalledWith('/index.html', expect.objectContaining({
    credentials: 'omit', redirect: 'error', integrity: 'page',
  }));
  expect(caches.delete.mock.calls).toEqual([['scriptkata-startup-new']]);
});

it('recovers if the entry page stops streaming after successful headers', async () => {
  const { request, fetch, caches } = worker();
  fetch.mockResolvedValue({
    status: 200, headers: new Headers({ 'Content-Type': 'text/html' }),
    clone: () => ({ arrayBuffer: async () => { throw new TypeError(); } }),
  });
  caches.match.mockResolvedValue('shell');
  expect(await request('/cell')).toBe('shell');
});

it('cleans only superseded startup builds on activation', async () => {
  const { handlers, caches } = worker();
  const old = 'scriptkata-startup-' + 'a'.repeat(64);
  caches.keys = async () => [old, 'scriptkata-startup-other', 'unrelated'];
  let activation;
  handlers.activate({ waitUntil(value) { activation = value; } });
  await activation;
  expect(caches.delete.mock.calls).toEqual([[old]]);
});
