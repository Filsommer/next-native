// The dev build's icon badge (app-icon.ts devBadgeImage): a "DEV" pill drawn with CoreGraphics / CoreText.
// xcrun swift dev-badge.swift <out.png> <px> <ios|android> [<in.png>]
//   ios:     the icon (opaque: white without one) with the pill at its bottom
//   android: a transparent adaptive-icon layer (108 dp) with the pill inside the launcher's 66 dp safe circle
import CoreGraphics
import CoreText
import Foundation
import ImageIO

let args = CommandLine.arguments
let out = URL(fileURLWithPath: args[1]), px = Int(args[2])!, ios = args[3] == "ios", size = CGFloat(px)
let ctx = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                    bitmapInfo: (ios ? CGImageAlphaInfo.noneSkipLast : .premultipliedLast).rawValue)!  // iOS icons have no alpha
let rect = CGRect(x: 0, y: 0, width: size, height: size)
if ios { ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)); ctx.fill(rect) }
if args.count > 4, let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: args[4]) as CFURL, nil),
   let image = CGImageSourceCreateImageAtIndex(src, 0, nil) {
  ctx.interpolationQuality = .high
  ctx.draw(image, in: rect)
}
// the pill (fractions of the canvas; CoreGraphics' origin is the bottom left)
let (w, h, bottom): (CGFloat, CGFloat, CGFloat) = ios ? (0.50, 0.19, 0.08) : (40 / 108, 13 / 108, 28 / 108)
let pill = CGRect(x: (1 - w) / 2 * size, y: bottom * size, width: w * size, height: h * size)
let path = CGPath(roundedRect: pill, cornerWidth: pill.height / 2, cornerHeight: pill.height / 2, transform: nil)
ctx.addPath(path)
ctx.setFillColor(CGColor(red: 0.11, green: 0.11, blue: 0.118, alpha: 1)) // near black: reads on any icon colour
ctx.fillPath()
ctx.addPath(path)
ctx.setStrokeColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
ctx.setLineWidth(pill.height * 0.08)
ctx.strokePath()
// "DEV": bold system font, cap height 45 % of the pill, centred on the caps
let font = CTFontCreateUIFontForLanguage(.emphasizedSystem, pill.height * 0.45 / 0.7, nil)!
let text = NSAttributedString(string: "DEV", attributes: [kCTFontAttributeName as NSAttributedString.Key: font,
  kCTForegroundColorAttributeName as NSAttributedString.Key: CGColor(red: 1, green: 1, blue: 1, alpha: 1),
  kCTKernAttributeName as NSAttributedString.Key: pill.height * 0.04])
let line = CTLineCreateWithAttributedString(text)
let bounds = CTLineGetImageBounds(line, ctx)
ctx.textPosition = CGPoint(x: pill.midX - bounds.width / 2 - bounds.minX, y: pill.midY - CTFontGetCapHeight(font) / 2)
CTLineDraw(line, ctx)
let dest = CGImageDestinationCreateWithURL(out as CFURL, "public.png" as CFString, 1, nil)!
CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
if !CGImageDestinationFinalize(dest) { exit(1) }
