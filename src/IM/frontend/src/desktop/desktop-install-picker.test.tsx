import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OnboardingState } from "../features/onboarding/onboarding-api";
import { setLanguage } from "../i18n";
import { DesktopDualInstallPicker } from "./desktop-install-picker";

const DUAL_DESKTOP_INSTALL: OnboardingState["install"] = {
  available: true,
  origin: "https://im.example",
  command: "curl -fsSL 'https://im.example/install.sh' -o /tmp/nano-install.sh && bash /tmp/nano-install.sh",
  script_url: "https://im.example/install.sh",
  windows_x64: {
    download_url: "https://im.example/Crewden-Setup-x64.exe",
    connect_url: "crewden://connect?origin=https%3A%2F%2Fim.example",
  },
  desktop_darwin_arm64: {
    download_url: "https://im.example/Crewden-Desktop-arm64.dmg",
    connect_url: "crewden-desktop://connect?origin=https%3A%2F%2Fim.example",
    version: "2.9.0",
    macos_distribution: "unnotarized",
  },
  desktop_win32_x64: {
    download_url: "https://im.example/Crewden-Desktop-Setup-x64.exe",
    connect_url: "crewden-desktop://connect?origin=https%3A%2F%2Fim.example",
    version: "2.9.0",
  },
};

describe("DesktopDualInstallPicker download/launch phase transitions", () => {
  beforeEach(() => {
    setLanguage("zh");
  });

  it("enters downloaded phase on Windows installer click before claiming launched, then transitions on connect and back on redownload", async () => {
    const user = userEvent.setup();
    const onStart = vi.fn();

    render(
      <DesktopDualInstallPicker
        install={DUAL_DESKTOP_INSTALL}
        onRecheck={vi.fn()}
        onStartDesktopOrWindows={onStart}
        renderUnixHeadless={() => <div data-testid="unix-headless-slot">Unix CLI</div>}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Windows 10 \/ 11/ }));
    expect(screen.getByRole("heading", { name: "安装并打开 Crewden Desktop" })).toBeInTheDocument();

    const downloadLink = screen.getByRole("link", { name: "下载 Crewden Desktop (Windows x64)" });
    downloadLink.addEventListener("click", (e) => e.preventDefault());
    await user.click(downloadLink);

    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole("heading", { name: "安装包已开始下载" })).toBeInTheDocument();
    expect(screen.getByText(/\.exe/)).toBeInTheDocument();
    expect(screen.queryByText("已在 Crewden Desktop 中发起连接")).not.toBeInTheDocument();

    const connectAfterInstall = screen.getByRole("link", { name: "安装完成，打开 Crewden Desktop 连接" });
    expect(connectAfterInstall).toHaveAttribute(
      "href",
      "crewden-desktop://connect?origin=https%3A%2F%2Fim.example",
    );
    const redownloadFromDownloaded = screen.getByRole("link", { name: "重新下载安装包" });
    expect(redownloadFromDownloaded).toHaveAttribute(
      "href",
      "https://im.example/Crewden-Desktop-Setup-x64.exe",
    );

    // Clicking connect transitions to launched phase
    connectAfterInstall.addEventListener("click", (e) => e.preventDefault());
    await user.click(connectAfterInstall);

    expect(onStart).toHaveBeenCalledTimes(2);
    expect(onStart).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole("heading", { name: "已在 Crewden Desktop 中发起连接" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "重新打开 Desktop" })).toHaveAttribute(
      "href",
      "crewden-desktop://connect?origin=https%3A%2F%2Fim.example",
    );

    // Clicking redownload from launched returns to downloaded phase
    const redownloadFromLaunched = screen.getByRole("link", { name: "重新下载安装包" });
    redownloadFromLaunched.addEventListener("click", (e) => e.preventDefault());
    await user.click(redownloadFromLaunched);

    expect(onStart).toHaveBeenCalledTimes(3);
    expect(onStart).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole("heading", { name: "安装包已开始下载" })).toBeInTheDocument();
    expect(screen.queryByText("已在 Crewden Desktop 中发起连接")).not.toBeInTheDocument();
  });

  it("keeps macOS install guide visible in downloaded phase without claiming launched", async () => {
    const user = userEvent.setup();
    const onStart = vi.fn();

    render(
      <DesktopDualInstallPicker
        install={DUAL_DESKTOP_INSTALL}
        onRecheck={vi.fn()}
        onStartDesktopOrWindows={onStart}
        renderUnixHeadless={() => <div data-testid="unix-headless-slot">Unix CLI</div>}
      />,
    );

    await user.click(screen.getByRole("button", { name: "macOS" }));
    const downloadLink = screen.getByRole("link", { name: "下载 Crewden Desktop (Apple Silicon)" });
    downloadLink.addEventListener("click", (e) => e.preventDefault());
    await user.click(downloadLink);

    expect(onStart).toHaveBeenCalledWith(false);
    expect(screen.getByRole("heading", { name: "安装包已开始下载" })).toBeInTheDocument();
    expect(screen.getByText(/\.dmg/)).toBeInTheDocument();
    expect(screen.queryByText("已在 Crewden Desktop 中发起连接")).not.toBeInTheDocument();

    // MacInstallGuide trigger remains visible and interactive in downloaded phase
    const guideButton = screen.getByRole("button", { name: "安装说明" });
    expect(guideButton).toBeInTheDocument();
    await user.click(guideButton);
    expect(screen.getByRole("dialog", { name: "Mac 安装说明" })).toBeInTheDocument();
  });

  it("enters launched phase immediately when clicking already-installed connect link from initial phase", async () => {
    const user = userEvent.setup();
    const onStart = vi.fn();

    render(
      <DesktopDualInstallPicker
        install={DUAL_DESKTOP_INSTALL}
        onRecheck={vi.fn()}
        onStartDesktopOrWindows={onStart}
        renderUnixHeadless={() => <div data-testid="unix-headless-slot">Unix CLI</div>}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Windows 10 \/ 11/ }));
    const directConnect = screen.getByRole("link", { name: "已安装，在桌面端打开" });
    directConnect.addEventListener("click", (e) => e.preventDefault());
    await user.click(directConnect);

    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole("heading", { name: "已在 Crewden Desktop 中发起连接" })).toBeInTheDocument();
  });

  it("resets desktopPhase back to initial when switching OS tab or installation entry", async () => {
    const user = userEvent.setup();

    render(
      <DesktopDualInstallPicker
        install={DUAL_DESKTOP_INSTALL}
        onRecheck={vi.fn()}
        renderUnixHeadless={() => <div data-testid="unix-headless-slot">Unix CLI</div>}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Windows 10 \/ 11/ }));
    const winDownload = screen.getByRole("link", { name: "下载 Crewden Desktop (Windows x64)" });
    winDownload.addEventListener("click", (e) => e.preventDefault());
    await user.click(winDownload);
    expect(screen.getByRole("heading", { name: "安装包已开始下载" })).toBeInTheDocument();

    // Switching install entry to headless and back to desktop resets phase to initial
    await user.click(screen.getByRole("button", { name: /仅装轻量后台节点/ }));
    await user.click(screen.getByRole("button", { name: /下载完整 Desktop 客户端/ }));
    expect(screen.getByRole("heading", { name: "安装并打开 Crewden Desktop" })).toBeInTheDocument();

    // Enter downloaded phase again, then switch OS tab to macOS -> resets to initial
    const winDownload2 = screen.getByRole("link", { name: "下载 Crewden Desktop (Windows x64)" });
    winDownload2.addEventListener("click", (e) => e.preventDefault());
    await user.click(winDownload2);
    expect(screen.getByRole("heading", { name: "安装包已开始下载" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "macOS" }));
    expect(screen.getByRole("heading", { name: "安装并打开 Crewden Desktop" })).toBeInTheDocument();
  });

  it("renders English downloaded-phase guidance when locale is en", async () => {
    setLanguage("en");
    const user = userEvent.setup();

    render(
      <DesktopDualInstallPicker
        install={DUAL_DESKTOP_INSTALL}
        onRecheck={vi.fn()}
        renderUnixHeadless={() => <div data-testid="unix-headless-slot">Unix CLI</div>}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Windows 10 \/ 11/ }));
    const downloadLink = screen.getByRole("link", { name: "Download Crewden Desktop (Windows x64)" });
    downloadLink.addEventListener("click", (e) => e.preventDefault());
    await user.click(downloadLink);

    expect(screen.getByRole("heading", { name: "Installer download started" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Finished installing? Open Crewden Desktop" })).toBeInTheDocument();
    expect(screen.queryByText("Connecting in Crewden Desktop")).not.toBeInTheDocument();
  });
});
