/**
 * Text view for View Tide.
 *
 * The text view is deliberately independent of the SVG chart. It summarizes
 * the next high and next low tide in the selected forecast window, using the
 * card's resolved time zone, locale and 12/24-hour preference.
 */

import { filterEventsForWindow } from './tide-chart';
import {
  escapeHtml,
  formatFullDate,
  formatHeightMetres,
  formatTimeFull,
  type FormatContext,
} from './tide-utils';
import type { TideEvent, TideForecast } from './types';

export interface TextTideSummary {
  nextHigh: TideEvent | null;
  nextLow: TideEvent | null;
}

/**
 * Pick the first upcoming high tide and first upcoming low tide in the
 * forecast window. Events outside the window and events in the past (relative
 * to `nowMs`) are ignored.
 */
export function buildTextTideModel(
  forecast: TideForecast,
  nowMs: number
): TextTideSummary {
  const upcoming = filterEventsForWindow(forecast.events, forecast.window).filter(
    (event) => event.time >= nowMs
  );
  return {
    nextHigh: upcoming.find((event) => event.type === 'high') ?? null,
    nextLow: upcoming.find((event) => event.type === 'low') ?? null,
  };
}

function textRowHtml(
  kind: 'high' | 'low',
  event: TideEvent | null,
  ctx: FormatContext
): string {
  const label = kind === 'high' ? 'Next high tide' : 'Next low tide';
  const kindHtml = `<div class="vt-text-kind"><span class="vt-text-dot" aria-hidden="true"></span><span>${label}</span></div>`;
  if (!event) {
    return (
      `<div class="vt-text-row vt-text-row--${kind} vt-text-row--empty">` +
      kindHtml +
      `<p class="vt-text-empty">No upcoming ${kind} tide in this forecast window.</p>` +
      `</div>`
    );
  }
  const time = formatTimeFull(event.time, ctx);
  const date = formatFullDate(event.time, ctx.timezone, ctx.locale);
  const height = formatHeightMetres(event.height, ctx.locale, 2);
  const iso = new Date(event.time).toISOString();
  return (
    `<div class="vt-text-row vt-text-row--${kind}">` +
    kindHtml +
    `<div class="vt-text-value">` +
    `<p class="vt-text-when">at <time datetime="${iso}">${escapeHtml(time)}</time> on <time datetime="${iso}">${escapeHtml(date)}</time></p>` +
    `<span class="vt-text-height">${escapeHtml(height)}</span>` +
    `</div>` +
    `</div>`
  );
}

/** Render the accessible text summary markup. All dynamic values are escaped. */
export function renderTextTideHtml(
  forecast: TideForecast,
  nowMs: number,
  ctx: FormatContext,
  name: string
): string {
  const model = buildTextTideModel(forecast, nowMs);
  return (
    `<div class="vt-text-view" role="group" aria-label="${escapeHtml(`${name} tide summary`)}">` +
    textRowHtml('high', model.nextHigh, ctx) +
    textRowHtml('low', model.nextLow, ctx) +
    `</div>`
  );
}
