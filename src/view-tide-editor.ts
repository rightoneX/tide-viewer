/**
 * Visual configuration editor for View Tide.
 *
 * Registered as `<view-tide-editor>` and returned from the card's
 * `getConfigElement()`. Emits `config-changed` with `{ config }` only while
 * the form is valid, and shows inline messages otherwise.
 */

import { resolveConfig } from './config';
import {
  escapeHtml,
  detectTimezone,
  getBrowserTimezone,
  getHassTimezone,
  isRecord,
} from './tide-utils';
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
  type HassLike,
} from './types';

const DEFAULT_REFRESH_MINUTES = DEFAULT_REFRESH_INTERVAL_MS / 60_000;

interface EditorValues {
  name: string;
  latitude: string;
  longitude: string;
  apiKey: string;
  proxyUrl: string;
  timezone: string;
  refreshInterval: string;
  forecastDays: string;
  view: string;
  chartHeight: string;
  datum: string;
  showHeights: boolean;
  showTimes: boolean;
  showTimetable: boolean;
}

function stringValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return fallback;
}

function readEditorValues(config: Record<string, unknown>): EditorValues {
  const refresh =
    config.refresh_interval ?? config.refresh_interval_minutes;
  const forecastDays = config.forecast_days ?? config.days;
  const chartHeight = config.chart_height;
  const datumRaw = stringValue(config.datum).trim().toUpperCase();
  return {
    name: stringValue(config.name),
    latitude: stringValue(config.latitude),
    longitude: stringValue(config.longitude),
    apiKey: stringValue(config.api_key),
    proxyUrl: stringValue(config.proxy_url),
    timezone: stringValue(config.timezone ?? config.time_zone),
    refreshInterval:
      refresh === undefined || refresh === null || refresh === ''
        ? String(DEFAULT_REFRESH_MINUTES)
        : stringValue(refresh),
    forecastDays:
      forecastDays === undefined || forecastDays === null || forecastDays === ''
        ? String(DEFAULT_FORECAST_DAYS)
        : stringValue(forecastDays),
    view:
      config.view === undefined || config.view === null || config.view === ''
        ? DEFAULT_VIEW
        : stringValue(config.view),
    chartHeight:
      chartHeight === undefined || chartHeight === null || chartHeight === ''
        ? String(DEFAULT_CHART_HEIGHT)
        : stringValue(chartHeight),
    datum: datumRaw || 'MSL',
    showHeights: booleanValue(config.show_heights, false),
    showTimes: booleanValue(config.show_times, true),
    showTimetable: booleanValue(
      config.show_timetable,
      DEFAULT_SHOW_TIMETABLE
    ),
  };
}

/** Canonical state used to avoid rebuilding the form after our own emits. */
function formState(config: Record<string, unknown>): string {
  const values = readEditorValues(config);
  return JSON.stringify({
    ...values,
    name: values.name.trim(),
    latitude: values.latitude.trim(),
    longitude: values.longitude.trim(),
    apiKey: values.apiKey.trim(),
    proxyUrl: values.proxyUrl.trim(),
    timezone: values.timezone.trim(),
    refreshInterval: values.refreshInterval.trim(),
    forecastDays: values.forecastDays.trim(),
    view: values.view.trim().toLowerCase(),
    chartHeight: values.chartHeight.trim(),
    datum: values.datum.trim().toUpperCase(),
  });
}

function parseNumericInput(raw: string): number | string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) {
    const value = Number(trimmed);
    if (Number.isFinite(value)) {
      return value;
    }
  }
  return trimmed;
}

const EDITOR_STYLES = /* css */ `
:host {
  display: block;
  --vt-ed-text: var(--primary-text-color, #1f2937);
  --vt-ed-secondary: var(--secondary-text-color, #667085);
  --vt-ed-border: var(--divider-color, #c9ced6);
  --vt-ed-accent: var(--primary-color, #3d6fe8);
  --vt-ed-error: var(--error-color, #c62828);
  --vt-ed-input-bg: var(--card-background-color, var(--ha-card-background, #ffffff));
  --vt-ed-panel: var(--card-background-color, transparent);
  font-family: var(--paper-font-body1_-_font-family, "Roboto", "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, sans-serif);
  color: var(--vt-ed-text);
}

*, *::before, *::after { box-sizing: border-box; }

.vt-form {
  display: flex;
  flex-direction: column;
  gap: 13px;
  width: 100%;
  min-width: 0;
  padding: 2px 2px 10px;
}

.vt-form-intro {
  margin: 0;
  color: var(--vt-ed-secondary);
  font-size: 12.5px;
  line-height: 1.45;
}

.vt-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.vt-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.vt-field--wide { grid-column: 1 / -1; }

.vt-label {
  display: block;
  color: var(--vt-ed-text);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: 0.005em;
}

.vt-optional {
  color: var(--vt-ed-secondary);
  font-weight: 400;
}

.vt-input {
  display: block;
  width: 100%;
  min-width: 0;
  margin: 0;
  padding: 9px 10px;
  border: 1px solid var(--vt-ed-border);
  border-radius: 7px;
  background: var(--vt-ed-input-bg);
  color: var(--vt-ed-text);
  font: inherit;
  font-size: 14px;
  line-height: 1.25;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.vt-input::placeholder {
  color: var(--vt-ed-secondary);
  opacity: 0.72;
}

.vt-input:focus {
  outline: none;
  border-color: var(--vt-ed-accent);
  box-shadow: 0 0 0 2px rgba(61, 111, 232, 0.22);
}

.vt-input[aria-invalid="true"] {
  border-color: var(--vt-ed-error);
}

.vt-input-group {
  position: relative;
  display: flex;
  min-width: 0;
}

.vt-input-group .vt-input { padding-right: 62px; }

.vt-eye {
  position: absolute;
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
  padding: 5px 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--vt-ed-accent);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.vt-eye:hover { background: rgba(127, 127, 127, 0.12); }
.vt-eye:focus-visible { outline: 2px solid var(--vt-ed-accent); outline-offset: 1px; }

.vt-help {
  margin: 0;
  color: var(--vt-ed-secondary);
  font-size: 11.5px;
  line-height: 1.42;
  overflow-wrap: anywhere;
}

.vt-help--warn {
  padding: 7px 9px;
  border-radius: 6px;
  background: rgba(191, 119, 23, 0.1);
  color: var(--vt-ed-text);
}

.vt-tz-hint { margin-top: -1px; }

.vt-error {
  display: none;
  color: var(--vt-ed-error);
  font-size: 11.5px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.vt-error:not(:empty) { display: block; }

.vt-toggles {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 10px 11px;
  border: 1px solid var(--vt-ed-border);
  border-radius: 9px;
}

.vt-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  cursor: pointer;
}

.vt-switch-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.vt-switch-title {
  color: var(--vt-ed-text);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
}

.vt-switch-desc {
  color: var(--vt-ed-secondary);
  font-size: 11.5px;
  line-height: 1.35;
}

.vt-switch {
  position: relative;
  flex: 0 0 auto;
  width: 38px;
  height: 22px;
  margin: 0;
  border: 0;
  border-radius: 999px;
  background: var(--vt-ed-border);
  appearance: none;
  -webkit-appearance: none;
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.vt-switch::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.28);
  transition: transform 0.15s ease;
}

.vt-switch:checked { background: var(--vt-ed-accent); }
.vt-switch:checked::after { transform: translateX(16px); }
.vt-switch:focus-visible { outline: 2px solid var(--vt-ed-accent); outline-offset: 2px; }
.vt-switch[aria-invalid="true"] { box-shadow: 0 0 0 2px var(--vt-ed-error); }

.vt-general-error:not(:empty) { display: block; }

@media (prefers-reduced-motion: reduce) {
  .vt-input, .vt-switch, .vt-switch::after { transition: none; }
}
`;

export class ViewTideEditor extends HTMLElement {
  private readonly _root: ShadowRoot;
  private _config: Record<string, unknown> = {};
  private _hass: HassLike | null = null;
  private _form: HTMLFormElement | null = null;
  private _listenersAttached = false;
  private _lastRenderedState = '';
  private _lastEmittedState = '';

  private readonly _onRootEvent = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    if (target && typeof target.closest === 'function') {
      const actionEl = target.closest('[data-action]') as HTMLElement | null;
      if (actionEl && event.type === 'click') {
        if (actionEl.dataset.action === 'toggle-api-key') {
          this._toggleApiKeyVisibility();
        }
        return;
      }
    }
    if (event.type === 'submit') {
      event.preventDefault();
      return;
    }
    if (event.type === 'input' || event.type === 'change') {
      this._handleFieldChange();
    }
  };

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open' });
  }

  set hass(hass: HassLike | null | undefined) {
    this._hass = hass ?? null;
    this._updateTimezoneHint();
  }

  get hass(): HassLike | null {
    return this._hass;
  }

  connectedCallback(): void {
    if (!this._listenersAttached) {
      this._root.addEventListener('input', this._onRootEvent);
      this._root.addEventListener('change', this._onRootEvent);
      this._root.addEventListener('click', this._onRootEvent);
      this._root.addEventListener('submit', this._onRootEvent);
      this._listenersAttached = true;
    }
  }

  disconnectedCallback(): void {
    if (this._listenersAttached) {
      this._root.removeEventListener('input', this._onRootEvent);
      this._root.removeEventListener('change', this._onRootEvent);
      this._root.removeEventListener('click', this._onRootEvent);
      this._root.removeEventListener('submit', this._onRootEvent);
      this._listenersAttached = false;
    }
  }

  setConfig(config: unknown): void {
    const next = isRecord(config) ? { ...config } : {};
    const nextState = formState(next);

    // Ignore echo-backs of the form's own config-changed events so typing does
    // not rebuild the inputs or move the caret.
    if (this._form && nextState === this._lastRenderedState) {
      this._config = next;
      return;
    }

    this._config = next;
    if (!isRecord(config)) {
      this._config = {};
    }
    const resolved = resolveConfig(this._config, this._hass);
    this._lastRenderedState = nextState;
    this._lastEmittedState =
      resolved.issues.length === 0 ? nextState : '';
    this._renderForm();
  }

  private _value(name: string): HTMLInputElement | HTMLSelectElement | null {
    return this._root.querySelector(
      `[name="${name}"]`
    ) as HTMLInputElement | HTMLSelectElement | null;
  }

  private _renderForm(): void {
    const values = readEditorValues(this._config);
    const detected = this._detectedTimezone(values.latitude, values.longitude);
    const tzPlaceholder = detected
      ? `Auto (${detected})`
      : 'Auto-detect from coordinates';
    const dayCounts = Array.from(
      { length: MAX_FORECAST_DAYS - MIN_FORECAST_DAYS + 1 },
      (_, index) => MIN_FORECAST_DAYS + index
    );
    const forecastDaysRaw = values.forecastDays.trim();
    const forecastDaysNumber = Number(forecastDaysRaw);
    const forecastDaysIsKnown =
      forecastDaysRaw !== '' &&
      Number.isInteger(forecastDaysNumber) &&
      dayCounts.includes(forecastDaysNumber);
    const forecastDaysOptions =
      dayCounts
        .map(
          (count) =>
            `<option value="${count}"${forecastDaysRaw === String(count) ? ' selected' : ''}>${count} ${count === 1 ? 'day' : 'days'}</option>`
        )
        .join('') +
      (forecastDaysIsKnown
        ? ''
        : `<option value="${escapeHtml(values.forecastDays)}" selected>${escapeHtml(values.forecastDays || 'Not set')} (invalid)</option>`);
    const viewRaw = values.view.trim().toLowerCase();
    const viewIsKnown = (TIDE_VIEWS as readonly string[]).includes(viewRaw);
    const viewLabels: Record<string, string> = {
      graphical: 'Graphical',
      text: 'Text',
    };
    const viewOptions =
      TIDE_VIEWS.map(
        (view) =>
          `<option value="${view}"${viewRaw === view ? ' selected' : ''}>${viewLabels[view] ?? view}</option>`
      ).join('') +
      (viewIsKnown
        ? ''
        : `<option value="${escapeHtml(values.view)}" selected>${escapeHtml(values.view || 'Not set')} (invalid)</option>`);
    const validDatums = TIDE_DATUMS as readonly string[];
    const datumIsKnown = validDatums.includes(values.datum);
    const datumOptions =
      TIDE_DATUMS.map(
        (datum) =>
          `<option value="${datum}"${values.datum === datum ? ' selected' : ''}>${datum}</option>`
      ).join('') +
      (datumIsKnown
        ? ''
        : `<option value="${escapeHtml(values.datum)}" selected>${escapeHtml(values.datum)} (invalid)</option>`);

    this._root.innerHTML = `
      <style>${EDITOR_STYLES}</style>
      <form class="vt-form" novalidate autocomplete="off">
        <p class="vt-form-intro">Stormglass tide forecast. Required fields are marked; optional settings fall back to sensible defaults.</p>
        <div class="vt-grid">
          <label class="vt-field vt-field--wide">
            <span class="vt-label">Name</span>
            <input class="vt-input" type="text" name="name" value="${escapeHtml(values.name)}" placeholder="Auckland" spellcheck="false" autocomplete="off" aria-describedby="vt-err-name" />
            <span class="vt-error" id="vt-err-name" data-error-for="name" role="alert"></span>
          </label>

          <label class="vt-field">
            <span class="vt-label">Latitude</span>
            <input class="vt-input" type="number" name="latitude" value="${escapeHtml(values.latitude)}" placeholder="-36.8485" min="-90" max="90" step="any" inputmode="decimal" autocomplete="off" aria-describedby="vt-err-latitude" />
            <span class="vt-error" id="vt-err-latitude" data-error-for="latitude" role="alert"></span>
          </label>

          <label class="vt-field">
            <span class="vt-label">Longitude</span>
            <input class="vt-input" type="number" name="longitude" value="${escapeHtml(values.longitude)}" placeholder="174.7635" min="-180" max="180" step="any" inputmode="decimal" autocomplete="off" aria-describedby="vt-err-longitude" />
            <span class="vt-error" id="vt-err-longitude" data-error-for="longitude" role="alert"></span>
          </label>

          <div class="vt-field vt-field--wide">
            <label class="vt-label" for="vt-api-key">API key <span class="vt-optional">(direct mode)</span></label>
            <div class="vt-input-group">
              <input class="vt-input" id="vt-api-key" type="password" name="api_key" value="${escapeHtml(values.apiKey)}" placeholder="Stormglass API key" autocomplete="new-password" autocapitalize="off" spellcheck="false" aria-describedby="vt-err-api_key vt-api-key-help" />
              <button class="vt-eye" type="button" data-action="toggle-api-key" aria-label="Show API key">Show</button>
            </div>
            <span class="vt-help vt-help--warn" id="vt-api-key-help">In direct mode the API key is sent from every browser that can open this dashboard. Use proxy_url with a backend to keep the key private.</span>
            <span class="vt-error" id="vt-err-api_key" data-error-for="api_key" role="alert"></span>
          </div>

          <label class="vt-field vt-field--wide">
            <span class="vt-label">Proxy URL <span class="vt-optional">(optional, recommended for shared dashboards)</span></span>
            <input class="vt-input" type="text" name="proxy_url" value="${escapeHtml(values.proxyUrl)}" placeholder="https://tides.example.com/stormglass" inputmode="url" autocapitalize="off" spellcheck="false" autocomplete="off" aria-describedby="vt-err-proxy_url vt-proxy-help" />
            <span class="vt-help" id="vt-proxy-help">When set, requests go to this backend instead of Stormglass and no API key is sent from the browser. The backend adds the key. Leave the API key blank in proxy mode.</span>
            <span class="vt-error" id="vt-err-proxy_url" data-error-for="proxy_url" role="alert"></span>
          </label>

          <label class="vt-field vt-field--wide">
            <span class="vt-label">Time zone override <span class="vt-optional">(optional)</span></span>
            <input class="vt-input" type="text" name="timezone" value="${escapeHtml(values.timezone)}" placeholder="${escapeHtml(tzPlaceholder)}" autocapitalize="off" spellcheck="false" autocomplete="off" aria-describedby="vt-tz-hint vt-err-timezone" />
            <span class="vt-help vt-tz-hint" data-role="tz-hint" id="vt-tz-hint"></span>
            <span class="vt-error" id="vt-err-timezone" data-error-for="timezone" role="alert"></span>
          </label>

          <label class="vt-field">
            <span class="vt-label">Refresh interval (minutes)</span>
            <input class="vt-input" type="number" name="refresh_interval" value="${escapeHtml(values.refreshInterval)}" min="${MIN_REFRESH_INTERVAL_MS / 60000}" max="${MAX_REFRESH_INTERVAL_MS / 60000}" step="1" inputmode="numeric" autocomplete="off" aria-describedby="vt-err-refresh_interval" />
            <span class="vt-error" id="vt-err-refresh_interval" data-error-for="refresh_interval" role="alert"></span>
          </label>

          <label class="vt-field">
            <span class="vt-label">Chart height (px)</span>
            <input class="vt-input" type="number" name="chart_height" value="${escapeHtml(values.chartHeight)}" min="${MIN_CHART_HEIGHT}" max="${MAX_CHART_HEIGHT}" step="1" inputmode="numeric" autocomplete="off" aria-describedby="vt-err-chart_height" />
            <span class="vt-error" id="vt-err-chart_height" data-error-for="chart_height" role="alert"></span>
          </label>

          <label class="vt-field vt-field--wide">
            <span class="vt-label">Days to display</span>
            <select class="vt-input" name="forecast_days" aria-describedby="vt-forecast-days-help vt-err-forecast_days">
              ${forecastDaysOptions}
            </select>
            <span class="vt-help" id="vt-forecast-days-help">Number of local calendar days shown starting today (${MIN_FORECAST_DAYS}–${MAX_FORECAST_DAYS}). Defaults to ${DEFAULT_FORECAST_DAYS}.</span>
            <span class="vt-error" id="vt-err-forecast_days" data-error-for="forecast_days" role="alert"></span>
          </label>

          <label class="vt-field vt-field--wide">
            <span class="vt-label">View</span>
            <select class="vt-input" name="view" aria-describedby="vt-view-help vt-err-view">
              ${viewOptions}
            </select>
            <span class="vt-help" id="vt-view-help">Choose a graphical tide chart or a text summary of the next high and low tides with their date and time. Chart height, labels and tooltips apply only to the graphical view.</span>
            <span class="vt-error" id="vt-err-view" data-error-for="view" role="alert"></span>
          </label>

          <label class="vt-field vt-field--wide">
            <span class="vt-label">Tide datum</span>
            <select class="vt-input" name="datum" aria-describedby="vt-err-datum">
              ${datumOptions}
            </select>
            <span class="vt-help">Vertical reference level requested from Stormglass. MSL is the service default; changing it changes the height values.</span>
            <span class="vt-error" id="vt-err-datum" data-error-for="datum" role="alert"></span>
          </label>

          <div class="vt-field vt-field--wide">
            <div class="vt-toggles">
              <label class="vt-switch-row">
                <span class="vt-switch-copy">
                  <span class="vt-switch-title">Show event times</span>
                  <span class="vt-switch-desc">Local high and low tide times below the plot.</span>
                </span>
                <input class="vt-switch" type="checkbox" name="show_times"${values.showTimes ? ' checked' : ''} aria-label="Show event times" />
              </label>
              <label class="vt-switch-row">
                <span class="vt-switch-copy">
                  <span class="vt-switch-title">Show heights</span>
                  <span class="vt-switch-desc">Metre labels beside high and low markers when space allows.</span>
                </span>
                <input class="vt-switch" type="checkbox" name="show_heights"${values.showHeights ? ' checked' : ''} aria-label="Show heights" />
              </label>
              <label class="vt-switch-row">
                <span class="vt-switch-copy">
                  <span class="vt-switch-title">Show tides timetable</span>
                  <span class="vt-switch-desc">Daily table of high and low tides below the forecast, highlighting today and the current time.</span>
                </span>
                <input class="vt-switch" type="checkbox" name="show_timetable"${values.showTimetable ? ' checked' : ''} aria-label="Show tides timetable" />
              </label>
            </div>
            <span class="vt-error" data-error-for="show_times" role="alert"></span>
            <span class="vt-error" data-error-for="show_heights" role="alert"></span>
            <span class="vt-error" data-error-for="show_timetable" role="alert"></span>
          </div>

          <span class="vt-error vt-field--wide vt-general-error" data-error-for="general" role="alert"></span>
        </div>
      </form>
    `;

    this._form = this._root.querySelector('form');
    const resolved = resolveConfig(this._config, this._hass);
    this._showErrors(resolved.issues);
    this._updateTimezoneHint();
  }

  private _toggleApiKeyVisibility(): void {
    const input = this._value('api_key') as HTMLInputElement | null;
    const button = this._root.querySelector(
      '[data-action="toggle-api-key"]'
    ) as HTMLButtonElement | null;
    if (!input || !button) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.textContent = show ? 'Hide' : 'Show';
    button.setAttribute('aria-label', show ? 'Hide API key' : 'Show API key');
  }

  private _readDraft(): Record<string, unknown> {
    const text = (name: string): string => {
      const field = this._value(name);
      return field ? field.value : '';
    };
    const checked = (name: string): boolean => {
      const field = this._value(name) as HTMLInputElement | null;
      return Boolean(field?.checked);
    };

    const draft: Record<string, unknown> = { ...this._config };
    if (typeof draft.type !== 'string' || !draft.type) {
      draft.type = 'custom:view-tide-card';
    }
    // Canonicalize legacy aliases while editing.
    delete draft.time_zone;
    delete draft.refresh_interval_minutes;
    delete draft.days;

    draft.name = text('name').trim();
    draft.latitude = parseNumericInput(text('latitude'));
    draft.longitude = parseNumericInput(text('longitude'));

    const apiKey = text('api_key').trim();
    if (apiKey) {
      draft.api_key = apiKey;
    } else {
      delete draft.api_key;
    }

    const proxyUrl = text('proxy_url').trim();
    if (proxyUrl) {
      draft.proxy_url = proxyUrl;
    } else {
      delete draft.proxy_url;
    }

    const timezone = text('timezone').trim();
    if (timezone) {
      draft.timezone = timezone;
    } else {
      delete draft.timezone;
    }

    draft.refresh_interval = parseNumericInput(text('refresh_interval'));
    draft.forecast_days = parseNumericInput(text('forecast_days'));
    draft.view = text('view').trim().toLowerCase() || DEFAULT_VIEW;
    draft.chart_height = parseNumericInput(text('chart_height'));
    draft.datum = text('datum') || 'MSL';
    draft.show_heights = checked('show_heights');
    draft.show_times = checked('show_times');
    draft.show_timetable = checked('show_timetable');
    return draft;
  }

  private _handleFieldChange(): void {
    if (!this._form) return;
    const draft = this._readDraft();
    const resolved = resolveConfig(draft, this._hass);
    this._showErrors(resolved.issues);
    this._updateTimezoneHint();

    if (resolved.issues.length > 0) {
      return;
    }

    const state = formState(draft);
    if (state === this._lastEmittedState) {
      return;
    }

    this._config = draft;
    this._lastEmittedState = state;
    this._lastRenderedState = state;
    this.dispatchEvent(
      new CustomEvent('config-changed', {
        detail: { config: draft },
        bubbles: true,
        composed: true,
      })
    );
  }

  private _showErrors(issues: ConfigIssue[]): void {
    const byField = new Map<string, string[]>();
    for (const issue of issues) {
      const list = byField.get(issue.field) ?? [];
      list.push(issue.message);
      byField.set(issue.field, list);
    }

    const errorNodes = this._root.querySelectorAll<HTMLElement>(
      '[data-error-for]'
    );
    errorNodes.forEach((node) => {
      const field = node.dataset.errorFor ?? '';
      node.textContent = (byField.get(field) ?? []).join(' ');
    });

    const inputNames = [
      'name',
      'latitude',
      'longitude',
      'api_key',
      'proxy_url',
      'timezone',
      'refresh_interval',
      'forecast_days',
      'view',
      'chart_height',
      'datum',
      'show_times',
      'show_heights',
      'show_timetable',
    ];
    for (const name of inputNames) {
      const field = this._value(name);
      if (!field) continue;
      if (byField.has(name)) {
        field.setAttribute('aria-invalid', 'true');
      } else {
        field.removeAttribute('aria-invalid');
      }
    }
  }

  private _detectedTimezone(latitudeRaw: unknown, longitudeRaw: unknown): string | null {
    const latitude =
      typeof latitudeRaw === 'number' ? latitudeRaw : Number(stringValue(latitudeRaw));
    const longitude =
      typeof longitudeRaw === 'number' ? longitudeRaw : Number(stringValue(longitudeRaw));
    const latValid =
      stringValue(latitudeRaw).trim() !== '' &&
      Number.isFinite(latitude) &&
      latitude >= -90 &&
      latitude <= 90;
    const lngValid =
      stringValue(longitudeRaw).trim() !== '' &&
      Number.isFinite(longitude) &&
      longitude >= -180 &&
      longitude <= 180;
    if (!latValid || !lngValid) {
      return null;
    }
    return detectTimezone(
      latitude,
      longitude,
      getHassTimezone(this._hass) ?? getBrowserTimezone()
    );
  }

  private _updateTimezoneHint(): void {
    if (!this._root) return;
    const hint = this._root.querySelector('[data-role="tz-hint"]');
    const input = this._value('timezone') as HTMLInputElement | null;
    const latField = this._value('latitude');
    const lngField = this._value('longitude');
    if (!hint || !input) return;

    const detected = this._detectedTimezone(
      latField?.value ?? '',
      lngField?.value ?? ''
    );
    const override = input.value.trim();
    if (!detected) {
      hint.textContent =
        'Enter a valid latitude and longitude to auto-detect the tide time zone.';
      input.placeholder = 'Auto-detect from coordinates';
      return;
    }
    input.placeholder = `Auto (${detected})`;
    hint.textContent = override
      ? `Override in use. Time zone detected for these coordinates: ${detected}.`
      : `Auto-detected time zone: ${detected}. Leave blank to use automatic detection.`;
  }
}

export function defineViewTideEditor(): void {
  if (typeof customElements !== 'undefined' && !customElements.get('view-tide-editor')) {
    customElements.define('view-tide-editor', ViewTideEditor);
  }
}

defineViewTideEditor();
