// glimm's band, natively: the "Glimm" module the glimm shim calls (src/runtime/shims/glimm.js
// ). The twin of android/…/render/NNGlimmBand.kt.
//
// glimm 0.4.1 plays its WebGL band over the viewport around a navigation; this is its covered sweep (the path of
// browsers without View Transitions) above the app's window: `cover` sweeps the band with the page's colour behind it
// (the curtain, a soft edge 6 % wide on the band's centre: glimm's mask) until the curtain covers the screen; the shim
// then navigates (NNRouter shows the route without its push / pop slide while `covers`) and calls `reveal`: the band
// crosses again, the curtain uncovering the new page behind it, then the band fades (outroMs). `hide` lifts the curtain
// at once (the new page is late, as glimm's HOLD_MS), `cancel` removes everything. The band is glimm's fragment shader
// in Metal (full-bleed: no feather, curve 0, span 1); the uniforms are glimm's. No Metal: a short cross-fade through
// the page's colour instead.

import Metal
import QuartzCore
import UIKit

final class NNGlimmModule: NSObject, NNModule {
    static let moduleName = "Glimm"
    init(context: NNModuleContext) {}

    func call(_ method: String, args: [Any], promise: NNPromise) {
        MainActor.assumeIsolated {
            switch method {
            case "cover": NNGlimmBand.cover(args.first as? [String: Any] ?? [:], promise)
            case "reveal": NNGlimmBand.reveal(promise)
            case "hide": NNGlimmBand.current?.hideCurtain(); promise.resolve(nil)
            case "cancel": NNGlimmBand.current?.finish(false); promise.resolve(nil)
            default: promise.reject("E_NO_METHOD", "Glimm.\(method) does not exist")
            }
        }
    }
}

@MainActor
final class NNGlimmBand: NSObject {
    /// The curtain covers the screen: a navigation now shows its page without the slide (NNRouter.animates).
    static var covers: Bool { current?.phase == .hold && current?.curtain.isHidden == false }
    fileprivate(set) static var current: NNGlimmBand?
    private static let epoch = CACurrentMediaTime()
    private static let hueShift = Float.random(in: 0..<0.4) // glimm's, once per controller

    private enum Phase { case cover, hold, reveal, outro }
    private var phase = Phase.cover
    private let view = UIView()
    private let curtain = CALayer()
    private let mask = CAGradientLayer()
    private let band: CAMetalLayer?
    private var link: CADisplayLink?
    private var promise: NNPromise?
    private var phaseStart: CFTimeInterval = 0
    private var phaseMs = 0.0
    private var from = 0.0 // the cover's starting progress (a sweep taking over one that was covering)
    private var progress = 0.0
    private var o: [String: Any]

    private init(window: UIWindow, options: [String: Any]) {
        o = options
        band = Self.pipeline == nil ? nil : CAMetalLayer()
        super.init()
        view.frame = window.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.isUserInteractionEnabled = false
        view.layer.addSublayer(curtain)
        if let band {
            band.device = Self.device
            band.pixelFormat = .bgra8Unorm
            band.isOpaque = false
            band.framebufferOnly = true
            view.layer.addSublayer(band)
            curtain.mask = mask
        }
        window.addSubview(view)
        layout()
    }

    static func cover(_ options: [String: Any], _ promise: NNPromise) {
        guard let window = NNAppShell.router?.view.window else { return promise.resolve(true) }
        var start = 0.0
        if let band = current, band.view.window === window {
            // glimm's curtain.begin: a covered screen stays covered, a cover in the same direction goes on from there
            start = band.phase == .hold || band.phase == .reveal || band.phase == .outro ? 1
                : band.o["direction"] as? String == options["direction"] as? String ? band.progress : 0
            band.finish(false)
        }
        let band = NNGlimmBand(window: window, options: options)
        current = band
        band.from = start
        band.promise = promise
        band.curtain.backgroundColor = (NNAppShell.router?.screen?.view.backgroundColor ?? .systemBackground).cgColor
        band.begin(.cover, ms: band.band == nil ? 150 : band.number("sweepMs", 1100) * band.number("midpoint", 0.56) * (1 - start))
    }

    static func reveal(_ promise: NNPromise) {
        guard let band = current, band.phase == .hold else { return promise.resolve(true) }
        band.promise = promise
        band.begin(.reveal, ms: band.band == nil ? 150 : band.number("sweepMs", 1100) * (1 - band.number("midpoint", 0.56)))
    }

    func hideCurtain() { curtain.isHidden = true }

    /// Removes the band; its pending call resolves `completed`.
    func finish(_ completed: Bool) {
        link?.invalidate()
        link = nil
        view.removeFromSuperview()
        if Self.current === self { Self.current = nil }
        let p = promise
        promise = nil
        p?.resolve(completed)
    }

    private func number(_ key: String, _ fallback: Double) -> Double {
        (o[key] as? NSNumber)?.doubleValue ?? fallback
    }

    private func begin(_ next: Phase, ms: Double) {
        phase = next
        phaseStart = CACurrentMediaTime()
        phaseMs = next == .outro ? ms : max(80, ms) // (glimm's playSweep: at least 80 ms a pass)
        if link == nil {
            let link = CADisplayLink(target: self, selector: #selector(tick))
            link.add(to: .main, forMode: .common)
            self.link = link
        }
        link?.isPaused = false
        tick()
    }

    /// glimm's easing, sampled by the shim (65 values over 0...1), at `x`.
    private func eased(_ x: Double) -> Double {
        guard let table = o["easing"] as? [NSNumber], table.count > 1 else { return x }
        let f = min(max(x, 0), 1) * Double(table.count - 1), i = min(Int(f), table.count - 2)
        return table[i].doubleValue + (table[i + 1].doubleValue - table[i].doubleValue) * (f - Double(i))
    }

    @objc private func tick() {
        let raw = phaseMs <= 0 ? 1 : min(1, (CACurrentMediaTime() - phaseStart) * 1000 / phaseMs)
        let peak = min(max(number("peakAlpha", 1), 0), 1.5)
        switch phase {
        case .cover:
            progress = from + (1 - from) * eased(raw)
            update(curtain: progress, covering: true, band: progress, alpha: peak)
            if raw >= 1 { // covered: the curtain holds, the band is gone; the shim navigates
                phase = .hold
                update(curtain: 1, covering: true, band: 0, alpha: 0)
                link?.isPaused = true
                let p = promise
                promise = nil
                p?.resolve(true)
            }
        case .hold: break
        case .reveal:
            progress = eased(raw)
            update(curtain: progress, covering: false, band: progress, alpha: peak)
            if raw >= 1 {
                curtain.isHidden = true
                begin(.outro, ms: band == nil ? 0 : number("outroMs", 220))
            }
        case .outro:
            let e = raw < 0.5 ? 4 * raw * raw * raw : 1 - pow(-2 * raw + 2, 3) / 2 // easeInOutCubic
            update(curtain: 1, covering: false, band: 1, alpha: peak * (1 - e))
            if raw >= 1 { finish(true) }
        }
    }

    private func layout() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        curtain.frame = view.bounds
        if let band {
            band.frame = view.bounds
            let scale = min(view.window?.screen.scale ?? 2, 2) // glimm caps the device pixel ratio at 2
            band.drawableSize = CGSize(width: view.bounds.width * scale, height: view.bounds.height * scale)
        }
        CATransaction.commit()
    }

    /// The curtain's edge at `p` (glimm's covered sweep: (-0.2 + 1.4p) along the travel axis, 6 % soft), and the band.
    private func update(curtain p: Double, covering: Bool, band progress: Double, alpha: Double) {
        if view.bounds.size != view.window?.bounds.size { layout() }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let direction = o["direction"] as? String ?? "ltr"
        if band == nil { // the cross-fade: the curtain's opacity
            curtain.opacity = Float(covering ? p : 1 - p)
        } else if phase == .hold {
            curtain.mask = nil
        } else {
            curtain.mask = mask
            // the gradient runs from 0.25 before the screen to 0.25 after it (locations stay in 0...1)
            let b = view.bounds, horizontal = direction == "ltr" || direction == "rtl"
            mask.frame = horizontal ? b.insetBy(dx: -b.width * 0.25, dy: 0) : b.insetBy(dx: 0, dy: -b.height * 0.25)
            let forward = direction == "ltr" || direction == "ttb"
            mask.startPoint = horizontal ? CGPoint(x: forward ? 0 : 1, y: 0.5) : CGPoint(x: 0.5, y: forward ? 0 : 1)
            mask.endPoint = horizontal ? CGPoint(x: forward ? 1 : 0, y: 0.5) : CGPoint(x: 0.5, y: forward ? 1 : 0)
            let edge = -0.2 + 1.4 * p
            mask.locations = [NSNumber(value: (edge - 0.03 + 0.25) / 1.5), NSNumber(value: (edge + 0.03 + 0.25) / 1.5)]
            let solid = UIColor.black.cgColor, clear = UIColor.clear.cgColor
            mask.colors = covering ? [solid, clear] : [clear, solid]
        }
        CATransaction.commit()
        draw(progress: progress, alpha: alpha, direction: direction)
    }

    // MARK: Metal

    private static let device = MTLCreateSystemDefaultDevice()
    private static let pipeline: MTLRenderPipelineState? = {
        guard let device, let library = try? device.makeLibrary(source: shader, options: nil) else { return nil }
        let d = MTLRenderPipelineDescriptor()
        d.vertexFunction = library.makeFunction(name: "nn_glimm_vertex")
        d.fragmentFunction = library.makeFunction(name: "nn_glimm_fragment")
        d.colorAttachments[0].pixelFormat = .bgra8Unorm
        return try? device.makeRenderPipelineState(descriptor: d)
    }()
    private static let queue = device?.makeCommandQueue()

    private func draw(progress: Double, alpha: Double, direction: String) {
        guard let band, let pipeline = Self.pipeline, let drawable = band.nextDrawable(),
              let buffer = Self.queue?.makeCommandBuffer() else { return }
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = drawable.texture
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        pass.colorAttachments[0].storeAction = .store
        if alpha > 0, let encoder = buffer.makeRenderCommandEncoder(descriptor: pass) {
            var u = uniforms(progress: progress, alpha: alpha, direction: direction, size: band.drawableSize)
            encoder.setRenderPipelineState(pipeline)
            encoder.setFragmentBytes(&u, length: u.count * MemoryLayout<Float>.stride, index: 0)
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
            encoder.endEncoding()
        } else {
            buffer.makeRenderCommandEncoder(descriptor: pass)?.endEncoding()
        }
        buffer.present(drawable)
        buffer.commit()
    }

    /// glimm's uniforms, in the shader's order (`u[…]` below).
    private func uniforms(progress: Double, alpha: Double, direction: String, size: CGSize) -> [Float] {
        let clamp = { (k: String, d: Double, lo: Double, hi: Double) in Float(min(max(self.number(k, d), lo), hi)) }
        let (axis, start, end): (Float, Float, Float) = switch direction { // glimm's dirToUniforms (overscan 0.2)
        case "rtl": (0, 1.2, -0.2)
        case "ttb": (1, 1.2, -0.2)
        case "btt": (1, -0.2, 1.2)
        default: (0, -0.2, 1.2)
        }
        var u: [Float] = [Float(size.width), Float(size.height), Float(CACurrentMediaTime() - Self.epoch), Float(progress),
                          Float(alpha), clamp("bandTight", 14, 0.1, 200), start, end, Self.hueShift, axis,
                          clamp("waveAmount", 0, 0, 2), clamp("rippleAmount", 1, 0, 2), clamp("waveSpeed", 1, 0, 3),
                          clamp("brightness", 1, 0, 1.5), clamp("swellAmount", 0.55, 0, 1)]
        let palette = o["palette"] as? [String: Any]
        for k in ["a", "b", "c", "d"] {
            let v = palette?[k] as? [NSNumber] ?? []
            u += (0..<3).map { $0 < v.count ? v[$0].floatValue : 0.5 }
        }
        return u
    }

    // glimm 0.4.1's FS (src/core/shader.ts) in MSL, without the feather, curve and span (full-bleed defaults)
    private static let shader = """
    #include <metal_stdlib>
    using namespace metal;
    struct V { float4 position [[position]]; };
    vertex V nn_glimm_vertex(uint id [[vertex_id]]) {
      float2 p = float2((id << 1) & 2, id & 2);
      V v; v.position = float4(p * 2.0 - 1.0, 0.0, 1.0); return v;
    }
    static float3 pal(float t, float3 a, float3 b, float3 c, float3 d) { return a + b * cos(2.0 * M_PI_F * (c * t + d)); }
    fragment float4 nn_glimm_fragment(V in [[stage_in]], constant float *u [[buffer(0)]]) {
      float2 uv = float2(in.position.x / u[0], 1.0 - in.position.y / u[1]); // GL's gl_FragCoord: origin bottom-left
      float progress = u[3], alpha = u[4], bandTight = u[5], posStart = u[6], posEnd = u[7], hueShift = u[8], dir = u[9];
      float3 A = float3(u[15], u[16], u[17]), B = float3(u[18], u[19], u[20]), C = float3(u[21], u[22], u[23]), D = float3(u[24], u[25], u[26]);
      float axis = mix(uv.x, uv.y, dir), cross = mix(uv.y, uv.x, dir);
      float pos = posStart + progress * (posEnd - posStart);
      float tw = u[2] * u[12];
      float waveX = sin(cross * 4.2 + tw * 0.08 + 0.3) * 0.004 * u[10];
      float d = (axis - pos) - waveX;
      float band = exp(-d * d * bandTight);
      float dh = -2.0 * d * bandTight * band;
      float2 slope = float2(mix(dh, 0.0, dir), mix(0.0, dh, dir));
      float3 N = normalize(float3(-slope.x * 0.18, slope.y * 0.18, 1.0));
      float behind = max(-d * sign(posEnd - posStart), 0.0);
      float trail = smoothstep(0.0, 0.08, behind) * (1.0 - smoothstep(0.12, 0.65, behind)) * 0.10;
      float focus = 4.0 * progress * (1.0 - progress);
      float halo = exp(-d * d * 2.5) * 0.05 * focus;
      float intensity = clamp(max(band, trail) + halo * (1.0 - band), 0.0, 1.0);
      float ripple = sin(cross * 12.0 + axis * 3.0 + tw * 0.40) * 0.015 * u[11];
      float t = N.x * 0.12 + N.y * 0.08 + axis * 0.90 + cross * 0.16 + ripple + hueShift + u[2] * 0.04;
      float3 col = (pal(t, A, B, C, D) * 0.50 + pal(t - 0.18, A, B, C, D) * 0.25 + pal(t + 0.18, A, B, C, D) * 0.25) * u[13];
      float3 H = normalize(normalize(float3(0.35, 0.55, 0.9)) + float3(0.0, 0.0, 1.0));
      float fresnel = pow(1.0 - clamp(N.z, 0.0, 1.0), 3.0);
      float spec = pow(clamp(dot(N, H), 0.0, 1.0), 80.0);
      float entry = mix(0.2, 1.0, focus);
      float bodyA = intensity * alpha * entry;
      float high = band * alpha * entry * u[14];
      float3 emit = (col * fresnel * 0.55 + float3(spec) * 1.1) * high;
      return float4(col * bodyA + emit, min(bodyA + (fresnel * 0.4 + spec * 0.9) * high, 1.0));
    }
    """
}
