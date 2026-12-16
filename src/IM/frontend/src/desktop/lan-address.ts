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
