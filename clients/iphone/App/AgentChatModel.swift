import Foundation
import Observation

@MainActor @Observable
final class AgentChatModel {
    private weak var library: LibraryModel?
    private var streamTask: Task<Void, Never>?
    private var activeSendID: UUID?
    private var openChatID: UUID?
    private var chatsEpoch = 0

    private(set) var status: AgentStatus?
    private(set) var models: [AgentModel] = []
    private(set) var modelsRuntime: String?
    var selectedRuntime: String?
    var selectedModel: String?
    private(set) var chats: [AgentChat] = []
    private(set) var activeChat: AgentChat?
    private(set) var messages: [AgentMessage] = []
    private(set) var suggestedReplies: [String] = []
    private(set) var activeTool: String?
    private(set) var isLoadingChats = false
    private(set) var isLoadingMessages = false
    private(set) var isStreaming = false
    private(set) var decidingProposalIDs: Set<String> = []
    private(set) var undoingIDs: Set<String> = []
    var errorMessage: String?

    func attach(library: LibraryModel) {
        self.library = library
    }

    func reset() {
        streamTask?.cancel()
        streamTask = nil
        activeSendID = nil
        openChatID = nil
        chatsEpoch += 1
        status = nil
        models = []
        modelsRuntime = nil
        selectedRuntime = nil
        selectedModel = nil
        chats = []
        activeChat = nil
        messages = []
        suggestedReplies = []
        activeTool = nil
        isLoadingChats = false
        isLoadingMessages = false
        isStreaming = false
        decidingProposalIDs = []
        undoingIDs = []
        errorMessage = nil
    }

    func bootstrap() async {
        guard let library, library.connected else { return }
        await loadStatus()
        guard library.canUseAgent else { return }
        async let chatsTask: Void = loadChats()
        async let modelsTask: Void = loadModels(runtime: selectedRuntime)
        _ = await (chatsTask, modelsTask)
    }

    func loadStatus() async {
        guard let library, library.connected else { return }
        if let fetched = try? await library.agentStatus() {
            status = fetched
            if selectedRuntime == nil {
                selectedRuntime = fetched.readyRuntimes.first?.id
            }
        }
    }

    func loadModels(runtime: String? = nil) async {
        guard let library, library.canUseAgent else { return }
        if let fetched = try? await library.agentModels(runtime: runtime) {
            modelsRuntime = fetched.runtime
            models = fetched.items
            if let current = selectedModel, !fetched.items.contains(where: { $0.id == current }) {
                selectedModel = nil
            }
        }
    }

    func loadChats() async {
        guard let library, library.canUseAgent else { return }
        let epoch = chatsEpoch
        isLoadingChats = true
        defer {
            if chatsEpoch == epoch {
                isLoadingChats = false
            }
        }
        do {
            let fetched = try await library.agentChats(archived: false)
            guard chatsEpoch == epoch else { return }
            chats = fetched
        } catch {
            guard chatsEpoch == epoch else { return }
            errorMessage = (error as? ReaderError)?.errorDescription ?? "Could not load chats."
        }
    }

    func openChat(_ chat: AgentChat) async {
        guard let library, library.canUseAgent else { return }
        streamTask?.cancel()
        streamTask = nil
        activeSendID = nil
        isStreaming = false
        activeTool = nil

        let requestID = UUID()
        openChatID = requestID
        if activeChat?.id != chat.id {
            messages = []
        }
        activeChat = chat
        if let rt = chat.runtime {
            selectedRuntime = rt
            if modelsRuntime != rt {
                Task { await loadModels(runtime: rt) }
            }
        }
        selectedModel = chat.model
        suggestedReplies = []
        errorMessage = nil
        isLoadingMessages = true
        defer {
            if openChatID == requestID {
                isLoadingMessages = false
            }
        }
        do {
            let detail = try await library.readAgentChat(id: chat.id)
            guard openChatID == requestID, activeChat?.id == chat.id else { return }
            activeChat = detail.chat
            messages = detail.messages.items
        } catch {
            guard openChatID == requestID, activeChat?.id == chat.id else { return }
            errorMessage = (error as? ReaderError)?.errorDescription ?? "Could not open this chat."
        }
    }

    func startNewChat() {
        streamTask?.cancel()
        streamTask = nil
        activeSendID = nil
        openChatID = nil
        isLoadingMessages = false
        isStreaming = false
        activeTool = nil
        activeChat = nil
        messages = []
        suggestedReplies = []
        errorMessage = nil
    }

    func archiveChat(_ chat: AgentChat) async {
        guard let library, library.canUseAgent else { return }
        do {
            _ = try await library.updateAgentChat(id: chat.id, archived: true)
            chats.removeAll { $0.id == chat.id }
            if activeChat?.id == chat.id {
                startNewChat()
            }
        } catch {
            errorMessage = (error as? ReaderError)?.errorDescription ?? "Could not archive chat."
        }
    }

    func deleteChat(_ chat: AgentChat) async {
        guard let library, library.canApproveAgent else { return }
        do {
            try await library.deleteAgentChat(id: chat.id)
            chats.removeAll { $0.id == chat.id }
            if activeChat?.id == chat.id {
                startNewChat()
            }
        } catch {
            errorMessage = (error as? ReaderError)?.errorDescription ?? "Could not delete chat."
        }
    }

    func send(question raw: String, scope: AgentRequestScope? = nil, suggested: Bool = false) async {
        guard let library, library.canUseAgent, !isStreaming else { return }
        let question = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !question.isEmpty else { return }

        streamTask?.cancel()
        let sendID = UUID()
        activeSendID = sendID
        openChatID = nil
        isLoadingMessages = false
        errorMessage = nil
        suggestedReplies = []
        activeTool = nil
        isStreaming = true

        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            await self.runSend(sendID: sendID, library: library, question: question, scope: scope, suggested: suggested)
        }
        streamTask = task
        await task.value
    }

    private func runSend(
        sendID: UUID,
        library: LibraryModel,
        question: String,
        scope: AgentRequestScope?,
        suggested: Bool
    ) async {
        defer {
            if activeSendID == sendID {
                activeSendID = nil
                streamTask = nil
                isStreaming = false
                activeTool = nil
            }
        }

        var assistantID: String?
        do {
            let existingChat = activeChat
            var resolvedChatId: String? = existingChat?.id
            let placeholderChatId = existingChat?.id ?? "pending-chat"
            let userID = "local-user-\(UUID().uuidString)"
            let localAssistantID = "local-assistant-\(UUID().uuidString)"
            assistantID = localAssistantID
            let nextSeq = (messages.last?.seq ?? 0) + 1
            messages.append(AgentMessage(id: userID, chatId: placeholderChatId, seq: nextSeq, role: "user", text: question))
            messages.append(AgentMessage(id: localAssistantID, chatId: placeholderChatId, seq: nextSeq + 1, role: "assistant", text: "", complete: false))

            let chosenRuntime = existingChat?.runtime ?? selectedRuntime
            let chosenModel: AgentModelSelection
            if library.canApproveAgent {
                if let existingChat {
                    if selectedModel != existingChat.model {
                        chosenModel = selectedModel.map { .specific($0) } ?? .defaultModel
                    } else {
                        chosenModel = .unchanged
                    }
                } else if let model = selectedModel {
                    chosenModel = .specific(model)
                } else {
                    chosenModel = .unchanged
                }
            } else {
                chosenModel = .unchanged
            }

            try await library.streamAgentMessage(
                chatId: existingChat?.id,
                question: question,
                scope: scope,
                runtime: chosenRuntime,
                model: chosenModel,
                suggested: suggested,
                fresh: existingChat == nil
            ) { [weak self] event in
                await MainActor.run {
                    guard let self, self.activeSendID == sendID else { return }
                    if case .started(let startedChatId, _, let runtime, let model) = event {
                        resolvedChatId = startedChatId
                        if self.activeChat == nil {
                            let created = AgentChat(
                                id: startedChatId,
                                title: String(question.prefix(60)),
                                named: false,
                                runtime: runtime,
                                model: model,
                                archived: false,
                                messageCount: 1,
                                automationId: nil,
                                createdAt: "",
                                updatedAt: ""
                            )
                            self.activeChat = created
                            self.chats.insert(created, at: 0)
                        }
                    } else if case .repeated(let repeatedChatId, _) = event, let repeatedChatId {
                        resolvedChatId = repeatedChatId
                    }
                    guard self.activeChat?.id == resolvedChatId || resolvedChatId == nil else { return }
                    self.applyStreamEvent(event, assistantLocalID: localAssistantID)
                }
            }

            guard !Task.isCancelled, activeSendID == sendID else { return }
            isStreaming = false
            activeTool = nil

            guard let chatId = resolvedChatId ?? activeChat?.id, activeChat?.id == chatId || activeChat == nil else { return }

            // Reload settled chat + chat list so titles, server message IDs, and citations are canonical,
            // preserving any ephemeral stream-only undo actions attached to the last assistant message.
            let liveUndos = messages.last(where: { $0.role == "assistant" })?.undos ?? []
            if let detail = try? await library.readAgentChat(id: chatId) {
                guard !Task.isCancelled, activeSendID == sendID, (activeChat?.id == chatId || activeChat == nil) else { return }
                activeChat = detail.chat
                var settled = detail.messages.items
                if !liveUndos.isEmpty, let lastAssistant = settled.lastIndex(where: { $0.role == "assistant" }) {
                    settled[lastAssistant].undos = liveUndos
                }
                messages = settled
                if let idx = chats.firstIndex(where: { $0.id == detail.chat.id }) {
                    chats[idx] = detail.chat
                } else {
                    chats.insert(detail.chat, at: 0)
                }
            }
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled, activeSendID == sendID else { return }
            isStreaming = false
            activeTool = nil
            errorMessage = (error as? ReaderError)?.errorDescription ?? "Could not send message to the agent."
            if let idx = messages.lastIndex(where: { (assistantID != nil && $0.id == assistantID) || ($0.role == "assistant" && !$0.complete) }) {
                messages[idx].complete = true
                if messages[idx].text.isEmpty {
                    messages[idx].error = errorMessage
                }
            }
        }
    }

    func stop() async {
        guard let library, let chatId = activeChat?.id, isStreaming else { return }
        _ = try? await library.stopAgentChat(id: chatId)
    }

    func decide(_ proposal: AgentProposal, decision: String) async {
        guard let library, !decidingProposalIDs.contains(proposal.id) else { return }
        decidingProposalIDs.insert(proposal.id)
        defer { decidingProposalIDs.remove(proposal.id) }
        do {
            let outcome = try await library.decideProposal(id: proposal.id, digest: proposal.digest, decision: decision)
            updateProposal(id: proposal.id, status: outcome.status, outcome: outcome.detail ?? outcome.message)
        } catch {
            let msg = (error as? ReaderError)?.errorDescription ?? "Could not send decision."
            updateProposal(id: proposal.id, status: "failed", outcome: msg)
        }
    }

    func undo(_ action: AgentUndoAction) async {
        guard let library, library.canApproveAgent, !undoingIDs.contains(action.id) else { return }
        undoingIDs.insert(action.id)
        defer { undoingIDs.remove(action.id) }
        do {
            let done = try await library.undoAgentChange(id: action.id)
            updateUndo(id: action.id, undone: done, problem: done ? nil : "Could not undo this change.")
        } catch {
            updateUndo(id: action.id, undone: false, problem: (error as? ReaderError)?.errorDescription ?? "Could not undo this change.")
        }
    }

    private func updateUndo(id: String, undone: Bool, problem: String?) {
        for msgIndex in messages.indices {
            if let idx = messages[msgIndex].undos.firstIndex(where: { $0.id == id }) {
                messages[msgIndex].undos[idx].undone = undone
                messages[msgIndex].undos[idx].problem = problem
            }
        }
    }

    private func applyStreamEvent(_ event: AgentStreamEvent, assistantLocalID: String) {
        guard let idx = messages.lastIndex(where: { $0.id == assistantLocalID || ($0.role == "assistant" && !$0.complete) }) else {
            return
        }
        switch event {
        case .started(_, _, let runtime, let model):
            messages[idx].runtime = runtime
            messages[idx].model = model
        case .repeated:
            activeTool = nil
            messages[idx].complete = true
        case .text(let chunk):
            activeTool = nil
            messages[idx].text += chunk
        case .tool(let name, let status):
            activeTool = name
            messages[idx].tools.append(AgentToolCall(name: name, status: status))
        case .replies(let replies):
            suggestedReplies = replies
        case .feeds(let feeds):
            messages[idx].feeds = feeds
        case .shows(let shows):
            messages[idx].shows = shows
        case .undo(let undo):
            if !messages[idx].undos.contains(where: { $0.id == undo.id }) {
                messages[idx].undos.append(undo)
            }
        case .proposal(let proposal):
            if !messages[idx].proposals.contains(where: { $0.id == proposal.id }) {
                messages[idx].proposals.append(proposal)
            }
        case .citations(let cited):
            messages[idx].citations = cited
        case .error(_, let message):
            messages[idx].error = message
            errorMessage = message
        case .done:
            messages[idx].complete = true
            activeTool = nil
        case .ignored:
            break
        }
    }

    private func updateProposal(id: String, status: String, outcome: String?) {
        for msgIndex in messages.indices {
            if let propIndex = messages[msgIndex].proposals.firstIndex(where: { $0.id == id }) {
                messages[msgIndex].proposals[propIndex].status = status
                if let outcome {
                    messages[msgIndex].proposals[propIndex].outcome = outcome
                }
            }
        }
    }
}
