#if DEBUG
// The last dev session on disk (Caches/next-native/dev): the companion's bundle files (same layout as the
// embedded `nn/` bundle) plus the images of every visited route, so a relaunch is styled before connecting. No route
// payloads: every launch and navigation streams its route from `next dev`, loading states included, as Chrome does
//.

import Foundation

enum NNDevCache {
    static let root = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("next-native/dev", isDirectory: true)

    /// The cached bundle, once a dev session downloaded one.
    static var bundleRoot: URL? {
        FileManager.default.fileExists(atPath: root.appendingPathComponent("manifest.json").path) ? root : nil
    }

    /// Downloads a route's root-relative `src`s (`/logo.svg`, `/_next/static/media/…`) into `public/`, where
    /// `NNBundle.resolveAsset` looks first. URLSession's cache revalidates them; changed files are rewritten.
    static func store(assets payload: NNRoutePayload, from origin: URL) {
        for src in Set(sources(payload.tree)) {
            guard let url = URL(string: src, relativeTo: origin) else { continue }
            let file = self.url("public/" + src.dropFirst().prefix { $0 != "?" })
            URLSession.shared.dataTask(with: url) { data, response, _ in
                guard let data, (response as? HTTPURLResponse)?.statusCode == 200, data != (try? Data(contentsOf: file)) else { return }
                try? write(data, to: file)
            }.resume()
        }
    }

    static func url(_ path: String) -> URL { root.appendingPathComponent(path) }

    /// The app directory the cached bundle was built for (NN_DEV_APP, written with it), nil before.
    static var app: String? { try? String(contentsOf: url("app"), encoding: .utf8) }

    static func write(_ data: Data, to url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }

    /// `src` props of elements and client components (next/image's static-import objects included).
    private static func sources(_ nodes: [NNNode]) -> [String] {
        nodes.flatMap { node -> [String] in
            switch node {
            case .element(_, _, let props, let children), .client(_, _, let props, let children):
                var found = sources(children)
                if let src = props["src"]?.string ?? props["src"]?.object?["src"]?.string, src.hasPrefix("/"), !src.hasPrefix("//") {
                    found.append(src)
                }
                return found
            case .suspense(let fallback, let children):
                return sources(fallback) + sources(children)
            default: // rows of a lazily parsed list load their images when shown
                return []
            }
        }
    }
}
#endif
