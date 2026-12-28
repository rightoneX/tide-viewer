import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { resolveConfig } from '../../src/config';
import { parseTideResponse } from '../../src/stormglass-api';
import { getForecastWindow } from '../../src/tide-utils';
import type {
  ForecastWindow,
  HassLike,
  ResolvedConfig,
  TideEvent,
  TideForecast,
} from '../../src/types';

export const AUCKLAND = { latitude: -36.8485, longitude: 174.7635 };
export const AUCKLAND_TZ = 'Pacific/Auckland';

/** 2026-12-28 12:00:00 in Auckland (NZDT, UTC+13). */
export const NOW = Date.UTC(2026, 11, 27, 23, 0, 0);

export const TEST_API_KEY = 'sg-test-secret-key-123';

export const AUCKLAND_HASS: HassLike = {
  config: { time_zone: AUCKLAND_TZ },
  locale: { language: 'en-US', time_format: '12' },
  themes: { darkMode: false },
};

export function fixturePayload(): Record<string, unknown> {
  return JSON.parse(
    readFileSync(
      new URL('../fixtures/auckland_stormglass.json', import.meta.url),
      'utf8'
    )
  ) as Record<string, unknown>;
}

export function fixtureEvents(): TideEvent[] {
  return parseTideResponse(fixturePayload()).events;
}

export function makeConfig(
  extra: Record<string, unknown> = {},
  hass: HassLike | null = AUCKLAND_HASS
): ResolvedConfig {
  return resolveConfig(
    {
      name: 'Auckland',
      ...AUCKLAND,
      api_key: TEST_API_KEY,
      ...extra,
    },
    hass
  );
}

export function makeValidConfig(
  extra: Record<string, unknown> = {},
  hass: HassLike | null = AUCKLAND_HASS
): ResolvedConfig {
  const resolved = makeConfig(extra, hass);
  assert.deepEqual(resolved.issues, [], 'test config should be valid');
  return resolved;
}

export function aucklandWindow(now = NOW, forecastDays = 3): ForecastWindow {
  return getForecastWindow(now, AUCKLAND_TZ, forecastDays);
}

export function makeForecast(
  options: {
    now?: number;
    events?: TideEvent[];
    window?: ForecastWindow;
  } = {}
): TideForecast {
  const now = options.now ?? NOW;
  const window = options.window ?? aucklandWindow(now);
  const parsed = options.events
    ? { events: options.events, meta: {}, skipped: 0 }
    : parseTideResponse(fixturePayload());
  return {
    ...parsed,
    window,
    timezone: AUCKLAND_TZ,
    fetchedAt: now,
  };
}

export function approx(actual: number, expected: number, tolerance = 0.02): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${actual} to be within ${tolerance} of ${expected}`
  );
}
