import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDesktopBootContextForTest } from "../../../../desktop/desktop-context";
import { setLanguage } from "../../../../i18n";
import { SoloDockerExportDialog } from "../solo-docker-export-dialog";

describe("SoloDockerExportDialog", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setLanguage("zh");
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:18011",
      contextEpoch: 1,
      platform: "win32-x64",
      workspaceMode: "solo",
      storageKey: "solo://local",
      soloAvailable: true,
      soloStartupState: "ready",
    });
  });

  afterEach(() => {
    setDesktopBootContextForTest(undefined);
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("omits the degraded-ACL security notice on protected NTFS exports", async () => {
    globalThis.fetch = vi.fn(async () =>
      Response.json({
        ok: true,
        archive_path: "C:\\Users\\alice\\AppData\\Local\\Crewden\\exports\\crewden-im-migration-20261228.tar.gz",
        file_name: "crewden-im-migration-20261228.tar.gz",
        size_bytes: 20480,
        admin_username: "founder",
        public_url: "https://im.team.example.com",
      }),
    ) as typeof fetch;

    const user = userEvent.setup();
    render(<SoloDockerExportDialog open onClose={() => {}} />);
    await user.type(screen.getByTestId("docker-export-username-input"), "founder");
    await user.type(screen.getByTestId("docker-export-password-input"), "StrongPass123!");
    await user.type(screen.getByTestId("docker-export-public-url-input"), "https://im.team.example.com");
    await user.click(screen.getByTestId("docker-export-submit-btn"));

    await screen.findByTestId("docker-export-success-view");
    expect(screen.queryByTestId("docker-export-security-notice")).toBeNull();
  });

  it("renders a clear security cleanup notice in Chinese and English when exported to a non-NTFS volume", async () => {
    const noticeText =
      "已导出到目标目录；该存储位置不支持 NTFS 私有权限隔离，迁移包内含完整历史数据与会话密钥，部署完成后请及时删除。";
    globalThis.fetch = vi.fn(async () =>
      Response.json({
        ok: true,
        archive_path: "E:\\crewden-im-migration-20261228.tar.gz",
        file_name: "crewden-im-migration-20261228.tar.gz",
        size_bytes: 20480,
        admin_username: "founder",
        public_url: "https://im.team.example.com",
        security_notice: noticeText,
      }),
    ) as typeof fetch;

    const user = userEvent.setup();
    const { unmount } = render(<SoloDockerExportDialog open onClose={() => {}} />);
    await user.type(screen.getByTestId("docker-export-username-input"), "founder");
    await user.type(screen.getByTestId("docker-export-password-input"), "StrongPass123!");
    await user.type(screen.getByTestId("docker-export-public-url-input"), "https://im.team.example.com");
    await user.click(screen.getByTestId("docker-export-submit-btn"));

    const zhNotice = await screen.findByTestId("docker-export-security-notice");
    expect(zhNotice).toHaveAttribute("role", "status");
    expect(zhNotice).toHaveTextContent(noticeText);
    unmount();

    setLanguage("en");
    render(<SoloDockerExportDialog open onClose={() => {}} />);
    await user.type(screen.getByTestId("docker-export-username-input"), "founder");
    await user.type(screen.getByTestId("docker-export-password-input"), "StrongPass123!");
    await user.type(screen.getByTestId("docker-export-public-url-input"), "https://im.team.example.com");
    await user.click(screen.getByTestId("docker-export-submit-btn"));

    const enNotice = await screen.findByTestId("docker-export-security-notice");
    expect(enNotice).toHaveTextContent("does not support Windows NTFS private permissions");
  });

  it("preserves user input and in-flight export state across 15s soloNetwork poll updates", async () => {
    let resolveExport!: (res: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveExport = resolve;
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const baseNet = {
      lan_enabled: true,
      lan_origins: ["http://192.168.1.25:18011"],
      primary_lan_origin: "http://192.168.1.25:18011",
      tailscale_installed: true,
      tailscale_running: true,
      tailscale_enabled: true,
      tailscale_dns_name: "host.tail99.ts.net",
      tailscale_origin: "https://host.tail99.ts.net",
      tailscale_error: null,
      active_share_origin: "https://host.tail99.ts.net",
    };

    const user = userEvent.setup();
    const { rerender } = render(
      <SoloDockerExportDialog open onClose={() => {}} currentUsername="founder" soloNetwork={baseNet} />,
    );

    const urlInput = screen.getByTestId("docker-export-public-url-input");
    const passwordInput = screen.getByTestId("docker-export-password-input");
    expect(urlInput).toHaveValue("https://host.tail99.ts.net");

    await user.clear(urlInput);
    await user.type(urlInput, "https://im.custom-team.example.com");
    await user.type(passwordInput, "StrongPass123!");

    // Background 15s network poll reports a different Tailscale origin while dialog is open.
    rerender(
      <SoloDockerExportDialog
        open
        onClose={() => {}}
        currentUsername="founder"
        soloNetwork={{
          ...baseNet,
          tailscale_origin: "https://host-new.tail99.ts.net",
          active_share_origin: "https://host-new.tail99.ts.net",
        }}
      />,
    );

    expect(urlInput).toHaveValue("https://im.custom-team.example.com");
    expect(passwordInput).toHaveValue("StrongPass123!");

    // Start export; another background poll mid-flight must NOT clear exporting or allow duplicate submits.
    await user.click(screen.getByTestId("docker-export-submit-btn"));
    expect(screen.getByTestId("docker-export-submit-btn")).toBeDisabled();

    rerender(
      <SoloDockerExportDialog
        open
        onClose={() => {}}
        currentUsername="founder"
        soloNetwork={{
          ...baseNet,
          tailscale_enabled: false,
          tailscale_origin: null,
          active_share_origin: "http://192.168.1.25:18011",
        }}
      />,
    );
    expect(screen.getByTestId("docker-export-submit-btn")).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveExport(
      Response.json({
        ok: true,
        archive_path: "C:\\exports\\crewden-im-migration-20261229-a1b2c3d4.tar.gz",
        file_name: "crewden-im-migration-20261229-a1b2c3d4.tar.gz",
        size_bytes: 4096,
        admin_username: "founder",
        public_url: "https://im.custom-team.example.com",
      }),
    );

    const successView = await screen.findByTestId("docker-export-success-view");
    expect(successView).toHaveTextContent("crewden-im-migration-20261229-a1b2c3d4.tar.gz");
  });

  it("applies late initial prefill only when field is untouched and empty, without wiping password", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <SoloDockerExportDialog open onClose={() => {}} currentUsername="local" soloNetwork={null} />,
    );

    await user.type(screen.getByTestId("docker-export-password-input"), "StrongPass123!");

    rerender(
      <SoloDockerExportDialog
        open
        onClose={() => {}}
        currentUsername="founder"
        soloNetwork={{
          lan_enabled: false,
          lan_origins: [],
          primary_lan_origin: null,
          tailscale_installed: true,
          tailscale_running: true,
          tailscale_enabled: true,
          tailscale_dns_name: "host.tail99.ts.net",
          tailscale_origin: "https://host.tail99.ts.net",
          tailscale_error: null,
          active_share_origin: "https://host.tail99.ts.net",
        }}
      />,
    );

    expect(screen.getByTestId("docker-export-username-input")).toHaveValue("founder");
    expect(screen.getByTestId("docker-export-public-url-input")).toHaveValue("https://host.tail99.ts.net");
    expect(screen.getByTestId("docker-export-password-input")).toHaveValue("StrongPass123!");
  });

  it("ignores late completion or error from stale Export A after dialog reopens and runs Export B", async () => {
    const resolvers: Array<(res: Response) => void> = [];
    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        }),
    ) as unknown as typeof fetch;

    const user = userEvent.setup();
    const { rerender } = render(<SoloDockerExportDialog open onClose={() => {}} />);

    // Start Export A.
    await user.type(screen.getByTestId("docker-export-username-input"), "founderA");
    await user.type(screen.getByTestId("docker-export-password-input"), "StrongPass123!");
    await user.type(screen.getByTestId("docker-export-public-url-input"), "https://a.example.com");
    await user.click(screen.getByTestId("docker-export-submit-btn"));
    expect(resolvers).toHaveLength(1);

    // Close and reopen dialog, then start Export B.
    rerender(<SoloDockerExportDialog open={false} onClose={() => {}} />);
    rerender(<SoloDockerExportDialog open onClose={() => {}} />);

    await user.type(screen.getByTestId("docker-export-username-input"), "founderB");
    await user.type(screen.getByTestId("docker-export-password-input"), "StrongPass456!");
    await user.type(screen.getByTestId("docker-export-public-url-input"), "https://b.example.com");
    await user.click(screen.getByTestId("docker-export-submit-btn"));
    expect(resolvers).toHaveLength(2);

    // Export B completes first.
    resolvers[1](
      Response.json({
        ok: true,
        archive_path: "C:\\exports\\crewden-im-migration-exportB.tar.gz",
        file_name: "crewden-im-migration-exportB.tar.gz",
        size_bytes: 8192,
        admin_username: "founderB",
        public_url: "https://b.example.com",
      }),
    );
    const successView = await screen.findByTestId("docker-export-success-view");
    expect(successView).toHaveTextContent("crewden-im-migration-exportB.tar.gz");

    // Stale Export A resolves late — must be completely ignored!
    resolvers[0](
      Response.json({
        ok: true,
        archive_path: "C:\\exports\\crewden-im-migration-exportA.tar.gz",
        file_name: "crewden-im-migration-exportA.tar.gz",
        size_bytes: 1024,
        admin_username: "founderA",
        public_url: "https://a.example.com",
      }),
    );
    await Promise.resolve();
    expect(screen.getByTestId("docker-export-success-view")).toHaveTextContent(
      "crewden-im-migration-exportB.tar.gz",
    );
    expect(screen.getByTestId("docker-export-success-view")).not.toHaveTextContent(
      "crewden-im-migration-exportA.tar.gz",
    );
  });
});
