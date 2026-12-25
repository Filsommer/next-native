// A Server Action as a Flight payload carries it (`$h` row → `.tagged("ServerAction" | "BoundServerAction")`,
// FlightTreeBuilder): what a `<form action={…}>` posts without JavaScript, and what an island prop becomes.

import Foundation

struct NNServerReference: Equatable {
    let id: String
    /// Bound arguments (`action.bind(null, …)`, closures of inline actions) as JSON in React's reply encoding.
    let bound: String?

    init?(_ value: NNValue?) {
        switch value {
        case .tagged("ServerAction", let id)?:
            self.id = id
            bound = nil
        case .tagged("BoundServerAction", let v)?:
            guard let newline = v.firstIndex(of: "\n") else { return nil }
            id = String(v[..<newline])
            bound = String(v[v.index(after: newline)...])
        default:
            return nil
        }
    }

    /// `{"$nnAction": id, "bound": […]}` for islands.js.
    var islandProp: [String: Any] {
        var prop: [String: Any] = ["$nnAction": id]
        if let bound, let args = try? JSONSerialization.jsonObject(with: Data(bound.utf8)) { prop["bound"] = args }
        return prop
    }

    /// Next's server-reference-info mask: 00 is an action with no used
    /// arguments. The reply encoding of its empty argument list is `[]`.
    var clickRequest: String? {
        guard bound == nil, id.utf8.count == 42, id.hasPrefix("00"),
              id.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
        return #"{"id":"\#(id)","body":"[]"}"#
    }

    /// The hidden fields React DOM renders into such a form for submission without JavaScript (react-server-dom's
    /// `defaultEncodeFormAction`): `$ACTION_ID_<id>`, or `$ACTION_REF_<prefix>` plus the encodeReply parts of
    /// `{id, bound}` (the bound array is an outlined promise, part 1). Next checks that the descriptor starts with
    /// `{"id":"`, so the key order is React's, not sorted.
    func formFields(prefix: String) -> [(name: String, value: String)] {
        guard let bound else { return [("$ACTION_ID_" + id, "")] }
        let ref = "{\"id\":" + FlightJSON.string(id).text + ",\"bound\":\"$@1\"}"
        return [("$ACTION_REF_" + prefix, ""), ("$ACTION_\(prefix):0", ref), ("$ACTION_\(prefix):1", bound)]
    }
}
