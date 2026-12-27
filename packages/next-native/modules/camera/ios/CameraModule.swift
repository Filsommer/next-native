// `next-native/camera` on iOS (SPEC §4.9): the camera through UIImagePickerController when there is one, else the
// photo library through PHPicker (simulator; out of process, no permission needed). The picked image is downsampled
// off the main thread with ImageIO to `maxSize` px on its longest side and written as a JPEG to Caches/nn-camera.
// takePhoto resolves {uri: "file://…", width, height, source: "camera" | "library"}, or null when cancelled.
//
// PhotosUI is loaded on first use (Runtime/Forms/NNPhotoPicker.swift, shared with `<input type=file>`).

import ImageIO
import UIKit

final class CameraModule: NSObject, NNModule {
    static let moduleName = "Camera"

    private weak var context: NNModuleContext?
    private var pending: (promise: NNPromise, maxSize: Int)?

    init(context: NNModuleContext) {
        self.context = context
    }

    func call(_ method: String, args: [Any], promise: NNPromise) {
        switch method {
        case "isAvailable":
            promise.resolve(UIImagePickerController.isSourceTypeAvailable(.camera))
        case "takePhoto":
            takePhoto(args.first as? [String: Any] ?? [:], promise)
        default:
            promise.reject("E_NO_METHOD", "Camera.\(method) does not exist")
        }
    }

    private func takePhoto(_ options: [String: Any], _ promise: NNPromise) {
        guard pending == nil else { return promise.reject("E_BUSY", "a photo is already being taken") }
        guard let presenter = context?.presentingViewController else { return promise.reject("E_NO_SCREEN", "nothing to present the camera from") }
        // still presenting (a picker being dismissed): UIKit would refuse the presentation and `pending` never settle
        guard presenter.presentedViewController == nil else { return promise.reject("E_BUSY", "the previous picker is still closing") }
        let picker: UIViewController
        if UIImagePickerController.isSourceTypeAvailable(.camera) {
            let camera = UIImagePickerController()
            camera.sourceType = .camera
            camera.delegate = self
            picker = camera
        } else if options["fallbackToLibrary"] as? Bool ?? true {
            guard let library = NNPhotoPicker.make(delegate: self) else { return promise.reject("E_NO_LIBRARY", "PhotosUI is unavailable") }
            picker = library
        } else {
            return promise.reject("E_NO_CAMERA", "this device has no camera")
        }
        pending = (promise, (options["maxSize"] as? NSNumber)?.intValue ?? 1024)
        NNPickerDismissal.watch(picker) { [weak self] in self?.settle(nil, source: nil) }
        presenter.present(picker, animated: true)
    }

    /// Main thread. `source` is nil when the user cancelled.
    private func settle(_ photo: Photo?, source: String?) {
        guard let promise = pending?.promise else { return }
        pending = nil
        if let source, let photo {
            promise.resolve(["uri": photo.url.absoluteString, "width": photo.width, "height": photo.height, "source": source])
        } else if source != nil {
            promise.reject("E_IMAGE", "could not read the picked image")
        } else {
            promise.resolve(nil)
        }
    }

    private struct Photo { let url: URL; let width: Int; let height: Int }

    /// Downsamples `source` (EXIF orientation applied) and writes it as a JPEG to Caches/nn-camera. Any thread.
    private static func writeJPEG(_ source: CGImageSource, maxSize: Int) -> Photo? {
        let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        let longest = max(props?[kCGImagePropertyPixelWidth] as? Int ?? 0, props?[kCGImagePropertyPixelHeight] as? Int ?? 0)
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: max(1, longest > 0 ? min(maxSize, longest) : maxSize),
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent("nn-camera"),
              (try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)) != nil else { return nil }
        let url = dir.appendingPathComponent(UUID().uuidString + ".jpg")
        guard let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.jpeg" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        return CGImageDestinationFinalize(dest) ? Photo(url: url, width: image.width, height: image.height) : nil
    }
}

extension CameraModule: UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        guard NNPickerDismissal.finish(picker) else { return }
        picker.dismiss(animated: true)
        guard let image = info[.originalImage] as? UIImage, let maxSize = pending?.maxSize else { return settle(nil, source: "camera") }
        DispatchQueue.global(qos: .userInitiated).async {
            let photo = image.jpegData(compressionQuality: 1)
                .flatMap { CGImageSourceCreateWithData($0 as CFData, nil) }
                .flatMap { Self.writeJPEG($0, maxSize: maxSize) }
            DispatchQueue.main.async { self.settle(photo, source: "camera") }
        }
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        guard NNPickerDismissal.finish(picker) else { return }
        picker.dismiss(animated: true)
        settle(nil, source: nil)
    }
}

extension CameraModule: NNPhotoPickerDelegate {
    func picker(_ picker: UIViewController, didFinishPicking results: [NSObject]) {
        guard NNPickerDismissal.finish(picker) else { return }
        picker.dismiss(animated: true)
        guard let provider = results.first?.value(forKey: "itemProvider") as? NSItemProvider, let maxSize = pending?.maxSize else {
            return settle(nil, source: nil)
        }
        provider.loadFileRepresentation(forTypeIdentifier: "public.image") { url, _ in
            // Background queue; the file is deleted when this returns, so it is read (and downsampled) right here.
            let photo = url
                .flatMap { CGImageSourceCreateWithURL($0 as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary) }
                .flatMap { Self.writeJPEG($0, maxSize: maxSize) }
            DispatchQueue.main.async { self.settle(photo, source: "library") }
        }
    }
}
