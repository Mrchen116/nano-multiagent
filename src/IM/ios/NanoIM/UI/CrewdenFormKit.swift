import SwiftUI

extension NanoTheme {
    /// Warm butter tint from `Assets.xcassets/Butter.colorset`, adapted for light and dark modes.
    static let butter = Color("Butter")
}
/// Stable soft character backdrop keyed to an assistant identity and selected portrait variant.
func assistantPaper(_ id: String, _ selected: Int?) -> Color {
    let variant = selected.flatMap { (0..<24).contains($0) ? $0 : nil } ?? PortraitPreview.defaultVariant(for: id)
    return variant % 6 == 0 ? NanoTheme.softAccent : [Color.mint, .mint, .blue, .orange, .pink, .yellow][variant % 6].opacity(0.12)
}

// MARK: - Page & Section Containers
/// Compact scrollable page container replacing stock SwiftUI `Form` and `.insetGrouped` `List`.
struct CrewdenFormPage<Content: View, Footer: View>: View {
    private let spacing: CGFloat
    private let content: Content
    private let footer: Footer

    init(
        spacing: CGFloat = 12,
        @ViewBuilder content: () -> Content,
        @ViewBuilder footer: () -> Footer
    ) {
        self.spacing = spacing
        self.content = content()
        self.footer = footer()
    }

    init(
        spacing: CGFloat = 12,
        @ViewBuilder content: () -> Content
    ) where Footer == EmptyView {
        self.spacing = spacing
        self.content = content()
        self.footer = EmptyView()
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: spacing) {
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 24)
        }
        .background(NanoTheme.canvas)
        .foregroundStyle(NanoTheme.ink)
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            footer
        }
    }
}

/// Compact rounded card grouping used in place of stock `Form` `Section`s.
struct CrewdenSection<Content: View>: View {
    let title: String?
    let trailing: String?
    let footer: String?
    let contentPadding: EdgeInsets
    private let content: Content

    init(
        _ title: String? = nil,
        trailing: String? = nil,
        footer: String? = nil,
        contentPadding: EdgeInsets = EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0),
        @ViewBuilder content: () -> Content
    ) {
        self.title = title
        self.trailing = trailing
        self.footer = footer
        self.contentPadding = contentPadding
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if title != nil || trailing != nil {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if let title {
                        Text(title)
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(NanoTheme.muted)
                            .accessibilityAddTraits(.isHeader)
                    }
                    Spacer(minLength: 4)
                    if let trailing {
                        Text(trailing)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(NanoTheme.muted)
                    }
                }
                .padding(.horizontal, 4)
            }
            VStack(alignment: .leading, spacing: 0) {
                content
            }
            .padding(contentPadding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(NanoTheme.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(NanoTheme.border, lineWidth: 1)
            }
            if let footer, !footer.isEmpty {
                Text(footer)
                    .font(.caption)
                    .foregroundStyle(NanoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 4)
            }
        }
    }
}

/// Hairline separator inset inside a `CrewdenSection`.
struct CrewdenDivider: View {
    var inset: CGFloat = 14
    var body: some View {
        Rectangle()
            .fill(NanoTheme.border.opacity(0.85))
            .frame(height: 0.5)
            .padding(.leading, inset)
    }
}

/// Soft-tinted identity or summary hero card for top-of-page focal content.
struct CrewdenHeroCard<Content: View>: View {
    let tint: Color
    private let content: Content

    init(
        tint: Color = NanoTheme.softAccent.opacity(0.65),
        @ViewBuilder content: () -> Content
    ) {
        self.tint = tint
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            content
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(NanoTheme.border.opacity(0.55), lineWidth: 1)
        }
    }
}

// MARK: - Icon Badges & Status Pills

/// Disciplined three-tone semantic palette (plus status variants) for row icons.
enum CrewdenIconTone {
    case brand
    case warm
    case neutral
    case danger
    case success

    var foreground: Color {
        switch self {
        case .brand: NanoTheme.accent
        case .warm: NanoTheme.warmText
        case .neutral: NanoTheme.muted
        case .danger: NanoTheme.dangerText
        case .success: NanoTheme.successText
        }
    }

    var background: Color {
        switch self {
        case .brand: NanoTheme.softAccent
        case .warm: NanoTheme.warmBackground
        case .neutral: NanoTheme.canvas
        case .danger: NanoTheme.dangerBackground
        case .success: NanoTheme.successBackground
        }
    }
}

/// Compact rounded icon badge that adds visual warmth without rainbow clutter.
struct CrewdenIconBadge: View {
    let symbol: String
    var tone: CrewdenIconTone = .brand
    var size: CGFloat = 28

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: size * 0.48, weight: .semibold))
            .foregroundStyle(tone.foreground)
            .frame(width: size, height: size)
            .background(tone.background, in: RoundedRectangle(cornerRadius: size * 0.28, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// Compact capsule badge for online status, scope tags, or custom overrides.
struct CrewdenStatusPill: View {
    let text: String
    var tone: CrewdenIconTone = .neutral
    var dot: Color? = nil

    var body: some View {
        HStack(spacing: 4) {
            if let dot {
                Circle().fill(dot).frame(width: 6, height: 6)
            }
            Text(text)
                .font(.caption2.weight(.semibold))
                .lineLimit(1)
        }
        .foregroundStyle(tone.foreground)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(tone.background, in: Capsule())
    }
}

// MARK: - Compact Rows

/// General compact row inside a `CrewdenSection`, adapting to accessibility text sizes.
struct CrewdenRow<Trailing: View>: View {
    let title: String
    let subtitle: String?
    let symbol: String?
    let tone: CrewdenIconTone
    private let trailing: Trailing
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    init(
        _ title: String,
        subtitle: String? = nil,
        symbol: String? = nil,
        tone: CrewdenIconTone = .brand,
        @ViewBuilder trailing: () -> Trailing
    ) {
        self.title = title
        self.subtitle = subtitle
        self.symbol = symbol
        self.tone = tone
        self.trailing = trailing()
    }

    init(
        _ title: String,
        subtitle: String? = nil,
        symbol: String? = nil,
        tone: CrewdenIconTone = .brand
    ) where Trailing == EmptyView {
        self.title = title
        self.subtitle = subtitle
        self.symbol = symbol
        self.tone = tone
        self.trailing = EmptyView()
    }

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 6) {
                    leadingBlock
                    trailing
                }
            } else {
                HStack(alignment: .center, spacing: 10) {
                    leadingBlock
                    Spacer(minLength: 8)
                    trailing
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }

    private var leadingBlock: some View {
        HStack(alignment: subtitle == nil ? .center : .top, spacing: 10) {
            if let symbol {
                CrewdenIconBadge(symbol: symbol, tone: tone)
                    .padding(.top, subtitle == nil ? 0 : 1)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(NanoTheme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(NanoTheme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}

/// Compact navigation row label with optional detail text, chevron, and explicit accessibility label preservation.
struct CrewdenNavRow: View {
    let title: String
    var subtitle: String? = nil
    var detail: String? = nil
    var detailColor: Color = NanoTheme.muted
    var symbol: String? = nil
    var tone: CrewdenIconTone = .brand
    var exactAccessibilityLabel: String? = nil
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .center, spacing: 10) {
                        titleBlock
                        Spacer(minLength: 4)
                        chevron
                    }
                    if let detail, !detail.isEmpty {
                        Text(detail)
                            .font(.caption)
                            .foregroundStyle(detailColor)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            } else {
                HStack(alignment: .center, spacing: 10) {
                    titleBlock
                    Spacer(minLength: 8)
                    if let detail, !detail.isEmpty {
                        Text(detail)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(detailColor)
                            .multilineTextAlignment(.trailing)
                            .lineLimit(2)
                    }
                    chevron
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
        .modifier(OptionalExactAccessibilityLabel(label: exactAccessibilityLabel))
    }

    private var titleBlock: some View {
        HStack(alignment: subtitle == nil ? .center : .top, spacing: 10) {
            if let symbol {
                CrewdenIconBadge(symbol: symbol, tone: tone)
                    .padding(.top, subtitle == nil ? 0 : 1)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(NanoTheme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(NanoTheme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private var chevron: some View {
        Image(systemName: "chevron.right")
            .font(.caption.weight(.semibold))
            .foregroundStyle(.tertiary)
            .accessibilityHidden(true)
    }
}

private struct OptionalExactAccessibilityLabel: ViewModifier {
    let label: String?
    func body(content: Content) -> some View {
        if let label {
            content
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(label)
        } else {
            content
        }
    }
}

/// Compact full-width native toggle row inside a `CrewdenSection`.
struct CrewdenToggleRow: View {
    let title: String
    var subtitle: String? = nil
    var symbol: String? = nil
    var tone: CrewdenIconTone = .brand
    @Binding var isOn: Bool

    var body: some View {
        Toggle(isOn: $isOn) {
            HStack(alignment: subtitle == nil ? .center : .top, spacing: 10) {
                if let symbol {
                    CrewdenIconBadge(symbol: symbol, tone: tone)
                        .padding(.top, subtitle == nil ? 0 : 1)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(NanoTheme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    if let subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
        .tint(NanoTheme.toggleOn)
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
    }
}

/// Compact labeled text input row with subtle bordered input surface.
struct CrewdenFieldRow: View {
    let label: String
    let prompt: String
    @Binding var text: String
    var axis: Axis = .horizontal
    var lineLimit: ClosedRange<Int>? = nil
    var secure: Bool = false
    var monospaced: Bool = false
    var autocapitalization: TextInputAutocapitalization? = nil
    var autocorrectionDisabled: Bool = false
    var keyboardType: UIKeyboardType = .default
    var disabled: Bool = false
    var accessibilityLabel: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label)
                .font(.caption.weight(.medium))
                .foregroundStyle(NanoTheme.muted)
            inputControl
                .font(monospaced ? .system(.subheadline, design: .monospaced) : .subheadline)
                .padding(.horizontal, 11)
                .padding(.vertical, 9)
                .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                .background(disabled ? NanoTheme.canvas.opacity(0.6) : NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(NanoTheme.border, lineWidth: 1)
                }
                .disabled(disabled)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
    }

    @ViewBuilder
    private var inputControl: some View {
        if secure {
            SecureField(prompt, text: $text)
                .textInputAutocapitalization(autocapitalization ?? .never)
                .autocorrectionDisabled(true)
                .accessibilityLabel(accessibilityLabel ?? label)
        } else if let lineLimit {
            TextField(prompt, text: $text, axis: axis)
                .lineLimit(lineLimit)
                .textInputAutocapitalization(autocapitalization)
                .autocorrectionDisabled(autocorrectionDisabled)
                .keyboardType(keyboardType)
                .accessibilityLabel(accessibilityLabel ?? label)
        } else {
            TextField(prompt, text: $text, axis: axis)
                .textInputAutocapitalization(autocapitalization)
                .autocorrectionDisabled(autocorrectionDisabled)
                .keyboardType(keyboardType)
                .accessibilityLabel(accessibilityLabel ?? label)
        }
    }
}

/// Compact key-value info row with full multi-line wrapping and optional text selection.
struct CrewdenKeyValueRow: View {
    let label: String
    let value: String
    var monospaced: Bool = false
    var selectable: Bool = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 3) {
                    Text(label).font(.caption.weight(.medium)).foregroundStyle(NanoTheme.muted)
                    valueText
                }
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(label)
                        .font(.subheadline)
                        .foregroundStyle(NanoTheme.muted)
                    Spacer(minLength: 8)
                    valueText.multilineTextAlignment(.trailing)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
    }

    @ViewBuilder
    private var valueText: some View {
        let base = Text(value)
            .font(monospaced ? .system(.caption, design: .monospaced) : .subheadline.weight(.medium))
            .foregroundStyle(NanoTheme.ink)
            .fixedSize(horizontal: false, vertical: true)
        if selectable {
            base.textSelection(.enabled)
        } else {
            base
        }
    }
}

// MARK: - Segmented Control

/// Compact pill segmented control for 2–3 high-frequency options.
struct CrewdenSegmentOption<Value: Hashable>: Identifiable {
    let value: Value
    let title: String
    var id: Value { value }
}

struct CrewdenSegmentControl<Value: Hashable>: View {
    let options: [CrewdenSegmentOption<Value>]
    @Binding var selection: Value
    var disabled: Bool = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(spacing: 4) { segments }
            } else {
                HStack(spacing: 4) { segments }
            }
        }
        .padding(3)
        .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(NanoTheme.border, lineWidth: 1)
        }
        .opacity(disabled ? 0.55 : 1)
        .disabled(disabled)
    }

    private var segments: some View {
        ForEach(options) { option in
            let isSelected = selection == option.value
            Button {
                selection = option.value
            } label: {
                Text(option.title)
                    .font(.caption.weight(isSelected ? .bold : .medium))
                    .foregroundStyle(isSelected ? NanoTheme.accent : NanoTheme.muted)
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 7)
                    .frame(maxWidth: .infinity, minHeight: 34)
                    .background(
                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                            .fill(isSelected ? NanoTheme.surface : Color.clear)
                            .shadow(color: isSelected ? Color.black.opacity(0.05) : .clear, radius: 2, y: 1)
                    )
                    .overlay {
                        if isSelected {
                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                .strokeBorder(NanoTheme.accent.opacity(0.22), lineWidth: 1)
                        }
                    }
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(isSelected ? .isSelected : [])
        }
    }
}

// MARK: - Feedback & Loading Cards (Non-Form Replacements)

/// Compact feedback banner replacing stock `Form`-based `SettingsFeedback` on migrated pages.
struct CrewdenFeedbackBanner: View {
    var error: String? = nil
    var warning: String? = nil
    var notice: String? = nil
    var retryTitle: String? = nil
    var onRetry: (() -> Void)? = nil

    var body: some View {
        if let error, !error.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "exclamationmark.circle.fill")
                        .font(.subheadline)
                        .foregroundStyle(.red)
                        .padding(.top, 1)
                    Text(error)
                        .font(.caption)
                        .foregroundStyle(NanoTheme.ink)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isStaticText)
                }
                if let onRetry {
                    Button(retryTitle ?? L("重试", "Retry"), action: onRetry)
                        .buttonStyle(.crewdenChip)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(Color.red.opacity(0.24), lineWidth: 1)
            }
        }
        if let warning, !warning.isEmpty {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.subheadline)
                    .foregroundStyle(NanoTheme.warmText)
                    .padding(.top, 1)
                Text(warning)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(NanoTheme.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(NanoTheme.warmBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(NanoTheme.warmText.opacity(0.26), lineWidth: 1)
            }
        }
        if let notice, !notice.isEmpty {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.subheadline)
                    .foregroundStyle(.green)
                    .padding(.top, 1)
                Text(notice)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(NanoTheme.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.green.opacity(0.09), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(Color.green.opacity(0.26), lineWidth: 1)
            }
        }
    }
}

/// Compact loading card replacing stock `Form`-based `SettingsLoading` on migrated pages.
struct CrewdenLoadingCard: View {
    var title: String = L("正在加载…", "Loading…")

    var body: some View {
        HStack(spacing: 10) {
            ProgressView().controlSize(.small).tint(NanoTheme.accent)
            Text(title)
                .font(.subheadline)
                .foregroundStyle(NanoTheme.muted)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
        .background(NanoTheme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(NanoTheme.border, lineWidth: 1)
        }
    }
}

// MARK: - Unified Crewden Button Styles

/// Unified button hierarchy giving every actionable control explicit shape, hierarchy, and press feedback.
struct CrewdenButtonStyle: ButtonStyle {
    enum Variant {
        case primary, hero
        case secondary
        case outline
        case destructive
        case compactChip
        case compactChipAccent
        case compactChipDestructive
    }

    let variant: Variant
    let fullWidth: Bool
    @Environment(\.isEnabled) private var isEnabled

    init(_ variant: Variant, fullWidth: Bool = false) {
        self.variant = variant
        self.fullWidth = fullWidth
    }

    func makeBody(configuration: Configuration) -> some View {
        let isChip = variant == .compactChip || variant == .compactChipAccent || variant == .compactChipDestructive
        let cornerRadius: CGFloat = isChip ? 999 : 12
        configuration.label
            .font(isChip ? .caption.weight(.semibold) : .subheadline.weight(.semibold))
            .lineLimit(2)
            .fixedSize(horizontal: false, vertical: true)
            .multilineTextAlignment(.center)
            .foregroundStyle(foregroundColor)
            .padding(.horizontal, isChip ? 11 : 14)
            .padding(.vertical, isChip ? 7 : 10)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: isChip ? 34 : 42)
            .background(backgroundColor, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .overlay {
                if let stroke = borderColor {
                    RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                        .strokeBorder(stroke, lineWidth: 1)
                }
            }
            .opacity(!isEnabled ? 0.45 : (configuration.isPressed ? 0.78 : 1))
            .scaleEffect(configuration.isPressed ? 0.985 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
            .contentShape(Rectangle())
    }

    private var foregroundColor: Color {
        switch variant {
        case .primary, .hero: NanoTheme.heroForeground
        case .secondary, .compactChipAccent: NanoTheme.ink
        case .outline, .compactChip: NanoTheme.ink
        case .destructive, .compactChipDestructive: .red
        }
    }

    private var backgroundColor: Color {
        switch variant {
        case .primary, .hero: NanoTheme.hero
        case .secondary, .compactChipAccent: NanoTheme.softAccent
        case .outline, .compactChip: NanoTheme.surface
        case .destructive, .compactChipDestructive: Color.red.opacity(0.09)
        }
    }

    private var borderColor: Color? {
        switch variant {
        case .primary, .hero: NanoTheme.heroForeground.opacity(0.18)
        case .secondary, .compactChipAccent: NanoTheme.accent.opacity(0.16)
        case .outline, .compactChip: NanoTheme.border
        case .destructive, .compactChipDestructive: Color.red.opacity(0.28)
        }
    }
}

extension ButtonStyle where Self == CrewdenButtonStyle {
    static var crewdenPrimary: CrewdenButtonStyle { CrewdenButtonStyle(.primary) }
    static var crewdenPrimaryFull: CrewdenButtonStyle { CrewdenButtonStyle(.primary, fullWidth: true) }
    /// Butter page-level entry; use for at most one action per screen (e.g. Agent home "Message").
    static var crewdenHero: CrewdenButtonStyle { CrewdenButtonStyle(.hero) }
    static var crewdenHeroFull: CrewdenButtonStyle { CrewdenButtonStyle(.hero, fullWidth: true) }
    static var crewdenSecondary: CrewdenButtonStyle { CrewdenButtonStyle(.secondary) }
    static var crewdenSecondaryFull: CrewdenButtonStyle { CrewdenButtonStyle(.secondary, fullWidth: true) }
    static var crewdenOutline: CrewdenButtonStyle { CrewdenButtonStyle(.outline) }
    static var crewdenOutlineFull: CrewdenButtonStyle { CrewdenButtonStyle(.outline, fullWidth: true) }
    static var crewdenDestructive: CrewdenButtonStyle { CrewdenButtonStyle(.destructive) }
    static var crewdenDestructiveFull: CrewdenButtonStyle { CrewdenButtonStyle(.destructive, fullWidth: true) }
    static var crewdenChip: CrewdenButtonStyle { CrewdenButtonStyle(.compactChip) }
    static var crewdenChipAccent: CrewdenButtonStyle { CrewdenButtonStyle(.compactChipAccent) }
    static var crewdenChipDestructive: CrewdenButtonStyle { CrewdenButtonStyle(.compactChipDestructive) }
}

// MARK: - Sticky Save Bar

/// Sticky bottom bar rendered when a form has unsaved edits.
struct CrewdenSaveBar: View {
    let dirty: Bool
    var canSave: Bool = true
    var busy: Bool = false
    var discardTitle: String = L("放弃修改", "Discard changes")
    var saveTitle: String = L("保存修改", "Save changes")
    var busyTitle: String = L("保存中…", "Saving…")
    let onDiscard: () -> Void
    let onSave: () -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        if dirty {
            Group {
                if dynamicTypeSize.isAccessibilitySize {
                    VStack(spacing: 8) {
                        Button(busy ? busyTitle : saveTitle, action: onSave)
                            .buttonStyle(.crewdenPrimaryFull)
                            .disabled(!canSave || busy)
                        Button(discardTitle, action: onDiscard)
                            .buttonStyle(.crewdenOutlineFull)
                            .disabled(busy)
                    }
                } else {
                    HStack(spacing: 10) {
                        Button(discardTitle, action: onDiscard)
                            .buttonStyle(.crewdenOutline)
                            .disabled(busy)
                        Button(busy ? busyTitle : saveTitle, action: onSave)
                            .buttonStyle(.crewdenPrimaryFull)
                            .disabled(!canSave || busy)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(NanoTheme.surface)
            .overlay(alignment: .top) {
                Rectangle().fill(NanoTheme.border).frame(height: 0.5)
            }
        }
    }
}
