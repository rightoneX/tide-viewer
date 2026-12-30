/**
 * Time zone, calendar and formatting helpers for View Tide.
 *
 * NIWA timestamps are UTC. The card requests the configured number of local
 * calendar days of the selected coastal location (converted to UTC instants)
 * and formats every timestamp in that location's IANA time zone. All calendar
 * arithmetic here is DST-aware and never relies on the browser's local time
 * zone.
 */

import tzlookup from 'tz-lookup';

import {
  DEFAULT_FORECAST_DAYS,
  MAX_FORECAST_DAYS,
  MIN_FORECAST_DAYS,
  type CalendarDay,
  type ForecastWindow,
  type HassLike,
} from './types';

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export interface FormatContext {
  locale: string;
  timezone: string;
  hour12: boolean;
}

export type DayHeadingVariant = 'full' | 'short' | 'day';

const formatterCache = new Map<string, Intl.DateTimeFormat>();
const numberFormatCache = new Map<string, Intl.NumberFormat>();
const midnightCache = new Map<string, number>();

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Return a canonical, supported BCP 47 locale, falling back to en-US. */
export function normalizeLocale(locale?: string | null): string {
  if (typeof locale === 'string' && locale.trim()) {
    try {
      const [canonical] = Intl.getCanonicalLocales(locale.trim());
      if (canonical) {
        return canonical;
      }
    } catch {
      // Fall through to the default below.
    }
  }
  return 'en-US';
}

/** True when `value` is an IANA time zone understood by this browser. */
export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value.trim() }).format(0);
    return true;
  } catch {
    return false;
  }
}

export function getBrowserTimezone(): string {
  try {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (isValidTimeZone(timezone)) {
      return timezone;
    }
  } catch {
    // Ignore and fall back to UTC.
  }
  return 'UTC';
}

/** Home Assistant's configured time zone, when available and valid. */
export function getHassTimezone(hass?: HassLike | null): string | null {
  const timezone = hass?.config?.time_zone;
  return isValidTimeZone(timezone) ? timezone.trim() : null;
}

/**
 * Determine the display time zone for a coordinate.
 *
 * Priority: explicit override (handled by config), offline coordinate lookup,
 * Home Assistant's configured time zone, then the browser's time zone.
 */
export function detectTimezone(
  latitude: number,
  longitude: number,
  fallback?: string | null
): string {
  try {
    const detected = tzlookup(latitude, longitude);
    if (isValidTimeZone(detected)) {
      return detected;
    }
  } catch {
    // Invalid coordinates or a lookup miss: use the fallback chain.
  }
  if (isValidTimeZone(fallback)) {
    return fallback.trim();
  }
  return getBrowserTimezone();
}

function getDateTimeFormatter(
  timezone: string,
  options: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat {
  const key = `${timezone}|${JSON.stringify(options)}`;
  let formatter = formatterCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone: timezone, ...options });
    formatterCache.set(key, formatter);
  }
  return formatter;
}

/** Wall-clock calendar fields for a UTC instant in `timezone`. */
export function getZonedParts(timestamp: number, timezone: string): ZonedParts {
  const formatter = getDateTimeFormatter(timezone, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const part of formatter.formatToParts(new Date(timestamp))) {
    if (part.type !== 'literal') {
      parts[part.type] = part.value;
    }
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

/** YYYY-MM-DD key for the calendar date of `timestamp` in `timezone`. */
export function localDateKey(timestamp: number, timezone: string): string {
  const p = getZonedParts(timestamp, timezone);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

function numericDateKey(year: number, month: number, day: number): number {
  return year * 10000 + month * 100 + day;
}

function zonedNumericDateKey(timestamp: number, timezone: string): number {
  const p = getZonedParts(timestamp, timezone);
  return numericDateKey(p.year, p.month, p.day);
}

/**
 * UTC epoch milliseconds of the first instant of a local calendar date.
 *
 * A binary search is used instead of offset arithmetic so DST transitions are
 * handled exactly, including zones where midnight itself is skipped (for
 * example America/Santiago) or repeated. In a midnight-gap zone the result is
 * the first valid instant of that date (01:00 local time).
 */
export function localMidnightTimestamp(
  year: number,
  month: number,
  day: number,
  timezone: string
): number {
  const cacheKey = `${timezone}|${year}-${pad2(month)}-${pad2(day)}`;
  const cached = midnightCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const target = numericDateKey(year, month, day);
  const noonUtc = Date.UTC(year, month - 1, day, 12, 0, 0);
  let low = noonUtc - 36 * 60 * 60 * 1000;
  let high = noonUtc + 36 * 60 * 60 * 1000;

  // The local date is monotonic along UTC time for every real-world zone.
  if (zonedNumericDateKey(low, timezone) >= target) {
    const fallback = noonUtc - 14 * 60 * 60 * 1000;
    midnightCache.set(cacheKey, fallback);
    return fallback;
  }
  if (zonedNumericDateKey(high, timezone) < target) {
    const fallback = noonUtc - 12 * 60 * 60 * 1000;
    midnightCache.set(cacheKey, fallback);
    return fallback;
  }

  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (zonedNumericDateKey(mid, timezone) >= target) {
      high = mid;
    } else {
      low = mid;
    }
  }

  midnightCache.set(cacheKey, high);
  return high;
}

/** Calendar-date addition independent of time zones and DST. */
export function addCalendarDays(
  year: number,
  month: number,
  day: number,
  amount: number
): { year: number; month: number; day: number } {
  const date = new Date(Date.UTC(year, month - 1, day + amount, 12, 0, 0));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function makeCalendarDay(
  year: number,
  month: number,
  day: number,
  timezone: string
): CalendarDay {
  const next = addCalendarDays(year, month, day, 1);
  return {
    year,
    month,
    day,
    start: localMidnightTimestamp(year, month, day, timezone),
    end: localMidnightTimestamp(next.year, next.month, next.day, timezone),
    key: `${year}-${pad2(month)}-${pad2(day)}`,
  };
}

/**
 * Consecutive local calendar days beginning with "today" in `timezone`, plus
 * the exclusive UTC end of the last day. Defaults to two days.
 */
export function getForecastWindow(
  nowMs: number,
  timezone: string,
  forecastDays: number = DEFAULT_FORECAST_DAYS
): ForecastWindow {
  const requested = Math.trunc(forecastDays);
  const dayCount = Number.isFinite(requested)
    ? Math.min(MAX_FORECAST_DAYS, Math.max(MIN_FORECAST_DAYS, requested))
    : DEFAULT_FORECAST_DAYS;
  const today = getZonedParts(nowMs, timezone);
  const days: CalendarDay[] = [];
  for (let offset = 0; offset < dayCount; offset += 1) {
    const date = addCalendarDays(today.year, today.month, today.day, offset);
    days.push(makeCalendarDay(date.year, date.month, date.day, timezone));
  }
  return {
    start: days[0].start,
    end: days[dayCount - 1].end,
    days,
  };
}

/**
 * Keep only the first `dayCount` local days of a forecast window, returning
 * the same object when no trimming is needed. Used when the API is asked for
 * a wider window (for example to populate the timetable) while the chart and
 * text summary still show the configured forecast_days.
 */
export function limitForecastWindow(
  window: ForecastWindow,
  dayCount: number
): ForecastWindow {
  if (window.days.length === 0) {
    return window;
  }
  const requested = Math.trunc(dayCount);
  if (!Number.isFinite(requested) || requested >= window.days.length) {
    return window;
  }
  const days = window.days.slice(0, Math.max(1, requested));
  return {
    start: days[0].start,
    end: days[days.length - 1].end,
    days,
  };
}

/** UTC instant of the next local midnight strictly after `timestamp`. */
export function getNextLocalMidnight(timestamp: number, timezone: string): number {
  const p = getZonedParts(timestamp, timezone);
  const next = addCalendarDays(p.year, p.month, p.day, 1);
  return localMidnightTimestamp(next.year, next.month, next.day, timezone);
}

/** Next 00:00 UTC strictly after `timestamp` (daily quota reset). */
export function nextUtcMidnight(timestamp: number): number {
  const date = new Date(timestamp);
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() + 1,
    0,
    0,
    0,
    0
  );
}

export function getHassLanguage(hass?: HassLike | null): string {
  const locale = hass?.locale?.language;
  if (typeof locale === 'string' && locale.trim()) {
    return normalizeLocale(locale);
  }
  if (typeof hass?.language === 'string' && hass.language.trim()) {
    return normalizeLocale(hass.language);
  }
  const navigatorLanguage =
    typeof navigator !== 'undefined' ? navigator.language : 'en-US';
  return normalizeLocale(navigatorLanguage);
}

export function getHassTimeFormat(hass?: HassLike | null): string {
  const format = hass?.locale?.time_format;
  return typeof format === 'string' ? format.trim() : '';
}

/** Whether the user's locale / Home Assistant profile prefers a 12-hour clock. */
export function resolveHour12(locale: string, timeFormat?: string | null): boolean {
  const normalized = (timeFormat || '').toLowerCase().replace(/[\s_-]/g, '');
  if (normalized === '12' || normalized === '12h' || normalized === 'h12' || normalized === 'am/pm') {
    return true;
  }
  if (normalized === '24' || normalized === '24h' || normalized === 'h23' || normalized === 'h24') {
    return false;
  }
  try {
    const options = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions() as Intl.ResolvedDateTimeFormatOptions & {
      hourCycle?: string;
    };
    if (typeof options.hour12 === 'boolean') {
      return options.hour12;
    }
    return options.hourCycle === 'h11' || options.hourCycle === 'h12';
  } catch {
    return true;
  }
}

export function makeFormatContext(
  locale: string,
  timezone: string,
  hour12: boolean
): FormatContext {
  return { locale: normalizeLocale(locale), timezone, hour12 };
}

export function getHassFormatContext(
  hass: HassLike | null | undefined,
  timezone: string
): FormatContext {
  const locale = getHassLanguage(hass);
  const hour12 = resolveHour12(locale, getHassTimeFormat(hass));
  return { locale, timezone, hour12 };
}

function hourOptions(hour12: boolean): Intl.DateTimeFormatOptions {
  return hour12
    ? { hour: 'numeric', minute: '2-digit', hour12: true }
    : { hour: 'numeric', minute: '2-digit', hourCycle: 'h23' };
}

function partsToHourMinute(
  parts: Intl.DateTimeFormatPart[],
  hour12: boolean
): { hour: string; minute: string; period: string; hasPeriod: boolean } {
  let hour = '';
  let minute = '';
  let period = '';
  let hasPeriod = false;
  for (const part of parts) {
    if (part.type === 'hour') hour = part.value;
    else if (part.type === 'minute') minute = part.value;
    else if (part.type === 'dayPeriod') {
      period = part.value;
      hasPeriod = true;
    }
  }
  if (!hour12 && hour === '24') {
    hour = '00';
  }
  return { hour: hour || '12', minute: minute || '00', period, hasPeriod };
}

/**
 * Compact axis time label: "4:49pm", "11:12pm" or "16:49" for 24-hour locales.
 * AM/PM markers are lower-cased and spaced compactly, matching the reference.
 */
export function formatTimeCompact(timestamp: number, ctx: FormatContext): string {
  const formatter = new Intl.DateTimeFormat(ctx.locale, {
    timeZone: ctx.timezone,
    ...hourOptions(ctx.hour12),
  });
  const { hour, minute, period, hasPeriod } = partsToHourMinute(
    formatter.formatToParts(new Date(timestamp)),
    ctx.hour12
  );
  if (!ctx.hour12 || !hasPeriod) {
    return `${hour}:${minute}`;
  }
  const suffix = period.replace(/[.\s\u00a0\u202f]/g, '').toLowerCase();
  return `${hour}:${minute}${suffix}`;
}

/**
 * Full localized time label for tooltips: "11:12 PM", "4:49 p.m." or "16:49".
 * Locale-specific punctuation and narrow no-break spaces are preserved.
 */
export function formatTimeFull(timestamp: number, ctx: FormatContext): string {
  const formatter = new Intl.DateTimeFormat(ctx.locale, {
    timeZone: ctx.timezone,
    ...hourOptions(ctx.hour12),
  });
  return formatter.format(new Date(timestamp));
}

function getDayDateParts(
  timestamp: number,
  timezone: string,
  locale: string
): { weekday: string; day: string; month: string } {
  const formatter = new Intl.DateTimeFormat(locale, {
    timeZone: timezone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
  const result = { weekday: '', day: '', month: '' };
  for (const part of formatter.formatToParts(new Date(timestamp))) {
    if (part.type === 'weekday') result.weekday = part.value;
    else if (part.type === 'day') result.day = part.value;
    else if (part.type === 'month') result.month = part.value;
  }
  return result;
}

function trimWord(value: string): string {
  return value.replace(/[.\s\u00a0]+$/g, '');
}

/**
 * Uppercase day heading in a consistent "SUN 27 DEC" shape, localized through
 * Intl. `short` drops the month for narrow day sections and `day` shows only
 * the day number.
 */
export function formatDayHeading(
  timestamp: number,
  timezone: string,
  locale: string,
  variant: DayHeadingVariant = 'full'
): string {
  const { weekday, day, month } = getDayDateParts(timestamp, timezone, locale);
  const weekdayClean = trimWord(weekday);
  const monthClean = trimWord(month);
  let text = '';
  if (variant === 'day') {
    text = day;
  } else if (variant === 'short') {
    text = `${weekdayClean} ${day}`;
  } else {
    text = `${weekdayClean} ${day} ${monthClean}`;
  }
  try {
    return text.replace(/\s+/g, ' ').trim().toLocaleUpperCase(locale);
  } catch {
    return text.replace(/\s+/g, ' ').trim().toUpperCase();
  }
}

/** Localized long date, used for accessible descriptions. */
export function formatFullDate(
  timestamp: number,
  timezone: string,
  locale: string
): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone: timezone,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toISOString().slice(0, 10);
  }
}

function getNumberFormatter(
  locale: string,
  minimumFractionDigits: number,
  maximumFractionDigits: number
): Intl.NumberFormat {
  const key = `${locale}|${minimumFractionDigits}|${maximumFractionDigits}`;
  let formatter = numberFormatCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      minimumFractionDigits,
      maximumFractionDigits,
    });
    numberFormatCache.set(key, formatter);
  }
  return formatter;
}

/** Localized fixed-decimal number. Negative zero is normalized to zero. */
export function formatNumber(
  value: number,
  locale: string,
  decimals: number
): string {
  if (!Number.isFinite(value)) {
    return '—';
  }
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  const safe = Object.is(rounded, -0) || rounded === 0 ? 0 : rounded;
  return getNumberFormatter(locale, decimals, decimals).format(safe);
}

/** Number of decimals needed so the axis min and max labels remain distinct. */
export function getAxisDecimals(
  min: number,
  max: number,
  locale: string
): number {
  for (const decimals of [1, 2, 3]) {
    if (
      formatNumber(min, locale, decimals) !==
      formatNumber(max, locale, decimals)
    ) {
      return decimals;
    }
  }
  return 3;
}

export function formatAxisHeight(
  value: number,
  locale: string,
  decimals: number
): string {
  return `${formatNumber(value, locale, decimals)}m`;
}

export function formatHeightMetres(
  value: number,
  locale: string,
  decimals = 2
): string {
  return `${formatNumber(value, locale, decimals)} m`;
}

export function formatPercent(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 0,
  }).format(value);
}

/** Escape text for safe interpolation into HTML or SVG markup. */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Remove a secret from arbitrary text before it is displayed or logged. */
export function redactSecret(text: string, secret?: string | null): string {
  let output = text;
  if (secret && secret.length > 0) {
    output = output.split(secret).join('[redacted]');
  }
  return output
    .replace(/Authorization\s*[:=]\s*\S+/gi, 'Authorization: [redacted]')
    .replace(/x-apikey\s*[:=]\s*\S+/gi, 'x-apikey: [redacted]');
}

/** Small, non-cryptographic 64-bit-ish hash for in-memory request signatures. */
export function hashString(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ code, 0x85ebca6b) ^ (h1 >>> 13);
  }
  return `${(h1 >>> 0).toString(16)}${(h2 >>> 0).toString(16)}`;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
