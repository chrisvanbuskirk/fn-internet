import SwiftUI
import UIKit

struct SaveURLSheet: View {
    let library: LibraryModel
    @Environment(\.dismiss) private var dismiss
    @State private var urlText = ""
    @State private var titleText = ""
    @State private var clipboardURL: String?
    @State private var saving = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://example.org/article", text: $urlText)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .submitLabel(.done)
                        .onSubmit { save() }
                        .disabled(saving)
                    if let paste = clipboardURL, paste != urlText {
                        Button {
                            urlText = paste
                        } label: {
                            Label("Paste link from clipboard", systemImage: "doc.on.clipboard")
                        }
                        .disabled(saving)
                    }
                } header: {
                    Text("Web address")
                } footer: {
                    Text("Your Mac fetches and keeps the article’s text in Saved without adding a subscription.")
                }

                Section("Optional title") {
                    TextField("Leave blank to use page title", text: $titleText)
                        .disabled(saving)
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .foregroundStyle(.red)
                    }
                }
            }
            .formStyle(.grouped)
            .onAppear {
                if let paste = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines),
                   LibraryItem.safeWebURL(paste) != nil {
                    clipboardURL = paste
                } else {
                    clipboardURL = nil
                }
            }
            .navigationTitle("Save link")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                    } else {
                        Button("Save") { save() }
                            .disabled(urlText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            }
        }
        #if targetEnvironment(macCatalyst)
        .frame(minWidth: 420, minHeight: 300)
        #endif
    }

    private func save() {
        guard !saving else { return }
        saving = true
        errorMessage = nil
        let target = urlText
        let customTitle = titleText.trimmingCharacters(in: .whitespacesAndNewlines)
        Task {
            defer { saving = false }
            do {
                _ = try await library.saveWebURL(target, title: customTitle.isEmpty ? nil : customTitle)
                dismiss()
            } catch {
                errorMessage = (error as? ReaderError)?.errorDescription ?? "Could not save that address."
            }
        }
    }
}
