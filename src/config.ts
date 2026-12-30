/**
 * Lovelace configuration parsing and validation for View Tide.
 *
 * `resolveConfig` never throws: it returns normalized values plus a list of
 * user-facing issues. The card's `setConfig` uses `validateConfigOrThrow` so
 * Home Assistant can display configuration errors, while the editor uses
 * `resolveConfig` to show inline messages as fields change.
 *
 * Secrets are never included in issue messages or in `fetchKey`.
 */

import {
  DEFAULT_CHART_HEIGHT,
  DEFAULT_FORECAST_DAYS,
  DEFAULT_REFRESH_INTERVAL_MS,
  DEFAULT_SHOW_TIMETABLE,
  DEFAULT_VIEW,
  MAX_CHART_HEIGHT,
  MAX_FORECAST_DAYS,
  MAX_REFRESH_INTERVAL_MS,
  MIN_CHART_HEIGHT,
  MIN_FORECAST_DAYS,
  MIN_REFRESH_INTERVAL_MS,
  TIDE_DATUMS,
  TIDE_VIEWS,
  type ConfigIssue,
  type ConfigIssueField,
  type HassLike,
  type ResolvedConfig,
  type TideDatum,
  type TideView,
} from './types';
import {
  detectTimezone,
  getBrowserTimezone,
  getHassTimezone,
  hashString,
  isRecord,
  isValidTimeZone,
} from './tide-utils';

const DEFAULT_REFRESH_MINUTES = DEFAULT_REFRESH_INTERVAL_MS / 60_000;

function isBlank(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '')
  );
}

function readCoordinate(
  config: Record<string, unknown>,
  key: 'latitude' | 'longitude',
  min: number,
  max: number,
  issues: ConfigIssue[]
): number | null {
  const raw = config[key];
  if (isBlank(raw)) {
    issues.push({ field: key, message: `${key} is required.` });
    return null;
  }

  let value: number;
  if (typeof raw === 'number') {
    value = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) {
      issues.push({
        field: key,
        message: `${key} must be a number between ${min} and ${max}.`,
      });
      return null;
    }
    value = Number(trimmed);
  } else {
    issues.push({
      field: key,
      message: `${key} must be a number between ${min} and ${max}.`,
    });
    return null;
  }

  if (!Number.isFinite(value) || value < min || value > max) {
    issues.push({
      field: key,
      message: `${key} must be a number between ${min} and ${max}.`,
    });
    return null;
  }
  return value;
}

function readOptionalNumber(
  config: Record<string, unknown>,
  keys: string[],
  field: ConfigIssueField,
  fallback: number,
  min: number,
  max: number,
  hint: string,
  issues: ConfigIssue[]
): { value: number; configured: boolean } {
  let raw: unknown;
  let usedKey: string | null = null;
  for (const key of keys) {
    if (config[key] !== undefined && config[key] !== null && config[key] !== '') {
      raw = config[key];
      usedKey = key;
      break;
    }
  }
  if (usedKey === null) {
    return { value: fallback, configured: false };
  }

  let value: number | null = null;
  if (typeof raw === 'number') {
    value = raw;
  } else if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed)) {
      value = parsed;
    }
  }

  if (value === null || value < min || value > max) {
    issues.push({
      field,
      message: `${keys[0]} must be a number ${hint}.`,
    });
    return { value: fallback, configured: true };
  }
  return { value, configured: true };
}

function readForecastDays(
  config: Record<string, unknown>,
  issues: ConfigIssue[]
): number {
  const keys = ['forecast_days', 'days'] as const;
  let raw: unknown;
  let usedKey: string | null = null;
  for (const key of keys) {
    if (config[key] !== undefined && config[key] !== null && config[key] !== '') {
      raw = config[key];
      usedKey = key;
      break;
    }
  }
  if (usedKey === null) {
    return DEFAULT_FORECAST_DAYS;
  }

  let value: number | null = null;
  if (typeof raw === 'number') {
    value = raw;
  } else if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed)) {
      value = parsed;
    }
  }

  if (
    value === null ||
    !Number.isInteger(value) ||
    value < MIN_FORECAST_DAYS ||
    value > MAX_FORECAST_DAYS
  ) {
    issues.push({
      field: 'forecast_days',
      message: `forecast_days must be a whole number between ${MIN_FORECAST_DAYS} and ${MAX_FORECAST_DAYS}.`,
    });
    return DEFAULT_FORECAST_DAYS;
  }
  return value;
}

function readView(
  config: Record<string, unknown>,
  issues: ConfigIssue[]
): TideView {
  const raw = config.view;
  if (isBlank(raw)) {
    return DEFAULT_VIEW;
  }
  if (typeof raw === 'string') {
    const candidate = raw.trim().toLowerCase();
    if ((TIDE_VIEWS as readonly string[]).includes(candidate)) {
      return candidate as TideView;
    }
  }
  issues.push({
    field: 'view',
    message: `view must be one of ${TIDE_VIEWS.join(', ')}.`,
  });
  return DEFAULT_VIEW;
}

type BooleanConfigKey = 'show_heights' | 'show_times' | 'show_timetable';

function readBoolean(
  config: Record<string, unknown>,
  key: BooleanConfigKey,
  fallback: boolean,
  issues: ConfigIssue[]
): boolean {
  const raw = config[key];
  if (raw === undefined || raw === null) {
    return fallback;
  }
  if (typeof raw === 'boolean') {
    return raw;
  }
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  issues.push({ field: key, message: `${key} must be true or false.` });
  return fallback;
}

function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * Validate and normalize a backend/proxy base URL.
 *
 * HTTPS is required except for loopback hosts so a local development proxy
 * keeps working. Embedded credentials, fragments and non-HTTP schemes are
 * rejected. The error path never echoes the supplied URL.
 */
function normalizeProxyUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const value = raw.trim();
  if (!value) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return null;
  }
  if (url.username || url.password) {
    return null;
  }
  if (url.protocol === 'http:' && !isLocalHostname(url.hostname)) {
    return null;
  }
  if (!url.hostname) {
    return null;
  }
  url.hash = '';
  return url.toString();
}

/**
 * Resolve user configuration into normalized values and validation issues.
 */
export function resolveConfig(
  raw: unknown,
  hass?: HassLike | null
): ResolvedConfig {
  const config: Record<string, unknown> = isRecord(raw) ? raw : {};
  const issues: ConfigIssue[] = [];

  // Name -------------------------------------------------------------------
  let name = '';
  if (isBlank(config.name)) {
    issues.push({ field: 'name', message: 'name is required.' });
  } else if (typeof config.name !== 'string') {
    issues.push({ field: 'name', message: 'name must be text.' });
  } else {
    name = config.name.trim();
  }

  // Coordinates ------------------------------------------------------------
  const latitude = readCoordinate(config, 'latitude', -90, 90, issues);
  const longitude = readCoordinate(config, 'longitude', -180, 180, issues);

  // Proxy URL --------------------------------------------------------------
  let proxyUrl = '';
  const rawProxy = config.proxy_url;
  if (!isBlank(rawProxy)) {
    if (typeof rawProxy !== 'string') {
      issues.push({
        field: 'proxy_url',
        message:
          'proxy_url must be an https URL (http is allowed only for localhost).',
      });
    } else {
      const normalized = normalizeProxyUrl(rawProxy);
      if (!normalized) {
        issues.push({
          field: 'proxy_url',
          message:
            'proxy_url must be an https URL without credentials (http is allowed only for localhost).',
        });
      } else {
        proxyUrl = normalized;
      }
    }
  }

  // API key ----------------------------------------------------------------
  let apiKey = '';
  if (config.api_key !== undefined && config.api_key !== null) {
    if (typeof config.api_key !== 'string') {
      issues.push({ field: 'api_key', message: 'api_key must be text.' });
    } else if (/[\r\n]/.test(config.api_key)) {
      issues.push({
        field: 'api_key',
        message: 'api_key contains invalid characters.',
      });
    } else {
      apiKey = config.api_key.trim();
    }
  }
  // In proxy mode the backend owns the key; no key ever reaches the browser.
  if (!proxyUrl && !apiKey) {
    issues.push({
      field: 'api_key',
      message: 'api_key is required (unless proxy_url is configured).',
    });
  }

  // Time zone --------------------------------------------------------------
  const rawTimezone = config.timezone ?? config.time_zone;
  const timezoneExplicit = !isBlank(rawTimezone);
  if (timezoneExplicit && !isValidTimeZone(rawTimezone)) {
    issues.push({
      field: 'timezone',
      message:
        'timezone must be a valid IANA time zone, for example Pacific/Auckland.',
    });
  }
  let timezone: string;
  if (timezoneExplicit && isValidTimeZone(rawTimezone)) {
    timezone = rawTimezone.trim();
  } else if (latitude !== null && longitude !== null) {
    timezone = detectTimezone(
      latitude,
      longitude,
      getHassTimezone(hass) ?? getBrowserTimezone()
    );
  } else {
    timezone = getHassTimezone(hass) ?? getBrowserTimezone();
  }

  // Refresh interval (minutes) --------------------------------------------
  const refresh = readOptionalNumber(
    config,
    ['refresh_interval', 'refresh_interval_minutes'],
    'refresh_interval',
    DEFAULT_REFRESH_MINUTES,
    MIN_REFRESH_INTERVAL_MS / 60_000,
    MAX_REFRESH_INTERVAL_MS / 60_000,
    'between 1 and 1440 minutes',
    issues
  );

  // Number of local calendar days to fetch and display ---------------------
  const forecastDays = readForecastDays(config, issues);

  // Display view (graphical chart or text summary) ---------------------------
  const view = readView(config, issues);

  // Chart height (pixels) --------------------------------------------------
  const chartHeight = readOptionalNumber(
    config,
    ['chart_height'],
    'chart_height',
    DEFAULT_CHART_HEIGHT,
    MIN_CHART_HEIGHT,
    MAX_CHART_HEIGHT,
    `between ${MIN_CHART_HEIGHT} and ${MAX_CHART_HEIGHT} pixels`,
    issues
  );

  // Toggles ----------------------------------------------------------------
  const showHeights = readBoolean(config, 'show_heights', false, issues);
  const showTimes = readBoolean(config, 'show_times', true, issues);
  const showTimetable = readBoolean(
    config,
    'show_timetable',
    DEFAULT_SHOW_TIMETABLE,
    issues
  );

  // Datum ------------------------------------------------------------------
  let datum: TideDatum = 'LAT';
  if (!isBlank(config.datum)) {
    const candidate =
      typeof config.datum === 'string' ? config.datum.trim().toUpperCase() : '';
    if ((TIDE_DATUMS as readonly string[]).includes(candidate)) {
      datum = candidate as TideDatum;
    } else {
      issues.push({
        field: 'datum',
        message: `datum must be one of ${TIDE_DATUMS.join(', ')}.`,
      });
    }
  }

  // Stable signature of values that change the upstream request. The API key
  // is hashed and never stored in the signature string itself.
  const authPart = proxyUrl
    ? `proxy:${proxyUrl}`
    : `direct:${hashString(apiKey)}`;
  const fetchKey = hashString(
    [
      'v1',
      latitude ?? 'invalid',
      longitude ?? 'invalid',
      timezone,
      forecastDays,
      datum,
      authPart,
    ].join('|')
  );

  return {
    type: typeof config.type === 'string' ? config.type : 'custom:view-tide-card',
    name,
    latitude,
    longitude,
    apiKey,
    proxyUrl,
    timezone,
    timezoneExplicit,
    refreshIntervalMs: Math.round(refresh.value * 60_000),
    refreshIntervalConfigured: refresh.configured,
    forecastDays,
    view,
    chartHeight: Math.round(chartHeight.value),
    showHeights,
    showTimes,
    showTimetable,
    datum,
    issues,
    fetchKey,
  };
}

export function formatConfigIssues(issues: ConfigIssue[]): string {
  return issues.map((issue) => issue.message).join(' ');
}

/**
 * Resolve configuration and throw a readable Error when anything is invalid.
 * Intended for the card's `setConfig`.
 */
export function validateConfigOrThrow(
  raw: unknown,
  hass?: HassLike | null
): ResolvedConfig {
  const resolved = resolveConfig(raw, hass);
  if (resolved.issues.length > 0) {
    throw new Error(
      `View Tide configuration error: ${formatConfigIssues(resolved.issues)}`
    );
  }
  return resolved;
}

/** Fields exposed by the README for quick copy/paste checks. */
export const REQUIRED_CONFIG_KEYS = [
  'name',
  'latitude',
  'longitude',
] as const;
