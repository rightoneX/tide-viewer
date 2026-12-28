/**
 * Shadow DOM styles for the View Tide card.
 *
 * Home Assistant theme variables are preferred wherever possible, with tuned
 * light and dark fallbacks so the card also works standalone in a browser.
 * Chart-specific tokens switch via `data-dark` on the host element.
 */

export const CARD_STYLES = /* css */ `
:host {
  display: block;
  --vt-font: var(--paper-font-body1_-_font-family, "Roboto", "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, sans-serif);

  --vt-surface: var(--ha-card-background, var(--card-background-color, #ffffff));
  --vt-text: var(--primary-text-color, #1b2438);
  --vt-secondary: var(--secondary-text-color, #5d677b);
  --vt-divider: var(--divider-color, #e2e6ed);

  --vt-plot-bg: #edf3fa;
  --vt-plot-border: #d8e0eb;
  --vt-grid: rgba(108, 126, 158, 0.14);
  --vt-day-divider: rgba(111, 128, 156, 0.34);
  --vt-event-guide: rgba(125, 143, 175, 0.3);
  --vt-curve: #6f95ff;
  --vt-area-top: rgba(117, 153, 255, 0.27);
  --vt-area-bottom: rgba(117, 153, 255, 0.045);
  --vt-heading: var(--primary-text-color, #1b2438);
  --vt-label: var(--secondary-text-color, #505b70);
  --vt-muted: var(--secondary-text-color, #687387);
  --vt-marker-high: #4e7cf2;
  --vt-marker-high-ring: #ffffff;
  --vt-marker-low-fill: #ffffff;
  --vt-marker-ring: rgba(78, 124, 242, 0.42);
  --vt-height-label: #2f416a;
  --vt-height-halo: rgba(244, 248, 255, 0.92);

  --vt-tooltip-bg: #17223b;
  --vt-tooltip-text: #f7f9ff;
  --vt-tooltip-muted: #bdc9e4;
  --vt-tooltip-accent: #9db9ff;

  --vt-hover: rgba(27, 36, 56, 0.06);
  --vt-focus: var(--primary-color, #3d6fe8);
  --vt-spinner-track: rgba(111, 149, 255, 0.22);
  --vt-warn: #bf7717;

  --vt-btn-bg: #edf3ff;
  --vt-btn-border: #cfdefc;
  --vt-btn-text: #2c57b3;

  --vt-alert-bg: #fff7e5;
  --vt-alert-border: #f0d18d;
  --vt-alert-text: #684905;

  --vt-timetable-today-bg: #e9f1ff;
  --vt-timetable-today-border: #4e7cf2;
  --vt-timetable-current-bg: #d6e4ff;
  --vt-timetable-current-ring: #6f95ff;
  --vt-timetable-chip-bg: #4e7cf2;
  --vt-timetable-chip-text: #ffffff;

  --vt-card-radius: var(--ha-card-border-radius, 12px);
  --vt-card-border: var(--ha-card-border-width, 1px) solid var(--ha-card-border-color, var(--divider-color, #e4e8ef));
  --vt-card-shadow: var(--ha-card-box-shadow, none);

  color: var(--vt-text);
  font-family: var(--vt-font);
}

:host([data-dark="true"]) {
  --vt-surface: var(--ha-card-background, var(--card-background-color, #1c1c1c));
  --vt-text: var(--primary-text-color, #eef2fa);
  --vt-secondary: var(--secondary-text-color, #a9b4ca);
  --vt-divider: var(--divider-color, rgba(255, 255, 255, 0.12));

  --vt-plot-bg: #1b293d;
  --vt-plot-border: rgba(255, 255, 255, 0.11);
  --vt-grid: rgba(255, 255, 255, 0.08);
  --vt-day-divider: rgba(255, 255, 255, 0.19);
  --vt-event-guide: rgba(255, 255, 255, 0.13);
  --vt-curve: #8aa9ff;
  --vt-area-top: rgba(122, 158, 255, 0.28);
  --vt-area-bottom: rgba(122, 158, 255, 0.035);
  --vt-heading: var(--primary-text-color, #eef2fa);
  --vt-label: var(--secondary-text-color, #c3cde0);
  --vt-muted: var(--secondary-text-color, #a9b4ca);
  --vt-marker-high: #9bb7ff;
  --vt-marker-high-ring: #1b293d;
  --vt-marker-low-fill: #1b293d;
  --vt-marker-ring: rgba(155, 183, 255, 0.46);
  --vt-height-label: #e7edff;
  --vt-height-halo: rgba(21, 32, 50, 0.94);

  --vt-tooltip-bg: #f4f7ff;
  --vt-tooltip-text: #14203a;
  --vt-tooltip-muted: #596783;
  --vt-tooltip-accent: #2e58c9;

  --vt-hover: rgba(255, 255, 255, 0.09);
  --vt-spinner-track: rgba(138, 169, 255, 0.24);
  --vt-warn: #ffbf66;

  --vt-btn-bg: rgba(126, 158, 255, 0.16);
  --vt-btn-border: rgba(126, 158, 255, 0.34);
  --vt-btn-text: #c7d8ff;

  --vt-alert-bg: rgba(255, 193, 84, 0.12);
  --vt-alert-border: rgba(255, 193, 84, 0.36);
  --vt-alert-text: #ffd993;

  --vt-timetable-today-bg: rgba(138, 169, 255, 0.14);
  --vt-timetable-today-border: #8aa9ff;
  --vt-timetable-current-bg: rgba(138, 169, 255, 0.26);
  --vt-timetable-current-ring: rgba(155, 183, 255, 0.68);
  --vt-timetable-chip-bg: #9bb7ff;
  --vt-timetable-chip-text: #15203a;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.vt-card {
  position: relative;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
  padding: 14px 16px 13px;
  border: var(--vt-card-border);
  border-radius: var(--vt-card-radius);
  background: var(--vt-surface);
  box-shadow: var(--vt-card-shadow);
  color: var(--vt-text);
  font-family: var(--vt-font);
  -webkit-font-smoothing: antialiased;
}

.vt-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.vt-title {
  min-width: 0;
  margin: 0;
  color: var(--vt-text);
  font-size: 20px;
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: -0.012em;
  overflow-wrap: anywhere;
}

.vt-refresh {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  margin: -3px -5px -3px 0;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--vt-secondary);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.vt-refresh:hover:not(:disabled) {
  background: var(--vt-hover);
  color: var(--vt-text);
}

.vt-refresh:focus-visible,
.vt-btn:focus-visible,
.vt-link-btn:focus-visible {
  outline: 2px solid var(--vt-focus);
  outline-offset: 2px;
}

.vt-refresh:disabled {
  cursor: default;
  opacity: 0.72;
}

.vt-refresh svg {
  display: block;
  width: 17px;
  height: 17px;
}

.vt-refresh--busy svg {
  animation: vt-spin 0.95s linear infinite;
}

@keyframes vt-spin {
  to { transform: rotate(360deg); }
}

.vt-divider {
  height: 1px;
  margin: 10px 0 0;
  border: 0;
  background: var(--vt-divider);
}

.vt-body {
  min-width: 0;
  padding-top: 9px;
}

/* Alerts (stale data / refresh failures) ------------------------------- */

.vt-alert {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  margin: 0 0 9px;
  padding: 9px 10px;
  border: 1px solid var(--vt-alert-border);
  border-radius: 9px;
  background: var(--vt-alert-bg);
  color: var(--vt-alert-text);
  font-size: 12.5px;
  line-height: 1.42;
}

.vt-alert-icon {
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  margin-top: 1px;
}

.vt-alert-content {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}

.vt-alert-title {
  font-weight: 650;
}

.vt-alert-msg {
  display: block;
  opacity: 0.94;
}

.vt-link-btn {
  flex: 0 0 auto;
  align-self: center;
  padding: 3px 5px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--vt-alert-text);
  font: inherit;
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.vt-link-btn:hover {
  background: rgba(127, 127, 127, 0.12);
}

/* Loading and error panels --------------------------------------------- */

.vt-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  width: 100%;
  padding: 12px 8px;
  text-align: center;
}

.vt-state-icon {
  width: 28px;
  height: 28px;
  margin-bottom: 1px;
  color: var(--vt-warn);
}

.vt-state-title {
  color: var(--vt-text);
  font-size: 14px;
  font-weight: 650;
  line-height: 1.3;
}

.vt-state-msg {
  max-width: 390px;
  color: var(--vt-secondary);
  font-size: 12.5px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.vt-state-hint {
  color: var(--vt-secondary);
  font-size: 11.5px;
  line-height: 1.4;
  opacity: 0.92;
}

.vt-spinner {
  width: 24px;
  height: 24px;
  margin-bottom: 2px;
  border: 2.5px solid var(--vt-spinner-track);
  border-top-color: var(--vt-curve);
  border-radius: 50%;
  animation: vt-spin 0.85s linear infinite;
}

.vt-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-top: 3px;
  padding: 8px 13px;
  border: 1px solid var(--vt-btn-border);
  border-radius: 8px;
  background: var(--vt-btn-bg);
  color: var(--vt-btn-text);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition: filter 0.15s ease;
}

.vt-btn:hover {
  filter: brightness(0.97);
}

.vt-btn svg {
  width: 14px;
  height: 14px;
}

/* Chart ---------------------------------------------------------------- */

.vt-chart-wrap {
  position: relative;
  width: 100%;
  min-width: 0;
}

.vt-chart-mount {
  width: 100%;
  min-width: 0;
}

.vt-chart-svg {
  display: block;
  width: 100%;
  overflow: hidden;
  font-family: var(--vt-font);
  -webkit-user-select: none;
  user-select: none;
}

.vt-plot-bg { fill: var(--vt-plot-bg); }
.vt-grid-line { stroke: var(--vt-grid); stroke-width: 1; vector-effect: non-scaling-stroke; }
.vt-plot-border { stroke: var(--vt-plot-border); stroke-width: 1; vector-effect: non-scaling-stroke; }
.vt-day-divider { stroke: var(--vt-day-divider); stroke-width: 1; vector-effect: non-scaling-stroke; }
.vt-event-guide { stroke: var(--vt-event-guide); stroke-width: 1; vector-effect: non-scaling-stroke; }

.vt-area { pointer-events: none; }
.vt-stop-top { stop-color: var(--vt-area-top); }
.vt-stop-bottom { stop-color: var(--vt-area-bottom); }

.vt-curve {
  fill: none;
  stroke: var(--vt-curve);
  stroke-width: 2.1;
  stroke-linecap: round;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}

.vt-grid, .vt-guides, .vt-headings, .vt-axis, .vt-time-labels, .vt-height-labels {
  pointer-events: none;
}

.vt-day-heading {
  fill: var(--vt-heading);
  font-size: var(--vt-heading-size, 11.8px);
  font-weight: 700;
  letter-spacing: 0.035em;
}

.vt-axis-label {
  fill: var(--vt-muted);
  font-size: var(--vt-axis-size, 10.5px);
  font-variant-numeric: tabular-nums;
}

.vt-time-label {
  fill: var(--vt-label);
  font-size: var(--vt-tick-size, 10.5px);
  font-variant-numeric: tabular-nums;
}

.vt-height-label {
  fill: var(--vt-height-label);
  stroke: var(--vt-height-halo);
  stroke-width: 2.5px;
  stroke-linejoin: round;
  paint-order: stroke;
  font-size: var(--vt-height-size, 9.6px);
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}

.vt-marker {
  cursor: pointer;
  outline: none;
  -webkit-tap-highlight-color: transparent;
}

.vt-marker-hit {
  fill: transparent;
  pointer-events: all;
}

.vt-marker-dot {
  pointer-events: none;
  transition: r 0.14s ease;
}

.vt-marker--high .vt-marker-dot {
  fill: var(--vt-marker-high);
  stroke: var(--vt-marker-high-ring);
  stroke-width: 1.6px;
  r: 4.4px;
}

.vt-marker--low .vt-marker-dot {
  fill: var(--vt-marker-low-fill);
  stroke: var(--vt-marker-high);
  stroke-width: 2px;
  r: 4px;
}

.vt-marker:hover .vt-marker-dot,
.vt-marker--active .vt-marker-dot {
  r: 5.6px;
}

.vt-marker--low:hover .vt-marker-dot,
.vt-marker--low.vt-marker--active .vt-marker-dot {
  r: 5.2px;
}

.vt-marker-ring {
  fill: none;
  stroke: var(--vt-marker-ring);
  stroke-width: 2px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.14s ease;
}

.vt-marker:hover .vt-marker-ring,
.vt-marker:focus-visible .vt-marker-ring,
.vt-marker--active .vt-marker-ring {
  opacity: 1;
}

/* Tooltip -------------------------------------------------------------- */

.vt-tooltip {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 5;
  min-width: 126px;
  max-width: calc(100% - 8px);
  padding: 9px 11px 10px;
  border-radius: 9px;
  background: var(--vt-tooltip-bg);
  color: var(--vt-tooltip-text);
  box-shadow: 0 8px 22px rgba(14, 25, 52, 0.22), 0 1px 2px rgba(14, 25, 52, 0.18);
  font-size: 12px;
  line-height: 1.45;
  white-space: nowrap;
  pointer-events: none;
  transform: translate(-50%, 0);
}

:host([data-dark="true"]) .vt-tooltip {
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.45), 0 1px 2px rgba(0, 0, 0, 0.35);
}

.vt-tooltip[hidden] {
  display: none;
}

.vt-tooltip-type {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
  color: var(--vt-tooltip-accent);
  font-size: 10.5px;
  font-weight: 750;
  letter-spacing: 0.075em;
}

.vt-tooltip-type::before {
  content: "";
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--vt-tooltip-accent);
}

.vt-tooltip--low .vt-tooltip-type::before {
  width: 8px;
  height: 8px;
  border: 1.5px solid var(--vt-tooltip-accent);
  background: transparent;
}

.vt-tooltip-row {
  display: flex;
  justify-content: space-between;
  gap: 14px;
  color: var(--vt-tooltip-muted);
}

.vt-tooltip-row strong {
  color: var(--vt-tooltip-text);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* Text view ------------------------------------------------------------ */

.vt-text-view {
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
}

.vt-text-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 7px 16px;
  min-width: 0;
  padding: 11px 13px;
  border: 1px solid var(--vt-plot-border);
  border-radius: 10px;
  background: var(--vt-plot-bg);
}

.vt-text-kind {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  color: var(--vt-heading);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.3;
}

.vt-text-dot {
  display: inline-block;
  flex: 0 0 auto;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

.vt-text-row--high .vt-text-dot {
  border: 1.5px solid var(--vt-marker-high-ring);
  background: var(--vt-marker-high);
}

.vt-text-row--low .vt-text-dot {
  border: 2px solid var(--vt-marker-high);
  background: var(--vt-marker-low-fill);
}

.vt-text-value {
  display: flex;
  align-items: baseline;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 4px 10px;
  min-width: 0;
  margin-left: auto;
}

.vt-text-when {
  margin: 0;
  min-width: 0;
  color: var(--vt-text);
  font-size: 13px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.vt-text-when time {
  font-variant-numeric: tabular-nums;
}

.vt-text-height {
  flex: 0 0 auto;
  color: var(--vt-secondary);
  font-size: 12px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.vt-text-row--empty .vt-text-empty {
  margin: 0;
  min-width: 0;
  color: var(--vt-secondary);
  font-size: 12.5px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

@media (max-width: 420px) {
  .vt-text-value {
    justify-content: flex-start;
    margin-left: 0;
  }
}

/* Tides timetable ------------------------------------------------------- */

.vt-timetable {
  min-width: 0;
  margin-top: 13px;
}

.vt-timetable-title {
  margin: 0 0 6px;
  color: var(--vt-text);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.3;
}

.vt-timetable-wrap {
  overflow: hidden;
  border: 1px solid var(--vt-plot-border);
  border-radius: 10px;
  background: var(--vt-plot-bg);
}

.vt-timetable-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  color: var(--vt-text);
  font-size: 12px;
  line-height: 1.35;
}

.vt-timetable-col {
  padding: 7px 8px;
  color: var(--vt-secondary);
  font-size: 10.5px;
  font-weight: 750;
  letter-spacing: 0.055em;
  text-align: left;
  text-transform: uppercase;
}

.vt-timetable-col--date { width: 32%; }
.vt-timetable-col--high,
.vt-timetable-col--low { width: 34%; }

.vt-timetable-row > * {
  padding: 7px 8px;
  border-top: 1px solid var(--vt-plot-border);
  text-align: left;
  vertical-align: top;
  overflow-wrap: anywhere;
}

.vt-timetable-date {
  color: var(--vt-heading);
  font-weight: 700;
}

.vt-timetable-date time {
  display: block;
  font-size: 11.5px;
  letter-spacing: 0.01em;
}

.vt-timetable-row--today > * {
  background: var(--vt-timetable-today-bg);
}

.vt-timetable-row--today .vt-timetable-date {
  box-shadow: inset 3px 0 0 var(--vt-timetable-today-border);
}

.vt-timetable-today {
  display: inline-block;
  margin-top: 3px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--vt-timetable-chip-bg);
  color: var(--vt-timetable-chip-text);
  font-size: 9.5px;
  font-weight: 750;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.vt-timetable-now {
  display: block;
  margin-top: 3px;
  color: var(--vt-secondary);
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.vt-timetable-entry {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 1px 5px;
  margin: 0 -4px 2px;
  padding: 2px 4px;
  border-radius: 5px;
  font-variant-numeric: tabular-nums;
}

.vt-timetable-entry:last-child {
  margin-bottom: 0;
}

.vt-timetable-entry--current {
  background: var(--vt-timetable-current-bg);
  box-shadow: inset 0 0 0 1px var(--vt-timetable-current-ring);
}

.vt-timetable-time {
  color: var(--vt-text);
  font-weight: 650;
  white-space: nowrap;
}

.vt-timetable-height {
  color: var(--vt-secondary);
  font-size: 10.5px;
  white-space: nowrap;
}

.vt-timetable-empty {
  color: var(--vt-secondary);
}

@media (max-width: 420px) {
  .vt-timetable-col,
  .vt-timetable-row > * {
    padding: 6px 5px;
  }

  .vt-timetable-row > * {
    font-size: 11.5px;
  }

  .vt-timetable-date time {
    font-size: 10.5px;
  }

  .vt-timetable-entry {
    gap: 0 3px;
    margin: 0 -3px 2px;
    padding: 2px 3px;
  }

  .vt-timetable-height {
    font-size: 10px;
  }
}

/* Screen-reader-only forecast list ------------------------------------- */

.vt-sr-only {
  position: absolute !important;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

@media (prefers-reduced-motion: reduce) {
  .vt-refresh--busy svg,
  .vt-spinner {
    animation: none;
  }
  .vt-marker-dot,
  .vt-marker-ring,
  .vt-refresh {
    transition: none;
  }
}
`;
