import SwiftUI
import QuartzCore

// Same 36 x 50 patch as draw_iidx_lamp_bar in select_overlay_macos.mm.
// Rasterize the small set of phases once, never per camera frame or per row.
private enum WheelLamp: String, CaseIterable {
    case assist = "A-CLEAR", easy = "E-CLEAR", clear = "CLEAR", hard = "H-CLEAR"
    case ex = "EXH", full = "FC", failed = "FAILED"

    init?(name: String) {
        switch name {
        case "EXH-CLEAR": self = .ex
        case "FULLCOMBO": self = .full
        default: self.init(rawValue: name)
        }
    }

    var fps: Int {
        switch self {
        case .failed: return 30
        case .ex: return 15
        case .full: return 5
        default: return 0
        }
    }

    var phaseCount: Int {
        switch self {
        case .failed: return 6
        case .ex: return 2
        case .full: return 3
        default: return 1
        }
    }

    func phase(at time: TimeInterval) -> Int {
        Int(time * Double(fps)) % phaseCount
    }

    private static let tiles = Dictionary(uniqueKeysWithValues: allCases.map { lamp in
        (lamp, (0..<lamp.phaseCount).map { lamp.render($0) })
    })

    func tile(at time: TimeInterval) -> CGImage? {
        Self.tiles[self]?[phase(at: time)]
    }

    private func color(_ phase: Int) -> (CGFloat, CGFloat, CGFloat) {
        switch self {
        case .assist: return (0.78, 0.22, 1)
        case .easy: return (0.21, 1, 0.25)
        case .clear: return (0.29, 0.84, 0.93)
        case .hard: return (0.94, 0.95, 0.95)
        case .ex: return phase == 0 ? (1, 0.94, 0.05) : (1, 0.08, 0.14)
        case .full: return [(0, 0.92, 1), (1, 0.94, 0.10), (1, 0.30, 0.95)][phase]
        case .failed:
            let v = 0.5 + 0.5 * cos(CGFloat(phase) * .pi / 3)
            return (0.19 + 0.57 * v, 0.06 - 0.04 * v, 0.09 + 0.03 * v)
        }
    }

    private func render(_ phase: Int) -> CGImage? {
        let scale = 3
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let cg = CGContext(data: nil, width: 36 * scale, height: 50 * scale,
                                 bitsPerComponent: 8, bytesPerRow: 0, space: space,
                                 bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        cg.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
        cg.translateBy(x: 6, y: 1)
        cg.scaleBy(x: 24.0 / 25.0, y: 1)
        let outline = CGMutablePath()
        let points: [(CGFloat, CGFloat)] = [
            (0, 5), (5, 0), (25, 0), (25, 5), (20, 5),
            (20, 43), (25, 43), (25, 48), (5, 48), (0, 43)
        ]
        outline.addLines(between: points.map { CGPoint(x: $0.0, y: $0.1) })
        outline.closeSubpath()
        let (r, g, b) = color(phase)
        cg.saveGState()
        cg.setShadow(offset: .zero, blur: CGFloat(6 * scale),
                     color: CGColor(red: r, green: g, blue: b, alpha: 0.55))
        cg.setFillColor(red: r, green: g, blue: b, alpha: 1)
        cg.addPath(outline)
        cg.fillPath()
        cg.restoreGState()
        cg.addPath(outline)
        cg.clip()
        func band(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat,
                  _ grey: CGFloat, _ alpha: CGFloat) {
            cg.setFillColor(gray: grey, alpha: alpha)
            cg.fill(CGRect(x: x, y: y, width: w, height: h))
        }
        band(0, 0, 2, 48, 0, 0.18)
        band(2, 0, 1, 48, 1, 0.46)
        band(3, 0, 1, 48, 1, 0.18)
        band(16, 5, 2, 38, 1, 0.27)
        band(1, 2, 23, 3, 1, 0.12)
        band(1, 43, 23, 3, 1, 0.16)
        band(18, 5, 2, 38, 0, 0.24)
        band(0, 0, 25, 2, 0, 0.14)
        band(0, 46, 25, 2, 1, 0.33)
        cg.addPath(outline)
        cg.setLineWidth(2)
        cg.setStrokeColor(gray: 0, alpha: 0.32)
        cg.strokePath()
        return cg.makeImage()
    }
}

private struct WheelLens: View {
    let lamp: WheelLamp

    var body: some View {
        if lamp.fps == 0 {
            image(at: 0)
        } else {
            TimelineView(.animation(minimumInterval: 1 / Double(lamp.fps))) { _ in
                image(at: CACurrentMediaTime())
            }
        }
    }

    @ViewBuilder
    private func image(at time: TimeInterval) -> some View {
        if let tile = lamp.tile(at: time) {
            Image(decorative: tile, scale: 3).resizable()
        }
    }
}

struct OverlayCanvasView: View {
    let items: [AROverlayItem]
    let mode: BattleOverlayMode
    var body: some View {
        ZStack(alignment: .topLeading) {
            ForEach(items) { item in
                rowBadge(for: item)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .allowsHitTesting(false)
    }

    @ViewBuilder
    private func rowBadge(for item: AROverlayItem) -> some View {
        let h: CGFloat = item.rowHeight
        // ARCameraController reports rowHeight as 88% of the estimated pitch.
        let pitch = h / 0.88
        let lampW = pitch * 24 / 50
        let pillH: CGFloat = min(pitch * 0.82, max(17, h * 0.80))
        let pillW: CGFloat = max(46, h * 1.90)
        let fontSize: CGFloat = min(pillH * 0.73, max(11, min(16, h * 0.42)))

        let lampRightX: CGFloat = item.lampRightX
        let lampCenterX: CGFloat = lampRightX - lampW * 0.5
        let pillCenterX: CGFloat = lampRightX - lampW - 5 - pillW * 0.5
        let centerY: CGFloat = item.centerY

        ZStack {
            if let lamp = WheelLamp(name: item.lamp) {
                // Both halo margins are 6 units, so the tabs end exactly at lampRightX.
                WheelLens(lamp: lamp)
                    .frame(width: pitch * 36 / 50, height: pitch)
                    .position(x: lampCenterX, y: centerY)
            }
            if !item.tier.isEmpty {
                tierPillView(item: item, width: pillW, height: pillH, fontSize: fontSize)
                    .position(x: pillCenterX, y: centerY)
            }
        }
    }

    private func tierPillView(item: AROverlayItem, width: CGFloat, height: CGFloat, fontSize: CGFloat) -> some View {
        let borderCol: Color = {
            if !item.lamp.isEmpty && item.lamp != "FAILED" {
                return badgeColor(item.lamp)
            }
            return mode == .dbm
                ? Color(red: 0.30, green: 0.85, blue: 1.0)
                : Color(red: 0.78, green: 0.48, blue: 1.0)
        }()
        let useFont: CGFloat = item.tier.count >= 4 ? fontSize * 0.82 : fontSize
        return Text(item.tier)
            .font(.system(size: useFont, weight: .bold, design: .rounded))
            .foregroundColor(.white)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .frame(width: width, height: height)
            .background(
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(Color(red: 0.05, green: 0.07, blue: 0.13).opacity(0.88))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .stroke(borderCol.opacity(0.9), lineWidth: 1.5)
            )
    }

    // As in OBS, the tier outline stays steady even when the lens flashes.
    private func badgeColor(_ lamp: String) -> Color {
        switch lamp {
        case "FC", "FULLCOMBO": return Color(red: 0, green: 0.92, blue: 1)
        case "EXH", "EXH-CLEAR": return Color(red: 1, green: 0.94, blue: 0.05)
        case "H-CLEAR":
            return .white
        case "CLEAR":
            return Color(red: 0.05, green: 0.85, blue: 1.0)
        case "E-CLEAR":
            return Color(red: 0.08, green: 0.98, blue: 0.25)
        case "A-CLEAR":
            return Color(red: 0.78, green: 0.22, blue: 1.0)
        default:
            return .clear
        }
    }
}
