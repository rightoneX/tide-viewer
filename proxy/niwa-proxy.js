#!/usr/bin/env node
/**
 * Minimal NIWA Tide API proxy example for View Tide.
 *
 * The browser calls this server with the NIWA query parameters (lat, long,
 * startDate, numberOfDays and optional datum). This server validates them, adds
 * the API key from the NIWA_API_KEY environment variable in the x-apikey
 * header, forwards the request and relays only the JSON response. The key
 * never reaches the browser, URLs or logs.
 *
 * Environment:
 *   NIWA_API_KEY       required NIWA API key
 *   PORT               listen port (default 8787)
 *   HOST               listen address (default 127.0.0.1)
 *   ALLOWED_ORIGIN     HA origin for cross-origin use, e.g. https://ha.example.com
 *                      (leave empty when the proxy is served same-origin with HA)
 *   NIWA_UPSTREAM      optional upstream URL override (testing/self-hosted gateway)
 *
 * This is a starting point. Before exposing it publicly, add authentication or
 * network restrictions, rate limiting and monitoring appropriate for your setup.
 *
 * Requires Node.js 20 or newer (global fetch). Usage:
 *   NIWA_API_KEY=... ALLOWED_ORIGIN=https://ha.example.com node proxy/niwa-proxy.js
 */

import http from 'node:http';

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST || '127.0.0.1';
const API_KEY = (process.env.NIWA_API_KEY ?? '').trim();
const ALLOWED_ORIGIN = (process.env.ALLOWED_ORIGIN ?? '').trim().replace(/\/+$/, '');
const UPSTREAM_URL =
  process.env.NIWA_UPSTREAM || 'https://api.niwa.co.nz/tides/data';
const UPSTREAM_TIMEOUT_MS = 18_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const REQUIRED_PARAMS = ['lat', 'long', 'startDate', 'numberOfDays'];

if (!API_KEY) {
  console.error('NIWA_API_KEY is required (set it in the environment, not in code).');
  process.exit(1);
}
let upstreamUrl;
try {
  upstreamUrl = new URL(UPSTREAM_URL);
  if (upstreamUrl.protocol !== 'https:' && upstreamUrl.protocol !== 'http:') {
    throw new Error('unsupported protocol');
  }
} catch {
  console.error('NIWA_UPSTREAM must be a valid http(s) URL.');
  process.exit(1);
}
if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
  console.error('PORT must be an integer between 0 and 65535.');
  process.exit(1);
}

function requestOrigin(req) {
  return typeof req.headers.origin === 'string' ? req.headers.origin : '';
}

function corsHeadersFor(req) {
  const origin = requestOrigin(req);
  if (!origin) return null; // same-origin or non-browser request
  if (!ALLOWED_ORIGIN || origin !== ALLOWED_ORIGIN) return false;
  return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
}

function jsonResponse(req, res, status, payload, extraHeaders = {}) {
  const cors = corsHeadersFor(req);
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...(cors && typeof cors === 'object' ? cors : {}),
    ...extraHeaders,
  };
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

function readQuery(reqUrl) {
  let incoming;
  try {
    incoming = new URL(reqUrl ?? '/', 'http://view-tide.invalid');
  } catch {
    return null;
  }
  const values = {};
  for (const key of REQUIRED_PARAMS) {
    const raw = incoming.searchParams.get(key);
    if (typeof raw !== 'string' || raw.trim() === '') return null;
    values[key] = raw.trim();
  }
  const lat = Number(values.lat);
  const long = Number(values.long);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) return null;
  if (!Number.isFinite(long) || long < -180 || long > 180) return null;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.startDate)) return null;
  const parsedStart = Date.parse(`${values.startDate}T00:00:00Z`);
  if (!Number.isFinite(parsedStart)) return null;
  if (new Date(parsedStart).toISOString().slice(0, 10) !== values.startDate) return null;

  if (!/^\d{1,2}$/.test(values.numberOfDays)) return null;
  const days = Number(values.numberOfDays);
  if (!Number.isInteger(days) || days < 1 || days > 31) return null;
  values.numberOfDays = String(days);

  // Only the documented optional datum is forwarded; every other query key
  // from the browser is ignored so this proxy cannot be used as an open relay.
  const datum = incoming.searchParams.get('datum');
  if (datum !== null) {
    const normalized = datum.trim().toUpperCase();
    if (normalized !== 'LAT' && normalized !== 'MSL') return null;
    values.datum = normalized;
  }
  return values;
}

const server = http.createServer(async (req, res) => {
  try {
    const method = req.method ?? 'GET';
    const cors = corsHeadersFor(req);
    if (cors === false) {
      jsonResponse(req, res, 403, { error: 'origin_not_allowed' });
      return;
    }
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        ...(cors && typeof cors === 'object' ? cors : {}),
        'access-control-allow-methods': 'GET, OPTIONS',
        'access-control-allow-headers': 'Accept, Content-Type',
        'access-control-max-age': '600',
      });
      res.end();
      return;
    }
    if (method !== 'GET') {
      jsonResponse(req, res, 405, { error: 'method_not_allowed' }, { allow: 'GET, OPTIONS' });
      return;
    }

    const query = readQuery(req.url);
    if (!query) {
      jsonResponse(req, res, 400, { error: 'bad_request' });
      return;
    }

    const target = new URL(upstreamUrl.toString());
    for (const [key, value] of Object.entries(query)) {
      target.searchParams.set(key, value);
    }

    let upstreamResponse;
    try {
      upstreamResponse = await fetch(target, {
        method: 'GET',
        headers: {
          'x-apikey': API_KEY,
          Accept: 'application/json',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch {
      jsonResponse(req, res, 504, { error: 'upstream_unreachable' });
      return;
    }

    // Preserve quota and rate-limit semantics so the card can schedule its
    // automatic retry correctly. Never echo upstream error bodies.
    if (upstreamResponse.status === 402 || upstreamResponse.status === 429) {
      await upstreamResponse.body?.cancel().catch(() => {});
      const extra = {};
      const retryAfter = upstreamResponse.headers.get('retry-after');
      if (retryAfter && /^\d{1,7}$/.test(retryAfter.trim())) {
        extra['Retry-After'] = retryAfter.trim();
      }
      jsonResponse(req, res, upstreamResponse.status, { error: 'upstream_limit' }, extra);
      return;
    }
    if (!upstreamResponse.ok) {
      await upstreamResponse.body?.cancel().catch(() => {});
      jsonResponse(req, res, 502, { error: 'upstream_error' });
      return;
    }

    const text = await upstreamResponse.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
      jsonResponse(req, res, 502, { error: 'upstream_response_too_large' });
      return;
    }
    const effectiveCors = corsHeadersFor(req);
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(effectiveCors && typeof effectiveCors === 'object' ? effectiveCors : {}),
    });
    res.end(text);
  } catch {
    // Never log URLs, query strings, keys or response bodies.
    if (!res.headersSent) {
      jsonResponse(req, res, 500, { error: 'proxy_error' });
    } else {
      res.end();
    }
  }
});

server.requestTimeout = 25_000;
server.headersTimeout = 10_000;

server.listen(PORT, HOST, () => {
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : PORT;
  console.log(`View Tide proxy listening on http://${HOST}:${actualPort}`);
  if (!ALLOWED_ORIGIN) {
    console.log('ALLOWED_ORIGIN is not set: only same-origin/non-browser requests are accepted.');
  }
});
