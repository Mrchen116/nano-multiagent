/** A source observation still needs to be matched to its authoritative operation. */
export interface SourceFinding {
  file: string;
  line: number;
  boundary: string;
  role: 'provider' | 'consumer' | 'both';
  operation: string;
  symbol: string;
}
