import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { DesktopDownloadSession } from "./desktop-download";
import { AttachmentChip } from "./attachment-chip";

const api = vi.hoisted(() => ({
  saveDesktopAttachment: vi.fn(),
  desktopAttachmentStatus: vi.fn(),
  previewDesktopAttachment: vi.fn(),
  openDesktopMail: vi.fn(),
  cancelDesktopAttachment: vi.fn(),
  actOnDesktopAttachment: vi.fn(),
}));
vi.mock("../../../desktop/desktop-api", () => api);
vi.mock("../../../desktop/desktop-context", async (original) => ({
  ...(await original<typeof import("../../../desktop/desktop-context")>()),
  isDesktopClient: () => true,
  getDesktopPlatform: () => "win32-x64",
}));
vi.mock("../../auth/auth-fetch", () => ({
  authFetch: async (url: string) =>
    new Response(url.includes("mail-note") ? "[Contact](mailto:team@example.org)" : "report body", {
      headers: { "Content-Type": "text/plain" },
    }),
}));

const path = "/im/v1/conversations/c1/attachments/report";
const saved = {
  download_id: "receipt",
  file_name: "report (1).txt",
  path: "D:\\Downloads\\report (1).txt",
  can_open: true,
};
function pendingSave() {
  let resolve!: (file: typeof saved) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<typeof saved>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function showFile() {
  render(<AttachmentChip attachment={{ url: path, content_type: "text/plain", file_name: "report.txt" }} />);
  return screen.getByRole("button", { name: "Download report.txt" });
}

beforeEach(() => {
  setLanguage("en");
  api.previewDesktopAttachment.mockImplementation(async () => new Response("local copy"));
  api.desktopAttachmentStatus.mockResolvedValue({items: []});
  useAuthStore.setState({ accessToken: "token", user: { id: "self" } as never });
  render(<DesktopDownloadSession />);
  api.actOnDesktopAttachment.mockResolvedValue(undefined);
  api.cancelDesktopAttachment.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

test("only a committed save offers the actual destination and receipt-bound actions", async () => {
  const pending = pendingSave();
  api.saveDesktopAttachment.mockReturnValueOnce(pending.promise);
  fireEvent.click(showFile());
  expect(screen.getByRole("button", { name: /Downloading/ })).toBeVisible();
  expect(screen.queryByTitle(saved.path)).toBeNull();
  await act(async () => pending.resolve(saved));
  expect(screen.getByTitle(saved.path)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Show in File Explorer" }));
  expect(api.actOnDesktopAttachment).toHaveBeenCalledWith("receipt", "reveal");
  await waitFor(() => expect(screen.getByTitle(saved.path)).toBeEnabled());
  fireEvent.contextMenu(screen.getByTitle(saved.path));
  const open = screen.getByRole("menuitem", { name: "Open file" });
  api.actOnDesktopAttachment.mockRejectedValueOnce({ code: "download_changed" });
  fireEvent.click(open);
  expect(api.actOnDesktopAttachment).toHaveBeenCalledWith("receipt", "open");
  expect(await screen.findByRole("alert")).toHaveTextContent(/moved|changed/i);
});

test("preview saves original bytes through the host even with a cached preview, then retries a disk failure", async () => {
  api.saveDesktopAttachment
    .mockRejectedValueOnce({ code: "download_write" })
    .mockResolvedValueOnce({ ...saved, can_open: false });
  showFile();
  fireEvent.click(screen.getByRole("button", { name: /report.txt.*Preview/i }));
  expect(await screen.findByText("report body")).toBeVisible();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Download report.txt" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/disk|space/i);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await within(screen.getByRole("dialog")).findByText("Downloaded")).toBeVisible();
  expect(api.saveDesktopAttachment).toHaveBeenCalledWith(
    expect.objectContaining({ path, file_name: "report.txt" }),
  );
  expect(screen.queryByRole("button", { name: "Open file" })).toBeNull();
});

test("video download uses the original protected path and waits for terminal cancellation", async () => {
  const pending = pendingSave();
  api.saveDesktopAttachment.mockReturnValueOnce(pending.promise);
  render(<AttachmentChip attachment={{ url: path, content_type: "video/mp4", file_name: "demo.mp4" }} />);
  fireEvent.click(screen.getAllByRole("button", { name: /Download demo.mp4/ })[0]);
  expect(api.saveDesktopAttachment).toHaveBeenCalledWith(expect.objectContaining({ path, file_name: "demo.mp4" }));
  fireEvent.click(await screen.findByRole("button", { name: /Cancel download/ }));
  expect(api.cancelDesktopAttachment).toHaveBeenCalledWith(api.saveDesktopAttachment.mock.calls[0][0].request_id);
  expect(screen.queryByText(/cancelled/i)).toBeNull();
  await act(async () => pending.reject({ code: "download_cancelled" }));
  expect(screen.getByText(/cancelled/i)).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Open file" })).toBeNull();
});

test("a late cancel cannot hide a file already committed by the host", async () => {
  const pending = pendingSave();
  api.saveDesktopAttachment.mockReturnValueOnce(pending.promise);
  fireEvent.click(showFile());
  fireEvent.click(await screen.findByRole("button", { name: /Cancel download/ }));
  await act(async () => pending.resolve(saved));
  expect(screen.getByTitle(saved.path)).toBeVisible();
  expect(screen.queryByText(/cancelled/i)).toBeNull();
});

test("invalidating a conversation cancels the transfer and discards a stale receipt", async () => {
  const pending = pendingSave();
  api.saveDesktopAttachment.mockReturnValueOnce(pending.promise);
  fireEvent.click(showFile());
  act(() => {
    window.dispatchEvent(new Event("im:conversation-invalidated"));
  });
  await act(async () => pending.resolve(saved));
  expect(api.cancelDesktopAttachment).toHaveBeenCalledOnce();
  expect(screen.queryByTitle(saved.path)).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a mail link in a Markdown attachment uses the restricted mail action", async () => {
  api.openDesktopMail.mockResolvedValueOnce(undefined);
  render(
    <AttachmentChip
      attachment={{
        url: "/im/v1/conversations/c1/attachments/mail-note",
        content_type: "text/markdown",
        file_name: "mail.md",
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /mail.md.*Preview/i }));
  fireEvent.click(await screen.findByRole("link", { name: "Contact" }));
  expect(api.openDesktopMail).toHaveBeenCalledWith("mailto:team@example.org");
});

test.each([
  ["Q&A?.pdf", "Q&A_.pdf"],
  ["CON.txt", "_CON.txt"],
  [".gitignore", "_.gitignore"],
])("downloads the real attachment %s under a portable file name", async (source, target) => {
  api.saveDesktopAttachment.mockResolvedValueOnce({ ...saved, file_name: target, path: "D:/Downloads/" + target });
  render(<AttachmentChip attachment={{ url: path, content_type: "text/plain", file_name: source }} />);
  fireEvent.click(screen.getByRole("button", { name: "Download " + source }));
  expect(await screen.findByTitle("D:/Downloads/" + target)).toBeVisible();
  expect(api.saveDesktopAttachment).toHaveBeenCalledWith(expect.objectContaining({ path, file_name: target }));
});

test("keeps chat usable while saving and after the originating message unmounts", async () => {
  const pending = pendingSave();
  api.saveDesktopAttachment.mockReturnValueOnce(pending.promise);
  const card = render(<AttachmentChip attachment={{ url: path, content_type: "text/plain", file_name: "report.txt" }} />);
  const chat = render(<input aria-label="Message" />);
  const input = chat.getByLabelText("Message");
  fireEvent.click(screen.getByRole("button", { name: "Download report.txt" }));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  input.focus();
  fireEvent.change(input, { target: { value: "Draft" } });
  card.unmount();
  act(() => window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: "c2" })));
  expect(api.cancelDesktopAttachment).not.toHaveBeenCalled();
  vi.useFakeTimers();
  await act(async () => pending.resolve(saved));
  expect(screen.queryByTitle(saved.path)).toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(input).toHaveFocus();
  expect(input).toHaveValue("Draft");
  act(() => vi.advanceTimersByTime(8000));
  const returned = render(<AttachmentChip attachment={{ url: path, content_type: "text/plain", file_name: "report.txt" }} />);
  expect(within(returned.container).getByText("Downloaded")).toBeVisible();
  expect(input).toHaveFocus();
});

test("closing a preview keeps the original save running, with a single cancel control on the card", async () => {
  const pending = pendingSave();
  api.saveDesktopAttachment.mockReturnValueOnce(pending.promise);
  showFile();
  fireEvent.click(screen.getByRole("button", { name: /report.txt.*Preview/i }));
  await screen.findByText("report body");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Download report.txt" }));
  expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
  expect(screen.getByRole("button", { name: /Cancel download/ })).toBeEnabled();
  expect(api.cancelDesktopAttachment).not.toHaveBeenCalled();
  await act(async () => pending.resolve(saved));
  expect(screen.getAllByTitle(saved.path)).toHaveLength(1);
  expect(api.saveDesktopAttachment).toHaveBeenCalledOnce();
});

test("drops late results after sign out even when the message has gone away", async () => {
  const pending = pendingSave();
  api.saveDesktopAttachment.mockReturnValueOnce(pending.promise);
  fireEvent.click(showFile());
  act(() => useAuthStore.setState({ accessToken: null, user: null }));
  expect(api.cancelDesktopAttachment).toHaveBeenCalledOnce();
  await act(async () => pending.resolve(saved));
  act(() => useAuthStore.setState({ accessToken: "other", user: { id: "other" } as never }));
  expect(screen.queryByTitle(saved.path)).toBeNull();
});

test("keeps independent downloads on the matching card until its own conversation is revoked", async () => {
  const pending = pendingSave();
  api.saveDesktopAttachment.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(saved);
  fireEvent.click(showFile());
  render(<AttachmentChip attachment={{ url: path.replace("c1", "c2"), content_type: "text/plain", file_name: "second.txt" }} />);
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "Download second.txt" }));
  await act(async () => {});
  act(() => window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: "c1" })));
  await act(async () => pending.resolve(saved));
  expect(api.cancelDesktopAttachment).toHaveBeenCalledOnce();
  const button = screen.getByTitle(saved.path);
  act(() => button.focus());
  act(() => vi.advanceTimersByTime(8000));
  expect(button).toHaveFocus();
  act(() => button.blur());
  act(() => vi.advanceTimersByTime(8000));
  expect(screen.getByTitle(saved.path)).toBeVisible();
  act(() => window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: "c2" })));
  expect(screen.queryByTitle(saved.path)).toBeNull();
});
test("restores a saved file on mount without starting a new transfer, and checks for removal on focus", async () => {
  api.desktopAttachmentStatus.mockResolvedValueOnce({ items: [{ source: path, file: saved }] });
  const { container } = render(<AttachmentChip attachment={{ url: path, content_type: "text/plain", file_name: "report.txt" }} />);
  expect(await within(container).findByText("Downloaded")).toBeVisible();
  fireEvent.click(within(container).getByRole("button", { name: /Preview/ }));
  expect(await screen.findByText("local copy")).toBeVisible();
  expect(api.actOnDesktopAttachment).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
  expect(api.saveDesktopAttachment).not.toHaveBeenCalled();
  api.desktopAttachmentStatus.mockResolvedValueOnce({ items: [{ source: path }] });
  fireEvent(window, new Event("focus"));
  expect(await screen.findByRole("button", { name: "Download report.txt" })).toBeEnabled();
  expect(screen.queryByText("Downloaded")).toBeNull();
});

test("the saved card keeps preview, reveal and explicit re-download in its context menu", async () => {
  api.saveDesktopAttachment.mockResolvedValue(saved);
  fireEvent.click(showFile());
  const card = await screen.findByTitle(saved.path);
  fireEvent.contextMenu(card);
  expect(screen.getByRole("menuitem", { name: "Show in File Explorer" })).toBeVisible();
  fireEvent.click(screen.getByRole("menuitem", { name: "Preview" }));
  expect(await screen.findByText("local copy")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
  expect(api.saveDesktopAttachment).toHaveBeenCalledOnce();
  fireEvent.contextMenu(card);
  fireEvent.click(screen.getByRole("menuitem", { name: "Download again" }));
  expect(api.saveDesktopAttachment).toHaveBeenCalledTimes(2);
});

test("shows actual byte progress without treating receipt of the body as a committed save", async () => {
  vi.useFakeTimers();
  const pending = pendingSave();
  api.saveDesktopAttachment.mockReturnValueOnce(pending.promise);
  api.desktopAttachmentStatus.mockResolvedValue({ items: [{ source: path, received: 32, total: 64 }] });
  fireEvent.click(showFile());
  await act(async () => vi.advanceTimersByTimeAsync(650));
  expect(screen.getByRole("progressbar")).toHaveValue(50);
  expect(screen.queryByText("Downloaded")).toBeNull();
  await act(async () => pending.resolve(saved));
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByText("Downloaded")).toBeVisible();
});

test.each(["download_cancelled", "download_interrupted"])("keeps the previous local file when downloading again ends in %s", async code => {
  api.saveDesktopAttachment.mockResolvedValueOnce(saved).mockRejectedValueOnce({ code });
  fireEvent.click(showFile());
  fireEvent.contextMenu(await screen.findByTitle(saved.path));
  fireEvent.click(screen.getByRole("menuitem", { name: "Download again" }));
  fireEvent.contextMenu(await screen.findByTitle(saved.path));
  fireEvent.click(screen.getByRole("menuitem", { name: "Open file" }));
  expect(api.actOnDesktopAttachment).toHaveBeenCalledWith("receipt", "open");
});

test.each(["preview","video"])("shows transfer progress in the %s download control", async surface => {
  const pending = pendingSave();
  api.saveDesktopAttachment.mockReturnValueOnce(pending.promise);
  if (surface === "preview") {
    showFile();
    fireEvent.click(screen.getByRole("button", { name: /report.txt.*Preview/i }));
    await screen.findByText("report body");
  } else {
    render(<AttachmentChip attachment={{ url: path, content_type: "video/mp4", file_name: "demo.mp4" }} />);
  }
  vi.useFakeTimers();
  api.desktopAttachmentStatus.mockResolvedValue({ items: [{ source: path, received: 256, total: 1024 }] });
  fireEvent.click(screen.getAllByRole("button", { name: /^Download (report.txt|demo.mp4)/ })[0]);
  await act(async () => vi.advanceTimersByTimeAsync(650));
  const control = screen.getAllByRole("button", { name: /Cancel download/ })[0];
  expect(control).toHaveTextContent("25%");
  api.desktopAttachmentStatus.mockResolvedValue({ items: [{ source: path, received: 512 }] });
  await act(async () => vi.advanceTimersByTimeAsync(650));
  expect(control).toHaveTextContent("512 B");
  fireEvent.click(control);
  expect(api.cancelDesktopAttachment).toHaveBeenCalledOnce();
  await act(async () => pending.reject({ code: "download_cancelled" }));
});

test("clicking a downloaded file previews local bytes without launching an app", async () => {
  api.saveDesktopAttachment.mockResolvedValueOnce(saved);
  fireEvent.click(showFile());
  fireEvent.click(await screen.findByTitle(saved.path));
  expect(await screen.findByText("local copy")).toBeVisible();
  expect(api.actOnDesktopAttachment).not.toHaveBeenCalled();
  expect(screen.queryByText("report body")).toBeNull();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Open file" }));
  expect(api.actOnDesktopAttachment).toHaveBeenCalledWith("receipt", "open");
});

test("checks the saved copy on a click before the initial status query finishes", async () => {
  const pending = Promise.withResolvers<{ items: { source: string; file: typeof saved }[] }>();
  api.desktopAttachmentStatus.mockReturnValue(pending.promise);
  showFile();
  fireEvent.click(screen.getByRole("button", { name: /Preview/ }));
  expect(screen.queryByText("report body")).toBeNull();
  await act(async () => pending.resolve({ items: [{ source: path, file: saved }] }));
  expect(await screen.findByText("local copy")).toBeVisible();
  expect(api.previewDesktopAttachment).toHaveBeenCalledWith(path, "receipt", "text", expect.any(AbortSignal));
});

test("an invalidated file falls back to the original preview without launching another app", async () => {
  api.saveDesktopAttachment.mockResolvedValueOnce(saved);
  api.previewDesktopAttachment.mockResolvedValueOnce(new Response(null, { status: 409 }));
  fireEvent.click(showFile());
  fireEvent.click(await screen.findByTitle(saved.path));
  expect(await screen.findByText("report body")).toBeVisible();
  expect(screen.getByRole("button", { name: "Download report.txt" })).toBeEnabled();
  expect(api.actOnDesktopAttachment).not.toHaveBeenCalled();
});

test("a saved unsupported attachment stays inside IM and offers explicit actions", async () => {
  api.desktopAttachmentStatus.mockResolvedValue({ items: [{ source: path, file: { ...saved, file_name: "data.zip", can_open: false } }] });
  render(<AttachmentChip attachment={{ url: path, content_type: "application/zip", file_name: "data.zip" }} />);
  fireEvent.click(await screen.findByTitle(saved.path));
  expect(await screen.findByText(/Preview is unavailable/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Show in File Explorer" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Open file" })).toBeNull();
  expect(api.actOnDesktopAttachment).not.toHaveBeenCalled();
});

test("saved HTML uses the sandbox, bridge and same local source bytes", async () => {
  const html = "<h1>Local file only</h1>";
  api.desktopAttachmentStatus.mockResolvedValue({ items: [{ source: path, file: { ...saved, file_name: "report.html", can_open: false } }] });
  api.previewDesktopAttachment.mockResolvedValueOnce(new Response(html));
  render(<AttachmentChip attachment={{ url: path, content_type: "text/html", file_name: "report.html" }} />);
  fireEvent.click(await screen.findByTitle(saved.path));
  const iframe = await screen.findByTitle("HTML preview: report.html");
  expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
  const src = iframe.getAttribute("srcdoc")!;
  expect(src).toContain("bridge_nonce=");
  expect(src).toContain("connect-src 'none'");
  expect(src.endsWith(html)).toBe(true);
  fireEvent.click(screen.getByRole("tab", { name: "Source" }));
  expect(await screen.findByText(html)).toBeVisible();
  expect(api.previewDesktopAttachment).toHaveBeenCalledOnce();
});
