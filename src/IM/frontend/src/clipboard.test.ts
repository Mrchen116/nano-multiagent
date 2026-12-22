import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./clipboard";

describe("copyText", () => {
  const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const originalExecCommand = document.execCommand;

  afterEach(() => {
    if (originalClipboardDescriptor) {
      Object.defineProperty(navigator, "clipboard", originalClipboardDescriptor);
    } else {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
    document.execCommand = originalExecCommand;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("uses navigator.clipboard.writeText when available in a secure context", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const execCommand = vi.fn(() => true);
    document.execCommand = execCommand;

    await expect(copyText("hello secure world")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("hello secure world");
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("falls back to textarea + execCommand('copy') in plain-HTTP contexts without navigator.clipboard and restores focus", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });
    const trigger = document.createElement("button");
    trigger.textContent = "Copy";
    document.body.append(trigger);
    trigger.focus();

    let copiedValue = "";
    const execCommand = vi.fn((cmd: string) => {
      if (cmd !== "copy") return false;
      const active = document.activeElement as HTMLTextAreaElement | null;
      copiedValue = active?.value ?? "";
      return true;
    });
    document.execCommand = execCommand;

    await expect(copyText("http://192.168.1.10:8080/chat\nline 2")).resolves.toBe(true);
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(copiedValue).toBe("http://192.168.1.10:8080/chat\nline 2");
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("falls back to execCommand('copy') when navigator.clipboard.writeText rejects", async () => {
    const writeText = vi.fn(async () => {
      throw new Error("NotAllowedError");
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    document.execCommand = vi.fn(() => true);

    await expect(copyText("fallback after rejection")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("fallback after rejection");
    expect(document.execCommand).toHaveBeenCalledWith("copy");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("returns false when both Clipboard API and execCommand fail", async () => {
    const writeText = vi.fn(async () => {
      throw new Error("denied");
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    document.execCommand = vi.fn(() => false);

    await expect(copyText("cannot copy")).resolves.toBe(false);
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("mounts fallback textarea inside an active dialog container to respect modal focus traps", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const button = document.createElement("button");
    dialog.append(button);
    document.body.append(dialog);
    button.focus();

    let textareaParent: HTMLElement | null = null;
    document.execCommand = vi.fn(() => {
      textareaParent = document.activeElement?.parentElement ?? null;
      return true;
    });

    await expect(copyText("dialog secret")).resolves.toBe(true);
    expect(textareaParent).toBe(dialog);
    expect(dialog.querySelector("textarea")).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});
