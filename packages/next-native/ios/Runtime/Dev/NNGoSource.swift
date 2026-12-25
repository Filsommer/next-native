import Foundation

/// A Next Native Go showcase entry's "View source" link (NNGo.swift's NNGoShowcase; Android dev/NNGoSource.kt): the
/// entry's `source` read only as a path on the showcase's server (one leading `/`), so the list a server sends cannot
/// hand Safari another scheme (SFSafariViewController(url:) throws for any but http(s)) or another host. nil: Go shows
/// "not reachable". Vectors: ios/Tests/Routing/go-showcase-sources.json.
enum NNGoSource {
    static func url(_ source: String, server: URL) -> URL? {
        guard source.hasPrefix("/"), !source.hasPrefix("//"), let url = URL(string: source, relativeTo: server)?.absoluteURL,
              ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.scheme == server.scheme,
              url.host == server.host, url.port == server.port else { return nil }
        return url
    }
}
