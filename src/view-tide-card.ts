/**
 * View Tide - a native Home Assistant custom card showing a multi-day
 * Stormglass tide forecast.
 *
 * Lifecycle summary:
 * - `setConfig` validates synchronously, throws on invalid settings, and only
 *   restarts fetching when request-relevant settings change.
 * - `hass` updates only re-render when theme/locale/time zone context changes.
 * - One timer schedules the next refresh, local-midnight rollover, or retry.
 * - Requests are coalesced in memory across cards with the same settings and
 *   in-flight duplicates are shared. Stale responses are ignored by token.
 * - The last successful forecast is retained when a later refresh fails.
 * - ResizeObserver, window/document/root listeners, timers and animation
 *   frames are all cleaned up on disconnect.
 */

import { resolveConfig, validateConfigOrThrow } from './config';
import {
  RATE_LIMIT_FALLBACK_MS,
  TideApiError,
  describeTideError,
  fetchTideForecast,
} from './stormglass-api';
import { CARD_STYLES } from './styles';
import { renderTextTideHtml } from './tide-text';
import { renderTideTimetableHtml } from './tide-timetable';
import {
  buildTideChartModel,
  filterEventsForWindow,
  renderTideChartSvg,
  type TideChartModel,
} from './tide-chart';
import {
  escapeHtml,
  formatDayHeading,
  formatHeightMetres,
  formatTimeFull,
  getBrowserTimezone,
  getForecastWindow,
  getHassFormatContext,
  getHassLanguage,
  getHassTimeFormat,
  getNextLocalMidnight,
  hashString,
  isRecord,
  limitForecastWindow,
  resolveHour12,
} from './tide-utils';
import {
  DEFAULT_CHART_HEIGHT,
  DEFAULT_FORECAST_DAYS,
  DEFAULT_REFRESH_INTERVAL_MS,
  DEFAULT_SHOW_TIMETABLE,
  DEFAULT_VIEW,
  MAX_FORECAST_DAYS,
  type ForecastWindow,
  type HassLike,
  type ResolvedConfig,
  type TideForecast,
  type UiError,
} from './types';
import './view-tide-editor';

/* ------------------------------------------------------------------------- */
/* Forecast cache and in-flight deduplication                                */
/* ------------------------------------------------------------------------- */

const FORECAST_CACHE_MAX_ENTRIES = 24;
const FORECAST_CACHE_MAX_AGE_MS = 10 * 60 * 1000;
const FORECAST_REUSE_WINDOW_MS = 60 * 1000;

interface ForecastCacheEntry {
  forecast: TideForecast;
  storedAt: number;
}

const forecastCache = new Map<string, ForecastCacheEntry>();
const forecastInFlight = new Map<string, Promise<TideForecast>>();

/** Stable key for one upstream request (configuration plus time window). */
export function requestSignature(
  config: ResolvedConfig,
  window: ForecastWindow
): string {
  return hashString(`${config.fetchKey}|${window.start}|${window.end}`);
}

function pruneForecastCache(now: number): void {
  for (const [key, entry] of forecastCache) {
    if (now - entry.storedAt > FORECAST_CACHE_MAX_AGE_MS) {
      forecastCache.delete(key);
    }
  }
  while (forecastCache.size > FORECAST_CACHE_MAX_ENTRIES) {
    const oldestKey = forecastCache.keys().next().value as string | undefined;
    if (oldestKey === undefined) break;
    forecastCache.delete(oldestKey);
  }
}

export interface LoadTideForecastOptions {
  /** Skip the short reuse cache, but still join an in-flight request. */
  force?: boolean;
  fetchImpl?: typeof fetch;
}

/**
 * Fetch a forecast, sharing simultaneous requests for the same location,
 * credentials, datum and window. Successful responses are reused for at most
 * `min(refreshInterval, 60 s)` so navigating between HA views does not
 * immediately spend another API request.
 */
export async function loadTideForecast(
  config: ResolvedConfig,
  window: ForecastWindow,
  options: LoadTideForecastOptions = {}
): Promise<TideForecast> {
  const signature = requestSignature(config, window);
  const now = Date.now();
  const reuseMs = Math.min(config.refreshIntervalMs, FORECAST_REUSE_WINDOW_MS);

  if (!options.force && reuseMs > 0) {
    const cached = forecastCache.get(signature);
    if (cached && now - cached.storedAt < reuseMs) {
      return cached.forecast;
    }
  }

  const pending = forecastInFlight.get(signature);
  if (pending) {
    return pending;
  }

  const request = (async (): Promise<TideForecast> => {
    const data = await fetchTideForecast(
      config,
      window,
      options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}
    );
    const fetchedAt = Date.now();
    const forecast: TideForecast = {
      ...data,
      window,
      timezone: config.timezone,
      fetchedAt,
    };
    forecastCache.set(signature, { forecast, storedAt: fetchedAt });
    pruneForecastCache(fetchedAt);
    return forecast;
  })();

  forecastInFlight.set(signature, request);
  try {
    return await request;
  } finally {
    if (forecastInFlight.get(signature) === request) {
      forecastInFlight.delete(signature);
    }
  }
}

/** Test hook: clear cached and in-flight request bookkeeping. */
export function clearForecastCacheForTesting(): void {
  forecastCache.clear();
  forecastInFlight.clear();
}

/* ------------------------------------------------------------------------- */
/* Constants and small inline icons                                          */
/* ------------------------------------------------------------------------- */

const MIDNIGHT_GRACE_MS = 1500;
const ERROR_BACKOFF_BASE_MS = 30 * 1000;
const ERROR_BACKOFF_MAX_MS = 5 * 60 * 1000;
const MAX_TIMER_DELAY_MS = 24 * 60 * 60 * 1000;

const REFRESH_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M20 11a8.1 8.1 0 0 0-14.9-4M4 4v4h4"/>' +
  '<path d="M4 13a8.1 8.1 0 0 0 14.9 4M20 20v-4h-4"/>' +
  '</svg>';

function alertIconSvg(className: string): string {
  return (
    `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    '<path d="M10.3 3.9 2.4 17.5A1.8 1.8 0 0 0 4 20.2h16a1.8 1.8 0 0 0 1.6-2.7L13.7 3.9a1.95 1.95 0 0 0-3.4 0Z"/>' +
    '<path d="M12 9v4.2"/><path d="M12 16.8h.01"/>' +
    '</svg>'
  );
}

function configFingerprint(raw: Record<string, unknown>): string {
  const keys = Object.keys(raw).sort();
  return JSON.stringify(keys.map((key) => [key, raw[key]]));
}

/**
 * The upstream request span. The chart/text view uses forecast_days, while an
 * enabled timetable asks for the maximum supported span so it can list all
 * available days from the same single per-location request.
 */
function getRequestWindow(
  now: number,
  config: ResolvedConfig
): ForecastWindow {
  const days = config.showTimetable
    ? Math.max(config.forecastDays, MAX_FORECAST_DAYS)
    : config.forecastDays;
  return getForecastWindow(now, config.timezone, days);
}

/**
 * True when an existing forecast already covers the currently requested
 * display window. This lets disabling the timetable reuse the wider forecast
 * already in memory instead of issuing a narrower request.
 */
function forecastCoversWindow(
  forecast: TideForecast | null,
  window: ForecastWindow
): boolean {
  return (
    forecast !== null &&
    forecast.window.start === window.start &&
    forecast.window.end >= window.end
  );
}

/* ------------------------------------------------------------------------- */
/* Card element                                                              */
/* ------------------------------------------------------------------------- */

export class ViewTideCard extends HTMLElement {
  private readonly _root: ShadowRoot;

  private _rawConfig: Record<string, unknown> | null = null;
  private _rawConfigFingerprint = '';
  private _config: ResolvedConfig | null = null;
  private _hass: HassLike | null = null;
  private _hassContextKey = '';

  private _connected = false;
  private _forecast: TideForecast | null = null;
  private _forecastSignature: string | null = null;
  private _error: UiError | null = null;
  private _errorSignature: string | null = null;
  private _loading = false;
  private _refreshing = false;
  private _requestToken = 0;
  private _failureCount = 0;

  private _timer: number | null = null;
  private _nextFetchAt: number | null = null;

  private _resizeObserver: ResizeObserver | null = null;
  private _windowResizeAttached = false;
  private _resizeFrame: number | null = null;
  private _lastChartWidth = 0;

  private _model: TideChartModel | null = null;
  private _pinnedIndex: number | null = null;
  private _activeTooltipIndex: number | null = null;

  private _rootListenersAttached = false;
  private _documentListenerAttached = false;

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open' });
  }

  /* ------------------------------ public API ---------------------------- */

  static getStubConfig(): Record<string, unknown> {
    return {
      type: 'custom:view-tide-card',
      name: 'Auckland',
      latitude: -36.8485,
      longitude: 174.7635,
      api_key: '',
      refresh_interval: DEFAULT_REFRESH_INTERVAL_MS / 60000,
      forecast_days: DEFAULT_FORECAST_DAYS,
      view: DEFAULT_VIEW,
      chart_height: DEFAULT_CHART_HEIGHT,
      show_heights: false,
      show_times: true,
      show_timetable: DEFAULT_SHOW_TIMETABLE,
    };
  }

  static getConfigElement(): HTMLElement {
    return document.createElement('view-tide-editor');
  }

  /** Instance aliases keep compatibility with both HA editor call styles. */
  getStubConfig(): Record<string, unknown> {
    return ViewTideCard.getStubConfig();
  }

  getConfigElement(): HTMLElement {
    return ViewTideCard.getConfigElement();
  }

  setConfig(config: unknown): void {
    if (!isRecord(config)) {
      throw new Error('View Tide configuration error: configuration must be an object.');
    }
    const raw: Record<string, unknown> = { ...config };
    const fingerprint = configFingerprint(raw);
    if (this._rawConfig && fingerprint === this._rawConfigFingerprint) {
      return;
    }

    // Throws readable, static messages without echoing the API key.
    const resolved = validateConfigOrThrow(raw, this._hass);
    const previous = this._config;
    const fetchChanged = !previous || previous.fetchKey !== resolved.fetchKey;

    this._rawConfig = raw;
    this._rawConfigFingerprint = fingerprint;
    this._config = resolved;

    if (fetchChanged) {
      this._invalidateFetchState();
    }
    this._syncDarkAttribute();
    this._render();
    if (this._connected) {
      this._ensureForecast();
    }
  }

  set hass(hass: HassLike | null | undefined) {
    const next = hass ?? null;
    this._hass = next;
    this._syncDarkAttribute();

    const contextKey = this._computeHassContextKey(next);
    const hadConfig = this._config !== null && this._rawConfig !== null;
    if (!hadConfig) {
      this._hassContextKey = contextKey;
      return;
    }
    if (contextKey === this._hassContextKey) {
      return;
    }
    this._hassContextKey = contextKey;

    // A coordinate time-zone lookup normally supplies the zone; Home
    // Assistant's configured zone is only a fallback if that lookup fails.
    let fetchChanged = false;
    if (this._config && !this._config.timezoneExplicit && this._rawConfig) {
      const candidate = resolveConfig(this._rawConfig, next);
      if (
        candidate.issues.length === 0 &&
        candidate.fetchKey !== this._config.fetchKey
      ) {
        this._config = candidate;
        fetchChanged = true;
      }
    }

    this._syncDarkAttribute();
    if (fetchChanged) {
      this._invalidateFetchState();
    }
    this._render();
    if (this._connected) {
      this._ensureForecast();
    }
  }

  connectedCallback(): void {
    if (this._connected) {
      return;
    }
    this._connected = true;
    this._attachRootListeners();
    this._attachDocumentListener();
    this._setupResizeHandling();
    this._syncDarkAttribute();
    if (this._config) {
      this._render();
      this._ensureForecast();
    }
  }

  disconnectedCallback(): void {
    this._connected = false;
    this._detachRootListeners();
    this._detachDocumentListener();
    this._teardownResizeHandling();
    this._clearTimer();
    // Ignore any request that finishes after this element left the DOM.
    this._requestToken += 1;
    this._loading = false;
    this._refreshing = false;
    this._hideTooltip(true);
  }

  getCardSize(): number {
    const height = this._config?.chartHeight ?? DEFAULT_CHART_HEIGHT;
    const base = Math.max(3, Math.ceil((height + 86) / 50));
    if (!this._config?.showTimetable) {
      return base;
    }
    return base + MAX_FORECAST_DAYS + 1;
  }

  /* ---------------------------- hass context ---------------------------- */

  private _resolveDark(): boolean {
    const themeFlag = this._hass?.themes?.darkMode;
    if (typeof themeFlag === 'boolean') {
      return themeFlag;
    }
    if (typeof document !== 'undefined') {
      if (
        document.body?.classList.contains('dark-theme') ||
        document.documentElement.classList.contains('dark-theme')
      ) {
        return true;
      }
    }
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function'
    ) {
      try {
        return window.matchMedia('(prefers-color-scheme: dark)').matches;
      } catch {
        return false;
      }
    }
    return false;
  }

  private _syncDarkAttribute(): void {
    this.setAttribute('data-dark', this._resolveDark() ? 'true' : 'false');
  }

  private _computeHassContextKey(hass: HassLike | null): string {
    const dark = this._resolveDark() ? '1' : '0';
    const locale = getHassLanguage(hass);
    const hour12 = resolveHour12(locale, getHassTimeFormat(hass)) ? '1' : '0';
    const tzHint =
      typeof hass?.config?.time_zone === 'string'
        ? hass.config.time_zone
        : '';
    return `${dark}|${locale}|${hour12}|${tzHint}`;
  }

  private _formatContext() {
    const timezone = this._config?.timezone ?? getBrowserTimezone();
    return getHassFormatContext(this._hass, timezone);
  }

  /* --------------------------- fetch lifecycle -------------------------- */

  private _invalidateFetchState(): void {
    this._clearTimer();
    this._requestToken += 1;
    this._forecast = null;
    this._forecastSignature = null;
    this._error = null;
    this._errorSignature = null;
    this._loading = false;
    this._refreshing = false;
    this._failureCount = 0;
    this._model = null;
    this._pinnedIndex = null;
    this._activeTooltipIndex = null;
  }

  private _clearTimer(): void {
    if (this._timer !== null) {
      window.clearTimeout(this._timer);
      this._timer = null;
    }
    this._nextFetchAt = null;
  }

  private _scheduleAt(delayMs: number): void {
    this._clearTimer();
    const delay = Math.max(
      0,
      Math.min(MAX_TIMER_DELAY_MS, Math.round(delayMs))
    );
    this._nextFetchAt = Date.now() + delay;
    this._timer = window.setTimeout(() => {
      this._timer = null;
      this._nextFetchAt = null;
      if (!this._connected) {
        return;
      }
      void this._requestForecast(false);
    }, delay);
  }

  private _scheduleFromForecast(now: number): void {
    const config = this._config;
    const forecast = this._forecast;
    if (!config || !forecast || !this._connected) {
      return;
    }
    const refreshAt = forecast.fetchedAt + config.refreshIntervalMs;
    const midnightAt =
      getNextLocalMidnight(now, config.timezone) + MIDNIGHT_GRACE_MS;
    this._scheduleAt(Math.min(refreshAt, midnightAt) - now);
  }

  private _scheduleAfterError(ui: UiError, now: number): void {
    const config = this._config;
    if (!config || !this._connected) {
      return;
    }
    let delay: number;
    if (ui.kind === 'quota') {
      delay = ui.retryAfterMs ?? RATE_LIMIT_FALLBACK_MS;
    } else if (ui.kind === 'rate_limit') {
      delay = ui.retryAfterMs ?? RATE_LIMIT_FALLBACK_MS;
    } else if (ui.kind === 'network' || ui.kind === 'server') {
      const exponent = Math.min(Math.max(this._failureCount - 1, 0), 5);
      delay = Math.min(
        config.refreshIntervalMs,
        ERROR_BACKOFF_MAX_MS,
        ERROR_BACKOFF_BASE_MS * 2 ** exponent
      );
    } else {
      delay = config.refreshIntervalMs;
    }
    this._scheduleAt(Math.max(1000, delay) + Math.max(0, now - Date.now()));
  }

  private _ensureForecast(): void {
    const config = this._config;
    const hass = this._hass;
    if (!this._connected || !config || !hass || this._loading) {
      return;
    }
    const now = Date.now();
    const window = getRequestWindow(now, config);
    const signature = requestSignature(config, window);
    const hasCurrentForecast =
      this._forecast !== null &&
      (this._forecastSignature === signature ||
        forecastCoversWindow(this._forecast, window));
    const hasCurrentError =
      this._error !== null && this._errorSignature === signature;
    const forecastFresh =
      hasCurrentForecast &&
      this._error === null &&
      this._forecast !== null &&
      now - this._forecast.fetchedAt < config.refreshIntervalMs;

    if (forecastFresh) {
      if (this._timer === null) {
        this._scheduleFromForecast(now);
      }
      return;
    }
    if (
      hasCurrentError &&
      this._timer !== null &&
      this._nextFetchAt !== null &&
      this._nextFetchAt > now
    ) {
      return;
    }
    this._clearTimer();
    void this._requestForecast(false);
  }

  private _manualRefresh(): void {
    if (this._loading) {
      return;
    }
    void this._requestForecast(true);
  }

  private async _requestForecast(force: boolean): Promise<void> {
    const config = this._config;
    if (!config || !this._connected || !this._hass || this._loading) {
      return;
    }

    const now = Date.now();
    const window = getRequestWindow(now, config);
    const signature = requestSignature(config, window);
    const token = ++this._requestToken;

    this._clearTimer();
    this._loading = true;
    this._refreshing = true;
    if (!this._forecast) {
      this._error = null;
      this._errorSignature = null;
    }
    this._model = null;
    this._pinnedIndex = null;
    this._activeTooltipIndex = null;
    this._render();

    try {
      const forecast = await loadTideForecast(config, window, { force });
      if (
        token !== this._requestToken ||
        !this._connected ||
        !this._config ||
        this._config.fetchKey !== config.fetchKey
      ) {
        return;
      }

      // Valid JSON with no events inside the configured display days is not
      // useful as a forecast; treat it like an empty Stormglass response.
      const displayWindow = limitForecastWindow(window, config.forecastDays);
      if (filterEventsForWindow(forecast.events, displayWindow).length === 0) {
        throw new TideApiError(
          'empty',
          'Stormglass returned no tide extremes inside the forecast window.'
        );
      }

      const completedAt = Date.now();
      this._forecast = forecast;
      this._forecastSignature = signature;
      this._error = null;
      this._errorSignature = null;
      this._failureCount = 0;
      this._loading = false;
      this._refreshing = false;
      this._model = null;
      this._pinnedIndex = null;
      this._activeTooltipIndex = null;

      const currentWindow = getRequestWindow(completedAt, config);
      if (
        currentWindow.start !== window.start ||
        !forecastCoversWindow(forecast, currentWindow)
      ) {
        // The local date rolled over, or the timetable option was enabled
        // while this narrower request was in flight. Show the fresh result
        // and immediately fetch the window now needed.
        this._render();
        this._scheduleAt(500);
      } else {
        this._render();
        this._scheduleFromForecast(completedAt);
      }
    } catch (error) {
      if (
        token !== this._requestToken ||
        !this._connected ||
        !this._config ||
        this._config.fetchKey !== config.fetchKey
      ) {
        return;
      }
      const failedAt = Date.now();
      const uiError = describeTideError(error, failedAt, config.forecastDays);
      this._loading = false;
      this._refreshing = false;
      this._failureCount += 1;
      this._error = uiError;
      this._errorSignature = signature;
      this._model = null;
      this._pinnedIndex = null;
      this._activeTooltipIndex = null;
      // Keep this._forecast untouched so a transient failure never discards
      // the last successful chart.
      this._scheduleAfterError(uiError, failedAt);
      this._render();
    }
  }

  /* ------------------------------ rendering ----------------------------- */

  private _render(fallbackOnChartError = true): void {
    const config = this._config;
    if (!config) {
      return;
    }
    this._syncDarkAttribute();
    const ctx = this._formatContext();
    const forecast = this._forecast;
    const error = this._error;
    const busy = this._loading || this._refreshing;

    const title = `${config.name} ${config.forecastDays} Day Tides`;
    const refreshLabel = busy
      ? 'Refreshing tide forecast'
      : 'Refresh tide forecast';
    const header =
      `<div class="vt-header">` +
      `<h2 class="vt-title">${escapeHtml(title)}</h2>` +
      `<button class="vt-refresh${busy ? ' vt-refresh--busy' : ''}" type="button" data-action="refresh" aria-label="${refreshLabel}" title="${refreshLabel}"${busy ? ' disabled' : ''}>${REFRESH_ICON_SVG}</button>` +
      `</div>`;

    let body = '';
    if (forecast) {
      const now = Date.now();
      const displayWindow = limitForecastWindow(
        forecast.window,
        config.forecastDays
      );
      const displayForecast =
        displayWindow === forecast.window
          ? forecast
          : { ...forecast, window: displayWindow };
      if (error) {
        body += this._alertHtml(forecast, error, ctx, busy);
      }
      if (config.view === 'text') {
        body += renderTextTideHtml(displayForecast, now, ctx, config.name);
      } else {
        body +=
          `<div class="vt-chart-wrap">` +
          `<div class="vt-chart-mount"></div>` +
          `<div class="vt-tooltip" role="tooltip" hidden></div>` +
          `</div>`;
        body += this._screenReaderListHtml(displayForecast, ctx);
      }
      if (config.showTimetable) {
        body += renderTideTimetableHtml(forecast, now, ctx, config.name);
      }
    } else if (error) {
      body += this._errorPanelHtml(error, ctx, busy, config.chartHeight);
    } else {
      body += this._loadingPanelHtml(config.chartHeight, config.forecastDays);
    }

    this._root.innerHTML =
      `<style>${CARD_STYLES}</style>` +
      `<div class="vt-card">` +
      `${header}` +
      `<div class="vt-divider" role="presentation"></div>` +
      `<div class="vt-body">${body}</div>` +
      `</div>`;

    this._model = null;
    this._pinnedIndex = null;
    this._activeTooltipIndex = null;

    if (forecast && config.view === 'graphical') {
      const ok = this._renderChartOnly();
      if (!ok && fallbackOnChartError) {
        this._forecast = null;
        this._forecastSignature = null;
        this._error = describeTideError(
          new TideApiError('malformed', 'The chart could not be rendered.'),
          Date.now(),
          config.forecastDays
        );
        this._errorSignature = null;
        this._render(false);
      }
    }
  }

  private _measureChartWidth(): number {
    const mount = this._root.querySelector('.vt-chart-mount') as HTMLElement | null;
    if (mount) {
      const measured = Math.round(mount.clientWidth || mount.getBoundingClientRect().width || 0);
      if (measured > 0) {
        return measured;
      }
    }
    const hostWidth = Math.round(this.clientWidth || this.getBoundingClientRect().width || 0);
    if (hostWidth > 0) {
      return Math.max(120, hostWidth - 34);
    }
    return 600;
  }

  private _renderChartOnly(): boolean {
    const config = this._config;
    const forecast = this._forecast;
    const mount = this._root.querySelector('.vt-chart-mount') as HTMLElement | null;
    if (!config || !forecast || !mount || config.view !== 'graphical') {
      return false;
    }
    const ctx = this._formatContext();
    const width = this._measureChartWidth();
    const displayWindow = limitForecastWindow(
      forecast.window,
      config.forecastDays
    );
    const displayForecast =
      displayWindow === forecast.window
        ? forecast
        : { ...forecast, window: displayWindow };
    let model: TideChartModel;
    try {
      model = buildTideChartModel(displayForecast, {
        width,
        height: config.chartHeight,
        showHeights: config.showHeights,
        showTimes: config.showTimes,
        locale: ctx.locale,
        timezone: ctx.timezone,
        hour12: ctx.hour12,
        ariaLabel: `${config.name} ${config.forecastDays} day tide chart`,
      });
    } catch {
      return false;
    }

    this._model = model;
    this._lastChartWidth = width;
    mount.innerHTML = renderTideChartSvg(model);

    const tooltip = this._root.querySelector('.vt-tooltip') as HTMLElement | null;
    if (tooltip) {
      tooltip.hidden = true;
      tooltip.classList.remove('vt-tooltip--low');
      tooltip.removeAttribute('aria-label');
    }
    this._pinnedIndex = null;
    this._activeTooltipIndex = null;
    return true;
  }

  private _loadingPanelHtml(chartHeight: number, forecastDays: number): string {
    return (
      `<div class="vt-state" role="status" aria-live="polite" style="min-height:${Math.max(120, chartHeight)}px">` +
      `<div class="vt-spinner" aria-hidden="true"></div>` +
      `<div class="vt-state-title">Loading tide forecast…</div>` +
      `<div class="vt-state-msg">Fetching ${forecastDays} ${forecastDays === 1 ? 'day' : 'days'} of high and low tides.</div>` +
      `</div>`
    );
  }

  private _nextAttemptHint(ctx: ReturnType<ViewTideCard['_formatContext']>): string {
    if (this._nextFetchAt === null) {
      return '';
    }
    return `Next automatic attempt at ${formatTimeFull(this._nextFetchAt, ctx)}.`;
  }

  private _errorPanelHtml(
    error: UiError,
    ctx: ReturnType<ViewTideCard['_formatContext']>,
    busy: boolean,
    chartHeight: number
  ): string {
    const hint = this._nextAttemptHint(ctx);
    return (
      `<div class="vt-state vt-state--error" role="alert" style="min-height:${Math.max(120, chartHeight)}px">` +
      `${alertIconSvg('vt-state-icon')}` +
      `<div class="vt-state-title">${escapeHtml(error.title)}</div>` +
      `<div class="vt-state-msg">${escapeHtml(error.message)}</div>` +
      `${hint ? `<div class="vt-state-hint">${escapeHtml(hint)}</div>` : ''}` +
      `<button class="vt-btn" type="button" data-action="refresh"${busy ? ' disabled' : ''}>${REFRESH_ICON_SVG}<span>Try again</span></button>` +
      `</div>`
    );
  }

  private _alertHtml(
    forecast: TideForecast,
    error: UiError,
    ctx: ReturnType<ViewTideCard['_formatContext']>,
    busy: boolean
  ): string {
    const savedAt = `${formatDayHeading(forecast.fetchedAt, ctx.timezone, ctx.locale, 'full')}, ${formatTimeFull(forecast.fetchedAt, ctx)}`;
    const hint = this._nextAttemptHint(ctx);
    const message = `Showing saved forecast from ${savedAt}. ${error.message}${hint ? ` ${hint}` : ''}`;
    return (
      `<div class="vt-alert" role="alert">` +
      `${alertIconSvg('vt-alert-icon')}` +
      `<div class="vt-alert-content">` +
      `<span class="vt-alert-title">${escapeHtml(error.title)}</span>` +
      `<span class="vt-alert-msg">${escapeHtml(message)}</span>` +
      `</div>` +
      `<button class="vt-link-btn" type="button" data-action="refresh"${busy ? ' disabled' : ''}>Retry</button>` +
      `</div>`
    );
  }

  private _screenReaderListHtml(
    forecast: TideForecast,
    ctx: ReturnType<ViewTideCard['_formatContext']>
  ): string {
    const events = filterEventsForWindow(forecast.events, forecast.window);
    const items = events
      .map((event) => {
        const typeLabel = event.type === 'high' ? 'High tide' : 'Low tide';
        const day = formatDayHeading(event.time, ctx.timezone, ctx.locale, 'full');
        const time = formatTimeFull(event.time, ctx);
        const height = formatHeightMetres(event.height, ctx.locale, 2);
        return `<li>${escapeHtml(typeLabel)}, ${escapeHtml(day)}, ${escapeHtml(time)}, height ${escapeHtml(height)}</li>`;
      })
      .join('');
    return `<ul class="vt-sr-only" aria-label="Tide events in this forecast">${items}</ul>`;
  }

  /* --------------------------- resize handling -------------------------- */

  private _setupResizeHandling(): void {
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => {
        this._queueResizeRender();
      });
      this._resizeObserver.observe(this);
    } else if (typeof window !== 'undefined') {
      window.addEventListener('resize', this._onWindowResize);
      this._windowResizeAttached = true;
    }
  }

  private _teardownResizeHandling(): void {
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (this._windowResizeAttached) {
      window.removeEventListener('resize', this._onWindowResize);
      this._windowResizeAttached = false;
    }
    if (this._resizeFrame !== null) {
      cancelAnimationFrame(this._resizeFrame);
      this._resizeFrame = null;
    }
  }

  private readonly _onWindowResize = (): void => {
    this._queueResizeRender();
  };

  private _queueResizeRender(): void {
    if (
      !this._connected ||
      !this._forecast ||
      !this._model ||
      this._resizeFrame !== null
    ) {
      return;
    }
    this._resizeFrame = requestAnimationFrame(() => {
      this._resizeFrame = null;
      if (!this._connected || !this._forecast || !this._model) {
        return;
      }
      if (Math.abs(this._measureChartWidth() - this._lastChartWidth) > 0.5) {
        this._renderChartOnly();
      }
    });
  }

  /* ------------------------- interactions / tooltip --------------------- */

  private readonly _onRootClick = (event: MouseEvent): void => {
    const target = event.target;
    const actionEl =
      target instanceof Element
        ? (target.closest('[data-action]') as HTMLElement | null)
        : null;
    if (actionEl) {
      if (actionEl.getAttribute('data-action') === 'refresh') {
        event.preventDefault();
        this._manualRefresh();
      }
      return;
    }

    const index = this._markerIndexFromEvent(target);
    if (index !== null) {
      if (this._pinnedIndex === index) {
        this._hideTooltip(true);
      } else {
        this._pinnedIndex = index;
        this._showTooltip(index);
      }
      return;
    }

    if (this._pinnedIndex !== null || this._activeTooltipIndex !== null) {
      this._hideTooltip(true);
    }
  };

  private readonly _onRootPointerOver = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') {
      return;
    }
    const index = this._markerIndexFromEvent(event.target);
    if (index !== null) {
      this._showTooltip(index);
    }
  };

  private readonly _onRootPointerOut = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const marker = target.closest('.vt-marker');
    if (!marker) {
      return;
    }
    const related = event.relatedTarget;
    if (related instanceof Node && marker.contains(related)) {
      return;
    }
    if (this._pinnedIndex !== null) {
      this._showTooltip(this._pinnedIndex);
    } else {
      this._hideTooltip(false);
    }
  };

  private readonly _onRootFocusIn = (event: FocusEvent): void => {
    const index = this._markerIndexFromEvent(event.target);
    if (index !== null) {
      this._showTooltip(index);
    }
  };

  private readonly _onRootFocusOut = (event: FocusEvent): void => {
    const index = this._markerIndexFromEvent(event.target);
    if (index === null) {
      return;
    }
    const related = event.relatedTarget;
    if (related instanceof Element && related.closest('.vt-marker') === this._root.querySelector(`.vt-marker[data-index="${index}"]`)) {
      return;
    }
    if (this._pinnedIndex === null) {
      this._hideTooltip(false);
    }
  };

  private readonly _onRootKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      if (this._activeTooltipIndex !== null || this._pinnedIndex !== null) {
        event.preventDefault();
        this._hideTooltip(true);
      }
      return;
    }
    const index = this._markerIndexFromEvent(event.target);
    if (index === null) {
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (this._pinnedIndex === index) {
        this._hideTooltip(true);
      } else {
        this._pinnedIndex = index;
        this._showTooltip(index);
      }
      return;
    }
    const navigationKeys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
    if (!navigationKeys.includes(event.key)) {
      return;
    }
    const markers = Array.from(
      this._root.querySelectorAll<SVGGElement>('.vt-marker')
    );
    if (markers.length === 0) {
      return;
    }
    event.preventDefault();
    let next = index;
    if (event.key === 'ArrowRight') next = Math.min(markers.length - 1, index + 1);
    else if (event.key === 'ArrowLeft') next = Math.max(0, index - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = markers.length - 1;
    if (this._pinnedIndex !== null) {
      this._pinnedIndex = next;
    }
    markers[next]?.focus();
  };

  private readonly _onDocumentPointerDown = (event: Event): void => {
    if (this._pinnedIndex === null && this._activeTooltipIndex === null) {
      return;
    }
    const path =
      typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (!path.includes(this)) {
      this._hideTooltip(true);
    }
  };

  private _markerIndexFromEvent(target: EventTarget | null): number | null {
    if (!(target instanceof Element)) {
      return null;
    }
    const marker = target.closest('.vt-marker');
    if (!marker) {
      return null;
    }
    const index = Number(marker.getAttribute('data-index'));
    if (!Number.isInteger(index) || index < 0) {
      return null;
    }
    return index;
  }

  private _setActiveMarker(index: number | null): void {
    const markers = this._root.querySelectorAll<SVGGElement>('.vt-marker');
    markers.forEach((marker) => {
      const markerIndex = Number(marker.getAttribute('data-index'));
      marker.classList.toggle(
        'vt-marker--active',
        index !== null && markerIndex === index
      );
    });
  }

  private _showTooltip(index: number): void {
    const model = this._model;
    if (!model) {
      return;
    }
    const marker = model.markers[index];
    const wrap = this._root.querySelector('.vt-chart-wrap') as HTMLElement | null;
    const tooltip = this._root.querySelector('.vt-tooltip') as HTMLElement | null;
    if (!marker || !wrap || !tooltip) {
      return;
    }

    const typeEl = document.createElement('div');
    typeEl.className = 'vt-tooltip-type';
    typeEl.textContent = marker.typeUpper;

    const makeRow = (label: string, value: string): HTMLDivElement => {
      const row = document.createElement('div');
      row.className = 'vt-tooltip-row';
      const labelEl = document.createElement('span');
      labelEl.textContent = `${label}: `;
      const valueEl = document.createElement('strong');
      valueEl.textContent = value;
      row.append(labelEl, valueEl);
      return row;
    };

    tooltip.replaceChildren(
      typeEl,
      makeRow('Time', marker.fullTime),
      makeRow('Height', marker.heightText)
    );
    tooltip.classList.toggle('vt-tooltip--low', marker.type === 'low');
    tooltip.setAttribute(
      'aria-label',
      `${marker.typeUpper}. Time: ${marker.fullTime}. Height: ${marker.heightText}.`
    );
    tooltip.hidden = false;

    const wrapWidth = Math.max(1, wrap.clientWidth);
    const wrapHeight = Math.max(1, wrap.clientHeight || model.height);
    const scaleX = wrapWidth / model.width;
    const markerX = marker.x * scaleX;
    const markerY = marker.y;

    const tooltipWidth = tooltip.offsetWidth;
    const tooltipHeight = tooltip.offsetHeight;
    const half = tooltipWidth / 2;
    let left = Math.min(Math.max(markerX, 4), Math.max(4, wrapWidth - 4));
    left = Math.min(
      Math.max(left, half + 4),
      Math.max(half + 4, wrapWidth - half - 4)
    );

    let top = markerY - tooltipHeight - 12;
    if (top < 2) {
      top = markerY + 16;
    }
    top = Math.min(
      Math.max(top, 2),
      Math.max(2, wrapHeight - tooltipHeight - 2)
    );

    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.style.top = `${Math.round(top)}px`;

    this._activeTooltipIndex = index;
    this._setActiveMarker(index);
  }

  private _hideTooltip(clearPinned: boolean): void {
    if (clearPinned) {
      this._pinnedIndex = null;
    }
    this._activeTooltipIndex = null;
    const tooltip = this._root.querySelector('.vt-tooltip') as HTMLElement | null;
    if (tooltip) {
      tooltip.hidden = true;
    }
    this._setActiveMarker(null);
  }

  /* ----------------------------- listeners ------------------------------ */

  private _attachRootListeners(): void {
    if (this._rootListenersAttached) {
      return;
    }
    // ShadowRoot's typed overload only knows `slotchange`; the card handles
    // delegated events from any of its shadow descendants.
    const root = this._root as unknown as EventTarget;
    root.addEventListener('click', this._onRootClick as EventListener);
    root.addEventListener('pointerover', this._onRootPointerOver as EventListener);
    root.addEventListener('pointerout', this._onRootPointerOut as EventListener);
    root.addEventListener('focusin', this._onRootFocusIn as EventListener);
    root.addEventListener('focusout', this._onRootFocusOut as EventListener);
    root.addEventListener('keydown', this._onRootKeyDown as EventListener);
    this._rootListenersAttached = true;
  }

  private _detachRootListeners(): void {
    if (!this._rootListenersAttached) {
      return;
    }
    const root = this._root as unknown as EventTarget;
    root.removeEventListener('click', this._onRootClick as EventListener);
    root.removeEventListener('pointerover', this._onRootPointerOver as EventListener);
    root.removeEventListener('pointerout', this._onRootPointerOut as EventListener);
    root.removeEventListener('focusin', this._onRootFocusIn as EventListener);
    root.removeEventListener('focusout', this._onRootFocusOut as EventListener);
    root.removeEventListener('keydown', this._onRootKeyDown as EventListener);
    this._rootListenersAttached = false;
  }

  private _attachDocumentListener(): void {
    if (this._documentListenerAttached || typeof document === 'undefined') {
      return;
    }
    document.addEventListener('pointerdown', this._onDocumentPointerDown, true);
    this._documentListenerAttached = true;
  }

  private _detachDocumentListener(): void {
    if (!this._documentListenerAttached || typeof document === 'undefined') {
      return;
    }
    document.removeEventListener(
      'pointerdown',
      this._onDocumentPointerDown,
      true
    );
    this._documentListenerAttached = false;
  }
}

/* ------------------------------------------------------------------------- */
/* Registration                                                              */
/* ------------------------------------------------------------------------- */

if (
  typeof customElements !== 'undefined' &&
  !customElements.get('view-tide-card')
) {
  customElements.define('view-tide-card', ViewTideCard);
}

declare global {
  interface Window {
    customCards?: Array<Record<string, unknown>>;
  }
}

if (typeof window !== 'undefined') {
  window.customCards = window.customCards || [];
  if (
    !window.customCards.some(
      (card) => card && card.type === 'view-tide-card'
    )
  ) {
    window.customCards.push({
      type: 'view-tide-card',
      name: 'View Tide',
      description:
        'Multi-day Stormglass tide forecast with a smooth SVG chart, high/low markers and interactive tooltips.',
      preview: true,
    });
  }
}
