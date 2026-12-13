/**
 * Validate trimmed model output on both sides of the node boundary.
 * Manual signatures have their own 80-character limit.
 *
 * Args:
 *   text: Candidate public text.
 * Returns:
 *   Whether it is a short single line without an obvious credential.
 */
export function isGeneratedSignature(text: string): boolean {
  if (!text || [...text].length > 30 || /[\p{Cc}\u2028\u2029]/u.test(text)) return false;
  return !/\b(?:sk-|gh[pousr]_|AKIA)[a-z\d_-]{8,}|-----BEGIN .*PRIVATE KEY|\bBearer\s+\S+|(?:api[_ -]?key|password|token|密码|密钥|令牌)\s*[:：=]\s*\S/i.test(text);
}
