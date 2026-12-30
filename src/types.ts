/**
 * Shared types for View Tide.
 *
 * The card deliberately keeps its public configuration in snake_case so it
 * reads naturally in Lovelace YAML (`api_key`, `refresh_interval`, ...).
 */

export const TIDE_DATUMS = ['LAT', 'MSL'] as const;
export type TideDatum = (typeof TIDE_DATUMS)[number];

export const TIDE_VIEWS = ['graphical', 'text'] as const;
export type TideView = (typeof TIDE_VIEWS)[number];

export type TideType = 'high' | 'low';

/** A single high or low tide derived from the NIWA response. */
export interface TideEvent {
  /** UTC epoch milliseconds. */
  time: number;
  /** Height in metres, relative to the configured datum. */
  height: number;
  type: TideType;
}

export interface CalendarDay {
  year: number;
  /** 1-12. */
  month: number;
  /** 1-31. */
  day: number;
  /** Local midnight at the start of this day, as UTC epoch milliseconds. */
  start: number;
  /** Local midnight at the start of the following day. */
  end: number;
  /** YYYY-MM-DD in the display timezone. */
  key: string;
}

export interface ForecastWindow {
  /** Start of the first requested calendar day (UTC epoch milliseconds). */
  start: number;
  /** Exclusive end of the last requested calendar day. */
  end: number;
  /** The requested local calendar days, beginning with today. */
  days: CalendarDay[];
}

export interface TideApiMeta {
  datum?: string;
  height?: string;
  start?: string;
  latitude?: number;
  longitude?: number;
  days?: number;
  interval?: number;
}

export interface TideApiData {
  events: TideEvent[];
  meta: TideApiMeta;
  /** Number of entries in `values` that were ignored as malformed. */
  skipped: number;
}

export interface TideForecast extends TideApiData {
  window: ForecastWindow;
  timezone: string;
  fetchedAt: number;
}

export type ConfigIssueField =
  | 'api_key'
  | 'name'
  | 'latitude'
  | 'longitude'
  | 'timezone'
  | 'proxy_url'
  | 'refresh_interval'
  | 'forecast_days'
  | 'view'
  | 'chart_height'
  | 'show_heights'
  | 'show_times'
  | 'show_timetable'
  | 'datum'
  | 'general';

export interface ConfigIssue {
  field: ConfigIssueField;
  message: string;
}

export interface ResolvedConfig {
  type: string;
  name: string;
  latitude: number | null;
  longitude: number | null;
  apiKey: string;
  proxyUrl: string;
  timezone: string;
  timezoneExplicit: boolean;
  refreshIntervalMs: number;
  refreshIntervalConfigured: boolean;
  forecastDays: number;
  view: TideView;
  chartHeight: number;
  showHeights: boolean;
  showTimes: boolean;
  showTimetable: boolean;
  datum: TideDatum;
  issues: ConfigIssue[];
  /** Stable key for all settings that require a new API request. Never rendered. */
  fetchKey: string;
}

export type ErrorKind =
  | 'auth'
  | 'quota'
  | 'rate_limit'
  | 'bad_request'
  | 'server'
  | 'network'
  | 'malformed'
  | 'empty'
  | 'aborted';

export interface UiError {
  kind: ErrorKind;
  title: string;
  message: string;
  retryable: boolean;
  /** Suggested delay before the next automatic attempt. */
  retryAfterMs?: number;
  /** Human-readable time of the next automatic attempt, if known. */
  retryAtText?: string;
}

/** Minimal structural typing for the parts of Home Assistant's `hass` we use. */
export interface HassLike {
  states?: Record<string, unknown>;
  themes?: { darkMode?: boolean; theme?: string };
  locale?: { language?: string; time_format?: string; number_format?: string };
  language?: string;
  config?: { time_zone?: string; latitude?: number; longitude?: number };
  auth?: { data?: { access_token?: string } };
  [key: string]: unknown;
}

export const DEFAULT_REFRESH_INTERVAL_MS = 720 * 60 * 1000;
export const DEFAULT_FORECAST_DAYS = 2;
export const DEFAULT_VIEW: TideView = 'graphical';
export const MIN_FORECAST_DAYS = 1;
export const MAX_FORECAST_DAYS = 7;
export const DEFAULT_SHOW_TIMETABLE = false;
export const DEFAULT_CHART_HEIGHT = 164;
export const MIN_CHART_HEIGHT = 136;
export const MAX_CHART_HEIGHT = 420;
export const MIN_REFRESH_INTERVAL_MS = 60 * 1000;
export const MAX_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const NIWA_ENDPOINT = 'https://api.niwa.co.nz/tides/data';
/** @deprecated Use NIWA_ENDPOINT. */
export const STORMGLASS_ENDPOINT = NIWA_ENDPOINT;
