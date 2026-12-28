import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildTextTideModel,
  renderTextTideHtml,
} from '../../src/tide-text';
import { makeFormatContext } from '../../src/tide-utils';
import {
  AUCKLAND_TZ,
  NOW,
  fixtureEvents,
  makeForecast,
} from './helpers';

const CONTEXT = makeFormatContext('en-US', AUCKLAND_TZ, true);

test('text model picks the next upcoming high and low tides inside the forecast window', () => {
  const forecast = makeForecast();
  const model = buildTextTideModel(forecast, NOW);
  assert.equal(model.nextHigh?.type, 'high');
  assert.equal(model.nextHigh?.time, Date.parse('2026-12-28T10:49:00Z'));
  assert.equal(model.nextHigh?.height, 1.61);
  assert.equal(model.nextLow?.type, 'low');
  assert.equal(model.nextLow?.time, Date.parse('2026-12-28T04:38:00Z'));
  assert.equal(model.nextLow?.height, -1.38);

  // Past events—including earlier high/low tides today—are not "next".
  const events = fixtureEvents();
  assert.ok(model.nextHigh!.time > NOW);
  assert.ok(model.nextLow!.time > NOW);
  assert.ok(events.some((event) => event.type === 'high' && event.time < NOW));
  assert.ok(events.some((event) => event.type === 'low' && event.time < NOW));
});

test('text model includes an event exactly at the current instant and ignores out-of-window events', () => {
  const forecast = makeForecast();
  const nextLowTime = Date.parse('2026-12-28T04:38:00Z');
  const model = buildTextTideModel(forecast, nextLowTime);
  assert.equal(model.nextLow?.time, nextLowTime);
  assert.equal(model.nextHigh?.time, Date.parse('2026-12-28T10:49:00Z'));

  // The fixture contains two earlier events on 27 Dec local time, before the
  // 28-30 Dec forecast window starts at 11:00Z on 27 Dec. They must be ignored.
  const beforeWindowNow = buildTextTideModel(
    makeForecast(),
    Date.parse('2026-12-26T00:00:00Z')
  );
  assert.equal(beforeWindowNow.nextLow?.time, Date.parse('2026-12-27T16:21:00Z'));
  assert.equal(beforeWindowNow.nextHigh?.time, Date.parse('2026-12-27T22:32:00Z'));
});

test('text rendering shows localized next tide time, date and height', () => {
  const html = renderTextTideHtml(makeForecast(), NOW, CONTEXT, 'Auckland');
  assert.match(html, /class="vt-text-view"/);
  assert.match(html, /aria-label="Auckland tide summary"/);
  assert.match(html, /<span>Next high tide<\/span>/);
  assert.match(html, /<span>Next low tide<\/span>/);
  assert.match(
    html,
    /at <time datetime="2026-12-28T10:49:00.000Z">11:49 PM<\/time> on <time datetime="2026-12-28T10:49:00.000Z">Monday, December 28, 2026<\/time>/
  );
  assert.match(html, /<span class="vt-text-height">1\.61 m<\/span>/);
  assert.match(
    html,
    /at <time datetime="2026-12-28T04:38:00.000Z">5:38 PM<\/time> on <time datetime="2026-12-28T04:38:00.000Z">Monday, December 28, 2026<\/time>/
  );
  assert.match(html, /<span class="vt-text-height">-1\.38 m<\/span>/);
  assert.equal(html.includes('5:21 AM'), false);
  assert.equal(html.includes('4:49 PM'), false);
});

test('text rendering respects 24-hour time, escapes names and handles no upcoming events', () => {
  const html = renderTextTideHtml(
    makeForecast(),
    NOW,
    makeFormatContext('en-US', AUCKLAND_TZ, false),
    '<script>alert(1)</script>'
  );
  assert.equal(html.includes('<script>'), false);
  assert.ok(html.includes('aria-label="&lt;script&gt;alert(1)&lt;/script&gt; tide summary"'));
  assert.ok(html.includes('>23:49<'));
  assert.ok(html.includes('>17:38<'));
  assert.ok(html.includes('Monday, December 28, 2026'));

  const none = renderTextTideHtml(
    makeForecast(),
    Date.parse('2026-12-31T00:00:00Z'),
    CONTEXT,
    'Auckland'
  );
  assert.ok(none.includes('No upcoming high tide in this forecast window.'));
  assert.ok(none.includes('No upcoming low tide in this forecast window.'));
  assert.equal(none.includes('vt-text-height'), false);
});
