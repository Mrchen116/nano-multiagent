/** Accept the host's single, standalone address without URL normalization or ambiguity. */
export function parseLanAddress(input: string): string | null {
  const tokens = input.trim().split(/\s+/).filter(token => /:\/\/|\d+\.\d+\.\d+\.\d+/.test(token));
  if (tokens.length !== 1) return null;
  const match = /^(?:http:\/\/)?((?:\d{1,3}\.){3}\d{1,3}):([1-9]\d{0,4})$/.exec(tokens[0]);
  if (!match || Number(match[2]) > 65535) return null;
  const octets = match[1].split(".");
  if (octets.some(part => String(Number(part)) !== part || Number(part) > 255)) return null;
  const [a, b] = octets.map(Number);
  if (!(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))) return null;
  return `http://${match[1]}:${match[2]}`;
}

/** Return whether an already-normalized origin is a canonical RFC1918 IPv4 HTTP origin. */
export function isPrivateLanOrigin(origin: string | null | undefined): boolean {
  if (!origin || !origin.startsWith("http://")) return false;
  const raw = origin.slice(7);
  if (raw.includes(":")) return parseLanAddress(origin) === origin;
  return parseLanAddress(`${origin}:80`) === `${origin}:80`;
}

/** Return whether a Desktop storage key represents a LAN-relocatable team (`lan://` or legacy RFC1918 HTTP). */
export function isLanStorageKey(key: string | null | undefined): boolean {
  if (!key) return false;
  return key.startsWith("lan://") || isPrivateLanOrigin(key);
}
