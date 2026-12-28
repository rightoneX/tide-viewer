import assert from 'node:assert/strict';
import test from 'node:test';

import {
  formatConfigIssues,
  REQUIRED_CONFIG_KEYS,
  resolveConfig,
  validateConfigOrThrow,
} from '../../src/config';
import {
  DEFAULT_CHART_HEIGHT,
  DEFAULT_FORECAST_DAYS,
  DEFAULT_SHOW_TIMETABLE,
  DEFAULT_VIEW,
  DEFAULT_REFRESH_INTERVAL_MS,
  MAX_CHART_HEIGHT,
  MAX_FORECAST_DAYS,
  MAX_REFRESH_INTERVAL_MS,
  MIN_CHART_HEIGHT,
  MIN_FORECAST_DAYS,
  type ConfigIssue,
} from '../../src/types';
import {
  AUCKLAND,
  AUCKLAND_HASS,
  AUCKLAND_TZ,
  makeConfig,
  TEST_API_KEY,
} from './helpers';

function fieldIssues(issues: ConfigIssue[], field: string): ConfigIssue[] {
  return issues.filter((issue) => issue.field === field);
}

test('minimal direct configuration resolves defaults', () => {
  const config = makeConfig();
  assert.deepEqual(config.issues, []);
  assert.equal(config.name, 'Auckland');
  assert.equal(config.latitude, AUCKLAND.latitude);
  assert.equal(config.longitude, AUCKLAND.longitude);
  assert.equal(config.apiKey, TEST_API_KEY);
  assert.equal(config.proxyUrl, '');
  assert.equal(config.timezone, AUCKLAND_TZ);
  assert.equal(config.timezoneExplicit, false);
  assert.equal(config.refreshIntervalMs, DEFAULT_REFRESH_INTERVAL_MS);
  assert.equal(config.refreshIntervalMs, 720 * 60_000);
  assert.equal(config.refreshIntervalConfigured, false);
  assert.equal(config.forecastDays, DEFAULT_FORECAST_DAYS);
  assert.equal(config.forecastDays, 2);
  assert.equal(config.view, DEFAULT_VIEW);
  assert.equal(config.view, 'graphical');
  assert.equal(config.chartHeight, DEFAULT_CHART_HEIGHT);
  assert.equal(config.showHeights, false);
  assert.equal(config.showTimes, true);
  assert.equal(config.showTimetable, DEFAULT_SHOW_TIMETABLE);
  assert.equal(config.showTimetable, false);
  assert.equal(config.datum, 'MSL');
  assert.equal(config.type, 'custom:view-tide-card');
});

test('API key is required in direct mode and never appears in fetchKey or messages', () => {
  const missing = resolveConfig({ name: 'Auckland', ...AUCKLAND }, AUCKLAND_HASS);
  const issues = fieldIssues(missing.issues, 'api_key');
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /api_key is required/);

  const config = makeConfig();
  assert.equal(config.fetchKey.includes(TEST_API_KEY), false);
  assert.equal(JSON.stringify(config).includes(TEST_API_KEY), true); // runtime config keeps the key for the header

  const otherKey = makeConfig({ api_key: 'another-secret-key' });
  assert.notEqual(config.fetchKey, otherKey.fetchKey);
  assert.equal(otherKey.fetchKey.includes('another-secret-key'), false);

  const newline = makeConfig({ api_key: 'line-one\nline-two' });
  assert.equal(newline.apiKey, '');
  assert.match(fieldIssues(newline.issues, 'api_key')[0].message, /invalid characters/);
  assert.equal(fieldIssues(newline.issues, 'api_key')[0].message.includes('line-one'), false);

  const numeric = makeConfig({ api_key: 12345 });
  assert.match(fieldIssues(numeric.issues, 'api_key')[0].message, /must be text/);
});

test('whitespace around credentials and strings is trimmed', () => {
  const config = makeConfig({
    name: '  Auckland  ',
    api_key: '  spaced-key  ',
    latitude: ' -36.8485 ',
    longitude: ' 174.7635 ',
  });
  assert.deepEqual(config.issues, []);
  assert.equal(config.name, 'Auckland');
  assert.equal(config.apiKey, 'spaced-key');
  assert.equal(config.latitude, -36.8485);
  assert.equal(config.longitude, 174.7635);
});

test('required fields report readable issues and validateConfigOrThrow aggregates them', () => {
  const config = resolveConfig({}, null);
  const fields = new Set(config.issues.map((issue) => issue.field));
  assert.ok(fields.has('name'));
  assert.ok(fields.has('latitude'));
  assert.ok(fields.has('longitude'));
  assert.ok(fields.has('api_key'));
  assert.equal(config.latitude, null);
  assert.equal(config.longitude, null);

  const nameIssue = fieldIssues(config.issues, 'name')[0];
  assert.equal(nameIssue.message, 'name is required.');
  assert.equal(fieldIssues(config.issues, 'latitude')[0].message, 'latitude is required.');
  assert.equal(fieldIssues(config.issues, 'longitude')[0].message, 'longitude is required.');

  assert.throws(
    () => validateConfigOrThrow({ name: '', latitude: 91, longitude: -181, api_key: 'bad\nkey' }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^View Tide configuration error: /);
      assert.match(error.message, /name is required/);
      assert.match(error.message, /latitude must be a number between -90 and 90/);
      assert.match(error.message, /longitude must be a number between -180 and 180/);
      assert.match(error.message, /api_key contains invalid characters/);
      assert.equal(error.message.includes('bad\nkey'), false);
      return true;
    }
  );
  assert.equal(formatConfigIssues([]), '');
  assert.equal(formatConfigIssues(config.issues), config.issues.map((i) => i.message).join(' '));
});

test('coordinate validation rejects non-numeric, non-finite and out-of-range values', () => {
  for (const [latitude, longitude] of [
    [91, 0],
    [-90.1, 0],
    [0, 181],
    [0, -180.1],
    ['abc', '174'],
    ['', '174'],
    [true, 174],
    [Number.NaN, 174],
    [Infinity, 174],
    [null, 174],
  ] as Array<[unknown, unknown]>) {
    const config = makeConfig({ latitude, longitude });
    assert.ok(config.issues.length > 0, `expected issues for ${String(latitude)}, ${String(longitude)}`);
    assert.equal(config.latitude === null || config.longitude === null, true);
  }

  const edges = makeConfig({ latitude: -90, longitude: 180 });
  assert.deepEqual(edges.issues, []);
  assert.equal(edges.latitude, -90);
  assert.equal(edges.longitude, 180);
});

test('optional numeric settings are normalized, validated and rounded', () => {
  const custom = makeConfig({
    refresh_interval: '15',
    chart_height: '220',
  });
  assert.deepEqual(custom.issues, []);
  assert.equal(custom.refreshIntervalMs, 15 * 60_000);
  assert.equal(custom.refreshIntervalConfigured, true);
  assert.equal(custom.chartHeight, 220);

  const alias = makeConfig({ refresh_interval_minutes: 5 });
  assert.deepEqual(alias.issues, []);
  assert.equal(alias.refreshIntervalMs, 5 * 60_000);

  // refresh_interval wins over the legacy alias when both are present.
  const both = makeConfig({ refresh_interval: 10, refresh_interval_minutes: 5 });
  assert.equal(both.refreshIntervalMs, 10 * 60_000);

  const fractional = makeConfig({ chart_height: 180.6, refresh_interval: 1.5 });
  assert.equal(fractional.chartHeight, 181);
  assert.equal(fractional.refreshIntervalMs, 90_000);

  const emptyFallback = makeConfig({
    chart_height: '',
    refresh_interval: null,
    forecast_days: '',
    days: null,
  });
  assert.deepEqual(emptyFallback.issues, []);
  assert.equal(emptyFallback.chartHeight, DEFAULT_CHART_HEIGHT);
  assert.equal(emptyFallback.refreshIntervalConfigured, false);
  assert.equal(emptyFallback.forecastDays, DEFAULT_FORECAST_DAYS);

  // Forecast length accepts whole numbers (or numeric strings) from 1 to 7,
  // with the shorter `days` alias supported while `forecast_days` wins.
  assert.equal(makeConfig({ forecast_days: 1 }).forecastDays, 1);
  assert.equal(makeConfig({ forecast_days: '5' }).forecastDays, 5);
  assert.equal(makeConfig({ days: 4 }).forecastDays, 4);
  assert.equal(makeConfig({ forecast_days: 3, days: 6 }).forecastDays, 3);
  assert.equal(makeConfig({ forecast_days: 4.0 }).forecastDays, 4);
  for (const bad of [0, 8, 2.5, MIN_FORECAST_DAYS - 1, MAX_FORECAST_DAYS + 1, 'two', true, -3, Infinity, NaN]) {
    const config = makeConfig({ forecast_days: bad });
    const issues = fieldIssues(config.issues, 'forecast_days');
    assert.equal(issues.length, 1, `forecast_days=${String(bad)} should be invalid`);
    assert.equal(issues[0].message, 'forecast_days must be a whole number between 1 and 7.');
    assert.equal(config.forecastDays, DEFAULT_FORECAST_DAYS);
  }
  for (const good of [MIN_FORECAST_DAYS, MAX_FORECAST_DAYS]) {
    assert.equal(makeConfig({ forecast_days: good }).forecastDays, good);
  }

  for (const bad of [0, 0.5, 1441, 'soon', true, -5]) {
    const config = makeConfig({ refresh_interval: bad });
    const issues = fieldIssues(config.issues, 'refresh_interval');
    assert.equal(issues.length, 1, `refresh_interval=${String(bad)} should be invalid`);
    assert.match(issues[0].message, /between 1 and 1440 minutes/);
    assert.equal(config.refreshIntervalMs, DEFAULT_REFRESH_INTERVAL_MS);
  }
  for (const bad of [MIN_CHART_HEIGHT - 1, MAX_CHART_HEIGHT + 1, 'tall', false]) {
    const config = makeConfig({ chart_height: bad });
    const issues = fieldIssues(config.issues, 'chart_height');
    assert.equal(issues.length, 1, `chart_height=${String(bad)} should be invalid`);
    assert.match(issues[0].message, /between 136 and 420 pixels/);
    assert.equal(config.chartHeight, DEFAULT_CHART_HEIGHT);
  }

  assert.equal(makeConfig({ refresh_interval: 1 }).refreshIntervalMs, 60_000);
  assert.equal(
    makeConfig({ refresh_interval: MAX_REFRESH_INTERVAL_MS / 60_000 }).refreshIntervalMs,
    MAX_REFRESH_INTERVAL_MS
  );
  assert.equal(makeConfig({ chart_height: MIN_CHART_HEIGHT }).chartHeight, MIN_CHART_HEIGHT);
  assert.equal(makeConfig({ chart_height: MAX_CHART_HEIGHT }).chartHeight, MAX_CHART_HEIGHT);
});

test('boolean toggles accept booleans and true/false strings only', () => {
  assert.equal(makeConfig({ show_heights: true }).showHeights, true);
  assert.equal(makeConfig({ show_heights: 'true' }).showHeights, true);
  assert.equal(makeConfig({ show_heights: false }).showHeights, false);
  assert.equal(makeConfig({ show_times: 'FALSE' }).showTimes, false);
  assert.equal(makeConfig({ show_times: 'false' }).showTimes, false);
  assert.equal(makeConfig({ show_times: undefined, show_heights: undefined }).showTimes, true);
  assert.equal(makeConfig({ show_timetable: true }).showTimetable, true);
  assert.equal(makeConfig({ show_timetable: 'true' }).showTimetable, true);
  assert.equal(makeConfig({ show_timetable: false }).showTimetable, false);
  assert.equal(makeConfig({ show_timetable: 'FALSE' }).showTimetable, false);
  assert.equal(makeConfig({ show_timetable: undefined }).showTimetable, false);
  assert.equal(makeConfig({ show_timetable: '' }).showTimetable, false);

  for (const key of ['show_heights', 'show_times', 'show_timetable'] as const) {
    const config = makeConfig({ [key]: 'yes' });
    assert.equal(config.issues.length, 1);
    assert.equal(config.issues[0].field, key);
    assert.match(config.issues[0].message, /must be true or false/);
  }
});

test('view accepts graphical or text case-insensitively and is render-only', () => {
  assert.equal(makeConfig({ view: 'text' }).view, 'text');
  assert.equal(makeConfig({ view: ' TEXT ' }).view, 'text');
  assert.equal(makeConfig({ view: 'graphical' }).view, 'graphical');
  assert.equal(makeConfig({ view: '' }).view, 'graphical');
  assert.equal(makeConfig({ view: null }).view, 'graphical');

  for (const bad of ['chart', 'summary', true, 123, ['text']]) {
    const config = makeConfig({ view: bad });
    const issues = fieldIssues(config.issues, 'view');
    assert.equal(issues.length, 1, `view=${String(bad)} should be invalid`);
    assert.equal(issues[0].message, 'view must be one of graphical, text.');
    assert.equal(config.view, 'graphical');
  }

  // Changing only the view must not trigger a new upstream request.
  assert.equal(makeConfig({ view: 'text' }).fetchKey, makeConfig().fetchKey);
});

test('datum accepts supported Stormglass values case-insensitively', () => {
  assert.equal(makeConfig({ datum: 'msl' }).datum, 'MSL');
  assert.equal(makeConfig({ datum: 'lat' }).datum, 'LAT');
  assert.equal(makeConfig({ datum: '  MLLW ' }).datum, 'MLLW');
  assert.equal(makeConfig({ datum: '' }).datum, 'MSL');
  assert.equal(makeConfig({ datum: null }).datum, 'MSL');

  const invalid = makeConfig({ datum: 'chart datum' });
  assert.equal(fieldIssues(invalid.issues, 'datum').length, 1);
  assert.match(fieldIssues(invalid.issues, 'datum')[0].message, /MSL, LAT, MLLW/);
  // Datum affects the request signature.
  assert.notEqual(makeConfig({ datum: 'MSL' }).fetchKey, makeConfig({ datum: 'LAT' }).fetchKey);
});

test('explicit time zones override detection and invalid zones are rejected', () => {
  const explicit = makeConfig({ timezone: 'Asia/Tokyo' });
  assert.deepEqual(explicit.issues, []);
  assert.equal(explicit.timezone, 'Asia/Tokyo');
  assert.equal(explicit.timezoneExplicit, true);

  const alias = makeConfig({ time_zone: 'UTC' });
  assert.deepEqual(alias.issues, []);
  assert.equal(alias.timezone, 'UTC');

  const both = makeConfig({ timezone: 'Asia/Tokyo', time_zone: 'UTC' });
  assert.equal(both.timezone, 'Asia/Tokyo');

  const invalid = makeConfig({ timezone: 'Mars/Phobos' });
  assert.equal(fieldIssues(invalid.issues, 'timezone').length, 1);
  assert.match(fieldIssues(invalid.issues, 'timezone')[0].message, /valid IANA time zone/);
  // Falls back to coordinate detection rather than throwing.
  assert.equal(invalid.timezone, AUCKLAND_TZ);

  // Automatic detection prefers coordinates, then HA's zone, then browser.
  const fallbackHass = { config: { time_zone: 'Asia/Singapore' } };
  const detected = resolveConfig(
    { name: 'Auckland', ...AUCKLAND, api_key: TEST_API_KEY },
    fallbackHass
  );
  assert.equal(detected.timezone, AUCKLAND_TZ);
  const unavailable = resolveConfig(
    { name: 'Auckland', latitude: null, longitude: null, api_key: TEST_API_KEY },
    fallbackHass
  );
  assert.equal(unavailable.timezone, 'Asia/Singapore');

  assert.notEqual(
    makeConfig({ timezone: 'Asia/Tokyo' }).fetchKey,
    makeConfig({ timezone: 'UTC' }).fetchKey
  );
});

test('proxy mode does not require a browser API key', () => {
  const proxy = makeConfig({
    api_key: undefined,
    proxy_url: 'https://tides.example.com/api/stormglass',
  });
  assert.deepEqual(proxy.issues, []);
  assert.equal(proxy.apiKey, '');
  assert.equal(proxy.proxyUrl, 'https://tides.example.com/api/stormglass');
  assert.equal(proxy.fetchKey.includes('tides.example.com'), false);

  // A key may still be present in config, but proxy mode takes precedence.
  const withKey = makeConfig({
    proxy_url: 'https://tides.example.com/api/stormglass',
    api_key: 'left-over-key',
  });
  assert.equal(proxy.fetchKey, withKey.fetchKey);
  assert.equal(proxy.fetchKey.includes('left-over-key'), false);
  assert.equal(proxy.fetchKey.includes(TEST_API_KEY), false);

  // Query strings and ports are preserved; canonical URL is stored.
  const queryProxy = makeConfig({
    api_key: undefined,
    proxy_url: 'https://tides.example.com:8443/stormglass?region=nz',
  });
  assert.deepEqual(queryProxy.issues, []);
  assert.equal(queryProxy.proxyUrl, 'https://tides.example.com:8443/stormglass?region=nz');

  // Loopback HTTP is allowed for local development.
  for (const url of [
    'http://localhost:8787/stormglass',
    'http://127.0.0.1:8787/stormglass',
    'http://[::1]:8787/stormglass',
  ]) {
    const local = makeConfig({ api_key: undefined, proxy_url: url });
    assert.deepEqual(local.issues, [], url);
    assert.ok(local.proxyUrl.startsWith('http://'));
  }
});

test('unsafe proxy URLs are rejected without echoing the supplied value', () => {
  const cases = [
    'http://tides.example.com/stormglass',
    'ftp://tides.example.com/stormglass',
    'javascript:alert(1)',
    'https://user:pass@tides.example.com/stormglass',
    'https://user@tides.example.com/stormglass',
    'not a url',
  ];
  for (const proxyUrl of cases) {
    const config = makeConfig({ api_key: undefined, proxy_url: proxyUrl });
    const issues = fieldIssues(config.issues, 'proxy_url');
    assert.equal(issues.length, 1, proxyUrl);
    assert.match(issues[0].message, /proxy_url must be an https URL/);
    assert.equal(issues[0].message.includes('pass'), false);
    assert.equal(issues[0].message.includes('tides.example.com'), false);
    // With no proxy and no key, api_key is still required.
    assert.equal(fieldIssues(config.issues, 'api_key').length, 1);
  }

  const nonString = makeConfig({ api_key: undefined, proxy_url: 123 });
  assert.equal(fieldIssues(nonString.issues, 'proxy_url').length, 1);

  // A hash fragment is stripped from an otherwise valid URL.
  const fragment = makeConfig({
    api_key: undefined,
    proxy_url: 'https://tides.example.com/stormglass#section',
  });
  assert.deepEqual(fragment.issues, []);
  assert.equal(fragment.proxyUrl, 'https://tides.example.com/stormglass');
});

test('fetchKey changes only when request-relevant settings change', () => {
  const base = makeConfig();
  const displayOnly = makeConfig({
    name: 'Westhaven',
    chart_height: 240,
    refresh_interval: 5,
    show_heights: true,
    show_times: false,
    show_timetable: true,
  });
  assert.equal(displayOnly.fetchKey, base.fetchKey);
  assert.notEqual(displayOnly.fetchKey, makeConfig({ forecast_days: 3 }).fetchKey);
  assert.notEqual(displayOnly.fetchKey, makeConfig({ forecast_days: 1 }).fetchKey);
  assert.notEqual(displayOnly.fetchKey, makeConfig({ latitude: -36.9 }).fetchKey);
  assert.notEqual(displayOnly.fetchKey, makeConfig({ longitude: 174.8 }).fetchKey);
  assert.notEqual(displayOnly.fetchKey, makeConfig({ api_key: 'different-key' }).fetchKey);
  assert.notEqual(displayOnly.fetchKey, makeConfig({ datum: 'MLW' }).fetchKey);
  assert.notEqual(
    displayOnly.fetchKey,
    makeConfig({ api_key: undefined, proxy_url: 'https://tides.example.com/stormglass' }).fetchKey
  );
});

test('REQUIRED_CONFIG_KEYS documents the direct-mode minimum', () => {
  assert.ok(REQUIRED_CONFIG_KEYS.includes('name'));
  assert.ok(REQUIRED_CONFIG_KEYS.includes('latitude'));
  assert.ok(REQUIRED_CONFIG_KEYS.includes('longitude'));
});
