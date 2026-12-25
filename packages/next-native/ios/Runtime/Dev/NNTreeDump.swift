// Debug (`-NNDumpTree YES`): writes Documents/nn-tree.json 1.5 s (`-NNDumpTreeDelay <s>`: later, a page that loads in
// stages) after the first content frame: every element box (tag,
// classes, depth, frame in CSS px in document coordinates, its text), the format of Android's NNScreen.dump, for the
// frame comparison with the web reference (android/tests/frame-compare.mjs).

import UIKit

#if !NN_STRIP_DIAGNOSTICS
enum NNTreeDump {
    static func scheduleIfRequested() {
        guard UserDefaults.standard.bool(forKey: "NNDumpTree") else { return }
        let delay = UserDefaults.standard.double(forKey: "NNDumpTreeDelay")
        DispatchQueue.main.asyncAfter(deadline: .now() + (delay > 0 ? delay : 1.5)) {
            guard let doc = NNGridEngine.document, let root = doc.root else { return }
            var boxes: [[String: Any]] = []
            func walk(_ el: NNElement, _ depth: Int) {
                if let box = el.box {
                    let f = box.view.convert(box.view.bounds, to: doc.view)
                    boxes.append(["tag": el.tag, "cls": el.className, "depth": depth, "x": f.minX, "y": f.minY, "w": f.width, "h": f.height,
                                  "text": String(el.textContent.trimmingCharacters(in: .whitespacesAndNewlines).prefix(40))])
                }
                for c in el.flowChildren where !c.isText { walk(c, depth + 1) }
            }
            walk(root, 0)
            let json: [String: Any] = ["boxes": boxes, "contentHeight": doc.contentSize.height]
            guard let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first,
                  let data = try? JSONSerialization.data(withJSONObject: json, options: [.prettyPrinted]) else { return }
            try? data.write(to: dir.appendingPathComponent("nn-tree.json"), options: .atomic)
        }
    }
}
#else
// NN_STRIP_DIAGNOSTICS (plain release builds, build-direct.sh): no dump
enum NNTreeDump { static func scheduleIfRequested() {} }
#endif
