# Tide Viewer

A native Home Assistant custom Lovelace card that shows a configurable multi-day Stormglass tide forecast (two days by default). It can render a responsive SVG chart with high and low tide markers, real elapsed-time spacing and hover/tap/keyboard tooltips, or a compact text summary of the next high and low tides. It includes a visual configuration editor and light/dark Home Assistant theming.

The card is a dependency-light TypeScript custom element built into a single IIFE bundle (`dist/view-tide-card.js`) with no runtime CDN or framework requirement.

![Tide Viewer](/tide-viewer.png)

## Features

- **Configurable local calendar days** — choose 1 to 7 days starting today (default 2), with each local midnight converted to UTC correctly across DST changes.
- **Graphical or text view** — choose the responsive SVG chart (default) or a text summary of the next upcoming high and low tides with local date, time and height. Both views share timezone/locale formatting, refresh cadence, stale-data warnings and error handling.
- **Optional tides timetable** — enable `show_timetable` to add a daily Date / High / Low table listing every tide record returned by the endpoint, independent of the chart's `forecast_days` setting. Today's row and the nearest tide event to the current time are highlighted.
- **Real time axis** — events are positioned by timestamp, not evenly spaced; the chart resizes with the card and degrades labels gracefully on narrow screens.
- **Smooth tide curve** — cubic Bézier path with zero-slope tangents at every high and low, subtle area fill, thin gridlines and uppercase day headings.
- **Distinct markers and tooltips** — solid dot for high tide, ringed dot for low tide, guide line to the plot floor. Hover, tap or keyboard focus shows the tide type, time and height.
- **Accessible interaction** — markers are focusable with `Enter`/`Space` to pin, arrow keys plus `Home`/`End` to move, and `Escape` to dismiss. A screen-reader event list mirrors the chart.
- **Resilient fetching** — concurrent identical cards share one request, cached forecasts are reused for the configured refresh interval (default 12 hours) so re-displaying or remounting the card does not trigger a new request, overlapping requests are prevented, and the last successful forecast stays visible with a warning when a refresh fails.
- **Visual editor** — card-picker registration, inline validation, API-key show/hide and an automatic time-zone hint. Unknown configuration keys are preserved.
- **Optional server-side proxy** — keep the Stormglass key off the browser with a small backend contract and included reference proxy.

## Requirements

- Home Assistant 2024.6.0 or newer (as declared in `hacs.json`).
- A [Stormglass](https://stormglass.io/) API key for direct mode, **or** a compatible backend proxy.
- Coordinates for the location to forecast.

## Setup guide: Stormglass account to Home Assistant

Follow these steps to go from a new Stormglass account to a working View Tide card (badge) on a Home Assistant dashboard.

### 1. Create a Stormglass account and get an API key

1. Open [stormglass.io](https://stormglass.io/) and choose **Sign up** / **Get API key**.
2. Create an account, verify your email address if prompted, and sign in to the [Stormglass dashboard](https://dashboard.stormglass.io/).
3. Find the **API key** (or **API Keys**) section in the dashboard and copy your key. Keep it somewhere private — treat it like a password. Do not commit it to Git or paste it into public screenshots.
4. Check your Stormglass plan's daily request quota. The free plan has a limited daily quota that resets at `00:00 UTC`. View Tide makes a single request per refresh and reuses its cached forecast for `refresh_interval` (720 minutes / 12 hours by default), so normal use is about two requests per day per unique card configuration.

You need this key for direct mode. If you want to avoid putting the key in the browser (recommended for shared dashboards), you can configure the included [proxy](#proxy-mode-recommended-for-shared-dashboards) later and omit `api_key` from the card.

### 2. Put the View Tide file on Home Assistant

Home Assistant serves files from `/config/www/` at the `/local/` URL. The card bundle must be named `view-tide-card.js` and reachable at `/config/www/community/view-tide-card/view-tide-card.js` on the Home Assistant host.

#### Option A — Install with HACS (recommended)

This repository is a HACS dashboard plugin, but it is not in the default HACS catalog.

1. Open **HACS → Frontend** (or **HACS → Plugins** in older HACS versions).
2. Open the three-dot menu and choose **Custom repositories**.
3. Enter this repository's GitHub URL, select **Dashboard** (or **Plugin** in older HACS versions) as the category, and choose **Add**.
4. Find **View Tide** in HACS and choose **Install** (or **Download**). HACS copies the prebuilt `dist/view-tide-card.js` to `/config/www/community/view-tide-card/view-tide-card.js`.
5. Let HACS add the Lovelace resource, or verify it under **Settings → Dashboards → Resources**. The HACS resource URL is:

   ```text
   /community/view-tide-card/view-tide-card.js
   ```

   If you add it manually, set the type to **JavaScript module**.

No build step is needed on the Home Assistant host when installing from HACS or using the committed `dist/view-tide-card.js`.

#### Option B — Manual installation

1. Copy the built bundle `dist/view-tide-card.js` from this repository (or run `npm install && npm run build` on your computer to regenerate it). No `npm install` is needed on the Home Assistant host.
2. Access your Home Assistant configuration directory. Common ways are the **Samba share**, **SSH & Web Terminal** add-on, **Studio Code Server** add-on, or the **File editor** add-on. The configuration directory is `/config` inside Home Assistant.
3. Create the folder and copy the file. From a Home Assistant terminal/SSH session:

   ```bash
   mkdir -p /config/www/community/view-tide-card
   cp /path/to/dist/view-tide-card.js /config/www/community/view-tide-card/view-tide-card.js
   ```

   If you use Samba, save the file as `\\<home-assistant-host>\config\www\community\view-tide-card\view-tide-card.js` (the `/config` share is usually named `config`). Use the exact lowercase filename and folder shown above; the resource URL below depends on it.

4. Continue to step 3 to register the resource.

### 3. Register the Lovelace resource

1. In Home Assistant open **Settings → Dashboards**.
2. Open the three-dot menu in the top-right corner and choose **Resources**.
3. Choose **Add resource** and enter:
   - **URL** (manual install): `/local/community/view-tide-card/view-tide-card.js`
   - **URL** (HACS install): `/community/view-tide-card/view-tide-card.js` — or keep the resource HACS created if it is already listed.
   - **Resource type**: **JavaScript module**
4. Save. If you manage Lovelace in YAML mode, add this to your Lovelace/config entry instead:

   ```yaml
   lovelace:
     mode: yaml
     resources:
       - url: /local/community/view-tide-card/view-tide-card.js
         type: module
   ```

   Use `/community/view-tide-card/view-tide-card.js` if HACS manages the resource. Restart Home Assistant if you edited YAML resources and the card does not appear, then hard-refresh the browser dashboard.

No `type: module` is required inside the bundle itself; registering it as a JavaScript module resource avoids duplicate global execution by the browser.

### 4. Store the API key in Home Assistant

The recommended direct-mode setup is to keep the key in Home Assistant's secrets file rather than writing it directly in the dashboard:

1. Edit `/config/secrets.yaml` (via File editor, Studio Code Server, Samba, or SSH).
2. Add a line for the key you copied in step 1:

   ```yaml
   stormglass_api_key: YOUR_STORMGLASS_API_KEY
   ```

3. Save the file and restart Home Assistant so the new `!secret` value is loaded.
4. Reference the secret as `api_key: !secret stormglass_api_key` in the card's YAML configuration.

You can also paste the API key directly into the **API key** field in the visual editor or into `api_key:` in the card YAML. In direct mode the key is sent from the browser; anyone who can view the dashboard configuration or browser traffic may be able to read it. Use a restricted/separate key for Home Assistant, or use [proxy mode](#proxy-mode-recommended-for-shared-dashboards) to keep the key on a server.

### 5. Add the View Tide card to your dashboard

1. Open the dashboard where you want the tide chart or timetable.
2. Choose **Edit dashboard** (pencil icon), then **Add card**.
3. Search for **View Tide** in the card picker and select it. If it is not listed, confirm step 3 was saved, hard-refresh the browser with `Ctrl+Shift+R` / `Cmd+Shift+R`, and check **Settings → Dashboards → Resources** for errors.
4. Fill in the card details:
   - **Name**: e.g. `Auckland`
   - **Latitude** and **Longitude**: decimal degrees, e.g. `-36.8485` and `174.7635`
   - **API key**: paste the key (or edit the card as YAML and use `api_key: !secret stormglass_api_key`)
   - Optional settings: `forecast_days`, `view: text`, `show_timetable: true`, `refresh_interval` (default `720`), `datum`, etc.
5. Choose **Save**, then **Done** to exit dashboard editing.

Minimal YAML example using a secret:

```yaml
type: custom:view-tide-card
name: Auckland
latitude: -36.8485
longitude: 174.7635
api_key: !secret stormglass_api_key
forecast_days: 2
show_timetable: true
```

The card should load its tide chart/timetable immediately. The visual editor also shows a **Show tides timetable** switch and accepts the API key directly if you do not use `secrets.yaml`.

### 6. Verify and troubleshoot

- **Card not in the Add card picker:** verify the resource URL and type, then hard-refresh the browser. Check that `/config/www/community/view-tide-card/view-tide-card.js` exists and is readable.
- **“Stormglass API key rejected”:** recopy the key from the Stormglass dashboard, check for surrounding spaces, and ensure `secrets.yaml` uses the exact same name referenced by `!secret`. Restart Home Assistant after changing `secrets.yaml`.
- **“Cannot reach Stormglass”:** check Home Assistant's internet connection and any proxy/DNS/firewall rules. In proxy mode, check `proxy_url`, CORS (`ALLOWED_ORIGIN`) and that the proxy is running.
- **“Daily API quota reached”:** the Stormglass daily quota is exhausted; wait until after `00:00 UTC` for it to reset. Cached forecasts and the default 720-minute refresh interval reduce quota use.
- **Card data looks stale:** the card intentionally reuses its forecast for `refresh_interval` (12 hours by default). Use the refresh button in the card header for a manual refresh, or lower `refresh_interval`.
- **After updating the JS file:** hard-refresh the browser to bypass cached module assets.

## Configuration

Add the card through the dashboard UI (**Add card → View Tide**) or paste YAML manually. In YAML mode:

```yaml
type: custom:view-tide-card
name: Auckland
latitude: -36.8485
longitude: 174.7635
api_key: !secret stormglass_api_key
refresh_interval: 720
forecast_days: 2
view: graphical
chart_height: 164
show_heights: false
show_times: true
show_timetable: false
datum: MSL
```

`!secret` works because Home Assistant resolves it before passing the config to the card. The card title is `<name> <N> Day Tides`, where `<N>` is the chosen `forecast_days` value (default `2`).

### Options

| Key                                                   | Required    | Default     | Description                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------- | ----------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`                                                | yes         | —           | Must be `custom:view-tide-card`.                                                                                                                                                                                                                                                                                                                                                                                                    |
| `name`                                                | yes         | —           | Location name used in the title and chart description.                                                                                                                                                                                                                                                                                                                                                                              |
| `latitude`                                            | yes         | —           | Latitude from `-90` to `90`.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `longitude`                                           | yes         | —           | Longitude from `-180` to `180`.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `api_key`                                             | direct mode | —           | Stormglass API key. Required unless `proxy_url` is set. Not needed in proxy mode.                                                                                                                                                                                                                                                                                                                                                   |
| `proxy_url`                                           | no          | —           | Backend proxy base URL. Must be HTTPS, except loopback `http://localhost`, `http://127.0.0.1` or `http://[::1]`. Credentials and fragments are rejected/removed.                                                                                                                                                                                                                                                                    |
| `timezone` (alias `time_zone`)                        | no          | auto        | IANA time zone such as `Pacific/Auckland`. Auto-detection uses the coordinates offline (`tz-lookup`), then Home Assistant's configured `time_zone`, then the browser zone.                                                                                                                                                                                                                                                          |
| `refresh_interval` (alias `refresh_interval_minutes`) | no          | `720`       | Auto-refresh interval in minutes, from `1` to `1440`. Defaults to 12 hours; cached forecasts are reused for this interval so displaying the card again does not refetch.                                                                                                                                                                                                                                                            |
| `forecast_days` (alias `days`)                        | no          | `2`         | Number of local calendar days for the chart/text view starting today, as a whole number from `1` to `7`. When `show_timetable` is enabled, the timetable may show additional endpoint records beyond these days.                                                                                                                                                                                                                    |
| `view`                                                | no          | `graphical` | Display mode: `graphical` renders the SVG tide chart; `text` shows the next upcoming high and low tide with local date, time and height. Switching views reuses the cached forecast and does not refetch.                                                                                                                                                                                                                           |
| `chart_height`                                        | no          | `164`       | Total SVG chart height in CSS pixels, from `136` to `420`. Used by the graphical view.                                                                                                                                                                                                                                                                                                                                              |
| `show_heights`                                        | no          | `false`     | Show the tide height in metres beside each marker. Used by the graphical view.                                                                                                                                                                                                                                                                                                                                                      |
| `show_times`                                          | no          | `true`      | Show local-time labels below the plot. Labels are collision-planned across staggered rows and never rotated; extreme widths drop only labels that cannot fit. Used by the graphical view.                                                                                                                                                                                                                                           |
| `show_timetable`                                      | no          | `false`     | Show or hide the daily **Tides timetable** below the forecast in both views. It lists Date, High and Low for every tide record returned by the endpoint, not just the days displayed by the chart, highlighting today's row and the nearest tide time. While enabled, the single forecast request uses the maximum 7-day span so the table can include all available days; the chart and text summary still honour `forecast_days`. |
| `datum`                                               | no          | `MSL`       | Tidal datum: `MSL`, `LAT`, `MLLW`, `MLW`, `MHW`, `MHHW` or `HAT`. The request includes `datum` only when it is not `MSL`.                                                                                                                                                                                                                                                                                                           |

Invalid settings throw a readable configuration error from `setConfig`, and the visual editor shows inline messages while suppressing invalid `config-changed` events. Unknown keys (including future options) are left untouched.

## Forecast window and time handling

The display window starts at local midnight of the current calendar day and ends exclusively at local midnight after the configured `forecast_days` (default `2`). When `show_timetable` is enabled, the single upstream request is widened to the maximum supported 7-day range so the timetable can list all available endpoint records, while the chart and text view still render only the configured `forecast_days`. Each local midnight is resolved through `Intl.DateTimeFormat` in the selected IANA zone, so the UTC `start`/`end` timestamps stay correct on DST transition days. Changing `forecast_days` updates the request window (unless covered by the wider timetable request), chart headings/markers, title, loading/error copy and chart description.

Stormglass events outside that window are filtered out. A response with valid JSON but no events inside the window is treated as empty rather than drawn as a blank chart. The curve may use synthetic edge anchors to extend smoothly to the plot edges; anchors are not markers and have no tooltips.

The `view` option changes only presentation. Both views use the same forecast request and window. The `text` view shows the first high tide and first low tide at or after the current time inside the forecast window, so earlier tides from today are not reported as “next”. Each row shows the formatted local date, time and height, or an explanatory empty-state message if that tide type has no upcoming event in the window. Times and dates follow the same resolved time zone, locale and 12/24-hour preference as the chart.

When `show_timetable` is enabled, the card adds a **Tides timetable** below either view. While the chart and text summary are limited to the configured `forecast_days`, the timetable lists every tide record returned by the endpoint response, grouped into local calendar days with one row per day and columns for Date, High and Low. Events returned before or after the chart window are included, and any day between the first and last returned event is shown even if that day has no tide of one type. Each tide cell lists every event time and height for that day (or an em dash when that type has no event).

Because Stormglass only returns events inside the requested `start`/`end` range, enabling `show_timetable` widens that single forecast request to the maximum supported 7-day window while the chart/text view trims back to `forecast_days`. The timetable is built from the same response — never a second request — and the chart, text summary and timetable all share the same cached forecast. Today's row is highlighted and labelled **Today** with the current local time, and the single tide event nearest the current time is highlighted with `aria-current="time"`. Disabling the timetable removes the table immediately and reuses the already-fetched forecast.

A timer fires at local midnight (with a 1.5 second grace period) to roll the window forward. If the local date changes while a request is in flight, the result is shown and the new window is requested immediately.

Times and dates in the chart, tooltips, warnings and editor use the card's resolved time zone and Home Assistant's locale/12-hour preference when available, falling back to US English formatting.

## Chart interaction

These interactions apply to the default `graphical` view; the `text` view is a static, accessible summary.

- **Hover** a marker to preview its tooltip; moving away hides it unless pinned.
- **Click or tap** a marker to pin its tooltip. Click/tap the same marker again, or click/tap elsewhere on the card, to dismiss it.
- **Keyboard:** Tab to a marker to focus it, `Enter` or `Space` toggles the pin, `ArrowLeft`/`ArrowRight` move between markers, `Home`/`End` jump to the first/last marker and `Escape` closes the tooltip without losing focus.
- Tooltip content shows `HIGH TIDE` or `LOW TIDE`, the formatted local time and `Height: 1.42 m`.
- Axis height labels use the configured datum's metres; high/low markers and the header refresh button are separate interactive controls.

## Stormglass request and API-key exposure

### Direct mode (default)

The card sends a single request to the documented endpoint:

```text
GET https://api.stormglass.io/v2/tide/extremes/point
Authorization: <api_key>
Accept: application/json
```

Query parameters are limited to the documented tide-extremes parameters: `lat`, `lng`, `start`, `end` and, when not `MSL`, `datum`. The request uses `credentials: "omit"`, `cache: "no-store"` and a 20 second timeout. `source` and `params` are intentionally not sent: they are not documented parameters for this endpoint.

**Important security note:** in direct mode the API key is part of the browser-side card configuration. Anyone who can view or edit the dashboard, inspect the browser's network traffic, or access the browser profile/storage may be able to read it. The card never puts the key in a URL, console output, error message or DOM text, and it never echoes raw Stormglass response bodies, but those measures cannot hide a key that the browser must send. Use a restricted Stormglass key for a trusted dashboard, or use proxy mode on shared systems.

### Proxy mode (recommended for shared dashboards)

Set `proxy_url` to a backend you control and omit `api_key` (or leave it empty). The browser then sends only the query parameters to your proxy and includes **no API key and no `Authorization` header**. The proxy validates the request, adds `Authorization: <api_key>` server-side and forwards it to Stormglass.

Browser request shape:

```text
GET <proxy_url>?lat=-36.8485&lng=174.7635&start=2026-12-27T11:00:00Z&end=2026-12-29T11:00:00Z
Accept: application/json
```

Expected backend contract:

1. Accept `GET` (and respond to `OPTIONS` preflights). Use HTTPS, with CORS allowing only your Home Assistant origin. The card rejects embedded credentials in `proxy_url` and strips any fragment before storing it.
2. Validate `lat` (`-90..90`), `lng` (`-180..180`), ISO-8601 `start`/`end` with `start < end`, and optional `datum`. Ignore any other query keys.
3. Call `https://api.stormglass.io/v2/tide/extremes/point` with the same validated query and `Authorization: <api key>` plus `Accept: application/json`. Do not log URLs with secrets or upstream bodies.
4. Relay successful JSON unchanged with `Cache-Control: no-store`. Preserve `402` and `429` (including a numeric `Retry-After` header on `429`) so the card can schedule retries correctly. Map other failures to safe JSON error responses without upstream bodies, stack traces or keys.

A small reference implementation using only Node.js 20+ built-ins is included:

```bash
STORMGLASS_API_KEY=your-key \
ALLOWED_ORIGIN=https://ha.example.com \
PORT=8787 HOST=127.0.0.1 \
node proxy/stormglass-proxy.js
```

Config for a same-host / reverse-proxied HTTPS deployment:

```yaml
type: custom:view-tide-card
name: Auckland
latitude: -36.8485
longitude: 174.7635
proxy_url: https://tides-proxy.example.com/stormglass
```

Environment variables: `STORMGLASS_API_KEY` (required), `PORT` (default `8787`), `HOST` (default `127.0.0.1`), `ALLOWED_ORIGIN` (exact Home Assistant origin when the proxy is cross-origin; required for browser cross-origin calls) and `STORMGLASS_UPSTREAM` (optional testing override). The example proxy refuses to start without a key, allows only `GET`/`OPTIONS`, rejects credentials/bad ranges/unknown methods, restricts CORS to `ALLOWED_ORIGIN`, caps response size, uses a 18 second upstream timeout and returns sanitized errors. It is a starting point, not a hardened public service; add authentication, rate limiting, monitoring and network restrictions appropriate to your deployment. Loopback HTTP URLs are accepted for local development only.

## Errors, retries and stale forecasts

Failures are classified into safe, static messages. The UI never renders raw response bodies, HTML or the API key, and no code logs the key.

| Condition                                                           | Card behavior                                                      | Next automatic attempt                                                                                 |
| ------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `401` / `403`                                                       | “Stormglass API key rejected”; asks you to update `api_key`.       | Normal refresh interval.                                                                               |
| `402`                                                               | “Daily API quota reached”; explains the quota resets at 00:00 UTC. | Just after the next UTC midnight (plus 5 seconds).                                                     |
| `429`                                                               | “Too many requests”.                                               | `Retry-After` header (seconds or HTTP date), otherwise 5 minutes.                                      |
| `408` / network failure / timeout                                   | “Cannot reach Stormglass”.                                         | Exponential backoff starting at 30 seconds, doubling up to 5 minutes and capped by `refresh_interval`. |
| `5xx`                                                               | “Stormglass is temporarily unavailable”.                           | Same exponential backoff as network failures.                                                          |
| Other `4xx`, malformed JSON/data, empty data or no in-window events | Safe error explaining the request/data issue.                      | Normal refresh interval.                                                                               |

The first failure shows an error panel with the next-attempt time and a **Try again** button. If a previous forecast exists, it stays on screen with a warning banner (including when the saved forecast is from) and a **Retry** button; the graphical chart/tooltips or text summary remain usable. The same loading, error, stale-warning and retry states apply to both views. Manual refresh/retry bypasses the reuse cache, still joins an in-flight request for the same signature and is disabled while a request is running.

A request signature is derived from coordinates, time zone, forecast days, datum, credentials/proxy (the key is hashed, never stored in the signature) and window. Successful forecasts are reused for the configured `refresh_interval` (default 720 minutes / 12 hours) across cards, views and remounts, capped at 24 entries and never kept beyond the maximum 1440-minute interval. Re-displaying the card within that interval reuses the forecast instead of issuing another request. Render-only `hass` updates, theme changes, switching between graphical and text views and disabling `show_timetable` do not refetch. Enabling `show_timetable` from a narrower cached forecast makes one wider request so the timetable can include all available days. Timers, animation frames, the `ResizeObserver`/window listener and shadow/document listeners are removed on disconnect.

## Visual editor

The card registers `<view-tide-card>` with `window.customCards`, `getStubConfig()` and `getConfigElement()`. The editor element `<view-tide-editor>` provides fields for every option (including a 1–7 day selector defaulting to 2 days, a graphical/text view selector and a show/hide switch for the tides timetable), inline validation matching the card rules, an API-key show/hide button, timezone auto-detection hint and proxy-mode guidance. It emits `config-changed` only with valid configuration and preserves unknown keys. Re-rendering is skipped for echoes of its own emitted config so typing does not lose focus.

## Development

```bash
npm install
npm run build        # dist/view-tide-card.js
npm run typecheck    # tsc --noEmit
npm test             # 67 unit tests (node:test + tsx)
npm run test:proxy   # 5 proxy tests
npm run test:e2e     # 22 browser tests, writes tests/screenshots/
npm run test:all     # typecheck + build + all test suites
```

Browser tests use `playwright-core` and launch an installed Chromium. They look for `CHROMIUM_PATH`, `CHROME_PATH` or `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`, Playwright's executable path, then common system locations. To install Chromium via Playwright:

```bash
npx playwright-core install chromium
# on CI also install OS dependencies
npx playwright-core install --with-deps chromium
```

Run a subset with Node's test-name filter, for example:

```bash
node --test --test-name-pattern="local midnight" tests/e2e.mjs
```

### Project layout

```text
src/view-tide-card.ts     card lifecycle, cache/dedupe, timers, rendering, keyboard/tooltip, registration
src/view-tide-editor.ts   <view-tide-editor> visual configuration form
src/stormglass-api.ts     direct/proxy request, parsing and static error classification
src/tide-chart.ts         chart model, Bézier geometry, label planning and SVG rendering
src/tide-text.ts          next high/low text-view model and markup
src/tide-timetable.ts     daily Date/High/Low timetable model and markup
src/tide-utils.ts         timezone detection, DST window math, formatting, escaping/redaction/hash
src/styles.ts             shadow-DOM light/dark tokens and layout
src/config.ts             validation, defaults, proxy URL checks and request signatures
src/types.ts              shared types and constants
proxy/stormglass-proxy.js reference server-side API-key proxy (Node.js 20+)
tests/unit/               unit tests for utilities, config, API and chart
tests/proxy.test.mjs      proxy behavior/security tests
tests/e2e.mjs             Playwright browser tests and screenshot capture
tests/harness/            local browser harness with mocked fetch and fake time
tests/fixtures/           illustrative Auckland response fixture
dist/view-tide-card.js    production bundle
```

### Test data limitation

No live Stormglass credentials are included in this repository. Automated browser and unit tests use an **illustrative, hand-built Auckland fixture** (`tests/fixtures/auckland_stormglass.json`) served by a mocked `fetch`; the rendered charts, marker values and screenshots in tests are therefore not authenticated live Stormglass data and must not be presented as such. Request signing/headers, URL construction, response parsing and error handling are verified independently.

## License

MIT — see [LICENSE](LICENSE). The bundle includes `tz-lookup` (CC0-1.0) for offline coordinate-to-time-zone lookup.
