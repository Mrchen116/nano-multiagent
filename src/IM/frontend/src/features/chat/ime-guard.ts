export interface ImeKeyEventLike {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
}

/** Return whether a DOM or React keyboard event is part of an active IME composition.
 *
 * Windows WebView2 / Chromium CJK IMEs (Microsoft Pinyin, Japanese IME) and
 * macOS WebKit IMEs emit `isComposing: true` or legacy `keyCode === 229` on
 * `Enter` / `Escape` keydowns that commit buffered ASCII/candidates or cancel
 * candidate popups rather than submitting inputs or closing active modals.
 *
 * Args:
 *   event: Native DOM `KeyboardEvent` or React synthetic `KeyboardEvent`.
 *
 * Returns:
 *   `true` when the event occurred during active IME composition.
 */
export function isImeComposing(event: ImeKeyEventLike | null | undefined): boolean {
  if (!event) return false;
  const native = event.nativeEvent;
  return Boolean(
    event.isComposing ||
      event.keyCode === 229 ||
      native?.isComposing ||
      native?.keyCode === 229,
  );
}
