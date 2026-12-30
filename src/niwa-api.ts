/**
 * Stormglass tide-extremes client for View Tide.
 *
 * Direct mode talks to the documented endpoint:
 *   GET https://api.stormglass.io/v2/tide/extremes/point
 *   Authorization: <api key>
 *
 * Only documented parameters are sent: `lat`, `lng`, `start`, `end` and the
 * optional `datum`. In particular no `source` or `params` parameter is added;
 * `params` belongs to other Stormglass endpoints and is not part of the tide
 * extremes API.
 *
 * Proxy mode calls a user-supplied backend with the same query parameters and
 * sends no API key at all. The backend is responsible for adding the key in an
 * Authorization header when it forwards the request to Stormglass.
 *
 * The API key is never placed in a URL, an error message, an Error object, or
 * a console call.
 */

import {
  DEFAULT_FORECAST_DAYS,
  MAX_FORECAST_DAYS,
  MIN_FORECAST_DAYS,
  STORMGLASS_ENDPOINT,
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

/** Error type used for every classified Stormglass failure. */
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

/** Stormglass expects an ISO-8601 UTC prefix; whole seconds are sufficient. */
export function formatStormglassTime(timestampMs: number): string {
  return new Date(timestampMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function appendForecastParams(
  url: URL,
  latitude: number,
  longitude: number,
  start: number,
  end: number,
  datum?: string
): URL {
  url.searchParams.set('lat', String(latitude));
  url.searchParams.set('lng', String(longitude));
  url.searchParams.set('start', formatStormglassTime(start));
  url.searchParams.set('end', formatStormglassTime(end));
  // MSL is Stormglass' default, so only add datum when it differs.
  if (datum && datum !== 'MSL') {
    url.searchParams.set('datum', datum);
  }
  return url;
}

/**
 * Build the direct Stormglass URL. The URL contains no credentials.
 */
export function buildStormglassUrl(
  latitude: number,
  longitude: number,
  start: number,
  end: number,
  datum = 'MSL'
): string {
  const url = new URL(STORMGLASS_ENDPOINT);
  return appendForecastParams(url, latitude, longitude, start, end, datum).toString();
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
      window.start,
      window.end,
      config.datum
    ).toString();
  }
  return buildStormglassUrl(
    latitude,
    longitude,
    window.start,
    window.end,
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
      `Stormglass rejected the API key (HTTP ${status}).`,
      { status }
    );
  }
  if (status === 402) {
    // Stormglass daily quota resets at 00:00 UTC. Retry just after that.
    const retryAfterMs = Math.max(
      1000,
      nextUtcMidnight(nowMs) + 5000 - nowMs
    );
    return new TideApiError(
      'quota',
      'The Stormglass daily request quota has been reached (HTTP 402).',
      { status, retryAfterMs }
    );
  }
  if (status === 429) {
    return new TideApiError(
      'rate_limit',
      'Stormglass asked to slow down requests (HTTP 429).',
      {
        status,
        retryAfterMs:
          parseRetryAfter(retryAfterHeader, nowMs) ?? RATE_LIMIT_FALLBACK_MS,
      }
    );
  }
  if (status === 408) {
    return new TideApiError('network', 'The Stormglass request timed out.', {
      status,
    });
  }
  if (status >= 500) {
    return new TideApiError(
      'server',
      `Stormglass is temporarily unavailable (HTTP ${status}).`,
      { status }
    );
  }
  return new TideApiError(
    'bad_request',
    `Stormglass could not process the tide request (HTTP ${status}).`,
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

function parseTideType(value: unknown): TideType | null {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'high') return 'high';
  if (normalized === 'low') return 'low';
  return null;
}

function parseMeta(rawMeta: unknown): TideApiMeta {
  if (!isRecord(rawMeta)) {
    return {};
  }
  const meta: TideApiMeta = {};
  if (typeof rawMeta.datum === 'string' && rawMeta.datum.trim()) {
    meta.datum = rawMeta.datum.trim();
  }
  if (
    typeof rawMeta.dailyQuota === 'number' &&
    Number.isFinite(rawMeta.dailyQuota)
  ) {
    meta.dailyQuota = rawMeta.dailyQuota;
  }
  if (
    typeof rawMeta.requestCount === 'number' &&
    Number.isFinite(rawMeta.requestCount)
  ) {
    meta.requestCount = rawMeta.requestCount;
  }
  const station = rawMeta.station;
  if (isRecord(station)) {
    if (typeof station.name === 'string' && station.name.trim()) {
      meta.stationName = station.name.trim();
    }
    if (typeof station.source === 'string' && station.source.trim()) {
      meta.stationSource = station.source.trim();
    }
    if (typeof station.distance === 'number' && Number.isFinite(station.distance)) {
      meta.stationDistanceKm = station.distance;
    }
  }
  return meta;
}

/**
 * Validate and normalize a Stormglass tide-extremes response.
 *
 * - A missing/non-array `data` field, or a non-empty `data` array with no
 *   usable entries, is `malformed`.
 * - An empty `data` array (or otherwise no usable events) is `empty` when the
 *   array itself is empty, and `malformed` when every supplied record is bad.
 * - Individually malformed records in an otherwise usable response are skipped
 *   and counted in `skipped`.
 * - Events are sorted chronologically and exact duplicates are removed.
 */
export function parseTideResponse(payload: unknown): TideApiData {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new TideApiError(
      'malformed',
      'Stormglass returned data in an unexpected format.'
    );
  }
  const rawData = payload.data;
  if (rawData.length === 0) {
    throw new TideApiError(
      'empty',
      'Stormglass returned no tide extremes for this period.'
    );
  }

  const events: TideEvent[] = [];
  const seen = new Set<string>();
  let skipped = 0;

  for (const entry of rawData) {
    if (!isRecord(entry)) {
      skipped += 1;
      continue;
    }
    const time = parseApiTime(entry.time);
    const height =
      typeof entry.height === 'number'
        ? entry.height
        : typeof entry.height === 'string' && entry.height.trim() !== ''
          ? Number(entry.height)
          : NaN;
    const type = parseTideType(entry.type);
    if (
      time === null ||
      !Number.isFinite(time) ||
      !Number.isFinite(height) ||
      type === null
    ) {
      skipped += 1;
      continue;
    }
    const duplicateKey = `${time}|${type}`;
    if (seen.has(duplicateKey)) {
      continue;
    }
    seen.add(duplicateKey);
    events.push({ time, height, type });
  }

  if (events.length === 0) {
    throw new TideApiError(
      'malformed',
      'Stormglass returned tide entries, but none were usable.'
    );
  }

  events.sort((a, b) => a.time - b.time || a.type.localeCompare(b.type));
  return {
    events,
    meta: parseMeta(payload.meta),
    skipped,
  };
}

function buildHeaders(config: ResolvedConfig): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (!config.proxyUrl) {
    // The only place the key is ever used: an Authorization request header.
    headers.Authorization = config.apiKey;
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
      'Stormglass returned a response that was not valid JSON.'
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
          title: 'Stormglass API key rejected',
          message:
            'Stormglass did not accept the API key. Update api_key in the card configuration, then try again.',
          retryable: true,
        };
      case 'quota':
        return {
          kind: 'quota',
          title: 'Daily API quota reached',
          message:
            'The Stormglass daily request quota has been used up. The quota resets at 00:00 UTC.',
          retryable: true,
          retryAfterMs:
            error.retryAfterMs ??
            Math.max(1000, nextUtcMidnight(nowMs) + 5000 - nowMs),
        };
      case 'rate_limit':
        return {
          kind: 'rate_limit',
          title: 'Too many requests',
          message: 'Stormglass asked the card to slow down.',
          retryable: true,
          retryAfterMs: error.retryAfterMs ?? RATE_LIMIT_FALLBACK_MS,
        };
      case 'bad_request':
        return {
          kind: 'bad_request',
          title: 'Forecast request rejected',
          message:
            'Stormglass could not process this forecast request. Check latitude, longitude, datum, and time zone.',
          retryable: true,
        };
      case 'server':
        return {
          kind: 'server',
          title: 'Stormglass is temporarily unavailable',
          message: 'The tide service returned a server error.',
          retryable: true,
        };
      case 'network':
        return {
          kind: 'network',
          title: 'Cannot reach Stormglass',
          message:
            'The tide service could not be reached. Check the internet connection or proxy_url.',
          retryable: true,
        };
      case 'malformed':
        return {
          kind: 'malformed',
          title: 'Unexpected tide data',
          message:
            'Stormglass returned tide data that the card could not read.',
          retryable: true,
        };
      case 'empty':
        return {
          kind: 'empty',
          title: 'No tide events returned',
          message: `Stormglass returned no high or low tides for this ${safeForecastDays}-day period.`,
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
