import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BEZIER_TENSION,
  MIN_CHART_WIDTH,
  buildCurveAnchors,
  buildCurvePaths,
  buildTideChartModel,
  computeHeightScale,
  estimateTextWidth,
  filterEventsForWindow,
  renderTideChartSvg,
  type ChartRenderOptions,
  type TideChartModel,
} from '../../src/tide-chart';
import { hashString } from '../../src/tide-utils';
import type { TideEvent, TideForecast } from '../../src/types';
import {
  AUCKLAND_TZ,
  NOW,
  approx,
  aucklandWindow,
  fixtureEvents,
  makeForecast,
} from './helpers';

const BASE_OPTIONS: ChartRenderOptions = {
  width: 600,
  height: 164,
  showHeights: false,
  showTimes: true,
  locale: 'en-US',
  timezone: AUCKLAND_TZ,
  hour12: true,
};

function build(
  options: Partial<ChartRenderOptions> = {},
  forecast: TideForecast = makeForecast()
): TideChartModel {
  return buildTideChartModel(forecast, { ...BASE_OPTIONS, ...options });
}

interface ParsedSegment {
  fromX: number;
  fromY: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  x: number;
  y: number;
}

/** Parse the M + C-only curve path emitted by buildCurvePaths. */
function parseCurvePath(path: string): { start: [number, number]; segments: ParsedSegment[] } {
  const numbers = path.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  assert.ok(numbers.length >= 2, 'curve path should have a start point');
  assert.match(path, /^M /);
  const start: [number, number] = [numbers[0], numbers[1]];
  const segments: ParsedSegment[] = [];
  let cursor = { x: numbers[0], y: numbers[1] };
  for (let i = 2; i + 5 < numbers.length; i += 6) {
    const segment: ParsedSegment = {
      fromX: cursor.x,
      fromY: cursor.y,
      c1x: numbers[i],
      c1y: numbers[i + 1],
      c2x: numbers[i + 2],
      c2y: numbers[i + 3],
      x: numbers[i + 4],
      y: numbers[i + 5],
    };
    segments.push(segment);
    cursor = { x: segment.x, y: segment.y };
  }
  // Every command after M must be C; count the C commands explicitly.
  const commandCount = (path.match(/ C /g) ?? []).length;
  assert.equal(segments.length, commandCount);
  return { start, segments };
}

test('filterEventsForWindow uses a half-open [start, end) range and sorts results', () => {
  const window = aucklandWindow();
  const events: TideEvent[] = [
    { time: window.start - 1, height: 9, type: 'high' },
    { time: window.start, height: 0, type: 'low' },
    { time: window.end - 1, height: 1, type: 'low' },
    { time: window.end, height: 9, type: 'high' },
    { time: window.start + 2000, height: 2, type: 'high' },
  ];
  const visible = filterEventsForWindow(events, window);
  assert.deepEqual(
    visible.map((event) => event.time),
    [window.start, window.start + 2000, window.end - 1]
  );
  assert.ok(visible.every((event) => event.time >= window.start && event.time < window.end));

  const fixture = fixtureEvents();
  const inWindow = filterEventsForWindow(fixture, window);
  assert.equal(fixture.length, 14);
  assert.equal(inWindow.length, 11);
  assert.equal(inWindow[0].height, -1.56);
  assert.equal(inWindow[inWindow.length - 1].height, -1.18);
});

test('the x axis plots real elapsed time across the full forecast window', () => {
  const model = build();
  const { plot, window } = model;
  const span = window.end - window.start;

  assert.equal(model.markers.length, 11);
  for (const marker of model.markers) {
    const expectedX = plot.left + ((marker.event.time - window.start) / span) * plot.width;
    assert.ok(Math.abs(marker.x - expectedX) < 1e-9);
  }

  // Pixel spacing is directly proportional to elapsed time (unequal gaps).
  const firstMarker = model.markers[0];
  const laterMarker = model.markers[1];
  assert.ok(laterMarker.x > firstMarker.x);
  // 6h11m between the first low and first high is ~47 px on a 544 px plot.
  const expectedGap = ((laterMarker.event.time - firstMarker.event.time) / span) * plot.width;
  assert.ok(Math.abs(laterMarker.x - firstMarker.x - expectedGap) < 1e-9);

  const secondGap = model.markers[2].x - laterMarker.x;
  const secondExpected =
    ((model.markers[2].event.time - laterMarker.event.time) / span) * plot.width;
  assert.ok(Math.abs(secondGap - secondExpected) < 1e-9);
  assert.ok(Math.abs(firstMarker.x - (plot.left + ((firstMarker.event.time - window.start) / span) * plot.width)) < 1e-9);

  // Day boundaries sit at exactly one third of the plot for three equal days.
  assert.ok(Math.abs(model.dayBands[1].x0 - (plot.left + plot.width / 3)) < 1e-6);
  assert.ok(Math.abs(model.dayBands[2].x0 - (plot.left + (2 * plot.width) / 3)) < 1e-6);
  assert.equal(model.dayBands[0].x0, plot.left);
  assert.equal(model.dayBands[2].x1, plot.right);
});

test('synthetic edge anchors extend the curve but never become markers', () => {
  const forecast = makeForecast();
  const model = build();

  assert.equal(model.markers.length, 11);
  assert.equal(model.anchors.filter((anchor) => !anchor.synthetic).length, 11);
  assert.ok(model.anchors.length > 11);
  const lastAnchor = model.anchors[model.anchors.length - 1];
  assert.equal(model.anchors[0].synthetic, true);
  assert.equal(lastAnchor.synthetic, true);
  assert.ok(model.anchors[0].time <= forecast.window.start);
  assert.ok(lastAnchor.time >= forecast.window.end);

  // Every real event is present in order, and its marker matches its anchor.
  const realAnchors = model.anchors.filter((anchor) => !anchor.synthetic);
  const visible = filterEventsForWindow(forecast.events, forecast.window);
  realAnchors.forEach((anchor, index) => {
    assert.equal(anchor.time, visible[index].time);
    assert.equal(anchor.height, visible[index].height);
    assert.equal(anchor.x, model.markers[index].x);
    assert.equal(anchor.y, model.markers[index].y);
  });

  // Out-of-window fixture events never appear in markers or labels.
  const svg = renderTideChartSvg(model);
  assert.equal((svg.match(/class="vt-marker /g) ?? []).length, 11);
  assert.equal(svg.includes('4:49pm'), false);
  assert.equal(svg.includes('11:05pm'), false);
  assert.equal(svg.includes('1:04am'), false);
});

test('every curve segment is a cubic Bezier with zero-slope tangents at extrema', () => {
  const model = build();
  const { start, segments } = parseCurvePath(model.curvePath);
  assert.equal(segments.length, model.anchors.length - 1);
  assert.ok(Math.abs(start[0] - model.anchors[0].x) <= 0.01);
  assert.ok(Math.abs(start[1] - model.anchors[0].y) <= 0.01);

  segments.forEach((segment, index) => {
    const a = model.anchors[index];
    const b = model.anchors[index + 1];
    const dx = b.x - a.x;
    assert.ok(dx > 0, 'anchors must increase in time and x');

    // Endpoints match anchors (path coordinates are rounded to 2 decimals).
    assert.ok(Math.abs(segment.x - b.x) <= 0.006);
    assert.ok(Math.abs(segment.y - b.y) <= 0.006);
    assert.ok(Math.abs(segment.fromX - a.x) <= 0.006);
    assert.ok(Math.abs(segment.fromY - a.y) <= 0.006);

    // Both control points sit horizontally level with their extrema, producing
    // a horizontal tangent (zero slope) at every high and low.
    assert.ok(Math.abs(segment.c1y - a.y) <= 0.006);
    assert.ok(Math.abs(segment.c2y - b.y) <= 0.006);
    assert.ok(Math.abs(segment.c1y - segment.fromY) <= 0.006);
    assert.ok(Math.abs(segment.c2y - segment.y) <= 0.006);

    // Control handles use BEZIER_TENSION of the horizontal span, staying
    // strictly between the endpoints for a smooth monotone x progression.
    assert.ok(segment.c1x > segment.fromX);
    assert.ok(segment.c1x < segment.c2x);
    assert.ok(segment.c2x < segment.x);
    assert.ok(Math.abs(segment.c1x - (a.x + dx * BEZIER_TENSION)) <= 0.011);
    assert.ok(Math.abs(segment.c2x - (b.x - dx * BEZIER_TENSION)) <= 0.011);
  });

  // In particular, every real high/low marker is an anchor with horizontal
  // tangents on both sides (except where the segment touches the window edge).
  for (const marker of model.markers) {
    const anchorIndex = model.anchors.findIndex(
      (anchor) => !anchor.synthetic && anchor.time === marker.event.time
    );
    assert.ok(anchorIndex > 0 && anchorIndex < model.anchors.length - 1);
    const incoming = segments[anchorIndex - 1];
    const outgoing = segments[anchorIndex];
    assert.ok(Math.abs(incoming.y - marker.y) <= 0.006);
    assert.ok(Math.abs(outgoing.fromY - marker.y) <= 0.006);
    assert.ok(Math.abs(incoming.c2y - marker.y) <= 0.006);
    assert.ok(Math.abs(outgoing.c1y - marker.y) <= 0.006);
  }
});

test('the area fill closes along the plot baseline', () => {
  const model = build();
  const baseline = model.plot.bottom;
  const first = model.anchors[0];
  const last = model.anchors[model.anchors.length - 1];
  const round = (value: number) => (Math.round(value * 100) / 100).toString();
  assert.ok(
    model.areaPath.startsWith(`M ${round(first.x)} ${round(baseline)} L ${round(first.x)} ${round(first.y)} C `)
  );
  assert.ok(model.areaPath.endsWith(`L ${round(last.x)} ${round(baseline)} Z`));
  // The curve commands inside the area path match the stroke path.
  const curveCommands = model.curvePath.slice(model.curvePath.indexOf(' '));
  assert.ok(model.areaPath.includes(`${curveCommands} L `));

  // No curve commands: a single flat point still closes along the baseline.
  const flat = buildCurvePaths([{ x: 10, y: 20 }], 100);
  assert.equal(flat.curvePath, 'M 10 20');
  assert.equal(flat.areaPath, 'M 10 100 L 10 20 L 10 100 Z');
  assert.deepEqual(buildCurvePaths([], 100), { curvePath: '', areaPath: '' });
});

test('a single real event produces a flat line between the window edges', () => {
  const window = aucklandWindow();
  const only: TideEvent = {
    time: window.start + 36 * 60 * 60 * 1000,
    height: 1.25,
    type: 'high',
  };
  const forecast = makeForecast({ events: [only], window });
  const model = build({}, forecast);

  assert.equal(model.markers.length, 1);
  assert.equal(model.anchors.length, 3);
  assert.deepEqual(
    model.anchors.map((anchor) => anchor.synthetic),
    [true, false, true]
  );
  assert.equal(model.anchors[0].time, window.start);
  assert.equal(model.anchors[2].time, window.end);
  for (const anchor of model.anchors) {
    assert.equal(anchor.height, 1.25);
    assert.ok(Math.abs(anchor.y - model.markers[0].y) < 1e-9);
  }
  const { segments } = parseCurvePath(model.curvePath);
  assert.equal(segments.length, 2);
  for (const segment of segments) {
    assert.ok(Math.abs(segment.fromY - segment.c1y) < 0.006);
    assert.ok(Math.abs(segment.c2y - segment.y) < 0.006);
    assert.ok(Math.abs(segment.y - segment.fromY) < 0.006);
  }
  // A single event at the very start uses only the trailing edge anchor.
  const atStart = buildCurveAnchors([{ ...only, time: window.start }], window);
  assert.deepEqual(
    atStart.map((anchor) => [anchor.synthetic, anchor.time]),
    [
      [false, window.start],
      [true, window.end],
    ]
  );
  assert.deepEqual(buildCurveAnchors([], window), []);
});

test('a chart without any in-window events is rejected', () => {
  const window = aucklandWindow();
  const outside: TideEvent[] = [
    { time: window.start - 60_000, height: 1, type: 'high' },
    { time: window.end, height: 1, type: 'high' },
  ];
  const forecast = makeForecast({ events: outside, window });
  assert.throws(() => build({}, forecast), RangeError);
});

test('computeHeightScale picks nice dynamic bounds and 3-5 ticks containing the data', () => {
  const cases: Array<[number, number, number]> = [
    [-1.56, 1.61, 104],
    [-1.56, 1.61, 200],
    [-1.56, 1.61, 320],
    [-0.05, 0.05, 200],
    [0, 0.2, 60],
    [0, 3.6, 140],
    [100, 101.2, 180],
    [-25, -12, 220],
    [5, 5, 120],
  ];
  for (const [dataMin, dataMax, plotHeight] of cases) {
    const scale = computeHeightScale(dataMin, dataMax, plotHeight, 'en-US');
    assert.ok(scale.ticks.length >= 3 && scale.ticks.length <= 5, `${dataMin}..${dataMax}@${plotHeight}: ${scale.ticks.length} ticks`);
    assert.ok(scale.min <= Math.min(dataMin, dataMax) + 1e-9);
    assert.ok(scale.max >= Math.max(dataMin, dataMax) - 1e-9);
    assert.ok(scale.step > 0);
    assert.ok(Number.isFinite(scale.step));
    assert.equal(scale.ticks[0].value, scale.min);
    assert.equal(scale.ticks[scale.ticks.length - 1].value, scale.max);
    for (const tick of scale.ticks) {
      assert.match(tick.label, /^-?[\d.,]+m$/);
    }
  }

  const auckland = computeHeightScale(-1.56, 1.61, 104, 'en-US');
  assert.deepEqual(
    auckland.ticks.map((tick) => tick.label),
    ['-2m', '0m', '2m']
  );
  assert.equal(auckland.step, 2);

  // Taller plots get more ticks than the compact 104 px plot.
  const tall = computeHeightScale(-1.56, 1.61, 240, 'en-US');
  assert.ok(tall.ticks.length > auckland.ticks.length);
  assert.ok(tall.ticks.length <= 5);

  // Labels are dynamic: a large range never uses the small-range ticks.
  const large = computeHeightScale(0, 12.4, 200, 'en-US');
  assert.notDeepEqual(large.ticks, auckland.ticks);
  assert.ok(large.max >= 12.4);

  // Locale-aware decimals.
  const metricDe = computeHeightScale(-0.3, 0.4, 200, 'de-DE');
  assert.ok(metricDe.ticks.some((tick) => tick.label.includes(',')));
  assert.ok(metricDe.ticks.every((tick) => tick.label.endsWith('m')));

  // Swapped inputs are handled.
  assert.deepEqual(
    computeHeightScale(1.61, -1.56, 104, 'en-US'),
    auckland
  );
});

test('height mapping places higher tides higher in the plot', () => {
  const model = build({ height: 220 });
  const highest = [...model.markers].sort((a, b) => b.event.height - a.event.height)[0];
  const lowest = [...model.markers].sort((a, b) => a.event.height - b.event.height)[0];
  assert.equal(highest.event.height, 1.61);
  assert.equal(lowest.event.height, -1.56);
  assert.ok(highest.y < lowest.y);
  for (const marker of model.markers) {
    assert.ok(marker.y >= model.plot.top - 0.01);
    assert.ok(marker.y <= model.plot.bottom + 0.01);
    assert.ok(marker.x >= model.plot.left && marker.x <= model.plot.right);
    assert.equal(marker.heightText.startsWith(marker.event.type === 'high' ? '1.' : '-1.'), true);
  }
  const ticks = model.ticks;
  for (let i = 1; i < ticks.length; i += 1) {
    assert.ok(ticks[i].y < ticks[i - 1].y, 'larger heights map to smaller y');
    assert.ok(ticks[i].value > ticks[i - 1].value);
  }
});

test('time labels are collision-planned across at most three rows', () => {
  // Wide card: everything fits on one row.
  const wide = build({ width: 1200 });
  assert.equal(wide.timeLabels.length, 11);
  assert.ok(wide.timeLabels.every((label) => label.visible));
  assert.equal(new Set(wide.timeLabels.map((label) => label.row)).size, 1);
  assert.equal(new Set(wide.timeLabels.map((label) => label.y)).size, 1);

  // Reference-like width: labels stagger onto two rows without being dropped.
  const medium = build({ width: 600 });
  const mediumRows = new Set(medium.timeLabels.map((label) => label.row)).size;
  assert.ok(mediumRows >= 2 && mediumRows <= 3);
  assert.ok(medium.timeLabels.every((label) => label.visible));
  assert.equal(medium.timeLabels.length, 11);
  assert.ok(medium.plot.bottom < medium.height - 20);

  // Each label matches its marker time and stays inside the svg horizontally.
  medium.timeLabels.forEach((label, index) => {
    assert.equal(label.text, medium.markers[index].compactTime);
    assert.equal(label.index, index);
    const half = label.width / 2;
    assert.ok(label.x - half >= 0);
    assert.ok(label.x + half <= medium.width);
    assert.ok(label.y < medium.height);
    assert.ok(label.y > medium.plot.top);
  });

  // Narrow card at the 180 px minimum: three rows are still not enough for
  // every label, so the drop-only-on-collision fallback kicks in.
  const narrow = build({ width: 180 });
  assert.equal(narrow.width, MIN_CHART_WIDTH);
  assert.equal(new Set(narrow.timeLabels.map((label) => label.row)).size, 3);
  assert.ok(narrow.timeLabels.some((label) => label.visible));
  assert.ok(narrow.timeLabels.some((label) => !label.visible));
  const rows = new Map<number, typeof narrow.timeLabels>();
  for (const label of narrow.timeLabels) {
    if (!label.visible) continue;
    const list = rows.get(label.row) ?? [];
    list.push(label);
    rows.set(label.row, list);
    const half = label.width / 2;
    assert.ok(label.x - half >= -0.001);
    assert.ok(label.x + half <= narrow.width + 0.001);
  }
  for (const list of rows.values()) {
    const sorted = [...list].sort((a, b) => a.x - b.x);
    for (let i = 1; i < sorted.length; i += 1) {
      const previous = sorted[i - 1];
      const current = sorted[i];
      assert.ok(
        current.x - current.width / 2 >= previous.x + previous.width / 2 + 3 - 1e-6,
        'visible labels in the same row must not overlap'
      );
    }
  }

  // Extreme density at the minimum width triggers the drop-only-on-overlap
  // fallback: some labels become invisible while the visible ones stay clean.
  const window = aucklandWindow();
  const denseEvents: TideEvent[] = [];
  for (let i = 0; i < 36; i += 1) {
    denseEvents.push({
      time: window.start + i * 2 * 3_600_000 + 15 * 60_000,
      height: i % 2 === 0 ? -0.8 : 2.2,
      type: i % 2 === 0 ? 'low' : 'high',
    });
  }
  const dense = build({ width: 180 }, makeForecast({ events: denseEvents, window }));
  assert.equal(dense.timeLabels.length, 36);
  assert.ok(dense.timeLabels.some((label) => !label.visible));
  assert.ok(dense.timeLabels.some((label) => label.visible));
  const denseRows = new Map<number, typeof dense.timeLabels>();
  for (const label of dense.timeLabels) {
    if (!label.visible) continue;
    const list = denseRows.get(label.row) ?? [];
    list.push(label);
    denseRows.set(label.row, list);
  }
  for (const list of denseRows.values()) {
    const sorted = [...list].sort((a, b) => a.x - b.x);
    for (let i = 1; i < sorted.length; i += 1) {
      assert.ok(
        sorted[i].x - sorted[i].width / 2 >=
          sorted[i - 1].x + sorted[i - 1].width / 2 + 3 - 1e-6
      );
    }
  }

  // Disabling times removes labels and frees vertical space for the plot.
  const hidden = build({ showTimes: false });
  assert.deepEqual(hidden.timeLabels, []);
  assert.ok(hidden.plot.height > medium.plot.height);
  assert.ok(hidden.plot.bottom === hidden.height - 14);
  assert.equal(renderTideChartSvg(hidden).includes('<text class="vt-time-label"'), false);
});

test('day headings shrink from full to short to day-only at narrow widths', () => {
  const wide = build({ width: 900 });
  assert.deepEqual(
    wide.dayBands.map((band) => [band.heading, band.variant]),
    [
      ['MON 28 DEC', 'full'],
      ['TUE 29 DEC', 'full'],
      ['WED 30 DEC', 'full'],
    ]
  );
  assert.deepEqual(wide.dayBands.map((band) => band.key), ['2026-12-28', '2026-12-29', '2026-12-30']);

  const narrow = build({ width: 180 });
  for (const band of narrow.dayBands) {
    assert.ok(band.variant === 'short' || band.variant === 'day');
    assert.ok(band.heading.length >= 2);
    const half = estimateTextWidth(band.heading, narrow.fonts.heading) / 2;
    assert.ok(band.headingX - half >= 0);
    assert.ok(band.headingX + half <= narrow.width);
  }

  // Headings are inferred from local midnights, even if a 25-hour day occurs.
  const dstWindow = aucklandWindow(Date.UTC(2026, 3, 4, 12, 0, 0));
  const dstForecast = makeForecast({
    now: Date.UTC(2026, 3, 4, 12, 0, 0),
    window: dstWindow,
    events: [
      { time: dstWindow.start + 60_000, height: 0.2, type: 'low' },
      { time: dstWindow.start + 6 * 3_600_000, height: 3.1, type: 'high' },
      { time: dstWindow.start + 12 * 3_600_000, height: 0.4, type: 'low' },
      { time: dstWindow.start + 19 * 3_600_000, height: 3.0, type: 'high' },
      { time: dstWindow.start + 25 * 3_600_000, height: 0.5, type: 'low' },
    ],
  });
  const dstModel = build({}, dstForecast);
  assert.deepEqual(
    dstModel.dayBands.map((band) => band.key),
    ['2026-04-05', '2026-04-06', '2026-04-07']
  );
  // The first (25-hour) day is wider than the following 24-hour days.
  const firstWidth = dstModel.dayBands[0].x1 - dstModel.dayBands[0].x0;
  const secondWidth = dstModel.dayBands[1].x1 - dstModel.dayBands[1].x0;
  assert.ok(firstWidth > secondWidth);
});

test('selecting one, two or seven days changes the window bands and markers', () => {
  const oneWindow = aucklandWindow(NOW, 1);
  const one = build({}, makeForecast({ window: oneWindow }));
  assert.equal(one.window.end, oneWindow.end);
  assert.deepEqual(one.dayBands.map((band) => band.key), ['2026-12-28']);
  assert.equal(one.markers.length, 4);
  assert.equal(one.markers[0].event.time, Date.parse('2026-12-27T16:21:00Z'));
  assert.equal(one.markers[3].event.time, Date.parse('2026-12-28T10:49:00Z'));

  const twoWindow = aucklandWindow(NOW, 2);
  const two = build({}, makeForecast({ window: twoWindow }));
  assert.deepEqual(two.dayBands.map((band) => band.key), ['2026-12-28', '2026-12-29']);
  assert.equal(two.markers.length, 7);
  assert.equal(two.markers[0].fullTime, '5:21 AM');
  assert.equal(two.markers[6].fullTime, '6:11 PM');
  assert.equal(two.markers[6].event.time, Date.parse('2026-12-29T05:11:00Z'));

  const sevenWindow = aucklandWindow(NOW, 7);
  const seven = build({}, makeForecast({ window: sevenWindow }));
  assert.deepEqual(
    seven.dayBands.map((band) => band.key),
    ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']
  );
  assert.equal(seven.markers.length, fixtureEvents().length - 2);
  for (const band of seven.dayBands) {
    assert.ok(band.x1 > band.x0, 'every selected day gets horizontal space');
    assert.ok(band.headingX >= 0 && band.headingX <= seven.width);
  }
  const totalBandWidth = seven.dayBands.reduce((sum, band) => sum + (band.x1 - band.x0), 0);
  approx(totalBandWidth, seven.plot.width);
  const lastBand = seven.dayBands[seven.dayBands.length - 1];
  const lastMarker = seven.markers[seven.markers.length - 1];
  assert.ok(lastBand.x1 > lastMarker.x);
});

test('optional height labels stay inside the plot and avoid each other', () => {
  const hidden = build({ showHeights: false });
  assert.deepEqual(hidden.heightLabels, []);
  assert.equal(renderTideChartSvg(hidden).includes('<text class="vt-height-label"'), false);

  const shown = build({ showHeights: true, height: 220 });
  assert.equal(shown.heightLabels.length, shown.markers.length);
  for (const label of shown.heightLabels) {
    assert.ok(label.x >= shown.plot.left);
    assert.ok(label.x <= shown.plot.right);
    assert.ok(label.y >= shown.plot.top - 1);
    assert.ok(label.y <= shown.plot.bottom + 1);
    assert.match(label.text, /^-?\d+\.\d{2} m$/);
  }
  const visible = shown.heightLabels.filter((label) => label.visible);
  assert.ok(visible.length > 0);
  assert.ok(visible.length <= shown.heightLabels.length);
  for (let i = 0; i < visible.length; i += 1) {
    for (let j = i + 1; j < visible.length; j += 1) {
      const a = visible[i];
      const b = visible[j];
      const aWidth = estimateTextWidth(a.text, shown.fonts.height);
      const bWidth = estimateTextWidth(b.text, shown.fonts.height);
      const overlap =
        Math.abs(a.x - b.x) < (aWidth + bWidth) / 2 + 2 &&
        Math.abs(a.y - b.y) < shown.fonts.height + 1;
      assert.equal(overlap, false, 'visible height labels should not overlap');
    }
  }
  // The rendered SVG includes only visible height labels.
  const svg = renderTideChartSvg(shown);
  assert.equal((svg.match(/class="vt-height-label"/g) ?? []).length, visible.length);
});

test('chart width and height are clamped and resizing changes geometry', () => {
  const tiny = build({ width: 20 });
  assert.equal(tiny.width, MIN_CHART_WIDTH);
  assert.ok(tiny.plot.width >= 40);
  assert.ok(tiny.plot.height >= 20);

  const fallback = build({ width: Number.NaN, height: Number.NaN });
  assert.equal(fallback.width, 600);
  assert.equal(fallback.height, 164);

  const wider = build({ width: 900 });
  assert.ok(wider.plot.width > build({ width: 400 }).plot.width);
  assert.equal(wider.height, 164);

  const taller = build({ height: 260 });
  assert.equal(taller.height, 260);
  assert.ok(taller.plot.height > build().plot.height);
  assert.ok(taller.ticks.length >= build().ticks.length);

  // ViewBox follows measured width so one SVG unit maps to ~one CSS pixel.
  const svg = renderTideChartSvg(wider);
  assert.ok(svg.includes(`viewBox="0 0 900 164"`));
  assert.ok(svg.includes('preserveAspectRatio="none"'));
  assert.ok(svg.includes('width="100%"'));
  assert.ok(svg.includes('height="164"'));
});

test('renderTideChartSvg produces complete, accessible, escaped markup', () => {
  const model = build({ showHeights: true });
  const svg = renderTideChartSvg(model);

  assert.ok(svg.startsWith('<svg class="vt-chart-svg"'));
  assert.ok(svg.endsWith('</svg>'));
  assert.ok(svg.includes('role="group"'));
  assert.ok(svg.includes('<clipPath id="vt-plot-clip">'));
  assert.ok(svg.includes('fill="url(#vt-area-gradient)"'));
  assert.ok(svg.includes('class="vt-plot-bg"'));
  assert.ok(svg.includes('class="vt-curve"'));
  assert.ok(svg.includes(`d="${model.curvePath}"`));
  assert.ok(svg.includes('class="vt-plot-border"'));
  assert.ok(svg.includes('class="vt-day-divider"'));

  // Grid lines only for interior ticks; labels for every tick.
  assert.equal((svg.match(/class="vt-grid-line"/g) ?? []).length, model.ticks.length - 2);
  assert.equal((svg.match(/class="vt-axis-label"/g) ?? []).length, model.ticks.length);
  for (const tick of model.ticks) {
    assert.ok(svg.includes(`>${tick.label}</text>`));
  }

  // Headings, time labels and guides.
  for (const band of model.dayBands) {
    assert.ok(svg.includes(`>${band.heading}</text>`));
  }
  assert.equal((svg.match(/class="vt-time-label"/g) ?? []).length, 11);
  assert.equal((svg.match(/class="vt-event-guide"/g) ?? []).length, model.markers.length);

  // One keyboard-focusable marker per real in-window event.
  assert.equal((svg.match(/class="vt-marker /g) ?? []).length, 11);
  assert.equal((svg.match(/tabindex="0"/g) ?? []).length, 11);
  assert.equal((svg.match(/class="vt-marker-hit"/g) ?? []).length, 11);
  assert.equal((svg.match(/class="vt-marker-dot"/g) ?? []).length, 11);
  assert.equal((svg.match(/data-index="/g) ?? []).length, 11);
  assert.equal((svg.match(/vt-marker--high/g) ?? []).length, 5);
  assert.equal((svg.match(/vt-marker--low/g) ?? []).length, 6);
  assert.ok(svg.includes('aria-label="High tide, Monday, December 28, 2026, 11:32 AM, height 1.49 m"'));
  assert.ok(svg.includes('aria-label="Low tide, Tuesday, December 29, 2026, 5:57 AM, height -1.47 m"'));
  assert.ok(svg.includes('data-index="0"'));
  assert.ok(svg.includes('data-index="10"'));
  assert.equal(svg.includes('data-index="11"'), false);

  // ids referenced by url(#...) exist in the same SVG.
  assert.equal((svg.match(/id="vt-plot-clip"/g) ?? []).length, 1);
  assert.equal((svg.match(/id="vt-area-gradient"/g) ?? []).length, 1);

  // Escaping: an aria label containing markup cannot break out of the attribute.
  const xss = buildTideChartModel(makeForecast(), {
    ...BASE_OPTIONS,
    ariaLabel: '"><script>alert("x")</script><img src=x onerror=alert(1)>',
  });
  const xssSvg = renderTideChartSvg(xss);
  assert.equal(xssSvg.includes('<script>'), false);
  assert.equal(xssSvg.includes('<img'), false);
  assert.ok(xssSvg.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'));
  assert.ok(xssSvg.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('model generation is deterministic and supports partial-day windows with 5-minute events', () => {
  const first = build();
  const second = build();
  assert.deepEqual(first, second);
  assert.equal(first.ariaLabel, 'Tide forecast chart');
  assert.equal(hashString(first.curvePath), hashString(second.curvePath));

  // Many closely spaced events still yield a valid chart and bounded labels.
  const window = aucklandWindow();
  const events: TideEvent[] = [];
  for (let i = 0; i < 36; i += 1) {
    events.push({
      time: window.start + i * 2 * 3_600_000 + 15 * 60_000,
      height: i % 2 === 0 ? -0.8 : 2.2,
      type: i % 2 === 0 ? 'low' : 'high',
    });
  }
  const dense = build({ width: 340, showHeights: true }, makeForecast({ events, window }));
  assert.equal(dense.markers.length, 36);
  assert.ok(new Set(dense.timeLabels.map((label) => label.row)).size <= 3);
  assert.ok(dense.timeLabels.some((label) => label.visible));
});
