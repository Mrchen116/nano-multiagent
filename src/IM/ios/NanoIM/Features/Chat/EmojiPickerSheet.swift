import SwiftUI

struct EmojiPickerSheet: View {
    enum Tab: String, CaseIterable {
        case inline
        case sticker
    }

    let userID: String?
    let onSelectInlineEmoji: (DefaultInlineEmoji, String) -> Void
    let onSelectSticker: (MessageSticker) -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var selectedTab: Tab = .inline
    @State private var query: String = ""
    @State private var recents: [RecentEmojiItem] = []

    private let catalog = DefaultEmojiCatalog.shared
    private var isChinese: Bool { DefaultEmojiCatalog.isChineseUI }

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var recentInline: [DefaultInlineEmoji] {
        recents.filter { $0.kind == .inline }.compactMap { catalog.inlineByID[$0.id] }
    }

    private var recentStickers: [DefaultSticker] {
        recents.filter { $0.kind == .sticker }.compactMap { catalog.stickerByID[$0.id] }
    }

    private var dailyInline: [DefaultInlineEmoji] {
        catalog.inlineEmojis.filter { $0.category == "emotion" }
    }

    private var workInline: [DefaultInlineEmoji] {
        catalog.inlineEmojis.filter { $0.category == "work" }
    }

    private var filteredInline: [DefaultInlineEmoji] {
        catalog.inlineEmojis.filter { catalog.matchesQuery($0, query: trimmedQuery) }
    }

    private var filteredStickers: [DefaultSticker] {
        catalog.stickers.filter { catalog.matchesQuery($0, query: trimmedQuery) }
    }

    private let inlineColumns = Array(repeating: GridItem(.flexible(), spacing: 6), count: 6)
    private let stickerColumns = Array(repeating: GridItem(.flexible(), spacing: 10), count: 3)

    var body: some View {
        VStack(spacing: 0) {
            searchBar
                .padding(.horizontal, 14)
                .padding(.top, 12)
                .padding(.bottom, 8)

            Divider()

            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if !trimmedQuery.isEmpty {
                        if filteredInline.isEmpty && filteredStickers.isEmpty {
                            Text(L("没有找到匹配的表情", "No matching emojis found"))
                                .font(.subheadline)
                                .foregroundStyle(NanoTheme.muted)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 36)
                        } else {
                            if !filteredInline.isEmpty {
                                inlineSection(title: L("默认表情", "Emojis"), items: filteredInline)
                            }
                            if !filteredStickers.isEmpty {
                                stickerSection(title: L("Crewden 团子", "Crewden Buddies"), items: filteredStickers)
                            }
                        }
                    } else if selectedTab == .inline {
                        if !recentInline.isEmpty {
                            inlineSection(title: L("最近使用", "Recently Used"), items: recentInline)
                        }
                        inlineSection(title: L("日常表情", "Daily"), items: dailyInline)
                        inlineSection(title: L("工作协作", "Work"), items: workInline)
                    } else {
                        if !recentStickers.isEmpty {
                            stickerSection(title: L("最近使用", "Recently Used"), items: recentStickers)
                        }
                        stickerSection(title: L("Crewden 团子", "Crewden Buddies"), items: catalog.stickers)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
            }

            Divider()

            tabBar
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(NanoTheme.canvas)
        }
        .background(NanoTheme.surface)
        .onAppear {
            recents = DefaultEmojiRecents.load(userID: userID)
        }
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.footnote)
                .foregroundStyle(NanoTheme.muted)
            TextField(L("搜索表情或贴纸...", "Search emojis or stickers..."), text: $query)
                .textFieldStyle(.plain)
                .font(.subheadline)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
            if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.footnote)
                        .foregroundStyle(NanoTheme.muted)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L("清空搜索", "Clear search"))
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10))
    }

    private func inlineSection(title: String, items: [DefaultInlineEmoji]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(NanoTheme.muted)
            LazyVGrid(columns: inlineColumns, spacing: 8) {
                ForEach(items) { emoji in
                    let label = catalog.label(for: emoji, isChinese: isChinese)
                    Button {
                        recents = DefaultEmojiRecents.record(RecentEmojiItem(kind: .inline, id: emoji.id), userID: userID)
                        let token = catalog.token(for: emoji, isChinese: isChinese)
                        onSelectInlineEmoji(emoji, token)
                    } label: {
                        Image(emoji.asset_name)
                            .resizable()
                            .interpolation(.high)
                            .scaledToFit()
                            .frame(width: 32, height: 32)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(label)
                }
            }
        }
    }

    private func stickerSection(title: String, items: [DefaultSticker]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(NanoTheme.muted)
            LazyVGrid(columns: stickerColumns, spacing: 10) {
                ForEach(items) { sticker in
                    let label = catalog.label(for: sticker, isChinese: isChinese)
                    Button {
                        recents = DefaultEmojiRecents.record(RecentEmojiItem(kind: .sticker, id: sticker.id), userID: userID)
                        onSelectSticker(MessageSticker(pack_id: sticker.pack_id, sticker_id: sticker.id))
                        dismiss()
                    } label: {
                        VStack(spacing: 4) {
                            Image(sticker.asset_name)
                                .resizable()
                                .interpolation(.high)
                                .scaledToFit()
                                .frame(width: 68, height: 68)
                            Text(label)
                                .font(.caption2)
                                .foregroundStyle(NanoTheme.muted)
                                .lineLimit(1)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                        .background(NanoTheme.canvas.opacity(0.6), in: RoundedRectangle(cornerRadius: 12))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(label)
                }
            }
        }
    }

    private var tabBar: some View {
        HStack(spacing: 8) {
            tabButton(.inline, assetName: "emoji_smile", title: L("默认表情", "Emojis"))
            tabButton(.sticker, assetName: "sticker_crewden_got_it", title: L("Crewden 团子", "Crewden Buddies"))
        }
    }

    private func tabButton(_ tab: Tab, assetName: String, title: String) -> some View {
        let active = selectedTab == tab
        return Button {
            selectedTab = tab
        } label: {
            HStack(spacing: 6) {
                Image(assetName)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFit()
                    .frame(width: 20, height: 20)
                Text(title)
                    .font(.caption.weight(active ? .semibold : .regular))
            }
            .foregroundStyle(active ? NanoTheme.ink : NanoTheme.muted)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 7)
            .background(active ? NanoTheme.surface : Color.clear, in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(active ? .isSelected : [])
    }
}
