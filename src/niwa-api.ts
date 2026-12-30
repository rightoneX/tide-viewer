/**
 * NIWA tide client for View Tide.
 *
 * Direct mode talks to the documented endpoint:
 *   GET https://api.niwa.co.nz/tides/data
 *   x-apikey: <api key>
 *
 * Only documented parameters are sent: `lat`, `long`, `startDate`,
 * `numberOfDays` and the optional `datum` (LAT or MSL). `interval` is omitted
 * so NIWA returns the high/low tide extremes for the requested period.
 *
 * Proxy mode calls a user-supplied backend with the same query parameters and
 * sends no API key at all. The backend is responsible for adding the key in an
 * `x-apikey` header when it forwards the request to NIWA.
 *
 * The API key is never placed in a URL, an error message, an Error object, or
 * a console call.
 */

import {
  DEFAULT_FORECAST_DAYS,
  MAX_FORECAST_DAYS,
  MIN_FORECAST_DAYS,
  NIWA_ENDPOINT,
  TIDE_DATUMS,
  type ErrorKind,
  type ForecastWindow,
  type ResolvedConfig,
  type TideApiData,
  type TideApiMeta,
  type TideEvent,
  type TideType,
  type UiError,
} from './types';
import { escapeHtml, isRecord, nextUtcMidnight } from './tide-utils';

export const REQUEST_TIMEOUT_MS = 20_000;
export const RATE_LIMIT_FALLBACK_MS = 5 * 60 * 1000;
const MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;

export interface TideApiErrorOptions {
  status?: number;
  retryAfterMs?: number;
}

/** Error type used for every classified NIWA failure. */
export class TideApiError extends Error {
  readonly kind: ErrorKind;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(kind: ErrorKind, message: string, options: TideApiErrorOptions = {}) {
    super(message);
    this.name = 'TideApiError';
    this.kind = kind;
    if (options.status !== undefined) {
      this.status = options.status;
    }
    if (options.retryAfterMs !== undefined) {
      this.retryAfterMs = options.retryAfterMs;
    }
  }
}

export interface FetchTideOptions {
  /** Injectable fetch implementation, primarily for tests. */
  fetchImpl?: typeof fetch;
  /** Injectable clock in epoch milliseconds. */
  now?: number;
  /** Request timeout; defaults to 20 seconds. */
  timeoutMs?: number;
  /** Optional caller abort signal. */
  signal?: AbortSignal;
}

/** Whole-second UTC ISO timestamps, retained for timestamp normalisation helpers. */
export function formatNiwaTime(timestampMs: number): string {
  return new Date(timestampMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function windowStartDate(window: ForecastWindow): string {
  const firstDay = window.days?.[0]?.key;
  if (firstDay) {
    return firstDay;
  }
  return new Date(window.start).toISOString().slice(0, 10);
}

function windowDayCount(window: ForecastWindow): number {
  if (Array.isArray(window.days) && window.days.length > 0) {
    return Math.min(31, Math.max(1, window.days.length));
  }
  const days = Math.round((window.end - window.start) / 86_400_000);
  return Math.min(31, Math.max(1, days));
}

function appendForecastParams(
  url: URL,
  latitude: number,
  longitude: number,
  window: ForecastWindow,
  datum = 'LAT'
): URL {
  url.searchParams.set('lat', String(latitude));
  url.searchParams.set('long', String(longitude));
  url.searchParams.set('startDate', windowStartDate(window));
  url.searchParams.set('numberOfDays', String(windowDayCount(window)));
  if (datum) {
    url.searchParams.set('datum', datum);
  }
  return url;
}

/**
 * Build the direct NIWA URL. The URL contains no credentials.
 */
export function buildNiwaUrl(
  latitude: number,
  longitude: number,
  startDateOrWindow: string | ForecastWindow,
  numberOfDaysOrDatum?: number | string,
  datum = 'LAT'
): string {
  const url = new URL(NIWA_ENDPOINT);
  if (typeof startDateOrWindow === 'object' && startDateOrWindow !== null) {
    const windowDatum =
      typeof numberOfDaysOrDatum === 'string' ? numberOfDaysOrDatum : datum;
    return appendForecastParams(
      url,
      latitude,
      longitude,
      startDateOrWindow,
      windowDatum
    ).toString();
  }
  url.searchParams.set('lat', String(latitude));
  url.searchParams.set('long', String(longitude));
  url.searchParams.set('startDate', startDateOrWindow);
  url.searchParams.set(
    'numberOfDays',
    String(
      typeof numberOfDaysOrDatum === 'number'
        ? numberOfDaysOrDatum
        : Number(numberOfDaysOrDatum)
    )
  );
  if (datum) {
    url.searchParams.set('datum', datum);
  }
  return url.toString();
}

/**
 * Build the URL used for a forecast request (direct or proxy).
 */
export function buildForecastUrl(
  config: ResolvedConfig,
  window: ForecastWindow
): string {
  const latitude = config.latitude ?? 0;
  const longitude = config.longitude ?? 0;
  if (config.proxyUrl) {
    const url = new URL(config.proxyUrl);
    return appendForecastParams(
      url,
      latitude,
      longitude,
      window,
      config.datum
    ).toString();
  }
  return buildNiwaUrl(
    latitude,
    longitude,
    window,
    config.datum
  );
}

/** Parse an HTTP `Retry-After` header (delta seconds or HTTP date). */
export function parseRetryAfter(
  headerValue: string | null | undefined,
  nowMs: number
): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const value = headerValue.trim();
  if (!value) {
    return undefined;
  }
  if (/^\d+(?:\.\d+)?$/.test(value)) {
    const seconds = Number(value);
    if (Number.isFinite(seconds)) {
      return Math.min(
        MAX_RETRY_AFTER_MS,
        Math.max(1000, Math.round(seconds * 1000))
      );
    }
  }
  const dateMs = Date.parse(value);
  if (Number.isFinite(dateMs)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(1000, dateMs - nowMs));
  }
  return undefined;
}

/**
 * Map an unsuccessful HTTP response to a safe, user-oriented error.
 * Response bodies are deliberately not echoed so credentials or raw service
 * text never end up in the UI.
 */
export function classifyHttpStatus(
  status: number,
  retryAfterHeader: string | null | undefined,
  nowMs: number
): TideApiError {
  if (status === 401 || status === 403) {
    return new TideApiError(
      'auth',
      `NIWA rejected the API key (HTTP ${status}).`,
      { status }
    );
  }
  if (status === 402) {
    // Daily quota resets at 00:00 UTC. Retry just after that.
    const retryAfterMs = Math.max(
      1000,
      nextUtcMidnight(nowMs) + 5000 - nowMs
    );
    return new TideApiError(
      'quota',
      'The NIWA daily request quota has been reached (HTTP 402).',
      { status, retryAfterMs }
    );
  }
  if (status === 429) {
    return new TideApiError(
      'rate_limit',
      'NIWA asked to slow down requests (HTTP 429).',
      {
        status,
        retryAfterMs:
          parseRetryAfter(retryAfterHeader, nowMs) ?? RATE_LIMIT_FALLBACK_MS,
      }
    );
  }
  if (status === 408) {
    return new TideApiError('network', 'The NIWA request timed out.', {
      status,
    });
  }
  if (status >= 500) {
    return new TideApiError(
      'server',
      `NIWA is temporarily unavailable (HTTP ${status}).`,
      { status }
    );
  }
  return new TideApiError(
    'bad_request',
    `NIWA could not process the tide request (HTTP ${status}).`,
    { status }
  );
}

/**
 * Parse a response timestamp. Numeric UNIX seconds/milliseconds are accepted,
 * as are ISO-8601 strings with an explicit offset or `Z`. A naive ISO string
 * without an offset is interpreted as UTC rather than as the browser's local
 * time zone, so DST and viewer location never shift API events.
 */
export function parseApiTime(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return null;
    }
    const ms = Math.abs(value) < 1e11 ? value * 1000 : value;
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value !== 'string') {
    return null;
  }
  const text = value.trim();
  if (!text) {
    return null;
  }
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const numeric = Number(text);
    if (!Number.isFinite(numeric)) {
      return null;
    }
    return Math.abs(numeric) < 1e11 ? numeric * 1000 : numeric;
  }
  let iso = text.replace(/^(\d{4}-\d{2}-\d{2})\s+/, '$1T');
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso)) {
    iso += 'Z';
  }
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseMeta(rawMeta: unknown): TideApiMeta {
  if (!isRecord(rawMeta)) {
    return {};
  }
  const meta: TideApiMeta = {};
  if (typeof rawMeta.datum === 'string' && rawMeta.datum.trim()) {
    meta.datum = rawMeta.datum.trim();
  }
  if (typeof rawMeta.height === 'string' && rawMeta.height.trim()) {
    meta.height = rawMeta.height.trim();
  }
  if (typeof rawMeta.start === 'string' && rawMeta.start.trim()) {
    meta.start = rawMeta.start.trim();
  }
  if (
    typeof rawMeta.latitude === 'number' &&
    Number.isFinite(rawMeta.latitude)
  ) {
    meta.latitude = rawMeta.latitude;
  }
  if (
    typeof rawMeta.longitude === 'number' &&
    Number.isFinite(rawMeta.longitude)
  ) {
    meta.longitude = rawMeta.longitude;
  }
  if (typeof rawMeta.days === 'number' && Number.isFinite(rawMeta.days)) {
    meta.days = rawMeta.days;
  }
  if (
    typeof rawMeta.interval === 'number' &&
    Number.isFinite(rawMeta.interval)
  ) {
    meta.interval = rawMeta.interval;
  }
  return meta;
}

interface ParsedPoint {
  time: number;
  height: number;
}

/**
 * NIWA returns alternating high/low extreme values without a type field, so
 * each extreme is classified by comparing it with its chronological neighbours.
 */
function inferTideTypes(points: ParsedPoint[]): TideEvent[] {
  const events: Array<{ time: number; height: number; type: TideType | null }> =
    points.map((point, index) => {
    const prev = index > 0 ? points[index - 1].height : null;
    const next = index < points.length - 1 ? points[index + 1].height : null;
    let type: TideType | null = null;
    if (prev !== null && next !== null) {
      if (point.height >= prev && point.height >= next) {
        type = 'high';
      } else if (point.height <= prev && point.height <= next) {
        type = 'low';
      }
    } else if (prev === null && next !== null) {
      if (point.height > next) {
        type = 'high';
      } else if (point.height < next) {
        type = 'low';
      }
    } else if (next === null && prev !== null) {
      if (point.height > prev) {
        type = 'high';
      } else if (point.height < prev) {
        type = 'low';
      }
    }
      return { time: point.time, height: point.height, type };
    });

  for (let index = 0; index < events.length; index += 1) {
    if (events[index].type !== null) {
      continue;
    }
    const previous = index > 0 ? events[index - 1].type : null;
    if (previous === 'high') {
      events[index].type = 'low';
    } else if (previous === 'low') {
      events[index].type = 'high';
    } else {
      events[index].type = 'high';
    }
  }
  return events.map((event) => ({
    time: event.time,
    height: event.height,
    type: event.type ?? 'high',
  }));
}

/**
 * Validate and normalize a NIWA tide response.
 *
 * - A missing/non-array `values` field, or a non-empty `values` array with no
 *   usable entries, is `malformed`.
 * - An empty `values` array is `empty`.
 * - Individually malformed records in an otherwise usable response are skipped
 *   and counted in `skipped`.
 * - Events are sorted chronologically and exact duplicate timestamps are removed.
 */
export function parseTideResponse(payload: unknown): TideApiData {
  if (!isRecord(payload) || !Array.isArray(payload.values)) {
    throw new TideApiError(
      'malformed',
      'NIWA returned data in an unexpected format.'
    );
  }
  const rawValues = payload.values;
  if (rawValues.length === 0) {
    throw new TideApiError(
      'empty',
      'NIWA returned no tide extremes for this period.'
    );
  }

  const points: ParsedPoint[] = [];
  const seen = new Set<number>();
  let skipped = 0;

  for (const entry of rawValues) {
    if (!isRecord(entry)) {
      skipped += 1;
      continue;
    }
    const time = parseApiTime(entry.time);
    const height =
      typeof entry.value === 'number'
        ? entry.value
        : typeof entry.value === 'string' && entry.value.trim() !== ''
          ? Number(entry.value)
          : NaN;
    if (time === null || !Number.isFinite(time) || !Number.isFinite(height)) {
      skipped += 1;
      continue;
    }
    if (seen.has(time)) {
      continue;
    }
    seen.add(time);
    points.push({ time, height });
  }

  if (points.length === 0) {
    throw new TideApiError(
      'malformed',
      'NIWA returned tide entries, but none were usable.'
    );
  }

  points.sort((a, b) => a.time - b.time);
  return {
    events: inferTideTypes(points),
    meta: parseMeta(payload.metadata),
    skipped,
  };
}

function buildHeaders(config: ResolvedConfig): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (!config.proxyUrl) {
    // The only place the key is ever used: an x-apikey request header.
    headers['x-apikey'] = config.apiKey;
  }
  return headers;
}

function abortError(): TideApiError {
  return new TideApiError('aborted', 'The tide request was cancelled.');
}

/**
 * Fetch and parse a forecast for `window`. Throws `TideApiError` for every
 * expected failure category.
 */
export async function fetchTideForecast(
  config: ResolvedConfig,
  window: ForecastWindow,
  options: FetchTideOptions = {}
): Promise<TideApiData> {
  if (
    config.issues.length > 0 ||
    config.latitude === null ||
    config.longitude === null
  ) {
    throw new TideApiError(
      'bad_request',
      'The View Tide configuration is incomplete or invalid.'
    );
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new TideApiError(
      'network',
      'No fetch implementation is available in this browser.'
    );
  }

  const now = options.now ?? Date.now();
  const timeoutMs = Math.max(1, options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const url = buildForecastUrl(config, window);
  const controller = new AbortController();
  let timedOut = false;
  let externallyAborted = options.signal?.aborted === true;

  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = (): void => {
    externallyAborted = true;
    controller.abort();
  };
  if (options.signal) {
    if (options.signal.aborted) {
      onExternalAbort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: buildHeaders(config),
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch {
    if (externallyAborted) {
      throw abortError();
    }
    if (timedOut) {
      throw new TideApiError(
        'network',
        'The tide service did not respond in time.'
      );
    }
    throw new TideApiError(
      'network',
      'The tide service could not be reached. Check the network connection.'
    );
  } finally {
    clearTimeout(timeoutId);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }

  if (!response.ok) {
    throw classifyHttpStatus(
      response.status,
      response.headers?.get?.('retry-after') ?? null,
      now
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new TideApiError(
      'malformed',
      'NIWA returned a response that was not valid JSON.'
    );
  }

  return parseTideResponse(payload);
}

/**
 * Convert any thrown value into user-facing copy. No raw upstream message is
 * reused, which keeps keys and HTML out of the card UI.
 */
export function describeTideError(
  error: unknown,
  nowMs = Date.now(),
  forecastDays: number = DEFAULT_FORECAST_DAYS
): UiError {
  const safeForecastDays =
    Number.isInteger(forecastDays) &&
    forecastDays >= MIN_FORECAST_DAYS &&
    forecastDays <= MAX_FORECAST_DAYS
      ? forecastDays
      : DEFAULT_FORECAST_DAYS;
  if (error instanceof TideApiError) {
    switch (error.kind) {
      case 'auth':
        return {
          kind: 'auth',
          title: 'NIWA API key rejected',
          message:
            'NIWA did not accept the API key. Update api_key in the card configuration, then try again.',
          retryable: true,
        };
      case 'quota':
        return {
          kind: 'quota',
          title: 'Daily API quota reached',
          message:
            'The NIWA daily request quota has been used up. The quota resets at 00:00 UTC.',
          retryable: true,
          retryAfterMs:
            error.retryAfterMs ??
            Math.max(1000, nextUtcMidnight(nowMs) + 5000 - nowMs),
        };
      case 'rate_limit':
        return {
          kind: 'rate_limit',
          title: 'Too many requests',
          message: 'NIWA asked the card to slow down.',
          retryable: true,
          retryAfterMs: error.retryAfterMs ?? RATE_LIMIT_FALLBACK_MS,
        };
      case 'bad_request':
        return {
          kind: 'bad_request',
          title: 'Forecast request rejected',
          message:
            'NIWA could not process this forecast request. Check latitude, longitude, datum, and time zone.',
          retryable: true,
        };
      case 'server':
        return {
          kind: 'server',
          title: 'NIWA is temporarily unavailable',
          message: 'The tide service returned a server error.',
          retryable: true,
        };
      case 'network':
        return {
          kind: 'network',
          title: 'Cannot reach NIWA',
          message:
            'The tide service could not be reached. Check the internet connection or proxy_url.',
          retryable: true,
        };
      case 'malformed':
        return {
          kind: 'malformed',
          title: 'Unexpected tide data',
          message:
            'NIWA returned tide data that the card could not read.',
          retryable: true,
        };
      case 'empty':
        return {
          kind: 'empty',
          title: 'No tide events returned',
          message: `NIWA returned no high or low tides for this ${safeForecastDays}-day period.`,
          retryable: true,
        };
      case 'aborted':
        return {
          kind: 'aborted',
          title: 'Request cancelled',
          message: 'The tide request was cancelled before it finished.',
          retryable: true,
        };
    }
  }

  return {
    kind: 'network',
    title: 'Could not load the tide forecast',
    message: 'An unexpected problem occurred while loading tide data.',
    retryable: true,
  };
}

/** Expose the supported datum list without importing from types at callers. */
export function supportedDatums(): readonly string[] {
  return TIDE_DATUMS;
}

/** Escape helper re-exported for convenience in UI modules. */
export { escapeHtml };
