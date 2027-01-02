import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools';

/** Shared public message fields; wire protocol constants are supplied by the host. */
export const publicMessageProperties = {
  target: {type:'string' as const,description:'Destination target: chat ID (c_xxxxxx or f_xxxxxx) for the main timeline, thread target (c_xxxxxx:yyyyyyyy) to reply inside a topic, or a user/IM Agent target. Use conversations(action="info") to resolve current members before addressing a particular participant.'},
  reply_to_message_id: {type:'string' as const,minLength:1,description:'Optional single-layer quote reply to one original message in the destination Crewden IM conversation. Obtain its message_id/id from inbox, read_messages, or search_messages; do not guess IDs or paste a quote body. Can be combined with a thread target to quote a message inside that thread. Not supported for external-channel delivery or native internal child messages.'},
  text: {type:'string' as const,description:'Message text. Optional with interactive UI. Required for plain-text delivery. To address a specific Agent in a group, include <mention type="user" target_id="IM_USER_ID"/> using its actual user_id from conversations(action="info"); a plain name or Agent ID does not notify mention-only Agents.'},
  incident_ref: {type:'string' as const,description:'Bound main PA only: incident reference for the owner notice or subsequent refusal in its original conversation.'},
  attachments: {type:'array' as const,maxItems:5,description:'Existing Crewden IM attachment URLs (use local_images or local_files to upload local files from disk).',items:{type:'object' as const,properties:{url:{type:'string' as const}},required:['url'],additionalProperties:false}},
  task_cards: {type:'array' as const,minItems:1,maxItems:5,description:'Optional live Crewden IM task card references ({graph_id, node_id}) rendered inline inside this message bubble and synchronized with the Tasks board; degrades to a plain-text summary on external channels.',items:{type:'object' as const,properties:{graph_id:{type:'string' as const,minLength:1},node_id:{type:'string' as const,minLength:1}},required:['graph_id','node_id'],additionalProperties:false}},
  interactive: {type:'object' as const,properties:{source:{type:'string' as const,maxLength:65536},supersedes_message_id:{type:'string' as const},source_mode:{type:'string' as const,enum:['patch']}},required:['source'],additionalProperties:false},
};

export const publicMessageParameters = {type:'object' as const,properties:publicMessageProperties,required:['target'],
  anyOf:[{required:['text']},{required:['interactive']},{required:['task_cards']}],additionalProperties:false};

export const screenshotMessageProperties = {
  ...publicMessageProperties,
  local_images: {type:'array' as const, minItems:1, maxItems:5, items:{type:'string' as const},
    description:'Absolute paths of PNG, JPEG or WebP images (<= 10 MiB each, <= 4096x4096) to attach to this Crewden IM or authorized external channel message (Feishu DM/team group, WeChat owner DM). Existing attachments come first, followed by local_images, then local_files. Combined limit: five attachments.'},
  local_files: {type:'array' as const, minItems:1, maxItems:5, items:{type:'string' as const},
    description:'Absolute paths of non-empty local files (<= 25 MiB each, or <= 10 MiB for raster images) to upload and attach to this Crewden IM or authorized external channel message (Feishu DM/team group, WeChat owner DM). Appended after existing attachments and local_images. Combined limit: five attachments.'},
  receipt_of: {type:'string' as const, description:'With target and no other fields, check the original operation_id from an unknown local_images or local_files send. This does not send again.'},
};
export const screenshotMessageParameters = {
  ...publicMessageParameters, properties:screenshotMessageProperties,
  anyOf:[...publicMessageParameters.anyOf, {required:['receipt_of']}],
};

/** PA-scoped message attachment properties reflecting external DM-only and non-owner text/image boundaries. */
export const personalScreenshotMessageProperties = {
  ...screenshotMessageProperties,
  local_images: {type:'array' as const, minItems:1, maxItems:5, items:{type:'string' as const},
    description:'Absolute paths of PNG, JPEG or WebP images (<= 10 MiB each, <= 4096x4096) to attach to this Crewden IM or authorized external 1:1 DM (Feishu DM, WeChat owner DM; external groups unsupported for PA). Existing attachments come first, followed by local_images, then local_files. Combined limit: five attachments.'},
  local_files: {type:'array' as const, minItems:1, maxItems:5, items:{type:'string' as const},
    description:'Absolute paths of non-empty local files (<= 25 MiB each, or <= 10 MiB for raster images) to upload and attach to Crewden IM or owner external DM (Feishu/WeChat). On non-owner Feishu DMs, only reviewable UTF-8 text (<= 256 KiB) and static raster images are permitted (unreadable binaries are blocked); external groups are unsupported for PA. Combined limit: five attachments.'},
};
export const personalScreenshotMessageParameters = {
  ...publicMessageParameters, properties:personalScreenshotMessageProperties,
  anyOf:[...publicMessageParameters.anyOf, {required:['receipt_of']}],
};

/** Thread-delegated worker reply schema (host locks destination thread_target). */
export const threadReplyProperties = {
  text: publicMessageProperties.text,
  reply_to_message_id: publicMessageProperties.reply_to_message_id,
  interactive: publicMessageProperties.interactive,
  local_images: screenshotMessageProperties.local_images,
  local_files: screenshotMessageProperties.local_files,
};

export const threadReplyParameters = {
  type: 'object' as const,
  properties: threadReplyProperties,
  anyOf: [{ required: ['text'] }, { required: ['interactive'] }, { required: ['local_images'] }, { required: ['local_files'] }],
  additionalProperties: false,
};

/**
 * Normalize thread_reply arguments for both DSH workers and external CLI nano-thread MCP.
 *
 * Args:
 *   args: Model-supplied thread_reply arguments (without target or worker_id).
 * Returns:
 *   Validated payload with OpenUI format and catalog_version populated when interactive is present.
 */
export function normalizeThreadReplyArguments(args: unknown): Record<string, unknown> {
  const violations = validateJsonSchemaValue(threadReplyParameters, args);
  if (violations.length) throw new Error(`Invalid thread_reply arguments: ${violations.join('; ')}`);
  const supplied = args as Record<string, unknown>;
  const localImages = supplied.local_images as string[] | undefined;
  const localFiles = supplied.local_files as string[] | undefined;
  const localCount = (localImages?.length ?? 0) + (localFiles?.length ?? 0);
  const isAbs = (path: string) => path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
  if (
    localCount > 5 ||
    (localImages?.some(path => !isAbs(path)) ?? false) ||
    (localFiles?.some(path => !isAbs(path)) ?? false)
  ) {
    throw new Error('Provide absolute local paths and at most five attachments for thread_reply');
  }
  const input: Record<string, unknown> = { text: '', ...supplied };
  if (!(input.text as string).trim() && input.interactive === undefined && localCount === 0) {
    throw new Error('thread_reply requires text, interactive content, or local attachments');
  }
  return input.interactive
    ? { ...input, interactive: { ...(input.interactive as Record<string, unknown>), format: 'openui', catalog_version: 'nano-iui-1' } }
    : input;
}

/** Normalize public content before product hashing and either independent review.
 *
 * Args:
 *   args: Public tool arguments without host protocol or identity fields.
 *   screenshots: Whether this is a self-authored send_message call.
 * Returns:
 *   Complete wire payload with the fixed interactive format and catalog.
 */
export function normalizeMessageArguments(args: unknown, screenshots = false): Record<string, unknown> {
  const violations = validateJsonSchemaValue(screenshots ? screenshotMessageParameters : publicMessageParameters, args);
  if (violations.length) throw new Error(`Invalid public message: ${violations.join('; ')}`);
  const supplied = args as Record<string, unknown>;
  if (supplied.receipt_of !== undefined) {
    if (!supplied.receipt_of || Object.keys(supplied).some(key => key !== 'target' && key !== 'receipt_of'))
      throw new Error('Check a receipt with only target and receipt_of');
    return supplied;
  }
  const localImages = supplied.local_images as string[] | undefined;
  const localFiles = supplied.local_files as string[] | undefined;
  const localCount = (localImages?.length ?? 0) + (localFiles?.length ?? 0);
  const isAbs = (path: string) => path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
  if (localCount > 0 && (localCount + ((supplied.attachments as unknown[] | undefined)?.length ?? 0) > 5
      || (localImages?.some(path => !isAbs(path)) ?? false)
      || (localFiles?.some(path => !isAbs(path)) ?? false)
      || supplied.incident_ref))
    throw new Error('Provide absolute local paths and at most five attachments for a regular message');
  const input: Record<string, unknown> = {text:'', ...supplied};
  const hasTaskCards = Array.isArray(input.task_cards) && input.task_cards.length > 0;
  if (!(input.text as string).trim() && input.interactive === undefined && !hasTaskCards) throw new Error('A message requires text, interactive content, or task_cards');
  return input.interactive ? {...input,interactive:{...(input.interactive as Record<string,unknown>),format:'openui',catalog_version:'nano-iui-1'}} : input;
}
