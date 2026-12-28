import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildTideTimetableModel,
  renderTideTimetableHtml,
} from '../../src/tide-timetable';
import { makeFormatContext } from '../../src/tide-utils';
import { AUCKLAND_TZ, NOW, makeForecast } from './helpers';

const CONTEXT = makeFormatContext('en-US', AUCKLAND_TZ, true);

test('timetable lists every endpoint record across all returned days, not just the chart window', () => {
  const forecast = makeForecast();
  const model = buildTideTimetableModel(forecast, NOW, CONTEXT);

  // The fixture spans 14 events over five local days while the chart window is
  // only three days; every endpoint record belongs in the timetable.
  assert.equal(forecast.events.length, 14);
  assert.equal(forecast.window.days.length, 3);
  assert.deepEqual(
    model.days.map((day) => day.key),
    ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']
  );
  assert.deepEqual(
    model.days.map((day) => day.dateText),
    ['SUN 27 DEC', 'MON 28 DEC', 'TUE 29 DEC', 'WED 30 DEC', 'THU 31 DEC']
  );

  const allEntries = model.days.flatMap((day) => [...day.high, ...day.low]);
  assert.equal(allEntries.length, 14);
  assert.deepEqual(
    model.days.map((day) => [day.high.length, day.low.length]),
    [
      [1, 1],
      [2, 2],
      [1, 2],
      [2, 2],
      [1, 0],
    ]
  );

  assert.equal(model.days[0].isToday, false);
  assert.equal(model.days[1].isToday, true);
  assert.equal(model.days[1].nowText, '12:00 PM');
  assert.equal(model.days[2].isToday, false);
  assert.equal(model.days[2].nowText, null);

  const beforeWindow = model.days[0];
  assert.equal(beforeWindow.low[0].timeText, '4:49 PM');
  assert.equal(beforeWindow.low[0].heightText, '-1.44 m');
  assert.equal(beforeWindow.high[0].timeText, '11:05 PM');
  assert.equal(beforeWindow.high[0].heightText, '1.32 m');

  const today = model.days[1];
  assert.equal(today.low[0].timeText, '5:21 AM');
  assert.equal(today.low[0].heightText, '-1.56 m');
  assert.equal(today.high[0].timeText, '11:32 AM');
  assert.equal(today.high[0].heightText, '1.49 m');
  assert.equal(today.high[1].timeText, '11:49 PM');
  assert.equal(today.high[1].heightText, '1.61 m');

  const afterWindow = model.days[4];
  assert.equal(afterWindow.high[0].timeText, '1:04 AM');
  assert.equal(afterWindow.high[0].heightText, '1.46 m');
  assert.equal(afterWindow.low.length, 0);
});

test('timetable marks the event nearest the current time, preferring the upcoming one on a tie', () => {
  const forecast = makeForecast();
  const midday = buildTideTimetableModel(forecast, NOW, CONTEXT);
  const currentEntries = midday.days.flatMap((day) => [
    ...day.high.filter((entry) => entry.current).map((entry) => ({ day: day.key, entry })),
    ...day.low.filter((entry) => entry.current).map((entry) => ({ day: day.key, entry })),
  ]);
  assert.equal(currentEntries.length, 1);
  assert.equal(currentEntries[0].day, '2026-12-28');
  assert.equal(currentEntries[0].entry.event.type, 'high');
  assert.equal(currentEntries[0].entry.timeText, '11:32 AM');
  assert.equal(midday.currentEventTime, Date.parse('2026-12-27T22:32:00Z'));

  // Midpoint between the 11:32 AM high and 5:38 PM low: pick the upcoming low.
  const midpoint = Date.parse('2026-12-28T01:35:00Z');
  const tied = buildTideTimetableModel(forecast, midpoint, CONTEXT);
  const current = tied.days
    .flatMap((day) => [...day.high, ...day.low])
    .filter((entry) => entry.current);
  assert.equal(current.length, 1);
  assert.equal(current[0].event.type, 'low');
  assert.equal(current[0].timeText, '5:38 PM');

  // Outside the span of returned records there is no current-time highlight.
  for (const outside of [
    Date.parse('2026-12-26T00:00:00Z'),
    Date.parse('2027-01-01T00:00:00Z'),
  ]) {
    const model = buildTideTimetableModel(forecast, outside, CONTEXT);
    assert.equal(model.currentEventTime, null);
    assert.equal(
      model.days
        .flatMap((day) => [...day.high, ...day.low])
        .some((entry) => entry.current),
      false
    );
  }
});

test('timetable rendering escapes names, highlights today and marks empty days', () => {
  const forecast = makeForecast({
    events: [
      {
        time: Date.parse('2026-12-27T22:32:00Z'),
        height: 1.49,
        type: 'high',
      },
      {
        time: Date.parse('2026-12-30T05:58:00Z'),
        height: -1.18,
        type: 'low',
      },
    ],
  });
  const html = renderTideTimetableHtml(
    forecast,
    NOW,
    CONTEXT,
    '<script>alert(1)</script>'
  );

  assert.match(html, /class="vt-timetable"/);
  assert.match(
    html,
    /aria-label="&lt;script&gt;alert\(1\)&lt;\/script&gt; tides timetable"/
  );
  assert.equal(html.includes('<script>'), false);
  assert.match(html, /<h3 class="vt-timetable-title">Tides timetable<\/h3>/);
  assert.match(html, />Date<\/th>.*>High<\/th>.*>Low<\/th>/);
  assert.equal((html.match(/class="vt-timetable-row/g) ?? []).length, 3);
  assert.match(
    html,
    /class="vt-timetable-row vt-timetable-row--today" data-day="2026-12-28" aria-current="date"/
  );
  assert.match(html, /<span class="vt-timetable-today">Today<\/span>/);
  assert.match(html, /<span class="vt-timetable-now">Now 12:00 PM<\/span>/);
  assert.match(
    html,
    /class="vt-timetable-entry vt-timetable-entry--current" aria-current="time"><time class="vt-timetable-time" datetime="2026-12-27T22:32:00.000Z">11:32 AM<\/time><span class="vt-timetable-height">1\.49 m<\/span>/
  );
  // Day 28 missing low, day 29 missing both, day 30 missing high.
  assert.equal((html.match(/vt-timetable-empty/g) ?? []).length, 4);
  assert.equal((html.match(/vt-timetable-row--today/g) ?? []).length, 1);
  assert.equal((html.match(/aria-current="time"/g) ?? []).length, 1);

  const hours24 = renderTideTimetableHtml(
    forecast,
    NOW,
    makeFormatContext('en-US', AUCKLAND_TZ, false),
    'Auckland'
  );
  assert.ok(hours24.includes('>11:32<'));
  assert.ok(hours24.includes('Now 12:00<'));
});
