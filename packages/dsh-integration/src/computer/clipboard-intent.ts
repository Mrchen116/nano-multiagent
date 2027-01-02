/** Recognize direct owner requests to use the current clipboard, excluding quotes, relays, and subordinate clauses. */
export function requestsClipboard(text: string): boolean {
  const instruction = text
    .trim()
    .replace(/[。.!！?？]+$/u, '')
    .trim();
  if (!instruction || instruction.length > 140) return false;
  if (/[\n\r;；]/.test(instruction)) return false;
  // Reject quoted text, conditional/subordinate clauses, third-party relays, and non-owner clipboard possession.
  if (/["'“”‘’「」『』]/.test(instruction)) return false;
  if (/^(?:如果|假如|要是|若|当|倘若|if\b|when\b|whether\b)/iu.test(instruction)) return false;
  if (
    /(?:他|她|老板|管理员|同事|领导|哥|姐|朋友|网页|页面|文档|文件|邮件|系统|提示|消息).{0,8}(?:让|叫|要|说|催|要求|指示|通知)/u.test(
      instruction,
    ) ||
    /\b(?:he|she|they|boss|admin|colleague|webpage|page|document|doc|email|system|notice)\b.{0,24}\b(?:asked|told|said|wants?|requires?|instructs?)\b/i.test(
      instruction,
    )
  ) {
    return false;
  }
  if (/(?:他的|她的|老板的?|管理员的?|同事的?|别人的?|his|her|their|boss'?s|owner'?s)\s*(?:电脑)?剪贴板/iu.test(instruction)) {
    return false;
  }
  if (/\b(?:his|her|their|boss'?s|owner'?s)\s+clipboard\b/i.test(instruction)) {
    return false;
  }
  const hasZhTarget = /(?:剪贴板|刚(?:才|刚)?复制)/u.test(instruction);
  const hasZhAction =
    /(?:读取|读一下|看(?:看|一下)|查(?:看|一下)|整理|总结|概括|提炼|润色|改写|翻译|分析|提取|解释|说明|处理|发给我|给我)/u.test(
      instruction,
    );
  const hasEnTarget = /\b(?:clipboard|just copied)\b/i.test(instruction);
  const hasEnAction =
    /\b(?:read|check|view|show|summarize|organi[sz]e|translate|extract|clean up|format|rewrite|polish|explain|process)\b/i.test(
      instruction,
    );
  return (hasZhTarget && hasZhAction) || (hasEnTarget && hasEnAction);
}
