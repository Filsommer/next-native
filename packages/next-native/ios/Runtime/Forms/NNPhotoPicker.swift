// PHPickerViewController reached through the Objective-C runtime, so that PhotosUI is only loaded when the library is
// first opened: linking it costs every launch ~5 MiB of dirty memory and a few ms of dyld time (it pulls in the
// AVFoundation, CoreMedia, CoreLocation… overlays). Used by `<input type=file>` (NNFileControl) and the Camera module.

import ObjectiveC
import UIKit

public enum NNPhotoPicker { // public: the Camera module (modules/camera) calls it from the app's module
    /// Up to `limit` items (0: any number) of images and/or videos, HEIC transcoded when needed (`.compatible`).
    public static func make(delegate: NNPhotoPickerDelegate, limit: Int = 1, images: Bool = true, videos: Bool = false) -> UIViewController? {
        guard dlopen("/System/Library/Frameworks/PhotosUI.framework/PhotosUI", RTLD_LAZY) != nil,
              let configuration = (conforming("PHPickerConfiguration", to: PickerConfiguration.self) as? PickerConfiguration.Type)?.init(),
              let filters = conforming("PHPickerFilter", to: PickerFilters.self) as? PickerFilters.Type,
              let pickerType = conforming("PHPickerViewController", to: Picker.self) as? Picker.Type,
              let delegateProtocol = NSProtocolFromString("PHPickerViewControllerDelegate") else { return nil }
        configuration.selectionLimit = limit
        configuration.filter = images && videos ? filters.any([filters.imagesFilter, filters.videosFilter]) : videos ? filters.videosFilter : filters.imagesFilter
        configuration.preferredAssetRepresentationMode = 2 // .compatible
        if let delegateClass = object_getClass(delegate) { class_addProtocol(delegateClass, delegateProtocol) }
        let picker = pickerType.init(configuration: configuration)
        picker.delegate = delegate
        return picker as? UIViewController
    }

    /// The PhotosUI class, declared to conform to our mirror of its interface (so Swift can call it with normal ARC).
    private static func conforming(_ name: String, to mirror: Protocol) -> AnyClass? {
        guard let cls = NSClassFromString(name) else { return nil }
        class_addProtocol(cls, mirror)
        return cls
    }
}

@objc private protocol PickerConfiguration {
    init()
    var selectionLimit: Int { get set }
    var filter: NSObject? { get set }
    var preferredAssetRepresentationMode: Int { get set }
}

@objc private protocol PickerFilters {
    static var imagesFilter: NSObject { get }
    static var videosFilter: NSObject { get }
    @objc(anyFilterMatchingSubfilters:) static func any(_ filters: [NSObject]) -> NSObject
}

@objc private protocol Picker {
    init(configuration: PickerConfiguration)
    var delegate: NNPhotoPickerDelegate? { get set }
}

/// Mirrors PHPickerViewControllerDelegate (results are PHPickerResults: `value(forKey: "itemProvider")`).
@objc public protocol NNPhotoPickerDelegate {
    @objc(picker:didFinishPicking:) func picker(_ picker: UIViewController, didFinishPicking results: [NSObject])
}

/// PHPicker doesn't call its delegate on a swipe. A presenter dismissing its stack calls neither delegate.
/// Keep one cancellation per presentation, consumed before any asynchronous work on a selection.
public final class NNPickerDismissal: NSObject, UIAdaptivePresentationControllerDelegate {
    private static var key: UInt8 = 0
    private var cancel: (() -> Void)?

    public static func watch(_ picker: UIViewController, cancel: @escaping () -> Void) {
        let observer = NNPickerDismissal()
        observer.cancel = cancel
        objc_setAssociatedObject(picker, &key, observer, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        // Files owns its presentation delegate and sends documentPickerWasCancelled on a swipe.
        if !(picker is UIDocumentPickerViewController) { picker.presentationController?.delegate = observer }
    }

    /// The picker delegate won the race with dismissal. Ignore duplicate or late callbacks from this picker.
    public static func finish(_ picker: UIViewController) -> Bool {
        guard let observer = objc_getAssociatedObject(picker, &key) as? NNPickerDismissal, observer.cancel != nil else { return false }
        observer.cancel = nil
        return true
    }

    public func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        let action = cancel
        cancel = nil
        action?()
    }

    deinit {
        if let cancel { DispatchQueue.main.async { cancel() } }
    }
}
