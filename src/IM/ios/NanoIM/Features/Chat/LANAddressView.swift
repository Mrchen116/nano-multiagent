import SwiftUI

struct LANAddressView: View {
    let store: ChatStore
    var updated: () -> Void = {}
    @Environment(\.dismiss) private var dismiss
    @State private var request: Task<Void, Never>?
    @State private var error: String?

    var body: some View {
        @Bindable var store = store
        Form {
            Section {
                Text(store.user.team?.name ?? L("当前团队", "Current team")).font(.headline)
                Text(store.client.baseURL.absoluteString).font(.body.monospacedDigit()).textSelection(.enabled)
            } header: {
                Text(L("当前连接地址", "Current address"))
            } footer: {
                Text(L("连接地址用来找到运行团队的电脑。只有收到管理员发来的新地址时才需要更新，否则请等待重连或联系管理员。",
                       "The address locates your team’s computer. Only update it when your administrator sends a new address. Otherwise wait for reconnection or contact them."))
            }
            Section {
                TextField("192.168.1.20:8000", text: $store.lanAddressDraft, axis: .vertical)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .keyboardType(.URL).disabled(request != nil)
                    .onChange(of: store.lanAddressDraft) { _, value in
                        error = nil
                        if let origin = LANBinding.parse(value), value != origin.absoluteString {
                            store.lanAddressDraft = origin.absoluteString
                        }
                    }
                if let error {
                    Text(error).font(.callout).foregroundStyle(NanoTheme.dangerText)
                } else if !store.lanAddressDraft.isEmpty && LANBinding.parse(store.lanAddressDraft) == nil {
                    Text(L("请粘贴一条通知，或输入一个内网 IP 和端口。", "Paste one notice or enter a private IP and port."))
                        .font(.callout).foregroundStyle(NanoTheme.dangerText)
                }
            } header: {
                Text(L("管理员发来的新地址或整段通知", "New address or notice from your administrator"))
            } footer: {
                Text(L("只在确认是原团队后更新，保留聊天、草稿和待确认的发送。", "We’ll verify your team before updating. Chats, drafts and pending sends will stay here."))
            }
            if request != nil {
                HStack {
                    ProgressView()
                    Text(L("正在验证…", "Verifying…"))
                    Spacer()
                    Button(L("取消", "Cancel")) { cancel() }
                }
            } else {
                Button(L("验证并更新", "Verify and update")) { submit() }
                    .disabled(LANBinding.parse(store.lanAddressDraft) == nil)
            }
        }
        .navigationTitle(L("更新连接地址", "Update address")).navigationBarTitleDisplayMode(.inline)
        .onDisappear { cancel() }
    }

    private func cancel() {
        request?.cancel()
        request = nil
    }

    private func submit() {
        guard request == nil, let candidate = LANBinding.parse(store.lanAddressDraft) else { return }
        error = nil
        request = Task {
            defer { if !Task.isCancelled { request = nil } }
            do {
                try await store.client.session.updateLANAddress(candidate, userID: store.user.id)
                store.lanAddressDraft = ""
                store.restartConnection()
                dismiss()
                updated()
            } catch is LANIdentityMismatch {
                if !Task.isCancelled { error = L("这个地址指向其他团队，请向管理员核对新地址。", "This is another team. Check the address with your administrator.") }
            } catch {
                if !Task.isCancelled { self.error = L("暂时无法验证原团队。请检查网络和地址后重试，或联系管理员。", "Couldn’t verify your team. Check the network and address, then retry or contact your administrator.") }
            }
        }
    }
}
