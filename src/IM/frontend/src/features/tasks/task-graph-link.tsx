import {
  Activity,
  Bot,
  Cpu,
  Laptop,
  Link2,
  ListChecks,
  MessageSquare,
  Plug,
  Shield,
  SlidersHorizontal,
  Sparkles,
  UserCog,
  Users,
  Webhook,
} from "lucide-react";
import { isValidElement, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import { useInRouterContext, useLocation, useNavigate } from "react-router-dom";
import { getDesktopImOrigin } from "../../desktop/desktop-context";
import { useTranslation } from "../../i18n";
import { isLabelJustUrl } from "../chat/components/message-content-policy";
import {
  formatFriendlyInAppLink,
  getPublicImBaseUrl,
  resolveInAppImRoute,
  type InAppImLinkIconKind,
  type ResolvedInAppImRoute,
} from "../navigation/in-app-im-link";
import { useInAppLinkLookup } from "../navigation/use-in-app-link-lookup";

function extractNodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return "";
}

function InAppLinkIcon({ kind }: { kind: InAppImLinkIconKind }) {
  const props = { size: 13, strokeWidth: 2, className: "im-md-link-icon", "aria-hidden": true as const };
  switch (kind) {
    case "message-square":
      return <MessageSquare {...props} />;
    case "list-checks":
      return <ListChecks {...props} />;
    case "bot":
      return <Bot {...props} />;
    case "sliders-horizontal":
      return <SlidersHorizontal {...props} />;
    case "activity":
      return <Activity {...props} />;
    case "webhook":
      return <Webhook {...props} />;
    case "plug":
      return <Plug {...props} />;
    case "laptop":
      return <Laptop {...props} />;
    case "cpu":
      return <Cpu {...props} />;
    case "users":
      return <Users {...props} />;
    case "shield":
      return <Shield {...props} />;
    case "user-cog":
      return <UserCog {...props} />;
    case "sparkles":
      return <Sparkles {...props} />;
    case "link":
      return <Link2 {...props} />;
  }
}

export type TaskGraphLinkProps = ComponentProps<"a"> & {
  node?: unknown;
  /** Optional callback fired right before in-app SPA navigation (e.g. closing a preview modal). */
  onInAppNavigate?: () => void;
  /** Render named `task_detail` links as lightweight inline task tags (`true` by default; `false` in compact system notices). */
  inlineTaskTag?: boolean;
};

/**
 * Unified current-IM in-app link component shared across chat messages, task drawers,
 * Agent Work panels, interactive cards, and attachment Markdown previews.
 *
 * Keeps DOM `href` at the canonical public IM URL (never exposing Desktop `127.0.0.1` loopback),
 * intercepts ordinary left-clicks via React Router `navigate()`, and formats bare current-IM URLs
 * with lightweight friendly labels backed by read-only local cache subscriptions.
 */
export function TaskGraphLink({
  href,
  node: _node,
  onInAppNavigate,
  inlineTaskTag = true,
  children,
  ...props
}: TaskGraphLinkProps) {
  const inRouter = useInRouterContext();
  const desktopImOrigin = getDesktopImOrigin();
  const route = href ? resolveInAppImRoute(href, window.location.href, desktopImOrigin) : null;

  if (!route) {
    return <a {...props} href={href}>{children}</a>;
  }

  const labelText = extractNodeText(children);
  const publicBase = getPublicImBaseUrl(window.location.href, desktopImOrigin);
  const isBare =
    Boolean(labelText.trim()) &&
    (isLabelJustUrl(labelText, href ?? "", window.location.href) ||
      isLabelJustUrl(labelText, route.canonicalHref, publicBase));

  if (inRouter) {
    return (
      <RoutedInAppLink
        {...props}
        route={route}
        isBare={isBare}
        inlineTaskTag={inlineTaskTag}
        onInAppNavigate={onInAppNavigate}
      >
        {children}
      </RoutedInAppLink>
    );
  }

  return (
    <InAppLinkAnchor {...props} route={route} isBare={isBare} inlineTaskTag={inlineTaskTag}>
      {children}
    </InAppLinkAnchor>
  );
}

function RoutedInAppLink({
  route,
  isBare,
  inlineTaskTag,
  onClick,
  onInAppNavigate,
  children,
  ...props
}: ComponentProps<"a"> & {
  route: ResolvedInAppImRoute;
  isBare: boolean;
  inlineTaskTag: boolean;
  onInAppNavigate?: () => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    onInAppNavigate?.();
    if (route.hasMessageLocation) {
      navigate(route.appPath, {
        state: { sourceReturnUrl: `${location.pathname}${location.search}` },
      });
    } else {
      navigate(route.appPath);
    }
  };

  return (
    <InAppLinkAnchor {...props} route={route} isBare={isBare} inlineTaskTag={inlineTaskTag} onClick={handleClick}>
      {children}
    </InAppLinkAnchor>
  );
}

function InAppLinkAnchor({
  route,
  isBare,
  inlineTaskTag,
  className,
  title,
  target: _target,
  rel: _rel,
  children,
  ...props
}: ComponentProps<"a"> & {
  route: ResolvedInAppImRoute;
  isBare: boolean;
  inlineTaskTag: boolean;
}) {
  const { t } = useTranslation();
  const lookup = useInAppLinkLookup();

  if (!isBare) {
    if (route.kind === "task_detail" && inlineTaskTag) {
      const taskClassName = [className, "im-md-link", "im-task-inline-tag"]
        .filter(Boolean)
        .join(" ");
      return (
        <a
          {...props}
          href={route.canonicalHref}
          className={taskClassName}
          title={title}
          data-in-app-route={route.kind}
          data-task-inline-tag="true"
        >
          <span
            className="im-task-inline-tag-prefix"
            aria-hidden="true"
            data-clipboard-exclude="true"
          >
            <ListChecks size={13} strokeWidth={2} className="im-task-inline-tag-icon" />
            <span className="im-task-inline-tag-kind">{t("tasks.inlineTagLabel")}</span>
            <span className="im-task-inline-tag-sep">·</span>
          </span>
          <span className="im-task-inline-tag-title">{children}</span>
        </a>
      );
    }
    return (
      <a
        {...props}
        href={route.canonicalHref}
        className={className}
        title={title}
      >
        {children}
      </a>
    );
  }

  const friendly = formatFriendlyInAppLink(route, lookup, t);
  const mergedClassName = [className, "im-md-link", "im-md-link--in-app"]
    .filter(Boolean)
    .join(" ");

  return (
    <a
      {...props}
      href={route.canonicalHref}
      className={mergedClassName}
      title={title ?? route.canonicalHref}
      data-im-bare-url={route.canonicalHref}
      data-in-app-route={route.kind}
    >
      <InAppLinkIcon kind={friendly.icon} />
      <span className="im-md-link-label">{friendly.label}</span>
    </a>
  );
}
