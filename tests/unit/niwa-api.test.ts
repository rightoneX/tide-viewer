import assert from 'node:assert/strict';
import test from 'node:test';

import {
  RATE_LIMIT_FALLBACK_MS,
  REQUEST_TIMEOUT_MS,
  TideApiError,
  buildForecastUrl,
  buildNiwaUrl,
  classifyHttpStatus,
  describeTideError,
  fetchTideForecast,
  formatNiwaTime,
  parseApiTime,
  parseRetryAfter,
  parseTideResponse,
  supportedDatums,
} from '../../src/niwa-api';
import { NIWA_ENDPOINT } from '../../src/types';
import {
  NOW,
  TEST_API_KEY,
  aucklandWindow,
  fixturePayload,
  makeValidConfig,
} from './helpers';

interface CapturedCall {
  url: string;
  init: RequestInit;
}

function jsonResponse(payload: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function captureFetch(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>
): { calls: CapturedCall[]; fetchImpl: typeof fetch } {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    return handler(url, requestInit);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

test('formatNiwaTime emits whole-second UTC ISO timestamps', () => {
  assert.equal(formatNiwaTime(Date.UTC(2026, 11, 27, 11, 0, 0, 456)), '2026-12-27T11:00:00Z');
  assert.equal(formatNiwaTime(Date.UTC(2026, 0, 1, 0, 0, 0)), '2026-01-01T00:00:00Z');
});

test('buildNiwaUrl contains only documented parameters and no credentials', () => {
  const window = aucklandWindow();
  const defaultUrl = new URL(buildNiwaUrl(-36.8485, 174.7635, window));
  assert.equal(defaultUrl.origin + defaultUrl.pathname, NIWA_ENDPOINT);
  assert.deepEqual(
    [...defaultUrl.searchParams.keys()],
    ['lat', 'long', 'startDate', 'numberOfDays', 'datum']
  );
  assert.equal(defaultUrl.searchParams.get('lat'), '-36.8485');
  assert.equal(defaultUrl.searchParams.get('long'), '174.7635');
  assert.equal(defaultUrl.searchParams.get('startDate'), '2026-12-28');
  assert.equal(defaultUrl.searchParams.get('numberOfDays'), '3');
  assert.equal(defaultUrl.searchParams.get('datum'), 'LAT');
  assert.equal(defaultUrl.searchParams.has('lng'), false);
  assert.equal(defaultUrl.href.includes(TEST_API_KEY), false);

  const mslDatum = new URL(
    buildNiwaUrl(-36.8485, 174.7635, '2026-12-28', 3, 'MSL')
  );
  assert.equal(mslDatum.searchParams.get('datum'), 'MSL');
  assert.equal(mslDatum.searchParams.get('startDate'), '2026-12-28');
  assert.equal(mslDatum.searchParams.get('numberOfDays'), '3');
});

test('buildForecastUrl switches to the proxy and preserves its own query', () => {
  const window = aucklandWindow();
  const direct = makeValidConfig();
  const directUrl = buildForecastUrl(direct, window);
  assert.ok(directUrl.startsWith(`${NIWA_ENDPOINT}?`));
  assert.equal(directUrl.includes(TEST_API_KEY), false);

  const proxy = makeValidConfig({
    api_key: undefined,
    proxy_url: 'https://tides.example.com/niwa?region=nz&lat=old',
  });
  const proxyUrl = new URL(buildForecastUrl(proxy, window));
  assert.equal(proxyUrl.origin + proxyUrl.pathname, 'https://tides.example.com/niwa');
  assert.equal(proxyUrl.searchParams.get('region'), 'nz');
  assert.equal(proxyUrl.searchParams.get('lat'), '-36.8485');
  assert.equal(proxyUrl.searchParams.get('long'), '174.7635');
  assert.equal(proxyUrl.searchParams.get('startDate'), '2026-12-28');
  assert.equal(proxyUrl.searchParams.get('numberOfDays'), '3');
  assert.equal(proxyUrl.searchParams.get('datum'), 'LAT');
  assert.equal(buildForecastUrl(proxy, window).includes(TEST_API_KEY), false);
});

test('parseRetryAfter supports delta seconds, HTTP dates and clamps extremes', () => {
  const now = Date.UTC(2026, 11, 28, 12, 0, 0);
  assert.equal(parseRetryAfter('120', now), 120_000);
  assert.equal(parseRetryAfter(' 0 ', now), 1_000);
  assert.equal(parseRetryAfter('0.5', now), 1_000);
  assert.equal(parseRetryAfter('999999999', now), 24 * 60 * 60 * 1000);
  assert.equal(
    parseRetryAfter(new Date(now + 45_000).toUTCString(), now),
    45_000
  );
  assert.equal(parseRetryAfter(new Date(now - 45_000).toUTCString(), now), 1_000);
  assert.equal(parseRetryAfter(null, now), undefined);
  assert.equal(parseRetryAfter('', now), undefined);
  assert.equal(parseRetryAfter('later', now), undefined);
  assert.equal(parseRetryAfter('abc', now), undefined);
});

test('parseApiTime accepts NIWA timestamps and normalizes offsets', () => {
  const utc = Date.UTC(2026, 11, 27, 16, 21, 0);
  assert.equal(parseApiTime('2026-12-27T16:21:00+00:00'), utc);
  assert.equal(parseApiTime('2026-12-27T16:21:00Z'), utc);
  assert.equal(parseApiTime('2026-12-28T05:21:00+13:00'), utc);
  assert.equal(parseApiTime('2026-12-27 16:21:00'), utc); // naive is UTC
  assert.equal(parseApiTime('2026-12-27T16:21:00'), utc);
  assert.equal(parseApiTime('2026-12-27T16:21:00.000Z'), utc);
  assert.equal(parseApiTime(utc / 1000), utc); // epoch seconds
  assert.equal(parseApiTime(String(utc / 1000)), utc);
  assert.equal(parseApiTime(utc), utc); // epoch milliseconds
  assert.equal(parseApiTime('not a date'), null);
  assert.equal(parseApiTime(''), null);
  assert.equal(parseApiTime(null), null);
  assert.equal(parseApiTime(undefined), null);
  assert.equal(parseApiTime({}), null);
  assert.equal(parseApiTime(Number.NaN), null);
  assert.equal(parseApiTime(Number.POSITIVE_INFINITY), null);
});

test('parseTideResponse validates, sorts, deduplicates and infers high/low types', () => {
  const parsed = parseTideResponse({
    metadata: {
      latitude: -36.148,
      longitude: 174.032,
      height: 'LAT = 2.228m below MSL',
      datum: 'LAT',
      start: '2026-12-29T11:00:00.000Z',
      days: 7,
      interval: 0,
    },
    values: [
      { time: '2026-12-28T10:49:00+00:00', value: -1.61 },
      { time: '2026-12-27T16:21:00+00:00', value: -1.56 },
      { time: '2026-12-27T16:21:00Z', value: -9 }, // duplicate timestamp
      { time: '2026-12-28T04:38:00Z', value: ' 1.38 ' }, // numeric string
      { time: 'bad', value: 1 },
      { time: '2026-12-28T05:00:00Z', value: 'NaN' },
      { time: '2026-12-28T06:00:00Z', height: 1.2 },
      null,
      'nope',
    ],
  });

  assert.equal(parsed.skipped, 5);
  assert.equal(parsed.events.length, 3);
  assert.deepEqual(parsed.events, [
    { time: Date.UTC(2026, 11, 27, 16, 21), height: -1.56, type: 'low' },
    { time: Date.UTC(2026, 11, 28, 4, 38), height: 1.38, type: 'high' },
    { time: Date.UTC(2026, 11, 28, 10, 49), height: -1.61, type: 'low' },
  ]);
  assert.deepEqual(parsed.meta, {
    latitude: -36.148,
    longitude: 174.032,
    height: 'LAT = 2.228m below MSL',
    datum: 'LAT',
    start: '2026-12-29T11:00:00.000Z',
    days: 7,
    interval: 0,
  });

  const fixture = parseTideResponse(fixturePayload());
  assert.equal(fixture.events.length, 14);
  assert.equal(fixture.skipped, 0);
  assert.equal(fixture.events[0].time, Date.UTC(2026, 11, 27, 3, 49));
  assert.equal(fixture.events[0].type, 'low');
  assert.equal(fixture.events[1].type, 'high');
  assert.equal(fixture.events[fixture.events.length - 1].time, Date.UTC(2026, 11, 30, 12, 4));
  // Sorted chronologically even if the payload was not.
  for (let i = 1; i < fixture.events.length; i += 1) {
    assert.ok(fixture.events[i].time >= fixture.events[i - 1].time);
  }
});

test('parseTideResponse classifies empty and malformed payloads', () => {
  const expectKind = (payload: unknown, kind: string) => {
    assert.throws(
      () => parseTideResponse(payload),
      (error: unknown) =>
        error instanceof TideApiError && error.kind === kind && error instanceof Error,
      `expected ${kind}`
    );
  };
  expectKind({ values: [] }, 'empty');
  expectKind({ values: {}, metadata: {} }, 'malformed');
  expectKind({ values: 'nope' }, 'malformed');
  expectKind({}, 'malformed');
  expectKind(null, 'malformed');
  expectKind([], 'malformed');
  expectKind({ values: [null, { time: 'bad' }] }, 'malformed');

  // Missing metadata is fine.
  const minimal = parseTideResponse({
    values: [{ time: '2026-12-28T00:00:00Z', value: 0.5 }],
  });
  assert.deepEqual(minimal.meta, {});
  assert.equal(minimal.events.length, 1);
  assert.equal(minimal.events[0].type, 'high');
});

test('classifyHttpStatus maps NIWA failures to safe categories', () => {
  const now = Date.UTC(2026, 11, 28, 12, 0, 0);
  assert.equal(classifyHttpStatus(401, null, now).kind, 'auth');
  assert.equal(classifyHttpStatus(403, null, now).kind, 'auth');

  const quota = classifyHttpStatus(402, '999', now);
  assert.equal(quota.kind, 'quota');
  assert.equal(quota.status, 402);
  // Quota resets at the next 00:00 UTC, plus a five second grace period.
  assert.equal(quota.retryAfterMs, 12 * 60 * 60 * 1000 + 5000);

  const limited = classifyHttpStatus(429, '120', now);
  assert.equal(limited.kind, 'rate_limit');
  assert.equal(limited.retryAfterMs, 120_000);
  assert.equal(classifyHttpStatus(429, null, now).retryAfterMs, RATE_LIMIT_FALLBACK_MS);
  assert.equal(classifyHttpStatus(408, null, now).kind, 'network');

  assert.equal(classifyHttpStatus(500, null, now).kind, 'server');
  assert.equal(classifyHttpStatus(503, null, now).kind, 'server');
  assert.equal(classifyHttpStatus(400, null, now).kind, 'bad_request');
  assert.equal(classifyHttpStatus(404, null, now).kind, 'bad_request');
  assert.equal(classifyHttpStatus(422, null, now).kind, 'bad_request');
});

test('fetchTideForecast sends the key only in the x-apikey header in direct mode', async () => {
  const window = aucklandWindow();
  const config = makeValidConfig();
  const { calls, fetchImpl } = captureFetch(() => jsonResponse(fixturePayload()));

  const result = await fetchTideForecast(config, window, {
    fetchImpl,
    now: NOW,
    timeoutMs: 1000,
  });

  assert.equal(result.events.length, 14);
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  const parsedUrl = new URL(url);
  assert.equal(parsedUrl.origin + parsedUrl.pathname, NIWA_ENDPOINT);
  assert.equal(parsedUrl.searchParams.get('lat'), '-36.8485');
  assert.equal(parsedUrl.searchParams.get('long'), '174.7635');
  assert.equal(parsedUrl.searchParams.get('startDate'), '2026-12-28');
  assert.equal(parsedUrl.searchParams.get('numberOfDays'), '3');
  assert.equal(parsedUrl.searchParams.get('datum'), 'LAT');
  assert.equal(parsedUrl.searchParams.has('lng'), false);
  assert.equal(parsedUrl.searchParams.has('interval'), false);
  assert.equal(url.includes(TEST_API_KEY), false);
  assert.equal(init.method, 'GET');
  assert.equal(init.credentials, 'omit');
  assert.equal(init.cache, 'no-store');
  assert.ok(init.signal instanceof AbortSignal);
  const headers = new Headers(init.headers);
  assert.equal(headers.get('x-apikey'), TEST_API_KEY);
  assert.equal(headers.get('accept'), 'application/json');
  assert.equal(headers.has('authorization'), false);
});

test('fetchTideForecast proxy mode sends no API-key headers and no key', async () => {
  const window = aucklandWindow();
  const config = makeValidConfig({
    proxy_url: 'https://tides.example.com/niwa',
    // Even a leftover key in config must never leave the browser in proxy mode.
    api_key: 'leftover-browser-secret',
  });
  const { calls, fetchImpl } = captureFetch(() => jsonResponse(fixturePayload()));

  await fetchTideForecast(config, window, { fetchImpl, now: NOW, timeoutMs: 1000 });

  const { url, init } = calls[0];
  assert.ok(url.startsWith('https://tides.example.com/niwa?'));
  assert.equal(new URL(url).searchParams.get('lat'), '-36.8485');
  assert.equal(new URL(url).searchParams.get('long'), '174.7635');
  const headers = new Headers(init.headers);
  assert.equal(headers.has('x-apikey'), false);
  assert.equal(headers.has('authorization'), false);
  assert.equal(headers.get('accept'), 'application/json');
  assert.equal(JSON.stringify(init).includes('leftover-browser-secret'), false);
  assert.equal(url.includes('leftover-browser-secret'), false);
});

test('fetchTideForecast passes a non-default datum parameter', async () => {
  const window = aucklandWindow();
  const config = makeValidConfig({ datum: 'MSL' });
  const { calls, fetchImpl } = captureFetch(() => jsonResponse(fixturePayload()));
  await fetchTideForecast(config, window, { fetchImpl, now: NOW, timeoutMs: 1000 });
  assert.equal(new URL(calls[0].url).searchParams.get('datum'), 'MSL');
});

test('HTTP failures never expose response bodies or credentials', async () => {
  const window = aucklandWindow();
  const config = makeValidConfig();
  const secretBody = `quota exceeded for ${TEST_API_KEY} <script>alert(1)</script>`;

  const cases: Array<[number, string, Record<string, string>?]> = [
    [401, 'auth'],
    [403, 'auth'],
    [402, 'quota'],
    [429, 'rate_limit'],
    [408, 'network'],
    [500, 'server'],
    [503, 'server'],
    [400, 'bad_request'],
    [404, 'bad_request'],
  ];

  for (const [status, kind] of cases) {
    const { fetchImpl } = captureFetch(
      () => new Response(secretBody, { status, headers: { 'content-type': 'text/plain' } })
    );
    await assert.rejects(
      fetchTideForecast(config, window, { fetchImpl, now: NOW, timeoutMs: 1000 }),
      (error: unknown) => {
        assert.ok(error instanceof TideApiError);
        assert.equal(error.kind, kind);
        assert.equal(error.status, status);
        assert.equal(error.message.includes(TEST_API_KEY), false);
        assert.equal(error.message.includes('quota exceeded'), false);
        assert.equal(error.message.includes('<script>'), false);

        const ui = describeTideError(error, NOW);
        assert.equal(ui.kind, kind);
        assert.equal(ui.retryable, true);
        assert.ok(ui.title.length > 0);
        assert.ok(ui.message.length > 0);
        assert.equal(ui.message.includes(TEST_API_KEY), false);
        assert.equal(ui.message.includes(secretBody), false);
        return true;
      }
    );
  }

  // 429 honors Retry-After; without it falls back to five minutes.
  const withHeader = captureFetch(
    () => new Response('slow down', { status: 429, headers: { 'retry-after': '90' } })
  );
  await assert.rejects(
    fetchTideForecast(config, window, {
      fetchImpl: withHeader.fetchImpl,
      now: NOW,
      timeoutMs: 1000,
    }),
    (error: unknown) => {
      assert.ok(error instanceof TideApiError);
      assert.equal(error.retryAfterMs, 90_000);
      assert.equal(describeTideError(error, NOW).retryAfterMs, 90_000);
      return true;
    }
  );

  const withoutHeader = captureFetch(() => new Response('slow down', { status: 429 }));
  await assert.rejects(
    fetchTideForecast(config, window, {
      fetchImpl: withoutHeader.fetchImpl,
      now: NOW,
      timeoutMs: 1000,
    }),
    (error: unknown) => {
      assert.ok(error instanceof TideApiError);
      assert.equal(error.retryAfterMs, RATE_LIMIT_FALLBACK_MS);
      return true;
    }
  );
});

test('quota errors carry the retry delay until the next UTC midnight', async () => {
  const now = Date.UTC(2026, 11, 28, 23, 59, 30); // 30 s before UTC midnight
  const window = aucklandWindow(now);
  const config = makeValidConfig();
  const { fetchImpl } = captureFetch(() => new Response('quota', { status: 402 }));

  await assert.rejects(
    fetchTideForecast(config, window, { fetchImpl, now, timeoutMs: 1000 }),
    (error: unknown) => {
      assert.ok(error instanceof TideApiError);
      assert.equal(error.kind, 'quota');
      assert.equal(error.retryAfterMs, 35_000);
      const ui = describeTideError(error, now);
      assert.equal(ui.kind, 'quota');
      assert.equal(ui.retryAfterMs, 35_000);
      assert.match(ui.message, /00:00 UTC/);
      return true;
    }
  );
});

test('network errors and invalid JSON are classified safely', async () => {
  const window = aucklandWindow();
  const config = makeValidConfig();

  const networkFetch = (async () => {
    throw new TypeError(`fetch failed with ${TEST_API_KEY}`);
  }) as typeof fetch;
  await assert.rejects(
    fetchTideForecast(config, window, { fetchImpl: networkFetch, now: NOW, timeoutMs: 1000 }),
    (error: unknown) => {
      assert.ok(error instanceof TideApiError);
      assert.equal(error.kind, 'network');
      assert.match(error.message, /could not be reached/);
      assert.equal(error.message.includes(TEST_API_KEY), false);
      return true;
    }
  );

  const invalidJson = captureFetch(() => new Response('<html>gateway</html>', { status: 200 }));
  await assert.rejects(
    fetchTideForecast(config, window, { fetchImpl: invalidJson.fetchImpl, now: NOW, timeoutMs: 1000 }),
    (error: unknown) => {
      assert.ok(error instanceof TideApiError);
      assert.equal(error.kind, 'malformed');
      assert.match(error.message, /not valid JSON/);
      return true;
    }
  );

  const empty = captureFetch(() => jsonResponse({ values: [] }));
  await assert.rejects(
    fetchTideForecast(config, window, { fetchImpl: empty.fetchImpl, now: NOW, timeoutMs: 1000 }),
    (error: unknown) => {
      assert.ok(error instanceof TideApiError);
      assert.equal(error.kind, 'empty');
      return true;
    }
  );

  const unexpected = captureFetch(() => jsonResponse({ values: [{ nope: true }] }));
  await assert.rejects(
    fetchTideForecast(config, window, { fetchImpl: unexpected.fetchImpl, now: NOW, timeoutMs: 1000 }),
    (error: unknown) => {
      assert.ok(error instanceof TideApiError);
      assert.equal(error.kind, 'malformed');
      return true;
    }
  );
});

test('requests time out and external aborts are reported distinctly', async () => {
  const window = aucklandWindow();
  const config = makeValidConfig();

  const hangingFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    assert.ok(init?.signal);
    const signal = init.signal;
    return await new Promise<Response>((_resolve, reject) => {
      const fail = () => reject(new DOMException('The operation was aborted', 'AbortError'));
      if (signal.aborted) {
        fail();
        return;
      }
      signal.addEventListener('abort', fail);
    });
  }) as typeof fetch;

  const started = Date.now();
  await assert.rejects(
    fetchTideForecast(config, window, { fetchImpl: hangingFetch, now: NOW, timeoutMs: 25 }),
    (error: unknown) => {
      assert.ok(error instanceof TideApiError);
      assert.equal(error.kind, 'network');
      assert.match(error.message, /did not respond in time/);
      return true;
    }
  );
  assert.ok(Date.now() - started < 2000);

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 15);
  await assert.rejects(
    fetchTideForecast(config, window, {
      fetchImpl: hangingFetch,
      now: NOW,
      timeoutMs: 5000,
      signal: controller.signal,
    }),
    (error: unknown) => {
      assert.ok(error instanceof TideApiError);
      assert.equal(error.kind, 'aborted');
      return true;
    }
  );

  // A signal that is already aborted surfaces as `aborted` immediately.
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    fetchTideForecast(config, window, {
      fetchImpl: hangingFetch,
      now: NOW,
      timeoutMs: 5000,
      signal: preAborted.signal,
    }),
    (error: unknown) => error instanceof TideApiError && error.kind === 'aborted'
  );

  assert.equal(REQUEST_TIMEOUT_MS, 20_000);
});

test('fetchTideForecast refuses incomplete configuration before calling fetch', async () => {
  const window = aucklandWindow();
  const invalid = {
    ...makeValidConfig(),
    latitude: null,
    issues: [{ field: 'latitude' as const, message: 'latitude is required.' }],
  };
  let called = false;
  const fetchImpl = (async () => {
    called = true;
    return jsonResponse(fixturePayload());
  }) as typeof fetch;
  await assert.rejects(
    fetchTideForecast(invalid, window, { fetchImpl, now: NOW, timeoutMs: 1000 }),
    (error: unknown) => error instanceof TideApiError && error.kind === 'bad_request'
  );
  assert.equal(called, false);
});

test('describeTideError returns static copy for every kind and hides unknown errors', () => {
  const kinds = [
    'auth',
    'quota',
    'rate_limit',
    'bad_request',
    'server',
    'network',
    'malformed',
    'empty',
    'aborted',
  ] as const;
  for (const kind of kinds) {
    const ui = describeTideError(new TideApiError(kind, `raw ${TEST_API_KEY}`), NOW);
    assert.equal(ui.kind, kind);
    assert.ok(ui.title.length > 0);
    assert.ok(ui.message.length > 0);
    assert.equal(ui.retryable, true);
    assert.equal(ui.title.includes(TEST_API_KEY), false);
    assert.equal(ui.message.includes(TEST_API_KEY), false);
  }

  const empty = new TideApiError('empty', 'raw empty payload');
  assert.match(describeTideError(empty, NOW).message, /this 2-day period/);
  assert.match(describeTideError(empty, NOW, 1).message, /this 1-day period/);
  assert.match(describeTideError(empty, NOW, 7).message, /this 7-day period/);
  assert.match(describeTideError(empty, NOW, 0).message, /this 2-day period/);

  const unknown = describeTideError(new Error(`boom ${TEST_API_KEY}`), NOW);
  assert.equal(unknown.kind, 'network');
  assert.match(unknown.title, /Could not load/);
  assert.equal(unknown.message.includes(TEST_API_KEY), false);
  assert.deepEqual(supportedDatums(), ['LAT', 'MSL']);
});
