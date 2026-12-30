/**
 * @deprecated Compatibility re-exports for older imports.
 * View Tide now uses the NIWA Tide API through `./niwa-api`.
 */
export * from './niwa-api';
export { buildNiwaUrl as buildStormglassUrl } from './niwa-api';

/** Format a UTC timestamp as ISO-8601 with whole seconds. */
export function formatStormglassTime(timestampMs: number): string {
  return new Date(timestampMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
}
