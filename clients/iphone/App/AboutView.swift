import SwiftUI

struct AboutView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var source: String?
    private let info = AppBuildInfo()

    var body: some View {
        NavigationStack {
            Form {
                LabeledContent("Version", value: info.version)
                LabeledContent("Build", value: info.build)
                LabeledContent("Install source", value: source ?? "Checking…")
                LabeledContent("Build configuration", value: AppBuildInfo.configuration)
                LabeledContent("Bundle ID", value: info.bundleID)
            }
            .navigationTitle("About fn internet")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .task { source = await AppBuildInfo.installationSource() }
        }
    }
}
