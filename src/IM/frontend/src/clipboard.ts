/**
 * Copy plain text to the system clipboard with a plain-HTTP LAN fallback.
 *
 * Prefers the async Clipboard API when available, then falls back to an
 * off-screen read-only `<textarea>` + `document.execCommand("copy")` when
 * `navigator.clipboard.writeText` is absent or rejects (for example in plain
 * HTTP `isSecureContext === false` deployments). Preserves active focus and
 * user selection cleanly, and returns `true` only when a copy path succeeds.
 */
export async function copyText(
  text: string,
  options?: { container?: HTMLElement | null },
): Promise<boolean> {
  if (typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback (plain HTTP, denied permission, or lost focus).
    }
  }
  return copyViaExecCommand(text, options?.container ?? null);
}

function resolveFallbackMountContainer(explicitContainer: HTMLElement | null): HTMLElement | null {
  if (explicitContainer?.isConnected) return explicitContainer;
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body) {
    // Mounting inside an active modal/dialog avoids Radix focus-trap interference.
    const dialog = active.closest<HTMLElement>('[role="dialog"], [role="alertdialog"], [data-radix-dialog-content]');
    if (dialog?.isConnected) return dialog;
  }
  // On Safari/iOS WebKit, clicking a button inside a dialog can leave activeElement on document.body.
  const openDialogs = document.querySelectorAll<HTMLElement>(
    '[data-radix-dialog-content][data-state="open"], [role="dialog"], [role="alertdialog"]',
  );
  const topDialog = openDialogs.length > 0 ? openDialogs[openDialogs.length - 1] : null;
  if (topDialog?.isConnected) return topDialog;
  return document.body ?? document.documentElement ?? null;
}

function copyViaExecCommand(text: string, explicitContainer: HTMLElement | null): boolean {
  if (typeof document === "undefined" || typeof document.execCommand !== "function") {
    return false;
  }
  const mountTarget = resolveFallbackMountContainer(explicitContainer);
  if (!mountTarget) return false;

  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const selection = typeof document.getSelection === "function" ? document.getSelection() : null;
  const savedRanges: Range[] = [];
  if (selection) {
    for (let i = 0; i < selection.rangeCount; i += 1) {
      try {
        savedRanges.push(selection.getRangeAt(i).cloneRange());
      } catch {
        // Ignore detached ranges.
      }
    }
  }

  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.setAttribute("readonly", "");
  area.setAttribute("aria-hidden", "true");
  area.tabIndex = -1;
  area.style.cssText =
    "position:fixed;top:0;left:-9999px;width:1px;height:1px;padding:0;border:0;opacity:0;pointer-events:none;font-size:16px;";
  mountTarget.append(area);

  let ok = false;
  try {
    area.focus({ preventScroll: true });
    area.select();
    try {
      area.setSelectionRange(0, text.length);
    } catch {
      // Some non-standard environments do not support setSelectionRange.
    }
    ok = Boolean(document.execCommand("copy"));
  } catch {
    ok = false;
  } finally {
    area.remove();
    if (selection) {
      try {
        selection.removeAllRanges();
        for (const range of savedRanges) {
          selection.addRange(range);
        }
      } catch {
        // Ignore selection restoration errors when DOM changed.
      }
    }
    if (previousFocus && previousFocus.isConnected && document.activeElement !== previousFocus) {
      try {
        previousFocus.focus({ preventScroll: true });
      } catch {
        // Ignore focus restoration errors.
      }
    }
  }
  return ok;
}
