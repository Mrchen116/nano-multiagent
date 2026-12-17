import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { AttachmentChip } from "./attachment-chip";

const api = vi.hoisted(() => ({
  saveDesktopAttachment: vi.fn(),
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
  useAuthStore.setState({ accessToken: "token", user: { id: "self" } as never });
  api.actOnDesktopAttachment.mockResolvedValue(undefined);
  api.cancelDesktopAttachment.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.resetAllMocks();
});

test("only a committed save offers the actual destination and receipt-bound actions", async () => {
  const pending = pendingSave();
  api.saveDesktopAttachment.mockReturnValueOnce(pending.promise);
  fireEvent.click(showFile());
  expect(await screen.findByText(/Downloading/)).toBeVisible();
  expect(screen.queryByText(saved.path)).toBeNull();
  await act(async () => pending.resolve(saved));
  expect(screen.getByText(saved.path)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Show in File Explorer" }));
  expect(api.actOnDesktopAttachment).toHaveBeenCalledWith("receipt", "reveal");
  const open = await screen.findByRole("button", { name: "Open file" });
  await waitFor(() => expect(open).toBeEnabled());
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
  expect(await screen.findByText(saved.path)).toBeVisible();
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
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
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
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await act(async () => pending.resolve(saved));
  expect(screen.getByText(saved.path)).toBeVisible();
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
  expect(screen.queryByText(saved.path)).toBeNull();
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
  expect(await screen.findByText("D:/Downloads/" + target)).toBeVisible();
  expect(api.saveDesktopAttachment).toHaveBeenCalledWith(expect.objectContaining({ path, file_name: target }));
});
