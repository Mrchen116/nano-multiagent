// One-shot upload helper for chat attachments.
//
// Why a plain function (not a hook): React Query's `useMutation` already
// owns the lifecycle for the composer; here we just need the network call
// + typed error mapping so the caller can render i18n'd toasts.

import { mediaHttp } from '@nano/product-contracts/im-media-http';
import type { ClipboardEvent } from "react";
import { readHttpError } from "../../auth/http-error";
import { authFetch } from "../../auth/auth-fetch";
import type { Attachment } from "../chat-types";

export type AttachmentUploadErrorCode =
  | "unsupportedType"
  | "invalidImage"
  | "tooLarge"
  | "emptyFile"
  | "network"
  | "capacity"
  | "cooldown";

export class AttachmentUploadError extends Error {
  readonly code: AttachmentUploadErrorCode;
  readonly status: number;
  readonly detail: string;
  readonly retryAt: number;

  constructor(code: AttachmentUploadErrorCode, status: number, detail: string, retryAfter = 0) {
    super(`${code}: ${detail}`);
    this.code = code;
    this.status = status;
    this.detail = detail;
    this.retryAt = Date.now() + retryAfter * 1000;
  }
}

export async function uploadOneAttachment(
  file: File,
  conversationId: string,
  options?: { signal?: AbortSignal },
): Promise<Attachment> {
  const request = mediaHttp.upload.request({
    body: file, contentType: file.type || 'application/octet-stream',
    query: { file_name: file.name, conversation_id: conversationId },
  });
  const init = options?.signal ? { ...request.init, signal: options.signal } : request.init;
  const res = await authFetch(request.path, init);
  if (!res.ok) {
    const { detail } = await readHttpError(res);
    if (res.status === 507) throw new AttachmentUploadError("capacity", 507, detail);
    if (res.status === 429) throw new AttachmentUploadError("cooldown", 429, detail, Number(res.headers.get("Retry-After") || 2));
    if (res.status === 415) throw new AttachmentUploadError(
      detail === "image content does not match content type" ? "invalidImage" : "unsupportedType", 415, detail);
    if (res.status === 413) throw new AttachmentUploadError("tooLarge", 413, detail);
    if (res.status === 400 && detail === "empty attachment") throw new AttachmentUploadError("emptyFile", 400, detail);
    throw new AttachmentUploadError("network", res.status, detail);
  }
  return request.decode(await res.json());
}

/** Add pasted images or regular files once, leaving plain text without files to the native input. */
export function pasteComposerFiles(
  event: { clipboardData: DataTransfer | null; preventDefault(): void },
  addFiles: (files: File[]) => void,
) {
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const itemFiles = Array.from(clipboard.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
  // Browsers commonly expose the same pasted image/file through both collections.
  // `clipboard.files` is therefore a compatibility fallback, never an additional source.
  const files = itemFiles.length > 0 ? itemFiles : Array.from(clipboard.files ?? []);
  if (files.length) {
    event.preventDefault();
    addFiles(files);
  }
}

/** Backward-compatible alias for `pasteComposerFiles`. */
export const pasteComposerImages = pasteComposerFiles;
