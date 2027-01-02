import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { auditCssScopeContracts, walkFrontendFiles, type SourceFile } from "../test/css-scope-audit";

const ROOT_SRC = resolve(__dirname, "..");

describe("frontend CSS scope contract", () => {
  it("has zero split-scope or orphaned ancestor-scoped control classes across src/IM/frontend/src", () => {
    const cssFiles = walkFrontendFiles(ROOT_SRC, ".css");
    const tsxFiles = walkFrontendFiles(ROOT_SRC, ".tsx");
    expect(cssFiles.length).toBeGreaterThan(20);
    expect(tsxFiles.length).toBeGreaterThan(50);
    expect(auditCssScopeContracts(cssFiles, tsxFiles)).toEqual([]);
  });

  it("catches the pre-bugfix-1249 split-scope .im-settings-action regression", () => {
    const legacyCss: SourceFile[] = [
      {
        path: "features/settings/agents/agent-settings.css",
        content: `
          .im-agent-settings :is(.im-btn, .im-settings-action) {
            min-height: 32px;
            padding: 5px 11px;
            font-size: 13px;
          }
          .im-settings-action { border: 1px solid #ddd; background: #fff; color: #222; cursor: pointer; }
        `,
      },
    ];
    const tsx: SourceFile[] = [
      {
        path: "features/settings/agents/personal-agent-entry.tsx",
        content: `
          export function PersonalAgentEntry() {
            return <button type="button" className="im-settings-action agents-pa-create-btn">Create</button>;
          }
        `,
      },
    ];

    expect(auditCssScopeContracts(legacyCss, tsx)).toEqual([
      expect.objectContaining({ kind: "split-scope-control", className: "im-settings-action" }),
    ]);
  });

  it("catches orphaned .desktop-proxy-inline-btn even when a bare :focus-visible rule exists", () => {
    const legacyCss: SourceFile[] = [
      {
        path: "desktop/desktop-proxy-fields.css",
        content: `
          .desktop-proxy-fields .desktop-proxy-inline-btn,
          .model-services button.desktop-proxy-inline-btn {
            border: 0;
            padding: 2px 4px;
            font-size: 12px;
            color: var(--im-action);
            cursor: pointer;
          }
          .desktop-proxy-inline-btn:focus-visible {
            outline: 2px solid var(--im-action);
            outline-offset: 2px;
          }
        `,
      },
    ];
    const tsx: SourceFile[] = [
      {
        path: "desktop/desktop-proxy-fields.tsx",
        content: `
          export function DesktopProxyFields() {
            return <div className="desktop-proxy-fields"><button type="button" className="desktop-proxy-inline-btn">Clear</button></div>;
          }
        `,
      },
      {
        path: "desktop/desktop-network-proxy-dialog.tsx",
        content: `
          import { DesktopProxyFields } from './desktop-proxy-fields';
          export function DesktopNetworkProxyDialog() {
            return (
              <div className="dnp-dialog-content">
                <div className="dnp-editor">
                  <DesktopProxyFields />
                  <button type="button" className="desktop-proxy-inline-btn danger">Clear</button>
                </div>
              </div>
            );
          }
        `,
      },
    ];

    expect(auditCssScopeContracts(legacyCss, tsx)).toEqual([
      expect.objectContaining({ kind: "orphaned-scoped-control", className: "desktop-proxy-inline-btn" }),
    ]);
  });

  it("does not bleed external imports into relative imports or ignore project-defined group-* classes", () => {
    const css: SourceFile[] = [
      {
        path: "features/demo/child.css",
        content: `
          .child-scope .group-custom-btn { padding: 4px 8px; border: 1px solid #ccc; }
          .outer-scope .inner-scope .nested-btn { padding: 4px 8px; border: 1px solid #ccc; }
        `,
      },
    ];
    const tsx: SourceFile[] = [
      {
        path: "features/demo/child.tsx",
        content: `
          export function Child() {
            return <div className="child-scope"><button type="button" className="group-custom-btn">ok</button></div>;
          }
        `,
      },
      {
        path: "features/demo/host.tsx",
        content: `
          import { Modal } from "external-ui";
          import "./side-effect.css";
          import { Child } from "./child";
          export function Host() {
            return (
              <Modal>
                <div className="outer-scope">
                  <Child />
                  <button type="button" className="group-custom-btn">orphan-group</button>
                  <button type="button" className="nested-btn">missing-inner-scope</button>
                </div>
              </Modal>
            );
          }
        `,
      },
    ];

    expect(auditCssScopeContracts(css, tsx)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "orphaned-scoped-control", className: "group-custom-btn" }),
        expect.objectContaining({ kind: "orphaned-scoped-control", className: "nested-btn" }),
      ]),
    );
  });

  it("allows valid bare controls with scoped overrides and ancestor-scoped controls mounted inside their host", () => {
    const css: SourceFile[] = [
      {
        path: "styles/global.css",
        content: `.im-btn { padding: 0.55rem 0.85rem; border-radius: 8px; cursor: pointer; }`,
      },
      {
        path: "features/settings/agents/agent-settings.css",
        content: `
          .im-agent-settings .im-btn { padding: 5px 11px; min-height: 32px; font-size: 13px; }
          .im-agent-settings-rail .im-settings-create { padding: 4px 7px; font-size: 12px; }
        `,
      },
    ];
    const tsx: SourceFile[] = [
      {
        path: "features/settings/agents/agents-rail-desktop.tsx",
        content: `
          export function AgentsRailDesktop() {
            return (
              <aside className="im-agent-settings-rail">
                <a className="im-settings-create" href="/new">New</a>
                <button type="button" className="im-btn">Action</button>
              </aside>
            );
          }
        `,
      },
    ];

    expect(auditCssScopeContracts(css, tsx)).toEqual([]);
  });

  it("keeps .desktop-proxy-inline-btn self-contained inside .dnp-editor without .desktop-proxy-fields or .model-services", () => {
    const cssText = readFileSync(resolve(ROOT_SRC, "desktop/desktop-proxy-fields.css"), "utf8");
    const styleEl = document.createElement("style");
    styleEl.textContent = cssText;
    const host = document.createElement("div");
    host.className = "dnp-dialog-content";
    host.innerHTML = `
      <div class="dnp-editor">
        <div class="dnp-system-auth-box">
          <button type="button" class="desktop-proxy-inline-btn">Undo clear</button>
          <button type="button" class="desktop-proxy-inline-btn danger">Clear saved password</button>
        </div>
      </div>
    `;
    document.head.appendChild(styleEl);
    document.body.appendChild(host);

    try {
      const [undoBtn, clearBtn] = Array.from(host.querySelectorAll("button"));
      expect(undoBtn.closest(".desktop-proxy-fields")).toBeNull();
      expect(undoBtn.closest(".model-services")).toBeNull();

      const undoStyle = window.getComputedStyle(undoBtn);
      expect(undoStyle.padding).toBe("2px 4px");
      expect(undoStyle.fontSize).toBe("12px");
      expect(undoStyle.fontWeight).toBe("600");
      expect(undoStyle.cursor).toBe("pointer");

      const clearStyle = window.getComputedStyle(clearBtn);
      expect(clearStyle.color).toBe("rgb(180, 35, 24)");
      expect(clearStyle.cursor).toBe("pointer");
    } finally {
      host.remove();
      styleEl.remove();
    }
  });
});
