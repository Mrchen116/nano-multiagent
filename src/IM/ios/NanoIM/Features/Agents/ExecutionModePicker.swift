import SwiftUI

struct ExecutionModePicker: View {
    @Binding var selection: AgentExecutionMode
    var saved: AgentExecutionMode? = nil
    var disabled = false
    @State private var explaining = false
    @AccessibilityFocusState private var helpFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 0) {
                Text(L("执行架构", "Execution mode")).font(.headline)
                Button { explaining = true } label: {
                    Image(systemName: "questionmark.circle").frame(width: 44, height: 44)
                }
                .accessibilityLabel(L("了解执行架构", "About execution modes"))
                .accessibilityIdentifier("execution-mode.help")
                .accessibilityFocused($helpFocused)
                .sheet(isPresented: $explaining, onDismiss: { helpFocused = true }) {
                    ExecutionModeHelp()
                }
            }
            option(.native, L("主 Agent 直接处理任务", "The main agent handles tasks directly."))
            option(.super, L("主 Agent 可以把不同的事交给 Worker", "The main agent can assign separate tasks to workers."))
            if let saved, saved != selection {
                Label(L("保存后将开启新的执行上下文。聊天、记忆和工作历史会保留，并交接近期背景，临时推理可能无法延续。", "Saving starts a new execution context. Chats, memory and work history stay available. Recent context carries over, but temporary reasoning may be lost."), systemImage: "info.circle")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 14).padding(.bottom, 14)
    }

    private func option(_ mode: AgentExecutionMode, _ summary: String) -> some View {
        Button { selection = mode } label: {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: selection == mode ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(selection == mode ? NanoTheme.accent : NanoTheme.muted)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(mode.title).font(.body.weight(.semibold))
                    Text(summary).font(.subheadline).foregroundStyle(.secondary)
                }
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selection == mode ? .isSelected : [])
        .accessibilityIdentifier("execution-mode." + mode.rawValue)
        .disabled(disabled)
    }
}

private struct ExecutionModeHelp: View {
    @Environment(\.dismiss) private var dismiss
    private var report: String { L("整理周报", "Weekly report") }
    private var incident: String { L("排查故障", "Troubleshooting") }
    private var mainAgent: String { L("主 Agent", "Main agent") }

    var body: some View {
        NavigationStack {
            GeometryReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        Text(L("Native 和 Super 有什么区别？", "How do Native and Super differ?"))
                            .font(.title2.bold()).accessibilityAddTraits(.isHeader)
                        let layout = proxy.size.width >= 660
                            ? AnyLayout(HStackLayout(alignment: .top, spacing: 14))
                            : AnyLayout(VStackLayout(spacing: 16))
                        layout {
                            diagram(.native)
                            diagram(.super)
                        }
                        Text(L("图中人数仅为示例。子 Agent 是否可用取决于引擎。", "Agent counts are examples. Subagent availability depends on the engine."))
                            .font(.footnote).foregroundStyle(.secondary)
                    }.padding()
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("关闭", "Close"), systemImage: "xmark") { dismiss() }
                        .accessibilityIdentifier("execution-mode.close")
                }
            }
        }
    }

    private func diagram(_ mode: AgentExecutionMode) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(mode.title + " · " + (mode == .native ? L("主 Agent 直接做", "Direct handling") : L("多件事分头做", "Separate assignments")))
                .font(.headline).accessibilityAddTraits(.isHeader)
            Text(mode == .native
                 ? L("主 Agent 亲自完成任务。需要帮手时，由引擎决定是否调用子 Agent。", "The main agent does the work. The engine decides whether to call a subagent for help.")
                 : L("主 Agent 可以把不同的事交给不同的 Worker 在后台推进。每个 Worker 也能找子 Agent 帮忙。", "The main agent can assign different tasks to background workers. Each worker can also ask subagents for help."))
                .font(.subheadline)
            VStack(spacing: 0) {
                if mode == .native {
                    node(mainAgent, task: report + " · " + incident)
                    helper
                } else {
                    node(mainAgent)
                    GeometryReader { proxy in
                        let width = proxy.size.width
                        Path { path in
                            path.move(to: CGPoint(x: width / 2, y: 0))
                            path.addLine(to: CGPoint(x: width / 2, y: 12))
                            path.move(to: CGPoint(x: width / 4, y: 24))
                            path.addLine(to: CGPoint(x: width / 4, y: 12))
                            path.addLine(to: CGPoint(x: width * 0.75, y: 12))
                            path.addLine(to: CGPoint(x: width * 0.75, y: 24))
                        }.stroke(lineWidth: 1.5)
                    }
                    .frame(height: 24)
                    HStack(alignment: .top, spacing: 0) {
                        worker(report)
                        worker(incident)
                    }
                }
            }
            .multilineTextAlignment(.center)
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(14)
        .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 16))
    }

    private func worker(_ task: String) -> some View {
        VStack(spacing: 0) {
            node("Worker", task: task)
            helper
        }.padding(.horizontal, 4).frame(maxWidth: .infinity)
    }

    private func node(_ name: String, task: String? = nil) -> some View {
        VStack(spacing: 4) {
            Text(name).font(.subheadline.bold())
            if let task { Text(task).font(.caption) }
        }
        .padding(10).frame(maxWidth: .infinity)
        .background(NanoTheme.softAccent, in: RoundedRectangle(cornerRadius: 10))
        .accessibilityElement(children: .combine)
    }

    private var helper: some View {
        VStack(spacing: 0) {
            Path { path in
                path.move(to: .zero)
                path.addLine(to: CGPoint(x: 0, y: 22))
            }
            .stroke(style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
            .frame(width: 1, height: 22)
            Text(L("子 Agent · 按需协助", "Subagent · As needed")).font(.caption)
                .padding(8)
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(style: StrokeStyle(dash: [4, 3])))
        }.frame(maxWidth: .infinity)
    }
}
