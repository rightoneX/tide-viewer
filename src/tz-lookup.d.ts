declare module 'tz-lookup' {
  /** Returns an IANA time zone name for a latitude/longitude pair. */
  export default function tzlookup(latitude: number, longitude: number): string;
}
