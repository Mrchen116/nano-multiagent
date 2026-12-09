import { createContext, type ReactNode } from "react";

export interface InteractiveLinkRenderProps {
  href: string;
  children: ReactNode;
  showExternalArrow?: boolean;
}

export type InteractiveLinkRenderer = (props: InteractiveLinkRenderProps) => ReactNode;

/**
 * Optional host link renderer for interactive card `Link` and `Markdown` elements.
 *
 * Defaults to `null` so sandboxed bundles without a host provider (such as the iOS `WKWebView`
 * bundle in `src/ios-interactive/main.tsx`) retain native `<a target="_blank" rel="noopener noreferrer">`.
 */
export const InteractiveLinkContext = createContext<InteractiveLinkRenderer | null>(null);
