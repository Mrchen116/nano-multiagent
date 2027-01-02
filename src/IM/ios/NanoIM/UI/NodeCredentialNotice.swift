import SwiftUI

/// Attach the preview to the existing field so a silent result needs no placeholder.
struct NodeCredentialNotice: ViewModifier {
    let client: IMClient
    let nodeID: String?
    let purpose: NodeCredentialPurpose
    @State private var protection = NodeCredentialProtection.checking
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content.task(id: phase == .active ? nodeID : nil) {
            protection = .checking
            guard phase == .active, let nodeID else { return }
            let next = await client.credentialProtection(nodeID: nodeID, purpose: purpose)
            if !Task.isCancelled && protection == .checking { protection = next }
        }
        .onReceive(NotificationCenter.default.publisher(for: NodeCredentialProtection.routeDetermined)) { notification in
            guard notification.object as? IMClient === client,
                  notification.userInfo?["node"] as? String == nodeID,
                  notification.userInfo?["purpose"] as? String == purpose.rawValue,
                  let mode = notification.userInfo?["mode"] as? NodeCredentialProtection else { return }
            protection = mode
        }
        if nodeID != nil, let warning = protection.warning {
            Text(warning)
                .font(.caption)
                .foregroundStyle(protection == .legacy ? NanoTheme.muted : Color.orange)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 14).padding(.bottom, 10)
                .accessibilityIdentifier("node-credential-warning")
        }
    }
}
