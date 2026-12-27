/**
 * Pure SVG chart model and renderer for the three-day tide forecast.
 *
 * The x axis is real elapsed time across the full forecast window
 * [start, end), so uneven gaps between high and low tides appear at their true
 * positions. The tide curve is made of cubic Bézier segments whose control
 * points sit horizontally level with each extremum, giving every real high and
 * low a rounded peak or trough with zero slope.
 *
 * Only real Stormglass events become markers, labels and tooltips. When a real
 * event falls near an edge of the window, periodic synthetic extrema outside
 * the window are added to the path so the curve reaches both edges; those
 * helper anchors are never drawn as events.
 */

import type {
  ForecastWindow,
  TideEvent,
  TideForecast,
  TideType,
} from './types';
import {
  escapeHtml,
  formatAxisHeight,
  formatDayHeading,
  formatFullDate,
  formatHeightMetres,
  formatTimeCompact,
  formatTimeFull,
  type DayHeadingVariant,
  type FormatContext,
} from './tide-utils';

export const BEZIER_TENSION = 0.36;
export const MIN_CHART_WIDTH = 180;
const DEFAULT_CHART_WIDTH = 600;
const PLOT_TOP = 27;
const PLOT_RADIUS = 5;

export interface ChartRenderOptions {
  width: number;
  /** Total SVG height, including day headings and time labels. */
  height: number;
  showHeights: boolean;
  showTimes: boolean;
  locale: string;
  timezone: string;
  hour12: boolean;
  ariaLabel?: string;
}

export interface ChartAnchor {
  time: number;
  height: number;
  x: number;
  y: number;
  synthetic: boolean;
}

export interface ChartTick {
  value: number;
  y: number;
  label: string;
}

export interface ChartDayBand {
  key: string;
  start: number;
  end: number;
  x0: number;
  x1: number;
  heading: string;
  headingX: number;
  variant: DayHeadingVariant;
}

export interface ChartMarker {
  index: number;
  event: TideEvent;
  x: number;
  y: number;
  type: TideType;
  compactTime: string;
  fullTime: string;
  heightText: string;
  typeLabel: string;
  typeUpper: string;
  ariaLabel: string;
}

export interface ChartTimeLabel {
  index: number;
  x: number;
  y: number;
  row: number;
  text: string;
  width: number;
  visible: boolean;
}

export interface ChartHeightLabel {
  index: number;
  x: number;
  y: number;
  text: string;
  visible: boolean;
}

export interface HeightScale {
  min: number;
  max: number;
  step: number;
  decimals: number;
  ticks: Array<{ value: number; label: string }>;
}

export interface TideChartModel {
  width: number;
  height: number;
  plot: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
  fonts: {
    tick: number;
    heading: number;
    axis: number;
    height: number;
  };
  window: ForecastWindow;
  anchors: ChartAnchor[];
  markers: ChartMarker[];
  ticks: ChartTick[];
  dayBands: ChartDayBand[];
  timeLabels: ChartTimeLabel[];
  heightLabels: ChartHeightLabel[];
  curvePath: string;
  areaPath: string;
  ariaLabel: string;
}

const DEFAULT_ARIA_LABEL = 'Three day tide forecast chart';

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function pathNumber(value: number): string {
  return String(round2(value));
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) {
    return (min + max) / 2;
  }
  return Math.min(max, Math.max(min, value));
}

/** Viewport-independent width estimate used to avoid text collisions. */
export function estimateTextWidth(text: string, fontSize: number): number {
  return Math.max(0, text.length) * fontSize * 0.6 + 1;
}

/**
 * Real events that fall inside the requested half-open [start, end) window,
 * sorted chronologically. Synthetic edge anchors are never included.
 */
export function filterEventsForWindow(
  events: TideEvent[],
  window: ForecastWindow
): TideEvent[] {
  return events
    .filter(
      (event) =>
        Number.isFinite(event.time) &&
        Number.isFinite(event.height) &&
        event.time >= window.start &&
        event.time < window.end
    )
    .slice()
    .sort((a, b) => a.time - b.time || a.type.localeCompare(b.type));
}

function synthetic(height: number, time: number): ChartAnchor {
  return { time, height, x: 0, y: 0, synthetic: true };
}

/**
 * Extend real events with periodic synthetic neighbours beyond both edges of
 * the window. Heights come from the real neighbouring extremum so the helper
 * anchors always stay inside the real data range.
 *
 * `events` must be the visible, chronologically sorted real events.
 */
export function buildCurveAnchors(
  events: TideEvent[],
  window: ForecastWindow
): ChartAnchor[] {
  const real: ChartAnchor[] = events.map((event) => ({
    time: event.time,
    height: event.height,
    x: 0,
    y: 0,
    synthetic: false,
  }));
  if (real.length === 0) {
    return [];
  }

  // A single extremum cannot define a wave; draw a level line through it so
  // the marker is still on the curve and both plot edges are covered.
  if (real.length === 1) {
    const only = real[0];
    const anchors: ChartAnchor[] = [];
    if (only.time > window.start) {
      anchors.push(synthetic(only.height, window.start));
    }
    anchors.push(only);
    if (only.time < window.end) {
      anchors.push(synthetic(only.height, window.end));
    }
    return anchors;
  }

  const first = real[0];
  const second = real[1];
  const beforeLast = real[real.length - 2];
  const last = real[real.length - 1];
  const leftStep = Math.max(1, second.time - first.time);
  const rightStep = Math.max(1, last.time - beforeLast.time);

  const left: ChartAnchor[] = [];
  if (first.time > window.start) {
    let k = 1;
    // The periodic extension alternates between the first two heights.
    for (;;) {
      const time = first.time - k * leftStep;
      const height = k % 2 === 1 ? second.height : first.height;
      left.unshift(synthetic(height, time));
      if (time <= window.start) {
        break;
      }
      if (k >= 16) {
        const nextK = k + 1;
        left.unshift(
          synthetic(
            nextK % 2 === 1 ? second.height : first.height,
            window.start
          )
        );
        break;
      }
      k += 1;
    }
  }

  const right: ChartAnchor[] = [];
  if (last.time < window.end) {
    let k = 1;
    for (;;) {
      const time = last.time + k * rightStep;
      const height = k % 2 === 1 ? beforeLast.height : last.height;
      right.push(synthetic(height, time));
      if (time >= window.end) {
        break;
      }
      if (k >= 16) {
        const nextK = k + 1;
        right.push(
          synthetic(
            nextK % 2 === 1 ? beforeLast.height : last.height,
            window.end
          )
        );
        break;
      }
      k += 1;
    }
  }

  return [...left, ...real, ...right];
}

/**
 * SVG paths for a zero-slope cubic Bézier wave and the filled area below it.
 */
export function buildCurvePaths(
  anchors: Array<{ x: number; y: number }>,
  baseline: number
): { curvePath: string; areaPath: string } {
  if (anchors.length === 0) {
    return { curvePath: '', areaPath: '' };
  }
  const first = anchors[0];
  const last = anchors[anchors.length - 1];
  let curve = `M ${pathNumber(first.x)} ${pathNumber(first.y)}`;
  for (let i = 1; i < anchors.length; i += 1) {
    const a = anchors[i - 1];
    const b = anchors[i];
    const dx = b.x - a.x;
    const c1x = a.x + dx * BEZIER_TENSION;
    const c2x = b.x - dx * BEZIER_TENSION;
    curve += ` C ${pathNumber(c1x)} ${pathNumber(a.y)} ${pathNumber(c2x)} ${pathNumber(b.y)} ${pathNumber(b.x)} ${pathNumber(b.y)}`;
  }
  const areaStart = `M ${pathNumber(first.x)} ${pathNumber(baseline)} L ${pathNumber(first.x)} ${pathNumber(first.y)}`;
  const firstCurve = curve.indexOf(' C ');
  const curveCommands = firstCurve === -1 ? '' : curve.slice(firstCurve);
  const areaEnd = ` L ${pathNumber(last.x)} ${pathNumber(baseline)} Z`;
  return {
    curvePath: curve,
    areaPath: `${areaStart}${curveCommands}${areaEnd}`,
  };
}

const NICE_MANTISSAS = [1, 2, 2.5, 5];

function niceSteps(): number[] {
  const steps: number[] = [];
  for (let exponent = -3; exponent <= 4; exponent += 1) {
    const magnitude = 10 ** exponent;
    for (const mantissa of NICE_MANTISSAS) {
      steps.push(mantissa * magnitude);
    }
  }
  return steps;
}

const NICE_STEPS = niceSteps();

function decimalsForStep(step: number): number {
  for (let decimals = 0; decimals <= 4; decimals += 1) {
    const factor = 10 ** decimals;
    if (Math.abs(Math.round(step * factor) / factor - step) < 1e-8) {
      return decimals;
    }
  }
  return 4;
}

/**
 * Pick clean, dynamic metre-axis bounds and ticks that contain every real
 * event with a little breathing room. Tick count adapts to the plot height.
 */
export function computeHeightScale(
  dataMin: number,
  dataMax: number,
  plotHeight: number,
  locale: string
): HeightScale {
  let min = Number.isFinite(dataMin) ? dataMin : 0;
  let max = Number.isFinite(dataMax) ? dataMax : 1;
  if (max < min) {
    [min, max] = [max, min];
  }
  const rawSpan = max - min;
  const effectiveSpan = rawSpan < 0.2 ? 0.2 : rawSpan;
  const pad = effectiveSpan * 0.08;
  const lo = min - pad;
  const hi = max + pad;

  const maxTicks = plotHeight >= 190 ? 5 : plotHeight >= 138 ? 4 : 3;
  let best: {
    step: number;
    axisMin: number;
    axisMax: number;
    count: number;
    excess: number;
  } | null = null;

  for (const step of NICE_STEPS) {
    if (step <= 0 || !Number.isFinite(step)) {
      continue;
    }
    // Snap to a tick if the padded bound is already within 4% of one. This
    // avoids a huge empty band when data sits just above zero.
    const tolerance = step * 0.04;
    let axisMin = Math.floor((lo + tolerance) / step) * step;
    let axisMax = Math.ceil((hi - tolerance) / step) * step;
    if (axisMin > min) {
      axisMin = Math.floor(lo / step) * step;
    }
    if (axisMax < max) {
      axisMax = Math.ceil(hi / step) * step;
    }
    if (!(axisMax > axisMin)) {
      continue;
    }
    const count = Math.round((axisMax - axisMin) / step) + 1;
    if (count < 3 || count > maxTicks) {
      continue;
    }
    const excess = axisMax - axisMin - (hi - lo);
    if (
      !best ||
      excess < best.excess - 1e-9 ||
      (Math.abs(excess - best.excess) <= 1e-9 && step < best.step)
    ) {
      best = { step, axisMin, axisMax, count, excess };
    }
  }

  let axisMin: number;
  let axisMax: number;
  let step: number;
  let count: number;
  if (best) {
    axisMin = best.axisMin;
    axisMax = best.axisMax;
    step = best.step;
    count = best.count;
  } else {
    axisMin = lo;
    axisMax = hi;
    step = (hi - lo) / 2;
    count = 3;
  }

  const decimals = decimalsForStep(step);
  const ticks: Array<{ value: number; label: string }> = [];
  for (let i = 0; i < count; i += 1) {
    const raw = axisMin + i * step;
    const value = Math.abs(raw) < step * 1e-7 ? 0 : raw;
    ticks.push({
      value,
      label: formatAxisHeight(value, locale, decimals),
    });
  }

  return {
    min: axisMin,
    max: axisMax,
    step,
    decimals,
    ticks,
  };
}

function makeDayBands(
  forecast: TideForecast,
  width: number,
  xForTime: (time: number) => number,
  headingFontSize: number,
  locale: string,
  timezone: string
): ChartDayBand[] {
  return forecast.window.days.map((day) => {
    const x0 = xForTime(day.start);
    const x1 = xForTime(day.end);
    const available = Math.max(0, x1 - x0 - 8);
    const variants: DayHeadingVariant[] = ['full', 'short', 'day'];
    let variant: DayHeadingVariant = 'day';
    let heading = '';
    for (const candidate of variants) {
      const text = formatDayHeading(day.start, timezone, locale, candidate);
      if (estimateTextWidth(text, headingFontSize) * 1.06 <= available || candidate === 'day') {
        variant = candidate;
        heading = text;
        break;
      }
    }
    const half = estimateTextWidth(heading, headingFontSize) / 2;
    return {
      key: day.key,
      start: day.start,
      end: day.end,
      x0,
      x1,
      heading,
      headingX: clamp((x0 + x1) / 2, half + 2, width - half - 2),
      variant,
    };
  });
}

interface RawTimeLabel {
  index: number;
  rawX: number;
  text: string;
  width: number;
}

function planTimeLabels(
  raw: RawTimeLabel[],
  width: number,
  rowCount: number,
  height: number
): { labels: ChartTimeLabel[]; rows: number } {
  const labels: ChartTimeLabel[] = [];
  if (rowCount === 0) {
    return { labels, rows: 0 };
  }
  const rowY = (row: number, totalRows: number): number =>
    height - 7 - (totalRows - 1 - row) * 11.5;

  const attempt = (rows: number): { labels: ChartTimeLabel[]; ok: boolean } => {
    const perRow: Array<Array<{ x: number; width: number }>> = Array.from(
      { length: rows },
      () => []
    );
    const result: ChartTimeLabel[] = [];
    let ok = true;
    for (const item of raw) {
      const row = item.index % rows;
      const x = clamp(item.rawX, item.width / 2 + 2, width - item.width / 2 - 2);
      const rowItems = perRow[row];
      const previous = rowItems[rowItems.length - 1];
      const collides =
        previous !== undefined &&
        x - item.width / 2 < previous.x + previous.width / 2 + 3;
      if (collides) {
        ok = false;
      }
      // Planning fails when anything collides; the last-resort pass keeps
      // only the labels that do not overlap an already accepted label.
      const visible = !collides;
      if (visible) {
        rowItems.push({ x, width: item.width });
      }
      result.push({
        index: item.index,
        x,
        y: rowY(row, rows),
        row,
        text: item.text,
        width: item.width,
        visible,
      });
    }
    return { labels: result, ok };
  };

  for (let rows = 1; rows <= Math.min(3, rowCount); rows += 1) {
    if (rows > rowCount) {
      break;
    }
    const result = attempt(rows);
    if (result.ok) {
      return { labels: result.labels, rows };
    }
  }
  // Last resort for extremely narrow cards: stagger across three rows and
  // omit only labels that would still overlap.
  const fallbackRows = Math.min(3, rowCount);
  return { labels: attempt(fallbackRows).labels, rows: fallbackRows };
}

function planHeightLabels(
  markers: ChartMarker[],
  plot: TideChartModel['plot'],
  fontSize: number
): ChartHeightLabel[] {
  const placed: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];
  const result: ChartHeightLabel[] = markers.map((marker) => {
    const text = marker.heightText;
    const width = estimateTextWidth(text, fontSize);
    const half = width / 2;
    const x = clamp(marker.x, plot.left + half + 1, plot.right - half - 1);
    let y = marker.type === 'high' ? marker.y - 9 : marker.y + 15;
    if (y - fontSize < plot.top + 1) {
      y = marker.y + fontSize + 3;
    }
    if (y > plot.bottom - 2) {
      y = marker.y - 8;
    }
    const box = {
      x0: x - half - 1,
      x1: x + half + 1,
      y0: y - fontSize,
      y1: y + 2,
    };
    const overlaps = placed.some(
      (other) =>
        box.x0 < other.x1 &&
        box.x1 > other.x0 &&
        box.y0 < other.y1 &&
        box.y1 > other.y0
    );
    if (!overlaps) {
      placed.push(box);
    }
    return {
      index: marker.index,
      x,
      y,
      text,
      visible: !overlaps,
    };
  });
  return result;
}

/**
 * Build everything needed to render the chart. Pure: no DOM access, no
 * timers, and no dependency on the browser time zone.
 */
export function buildTideChartModel(
  forecast: TideForecast,
  options: ChartRenderOptions
): TideChartModel {
  const requestedWidth = Number.isFinite(options.width)
    ? Math.round(options.width)
    : DEFAULT_CHART_WIDTH;
  const width = Math.max(MIN_CHART_WIDTH, requestedWidth || DEFAULT_CHART_WIDTH);
  const height = Math.max(120, Math.round(options.height || 164));
  const timezone = options.timezone;
  const locale = options.locale;
  const ctx: FormatContext = {
    locale,
    timezone,
    hour12: options.hour12,
  };

  const visible = filterEventsForWindow(forecast.events, forecast.window);
  if (visible.length === 0) {
    throw new RangeError(
      'Cannot build a tide chart without events inside the forecast window.'
    );
  }

  const compact = width < 330;
  const tickFont = compact ? 9.2 : width < 430 ? 9.8 : 10.5;
  const headingFont = compact ? 10 : width < 430 ? 10.8 : 11.8;
  const axisFont = compact ? 9.2 : width < 430 ? 9.8 : 10.5;
  const heightFont = compact ? 8.8 : 9.6;
  const left = compact ? 34 : width < 430 ? 39 : 44;
  const right = compact ? 6 : width < 430 ? 9 : 12;

  const windowSpan = Math.max(1, forecast.window.end - forecast.window.start);
  const plotWidthForLabels = width - left - right;
  const rawX = (time: number): number =>
    left + ((time - forecast.window.start) / windowSpan) * plotWidthForLabels;

  const rawTimeLabels: RawTimeLabel[] = options.showTimes
    ? visible.map((event, index) => {
        const text = formatTimeCompact(event.time, ctx);
        return {
          index,
          rawX: rawX(event.time),
          text,
          width: estimateTextWidth(text, tickFont),
        };
      })
    : [];
  const singleRowFits = (() => {
    if (!options.showTimes) return true;
    let previous: RawTimeLabel | null = null;
    for (const item of rawTimeLabels) {
      const x = clamp(item.rawX, item.width / 2 + 2, width - item.width / 2 - 2);
      if (
        previous &&
        x - item.width / 2 <
          clamp(previous.rawX, previous.width / 2 + 2, width - previous.width / 2 - 2) +
            previous.width / 2 +
            3
      ) {
        return false;
      }
      previous = item;
    }
    return true;
  })();

  let timeRows = 0;
  if (options.showTimes) {
    if (singleRowFits) {
      timeRows = 1;
    } else {
      // Ask the planner with enough rows; it returns the first collision-free
      // row count. The final number of rows sets the bottom margin below.
      timeRows = 3;
    }
  }

  const reserveBottom = (rows: number): number =>
    rows === 0 ? 14 : 21 + (rows - 1) * 12;

  // Determine the actual row count first with a trial plot; x positions do
  // not depend on y geometry, so the chosen rows are final.
  let planned = planTimeLabels(rawTimeLabels, width, timeRows, height);
  let rows = planned.rows;
  if (rows > 1) {
    // Re-run with exactly the chosen row count so labels use final baselines.
    planned = planTimeLabels(rawTimeLabels, width, rows, height);
  }
  const bottomMargin = reserveBottom(rows);

  const plot = {
    left,
    top: PLOT_TOP,
    right: width - right,
    bottom: height - bottomMargin,
    width: Math.max(40, width - left - right),
    height: Math.max(20, height - PLOT_TOP - bottomMargin),
  };

  const xForTime = (time: number): number =>
    plot.left +
    ((time - forecast.window.start) / windowSpan) * plot.width;

  const heights = visible.map((event) => event.height);
  const dataMin = Math.min(...heights);
  const dataMax = Math.max(...heights);
  const scale = computeHeightScale(dataMin, dataMax, plot.height, locale);
  const scaleSpan = Math.max(1e-9, scale.max - scale.min);
  const yForHeight = (value: number): number =>
    plot.top + ((scale.max - value) / scaleSpan) * plot.height;

  const ticks: ChartTick[] = scale.ticks.map((tick) => ({
    value: tick.value,
    y: yForHeight(tick.value),
    label: tick.label,
  }));

  const rawAnchors = buildCurveAnchors(visible, forecast.window);
  const anchors: ChartAnchor[] = rawAnchors.map((anchor) => ({
    ...anchor,
    x: xForTime(anchor.time),
    y: yForHeight(anchor.height),
  }));
  const { curvePath, areaPath } = buildCurvePaths(anchors, plot.bottom);

  const dayBands = makeDayBands(
    forecast,
    width,
    xForTime,
    headingFont,
    locale,
    timezone
  );

  const markers: ChartMarker[] = visible.map((event, index) => {
    const typeLabel = event.type === 'high' ? 'High tide' : 'Low tide';
    const compactTime = formatTimeCompact(event.time, ctx);
    const fullTime = formatTimeFull(event.time, ctx);
    const heightText = formatHeightMetres(event.height, locale, 2);
    const dayText = formatFullDate(event.time, timezone, locale);
    return {
      index,
      event,
      x: xForTime(event.time),
      y: yForHeight(event.height),
      type: event.type,
      compactTime,
      fullTime,
      heightText,
      typeLabel,
      typeUpper: event.type === 'high' ? 'HIGH TIDE' : 'LOW TIDE',
      ariaLabel: `${typeLabel}, ${dayText}, ${fullTime}, height ${heightText}`,
    };
  });

  const timeLabels: ChartTimeLabel[] = planned.labels.map((label) => ({
    ...label,
    y: rows === 0 ? height - 7 : height - 7 - (rows - 1 - label.row) * 11.5,
  }));

  const heightLabels = options.showHeights
    ? planHeightLabels(markers, plot, heightFont)
    : [];

  return {
    width,
    height,
    plot,
    fonts: {
      tick: tickFont,
      heading: headingFont,
      axis: axisFont,
      height: heightFont,
    },
    window: forecast.window,
    anchors,
    markers,
    ticks,
    dayBands,
    timeLabels,
    heightLabels,
    curvePath,
    areaPath,
    ariaLabel: options.ariaLabel || DEFAULT_ARIA_LABEL,
  };
}

/**
 * Render the chart model as an SVG string. Text nodes and attribute values
 * are escaped; all user-supplied copy is rendered outside this function.
 */
export function renderTideChartSvg(model: TideChartModel): string {
  const { width, height, plot } = model;
  const clipRect = `x="${pathNumber(plot.left)}" y="${pathNumber(plot.top)}" width="${pathNumber(plot.width)}" height="${pathNumber(plot.height)}" rx="${PLOT_RADIUS}"`;

  const gridLines = model.ticks
    .slice(1, -1)
    .map(
      (tick) =>
        `<line class="vt-grid-line" x1="${pathNumber(plot.left)}" x2="${pathNumber(plot.right)}" y1="${pathNumber(tick.y)}" y2="${pathNumber(tick.y)}"/>`
    )
    .join('');

  const axisLabels = model.ticks
    .map((tick) => {
      const y = clamp(tick.y, plot.top + 4, plot.bottom - 4);
      return `<text class="vt-axis-label" x="${pathNumber(plot.left - 6)}" y="${pathNumber(y)}" text-anchor="end" dominant-baseline="middle">${escapeHtml(tick.label)}</text>`;
    })
    .join('');

  const dayHeadings = model.dayBands
    .map(
      (band) =>
        `<text class="vt-day-heading" x="${pathNumber(band.headingX)}" y="14" text-anchor="middle">${escapeHtml(band.heading)}</text>`
    )
    .join('');

  const dayDividers = model.dayBands
    .slice(1)
    .map(
      (band) =>
        `<line class="vt-day-divider" x1="${pathNumber(band.x0)}" x2="${pathNumber(band.x0)}" y1="${pathNumber(plot.top - 5)}" y2="${pathNumber(plot.bottom + 5)}"/>`
    )
    .join('');

  const eventGuides = model.markers
    .map(
      (marker) =>
        `<line class="vt-event-guide" x1="${pathNumber(marker.x)}" x2="${pathNumber(marker.x)}" y1="${pathNumber(marker.y)}" y2="${pathNumber(plot.bottom)}"/>`
    )
    .join('');

  const heightLabels = model.heightLabels
    .filter((label) => label.visible)
    .map(
      (label) =>
        `<text class="vt-height-label" x="${pathNumber(label.x)}" y="${pathNumber(label.y)}" text-anchor="middle">${escapeHtml(label.text)}</text>`
    )
    .join('');

  const timeLabels = model.timeLabels
    .filter((label) => label.visible)
    .map(
      (label) =>
        `<text class="vt-time-label" x="${pathNumber(label.x)}" y="${pathNumber(label.y)}" text-anchor="middle">${escapeHtml(label.text)}</text>`
    )
    .join('');

  const markers = model.markers
    .map(
      (marker) =>
        `<g class="vt-marker vt-marker--${marker.type}" data-index="${marker.index}" tabindex="0" role="button" aria-label="${escapeHtml(marker.ariaLabel)}">` +
        `<circle class="vt-marker-hit" cx="${pathNumber(marker.x)}" cy="${pathNumber(marker.y)}" r="15"/>` +
        `<circle class="vt-marker-ring" cx="${pathNumber(marker.x)}" cy="${pathNumber(marker.y)}" r="8.5"/>` +
        `<circle class="vt-marker-dot" cx="${pathNumber(marker.x)}" cy="${pathNumber(marker.y)}" r="4.4"/>` +
        `</g>`
    )
    .join('');

  const style =
    `height:${height}px;--vt-heading-size:${model.fonts.heading}px;` +
    `--vt-axis-size:${model.fonts.axis}px;--vt-tick-size:${model.fonts.tick}px;` +
    `--vt-height-size:${model.fonts.height}px`;
  return (
    `<svg class="vt-chart-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}" preserveAspectRatio="none" role="group" aria-label="${escapeHtml(model.ariaLabel)}" style="${style}">` +
    `<defs>` +
    `<clipPath id="vt-plot-clip"><rect ${clipRect}/></clipPath>` +
    `<linearGradient id="vt-area-gradient" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" class="vt-stop-top"/>` +
    `<stop offset="100%" class="vt-stop-bottom"/>` +
    `</linearGradient>` +
    `</defs>` +
    `<rect class="vt-plot-bg" x="${pathNumber(plot.left)}" y="${pathNumber(plot.top)}" width="${pathNumber(plot.width)}" height="${pathNumber(plot.height)}" rx="${PLOT_RADIUS}"/>` +
    `<g class="vt-grid" aria-hidden="true">${gridLines}</g>` +
    `<g clip-path="url(#vt-plot-clip)">` +
    `<path class="vt-area" d="${model.areaPath}" fill="url(#vt-area-gradient)"/>` +
    `<path class="vt-curve" d="${model.curvePath}"/>` +
    `</g>` +
    `<g class="vt-guides" aria-hidden="true">${eventGuides}` +
    `<line class="vt-plot-border" x1="${pathNumber(plot.left)}" x2="${pathNumber(plot.right)}" y1="${pathNumber(plot.top)}" y2="${pathNumber(plot.top)}"/>` +
    `<line class="vt-plot-border" x1="${pathNumber(plot.left)}" x2="${pathNumber(plot.right)}" y1="${pathNumber(plot.bottom)}" y2="${pathNumber(plot.bottom)}"/>` +
    `${dayDividers}</g>` +
    `<g class="vt-headings" aria-hidden="true">${dayHeadings}</g>` +
    `<g class="vt-axis" aria-hidden="true">${axisLabels}</g>` +
    `<g class="vt-height-labels" aria-hidden="true">${heightLabels}</g>` +
    `<g class="vt-time-labels" aria-hidden="true">${timeLabels}</g>` +
    `<g class="vt-markers">${markers}</g>` +
    `</svg>`
  );
}
