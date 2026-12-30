#!/usr/bin/env node
/**
 * Tests for the example NIWA proxy: the upstream key only travels in the
 * server-to-server x-apikey header and the request/response surface stays
 * restricted to the documented parameters and safe errors.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PROXY = path.join(ROOT, 'proxy', 'niwa-proxy.js');
const KEY = 'niwa-proxy-secret-key-77';
const ALLOWED_ORIGIN = 'https://ha.example.test';
const QUERY = {
  lat: '-36.8485',
  long: '174.7635',
  startDate: '2026-12-28',
  numberOfDays: '3',
};

let upstream;
let upstreamUrl;
let upstreamMode = 'ok';
let upstreamCalls = [];
let proxy;
let proxyUrl;

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address()));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

before(async () => {
  upstream = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    upstreamCalls.push({
      url,
      params: Object.fromEntries(url.searchParams),
      xApiKey: req.headers['x-apikey'],
      authorization: req.headers.authorization,
      accept: req.headers.accept,
    });
    if (upstreamMode === 'quota') {
      res.writeHead(402, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `quota raw body ${KEY}` }));
      return;
    }
    if (upstreamMode === 'limit') {
      res.writeHead(429, {
        'content-type': 'application/json',
        'retry-after': '75',
      });
      res.end(JSON.stringify({ error: 'slow down' }));
      return;
    }
    if (upstreamMode === 'failure') {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(`raw upstream failure ${KEY}`);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        metadata: {
          latitude: -36.8485,
          longitude: 174.7635,
          height: 'LAT = 2.228m below MSL',
          datum: 'LAT',
          start: '2026-12-27T11:00:00.000Z',
          days: 3,
          interval: 0,
        },
        values: [{ time: '2026-12-27T16:21:00Z', value: -1.56 }],
      })
    );
  });
  const upstreamAddress = await listen(upstream);
  upstreamUrl = `http://127.0.0.1:${upstreamAddress.port}/tides/data`;

  proxy = spawn(process.execPath, [PROXY], {
    env: {
      ...process.env,
      PORT: '0',
      HOST: '127.0.0.1',
      NIWA_API_KEY: KEY,
      NIWA_UPSTREAM: upstreamUrl,
      ALLOWED_ORIGIN,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  proxy.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  proxyUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`proxy did not start: ${stderr}`)),
      5000
    );
    proxy.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`proxy exited with ${code}: ${stderr}`));
    });
    proxy.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${match[1]}`);
      }
    });
  });
});

after(async () => {
  if (proxy && proxy.exitCode === null) {
    proxy.kill('SIGTERM');
    await new Promise((resolve) => proxy.once('exit', resolve));
  }
  if (upstream) await close(upstream);
});

test('forwards only documented parameters with the key in a server-side x-apikey header', async () => {
  upstreamMode = 'ok';
  upstreamCalls = [];
  const url = new URL('/niwa', proxyUrl);
  for (const [key, value] of Object.entries({
    ...QUERY,
    datum: 'MSL',
    source: 'niwa',
    interval: '10',
    api_key: 'leaked',
    evil: '1',
  })) {
    url.searchParams.set(key, value);
  }
  const response = await fetch(url, {
    headers: { Origin: ALLOWED_ORIGIN, Accept: 'application/json' },
  });
  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get('access-control-allow-origin'),
    ALLOWED_ORIGIN
  );
  assert.match(response.headers.get('cache-control'), /no-store/);
  const payload = await response.json();
  assert.equal(payload.values.length, 1);

  assert.equal(upstreamCalls.length, 1);
  const call = upstreamCalls[0];
  assert.equal(call.url.pathname, new URL(upstreamUrl).pathname);
  assert.deepEqual(call.params, { ...QUERY, datum: 'MSL' });
  assert.equal(
    call.xApiKey,
    KEY,
    'key travels only in the server-to-server x-apikey header'
  );
  assert.equal(call.authorization, undefined);
  assert.equal(call.accept, 'application/json');
  assert.equal(url.href.includes(KEY), false);
  assert.equal(JSON.stringify(call.params).includes(KEY), false);
});

test('rejects bad input, disallowed origins and wrong methods without contacting upstream', async () => {
  upstreamCalls = [];
  const missing = new URL('/niwa', proxyUrl);
  missing.searchParams.set('lat', '-36.8');
  let response = await fetch(missing);
  assert.equal(response.status, 400);

  const badRange = new URL('/niwa', proxyUrl);
  for (const [key, value] of Object.entries({ ...QUERY, lat: '999' })) {
    badRange.searchParams.set(key, value);
  }
  response = await fetch(badRange);
  assert.equal(response.status, 400);

  const badLong = new URL('/niwa', proxyUrl);
  for (const [key, value] of Object.entries({ ...QUERY, long: '999' })) {
    badLong.searchParams.set(key, value);
  }
  response = await fetch(badLong);
  assert.equal(response.status, 400);

  const badDatum = new URL('/niwa', proxyUrl);
  for (const [key, value] of Object.entries({
    ...QUERY,
    datum: 'bad datum<script>',
  })) {
    badDatum.searchParams.set(key, value);
  }
  response = await fetch(badDatum);
  assert.equal(response.status, 400);

  const badDays = new URL('/niwa', proxyUrl);
  for (const [key, value] of Object.entries({ ...QUERY, numberOfDays: '32' })) {
    badDays.searchParams.set(key, value);
  }
  response = await fetch(badDays);
  assert.equal(response.status, 400);

  const badDate = new URL('/niwa', proxyUrl);
  for (const [key, value] of Object.entries({
    ...QUERY,
    startDate: '2026-02-30',
  })) {
    badDate.searchParams.set(key, value);
  }
  response = await fetch(badDate);
  assert.equal(response.status, 400);

  response = await fetch(`${proxyUrl}/niwa?${new URLSearchParams(QUERY)}`, {
    headers: { Origin: 'https://evil.example.test' },
  });
  assert.equal(response.status, 403);
  assert.equal(response.headers.get('access-control-allow-origin'), null);

  response = await fetch(`${proxyUrl}/niwa?${new URLSearchParams(QUERY)}`, {
    method: 'POST',
  });
  assert.equal(response.status, 405);
  assert.equal(upstreamCalls.length, 0, 'invalid requests never reach NIWA');

  // Same-origin/non-browser requests work without an Origin header.
  response = await fetch(`${proxyUrl}/niwa?${new URLSearchParams(QUERY)}`);
  assert.equal(response.status, 200);
  assert.equal(upstreamCalls.length, 1);
});

test('preflight allows only the configured origin', async () => {
  const allowed = await fetch(proxyUrl, {
    method: 'OPTIONS',
    headers: {
      Origin: ALLOWED_ORIGIN,
      'Access-Control-Request-Method': 'GET',
    },
  });
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  assert.match(allowed.headers.get('access-control-allow-methods'), /GET, OPTIONS/);

  const denied = await fetch(proxyUrl, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://evil.example.test',
      'Access-Control-Request-Method': 'GET',
    },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
});

test('preserves quota/rate-limit signals but hides upstream failures and secrets', async () => {
  const requestUrl = `${proxyUrl}/niwa?${new URLSearchParams(QUERY)}`;

  upstreamMode = 'quota';
  let response = await fetch(requestUrl);
  assert.equal(response.status, 402);
  let text = await response.text();
  assert.equal(text.includes(KEY), false);
  assert.equal(text.includes('raw body'), false);

  upstreamMode = 'limit';
  response = await fetch(requestUrl);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('retry-after'), '75');
  text = await response.text();
  assert.equal(text.includes(KEY), false);

  upstreamMode = 'failure';
  response = await fetch(requestUrl);
  assert.equal(response.status, 502);
  text = await response.text();
  assert.equal(text.includes(KEY), false);
  assert.equal(text.includes('raw upstream failure'), false);
  assert.deepEqual(JSON.parse(text), { error: 'upstream_error' });
});

test('refuses to start without NIWA_API_KEY', async () => {
  const child = spawn(process.execPath, [PROXY], {
    env: {
      ...process.env,
      NIWA_API_KEY: '',
      PORT: '0',
      NIWA_UPSTREAM: upstreamUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const code = await new Promise((resolve) => child.once('exit', resolve));
  assert.notEqual(code, 0);
  assert.match(stderr, /NIWA_API_KEY is required/);
});
