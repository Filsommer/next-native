// Flight.compose: one route payload from its segments' static prefetches (segment-cache-stage-2-per-segment). Apart
// from Flight.swift so the parse entry points compile as before. Android's flight/FlightCompose.kt twin.

import Foundation

extension Flight {
    /// One route payload from its segments' static prefetches (Next 16.4's segment cache: one response per segment
    /// request key, each a spine of the segments it carries; render-tree.ts reads each segment from its own entry).
    /// `keys[i]` is the segment request key `parts[i]` answered. The first part rendered from the root (not only a deeper
    /// segment's own filled boundary) is the base; each segment boundary (`nn-segment`) a part did not fill (a slot the
    /// response leaves out: no `segment`, or only pending slots inside) takes the boundary filled at the same slot and
    /// depth by a part whose key's nearest part above is that part's (slot@depth repeats in parallel slots: `@left` and
    /// `@right` each have a `children@4`; a key nests in the key above it), else by a sibling (a part under the same
    /// part above). The head comes from the first part with one; the flags are the parts' together (complete only when
    /// every part is). Android's Flight.compose twin.
    public static func compose(_ parts: [NNRoutePayload], keys: [String]) -> NNRoutePayload? {
        guard let base = parts.firstIndex(where: { !$0.tree.isEmpty && !$0.tree.allSatisfy(isFilledBoundary) }) else { return nil }
        var out = parts[base]
        guard parts.count > 1 else { return out }
        let paths = parts.indices.map { $0 < keys.count && keys[$0] != "/_index" ? keys[$0] : "" }
        var filled: [String: (node: NNNode, part: Int)] = [:] // "<part filled into> <slot>@<depth>"
        func collect(_ nodes: [NNNode], _ part: Int, into scope: Int) {
            for node in nodes {
                switch node {
                case .element(let tag, _, let props, let children):
                    if tag == "nn-segment", props["segment"] != nil, !isHole(children), let id = boundaryId(props), filled["\(scope) \(id)"] == nil {
                        filled["\(scope) \(id)"] = (node, part)
                    }
                    collect(children, part, into: scope)
                case .client(_, _, _, let children): collect(children, part, into: scope)
                case .suspense(let fallback, let children): collect(fallback, part, into: scope); collect(children, part, into: scope)
                default: break
                }
            }
        }
        var scopeAbove: [Int: Int] = [:] // a part's nearest part above (the scope it filled into)
        for i in parts.indices where i != base {
            let above = parts.indices.filter { $0 != i && !paths[i].isEmpty && paths[i].hasPrefix(paths[$0] + "/") }
            scopeAbove[i] = above.max { paths[$0].count < paths[$1].count } ?? base
            collect(parts[i].tree, i, into: scopeAbove[i]!)
        }
        // a boundary a part left out and no part below it fills: a sibling's under the same part above (both carry a
        // layout no key of its own covers: `/(tabs)/presentations/__DEFAULT__` and `…/@modal/(__SLOT__)/(.)photo/…` each
        // render the presentations layout, one with the @modal slot left out)
        func take(_ id: String, _ scope: Int) -> (node: NNNode, part: Int)? {
            var at: Int? = scope
            while let s = at {
                if let other = filled.removeValue(forKey: "\(s) \(id)") { return other } // (once: a part's boundary never fills itself)
                at = scopeAbove[s]
            }
            return nil
        }
        func fill(_ node: NNNode, _ scope: Int) -> NNNode {
            switch node {
            case .element(let tag, let key, let props, let children):
                if tag == "nn-segment", props["segment"] == nil || isHole(children), let id = boundaryId(props), let other = take(id, scope) {
                    // the layout above's loading.tsx is the Suspense inside this boundary, in the part that rendered that
                    // layout: kept around the content another part fills in (that part's spine has no layout data)
                    let node = fill(other.node, other.part)
                    guard children.count == 1, case .suspense(let fallback, _) = children[0],
                          case .element(let t, let k, let p, let c) = node, !(c.count == 1 && { if case .suspense = c[0] { true } else { false } }())
                    else { return node }
                    return .element(tag: t, key: k, props: p, children: [.suspense(fallback: fallback, children: c)])
                }
                return .element(tag: tag, key: key, props: props, children: children.map { fill($0, scope) })
            case .client(let ref, let key, let props, let children): return .client(ref, key: key, props: props, children: children.map { fill($0, scope) })
            case .suspense(let fallback, let children): return .suspense(fallback: fallback.map { fill($0, scope) }, children: children.map { fill($0, scope) })
            default: return node
            }
        }
        out.tree = out.tree.map { fill($0, base) }
        out.kind = .segmentPrefetch
        if out.head.isEmpty, let headed = parts.first(where: { !$0.head.isEmpty }) { out.head = headed.head; out.metadata = headed.metadata }
        func all(_ flag: (NNRoutePayload) -> Bool?) -> Bool? {
            let values = parts.map(flag)
            return values.contains(true) ? true : values.allSatisfy { $0 == false } ? false : nil
        }
        out.isComplete = parts.allSatisfy(\.isComplete)
        out.isPartial = all(\.isPartial)
        out.needsRuntimeRequest = all(\.needsRuntimeRequest)
        out.prefetchNeedsRuntime = all { $0.needsRuntimeRequest == true ? $0.prefetchNeedsRuntime : $0.needsRuntimeRequest }
        out.isFallback = parts.contains(where: \.isFallback)
        out.staleTime = parts.compactMap(\.staleTime).min()
        out.varyParams = parts.allSatisfy { $0.varyParams != nil } ? parts.reduce(into: Set()) { $0.formUnion($1.varyParams ?? []) } : nil
        out.shellVaryParams = nil
        out.shellBoundary = nil
        out.routeTree = nil
        for (i, p) in parts.enumerated() where i != base {
            for href in p.resources.css where !out.resources.css.contains(href) { out.resources.css.append(href) }
            for href in p.resources.scripts where !out.resources.scripts.contains(href) { out.resources.scripts.append(href) }
            for href in p.resources.fonts where !out.resources.fonts.contains(href) { out.resources.fonts.append(href) }
            for ref in p.clientModules where !out.clientModules.contains(ref) { out.clientModules.append(ref) }
        }
        return out
    }

    /// A segment's own response below the root: its filled boundary (an implicit root's output is an unfilled one).
    private static func isFilledBoundary(_ node: NNNode) -> Bool {
        if case .element("nn-segment", _, let props, let children) = node { props["segment"] != nil && !isHole(children) } else { false }
    }

    /// Nothing but slots the response left out (`.pending("slot:…")`), also inside a loading boundary.
    private static func isHole(_ nodes: [NNNode]) -> Bool {
        !nodes.isEmpty && nodes.allSatisfy { node in
            switch node {
            case .pending(let chunk): chunk.hasPrefix("slot:")
            case .suspense(_, let children): isHole(children)
            default: false
            }
        }
    }

    private static func boundaryId(_ props: NNObject) -> String? {
        guard case .string(let slot)? = props["slot"], case .number(let depth)? = props["depth"] else { return nil }
        return "\(slot)@\(Int(depth))"
    }
}
