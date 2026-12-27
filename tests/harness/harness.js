/**
 * Browser harness for View Tide end-to-end tests.
 *
 * Installs a controllable `window.fetch` mock before tests mount cards. The
 * fixture JSON is illustrative Auckland data, see tests/fixtures/.
 */
import FIXTURE from '../fixtures/auckland_stormglass.json' with { type: 'json' };

const state = {
  calls: [],
  mode: 'fixture', // 'fixture' | 'hold' | 'custom'
  customResponder: null,
  held: [],
  editorEvents: [],
  consoleErrors: [],
};

function makeResponse({ status = 200, body, headers = {} } = {}) {
  if (body instanceof Response) {
    return body;
  }
  let payload;
  if (typeof body === 'string') {
    payload = body;
  } else if (body === undefined) {
    payload = '';
  } else {
    payload = JSON.stringify(body);
  }
  return new Response(payload, {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

async function mockFetch(input, init = {}) {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  const headers = {};
  new Headers(init.headers || {}).forEach((value, key) => {
    headers[key] = value;
  });
  const call = {
    index: state.calls.length + 1,
    url,
    method: init.method ?? 'GET',
    headers,
    credentials: init.credentials ?? null,
    cache: init.cache ?? null,
    hasSignal: init.signal instanceof AbortSignal,
    at: Date.now(),
  };
  state.calls.push(call);

  if (state.mode === 'hold') {
    return await new Promise((resolve, reject) => {
      state.held.push({ resolve, reject, call });
    });
  }
  if (state.mode === 'custom' && state.customResponder) {
    return await state.customResponder(call);
  }
  return makeResponse({ body: FIXTURE });
}

window.fetch = mockFetch;

function defaultHass(overrides = {}) {
  return {
    config: { time_zone: 'Pacific/Auckland' },
    locale: { language: 'en-US', time_format: '12' },
    themes: { darkMode: false },
    ...overrides,
  };
}

function mergeHass(previous, patch = {}) {
  return {
    ...previous,
    ...patch,
    config: { ...(previous.config ?? {}), ...(patch.config ?? {}) },
    locale: { ...(previous.locale ?? {}), ...(patch.locale ?? {}) },
    themes: { ...(previous.themes ?? {}), ...(patch.themes ?? {}) },
  };
}

const cards = new Map();
const editors = new Map();

function waitForCardElement(wrap) {
  const existing = wrap.querySelector('view-tide-card');
  if (existing) {
    return existing;
  }
  const card = document.createElement('view-tide-card');
  wrap.append(card);
  return card;
}

const harness = {
  ready: true,
  fixture: FIXTURE,
  defaultHass,
  get calls() {
    return state.calls;
  },
  get editorEvents() {
    return state.editorEvents;
  },
  get heldCount() {
    return state.held.length;
  },

  reset({ clearCalls = true } = {}) {
    if (clearCalls) {
      state.calls.length = 0;
    }
    state.mode = 'fixture';
    state.customResponder = null;
    state.held.length = 0;
    state.editorEvents.length = 0;
  },

  setStageWidth(width) {
    const stage = document.getElementById('stage');
    stage.style.width = typeof width === 'number' ? `${width}px` : width;
  },

  setTheme(theme) {
    const dark = theme === 'dark';
    document.body.classList.toggle('dark', dark);
    document.body.classList.toggle('light', !dark);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  },

  /** Serve the illustrative Auckland payload on every request. */
  respondFixture() {
    state.mode = 'fixture';
    state.customResponder = null;
  },

  /** Serve a JSON payload (or raw string) with an optional HTTP status. */
  respondWith({ status = 200, body = FIXTURE, headers = {} } = {}) {
    state.mode = 'custom';
    state.customResponder = async () =>
      makeResponse({ status, body, headers });
  },

  /** Fail at the network layer (fetch rejects). */
  networkError(message = 'offline') {
    state.mode = 'custom';
    state.customResponder = async () => {
      throw new TypeError(message);
    };
  },

  /** Hold subsequent requests open until releaseHeld/rejectHeld is called. */
  holdRequests() {
    state.mode = 'hold';
  },

  releaseHeld({ status = 200, body = FIXTURE, headers = {} } = {}) {
    state.mode = 'fixture';
    const held = state.held.splice(0);
    for (const entry of held) {
      entry.resolve(makeResponse({ status, body, headers }));
    }
    return held.length;
  },

  rejectHeld(message = 'network failure') {
    state.mode = 'fixture';
    const held = state.held.splice(0);
    for (const entry of held) {
      entry.reject(new TypeError(message));
    }
    return held.length;
  },

  mountCard(id, config, { hass } = {}) {
    const stage = document.getElementById('stage');
    let wrap = document.getElementById(`wrap-${id}`);
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = `wrap-${id}`;
      wrap.className = 'card-wrap';
      stage.append(wrap);
    }
    const card = waitForCardElement(wrap);
    card.setConfig(config);
    const nextHass = hass ? mergeHass(defaultHass(), hass) : defaultHass();
    card.hass = nextHass;
    cards.set(id, { card, wrap, hass: nextHass });
    return true;
  },

  updateHass(id, patch = {}) {
    const entry = cards.get(id);
    if (!entry) throw new Error(`No card mounted with id ${id}`);
    entry.hass = mergeHass(entry.hass, patch);
    entry.card.hass = entry.hass;
    return true;
  },

  unmountCard(id) {
    const entry = cards.get(id);
    if (!entry) return false;
    entry.wrap.remove();
    cards.delete(id);
    return true;
  },

  clearCards() {
    for (const entry of cards.values()) {
      entry.wrap.remove();
    }
    cards.clear();
    const stage = document.getElementById('stage');
    stage.replaceChildren();
  },

  mountEditor(id, config, { hass, onEvent } = {}) {
    const stage = document.getElementById('stage');
    let wrap = document.getElementById(`editor-${id}`);
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = `editor-${id}`;
      wrap.className = 'editor-wrap';
      stage.append(wrap);
    }
    wrap.replaceChildren();
    const editor = document.createElement('view-tide-editor');
    editor.addEventListener('config-changed', (event) => {
      const detail = event.detail;
      state.editorEvents.push(detail?.config);
      if (typeof window.__vtEditorEventHook === 'function') {
        window.__vtEditorEventHook(detail?.config);
      }
    });
    editor.setConfig(config);
    editor.hass = hass ? mergeHass(defaultHass(), hass) : defaultHass();
    wrap.append(editor);
    editors.set(id, { editor, wrap });
    return true;
  },

  getEditor(id) {
    return editors.get(id)?.editor ?? null;
  },

  resetEditorEvents() {
    state.editorEvents.length = 0;
  },

  async scrollTo(id) {
    const wrap =
      document.getElementById(`wrap-${id}`) ??
      document.getElementById(`editor-${id}`);
    wrap?.scrollIntoView({ block: 'start' });
    return true;
  },
};

window.__vtHarness = harness;
