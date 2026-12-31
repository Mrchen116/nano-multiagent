import SwiftUI

/// Opening a forwarded reference never obtains or copies a credential automatically.
struct PublishedInvitationView: View {
    let client: IMClient
    let reference: String
    @Environment(\.dismiss) private var dismiss
    @State private var busy = false
    @State private var copied = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                Text(L("只有原收件人可以领取。持有复制链接的人可以免审批加入团队。", "Only the original recipient can claim this invitation. Anyone with the copied link can join without approval."))
                CrewdenFeedbackBanner(error: error)
                Button(copied ? L("已复制邀请链接", "Invitation copied") : L("领取并复制", "Claim and copy")) {
                    Task { await claim() }
                }
                .buttonStyle(.crewdenPrimaryFull)
                .disabled(busy || copied)
                Spacer()
            }
            .padding()
            .navigationTitle(L("领取团队邀请", "Claim team invitation"))
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("完成", "Done")) { dismiss() } } }
        }
    }

    private func claim() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let url = try await client.claimPublishedInvite(ref: reference)
            UIPasteboard.general.string = url
            error = nil
            copied = true
        } catch {
            self.error = L("无法领取。请检查网络、收件账号和邀请是否有效。", "Check your connection, account and invitation status.")
        }
    }
}
