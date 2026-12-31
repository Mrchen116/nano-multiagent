import Foundation

/// Swift models declare the IM domain operations whose complete packets or projections they consume.
extension AgentActivityPage: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.workActivity]
}

extension AgentCapabilities: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlNodeCatalog]
}

extension AgentChannel: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.channelsCreate, .channelsEdit, .channelsSealedCreate, .channelsSealedEdit, .channelsReconnect, .channelsRemove, .channelsRetryRemoval]
}

extension AgentChatCreated: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.chatCreateConversation, .chatGetConversation]
}

extension AgentConfig: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlConfig, .controlConfigure, .controlCreate]
}

extension Contact: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.chatGetContact]
}

extension AgentDelegationPage: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.workDelegation]
}

extension AgentHeartbeatDocument: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlHeartbeat]
}

extension AgentLifecycleChange: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.settingsChangeLifecycle]
}

extension AgentLifecycleSnapshot: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.settingsChangeLifecycle, .settingsLifecycle, .settingsRetryLifecycle]
}

extension AgentPrompt: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlAgentPreview, .controlNodePreview]
}

extension AgentRoleDocument: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlRole, .controlSaveRole]
}

extension AgentWorkCatalogPage: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.workCatalog]
}

extension AgentWorkFocus: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.workTurn]
}

extension AgentWorkItem: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.workItem]
}

extension AgentWorkItemPage: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.workControls, .workItems]
}

extension AgentWorkPage: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.workTurns, .workView]
}

extension AgentWorkSession: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.workSession]
}

extension AssistantOnboarding: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.onboardingOnboarding]
}

extension CapabilityUsage: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlCapabilityUsage]
}

extension ChatAttachment: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.mediaUpload]
}

extension ChatMessage: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.chatCreateMessage, .chatLookupMessageAttempt, .chatRetryProcessing]
}

extension Conversation: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.chatAddParticipants, .chatCreateConversation, .chatForkConversation, .chatGetConversation, .chatJoinConversation, .chatMarkConversationRead, .chatUpdateConversation]
}

extension EmptyResponse: IMHTTPBody, IMHTTPReply {
    static let imRequests: Set<IMNativeOperation> = [.chatHideConversation, .chatJoinConversation, .chatRelayWsTicket, .chatRetryProcessing, .controlRefreshWorkers]
    static let imReplies: Set<IMNativeOperation> = [.chatDeleteConversation, .chatDiscardInteractionBackground, .chatHideConversation, .chatRemoveParticipant, .controlDeleteJob, .nodeUpdateBegin, .nodeUpdateCancel]
}

extension InteractionDraft: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.chatReadInteractionDraft, .chatSaveInteractionDraft]
}

extension JSONValue: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.eventsUpdate, .eventsRetry, .eventsRemove, .eventsCancel, .chatRelayPermission, .controlNodeApproval, .personalUnblock, .resourcesImages, .resourcesStreet, .resourcesWiki, .tasksApply, .tasksCreate, .tasksDelete]
}

extension MessagePage: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.chatListMessages]
}

extension ModelServiceSetupInput: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.onboardingSetup]
}

extension ModelServiceSetupStatus: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.onboardingSetup, .onboardingSealedSetup]
}

extension NativePersonalAgentState: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.personalCreate, .personalRename, .personalState]
}

extension PersonalAgentPolicy: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.personalPolicy]
}

extension SettingsAccount: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.mediaDeleteAvatar, .mediaSetAvatar, .settingsAccount, .settingsUpdateAccount]
}

extension SettingsAccountUpdate: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.settingsUpdateAccount]
}

extension SettingsActionBody: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.identityChangeMember, .identityCreateMemberResetLink, .identityRevokeInvite,
        .identityClaimProtectedInvite, .identityRevokeProtectedInvite, .identityClaimPublishedInvite]
}

extension SettingsBinding: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.deviceAccept, .deviceInspect]
}

extension SettingsBindingRequest: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.deviceAccept, .deviceDecline, .deviceInspect]
}

extension SettingsBindingState: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.deviceDecline]
}

extension SettingsCapacity: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.mediaCapacity]
}

extension SettingsMemberPage: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.identityMembers]
}

extension SettingsNode: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.settingsNodeConfig]
}

extension SettingsNodeUpdate: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.settingsNodeConfig]
}

extension SettingsPolicy: IMHTTPBody, IMHTTPReply {
    static let imRequests: Set<IMNativeOperation> = [.settingsUpdatePolicies]
    static let imReplies: Set<IMNativeOperation> = [.settingsPolicies, .settingsUpdatePolicies]
}

extension SyncSnapshot: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.chatRelaySync]
}

extension TaskFocusResponse: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.tasksFocus]
}

extension TaskGraph: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.tasksGet]
}

extension ThreadPage: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.chatRelayThread]
}

extension AgentSettingsRead: IMHTTPReply {
    static var imReplies: Set<IMNativeOperation> {
        switch Value.self {
        case is AgentSkillUsage.Type: return [.sectionsUsage]
        case is PluginCatalog.Type: return [.sectionsPlugins]
        case is [AgentCronJob].Type: return [.sectionsCron]
        default: return []
        }
    }
}

extension ItemsPage: IMHTTPReply {
    static var imReplies: Set<IMNativeOperation> {
        switch T.self {
        case is ChatCommandSet.Type: return [.chatGetConversationCommands]
        case is PersonProfile.Type: return [.chatListPeople]
        case is Contact.Type: return [.chatListContacts]
        case is Conversation.Type: return [.chatListConversations]
        case is PersonalBlockedContact.Type: return [.personalBlocks]
        case is PersonalIncident.Type: return [.personalIncidents]
        case is TaskActivity.Type: return [.tasksActivity]
        default: return []
        }
    }
}

protocol IMHTTPArrayElement: Decodable, Sendable {}
extension AgentChannel: IMHTTPArrayElement {}
extension AgentNode: IMHTTPArrayElement {}
extension SettingsNode: IMHTTPArrayElement {}

extension Array: IMHTTPReply where Element: IMHTTPArrayElement {
    static var imReplies: Set<IMNativeOperation> {
        switch Element.self {
        case is AgentChannel.Type: return [.channelsList]
        case is AgentNode.Type: return [.controlNodes]
        case is SettingsNode.Type: return [.controlNodes]
        default: return []
        }
    }
}

protocol IMHTTPDictionaryValue: Encodable, Sendable {}
extension String: IMHTTPDictionaryValue {}
extension Bool: IMHTTPDictionaryValue {}
extension JSONValue: IMHTTPDictionaryValue {}
extension Array: IMHTTPDictionaryValue where Element == String {}

extension Dictionary: IMHTTPBody where Key == String, Value: IMHTTPDictionaryValue {
    static var imRequests: Set<IMNativeOperation> {
        switch Value.self {
        case is Bool.Type: return [.chatUpdateConversation]
        case is JSONValue.Type: return [.eventsUpdate, .channelsCreate, .channelsEdit, .chatCreateConversation, .chatUpdateConversation, .controlAgentPreview, .controlConfigure, .controlCreate, .controlManagePlugins, .controlNodePreview, .controlSaveRole, .controlVerifyRuntime, .controlRestart, .personalCreate, .personalPolicy, .tasksApply, .tasksCreate, .tasksDelete]
        case is String.Type: return [.eventsRetry, .eventsCancel, .channelsReconnect, .channelsRetryRemoval, .chatDiscardInteractionBackground, .chatForkConversation, .chatMarkConversationRead, .nodeUpdateBegin, .nodeUpdateCancel, .personalDecide, .personalRename, .settingsRetryDeletion, .settingsRetryLifecycle, .settingsTimezone]
        case is [String].Type: return [.chatRelayReceipts]
        default: return []
        }
    }
}

extension Dictionary: IMHTTPReply where Key == String, Value == Bool {
    static var imReplies: Set<IMNativeOperation> { [.chatRelayFollow] }
}

extension NodeRuntimeSettingsDraft: IMHTTPBody {
    static let imRequests: Set<IMNativeOperation> = [.controlUpdateRuntimeSettings]

    func encode(to encoder: Encoder) throws {
        try payload().encode(to: encoder)
    }
}

extension Optional: IMHTTPReply where Wrapped: IMHTTPReply {
    static var imReplies: Set<IMNativeOperation> { Wrapped.imReplies }
}


extension AgentEventSourceListResponse: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.eventsList]
}

extension AgentEventRecentResponse: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.eventsRecent]
}
