#!/usr/bin/env node
/**
 * End-to-end browser tests for View Tide.
 *
 * Runs the production bundle in Chromium through a local harness page with a
 * mocked Stormglass endpoint (illustrative Auckland fixture), deterministic
 * fake time and real shadow-DOM interactions. Screenshots are written to
 * tests/screenshots/ for visual review.
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright-core';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const SCREENSHOTS_DIR = path.join(ROOT, 'tests', 'screenshots');
const FIXED_TIME = '2026-12-27T23:00:00.000Z'; // 2026-12-28 12:00 NZDT
const BEFORE_MIDNIGHT = '2026-12-27T10:58:00.000Z'; // 2026-12-27 23:58 NZDT
const API_KEY = 'sg-e2e-secret-key-9f3a';
const AUCKLAND = { latitude: -36.8485, longitude: 174.7635 };

const FIXTURE = JSON.parse(
  await readFile(path.join(ROOT, 'tests', 'fixtures', 'auckland_stormglass.json'), 'utf8')
);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

let server;
let baseUrl;
let browser;

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROMIUM_PATH,
    process.env.CHROME_PATH,
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    chromium.executablePath(),
    '/home/sr/.cache/ms-playwright/chromium-1217/chrome-linux64/chrome',
    '/home/sr/.cache/ms-playwright/chromium_headless_shell-1217/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate));
}

before(async () => {
  await mkdir(SCREENSHOTS_DIR, { recursive: true });
  server = http.createServer(async (req, res) => {
    try {
      const requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (requestUrl.pathname === '/favicon.ico') {
        res.writeHead(204).end();
        return;
      }
      let pathname = decodeURIComponent(requestUrl.pathname);
      if (pathname === '/') pathname = '/tests/harness/index.html';
      const filePath = path.resolve(ROOT, `.${pathname}`);
      if (filePath !== ROOT && !filePath.startsWith(`${ROOT}${path.sep}`)) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      const body = await readFile(filePath);
      res.writeHead(200, {
        'content-type': MIME[path.extname(filePath)] ?? 'application/octet-stream',
        'cache-control': 'no-store',
      });
      res.end(body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}/`;

  const executablePath = findBrowserExecutable();
  if (!executablePath) {
    throw new Error(
      'No Chromium executable found. Set CHROMIUM_PATH or install Playwright Chromium.'
    );
  }
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--font-render-hinting=none'],
  });
});

after(async () => {
  await browser?.close();
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

/* ------------------------------------------------------------------------- */
/* Helpers                                                                   */
/* ------------------------------------------------------------------------- */

function baseConfig(extra = {}) {
  return {
    type: 'custom:view-tide-card',
    name: 'Auckland',
    ...AUCKLAND,
    api_key: API_KEY,
    ...extra,
  };
}

/** Clone of the fixture with selected data entries patched. */
function patchedFixture(patch) {
  const copy = structuredClone(FIXTURE);
  for (const [index, changes] of Object.entries(patch)) {
    Object.assign(copy.data[Number(index)], changes);
  }
  return copy;
}

async function openPage(options = {}) {
  const {
    viewport = { width: 1024, height: 900 },
    deviceScaleFactor = 1,
    stageWidth = 900,
    dark = false,
    isMobile = false,
    hasTouch = false,
    time = FIXED_TIME,
  } = options;
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor,
    isMobile,
    hasTouch,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
  });
  await page.goto(baseUrl, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__vtHarness?.ready === true);
  await page.clock.install({ time: new Date(time) });
  if (dark) {
    await page.evaluate(() => window.__vtHarness.setTheme('dark'));
  }
  await page.evaluate((width) => window.__vtHarness.setStageWidth(width), stageWidth);
  return {
    page,
    context,
    errors,
    async close({ allowErrors = false } = {}) {
      await context.close();
      if (!allowErrors) {
        assert.deepEqual(errors, [], 'browser should not log errors');
      }
    },
  };
}

async function mountCard(page, id = 'a', extra = {}, options = {}) {
  const config = options.config ?? baseConfig(extra);
  const hass = options.hass ?? null;
  await page.evaluate(
    ([cardId, cardConfig, cardHass]) =>
      window.__vtHarness.mountCard(cardId, cardConfig, cardHass ? { hass: cardHass } : {}),
    [id, config, hass]
  );
}

async function waitForChart(page, id = 'a', expectedMarkers) {
  await page.waitForFunction(
    ([cardId, expected]) => {
      const card = document.querySelector(`#wrap-${cardId} view-tide-card`);
      const root = card?.shadowRoot;
      const svg = root?.querySelector('.vt-chart-svg');
      const count = root?.querySelectorAll('.vt-marker').length ?? 0;
      return Boolean(svg && count > 0 && (expected === null || count === expected));
    },
    [id, expectedMarkers ?? null]
  );
}

async function waitForTextView(page, id = 'a') {
  await page.waitForFunction(
    (cardId) => {
      const root = document.querySelector(`#wrap-${cardId} view-tide-card`)?.shadowRoot;
      return (
        Boolean(root?.querySelector('.vt-text-view')) &&
        root?.querySelectorAll('.vt-text-row').length === 2
      );
    },
    id
  );
}

async function waitForCallCount(page, count) {
  await page.waitForFunction(
    (expected) => window.__vtHarness.calls.length === expected,
    count
  );
}

async function calls(page) {
  return page.evaluate(() =>
    window.__vtHarness.calls.map((call) => ({ ...call, query: Object.fromEntries(new URL(call.url).searchParams) }))
  );
}

async function stateTitle(page, id = 'a') {
  return page.evaluate((cardId) => {
    const card = document.querySelector(`#wrap-${cardId} view-tide-card`);
    return card?.shadowRoot?.querySelector('.vt-state-title')?.textContent?.trim() ?? null;
  }, id);
}

async function waitForStateTitle(page, title, id = 'a') {
  await page.waitForFunction(
    ([cardId, expected]) => {
      const card = document.querySelector(`#wrap-${cardId} view-tide-card`);
      return card?.shadowRoot?.querySelector('.vt-state-title')?.textContent?.trim() === expected;
    },
    [id, title]
  );
}

/** Geometry and semantics read straight from the open shadow root. */
async function inspectCard(page, id = 'a') {
  return page.evaluate((cardId) => {
    const card = document.querySelector(`#wrap-${cardId} view-tide-card`);
    const root = card.shadowRoot;
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    };
    const svg = root.querySelector('.vt-chart-svg');
    const mount = root.querySelector('.vt-chart-mount');
    const plot = root.querySelector('.vt-plot-bg');
    const cardEl = root.querySelector('.vt-card');
    const title = root.querySelector('.vt-title');
    const titleStyle = title ? getComputedStyle(title) : null;
    const plotStyle = plot ? getComputedStyle(plot) : null;
    const curveStyle = root.querySelector('.vt-curve') ? getComputedStyle(root.querySelector('.vt-curve')) : null;
    return {
      configured: card._config ? true : false,
      dark: card.getAttribute('data-dark'),
      host: rect(card),
      card: rect(cardEl),
      cardOverflowX: cardEl ? cardEl.scrollWidth - cardEl.clientWidth : null,
      title: {
        text: title?.textContent ?? null,
        fontSize: titleStyle?.fontSize ?? null,
        fontWeight: titleStyle?.fontWeight ?? null,
        color: titleStyle?.color ?? null,
        rect: rect(title),
      },
      divider: rect(root.querySelector('.vt-divider')),
      bodyText: root.querySelector('.vt-card')?.innerText ?? '',
      shadowHtml: root.innerHTML,
      svg: {
        rect: rect(svg),
        viewBox: svg?.getAttribute('viewBox') ?? null,
        widthAttr: svg?.getAttribute('width') ?? null,
        heightAttr: svg?.getAttribute('height') ?? null,
        preserveAspectRatio: svg?.getAttribute('preserveAspectRatio') ?? null,
        role: svg?.getAttribute('role') ?? null,
        ariaLabel: svg?.getAttribute('aria-label') ?? null,
      },
      mountWidth: mount?.clientWidth ?? null,
      mountRect: rect(mount),
      plot: rect(plot),
      plotFill: plotStyle?.fill ?? null,
      curveStroke: curveStyle?.stroke ?? null,
      headings: [...root.querySelectorAll('.vt-day-heading')].map((el) => ({
        text: el.textContent,
        x: Number(el.getAttribute('x')),
        y: Number(el.getAttribute('y')),
        rect: rect(el),
      })),
      axisLabels: [...root.querySelectorAll('.vt-axis-label')].map((el) => el.textContent),
      timeLabels: [...root.querySelectorAll('.vt-time-label')].map((el) => ({
        text: el.textContent,
        rect: rect(el),
      })),
      heightLabels: [...root.querySelectorAll('.vt-height-label')].map((el) => ({
        text: el.textContent,
        rect: rect(el),
      })),
      markers: [...root.querySelectorAll('.vt-marker')].map((el) => {
        const dot = el.querySelector('.vt-marker-dot');
        const hit = el.querySelector('.vt-marker-hit');
        return {
          index: Number(el.getAttribute('data-index')),
          className: el.getAttribute('class'),
          ariaLabel: el.getAttribute('aria-label'),
          tabindex: el.getAttribute('tabindex'),
          dot: rect(dot),
          hit: rect(hit),
          dotFill: getComputedStyle(dot).fill,
          dotStroke: getComputedStyle(dot).stroke,
          active: el.classList.contains('vt-marker--active'),
        };
      }),
      guides: root.querySelectorAll('.vt-event-guide').length,
      alert: root.querySelector('.vt-alert')?.innerText ?? null,
      stateTitle: root.querySelector('.vt-state-title')?.textContent?.trim() ?? null,
      refreshDisabled: root.querySelector('.vt-refresh')?.disabled ?? null,
      tooltipHidden: root.querySelector('.vt-tooltip')?.hidden ?? null,
      textView: {
        present: Boolean(root.querySelector('.vt-text-view')),
        ariaLabel: root.querySelector('.vt-text-view')?.getAttribute('aria-label') ?? null,
        rows: [...root.querySelectorAll('.vt-text-row')].map((row) => {
          const dot = row.querySelector('.vt-text-dot');
          const kind = row.querySelector('.vt-text-kind');
          const dotStyle = dot ? getComputedStyle(dot) : null;
          const kindStyle = kind ? getComputedStyle(kind) : null;
          return {
            className: row.getAttribute('class'),
            kind: kind?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
            when:
              row
                .querySelector('.vt-text-when')
                ?.textContent?.replace(/\s+/g, ' ')
                .trim() ?? null,
            times: [...row.querySelectorAll('.vt-text-when time')].map((el) => ({
              text: el.textContent,
              datetime: el.getAttribute('datetime'),
            })),
            height: row.querySelector('.vt-text-height')?.textContent?.trim() ?? null,
            empty: row.querySelector('.vt-text-empty')?.textContent?.trim() ?? null,
            rowBackground: getComputedStyle(row).backgroundColor,
            kindColor: kindStyle?.color ?? null,
            dotBackground: dotStyle?.backgroundColor ?? null,
            dotBorder: dotStyle?.borderTopColor ?? null,
          };
        }),
      },
    };
  }, id);
}

async function inspectTimetable(page, id = 'a') {
  return page.evaluate((cardId) => {
    const root = document.querySelector(`#wrap-${cardId} view-tide-card`)?.shadowRoot;
    const section = root?.querySelector('.vt-timetable');
    const readEntries = (row, selector) =>
      [...row.querySelectorAll(`${selector} .vt-timetable-entry`)].map((entry) => ({
        time: entry.querySelector('.vt-timetable-time')?.textContent?.trim() ?? null,
        datetime: entry.querySelector('.vt-timetable-time')?.getAttribute('datetime') ?? null,
        height: entry.querySelector('.vt-timetable-height')?.textContent?.trim() ?? null,
        current: entry.classList.contains('vt-timetable-entry--current'),
        ariaCurrent: entry.getAttribute('aria-current'),
        background: getComputedStyle(entry).backgroundColor,
      }));
    return {
      present: Boolean(section),
      ariaLabel: section?.getAttribute('aria-label') ?? null,
      title: section?.querySelector('.vt-timetable-title')?.textContent?.trim() ?? null,
      headers: [...(section?.querySelectorAll('thead th') ?? [])].map((el) =>
        el.textContent?.trim()
      ),
      rows: [...(section?.querySelectorAll('tbody .vt-timetable-row') ?? [])].map((row) => ({
        key: row.getAttribute('data-day'),
        className: row.getAttribute('class'),
        ariaCurrent: row.getAttribute('aria-current'),
        date: row.querySelector('.vt-timetable-date time')?.textContent?.trim() ?? null,
        today: row.querySelector('.vt-timetable-today')?.textContent?.trim() ?? null,
        now: row.querySelector('.vt-timetable-now')?.textContent?.trim() ?? null,
        rowBackground: getComputedStyle(row.querySelector('td')).backgroundColor,
        high: readEntries(row, '.vt-timetable-cell--high'),
        low: readEntries(row, '.vt-timetable-cell--low'),
        emptyCount: row.querySelectorAll('.vt-timetable-empty').length,
      })),
    };
  }, id);
}

async function inspectTooltip(page, id = 'a') {
  return page.evaluate((cardId) => {
    const card = document.querySelector(`#wrap-${cardId} view-tide-card`);
    const root = card.shadowRoot;
    const tooltip = root.querySelector('.vt-tooltip');
    const wrap = root.querySelector('.vt-chart-wrap');
    const t = tooltip.getBoundingClientRect();
    const w = wrap.getBoundingClientRect();
    return {
      hidden: tooltip.hidden,
      display: getComputedStyle(tooltip).display,
      type: tooltip.querySelector('.vt-tooltip-type')?.textContent ?? null,
      rows: [...tooltip.querySelectorAll('.vt-tooltip-row')].map((row) => ({
        label: row.querySelector('span')?.textContent ?? null,
        value: row.querySelector('strong')?.textContent ?? null,
      })),
      text: tooltip.innerText,
      ariaLabel: tooltip.getAttribute('aria-label'),
      active: [...root.querySelectorAll('.vt-marker--active')].map((el) => Number(el.getAttribute('data-index'))),
      tooltip: { left: t.left, right: t.right, top: t.top, bottom: t.bottom, width: t.width, height: t.height },
      wrap: { left: w.left, right: w.right, top: w.top, bottom: w.bottom },
    };
  }, id);
}

async function hoverMarker(page, index, id = 'a') {
  const hit = page.locator(`#wrap-${id} view-tide-card .vt-marker[data-index="${index}"] .vt-marker-hit`);
  await hit.waitFor();
  const box = await hit.boundingBox();
  assert.ok(box, 'marker hit area should have a box');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

async function waitForTooltipVisible(page, id = 'a') {
  await page.waitForFunction((cardId) => {
    const root = document.querySelector(`#wrap-${cardId} view-tide-card`)?.shadowRoot;
    const tooltip = root?.querySelector('.vt-tooltip');
    return Boolean(tooltip && !tooltip.hidden && tooltip.getBoundingClientRect().width > 0);
  }, id);
}

async function waitForTooltipHidden(page, id = 'a') {
  await page.waitForFunction((cardId) => {
    const root = document.querySelector(`#wrap-${cardId} view-tide-card`)?.shadowRoot;
    const tooltip = root?.querySelector('.vt-tooltip');
    return !tooltip || tooltip.hidden;
  }, id);
}

/** Point the mouse at the card title, which is outside every marker. */
async function moveAwayFromMarkers(page, id = 'a') {
  const title = page.locator(`#wrap-${id} view-tide-card .vt-title`);
  const box = await title.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + 4, box.y + box.height / 2);
}

async function overflowState(page) {
  return page.evaluate(() => ({
    docScrollWidth: document.documentElement.scrollWidth,
    docClientWidth: document.documentElement.clientWidth,
    bodyScrollWidth: document.body.scrollWidth,
    innerWidth: window.innerWidth,
  }));
}

function assertNoOverflow(info, label) {
  assert.ok(
    info.docScrollWidth <= info.docClientWidth,
    `${label}: document should not overflow horizontally (${info.docScrollWidth} > ${info.docClientWidth})`
  );
  assert.ok(
    info.bodyScrollWidth <= info.innerWidth,
    `${label}: body should not overflow horizontally (${info.bodyScrollWidth} > ${info.innerWidth})`
  );
}

function localDateParts(time) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Pacific/Auckland',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return Object.fromEntries(fmt.formatToParts(new Date(time)).map((p) => [p.type, p.value]));
}

function expectedWindowKeys(nowMs) {
  const base = localDateParts(nowMs);
  const start = Date.UTC(Number(base.year), Number(base.month) - 1, Number(base.day));
  return [0, 1, 2].map((offset) =>
    new Date(start + offset * 86_400_000).toISOString().slice(0, 10)
  );
}

const HIGH_MARKER = {
  index: 1,
  type: 'HIGH TIDE',
  time: '11:32 AM',
  height: '1.49 m',
};
const LOW_MARKER = {
  index: 0,
  type: 'LOW TIDE',
  time: '5:21 AM',
  height: '-1.56 m',
};

function assertTooltip(state, expected) {
  assert.equal(state.hidden, false, 'tooltip should be visible');
  assert.notEqual(state.display, 'none');
  assert.equal(state.type, expected.type);
  assert.deepEqual(state.rows, [
    { label: 'Time: ', value: expected.time },
    { label: 'Height: ', value: expected.height },
  ]);
  const flat = state.text.replace(/\s+/g, ' ').trim();
  assert.equal(flat, `${expected.type} Time: ${expected.time} Height: ${expected.height}`);
  assert.equal(
    state.ariaLabel,
    `${expected.type}. Time: ${expected.time}. Height: ${expected.height}.`
  );
  assert.deepEqual(state.active, [expected.index]);
  assert.ok(state.tooltip.width > 100 && state.tooltip.height > 40);
  assert.ok(state.tooltip.left >= state.wrap.left - 0.5, 'tooltip stays inside chart wrap (left)');
  assert.ok(state.tooltip.right <= state.wrap.right + 0.5, 'tooltip stays inside chart wrap (right)');
  assert.ok(state.tooltip.top >= state.wrap.top - 0.5, 'tooltip stays inside chart wrap (top)');
  assert.ok(state.tooltip.bottom <= state.wrap.bottom + 0.5, 'tooltip stays inside chart wrap (bottom)');
}

/* ------------------------------------------------------------------------- */
/* Tests                                                                     */
/* ------------------------------------------------------------------------- */

test('registers the card, card picker metadata and stub configuration', async () => {
  const session = await openPage();
  try {
    const info = await session.page.evaluate(() => {
      const Ctor = customElements.get('view-tide-card');
      const instance = document.createElement('view-tide-card');
      const editor = instance.getConfigElement();
      return {
        defined: Boolean(Ctor),
        instanceOfCtor: instance instanceof Ctor,
        stubClass: Ctor.getStubConfig(),
        stubInstance: instance.getStubConfig(),
        editorTag: editor.tagName,
        editorIsElement: editor instanceof HTMLElement,
        customCards: window.customCards,
        cardSize: instance.getCardSize(),
      };
    });
    assert.equal(info.defined, true);
    assert.equal(info.instanceOfCtor, true);
    assert.deepEqual(info.stubClass, info.stubInstance);
    assert.deepEqual(info.stubClass, {
      type: 'custom:view-tide-card',
      name: 'Auckland',
      latitude: -36.8485,
      longitude: 174.7635,
      api_key: '',
      refresh_interval: 720,
      forecast_days: 2,
      view: 'graphical',
      chart_height: 164,
      show_heights: false,
      show_times: true,
      show_timetable: false,
    });
    assert.equal(info.editorTag, 'VIEW-TIDE-EDITOR');
    assert.equal(info.editorIsElement, true);
    assert.equal(info.cardSize, 5);
    assert.deepEqual(
      info.customCards.map((card) => ({ type: card.type, name: card.name, preview: card.preview })),
      [{ type: 'view-tide-card', name: 'View Tide', preview: true }]
    );
    assert.equal(typeof info.customCards[0].description, 'string');
    assert.ok(info.customCards[0].description.length > 20);
  } finally {
    await session.close();
  }
});

test('renders the default two-day chart from the forecast with real elapsed-time axis and safe request', async () => {
  const session = await openPage({ stageWidth: 754 }); // 730 px card, reference width
  const { page } = session;
  try {
    await mountCard(page);
    await waitForChart(page, 'a', 7);
    await waitForCallCount(page, 1);

    const request = (await calls(page))[0];
    const url = new URL(request.url);
    assert.equal(url.origin + url.pathname, 'https://api.stormglass.io/v2/tide/extremes/point');
    assert.deepEqual([...url.searchParams.keys()], ['lat', 'lng', 'start', 'end']);
    assert.equal(url.searchParams.get('lat'), '-36.8485');
    assert.equal(url.searchParams.get('lng'), '174.7635');
    assert.equal(url.searchParams.get('start'), '2026-12-27T11:00:00Z');
    assert.equal(url.searchParams.get('end'), '2026-12-29T11:00:00Z');
    assert.equal(url.searchParams.has('source'), false);
    assert.equal(url.searchParams.has('params'), false);
    assert.equal(request.url.includes(API_KEY), false, 'API key must not be in the URL');
    assert.equal(request.method, 'GET');
    assert.equal(request.credentials, 'omit');
    assert.equal(request.cache, 'no-store');
    assert.equal(request.hasSignal, true);
    assert.equal(request.headers.authorization, API_KEY);
    assert.equal(request.headers.accept, 'application/json');
    assert.equal(request.headers['x-api-key'], undefined);

    const info = await inspectCard(page);
    assert.equal(info.title.text, 'Auckland 2 Day Tides');
    assert.equal(info.title.fontSize, '20px');
    assert.equal(info.title.fontWeight, '700');
    assert.equal(info.title.color, 'rgb(27, 36, 56)');
    assert.ok(info.divider.height >= 0.5 && info.divider.height <= 1.5);
    assert.equal(info.svg.heightAttr, '164');
    assert.equal(info.svg.widthAttr, '100%');
    assert.equal(info.svg.preserveAspectRatio, 'none');
    assert.equal(info.svg.role, 'group');
    assert.equal(info.svg.ariaLabel, 'Auckland 2 day tide chart');
    assert.equal(info.svg.viewBox, `0 0 ${info.mountWidth} 164`);
    assert.ok(Math.abs(info.svg.rect.width - info.mountWidth) < 0.6);
    assert.equal(Math.round(info.svg.rect.height), 164);
    assert.equal(info.plotFill, 'rgb(237, 243, 250)');
    assert.equal(info.curveStroke, 'rgb(111, 149, 255)');
    assert.equal(info.alert, null);
    assert.equal(info.stateTitle, null);
    assert.equal(info.refreshDisabled, false);

    assert.deepEqual(
      info.headings.map((heading) => heading.text),
      ['MON 28 DEC', 'TUE 29 DEC']
    );
    assert.deepEqual(info.axisLabels, ['-2m', '0m', '2m']);
    assert.equal(info.markers.length, 7);
    assert.equal(info.timeLabels.length, 7);
    assert.equal(info.guides, 7);
    assert.equal(info.heightLabels.length, 0);

    const highs = info.markers.filter((marker) => marker.className.includes('vt-marker--high'));
    const lows = info.markers.filter((marker) => marker.className.includes('vt-marker--low'));
    assert.equal(highs.length, 3);
    assert.equal(lows.length, 4);
    assert.equal(highs[0].dotFill, 'rgb(78, 124, 242)');
    assert.equal(lows[0].dotFill, 'rgb(255, 255, 255)');
    for (const marker of info.markers) {
      assert.equal(marker.tabindex, '0');
      assert.ok(marker.hit.width > marker.dot.width, 'larger transparent hit target');
      assert.ok(marker.dot.left >= info.plot.left - 0.5 && marker.dot.right <= info.plot.right + 0.5);
      assert.ok(marker.dot.top >= info.plot.top - 0.5 && marker.dot.bottom <= info.plot.bottom + 0.5);
    }
    assert.equal(
      info.markers[0].ariaLabel,
      'Low tide, Monday, December 28, 2026, 5:21 AM, height -1.56 m'
    );
    assert.equal(
      info.markers[1].ariaLabel,
      'High tide, Monday, December 28, 2026, 11:32 AM, height 1.49 m'
    );
    assert.equal(
      info.markers[6].ariaLabel,
      'Low tide, Tuesday, December 29, 2026, 6:11 PM, height -1.29 m'
    );
    // First event's local time (5:21am) and the out-of-window events never leak in.
    assert.equal(info.timeLabels[0].text, '5:21am');
    assert.equal(info.bodyText.includes('4:49pm'), false);
    assert.equal(info.bodyText.includes('6:58pm'), false);
    assert.equal(info.bodyText.includes('12:19am'), false);
    assert.equal(info.bodyText.includes('1:04am'), false);
    // Events are spaced by real elapsed time: 6h11m gap, then 6h06m gap.
    const centerX = (marker) => (marker.dot.left + marker.dot.right) / 2;
    const gap1 = centerX(info.markers[1]) - centerX(info.markers[0]);
    const gap2 = centerX(info.markers[2]) - centerX(info.markers[1]);
    assert.ok(gap2 < gap1, `expected 6h06m gap (${gap2}) < 6h11m gap (${gap1})`);
    assert.ok(centerX(info.markers[6]) > centerX(info.markers[5]));

    assert.equal(info.shadowHtml.includes(API_KEY), false, 'card markup must not contain the key');
    assertNoOverflow(await overflowState(page), 'desktop');
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'desktop-light.png'),
    });
  } finally {
    await session.close();
  }
});

test('forecast_days selects 1, 3, 4 (days alias) or 7 days and updates the title, chart and request', async () => {
  const session = await openPage({ stageWidth: 900 });
  const { page } = session;
  try {
    await mountCard(page, 'a', { forecast_days: 1 });
    await mountCard(page, 'b', { forecast_days: 3 });
    await mountCard(page, 'c', { forecast_days: 7 });
    await mountCard(page, 'd', { days: 4 });
    await waitForChart(page, 'a', 4);
    await waitForChart(page, 'b', 11);
    await waitForChart(page, 'c', 12);
    await waitForChart(page, 'd', 12);
    await waitForCallCount(page, 4);

    const requestList = await calls(page);
    assert.ok(requestList.every((call) => call.query.start === '2026-12-27T11:00:00Z'));
    assert.deepEqual(
      requestList.map((call) => call.query.end).sort(),
      [
        '2026-12-28T11:00:00Z',
        '2026-12-30T11:00:00Z',
        '2026-12-31T11:00:00Z',
        '2027-01-03T11:00:00Z',
      ]
    );

    const one = await inspectCard(page, 'a');
    assert.equal(one.title.text, 'Auckland 1 Day Tides');
    assert.equal(one.svg.ariaLabel, 'Auckland 1 day tide chart');
    assert.deepEqual(one.headings.map((heading) => heading.text), ['MON 28 DEC']);
    assert.equal(one.markers.length, 4);
    assert.equal(one.timeLabels.length, 4);
    assert.equal(one.guides, 4);
    assert.ok(one.markers[3].ariaLabel.endsWith('height 1.61 m'));

    const three = await inspectCard(page, 'b');
    assert.equal(three.title.text, 'Auckland 3 Day Tides');
    assert.deepEqual(
      three.headings.map((heading) => heading.text),
      ['MON 28 DEC', 'TUE 29 DEC', 'WED 30 DEC']
    );
    assert.equal(three.markers.length, 11);
    assert.equal(three.timeLabels.length, 11);

    const four = await inspectCard(page, 'd');
    assert.equal(four.title.text, 'Auckland 4 Day Tides');
    assert.equal(four.svg.ariaLabel, 'Auckland 4 day tide chart');
    assert.equal(four.headings.length, 4);
    assert.deepEqual(four.headings.map((heading) => heading.text), [
      'MON 28 DEC',
      'TUE 29 DEC',
      'WED 30 DEC',
      'THU 31 DEC',
    ]);
    assert.equal(four.markers.length, 12);
    assert.ok(four.markers[11].ariaLabel.endsWith('height 1.46 m'));

    const seven = await inspectCard(page, 'c');
    assert.equal(seven.title.text, 'Auckland 7 Day Tides');
    assert.equal(seven.svg.ariaLabel, 'Auckland 7 day tide chart');
    assert.equal(seven.headings.length, 7);
    assert.ok(seven.headings[0].text.includes('28') && seven.headings[0].text.includes('DEC'));
    assert.ok(seven.headings[6].text.includes('3') && seven.headings[6].text.includes('JAN'));
    assert.equal(seven.markers.length, 12);
    assert.equal(seven.guides, 12);
    assertNoOverflow(await overflowState(page), 'forecast day options');
    await page.locator('#wrap-c view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'desktop-seven-days.png'),
    });
  } finally {
    await session.close();
  }
});

test('text view shows next high and low tide dates and times without rendering a chart', async () => {
  const session = await openPage({ stageWidth: 754 });
  const { page } = session;
  try {
    await mountCard(page, 'a', { view: 'text' });
    await waitForTextView(page, 'a');
    await waitForCallCount(page, 1);

    const request = (await calls(page))[0];
    assert.equal(request.query.start, '2026-12-27T11:00:00Z');
    assert.equal(request.query.end, '2026-12-29T11:00:00Z');

    const info = await inspectCard(page);
    assert.equal(info.title.text, 'Auckland 2 Day Tides');
    assert.equal(info.svg.rect, null, 'text view should not render the SVG chart');
    assert.equal(info.markers.length, 0);
    assert.equal(info.textView.present, true);
    assert.equal(info.textView.ariaLabel, 'Auckland tide summary');
    assert.equal(info.textView.rows.length, 2);

    const [high, low] = info.textView.rows;
    assert.equal(high.className, 'vt-text-row vt-text-row--high');
    assert.equal(high.kind, 'Next high tide');
    assert.equal(high.when, 'at 11:49 PM on Monday, December 28, 2026');
    assert.equal(high.height, '1.61 m');
    assert.deepEqual(high.times, [
      { text: '11:49 PM', datetime: '2026-12-28T10:49:00.000Z' },
      { text: 'Monday, December 28, 2026', datetime: '2026-12-28T10:49:00.000Z' },
    ]);
    assert.equal(high.dotBackground, 'rgb(78, 124, 242)');

    assert.equal(low.className, 'vt-text-row vt-text-row--low');
    assert.equal(low.kind, 'Next low tide');
    assert.equal(low.when, 'at 5:38 PM on Monday, December 28, 2026');
    assert.equal(low.height, '-1.38 m');
    assert.deepEqual(low.times, [
      { text: '5:38 PM', datetime: '2026-12-28T04:38:00.000Z' },
      { text: 'Monday, December 28, 2026', datetime: '2026-12-28T04:38:00.000Z' },
    ]);
    assert.equal(low.dotBackground, 'rgb(255, 255, 255)');
    assert.equal(low.dotBorder, 'rgb(78, 124, 242)');

    // Earlier events on the same day are not presented as "next".
    assert.equal(info.bodyText.includes('5:21 AM'), false);
    assert.equal(info.bodyText.includes('11:32 AM'), false);
    assert.equal(info.shadowHtml.includes(API_KEY), false);
    assertNoOverflow(await overflowState(page), 'desktop text');
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'desktop-text-light.png'),
    });

    await page.evaluate(() => {
      window.__vtHarness.setTheme('dark');
      window.__vtHarness.updateHass('a', { themes: { darkMode: true } });
    });
    await page.waitForFunction(
      () => document.querySelector('#wrap-a view-tide-card')?.getAttribute('data-dark') === 'true'
    );
    const dark = await inspectCard(page);
    assert.equal(dark.dark, 'true');
    assert.equal(dark.textView.rows[0].rowBackground, 'rgb(27, 41, 61)');
    assert.equal(dark.textView.rows[0].kindColor, 'rgb(238, 242, 250)');
    assert.equal(dark.textView.rows[0].dotBackground, 'rgb(155, 183, 255)');
    assert.equal((await calls(page)).length, 1, 'theme change never refetches');
    assertNoOverflow(await overflowState(page), 'desktop text dark');
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'desktop-text-dark.png'),
    });

    await page.setViewportSize({ width: 320, height: 700 });
    await page.evaluate(() => window.__vtHarness.setStageWidth(320));
    await page.waitForFunction(() => {
      const card = document.querySelector('#wrap-a view-tide-card');
      return card?.getBoundingClientRect().width <= 320;
    });
    const narrow = await inspectCard(page);
    assert.equal(narrow.textView.rows.length, 2);
    assert.ok(narrow.cardOverflowX <= 0);
    assertNoOverflow(await overflowState(page), 'mobile 320 text');
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'mobile-text-dark.png'),
    });
  } finally {
    await session.close();
  }
});

test('switching between graphical and text views re-renders without refetching', async () => {
  const session = await openPage({ stageWidth: 754 });
  const { page } = session;
  try {
    await mountCard(page);
    await waitForChart(page, 'a', 7);
    await waitForCallCount(page, 1);

    await page.evaluate(
      (config) => window.__vtHarness.mountCard('a', config),
      baseConfig({ view: 'text' })
    );
    await waitForTextView(page, 'a');
    assert.equal((await calls(page)).length, 1, 'switching to text reuses the forecast');
    let info = await inspectCard(page);
    assert.equal(info.svg.rect, null);
    assert.equal(info.textView.rows[0].when, 'at 11:49 PM on Monday, December 28, 2026');

    await page.evaluate(
      (config) => window.__vtHarness.mountCard('a', config),
      baseConfig({ view: 'graphical' })
    );
    await waitForChart(page, 'a', 7);
    assert.equal((await calls(page)).length, 1, 'switching back to graphical reuses the forecast');
    info = await inspectCard(page);
    assert.equal(info.textView.present, false);
    assert.notEqual(info.svg.rect, null);
  } finally {
    await session.close();
  }
});

test('text view shares safe error, stale-retry and automatic refresh behavior', async () => {
  const session = await openPage({ stageWidth: 754 });
  const { page } = session;
  const alertTitle = (title) =>
    page.waitForFunction(
      (expected) => {
        const root = document.querySelector('#wrap-a view-tide-card')?.shadowRoot;
        return root?.querySelector('.vt-alert-title')?.textContent === expected;
      },
      title
    );
  try {
    await page.evaluate(() =>
      window.__vtHarness.respondWith({
        status: 503,
        body: 'RAW_TEXT_ERROR_MARKER',
      })
    );
    await mountCard(page, 'a', { view: 'text', refresh_interval: 30 });
    await waitForStateTitle(page, 'Stormglass is temporarily unavailable');
    await waitForCallCount(page, 1);
    let info = await inspectCard(page);
    assert.equal(info.textView.present, false, 'no summary before a forecast exists');
    assert.ok(info.bodyText.includes('Try again'));
    assert.equal(info.shadowHtml.includes('RAW_TEXT_ERROR_MARKER'), false);
    assert.equal(info.shadowHtml.includes(API_KEY), false);

    // Retry recovers into the text summary.
    await page.evaluate(() => window.__vtHarness.respondFixture());
    await page.locator('#wrap-a view-tide-card .vt-btn').click();
    await waitForTextView(page, 'a');
    await waitForCallCount(page, 2);
    info = await inspectCard(page);
    assert.equal(info.stateTitle, null);
    assert.equal(info.textView.rows[0].height, '1.61 m');
    assert.equal(info.textView.rows[1].height, '-1.38 m');

    // A failed refresh keeps the summary readable and warns safely.
    await page.evaluate(() =>
      window.__vtHarness.respondWith({
        status: 503,
        body: 'RAW_TEXT_STALE_MARKER',
      })
    );
    await page.locator('#wrap-a view-tide-card .vt-refresh').click();
    await alertTitle('Stormglass is temporarily unavailable');
    await waitForCallCount(page, 3);
    info = await inspectCard(page);
    assert.ok(info.alert.includes('Showing saved forecast from'));
    assert.equal(info.shadowHtml.includes('RAW_TEXT_STALE_MARKER'), false);
    assert.equal(info.shadowHtml.includes(API_KEY), false);
    assert.equal(info.textView.present, true);
    assert.equal(info.textView.rows.length, 2);
    assert.equal(info.textView.rows[0].when, 'at 11:49 PM on Monday, December 28, 2026');

    // Retry clears the warning without switching away from the text view.
    await page.evaluate(() => window.__vtHarness.respondFixture());
    await page.locator('#wrap-a view-tide-card .vt-link-btn').click();
    await page.waitForFunction(() => {
      const root = document.querySelector('#wrap-a view-tide-card')?.shadowRoot;
      return !root?.querySelector('.vt-alert') && root?.querySelectorAll('.vt-text-row').length === 2;
    });
    await waitForCallCount(page, 4);

    // Automatic refresh redraws the text summary with new data.
    const updated = patchedFixture({ 5: { height: 1.72 }, 4: { height: -1.23 } });
    await page.evaluate((payload) => window.__vtHarness.respondWith({ body: payload }), updated);
    await page.clock.fastForward(30 * 60 * 1000 + 1000);
    await waitForCallCount(page, 5);
    await page.waitForFunction(() => {
      const root = document.querySelector('#wrap-a view-tide-card')?.shadowRoot;
      return root?.querySelectorAll('.vt-text-height')[0]?.textContent?.trim() === '1.72 m';
    });
    info = await inspectCard(page);
    assert.equal(info.textView.rows[0].height, '1.72 m');
    assert.equal(info.textView.rows[1].height, '-1.23 m');
    assert.equal(info.alert, null);
    assert.equal(info.svg.rect, null);
  } finally {
    await session.close();
  }
});

test('optional tides timetable shows Date, High and Low per day and highlights today and current time', async () => {
  const session = await openPage({ stageWidth: 754 });
  const { page } = session;
  try {
    await mountCard(page, 'a', { show_timetable: true, forecast_days: 3 });
    await waitForChart(page, 'a', 11);
    await waitForCallCount(page, 1);

    // One wider request feeds both the 3-day chart and the full timetable.
    const request = (await calls(page))[0];
    assert.equal(request.query.start, '2026-12-27T11:00:00Z');
    assert.equal(request.query.end, '2027-01-03T11:00:00Z');
    const chartInfo = await inspectCard(page);
    assert.equal(chartInfo.title.text, 'Auckland 3 Day Tides');
    assert.deepEqual(
      chartInfo.headings.map((heading) => heading.text),
      ['MON 28 DEC', 'TUE 29 DEC', 'WED 30 DEC']
    );
    assert.equal(chartInfo.markers.length, 11);

    let table = await inspectTimetable(page);
    assert.equal(table.present, true);
    assert.equal(table.ariaLabel, 'Auckland tides timetable');
    assert.equal(table.title, 'Tides timetable');
    assert.deepEqual(table.headers, ['Date', 'High', 'Low']);
    assert.deepEqual(
      table.rows.map((row) => row.key),
      ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']
    );
    assert.deepEqual(
      table.rows.map((row) => row.date),
      ['SUN 27 DEC', 'MON 28 DEC', 'TUE 29 DEC', 'WED 30 DEC', 'THU 31 DEC']
    );

    const [before, today, tomorrow, thirdDay, after] = table.rows;
    assert.equal(before.ariaCurrent, null);
    assert.equal(before.today, null);
    assert.equal(before.now, null);
    assert.equal(today.className, 'vt-timetable-row vt-timetable-row--today');
    assert.equal(today.ariaCurrent, 'date');
    assert.equal(today.today, 'Today');
    assert.equal(today.now, 'Now 12:00 PM');
    assert.notEqual(today.rowBackground, tomorrow.rowBackground);
    assert.equal(tomorrow.ariaCurrent, null);
    assert.equal(tomorrow.today, null);
    assert.equal(tomorrow.now, null);
    assert.equal(thirdDay.ariaCurrent, null);
    assert.equal(after.ariaCurrent, null);

    assert.deepEqual(
      before.high.map(({ time, height }) => ({ time, height })),
      [{ time: '11:05 PM', height: '1.32 m' }]
    );
    assert.deepEqual(
      before.low.map(({ time, height }) => ({ time, height })),
      [{ time: '4:49 PM', height: '-1.44 m' }]
    );
    assert.deepEqual(
      today.high.map(({ time, height }) => ({ time, height })),
      [
        { time: '11:32 AM', height: '1.49 m' },
        { time: '11:49 PM', height: '1.61 m' },
      ]
    );
    assert.deepEqual(
      today.low.map(({ time, height }) => ({ time, height })),
      [
        { time: '5:21 AM', height: '-1.56 m' },
        { time: '5:38 PM', height: '-1.38 m' },
      ]
    );
    assert.deepEqual(
      after.high.map(({ time, height }) => ({ time, height })),
      [{ time: '1:04 AM', height: '1.46 m' }]
    );
    assert.deepEqual(after.low, []);
    assert.equal(after.emptyCount, 1);
    assert.equal(today.high.length + today.low.length, 4);
    assert.equal(tomorrow.high.length + tomorrow.low.length, 3);
    assert.equal(thirdDay.high.length + thirdDay.low.length, 4);

    const allEntries = table.rows.flatMap((row) => [...row.high, ...row.low]);
    assert.equal(allEntries.length, 14);
    const currentEntries = allEntries.filter((entry) => entry.current);
    assert.equal(currentEntries.length, 1);
    assert.equal(today.high[0].current, true);
    assert.equal(today.high[0].ariaCurrent, 'time');
    assert.notEqual(today.high[0].background, today.high[1].background);
    assert.equal(today.high[0].datetime, '2026-12-27T22:32:00.000Z');
    // Records outside the 3-day chart window are still listed in the timetable.
    assert.equal(
      allEntries.some((entry) => entry.datetime === '2026-12-27T03:49:00.000Z'),
      true
    );
    assert.equal(
      allEntries.some((entry) => entry.datetime === '2026-12-30T12:04:00.000Z'),
      true
    );
    const info = await inspectCard(page);
    assert.equal(info.shadowHtml.includes(API_KEY), false);
    assert.equal(info.bodyText.includes('4:49 PM'), true);
    assertNoOverflow(await overflowState(page), 'desktop timetable');
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'desktop-timetable-light.png'),
    });

    // Dark theme updates the timetable highlight tokens without refetching.
    await page.evaluate(() => {
      window.__vtHarness.setTheme('dark');
      window.__vtHarness.updateHass('a', { themes: { darkMode: true } });
    });
    await page.waitForFunction(
      () => document.querySelector('#wrap-a view-tide-card')?.getAttribute('data-dark') === 'true'
    );
    const darkTable = await inspectTimetable(page);
    assert.notEqual(darkTable.rows[1].rowBackground, today.rowBackground);
    assert.equal(darkTable.rows[1].today, 'Today');
    assert.equal(
      darkTable.rows.flatMap((row) => [...row.high, ...row.low]).filter((entry) => entry.current).length,
      1
    );
    assert.equal((await calls(page)).length, 1, 'theme change never refetches');

    // The same timetable is available alongside the text view and is render-only.
    await page.evaluate(() => window.__vtHarness.setTheme('light'));
    await page.evaluate(
      (config) => window.__vtHarness.mountCard('a', config),
      baseConfig({ view: 'text', show_timetable: true, forecast_days: 3 })
    );
    await waitForTextView(page, 'a');
    table = await inspectTimetable(page);
    assert.equal(table.present, true);
    assert.equal(table.rows.length, 5);
    assert.equal((await inspectCard(page)).textView.rows.length, 2);
    assert.equal((await calls(page)).length, 1, 'switching view keeps the table without refetching');

    // Disabling the option removes only the timetable and still reuses the forecast.
    await page.evaluate(
      (config) => window.__vtHarness.mountCard('a', config),
      baseConfig({ view: 'text', show_timetable: false, forecast_days: 3 })
    );
    await page.waitForFunction(() => {
      const root = document.querySelector('#wrap-a view-tide-card')?.shadowRoot;
      return Boolean(root?.querySelector('.vt-text-view')) && !root?.querySelector('.vt-timetable');
    });
    assert.equal((await inspectTimetable(page)).present, false);
    assert.equal((await calls(page)).length, 1);

    // The three-column timetable fits a 320 px viewport without page overflow.
    await page.evaluate(
      (config) => window.__vtHarness.mountCard('a', config),
      baseConfig({ show_timetable: true, forecast_days: 3 })
    );
    await page.setViewportSize({ width: 320, height: 900 });
    await page.evaluate(() => window.__vtHarness.setStageWidth(320));
    await page.waitForFunction(() => {
      const card = document.querySelector('#wrap-a view-tide-card');
      const root = card?.shadowRoot;
      return (
        card?.getBoundingClientRect().width <= 320 &&
        root?.querySelector('.vt-chart-svg')?.getAttribute('viewBox') === '0 0 262 164'
      );
    });
    const narrow = await inspectCard(page);
    const narrowTable = await inspectTimetable(page);
    assert.equal(narrowTable.present, true);
    assert.equal(narrowTable.rows.length, 5);
    assert.equal(narrowTable.rows[1].today, 'Today');
    assert.equal(narrowTable.rows[1].now, 'Now 12:00 PM');
    assert.ok(narrow.cardOverflowX <= 0);
    assertNoOverflow(await overflowState(page), 'mobile 320 timetable');
    assert.equal((await calls(page)).length, 1);
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'mobile-timetable.png'),
    });
  } finally {
    await session.close();
  }
});

test('does not refetch on unrelated hass updates, theme changes or quick remount', async () => {
  const session = await openPage({ stageWidth: 754 });
  const { page } = session;
  try {
    await mountCard(page);
    await waitForChart(page, 'a', 7);
    await waitForCallCount(page, 1);

    // Unrelated state updates re-use the same rendered forecast.
    await page.evaluate(() =>
      window.__vtHarness.updateHass('a', {
        states: { 'sensor.unrelated': { state: '42' } },
        language: 'en-US',
      })
    );
    await page.waitForTimeout(80);
    assert.equal((await calls(page)).length, 1);

    // Theme change re-renders the tokens but not the request.
    await page.evaluate(() => {
      window.__vtHarness.setTheme('dark');
      window.__vtHarness.updateHass('a', { themes: { darkMode: true } });
    });
    await page.waitForFunction(
      () => document.querySelector('#wrap-a view-tide-card')?.getAttribute('data-dark') === 'true'
    );
    const dark = await inspectCard(page);
    assert.equal(dark.dark, 'true');
    assert.equal(dark.title.color, 'rgb(238, 242, 250)');
    assert.equal(dark.plotFill, 'rgb(27, 41, 61)');
    assert.equal(dark.curveStroke, 'rgb(138, 169, 255)');
    assert.equal(dark.markers.length, 7);
    await page.waitForTimeout(80);
    assert.equal((await calls(page)).length, 1);
    assertNoOverflow(await overflowState(page), 'desktop dark');
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'desktop-dark.png'),
    });

    // Same values delivered again cause no work.
    await page.evaluate(() =>
      window.__vtHarness.updateHass('a', {
        states: { 'sensor.unrelated': { state: '43' } },
        themes: { darkMode: true },
      })
    );
    await page.waitForTimeout(80);
    assert.equal((await calls(page)).length, 1);

    // Re-displaying/remounting within the 720-minute refresh interval reuses
    // the cached forecast instead of refreshing on every card display.
    await page.clock.fastForward(2 * 60 * 60 * 1000);
    assert.equal((await calls(page)).length, 1, 'no refresh before the 720-minute interval');
    await page.evaluate(() => window.__vtHarness.unmountCard('a'));
    await mountCard(page);
    await waitForChart(page, 'a', 7);
    await page.waitForTimeout(80);
    assert.equal(
      (await calls(page)).length,
      1,
      'remount within the refresh interval should not issue another request'
    );
    const remounted = await inspectCard(page);
    assert.equal(remounted.markers.length, 7);
    assert.equal(remounted.dark, 'false');
  } finally {
    await session.close();
  }
});

test('hover, pinned click and outside click drive the high/low tooltip', async () => {
  const session = await openPage({ stageWidth: 754 });
  const { page } = session;
  try {
    await mountCard(page);
    await waitForChart(page, 'a', 7);

    await hoverMarker(page, HIGH_MARKER.index);
    await waitForTooltipVisible(page);
    assertTooltip(await inspectTooltip(page), HIGH_MARKER);
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'tooltip-hover.png'),
    });

    await hoverMarker(page, LOW_MARKER.index);
    await page.waitForFunction(
      () =>
        document.querySelector('#wrap-a view-tide-card')?.shadowRoot?.querySelector('.vt-tooltip-type')
          ?.textContent === 'LOW TIDE'
    );
    assertTooltip(await inspectTooltip(page), LOW_MARKER);

    await moveAwayFromMarkers(page);
    await waitForTooltipHidden(page);
    const away = await inspectTooltip(page);
    assert.equal(away.hidden, true);
    assert.deepEqual(away.active, []);

    // Clicking pins the tooltip; moving away keeps it visible.
    await hoverMarker(page, 2);
    await page.locator('#wrap-a view-tide-card .vt-marker[data-index="2"] .vt-marker-hit').click();
    await waitForTooltipVisible(page);
    assert.deepEqual((await inspectTooltip(page)).active, [2]);
    await moveAwayFromMarkers(page);
    await page.waitForTimeout(80);
    const pinned = await inspectTooltip(page);
    assert.equal(pinned.hidden, false, 'pinned tooltip stays visible while pointer leaves');
    assert.deepEqual(pinned.active, [2]);

    // Clicking outside hides it.
    await page.locator('#wrap-a view-tide-card .vt-title').click();
    await waitForTooltipHidden(page);
    assert.deepEqual((await inspectTooltip(page)).active, []);
  } finally {
    await session.close();
  }
});

test('touch taps pin, switch and dismiss the tooltip on a mobile viewport', async () => {
  const session = await openPage({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    stageWidth: 390,
  });
  const { page } = session;
  try {
    await mountCard(page);
    await waitForChart(page, 'a', 7);
    assertNoOverflow(await overflowState(page), 'touch mobile');

    // A tap pins the tooltip; no hover state is required on touch screens.
    await page.locator('#wrap-a view-tide-card .vt-marker[data-index="1"] .vt-marker-hit').tap();
    await waitForTooltipVisible(page);
    assertTooltip(await inspectTooltip(page), HIGH_MARKER);
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'tooltip-tap-mobile.png'),
    });

    await page.locator('#wrap-a view-tide-card .vt-marker[data-index="0"] .vt-marker-hit').tap();
    await page.waitForFunction(
      () =>
        document.querySelector('#wrap-a view-tide-card')?.shadowRoot?.querySelector('.vt-tooltip-type')
          ?.textContent === 'LOW TIDE'
    );
    assertTooltip(await inspectTooltip(page), LOW_MARKER);

    // Tapping the same marker again dismisses it.
    await page.locator('#wrap-a view-tide-card .vt-marker[data-index="0"] .vt-marker-hit').tap();
    await waitForTooltipHidden(page);
    assert.deepEqual((await inspectTooltip(page)).active, []);

    // Another marker pins again; tapping the title dismisses it.
    await page.locator('#wrap-a view-tide-card .vt-marker[data-index="2"] .vt-marker-hit').tap();
    await waitForTooltipVisible(page);
    assert.deepEqual((await inspectTooltip(page)).active, [2]);
    await page.locator('#wrap-a view-tide-card .vt-title').tap();
    await waitForTooltipHidden(page);
    assert.deepEqual((await inspectTooltip(page)).active, []);
  } finally {
    await session.close();
  }
});

test('keyboard focus, Enter/Space, arrow/Home/End navigation and Escape operate the chart', async () => {
  const session = await openPage({ stageWidth: 754 });
  const { page } = session;
  const focusedMarker = () =>
    page.evaluate(() => {
      const root = document.querySelector('#wrap-a view-tide-card')?.shadowRoot;
      const active = root?.activeElement;
      return active?.classList?.contains('vt-marker') ? Number(active.getAttribute('data-index')) : null;
    });
  try {
    await mountCard(page);
    await waitForChart(page, 'a', 7);

    await page.locator('#wrap-a view-tide-card .vt-marker[data-index="0"]').focus();
    await waitForTooltipVisible(page);
    assert.equal(await focusedMarker(), 0);
    assert.equal((await inspectTooltip(page)).type, 'LOW TIDE');

    await page.keyboard.press('Enter');
    await waitForTooltipVisible(page);
    assertTooltip(await inspectTooltip(page), LOW_MARKER);

    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(
      () =>
        document.querySelector('#wrap-a view-tide-card')?.shadowRoot?.querySelector('.vt-tooltip')
          ?.getAttribute('aria-label')?.startsWith('HIGH TIDE. Time: 11:32 AM')
    );
    assert.equal(await focusedMarker(), 1);
    assertTooltip(await inspectTooltip(page), HIGH_MARKER);

    await page.keyboard.press('End');
    await page.waitForFunction(
      () =>
        document.querySelector('#wrap-a view-tide-card')?.shadowRoot?.querySelector('.vt-tooltip-type')
          ?.textContent === 'LOW TIDE' &&
        document.querySelector('#wrap-a view-tide-card')?.shadowRoot?.activeElement?.getAttribute('data-index') === '6'
    );
    assert.equal(await focusedMarker(), 6);
    const endTip = await inspectTooltip(page);
    assert.equal(endTip.hidden, false);
    assert.deepEqual(endTip.active, [6]);
    assert.ok(endTip.text.replace(/\s+/g, ' ').includes('Time: 6:11 PM'));
    assert.ok(endTip.text.replace(/\s+/g, ' ').includes('Height: -1.29 m'));

    await page.keyboard.press('Home');
    await page.waitForFunction(
      () =>
        document.querySelector('#wrap-a view-tide-card')?.shadowRoot?.activeElement?.getAttribute('data-index') === '0'
    );
    assert.equal((await inspectTooltip(page)).type, 'LOW TIDE');

    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(
      () =>
        document.querySelector('#wrap-a view-tide-card')?.shadowRoot?.activeElement?.getAttribute('data-index') === '1'
    );
    assertTooltip(await inspectTooltip(page), HIGH_MARKER);

    await page.keyboard.press('Escape');
    await waitForTooltipHidden(page);
    assert.equal(await focusedMarker(), 1, 'focus remains on the marker after Escape');

    await page.keyboard.press('Enter');
    await waitForTooltipVisible(page);
    assertTooltip(await inspectTooltip(page), HIGH_MARKER);
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'tooltip-keyboard.png'),
    });

    await page.keyboard.press(' ');
    await waitForTooltipHidden(page);
    assert.deepEqual((await inspectTooltip(page)).active, []);

    // Boundary navigation clamps at the first and last markers.
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await focusedMarker(), 0);
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowRight');
    assert.equal(await focusedMarker(), 6);
  } finally {
    await session.close();
  }
});

test('chart resizes with its host width while keeping geometry and overflow intact', async () => {
  const session = await openPage({ stageWidth: 754 });
  const { page } = session;
  try {
    await mountCard(page);
    await waitForChart(page, 'a', 7);

    const measureAt = async (stageWidth) => {
      await page.evaluate((width) => window.__vtHarness.setStageWidth(width), stageWidth);
      const expectedViewWidth = stageWidth - 58; // stage padding + card border/padding
      await page.waitForFunction(
        (expected) => {
          const card = document.querySelector('#wrap-a view-tide-card');
          const root = card?.shadowRoot;
          const svg = root?.querySelector('.vt-chart-svg');
          const mount = root?.querySelector('.vt-chart-mount');
          return (
            card?.getBoundingClientRect().width === expected + 34 &&
            Boolean(mount) &&
            mount.clientWidth === expected &&
            svg?.getAttribute('viewBox') === `0 0 ${expected} 164`
          );
        },
        expectedViewWidth,
        { timeout: 5000 }
      );
      return inspectCard(page);
    };

    const wide = await measureAt(754);
    assert.equal(wide.mountWidth, 696);
    assert.equal(wide.svg.viewBox, '0 0 696 164');
    assert.equal(wide.svg.heightAttr, '164');
    assert.ok(Math.abs(wide.svg.rect.width - wide.mountWidth) < 0.6);
    assert.ok(Math.abs(wide.svg.rect.height - 164) < 0.6);
    assert.equal(wide.markers.length, 7);

    const medium = await measureAt(500);
    assert.equal(medium.mountWidth, 442);
    assert.equal(medium.svg.viewBox, '0 0 442 164');
    assert.equal(medium.markers.length, 7);
    assert.ok(medium.plot.left > medium.svg.rect.left && medium.plot.right <= medium.svg.rect.right + 0.5);

    const narrow = await measureAt(320);
    assert.equal(narrow.mountWidth, 262);
    assert.equal(narrow.svg.viewBox, '0 0 262 164');
    assert.equal(narrow.markers.length, 7);
    assert.ok(narrow.plot.left > narrow.svg.rect.left && narrow.plot.right <= narrow.svg.rect.right + 0.5);
    assert.ok(narrow.timeLabels.length >= 6, 'some time labels are dropped rather than overlapping');
    for (const label of narrow.timeLabels) {
      // Every visible time label stays within the SVG and below the plot.
      assert.ok(label.rect.left >= narrow.svg.rect.left - 0.75);
      assert.ok(label.rect.right <= narrow.svg.rect.right + 0.75);
      assert.ok(label.rect.top >= narrow.plot.bottom);
      assert.ok(label.rect.bottom <= narrow.svg.rect.bottom + 0.75);
    }
    // Labels on the same staggered row never overlap horizontally. Labels on
    // adjacent rows are allowed to sit close vertically; their baselines are
    // 11.5 px apart for 9.2 px text, so the glyphs do not collide.
    for (let i = 0; i < narrow.timeLabels.length; i += 1) {
      for (let j = i + 1; j < narrow.timeLabels.length; j += 1) {
        const a = narrow.timeLabels[i].rect;
        const b = narrow.timeLabels[j].rect;
        const sameRow = Math.abs(a.top - b.top) < 1 && Math.abs(a.bottom - b.bottom) < 1;
        if (!sameRow) continue;
        const horizontalOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        assert.ok(
          horizontalOverlap <= 0.75,
          `time labels "${narrow.timeLabels[i].text}" and "${narrow.timeLabels[j].text}" overlap on the same row`
        );
      }
    }
    const span = (info) =>
      (info.markers[6].dot.left + info.markers[6].dot.right) / 2 -
      (info.markers[0].dot.left + info.markers[0].dot.right) / 2;
    assert.ok(span(wide) > span(medium) && span(medium) > span(narrow));
    assert.ok(narrow.cardOverflowX <= 0, 'card content must not overflow horizontally');
    assertNoOverflow(await overflowState(page), 'resized desktop narrow');

    // ResizeObserver reacts when growing again without needing a reload.
    const wideAgain = await measureAt(754);
    assert.equal(wideAgain.svg.viewBox, '0 0 696 164');
    assert.ok(Math.abs(span(wideAgain) - span(wide)) < 0.02);
    assert.equal((await calls(page)).length, 1, 'resizing never refetches');
  } finally {
    await session.close();
  }
});

test('mobile light/dark layouts fit 360 px and 320 px without horizontal overflow', async () => {
  const session = await openPage({
    viewport: { width: 360, height: 800 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    stageWidth: 360,
  });
  const { page } = session;
  try {
    await mountCard(page);
    await waitForChart(page, 'a', 7);
    const light = await inspectCard(page);
    assert.equal(light.mountWidth, 302);
    assert.equal(light.svg.viewBox, '0 0 302 164');
    assert.equal(light.markers.length, 7);
    assert.equal(light.headings.length, 2);
    const expectedKeys = expectedWindowKeys(Date.parse(FIXED_TIME));
    light.headings.forEach((heading, index) => {
      const day = String(Number(expectedKeys[index].slice(8, 10)));
      assert.ok(heading.text.includes(day), `heading ${heading.text} should include day ${day}`);
      assert.equal(heading.text, heading.text.toLocaleUpperCase('en-US'));
      assert.ok(heading.rect.left >= light.svg.rect.left - 0.5 && heading.rect.right <= light.svg.rect.right + 0.5);
    });
    for (const marker of light.markers) {
      assert.ok(marker.dot.left >= light.plot.left - 0.5 && marker.dot.right <= light.plot.right + 0.5);
    }
    assertNoOverflow(await overflowState(page), 'mobile 360 light');
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'mobile-light.png'),
    });

    await page.evaluate(() => {
      window.__vtHarness.setTheme('dark');
      window.__vtHarness.updateHass('a', { themes: { darkMode: true } });
    });
    await page.waitForFunction(
      () => document.querySelector('#wrap-a view-tide-card')?.getAttribute('data-dark') === 'true'
    );
    const dark = await inspectCard(page);
    assert.equal(dark.title.color, 'rgb(238, 242, 250)');
    assert.equal(dark.markers.length, 7);
    assert.equal((await calls(page)).length, 1);
    assertNoOverflow(await overflowState(page), 'mobile 360 dark');
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'mobile-dark.png'),
    });

    await page.setViewportSize({ width: 320, height: 700 });
    await page.evaluate(() => window.__vtHarness.setStageWidth(320));
    await page.waitForFunction(() => {
      const root = document.querySelector('#wrap-a view-tide-card')?.shadowRoot;
      return root?.querySelector('.vt-chart-svg')?.getAttribute('viewBox') === '0 0 262 164';
    });
    const narrow = await inspectCard(page);
    assert.equal(narrow.markers.length, 7);
    assert.ok(narrow.cardOverflowX <= 0);
    assertNoOverflow(await overflowState(page), 'mobile 320 dark');
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'mobile-320-dark.png'),
    });
  } finally {
    await session.close();
  }
});

test('optional chart height, height labels, hidden times and datum are applied', async () => {
  const session = await openPage({ stageWidth: 754 });
  const { page } = session;
  try {
    await mountCard(page, 'a', {
      chart_height: 240,
      show_heights: true,
      show_times: false,
      datum: 'LAT',
    });
    await waitForChart(page, 'a', 7);
    const request = (await calls(page))[0];
    assert.deepEqual(Object.keys(request.query), ['lat', 'lng', 'start', 'end', 'datum']);
    assert.equal(request.query.datum, 'LAT');
    assert.equal(request.url.includes(API_KEY), false);

    const info = await inspectCard(page);
    assert.equal(info.svg.heightAttr, '240');
    assert.equal(info.svg.viewBox, `0 0 ${info.mountWidth} 240`);
    assert.equal(Math.round(info.svg.rect.height), 240);
    assert.equal(info.markers.length, 7);
    assert.equal(info.timeLabels.length, 0);
    assert.ok(info.heightLabels.length > 0 && info.heightLabels.length <= 7);
    for (const label of info.heightLabels) {
      assert.match(label.text, /^-?\d+\.\d{2} m$/);
      assert.ok(label.rect.left >= info.plot.left - 1 && label.rect.right <= info.plot.right + 1, `${label.text} stays horizontally inside the plot`);
      assert.ok(label.rect.top >= info.svg.rect.top - 1 && label.rect.bottom <= info.svg.rect.bottom + 1, `${label.text} stays vertically inside the chart`);
    }
    assert.ok(info.axisLabels.length >= 3 && info.axisLabels.length <= 5);
    for (const label of info.axisLabels) assert.match(label, /^-?[\d.,]+m$/);
    assert.ok(info.plot.height > 150, 'hiding time labels plus a taller chart leaves a generous plot');
    // With times hidden, no time labels can overlap the x-axis legend area.
    const bottomGap = info.svg.rect.bottom - info.plot.bottom;
    assert.ok(bottomGap >= 10 && bottomGap < 30);
    assertNoOverflow(await overflowState(page), 'tall chart');
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'desktop-tall-heights.png'),
    });
  } finally {
    await session.close();
  }
});

test('concurrent mounts with identical config share one in-flight request', async () => {
  const session = await openPage({ stageWidth: 754 });
  const { page } = session;
  try {
    await page.evaluate(() => window.__vtHarness.holdRequests());
    await mountCard(page, 'a');
    await mountCard(page, 'b');
    await waitForCallCount(page, 1);
    assert.equal(await page.evaluate(() => window.__vtHarness.heldCount), 1);
    await waitForStateTitle(page, 'Loading tide forecast…', 'a');
    await waitForStateTitle(page, 'Loading tide forecast…', 'b');
    const loadingA = await inspectCard(page, 'a');
    const loadingB = await inspectCard(page, 'b');
    assert.ok(loadingA.bodyText.includes('Fetching 2 days of high and low tides.'));
    assert.ok(loadingB.bodyText.includes('Fetching 2 days of high and low tides.'));
    assert.equal(loadingA.refreshDisabled, true);
    assert.equal(loadingB.refreshDisabled, true);

    assert.equal(await page.evaluate(() => window.__vtHarness.releaseHeld()), 1);
    await waitForChart(page, 'a', 7);
    await waitForChart(page, 'b', 7);
    await page.waitForTimeout(80);
    assert.equal((await calls(page)).length, 1, 'the second card joins the first request');
    assert.equal((await inspectCard(page, 'a')).title.text, 'Auckland 2 Day Tides');
    assert.equal((await inspectCard(page, 'b')).markers.length, 7);
    await hoverMarker(page, 1, 'b');
    await waitForTooltipVisible(page, 'b');
    assertTooltip(await inspectTooltip(page, 'b'), HIGH_MARKER);
    assert.equal((await inspectTooltip(page, 'a')).hidden, true);
  } finally {
    await session.close();
  }
});

test('multiple cards with different locations and display options stay independent', async () => {
  const session = await openPage({ stageWidth: 900 });
  const { page } = session;
  try {
    await mountCard(page, 'a', { chart_height: 200, show_heights: true });
    await mountCard(
      page,
      'b',
      {},
      {
        config: {
          type: 'custom:view-tide-card',
          name: 'Wellington',
          latitude: -41.2866,
          longitude: 174.7762,
          api_key: API_KEY,
          forecast_days: 5,
          chart_height: 230,
          show_times: false,
        },
      }
    );
    await waitForChart(page, 'a', 7);
    await waitForChart(page, 'b', 12);
    await waitForCallCount(page, 2);

    const requestList = await calls(page);
    const latValues = requestList.map((call) => call.query.lat).sort();
    assert.deepEqual(latValues, ['-36.8485', '-41.2866']);
    assert.deepEqual(requestList.map((call) => call.query.end), [
      '2026-12-29T11:00:00Z',
      '2027-01-01T11:00:00Z',
    ]);
    assert.ok(requestList.every((call) => call.headers.authorization === API_KEY));
    assert.ok(requestList.every((call) => !call.url.includes(API_KEY)));

    const a = await inspectCard(page, 'a');
    const b = await inspectCard(page, 'b');
    assert.equal(a.title.text, 'Auckland 2 Day Tides');
    assert.equal(b.title.text, 'Wellington 5 Day Tides');
    assert.equal(a.svg.heightAttr, '200');
    assert.equal(b.svg.heightAttr, '230');
    assert.equal(Math.round(a.svg.rect.height), 200);
    assert.equal(Math.round(b.svg.rect.height), 230);
    assert.equal(a.timeLabels.length, 7);
    assert.ok(a.heightLabels.length > 0);
    assert.equal(b.timeLabels.length, 0);
    assert.equal(b.heightLabels.length, 0);
    assert.equal(a.markers.length, 7);
    assert.equal(b.markers.length, 12);
    assert.ok(b.card.top > a.card.bottom, 'cards stack vertically');
    assertNoOverflow(await overflowState(page), 'multiple cards');

    await hoverMarker(page, 1, 'b');
    await waitForTooltipVisible(page, 'b');
    assertTooltip(await inspectTooltip(page, 'b'), HIGH_MARKER);
    assert.equal((await inspectTooltip(page, 'a')).hidden, true);
    await page.locator('#stage').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'multiple-cards.png'),
    });

    await page.evaluate(() => window.__vtHarness.unmountCard('a'));
    await waitForChart(page, 'b', 12);
    assert.equal((await inspectCard(page, 'b')).markers.length, 12);
    assert.equal((await calls(page)).length, 2);
  } finally {
    await session.close();
  }
});

test('initial failures show safe error panels and Try again recovers', async () => {
  const session = await openPage({ stageWidth: 754 });
  const { page } = session;
  const rawMarkers = [
    'RAW_SECRET_MARKER_401',
    'RAW_SECRET_MARKER_402',
    'RAW_SECRET_MARKER_429',
    'RAW_SECRET_MARKER_503',
    'RAW_SECRET_MARKER_400',
    'RAW_SECRET_MARKER_HTML',
  ];
  const steps = [
    {
      status: 401,
      body: { message: `invalid key ${API_KEY} <script>RAW_SECRET_MARKER_401</script>` },
      title: 'Stormglass API key rejected',
      expect: /Update api_key in the card configuration/,
    },
    {
      status: 402,
      body: { message: 'RAW_SECRET_MARKER_402' },
      title: 'Daily API quota reached',
      expect: /resets at 00:00 UTC/,
    },
    {
      status: 429,
      headers: { 'retry-after': '90' },
      body: 'RAW_SECRET_MARKER_429',
      title: 'Too many requests',
      expect: /slow down/,
    },
    {
      status: 503,
      body: 'RAW_SECRET_MARKER_503 <html>upstream exploded</html>',
      title: 'Stormglass is temporarily unavailable',
      expect: /server error/,
    },
    {
      status: 400,
      body: 'RAW_SECRET_MARKER_400',
      title: 'Forecast request rejected',
      expect: /Check latitude, longitude, datum, and time zone/,
    },
    {
      body: { data: [] },
      title: 'No tide events returned',
      expect: /no high or low tides for this 2-day period/,
    },
    {
      body: `<html>not json RAW_SECRET_MARKER_HTML</html>`,
      title: 'Unexpected tide data',
      expect: /tide data that the card could not read/,
    },
    {
      // Valid JSON events, but none inside the requested local 2-day window.
      body: {
        data: [
          { time: '2026-12-27T03:49:00Z', height: -1.44, type: 'low' },
          { time: '2026-12-27T10:05:00Z', height: 1.32, type: 'high' },
        ],
      },
      title: 'No tide events returned',
      expect: /no high or low tides/,
    },
    {
      // Non-empty data where every record is malformed.
      body: {
        data: [
          { time: 'not-a-time', height: 1.2, type: 'high' },
          { time: '2026-12-28T04:00:00Z', height: 'NaN', type: 'low' },
        ],
      },
      title: 'Unexpected tide data',
      expect: /tide data that the card could not read/,
    },
  ];

  const respond = async (step) => {
    await page.evaluate(
      (payload) =>
        window.__vtHarness.respondWith({
          status: payload.status ?? 200,
          body: payload.body,
          headers: payload.headers ?? {},
        }),
      step
    );
  };
  const expectErrorPanel = async (step, callNumber) => {
    await waitForStateTitle(page, step.title);
    await waitForCallCount(page, callNumber);
    const info = await inspectCard(page);
    assert.equal(info.stateTitle, step.title);
    assert.match(info.bodyText, step.expect);
    assert.ok(info.bodyText.includes('Try again'));
    assert.ok(info.bodyText.includes('Next automatic attempt at'), 'error panel shows the next attempt time');
    assert.equal(info.alert, null, 'no stale-data banner without a previous forecast');
    assert.equal(await page.locator('#wrap-a view-tide-card .vt-chart-svg').count(), 0);
    assert.equal(await page.locator('#wrap-a view-tide-card .vt-state--error').getAttribute('role'), 'alert');
    assert.equal(info.shadowHtml.includes(API_KEY), false, 'error UI must never contain the API key');
    for (const marker of rawMarkers) {
      assert.equal(info.shadowHtml.includes(marker), false, `error UI must not echo ${marker}`);
    }
    assert.equal(info.shadowHtml.includes('upstream exploded'), false);
  };

  try {
    await respond(steps[0]);
    await mountCard(page);
    let callNumber = 1;
    await expectErrorPanel(steps[0], callNumber);
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'error-state.png'),
    });

    for (const step of steps.slice(1)) {
      await respond(step);
      await page.locator('#wrap-a view-tide-card .vt-btn').click();
      callNumber += 1;
      await expectErrorPanel(step, callNumber);
    }

    await page.evaluate(() => window.__vtHarness.respondFixture());
    await page.locator('#wrap-a view-tide-card .vt-btn').click();
    callNumber += 1;
    await waitForChart(page, 'a', 7);
    await waitForCallCount(page, callNumber);
    const recovered = await inspectCard(page);
    assert.equal(recovered.stateTitle, null);
    assert.equal(recovered.alert, null);
    assert.equal(recovered.markers.length, 7);
    assert.equal(recovered.markers[0].ariaLabel.endsWith('height -1.56 m'), true);
    assert.equal(await page.locator('#wrap-a view-tide-card .vt-state').count(), 0);
  } finally {
    await session.close();
  }
});

test('a failed refresh keeps the stale chart, warns without secrets, and Retry recovers', async () => {
  const session = await openPage({ stageWidth: 754 });
  const { page } = session;
  const alertTitle = (title) =>
    page.waitForFunction(
      (expected) => {
        const root = document.querySelector('#wrap-a view-tide-card')?.shadowRoot;
        return root?.querySelector('.vt-alert-title')?.textContent === expected;
      },
      title
    );
  try {
    await mountCard(page);
    await waitForChart(page, 'a', 7);
    await waitForCallCount(page, 1);

    // Server error on an explicit refresh.
    await page.evaluate(() =>
      window.__vtHarness.respondWith({
        status: 503,
        body: 'upstream error body RAW_STALE_MARKER',
      })
    );
    await page.locator('#wrap-a view-tide-card .vt-refresh').click();
    await alertTitle('Stormglass is temporarily unavailable');
    await waitForCallCount(page, 2);
    let stale = await inspectCard(page);
    assert.ok(stale.alert.includes('Stormglass is temporarily unavailable'));
    assert.ok(stale.alert.includes('Showing saved forecast from MON 28 DEC, 12:00 PM.'));
    assert.ok(stale.alert.includes('The tide service returned a server error.'));
    assert.ok(stale.alert.includes('Next automatic attempt at'));
    assert.equal(stale.alert.includes(API_KEY), false);
    assert.equal(stale.alert.includes('RAW_STALE_MARKER'), false);
    assert.equal(stale.shadowHtml.includes(API_KEY), false);
    assert.equal(stale.shadowHtml.includes('RAW_STALE_MARKER'), false);
    assert.equal(stale.markers.length, 7, 'the previous chart stays visible');
    assert.equal(stale.stateTitle, null, 'no full-screen error replaces the chart');
    assert.equal(stale.refreshDisabled, false);
    assert.equal(await page.locator('#wrap-a view-tide-card .vt-alert').getAttribute('role'), 'alert');
    await page.locator('#wrap-a view-tide-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'stale-alert.png'),
    });

    // Tooltips keep working on the retained forecast.
    await hoverMarker(page, 1);
    await waitForTooltipVisible(page);
    assertTooltip(await inspectTooltip(page), HIGH_MARKER);
    await moveAwayFromMarkers(page);
    await waitForTooltipHidden(page);

    // Retry forces a fresh request and clears the warning.
    await page.evaluate(() => window.__vtHarness.respondFixture());
    await page.locator('#wrap-a view-tide-card .vt-link-btn').click();
    await page.waitForFunction(() => {
      const root = document.querySelector('#wrap-a view-tide-card')?.shadowRoot;
      return (
        !root?.querySelector('.vt-alert') &&
        root?.querySelectorAll('.vt-marker').length === 7 &&
        root.querySelector('.vt-refresh')?.disabled === false
      );
    });
    await waitForCallCount(page, 3);
    const recovered = await inspectCard(page);
    assert.equal(recovered.alert, null);
    assert.equal(recovered.markers.length, 7);

    // Network failure while a manual refresh is in flight: the chart stays up
    // during the request, then the stale warning appears.
    await page.evaluate(() => window.__vtHarness.holdRequests());
    await page.locator('#wrap-a view-tide-card .vt-refresh').click();
    await waitForCallCount(page, 4);
    await page.waitForFunction(() => window.__vtHarness.heldCount === 1);
    const pending = await inspectCard(page);
    assert.equal(pending.markers.length, 7, 'chart remains visible while refreshing');
    assert.equal(pending.refreshDisabled, true, 'refresh button is disabled while in flight');
    assert.equal(pending.alert, null);

    await page.evaluate(() => window.__vtHarness.rejectHeld('offline RAW_NETWORK_MARKER'));
    await alertTitle('Cannot reach Stormglass');
    stale = await inspectCard(page);
    assert.ok(stale.alert.includes('Cannot reach Stormglass'));
    assert.ok(stale.alert.includes('Showing saved forecast from'));
    assert.ok(stale.alert.includes('Check the internet connection or proxy_url.'));
    assert.equal(stale.shadowHtml.includes('RAW_NETWORK_MARKER'), false);
    assert.equal(stale.shadowHtml.includes(API_KEY), false);
    assert.equal(stale.markers.length, 7);
    assert.equal(stale.refreshDisabled, false);

    await page.locator('#wrap-a view-tide-card .vt-link-btn').click();
    await page.waitForFunction(() => {
      const root = document.querySelector('#wrap-a view-tide-card')?.shadowRoot;
      return !root?.querySelector('.vt-alert') && root?.querySelectorAll('.vt-marker').length === 7;
    });
    await waitForCallCount(page, 5);
    assert.equal((await inspectCard(page)).alert, null);
  } finally {
    await session.close();
  }
});

test('automatic refresh fires after the configured interval and redraws new data', async () => {
  const session = await openPage({ stageWidth: 754 });
  const { page } = session;
  try {
    await mountCard(page, 'a', { refresh_interval: 30 });
    await waitForChart(page, 'a', 7);
    await waitForCallCount(page, 1);
    const before = await inspectCard(page);
    assert.ok(before.markers[0].ariaLabel.endsWith('height -1.56 m'));

    const updated = patchedFixture({ 2: { height: -1.23 } });
    await page.evaluate((payload) => window.__vtHarness.respondWith({ body: payload }), updated);
    await page.clock.fastForward(30 * 60 * 1000 + 1000);
    await waitForCallCount(page, 2);
    await page.waitForFunction(() => {
      const root = document.querySelector('#wrap-a view-tide-card')?.shadowRoot;
      return root
        ?.querySelector('.vt-marker[data-index="0"]')
        ?.getAttribute('aria-label')
        ?.endsWith('height -1.23 m');
    });
    const after = await inspectCard(page);
    assert.ok(after.markers[0].ariaLabel.endsWith('height -1.23 m'));
    assert.equal(after.markers.length, 7);
    assert.equal(after.alert, null);
    assert.equal((await calls(page))[1].query.start, '2026-12-27T11:00:00Z');
    assert.equal((await calls(page))[1].query.end, '2026-12-29T11:00:00Z');
  } finally {
    await session.close();
  }
});

test('local midnight rollover advances the two-day forecast window and redraws', async () => {
  const session = await openPage({ stageWidth: 754, time: BEFORE_MIDNIGHT });
  const { page } = session;
  try {
    await mountCard(page);
    await waitForChart(page, 'a', 6); // local 27-28 Dec 2026 window
    await waitForCallCount(page, 1);
    const first = (await calls(page))[0];
    assert.equal(first.query.start, '2026-12-26T11:00:00Z');
    assert.equal(first.query.end, '2026-12-28T11:00:00Z');
    const before = await inspectCard(page);
    assert.deepEqual(
      before.headings.map((heading) => heading.text),
      ['SUN 27 DEC', 'MON 28 DEC']
    );
    assert.equal(before.markers.length, 6);

    // Cross local midnight (11:00:00Z) plus the 1.5 s grace period.
    await page.clock.fastForward(123_000);
    await waitForCallCount(page, 2);
    await page.waitForFunction(() => {
      const root = document.querySelector('#wrap-a view-tide-card')?.shadowRoot;
      return root?.querySelectorAll('.vt-marker').length === 7;
    });
    const second = (await calls(page))[1];
    assert.equal(second.query.start, '2026-12-27T11:00:00Z');
    assert.equal(second.query.end, '2026-12-29T11:00:00Z');
    const after = await inspectCard(page);
    assert.deepEqual(
      after.headings.map((heading) => heading.text),
      ['MON 28 DEC', 'TUE 29 DEC']
    );
    assert.equal(after.timeLabels[0].text, '5:21am');
    assert.equal(after.markers.length, 7);
    assert.equal(after.alert, null);
  } finally {
    await session.close();
  }
});

async function readEditor(page, id = 'ed') {
  return page.evaluate((editorId) => {
    const host = document.querySelector(`#editor-${editorId} view-tide-editor`);
    const root = host?.shadowRoot;
    const fields = {};
    root?.querySelectorAll('input[name], select[name]').forEach((el) => {
      fields[el.name] = {
        value: el.value,
        type: el.type,
        checked: el.checked,
        placeholder: el.getAttribute('placeholder'),
        ariaInvalid: el.getAttribute('aria-invalid'),
        options: el.tagName === 'SELECT' ? [...el.options].map((option) => option.value) : undefined,
      };
    });
    const errors = {};
    root?.querySelectorAll('[data-error-for]').forEach((el) => {
      const text = el.textContent.trim();
      if (text) errors[el.dataset.errorFor] = text;
    });
    const active = root?.activeElement;
    return {
      ready: Boolean(root?.querySelector('form.vt-form')),
      fields,
      errors,
      errorsVisible: [...(root?.querySelectorAll('[data-error-for]') ?? [])]
        .filter((el) => el.textContent.trim() && getComputedStyle(el).display !== 'none')
        .map((el) => el.dataset.errorFor),
      hint: root?.querySelector('[data-role="tz-hint"]')?.textContent ?? null,
      labels: [...(root?.querySelectorAll('.vt-label') ?? [])].map((el) =>
        el.textContent.replace(/\s+/g, ' ').trim()
      ),
      intro: root?.querySelector('.vt-form-intro')?.textContent?.trim() ?? null,
      activeName: active?.getAttribute?.('name') ?? null,
      selectionStart: typeof active?.selectionStart === 'number' ? active.selectionStart : null,
      probe: root?.querySelector('[name="name"]')?.dataset?.probe ?? null,
      apiKeyToggleText: root?.querySelector('[data-action="toggle-api-key"]')?.textContent?.trim() ?? null,
      apiKeyWarning: root?.querySelector('#vt-api-key-help')?.textContent?.trim() ?? null,
      proxyHelp: root?.querySelector('#vt-proxy-help')?.textContent?.trim() ?? null,
    };
  }, id);
}

async function editorEvents(page) {
  return page.evaluate(() => window.__vtHarness.editorEvents.map((config) => ({ ...config })));
}

async function waitForEditorEventCount(page, expected, id = 'ed') {
  await page.waitForFunction(
    ([count]) => window.__vtHarness.editorEvents.length === count,
    [expected]
  );
}

async function waitForEditorError(page, field, expectedText, id = 'ed') {
  await page.waitForFunction(
    ([editorId, name, text]) => {
      const root = document.querySelector(`#editor-${editorId} view-tide-editor`)?.shadowRoot;
      const node = root?.querySelector(`[data-error-for="${name}"]`);
      const input = root?.querySelector(`[name="${name}"]`);
      return node?.textContent.trim() === text && input?.getAttribute('aria-invalid') === 'true';
    },
    [id, field, expectedText]
  );
}

test('visual editor validates fields, emits only valid config and preserves unknown keys', async () => {
  const session = await openPage({
    viewport: { width: 1024, height: 1400 },
    stageWidth: 760,
  });
  const { page } = session;
  const ed = (selector) => page.locator(`#editor-ed view-tide-editor ${selector}`);
  const initialConfig = baseConfig({
    refresh_interval: 30,
    chart_height: 164,
    show_heights: false,
    show_times: true,
    future_option: { enabled: true, nested: ['keep'] },
    custom_keep: 'preserve-me',
  });
  try {
    await page.evaluate((config) => window.__vtHarness.mountEditor('ed', config), initialConfig);
    await page.waitForFunction(() =>
      Boolean(document.querySelector('#editor-ed view-tide-editor')?.shadowRoot?.querySelector('form.vt-form'))
    );
    // Simulate HA echoing each emitted config back into setConfig.
    await page.evaluate(() => {
      const editor = window.__vtHarness.getEditor('ed');
      window.__vtEditorEventHook = (config) => editor.setConfig(config);
    });

    let edState = await readEditor(page);
    assert.equal(edState.ready, true);
    assert.ok(edState.intro.includes('Stormglass tide forecast'));
    for (const label of [
      'Name',
      'Latitude',
      'Longitude',
      'API key',
      'Proxy URL',
      'Time zone override',
      'Refresh interval (minutes)',
      'Days to display',
      'View',
      'Chart height (px)',
      'Tide datum',
    ]) {
      assert.ok(edState.labels.some((text) => text.includes(label)), `label ${label} should exist`);
    }
    assert.equal(edState.fields.name.value, 'Auckland');
    assert.equal(edState.fields.latitude.value, '-36.8485');
    assert.equal(edState.fields.longitude.value, '174.7635');
    assert.equal(edState.fields.api_key.value, API_KEY);
    assert.equal(edState.fields.api_key.type, 'password');
    assert.equal(edState.fields.proxy_url.value, '');
    assert.equal(edState.fields.timezone.value, '');
    assert.equal(edState.fields.timezone.placeholder, 'Auto (Pacific/Auckland)');
    assert.equal(edState.fields.refresh_interval.value, '30');
    assert.equal(edState.fields.forecast_days.value, '2');
    assert.deepEqual(edState.fields.forecast_days.options, ['1', '2', '3', '4', '5', '6', '7']);
    assert.equal(edState.fields.view.value, 'graphical');
    assert.deepEqual(edState.fields.view.options, ['graphical', 'text']);
    assert.equal(edState.fields.chart_height.value, '164');
    assert.equal(edState.fields.datum.value, 'MSL');
    assert.deepEqual(edState.fields.datum.options, ['MSL', 'LAT', 'MLLW', 'MLW', 'MHW', 'MHHW', 'HAT']);
    assert.equal(edState.fields.show_heights.checked, false);
    assert.equal(edState.fields.show_times.checked, true);
    assert.equal(edState.fields.show_timetable.checked, false);
    assert.equal(edState.hint, 'Auto-detected time zone: Pacific/Auckland. Leave blank to use automatic detection.');
    assert.deepEqual(edState.errors, {});
    assert.deepEqual(edState.errorsVisible, []);
    assert.ok(edState.apiKeyWarning.includes('sent from every browser'));
    assert.ok(edState.proxyHelp.includes('no API key is sent from the browser'));
    assert.equal((await editorEvents(page)).length, 0, 'valid initial config does not emit');

    // API key visibility toggle.
    await ed('[data-action="toggle-api-key"]').click();
    edState = await readEditor(page);
    assert.equal(edState.fields.api_key.type, 'text');
    assert.equal(edState.apiKeyToggleText, 'Hide');
    await ed('[data-action="toggle-api-key"]').click();
    edState = await readEditor(page);
    assert.equal(edState.fields.api_key.type, 'password');
    assert.equal(edState.apiKeyToggleText, 'Show');
    assert.equal((await editorEvents(page)).length, 0);

    // Typing emits valid config; echo-backs do not rebuild the form or lose focus.
    await page.evaluate(() => {
      document
        .querySelector('#editor-ed view-tide-editor')
        .shadowRoot.querySelector('[name="name"]')
        .dataset.probe = 'keep';
    });
    await ed('[name="name"]').fill('Tauranga');
    await waitForEditorEventCount(page, 1);
    await ed('[name="name"]').pressSequentially(' North');
    await page.waitForFunction(
      () => window.__vtHarness.editorEvents.at(-1)?.name === 'Tauranga North'
    );
    await page.waitForTimeout(60);
    edState = await readEditor(page);
    assert.equal(edState.fields.name.value, 'Tauranga North');
    assert.equal(edState.fields.name.ariaInvalid, null);
    assert.equal(edState.activeName, 'name', 'focus stays in the name input while typing');
    assert.equal(edState.selectionStart, 'Tauranga North'.length);
    assert.equal(edState.probe, 'keep', 'echo-backs must not rebuild the form');
    let events = await editorEvents(page);
    assert.ok(events.length >= 2);
    const stableCount = events.length;
    let last = events[events.length - 1];
    assert.equal(last.type, 'custom:view-tide-card');
    assert.equal(last.name, 'Tauranga North');
    assert.equal(last.latitude, -36.8485);
    assert.equal(last.longitude, 174.7635);
    assert.equal(last.api_key, API_KEY);
    assert.equal(last.refresh_interval, 30);
    assert.equal(last.forecast_days, 2);
    assert.equal(last.view, 'graphical');
    assert.equal(last.chart_height, 164);
    assert.equal(last.show_heights, false);
    assert.equal(last.show_times, true);
    assert.equal(last.show_timetable, false);
    assert.equal(last.datum, 'MSL');
    assert.equal('timezone' in last, false);
    assert.equal('proxy_url' in last, false);
    assert.deepEqual(last.future_option, { enabled: true, nested: ['keep'] });
    assert.equal(last.custom_keep, 'preserve-me');
    await page.waitForTimeout(60);
    assert.equal((await editorEvents(page)).length, stableCount, 'config echo does not emit again');

    await page.locator('#editor-ed').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'editor-light.png'),
    });
    await page.evaluate(() => window.__vtHarness.setTheme('dark'));
    await page.waitForTimeout(60);
    await page.locator('#editor-ed').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'editor-dark.png'),
    });
    await page.evaluate(() => window.__vtHarness.setTheme('light'));

    // Latitude range validation.
    let expectedEvents = stableCount;
    await ed('[name="latitude"]').fill('999');
    await waitForEditorError(page, 'latitude', 'latitude must be a number between -90 and 90.');
    await page.waitForTimeout(50);
    edState = await readEditor(page);
    assert.deepEqual(edState.errorsVisible, ['latitude']);
    assert.equal(edState.fields.latitude.ariaInvalid, 'true');
    assert.equal((await editorEvents(page)).length, expectedEvents, 'invalid latitude does not emit');
    await ed('[name="latitude"]').fill('-37.0');
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    last = (await editorEvents(page)).at(-1);
    assert.equal(last.latitude, -37);

    // Chart height range validation.
    await ed('[name="chart_height"]').fill('500');
    await waitForEditorError(page, 'chart_height', 'chart_height must be a number between 136 and 420 pixels.');
    await page.waitForTimeout(50);
    assert.equal((await editorEvents(page)).length, expectedEvents);
    await ed('[name="chart_height"]').fill('260');
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    last = (await editorEvents(page)).at(-1);
    assert.equal(last.chart_height, 260);

    // Refresh interval range validation.
    await ed('[name="refresh_interval"]').fill('0');
    await waitForEditorError(page, 'refresh_interval', 'refresh_interval must be a number between 1 and 1440 minutes.');
    await page.waitForTimeout(50);
    assert.equal((await editorEvents(page)).length, expectedEvents);
    await ed('[name="refresh_interval"]').fill('45');
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    last = (await editorEvents(page)).at(-1);
    assert.equal(last.refresh_interval, 45);

    // Forecast day selection emits a whole number from 1 to 7.
    await ed('[name="forecast_days"]').selectOption('1');
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    last = (await editorEvents(page)).at(-1);
    assert.equal(last.forecast_days, 1);
    await ed('[name="forecast_days"]').selectOption('7');
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    last = (await editorEvents(page)).at(-1);
    assert.equal(last.forecast_days, 7);
    await ed('[name="forecast_days"]').selectOption('2');
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    last = (await editorEvents(page)).at(-1);
    assert.equal(last.forecast_days, 2);

    // View selector emits canonical graphical/text values.
    await ed('[name="view"]').selectOption('text');
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    last = (await editorEvents(page)).at(-1);
    assert.equal(last.view, 'text');
    await ed('[name="view"]').selectOption('graphical');
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    last = (await editorEvents(page)).at(-1);
    assert.equal(last.view, 'graphical');

    // Time zone override validation, override hint and clearing back to auto.
    await ed('[name="timezone"]').fill('Not/AZone');
    await waitForEditorError(
      page,
      'timezone',
      'timezone must be a valid IANA time zone, for example Pacific/Auckland.'
    );
    edState = await readEditor(page);
    assert.ok(edState.hint.startsWith('Override in use.'));
    await page.waitForTimeout(50);
    assert.equal((await editorEvents(page)).length, expectedEvents);
    await ed('[name="timezone"]').fill('UTC');
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    last = (await editorEvents(page)).at(-1);
    assert.equal(last.timezone, 'UTC');
    assert.equal(
      (await readEditor(page)).hint,
      'Override in use. Time zone detected for these coordinates: Pacific/Auckland.'
    );
    await ed('[name="timezone"]').fill('');
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    last = (await editorEvents(page)).at(-1);
    assert.equal('timezone' in last, false);
    assert.ok((await readEditor(page)).hint.startsWith('Auto-detected time zone: Pacific/Auckland.'));

    // Toggles and datum select emit typed values.
    await ed('[name="show_heights"]').check();
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    assert.equal((await editorEvents(page)).at(-1).show_heights, true);
    await ed('[name="show_times"]').uncheck();
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    assert.equal((await editorEvents(page)).at(-1).show_times, false);
    await ed('[name="show_timetable"]').check();
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    assert.equal((await editorEvents(page)).at(-1).show_timetable, true);
    await ed('[name="datum"]').selectOption('LAT');
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    assert.equal((await editorEvents(page)).at(-1).datum, 'LAT');

    // Proxy URL must be HTTPS (except loopback) and switches to proxy mode
    // without requiring or transmitting the browser API key.
    await ed('[name="proxy_url"]').fill('http://example.com/proxy');
    await waitForEditorError(
      page,
      'proxy_url',
      'proxy_url must be an https URL without credentials (http is allowed only for localhost).'
    );
    await page.waitForTimeout(50);
    assert.equal((await editorEvents(page)).length, expectedEvents);
    await ed('[name="proxy_url"]').fill('https://tides.example.com/stormglass');
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    last = (await editorEvents(page)).at(-1);
    assert.equal(last.proxy_url, 'https://tides.example.com/stormglass');
    assert.equal(last.api_key, API_KEY);

    await ed('[name="api_key"]').fill('');
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    last = (await editorEvents(page)).at(-1);
    assert.equal('api_key' in last, false);
    assert.equal(last.proxy_url, 'https://tides.example.com/stormglass');
    edState = await readEditor(page);
    assert.deepEqual(edState.errors, {});
    assert.equal(edState.fields.api_key.ariaInvalid, null);

    // Removing the proxy without a key is invalid and stops emissions.
    await ed('[name="proxy_url"]').fill('');
    await waitForEditorError(page, 'api_key', 'api_key is required (unless proxy_url is configured).');
    await page.waitForTimeout(50);
    assert.equal((await editorEvents(page)).length, expectedEvents);
    await ed('[name="api_key"]').fill('replacement-key');
    await waitForEditorEventCount(page, expectedEvents + 1);
    expectedEvents += 1;
    last = (await editorEvents(page)).at(-1);
    assert.equal(last.api_key, 'replacement-key');
    assert.equal('proxy_url' in last, false);
    assert.deepEqual((await readEditor(page)).errors, {});
    assert.deepEqual(last.future_option, { enabled: true, nested: ['keep'] });
    assert.equal(last.custom_keep, 'preserve-me');
  } finally {
    await session.close();
  }
});

test('empty editor configuration shows required-field errors until all required fields are valid', async () => {
  const session = await openPage({
    viewport: { width: 1024, height: 1400 },
    stageWidth: 760,
  });
  const { page } = session;
  const ed = (selector) => page.locator(`#editor-empty view-tide-editor ${selector}`);
  try {
    await page.evaluate(() => window.__vtHarness.mountEditor('empty', {}));
    await page.waitForFunction(() =>
      Boolean(document.querySelector('#editor-empty view-tide-editor')?.shadowRoot?.querySelector('form.vt-form'))
    );
    let state = await readEditor(page, 'empty');
    assert.deepEqual(state.errors, {
      name: 'name is required.',
      latitude: 'latitude is required.',
      longitude: 'longitude is required.',
      api_key: 'api_key is required (unless proxy_url is configured).',
    });
    assert.deepEqual(state.errorsVisible.sort(), ['api_key', 'latitude', 'longitude', 'name']);
    assert.equal(state.fields.name.ariaInvalid, 'true');
    assert.ok(state.hint.includes('Enter a valid latitude and longitude'));
    assert.equal((await editorEvents(page)).length, 0);
    await page.locator('#editor-empty').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'editor-required-errors.png'),
    });

    await ed('[name="name"]').fill('Auckland');
    await page.waitForFunction(
      () =>
        !document
          .querySelector('#editor-empty view-tide-editor')
          ?.shadowRoot?.querySelector('[data-error-for="name"]')
          ?.textContent.trim()
    );
    assert.equal((await editorEvents(page)).length, 0);

    await ed('[name="latitude"]').fill('-36.8485');
    await page.waitForFunction(
      () =>
        !document
          .querySelector('#editor-empty view-tide-editor')
          ?.shadowRoot?.querySelector('[data-error-for="latitude"]')
          ?.textContent.trim()
    );
    assert.equal((await editorEvents(page)).length, 0);

    await ed('[name="longitude"]').fill('174.7635');
    await page.waitForFunction(
      () =>
        !document
          .querySelector('#editor-empty view-tide-editor')
          ?.shadowRoot?.querySelector('[data-error-for="longitude"]')
          ?.textContent.trim()
    );
    assert.equal((await readEditor(page, 'empty')).fields.timezone.placeholder, 'Auto (Pacific/Auckland)');
    assert.equal((await editorEvents(page)).length, 0, 'still missing the API key');

    await ed('[name="api_key"]').fill('editor-key-123');
    await waitForEditorEventCount(page, 1);
    const emitted = (await editorEvents(page))[0];
    assert.deepEqual(emitted, {
      type: 'custom:view-tide-card',
      name: 'Auckland',
      latitude: -36.8485,
      longitude: 174.7635,
      api_key: 'editor-key-123',
      refresh_interval: 720,
      forecast_days: 2,
      view: 'graphical',
      chart_height: 164,
      datum: 'MSL',
      show_heights: false,
      show_times: true,
      show_timetable: false,
    });
    state = await readEditor(page, 'empty');
    assert.deepEqual(state.errors, {});
    assert.deepEqual(state.errorsVisible, []);
    assert.equal(
      state.hint,
      'Auto-detected time zone: Pacific/Auckland. Leave blank to use automatic detection.'
    );
  } finally {
    await session.close();
  }
});

