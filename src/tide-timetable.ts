/**
 * Daily tides timetable for View Tide.
 *
 * The timetable lists every tide record returned by the endpoint response,
 * independent of the configured chart day count. When the timetable option is
 * enabled the card widens the single forecast request to the maximum supported
 * span, while the chart/text view is still limited to `forecast_days`. Records
 * returned by the endpoint outside that window are included too. Events are
 * grouped into local calendar days; the current local day and the tide event
 * nearest the current time are highlighted.
 */

import {
  addCalendarDays,
  escapeHtml,
  formatDayHeading,
  formatHeightMetres,
  formatTimeFull,
  getZonedParts,
  localDateKey,
  localMidnightTimestamp,
  type FormatContext,
} from './tide-utils';
import type { TideEvent, TideForecast } from './types';

export interface TimetableEntry {
  event: TideEvent;
  iso: string;
  timeText: string;
  heightText: string;
  /** True for the single tide event nearest the current time. */
  current: boolean;
}

export interface TimetableDay {
  key: string;
  /** Local date heading, for example "MON 28 DEC". */
  dateText: string;
  start: number;
  end: number;
  isToday: boolean;
  /** Formatted current time when this is today's row, otherwise null. */
  nowText: string | null;
  high: TimetableEntry[];
  low: TimetableEntry[];
}

export interface TideTimetableModel {
  days: TimetableDay[];
  /** Timestamp of the nearest event to `nowMs`, if any. */
  currentEventTime: number | null;
}

function sortEvents(events: TideEvent[]): TideEvent[] {
  return events
    .filter(
      (event) =>
        Number.isFinite(event.time) && Number.isFinite(event.height)
    )
    .slice()
    .sort((a, b) => a.time - b.time || a.type.localeCompare(b.type));
}

function findNearestEvent(events: TideEvent[], nowMs: number): TideEvent | null {
  if (events.length === 0) {
    return null;
  }
  // Only highlight a current-time event when the available endpoint records
  // actually span the current instant.
  const first = events[0];
  const last = events[events.length - 1];
  if (nowMs < first.time || nowMs > last.time) {
    return null;
  }
  let nearest = events[0];
  let nearestDistance = Math.abs(nearest.time - nowMs);
  for (const event of events.slice(1)) {
    const distance = Math.abs(event.time - nowMs);
    if (distance < nearestDistance) {
      nearest = event;
      nearestDistance = distance;
    } else if (distance === nearestDistance) {
      // At an exact midpoint between two tides, prefer the upcoming one.
      const nearestIsPast = nearest.time < nowMs;
      const candidateIsUpcoming = event.time >= nowMs;
      if (nearestIsPast && candidateIsUpcoming) {
        nearest = event;
      }
    }
  }
  return nearest;
}

/** Group all returned tide events by local calendar day and mark the current one. */
export function buildTideTimetableModel(
  forecast: TideForecast,
  nowMs: number,
  ctx: FormatContext
): TideTimetableModel {
  const events = sortEvents(forecast.events);
  const currentEvent = findNearestEvent(events, nowMs);
  const currentEventTime = currentEvent ? currentEvent.time : null;
  const todayKey = localDateKey(nowMs, ctx.timezone);

  const makeEntry = (event: TideEvent): TimetableEntry => ({
    event,
    iso: new Date(event.time).toISOString(),
    timeText: formatTimeFull(event.time, ctx),
    heightText: formatHeightMetres(event.height, ctx.locale, 2),
    current: currentEventTime !== null && event.time === currentEventTime,
  });

  const days: TimetableDay[] = [];
  if (events.length > 0) {
    const firstDate = getZonedParts(events[0].time, ctx.timezone);
    const lastKey = localDateKey(
      events[events.length - 1].time,
      ctx.timezone
    );
    let cursor = {
      year: firstDate.year,
      month: firstDate.month,
      day: firstDate.day,
    };
    // Guard against malformed responses with an implausibly large time span.
    const MAX_DAY_ROWS = 366;
    for (let count = 0; count < MAX_DAY_ROWS; count += 1) {
      const key = [
        cursor.year,
        String(cursor.month).padStart(2, '0'),
        String(cursor.day).padStart(2, '0'),
      ].join('-');
      if (key > lastKey) {
        break;
      }
      const start = localMidnightTimestamp(
        cursor.year,
        cursor.month,
        cursor.day,
        ctx.timezone
      );
      cursor = addCalendarDays(cursor.year, cursor.month, cursor.day, 1);
      const end = localMidnightTimestamp(
        cursor.year,
        cursor.month,
        cursor.day,
        ctx.timezone
      );
      const dayEvents = events.filter(
        (event) => event.time >= start && event.time < end
      );
      const isToday = key === todayKey;
      days.push({
        key,
        dateText: formatDayHeading(start, ctx.timezone, ctx.locale, 'full'),
        start,
        end,
        isToday,
        nowText: isToday ? formatTimeFull(nowMs, ctx) : null,
        high: dayEvents
          .filter((event) => event.type === 'high')
          .map(makeEntry),
        low: dayEvents
          .filter((event) => event.type === 'low')
          .map(makeEntry),
      });
      if (key === lastKey) {
        break;
      }
    }
  }

  return { days, currentEventTime };
}

function entryHtml(entry: TimetableEntry): string {
  const currentClass = entry.current
    ? ' vt-timetable-entry--current'
    : '';
  const currentAttr = entry.current ? ' aria-current="time"' : '';
  return (
    `<span class="vt-timetable-entry${currentClass}"${currentAttr}>` +
    `<time class="vt-timetable-time" datetime="${escapeHtml(entry.iso)}">${escapeHtml(entry.timeText)}</time>` +
    `<span class="vt-timetable-height">${escapeHtml(entry.heightText)}</span>` +
    `</span>`
  );
}

function cellHtml(entries: TimetableEntry[]): string {
  if (entries.length === 0) {
    return `<span class="vt-timetable-empty">—</span>`;
  }
  return entries.map(entryHtml).join('');
}

/** Render the accessible daily timetable markup. All dynamic values are escaped. */
export function renderTideTimetableHtml(
  forecast: TideForecast,
  nowMs: number,
  ctx: FormatContext,
  name: string
): string {
  const model = buildTideTimetableModel(forecast, nowMs, ctx);
  const rows = model.days
    .map((day) => {
      const rowClass = day.isToday
        ? 'vt-timetable-row vt-timetable-row--today'
        : 'vt-timetable-row';
      const currentAttr = day.isToday ? ' aria-current="date"' : '';
      const todayHtml = day.isToday
        ? `<span class="vt-timetable-today">Today</span>` +
          (day.nowText
            ? `<span class="vt-timetable-now">Now ${escapeHtml(day.nowText)}</span>`
            : '')
        : '';
      return (
        `<tr class="${rowClass}" data-day="${escapeHtml(day.key)}"${currentAttr}>` +
        `<th scope="row" class="vt-timetable-date">` +
        `<time datetime="${escapeHtml(day.key)}">${escapeHtml(day.dateText)}</time>` +
        todayHtml +
        `</th>` +
        `<td class="vt-timetable-cell vt-timetable-cell--high">${cellHtml(day.high)}</td>` +
        `<td class="vt-timetable-cell vt-timetable-cell--low">${cellHtml(day.low)}</td>` +
        `</tr>`
      );
    })
    .join('');

  return (
    `<section class="vt-timetable" aria-label="${escapeHtml(`${name} tides timetable`)}">` +
    `<h3 class="vt-timetable-title">Tides timetable</h3>` +
    `<div class="vt-timetable-wrap">` +
    `<table class="vt-timetable-table">` +
    `<thead><tr>` +
    `<th scope="col" class="vt-timetable-col vt-timetable-col--date">Date</th>` +
    `<th scope="col" class="vt-timetable-col vt-timetable-col--high">High</th>` +
    `<th scope="col" class="vt-timetable-col vt-timetable-col--low">Low</th>` +
    `</tr></thead>` +
    `<tbody>${rows}</tbody>` +
    `</table>` +
    `</div>` +
    `</section>`
  );
}
