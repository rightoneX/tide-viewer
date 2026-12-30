import assert from 'node:assert/strict';
import test from 'node:test';

import {
  addCalendarDays,
  detectTimezone,
  escapeHtml,
  formatAxisHeight,
  formatDayHeading,
  formatFullDate,
  formatHeightMetres,
  formatNumber,
  formatTimeCompact,
  formatTimeFull,
  getAxisDecimals,
  getBrowserTimezone,
  getForecastWindow,
  getHassLanguage,
  getHassTimeFormat,
  getHassTimezone,
  getNextLocalMidnight,
  getZonedParts,
  hashString,
  isValidTimeZone,
  localDateKey,
  localMidnightTimestamp,
  makeFormatContext,
  nextUtcMidnight,
  normalizeLocale,
  redactSecret,
  resolveHour12,
} from '../../src/tide-utils';

const AUCKLAND = 'Pacific/Auckland';
const EN_12H = makeFormatContext('en-US', AUCKLAND, true);
const EN_24H = makeFormatContext('en-GB', AUCKLAND, false);

test('time zone validation and locale normalization', () => {
  assert.equal(isValidTimeZone('Pacific/Auckland'), true);
  assert.equal(isValidTimeZone('UTC'), true);
  assert.equal(isValidTimeZone('Mars/Olympus_Mons'), false);
  assert.equal(isValidTimeZone(''), false);
  assert.equal(isValidTimeZone(42), false);

  assert.equal(normalizeLocale('en-nz'), 'en-NZ');
  assert.equal(normalizeLocale('not a locale!!'), 'en-US');
  assert.equal(normalizeLocale(''), 'en-US');
  assert.equal(normalizeLocale(undefined), 'en-US');

  assert.ok(getBrowserTimezone().length > 0);
  assert.equal(isValidTimeZone(getBrowserTimezone()), true);

  assert.equal(getHassTimezone({ config: { time_zone: 'Asia/Tokyo' } }), 'Asia/Tokyo');
  assert.equal(getHassTimezone({ config: { time_zone: 'Bad/Zone' } }), null);
  assert.equal(getHassTimezone(null), null);

  assert.equal(getHassLanguage({ locale: { language: 'de-DE' } }), 'de-DE');
  assert.equal(getHassLanguage({ language: 'fr-FR' }), 'fr-FR');
  assert.equal(getHassTimeFormat({ locale: { time_format: '24' } }), '24');
  assert.equal(getHassTimeFormat({}), '');
});

test('detectTimezone uses offline coordinate lookup with a fallback chain', () => {
  assert.equal(detectTimezone(-36.8485, 174.7635), AUCKLAND);
  assert.equal(detectTimezone(35.6762, 139.6503), 'Asia/Tokyo');
  assert.equal(detectTimezone(40.7128, -74.006), 'America/New_York');
  // Lookup miss/invalid coordinates fall back to the caller's zone.
  assert.equal(detectTimezone(999, 999, 'Asia/Singapore'), 'Asia/Singapore');
  assert.equal(
    detectTimezone(999, 999, 'Not/AZone'),
    getBrowserTimezone()
  );
});

test('getZonedParts and localDateKey respect the requested time zone', () => {
  const instant = Date.UTC(2026, 11, 27, 16, 21, 0); // 05:21 on 28 Dec in Auckland
  assert.deepEqual(getZonedParts(instant, AUCKLAND), {
    year: 2026,
    month: 12,
    day: 28,
    hour: 5,
    minute: 21,
    second: 0,
  });
  assert.equal(localDateKey(instant, AUCKLAND), '2026-12-28');
  assert.equal(localDateKey(instant, 'UTC'), '2026-12-27');

  // Midnight is represented as hour 0, not hour 24.
  const midnight = Date.UTC(2026, 11, 28, 11, 0, 0);
  assert.equal(getZonedParts(midnight, AUCKLAND).hour, 0);
  assert.equal(getZonedParts(midnight, AUCKLAND).day, 29);
});

test('getForecastWindow defaults to two local calendar days and supports a selected length', () => {
  const now = Date.UTC(2026, 11, 27, 23, 0, 0);
  const defaultWindow = getForecastWindow(now, AUCKLAND);
  assert.deepEqual(
    defaultWindow.days.map((day) => day.key),
    ['2026-12-28', '2026-12-29']
  );
  // Auckland is UTC+13 in December: local midnight is 11:00 UTC the day before.
  assert.equal(new Date(defaultWindow.start).toISOString(), '2026-12-27T11:00:00.000Z');
  assert.equal(new Date(defaultWindow.end).toISOString(), '2026-12-29T11:00:00.000Z');
  assert.equal(defaultWindow.days[0].start, defaultWindow.start);
  assert.equal(defaultWindow.days[1].end, defaultWindow.end);
  for (const day of defaultWindow.days) {
    assert.equal(day.end - day.start, 24 * 60 * 60 * 1000);
  }

  const one = getForecastWindow(now, AUCKLAND, 1);
  assert.deepEqual(one.days.map((day) => day.key), ['2026-12-28']);
  assert.equal(new Date(one.start).toISOString(), '2026-12-27T11:00:00.000Z');
  assert.equal(new Date(one.end).toISOString(), '2026-12-28T11:00:00.000Z');

  const window = getForecastWindow(now, AUCKLAND, 3);
  assert.deepEqual(
    window.days.map((day) => day.key),
    ['2026-12-28', '2026-12-29', '2026-12-30']
  );
  assert.equal(new Date(window.start).toISOString(), '2026-12-27T11:00:00.000Z');
  assert.equal(new Date(window.end).toISOString(), '2026-12-30T11:00:00.000Z');
  assert.equal(window.days[0].start, window.start);
  assert.equal(window.days[2].end, window.end);
  assert.equal(window.days[0].end, window.days[1].start);
  assert.equal(window.days[1].end, window.days[2].start);
  for (const day of window.days) {
    assert.equal(day.end - day.start, 24 * 60 * 60 * 1000);
  }

  const seven = getForecastWindow(now, AUCKLAND, 7);
  assert.equal(seven.days.length, 7);
  assert.deepEqual(
    seven.days.map((day) => day.key),
    ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']
  );
  assert.equal(new Date(seven.end).toISOString(), '2027-01-03T11:00:00.000Z');
  // Defensive clamping keeps utility callers inside the supported 1-7 range.
  assert.equal(getForecastWindow(now, AUCKLAND, 0).days.length, 1);
  assert.equal(getForecastWindow(now, AUCKLAND, 99).days.length, 7);
  assert.equal(getForecastWindow(now, AUCKLAND, Number.NaN).days.length, 2);

  // 23:59 local is still the same local day; one minute later starts the next.
  const beforeMidnight = getForecastWindow(
    Date.UTC(2026, 11, 27, 10, 59, 0),
    AUCKLAND
  );
  const atMidnight = getForecastWindow(
    Date.UTC(2026, 11, 27, 11, 0, 0),
    AUCKLAND
  );
  assert.equal(beforeMidnight.days[0].key, '2026-12-27');
  assert.equal(atMidnight.days[0].key, '2026-12-28');
  assert.equal(atMidnight.start - beforeMidnight.start, 24 * 60 * 60 * 1000);

  // Month and year boundaries roll over cleanly.
  const newYear = getForecastWindow(Date.UTC(2026, 11, 30, 23, 0, 0), AUCKLAND, 3);
  assert.deepEqual(
    newYear.days.map((day) => day.key),
    ['2026-12-31', '2027-01-01', '2027-01-02']
  );
});

test('forecast windows handle DST transitions with 23-hour and 25-hour days', () => {
  // Auckland DST starts 2026-09-27 02:00 -> 03:00 (23-hour day).
  const spring = getForecastWindow(Date.UTC(2026, 8, 26, 20, 0, 0), AUCKLAND, 3);
  assert.deepEqual(
    spring.days.map((day) => day.key),
    ['2026-09-27', '2026-09-28', '2026-09-29']
  );
  assert.equal(new Date(spring.start).toISOString(), '2026-09-26T12:00:00.000Z');
  assert.equal(new Date(spring.days[0].end).toISOString(), '2026-09-27T11:00:00.000Z');
  assert.equal((spring.days[0].end - spring.days[0].start) / 3_600_000, 23);
  assert.equal((spring.days[1].end - spring.days[1].start) / 3_600_000, 24);

  // Auckland DST ends 2026-04-05 03:00 -> 02:00 (25-hour day).
  const autumn = getForecastWindow(Date.UTC(2026, 3, 4, 12, 0, 0), AUCKLAND, 3);
  assert.deepEqual(
    autumn.days.map((day) => day.key),
    ['2026-04-05', '2026-04-06', '2026-04-07']
  );
  assert.equal(new Date(autumn.start).toISOString(), '2026-04-04T11:00:00.000Z');
  assert.equal(new Date(autumn.days[0].end).toISOString(), '2026-04-05T12:00:00.000Z');
  assert.equal((autumn.days[0].end - autumn.days[0].start) / 3_600_000, 25);

  // Northern hemisphere spring forward (New York, 2026-03-08).
  const newYork = getForecastWindow(Date.UTC(2026, 2, 8, 12, 0, 0), 'America/New_York', 3);
  assert.equal(newYork.days[0].key, '2026-03-08');
  assert.equal(new Date(newYork.start).toISOString(), '2026-03-08T05:00:00.000Z');
  assert.equal(new Date(newYork.days[0].end).toISOString(), '2026-03-09T04:00:00.000Z');
  assert.equal((newYork.days[0].end - newYork.days[0].start) / 3_600_000, 23);

  // Half-hour DST shift (Lord Howe Island, 2026-10-04). At 12:00 UTC on
  // 3 Oct it is still 22:30 local, so the 23.5-hour day is the second day.
  const lordHowe = getForecastWindow(Date.UTC(2026, 9, 3, 12, 0, 0), 'Australia/Lord_Howe', 3);
  assert.equal(lordHowe.days[0].key, '2026-10-03');
  assert.equal(lordHowe.days[1].key, '2026-10-04');
  assert.equal((lordHowe.days[1].end - lordHowe.days[1].start) / 3_600_000, 23.5);
});

test('localMidnightTimestamp handles zones where midnight itself is skipped', () => {
  // Chile springs forward at 00:00 on 2026-09-06: the first instant of that
  // local date is 01:00 local time (04:00 UTC).
  const midnight = localMidnightTimestamp(2026, 9, 6, 'America/Santiago');
  assert.equal(new Date(midnight).toISOString(), '2026-09-06T04:00:00.000Z');
  const at = getZonedParts(midnight, 'America/Santiago');
  assert.equal(at.year, 2026);
  assert.equal(at.month, 9);
  assert.equal(at.day, 6);
  assert.equal(at.hour, 1);
  const oneMsBefore = getZonedParts(midnight - 1, 'America/Santiago');
  assert.equal(oneMsBefore.day, 5);
  assert.equal(oneMsBefore.hour, 23);

  // The binary search is exact for ordinary zones too.
  const auckland = localMidnightTimestamp(2026, 12, 28, AUCKLAND);
  assert.equal(new Date(auckland).toISOString(), '2026-12-27T11:00:00.000Z');
  assert.equal(localDateKey(auckland, AUCKLAND), '2026-12-28');
  assert.equal(localDateKey(auckland - 1, AUCKLAND), '2026-12-27');
});

test('getNextLocalMidnight and nextUtcMidnight are strictly in the future', () => {
  const justBefore = Date.UTC(2026, 11, 28, 10, 59, 59, 999);
  assert.equal(
    new Date(getNextLocalMidnight(justBefore, AUCKLAND)).toISOString(),
    '2026-12-28T11:00:00.000Z'
  );

  const exactMidnight = Date.UTC(2026, 11, 28, 11, 0, 0);
  assert.equal(
    new Date(getNextLocalMidnight(exactMidnight, AUCKLAND)).toISOString(),
    '2026-12-29T11:00:00.000Z'
  );

  // Across the spring-forward night, the next local midnight is 23 hours away.
  const beforeDst = Date.UTC(2026, 8, 26, 13, 0, 0);
  assert.equal(
    new Date(getNextLocalMidnight(beforeDst, AUCKLAND)).toISOString(),
    '2026-09-27T11:00:00.000Z'
  );

  const noonUtc = Date.UTC(2026, 11, 28, 12, 0, 0);
  assert.equal(
    new Date(nextUtcMidnight(noonUtc)).toISOString(),
    '2026-12-29T00:00:00.000Z'
  );
  assert.equal(
    new Date(nextUtcMidnight(Date.UTC(2026, 11, 28, 0, 0, 0))).toISOString(),
    '2026-12-29T00:00:00.000Z'
  );
  assert.equal(
    new Date(nextUtcMidnight(Date.UTC(2026, 11, 31, 23, 59, 59))).toISOString(),
    '2027-01-01T00:00:00.000Z'
  );
});

test('addCalendarDays rolls months and years without time zone dependence', () => {
  assert.deepEqual(addCalendarDays(2026, 12, 30, 2), { year: 2027, month: 1, day: 1 });
  assert.deepEqual(addCalendarDays(2026, 2, 28, 1), { year: 2026, month: 3, day: 1 });
  assert.deepEqual(addCalendarDays(2028, 2, 28, 1), { year: 2028, month: 2, day: 29 });
  assert.deepEqual(addCalendarDays(2026, 1, 1, -1), { year: 2025, month: 12, day: 31 });
});

test('12/24-hour clock preference detection', () => {
  assert.equal(resolveHour12('en-US'), true);
  assert.equal(resolveHour12('en-GB'), false);
  assert.equal(resolveHour12('de-DE'), false);
  assert.equal(resolveHour12('en-US', '24'), false);
  assert.equal(resolveHour12('en-GB', '12'), true);
  assert.equal(resolveHour12('en-US', 'AM/PM'), true);
  assert.equal(resolveHour12('en-US', 'H23'), false);
  assert.equal(resolveHour12('not-a-locale', undefined), true);
});

test('time formatting produces compact labels and localized full tooltip times', () => {
  const morning = Date.UTC(2026, 11, 27, 16, 21, 0); // 05:21 NZDT
  const evening = Date.UTC(2026, 11, 27, 10, 49, 0); // 23:49 NZDT
  const afternoon = Date.UTC(2026, 11, 27, 4, 0, 0); // 17:00 NZDT

  assert.equal(formatTimeCompact(morning, EN_12H), '5:21am');
  assert.equal(formatTimeCompact(evening, EN_12H), '11:49pm');
  assert.equal(formatTimeCompact(afternoon, EN_12H), '5:00pm');
  assert.equal(formatTimeFull(morning, EN_12H), '5:21 AM');

  assert.equal(formatTimeCompact(morning, EN_24H), '5:21');
  assert.equal(formatTimeCompact(evening, EN_24H), '23:49');
  assert.equal(formatTimeFull(evening, EN_24H), '23:49');

  // Auckland midnight in 12h time is 12:00am, not 0:00am.
  const midnight = Date.UTC(2026, 11, 28, 11, 0, 0);
  assert.equal(formatTimeCompact(midnight, EN_12H), '12:00am');
  assert.equal(formatTimeFull(midnight, EN_12H), '12:00 AM');
  assert.equal(formatTimeCompact(midnight, EN_24H), '0:00');

  // New York time is used for formatting, independent of the viewer's zone.
  const nyContext = makeFormatContext('en-US', 'America/New_York', true);
  assert.equal(formatTimeCompact(morning, nyContext), '11:21am');
  assert.equal(formatTimeFull(morning, nyContext), '11:21 AM');

  // New Zealand English formats periods in lower case; the compact label is
  // normalized to the reference style meanwhile the full time stays localized.
  const nzContext = makeFormatContext('en-NZ', AUCKLAND, true);
  assert.equal(formatTimeCompact(morning, nzContext), '5:21am');
  assert.equal(formatTimeFull(morning, nzContext), '5:21 am');
});

test('day heading variants are uppercase and locale-aware', () => {
  const day = Date.UTC(2026, 11, 27, 11, 0, 0); // 2026-12-28 00:00 NZDT
  assert.equal(formatDayHeading(day, AUCKLAND, 'en-US', 'full'), 'MON 28 DEC');
  assert.equal(formatDayHeading(day, AUCKLAND, 'en-US', 'short'), 'MON 28');
  assert.equal(formatDayHeading(day, AUCKLAND, 'en-US', 'day'), '28');
  assert.equal(formatDayHeading(day, 'UTC', 'en-US', 'full'), 'SUN 27 DEC');

  const french = formatDayHeading(day, AUCKLAND, 'fr-FR', 'full');
  assert.equal(french, french.toLocaleUpperCase('fr-FR'));
  assert.ok(french.includes('28'));

  assert.equal(
    formatFullDate(day, AUCKLAND, 'en-US'),
    'Monday, December 28, 2026'
  );
  // Invalid locale/time zone fall back to an ISO date rather than throwing.
  assert.equal(formatFullDate(day, AUCKLAND, 'not a locale!!'), '2026-12-27');
});

test('number, height and axis formatting', () => {
  assert.equal(formatHeightMetres(1.42, 'en-US'), '1.42 m');
  assert.equal(formatHeightMetres(-1.56, 'en-US'), '-1.56 m');
  assert.equal(formatHeightMetres(-0.001, 'en-US'), '0.00 m');
  assert.equal(formatHeightMetres(1.2, 'de-DE'), '1,20 m');
  assert.equal(formatHeightMetres(1.006, 'en-US', 2), '1.01 m');

  assert.equal(formatNumber(-0.0001, 'en-US', 2), '0.00');
  assert.equal(formatNumber(12.345, 'en-US', 1), '12.3');
  assert.equal(formatNumber(Number.NaN, 'en-US', 2), '—');

  assert.equal(formatAxisHeight(2, 'en-US', 0), '2m');
  assert.equal(formatAxisHeight(-1.5, 'en-US', 1), '-1.5m');
  assert.equal(formatAxisHeight(-1.5, 'de-DE', 1), '-1,5m');

  assert.equal(getAxisDecimals(0, 2, 'en-US'), 1);
  assert.equal(getAxisDecimals(0.95, 1.0, 'en-US'), 2);
  assert.equal(getAxisDecimals(0.951, 0.952, 'en-US'), 3);
});

test('escaping, redaction and hashing helpers', () => {
  assert.equal(
    escapeHtml(`<img src="x" onerror='alert(1)'> & more`),
    '&lt;img src=&quot;x&quot; onerror=&#39;alert(1)&#39;&gt; &amp; more'
  );
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(12), '12');

  assert.equal(
    redactSecret('Authorization: secret-key-123 failed', 'secret-key-123'),
    'Authorization: [redacted] failed'
  );
  assert.equal(
    redactSecret('header Authorization=Bearer abc', 'Bearer abc'),
    'header Authorization: [redacted]'
  );
  assert.equal(
    redactSecret('request failed: x-apikey: niwa-secret-key-123', 'niwa-secret-key-123'),
    'request failed: x-apikey: [redacted]'
  );
  assert.equal(redactSecret('nothing to redact'), 'nothing to redact');

  const h1 = hashString('hello');
  const h2 = hashString('hello');
  const h3 = hashString('hello!');
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.match(h1, /^[0-9a-f]+$/);
  assert.ok(h1.length >= 8);
});
