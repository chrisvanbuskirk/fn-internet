import SwiftUI
import UIKit

/// Loads a private library image through the server's authenticated image endpoint with ETag caching.
struct LibraryImageView: View {
    let library: LibraryModel
    let path: String
    var contentMode: ContentMode = .fill
    var cornerRadius: CGFloat = 10
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .aspectRatio(contentMode: contentMode)
            } else if !failed {
                Rectangle()
                    .fill(Color.secondary.opacity(0.12))
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        .task(id: path) {
            image = nil
            failed = false
            let data = await library.imageData(for: path)
            guard !Task.isCancelled else { return }
            if let data, let decoded = UIImage(data: data) {
                image = decoded
            } else {
                failed = true
            }
        }
    }
}

struct AvatarImageView: View {
    let library: LibraryModel
    let path: String?
    let fallbackName: String
    var size: CGFloat = 34
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
            } else {
                ZStack {
                    Circle().fill(Color.secondary.opacity(0.18))
                    Text(String(fallbackName.prefix(1)).uppercased())
                        .font(.system(size: size * 0.44, weight: .semibold, design: .rounded))
                        .foregroundStyle(.secondary)
                }
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .task(id: path) {
            image = nil
            guard let path else { return }
            let data = await library.imageData(for: path)
            guard !Task.isCancelled else { return }
            if let data, let decoded = UIImage(data: data) {
                image = decoded
            }
        }
    }
}
