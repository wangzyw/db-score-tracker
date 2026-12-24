import AVFoundation
import CoreGraphics
import SwiftUI
import UIKit
import Vision

struct AROverlayItem: Identifiable {
    let id: String
    /// Aligned screen-space anchor: x = lampRightX (flush to level box), y = row midY
    var lampRightX: CGFloat
    var centerY: CGFloat
    /// Local projected height at this position in the wheel
    var rowHeight: CGFloat
    let title: String
    let difficulty: String
    let level: Int
    let lamp: String
    let tier: String
}

// Track the physical column of level boxes, independently of how many
// titles OCR can read. Fit in sensor pixels, then convert once to preview points.
private struct WheelGrid {
    let pitch: CGFloat
    let slope: CGFloat
    let first: CGPoint
    let slots: [Int: CGRect]
    var bend: CGFloat = 0
    var betweenSongs = false

    static func boxes(_ base: UnsafePointer<UInt8>, width: Int, height: Int, stride: Int) -> [CGRect] {
        // Two-pixel sampling bounds the work to 230k samples at 720p.
        let w = width / 2, h = height / 2
        var mask = [UInt8](repeating: 0, count: w * h)
        for y in 1..<(h - 1) {
            let row = base + y * 2 * stride
            for x in 1..<(w - 1) {
                let p = row + x * 8
                let b = Int(p[0]), g = Int(p[1]), r = Int(p[2])
                if (r >= 110 && r > b + 65 && r > g + 18) ||
                   (b >= 125 && b > g + 45 && (b > r + 32 || r > g + 50)) {
                    mask[y*w+x] = 1
                }
            }
        }
        var queue: [Int] = []
        var found: [CGRect] = []
        let offsets = [-1, 1, -w, w]
        for i in mask.indices where mask[i] != 0 {
            var x0 = i % w, x1 = x0, y0 = i / w, y1 = y0
            queue.removeAll(keepingCapacity: true)
            queue.append(i)
            mask[i] = 0
            var j = 0
            while j < queue.count {
                let k = queue[j]
                j += 1
                let x = k % w, y = k / w
                x0 = min(x0, x); x1 = max(x1, x)
                y0 = min(y0, y); y1 = max(y1, y)
                for d in offsets where mask[k+d] != 0 {
                    mask[k+d] = 0
                    queue.append(k+d)
                }
            }
            let a = x1-x0+1, b = y1-y0+1
            guard a >= 5, b >= 4, a < 65, b < 55, a * 10 >= b * 7, a * 10 <= b * 22,
                  j * 10 > a * b * 4 else { continue }
            found.append(CGRect(x:x0*2-1, y:y0*2-1, width:a*2, height:b*2))
        }
        return found
    }

    // Every hypothesis starts at two ordinary adjacent rows. Missing rows
    // cost support, never increase the estimated pitch.
    static func fit(_ candidates: [CGRect]) -> WheelGrid? {
        guard (5...220).contains(candidates.count) else { return nil }
        let tiles = candidates.sorted { $0.midY < $1.midY }
        var best = [Int:CGRect]()
        var bestScore = 0
        for (i, a) in tiles.enumerated() {
            for b in tiles.dropFirst(i+1) {
                let p = b.midY - a.midY
                if p > a.height * 2.5 { break }
                guard p >= 12, p >= a.height, p >= b.height, p <= b.height * 2.5,
                      abs(b.midX-a.midX) < p*0.36 else { continue }
                let slope = (b.midX - a.midX)/p
                var bins = [Int:CGRect]()
                for tile in tiles {
                    let v = tile.midY - a.midY
                    let n = Int((v/p).rounded())
                    guard abs(n) <= 14, abs(v-CGFloat(n)*p) < p*0.30,
                          tile.height >= p*0.38, tile.height <= p,
                          tile.width >= p*0.48, tile.width <= p*1.55,
                          abs(tile.midX-a.midX-slope*v) <= p*0.32 else { continue }
                    bins[n] = tile
                }
                guard bins.count >= 5 else { continue }
                var start = 0, end = 1
                for n in bins.keys.sorted().reversed() where n < 0 {
                    guard start-n <= 3 else { break }
                    start = n
                }
                for n in bins.keys.sorted() where n > 1 {
                    guard n-end <= 3, n-start <= 14 else { break }
                    end = n
                }
                let run = bins.filter { (start...end).contains($0.key) }
                guard run.count >= 5 else { continue }
                let score = 4*run.count - (end-start)
                if score > bestScore {
                    bestScore = score
                    best = Dictionary(uniqueKeysWithValues: run.map { ($0.key-start, $0.value) })
                }
            }
        }
        guard best.count >= 5, let last = best.keys.max() else { return nil }
        let count = CGFloat(best.count)
        var x: CGFloat = 0, y: CGFloat = 0, n: CGFloat = 0
        for (k, box) in best { x += box.midX; y += box.midY; n += CGFloat(k) }
        x /= count; y /= count; n /= count
        var xx: CGFloat = 0, yy: CGFloat = 0, nn: CGFloat = 0
        for (k, box) in best {
            let d = CGFloat(k)-n
            xx += d*(box.midX-x); yy += d*(box.midY-y); nn += d*d
        }
        let p = yy/nn
        let dx = xx/nn
        guard p > 0, p.isFinite else { return nil }
        let top = CGPoint(x:x-n*dx, y:y-n*p)
        // Restore the left-shifted highlighted row and near-edge tiles.
        for tile in tiles {
            let k = Int(((tile.midY-top.y)/p).rounded())
            guard (-1...last+1).contains(k), best[k] == nil,
                  abs(tile.midY-top.y-CGFloat(k)*p) < 0.26*p,
                  (0.43*p...1.05*p).contains(tile.height),
                  (0.50*p...1.55*p).contains(tile.width) else { continue }
            let offset = (tile.midX-top.x-CGFloat(k)*dx)/p
            if (-0.90...0.22).contains(offset) { best[k] = tile }
        }
        let shift = best.keys.min() ?? 0
        return WheelGrid(pitch:p, slope:dx/p,
                         first:CGPoint(x:top.x+CGFloat(shift)*dx,y:top.y+CGFloat(shift)*p),
                         slots:Dictionary(uniqueKeysWithValues: best.map { ($0.key-shift,$0.value) }))
    }

    // The highlight border belongs to the fixed menu, unlike the scrolling
    // titles. Use its two cyan edges to establish slot zero even if a digit
    // is obscured. Fit y(k)=y0 + p*k + bend*k² for the angled cabinet.
    static func locked(_ base: UnsafePointer<UInt8>, width: Int, height: Int, stride: Int,
                       boxes: [CGRect], view: CGSize) -> WheelGrid? {
        guard let seed = fit(boxes) else { return nil }
        let p = seed.pitch
        let z = seed.first
        let low = max(1,Int(z.y-2*p)), high = min(height-1,Int(z.y+CGFloat((seed.slots.keys.max() ?? 0)+2)*p))
        guard high > low else { return nil }
        var edges = [Int](repeating:0,count:height)
        for y in low..<high {
            let cx = z.x + (CGFloat(y)-z.y)*seed.slope
            for j in -8...9 {
                let offset = CGFloat(j)*p/6
                let x = Int(cx+offset)
                let v = y-Int((offset*seed.slope).rounded())
                guard x>=0,x<width,v>=0,v<height else { continue }
                let color = base + v*stride + x*4
                let b = Int(color[0]), g = Int(color[1]), r = Int(color[2])
                if b>148 && g>145 && min(b,g)-r>32 { edges[y]+=1 }
            }
        }
        var best: CGFloat = 0, cy: CGFloat = 0
        for a in low..<high where edges[a]>=5 {
            let start = a+Int(p*0.84), end = min(high,a+Int(p*1.42))
            guard start<end else { continue }
            for b in start..<end where edges[b]>=5 {
                let score = CGFloat(edges[a]+edges[b]+min(edges[a],edges[b])) - 12*abs(CGFloat(b-a)/p-1.09)
                if score>best { best=score; cy=CGFloat(a+b)*0.5 }
            }
        }
        // Small or overexposed borders may not have enough cyan samples.
        // Only an independently visible inset flanked by ordinary plates
        // can take over; do not infer a center from the first visible row.
        if best<=0 {
            let inset = boxes.filter { b in
                let delta = (b.midX-z.x-(b.midY-z.y)*seed.slope)/p
                guard (-0.85 ... -0.43).contains(delta),
                      (0.42...0.95).contains(b.height/p),(0.5...1.3).contains(b.width/p) else { return false }
                let m = seed.slots.values.filter { abs(($0.midY-b.midY)/p)<3.35 }
                return m.filter { $0.midY<b.midY-0.6*p }.count>=2 &&
                       m.filter { $0.midY>b.midY+0.6*p }.count>=2 &&
                       !m.contains { abs($0.midY-b.midY)<0.4*p && abs($0.midX-b.midX)>0.3*p }
            }
            guard inset.count==1 else { return nil }
            cy=inset[0].midY
        }
        let cx = z.x+(cy-z.y)*seed.slope
        var tiles = [CGRect]()
        for box in boxes {
            let dx = (box.midX-cx-seed.slope*(box.midY-cy))/p
            let dy = (box.midY-cy)/p
            guard (-8.5...10.5).contains(dy), (0.26...1.10).contains(box.height/p),
                  (0.36...1.6).contains(box.width/p) else { continue }
            if abs(dy)<0.36 ? (-1.03 ... -0.27).contains(dx) : abs(dx)<0.32 {
                tiles.append(box)
            }
        }
        guard tiles.count>=6,tiles.count<45 else { return nil }
        // Missing rows do not change the phase; each candidate votes once at
        // its nearest slot in the physical 6+1+8 row window.
        var score: CGFloat = 0, step = p, curve: CGFloat = 0
        for i in 39...62 {
            let q = p*CGFloat(i)/50
            for j in -9...9 {
                let c = CGFloat(j)*q/400
                var trial: CGFloat = 0
                var used = 0
                for tile in tiles {
                    let dy = tile.midY-cy
                    let k = Int((2*dy/(q+sqrt(max(0,q*q+4*c*dy)))).rounded())
                    guard (-6...8).contains(k) else { continue }
                    let u = CGFloat(k)
                    let error = abs(dy-u*(q+u*c))/(q+2*u*c)
                    let bit = 1 << (k+6)
                    if error<0.24 && used&bit == 0 {
                        used |= bit
                        trial += 1-error*1.7
                    }
                }
                if trial>score { score=trial; step=q; curve=c }
            }
        }
        guard score>=4.5 else { return nil }
        var slots = [Int:CGRect]()
        for k in -6...8 {
            let u = CGFloat(k)
            let y = cy+u*(step+u*curve)
            let tolerance = 0.24*(step+2*u*curve)
            if let box=tiles.min(by:{ abs($0.midY-y)<abs($1.midY-y) }), abs(box.midY-y)<tolerance {
                slots[k]=box
            }
        }
        // Refit the line from the ordinary rows, excluding the protruding
        // selected level. Use consensus residuals to reduce pixel quantization.
        var xs = [CGFloat](), ys = [CGFloat]()
        for (k,box) in slots where k != 0 {
            let u = CGFloat(k)
            xs.append(box.midX-(box.midY-cy)*seed.slope)
            ys.append(box.midY-u*(step+u*curve))
        }
        guard xs.count>=5 else { return nil }
        xs.sort(); ys.sort()
        let origin = CGPoint(x:xs[xs.count/2],y:ys[ys.count/2]*0.65+cy*0.35)
        let scale = max(view.width/CGFloat(width),view.height/CGFloat(height))
        let m = CGAffineTransform(a:scale,b:0,c:0,d:scale,
                                  tx:(view.width-CGFloat(width)*scale)/2,ty:(view.height-CGFloat(height)*scale)/2)
        let rolling = slots[0] == nil && boxes.contains { b in
            abs(b.midX-cx)<step*0.23 && abs(b.midY-cy)<step*0.46 && b.width>=step*0.45 && b.height>=step*0.32
        }
        return WheelGrid(pitch:step*scale,slope:seed.slope,first:origin.applying(m),
                         slots:slots.mapValues { $0.applying(m) },bend:curve*scale,betweenSongs:rolling)
    }

    // Filter fitted geometry, not individual screen positions. Large moves
    // have gain 1, so a pan or zoom doesn't trail the photographed screen.
    func stabilized(after old: WheelGrid?) -> WheelGrid {
        guard let old = old else { return self }
        func smooth(_ a:CGFloat, _ b:CGFloat, limit:CGFloat) -> CGFloat {
            let gain = min(1,max(0.23,abs(a-b)/limit))
            return a+(b-a)*gain
        }
        let x = smooth(old.first.x,first.x,limit:pitch*0.10)
        let y = smooth(old.first.y,first.y,limit:pitch*0.10)
        let q = smooth(old.pitch,pitch,limit:pitch*0.035)
        let s = smooth(old.slope,slope,limit:0.034)
        let c = smooth(old.bend,bend,limit:pitch*0.005)
        return WheelGrid(pitch:q,slope:s,first:CGPoint(x:x,y:y),slots:slots,bend:c)
    }

    func rowY(_ k:Int) -> CGFloat { first.y+CGFloat(k)*(pitch+CGFloat(k)*bend) }
    func localPitch(_ k:Int) -> CGFloat { pitch+2*CGFloat(k)*bend }

    func slot(for title: CGRect) -> Int? {
        guard let k = slots.keys.min(by:{ abs(rowY($0)-title.midY)<abs(rowY($1)-title.midY) }),
              let box = slots[k] else { return nil }
        let p = localPitch(k)
        guard abs(title.midY-box.midY)<p*0.39, (0.20...1.20).contains(title.height/p),
              (0.28...1.72).contains((title.minX-box.midX)/p) else { return nil }
        return k
    }

    func place(_ row: AROverlayItem, in k: Int) -> AROverlayItem? {
        guard (-6...8).contains(k) else { return nil }
        let p = localPitch(k)
        var item = row
        item.centerY = rowY(k)
        item.lampRightX = first.x + (item.centerY-first.y)*slope - p*(k == 0 ? 1.24 : 0.64)
        item.rowHeight = p*0.88
        return item
    }
}

// Compact segmented numerals in IIDX level plates. Use chroma contrast on
// the tile itself: adjacent lamps, title glyphs and nearby rows are excluded.
private struct LevelPlate {
    let difficulty: String
    let level: Int?
    let confidence: Float

    private struct Pattern {
        let value: Int
        let runs: [(Int,Int)]
        let mean: Float
        let norm: Float
    }
    private static let side = 32
    private static let patterns: [Pattern] = {
        // Seven segments: top, upper-right, lower-right, bottom,
        // lower-left, upper-left, middle. Wide "1" is a single stem.
        let masks = [63,6,91,79,102,109,125,7,127,111]
        var answer: [Pattern] = []
        for n in 1...12 {
            var pixels = [(Int,Float)]()
            for iy in -8...8 {
                for ix in -13...13 {
                    let x = Float(ix)/25, y = Float(iy)/25
                    let u = x - (n >= 10 ? 0.105 : 0)
                    let bits = masks[n%10]
                    var on = false
                    if n >= 10 && abs(x+0.315)<0.08 && abs(y)<0.25 { on = true }
                    if n%10 == 1 {
                        if abs(u)<0.085 && abs(y)<0.25 { on = true }
                    } else if abs(u)<0.31 && abs(y)<0.25 {
                        if bits&1 != 0 && y < -0.125 { on = true }
                        if bits&8 != 0 && y > 0.125 && (n != 9 || u > -0.20) { on = true }
                        if bits&64 != 0 && abs(y)<0.059 { on = true }
                        if u > 0.17 && bits & (y < 0 ? 2 : 4) != 0 { on = true }
                        if u < -0.17 && bits & (y < 0 ? 32 : 16) != 0 { on = true }
                    }
                    pixels.append(((iy+16)*32 + ix+16, on ? 1 : 0))
                }
            }
            let mean = pixels.reduce(Float(0)){ $0+$1.1 } / Float(pixels.count)
            let norm = sqrt(Float(pixels.count)*mean*(1-mean))
            var runs = [(Int,Int)]()
            for (k,a) in pixels where a > 0 {
                if let last = runs.last, last.1 == k { runs[runs.count-1].1 += 1 }
                else { runs.append((k,k+1)) }
            }
            answer.append(Pattern(value:n, runs:runs, mean:mean, norm:norm))
        }
        return answer
    }()

    static func read(_ ptr: UnsafePointer<UInt8>, width: Int, height: Int, stride: Int,
                     box: CGRect, pitch: CGFloat, digits: Bool) -> LevelPlate? {
        guard pitch >= 12 else { return nil }
        var counts = [0,0,0,0]
        let left = max(0,Int(box.minX)), right = min(width,Int(box.maxX))
        let top = max(0,Int(box.minY)), bottom = min(height,Int(box.maxY))
        guard right>left, bottom>top else { return nil }
        for y in top..<bottom {
            let row = ptr + y*stride
            for x in left..<right {
                let p = row + x*4
                let b = Int(p[0]), g = Int(p[1]), r = Int(p[2])
                if r > 100 && r-b >= 78 && r > g-20 {
                    if 100*(g-b) < 25*(r-b) { counts[0] += 1 }
                    else if 100*(g-b) > 34*(r-b) { counts[1] += 1 }
                } else if b > 112 && b-g >= 60 {
                    if b-r >= 45 { counts[2] += 1 }
                    else if r-g >= 40 { counts[3] += 1 }
                }
            }
        }
        let best = counts.max() ?? 0
        guard best >= 12, best*10 >= 7*counts.reduce(0,+), best*6 >= (right-left)*(bottom-top),
              let index = counts.firstIndex(of:best) else { return nil }
        let diff = ["ANOTHER","HYPER","NORMAL","LEGGENDARIA"][index]
        let unknown = LevelPlate(difficulty:diff, level:nil, confidence:0)
        guard digits else { return unknown }
        var pixels = [Float](repeating:0,count:side*side)
        for iy in 6...26 {
            let y = Int((box.midY + CGFloat(iy-16)*pitch/25).rounded())
            guard (0..<height).contains(y) else { return unknown }
            for ix in 1...31 {
                let x = Int((box.midX + CGFloat(ix-16)*pitch/25).rounded())
                guard (0..<width).contains(x) else { return unknown }
                let p = ptr + y*stride + x*4
                let b = Int(p[0]), g = Int(p[1]), r = Int(p[2])
                let v = index==0 ? r-(g+b)/2 : (index==1 ? (r+g)/2-b : b-g)
                pixels[iy*side+ix] = Float(max(0,v))
            }
        }
        // Prefix sums make each binary template a few row spans; all
        // patterns share the same 25 candidate translations and local means.
        var sums = [Float](repeating:0, count:side*side+1)
        for k in pixels.indices { sums[k+1] = sums[k]+pixels[k] }
        var windows = [(Int,Float)]()
        for dy in -2...2 {
            for dx in -2...2 {
                let shift = dy*side+dx
                var total: Float = 0
                for y in 8...24 {
                    let k = y*side+shift+3
                    total += sums[k+27]-sums[k]
                }
                windows.append((shift,total))
            }
        }
        var winner = 0, first: Float = 0, second: Float = 0
        var tenShift = 0, tenScore: Float = 0
        for pat in patterns {
            var score: Float = 0
            for (shift,total) in windows {
                var dot: Float = 0
                for (lo,hi) in pat.runs { dot += sums[hi+shift]-sums[lo+shift] }
                let candidate = (dot-pat.mean*total)/pat.norm
                if pat.value == 10 && candidate > tenScore { tenScore=candidate; tenShift=shift }
                score = max(score,candidate)
            }
            if score > first { second=first; first=score; winner=pat.value }
            else if score>second { second=score }
        }
        guard first>120 else { return unknown }
        let margin = (first-second)/first
        // Same dark-10 exception as OBS, but sample the AR plate's fitted
        // translation, not absolute OBS coordinates. A separate tens stem
        // and its dark gap are mandatory (a single rounded 0/8 is not 10).
        if tenScore >= 0.82*first {
            func sample(_ x:Int,_ y:Int)->Float { pixels[(16+y)*side+16+x+tenShift] }
            let rim=[sample(3,-5),sample(9,-2),sample(9,2),sample(3,5),sample(-4,2),sample(-4,-2)]
            let on = (rim.max() ?? 0)*0.64
            if on >= 42, sample(-8,-2)>=on, sample(-8,2)>=on,
               sample(-6,0)<on*0.50, sample(3,0)<on*0.50,
               rim.filter({ $0>=on }).count>=5 {
                return LevelPlate(difficulty:diff,level:10,confidence:max(margin,0.026))
            }
        }
        return LevelPlate(difficulty:diff,level:margin>0.025 ? winner : nil,confidence:margin)
    }
}

// Two matching readings to acquire, one explicit contradiction to drop.
// Do not let a delayed OCR completion restore an old chart after a switch.
private struct PlateEvidence {
    var difficulty: String
    var level: Int?
    var since: CFTimeInterval
    var lastNumber: CFTimeInterval
    var readings: Int
    var confirmed: Bool { readings >= 2 && level != nil }

    func agrees(_ p: LevelPlate) -> Bool {
        difficulty == p.difficulty && (p.level == nil || p.level == level)
    }
}

// Sampling coordinates are wheel-local, not portrait viewport positions.
// Use the continuously fitted curved plate lattice and its local horizontal
// axis independently of the atomic content snapshot.
private struct WheelSampling {
    let grid: WheelGrid
    let width: Int
    let height: Int
    let stride: Int
    let scale: CGFloat
    let tx: CGFloat
    let ty: CGFloat

    init(_ grid: WheelGrid, width: Int, height: Int, stride: Int, view: CGSize) {
        self.grid=grid; self.width=width; self.height=height; self.stride=stride
        scale=max(view.width/CGFloat(width),view.height/CGFloat(height))
        tx=(view.width-CGFloat(width)*scale)/2
        ty=(view.height-CGFloat(height)*scale)/2
    }

    func point(_ k:Int, _ u:CGFloat, _ v:CGFloat) -> CGPoint {
        let y = grid.rowY(k), p = grid.localPitch(k)
        let x = grid.first.x + (y-grid.first.y)*grid.slope - (k == 0 ? p*0.60 : 0)
        return CGPoint(x:(x+u*p-tx)/scale, y:(y+p*(v-u*grid.slope)-ty)/scale)
    }

    func sample(_ base: UnsafePointer<UInt8>, _ k:Int, _ u:CGFloat, _ v:CGFloat) -> UnsafePointer<UInt8>? {
        let p=point(k,u,v)
        let x=Int(p.x.rounded()), y=Int(p.y.rounded())
        return (0..<width).contains(x) && (0..<height).contains(y) ? base+y*stride+x*4 : nil
    }

    func luma(_ base: UnsafePointer<UInt8>, _ k:Int, _ u:CGFloat, _ v:CGFloat) -> Int? {
        sample(base,k,u,v).map { (77*Int($0[2])+150*Int($0[1])+29*Int($0[0]))>>8 }
    }

    func visible() -> Set<Int> {
        Set((-6...8).filter { k in
            grid.localPitch(k)/scale >= 12 &&
            [-0.46,2.1].allSatisfy { x in [-0.36,0.36].allSatisfy { y in
                let p=point(k,x,y)
                return p.x>=2 && p.x<CGFloat(width-2) && p.y>=2 && p.y<CGFloat(height-2)
            }}
        })
    }

    struct Signature {
        let ink: Set<Int>
        let covered: Set<Int>
        let hue: Int?
    }

    func fingerprints(_ base:UnsafePointer<UInt8>, _ slots:Set<Int>) -> [Int:Signature] {
        var result=[Int:Signature]()
        for k in slots {
            var ink=Set<Int>(), covered=Set<Int>()
            for y in 0..<7 {
                let v=(CGFloat(y)-3)*0.085
                for x in 0..<40 {
                    let u=0.68+CGFloat(x)*0.104
                    guard let a=luma(base,k,u-0.035,v),let b=luma(base,k,u+0.035,v) else { continue }
                    let idx=y*40+x
                    covered.insert(idx)
                    if max(a,b)>=95 && abs(a-b)>=25 { ink.insert(idx) }
                }
            }
            // A cheap hue hint for genuine H/A sheet changes; no post-lock
            // numeric read or OCR. Saturation and a multi-point majority
            // prevent one colored camera sample from evicting a stable page.
            var votes=[0,0,0,0]
            for y in -2...2 { for x in -3...3 {
                guard let p=sample(base,k,CGFloat(x)*0.09,CGFloat(y)*0.085) else { continue }
                let r=Int(p[2]),g=Int(p[1]),b=Int(p[0])
                if r>100 && r-b>=78 && r>g-20 {
                    if 100*(g-b)<25*(r-b) { votes[0]+=1 }
                    else if 100*(g-b)>34*(r-b) { votes[1]+=1 }
                } else if b>112 && b-g>=60 {
                    if b-r>=45 { votes[2]+=1 }
                    else if r-g>=40 { votes[3]+=1 }
                }
            }}
            let count=votes.max() ?? 0
            let hue=count>=9 && count*4>=votes.reduce(0,+)*3 ? votes.firstIndex(of:count) : nil
            result[k]=Signature(ink:ink,covered:covered,hue:hue)
        }
        return result
    }

    enum Badge {
        case chart(LevelPlate), absent, knownNonChart, unknown
    }

    func badge(_ base:UnsafePointer<UInt8>, _ k:Int) -> Badge {
        let p=grid.localPitch(k)/scale
        let c=point(k,0,0)
        let inverse=CGAffineTransform(a:1/scale,b:0,c:0,d:1/scale,tx:-tx/scale,ty:-ty/scale)
        let detected=grid.slots[k]?.applying(inverse)
        let roi=detected ?? CGRect(x:c.x-p*0.40,y:c.y-p*0.27,width:p*0.80,height:p*0.54)
        // RANDOM has a local amber top and a separated small dot, rather
        // than a numeral. No menu title or title background is sampled.
        func amber(_ u: CGFloat, _ v: CGFloat) -> Bool {
            guard let q=sample(base,k,u,v) else { return false }
            return q[2]>=135 && Int(q[2])-Int(q[1])>=32 && Int(q[1])-Int(q[0])>=8
        }
        let top=[-0.16,-0.08,0.0,0.08,0.16].filter { amber($0,-0.14) }.count
        let dot=[-0.04,0.0,0.04].filter { amber($0,0.20) }.count
        let tail=[0.14,0.20,0.26].filter { amber($0,0.20) }.count
        if top>=4 && dot>=2 && tail==0 && !amber(0,0.13) && !amber(-0.17,0.08) { return .knownNonChart }
        // RANDOM is a run of near-periodic, top-heavy amber question
        // marks. The one at the level position resembles "9" in a fuzzy
        // capture. Sample the repeated glyph silhouette, not menu text or
        // row background; ordinary title text does not qualify.
        for upper: CGFloat in [-0.19,-0.15,-0.11,-0.08] {
            var starts=[Int](), runs=[Range<Int>](), start:Int?
            for step in 0...100 {
                let u = 0.90+CGFloat(step)*0.036
                if step<100 && amber(u,upper) {
                    if start==nil { start=step }
                } else if let first=start {
                    if (6...23).contains(step-first) { starts.append(first); runs.append(first..<step) }
                    start=nil
                }
            }
            guard runs.count>=3 else { continue }
            for i in 0...(runs.count-3) {
                let d0=starts[i+1]-starts[i],d1=starts[i+2]-starts[i+1]
                guard (15...30).contains(d0),(15...30).contains(d1),abs(d0-d1)<=6 else { continue }
                let trio=runs[i...(i+2)]
                if trio.allSatisfy({ span in
                    let tail=span.filter { amber(0.90+CGFloat($0)*0.036,upper+0.37) }.count
                    return tail>=1 && tail*5<=span.count*4
                }) { return .knownNonChart }
            }
        }
        let plate=LevelPlate.read(base,width:width,height:height,stride:stride,box:roi,pitch:p,digits:true)
        if let plate=plate, plate.level != nil { return .chart(plate) }
        // The connected component can run into the saturation of a
        // gradient song strip. Retry the observed compass point with
        // narrower in-row crops, never another row or inferred difficulty.
        let center=detected.map { CGPoint(x:$0.midX,y:$0.midY) } ?? c
        var alternates=[String:(LevelPlate,Int)]()
        for pair: (CGFloat,CGFloat) in [(0,0),(-0.075,0.0),(0.075,0.0),(0,-0.095),(0,0.095)] {
            let box=CGRect(x:center.x+p*(pair.0-0.33),y:center.y+p*(pair.1-0.26),width:p*0.66,height:p*0.52)
            if let read=LevelPlate.read(base,width:width,height:height,stride:stride,box:box,pitch:p,digits:true),
               let n=read.level, plate?.difficulty==nil || plate?.difficulty==read.difficulty {
                let key="\(read.difficulty)|\(n)"
                let old=alternates[key]
                alternates[key]=(read,1+(old?.1 ?? 0))
            }
        }
        let ranked=alternates.values.sorted { $0.1 > $1.1 }
        if let first=ranked.first,first.1>=3,(ranked.dropFirst().first?.1 ?? 0)<first.1 {
            return .chart(first.0)
        }
        if let plate=plate { return .chart(plate) }
        // Losing an independently detected compact plate is ambiguous,
        // as is retaining a housing seam (sampled outside the numeral).
        if detected != nil { return .unknown }
        for band in [-0.35,0.34] as [CGFloat] {
            let inside=[0.31,0.38,0.45].compactMap { luma(base,k,$0,band) }
            let outside=[0.61,0.68,0.75].compactMap { luma(base,k,$0,band) }
            guard inside.count==3 && outside.count==3 else { return .unknown }
            if inside.reduce(0,+)-outside.reduce(0,+)>48 { return .unknown }
        }
        return .absent
    }
}

// Every display epoch owns a single complete page. Geometry remains live;
// the page data has no age-out and never merges completed rows into the view.
private struct RowTracking {
    var grid: WheelGrid?
    var lastSeen: CFTimeInterval = 0
    private(set) var identities: [Int:AROverlayItem] = [:]
    private(set) var visible = Set<Int>()
    private(set) var contentLocked = false
    private(set) var pageRevision = 0
    private(set) var evidence: [Int:PlateEvidence] = [:]
    private var absences: [Int:Int] = [:]
    private var votes: [Int:(row:AROverlayItem,count:Int)] = [:]
    private var anchor: [Int:WheelSampling.Signature] = [:]
    private var latestAligned: [Int:WheelSampling.Signature] = [:]
    private var mismatchFrames = 0
    private var firstTitle: CFTimeInterval?
    private var contraryNumber: [Int:Int] = [:]

    var rows: [AROverlayItem] {
        guard let grid = grid else { return [] }
        return identities.keys.sorted().compactMap { grid.place(identities[$0]!, in:$0) }
    }

    mutating func clearContent() {
        pageRevision += 1
        identities.removeAll(); visible.removeAll(); evidence.removeAll(); absences.removeAll()
        votes.removeAll(); anchor.removeAll(); latestAligned.removeAll(); contraryNumber.removeAll(); mismatchFrames=0; firstTitle=nil; contentLocked=false
    }

    mutating func update(_ candidate: WheelGrid?, at now: CFTimeInterval) -> Bool {
        if candidate?.betweenSongs == true {
            grid=nil; clearContent()
            return false
        }
        guard let next=candidate else {
            // A blocked/shaky camera may lose the projection for a few
            // frames. Hide what cannot be anchored, but don't forget the page
            // until sustained loss or actual screen-aligned list movement.
            let holdProjection = contentLocked || !identities.isEmpty
            if now-lastSeen>(holdProjection ? 0.75 : 0.18) { grid=nil }
            if now-lastSeen>0.75 && (!anchor.isEmpty || contentLocked) { clearContent() }
            return false
        }
        // A genuine camera scale jump changes projection, not page data.
        if let old=grid, !(0.80...1.25).contains(next.pitch/old.pitch) { grid=next }
        else { grid=next.stabilized(after:grid) }
        lastSeen=now
        return true
    }

    mutating func note(_ signature:[Int:WheelSampling.Signature], slots:Set<Int>) -> Bool {
        if anchor.isEmpty { anchor=signature }
        var comparable=0, changed=0, hueChanges=0
        var centerAgrees: Bool?, topAgrees: Bool?
        let topChart = visible.sorted().first { evidence[$0]?.confirmed == true && (votes[$0]?.count ?? 0)>=2 }
        let held = contentLocked || !identities.isEmpty
        for (k,now) in signature {
            guard let old=anchor[k] else { continue }
            let overlap=old.covered.intersection(now.covered)
            guard overlap.count>=85 else { continue }
            let a=old.ink.intersection(overlap), b=now.ink.intersection(overlap)
            let union=a.union(b).count
            if union>=16 {
                comparable+=1
                var agreement=a.intersection(b).count*100 >= union*34
                // Align the fingerprints to small camera estimation errors
                // in normalized row coordinates, not display pixels.
                if !agreement {
                    for dy in -1...1 { for dx in -2...2 {
                        if agreement || (dx==0 && dy==0) { continue }
                        var hits=0
                        for i in a {
                            let x=i%40+dx,y=i/40+dy
                            if (0..<40).contains(x) && (0..<7).contains(y) && b.contains(y*40+x) { hits+=1 }
                        }
                        if hits*100>=union*33 { agreement=true }
                    }}
                }
                if k==0 { centerAgrees=agreement }
                if k==topChart { topAgrees=agreement }
                if !agreement { changed+=1 }
            }
            if let before=old.hue, let after=now.hue, before != after { hueChanges+=1 }
        }
        let suspect=(changed>=3 && changed*2>=comparable) || hueChanges>=3
        if suspect { mismatchFrames+=1 } else {
            mismatchFrames=0
            if !held, !signature.isEmpty { latestAligned=signature }
        }
        // A stable selection has a verified visual anchor from the lock
        // itself, not the first blurrier frame. Slight lens/angle shifts
        // should not flush a page before the center/title actually moves.
        // A matching top verified song reinforces the debounce; one
        // unreadable or mismatched title never clears the page by itself.
        let strongTurn = topAgrees != true && centerAgrees != true && changed>=5 && changed*3>=comparable*2
        let threshold = held ? (strongTurn ? 3 : 5) : 2
        if mismatchFrames>=threshold {
            clearContent(); anchor=signature; visible=slots
            return false
        }
        if !held && !suspect { visible=slots }
        return !suspect
    }

    mutating func observe(_ badges:[Int:WheelSampling.Badge], at now:CFTimeInterval) {
        guard !contentLocked else { return }
        for (k,badge) in badges {
            switch badge {
            case .knownNonChart:
                if evidence[k]?.confirmed != true { evidence[k]=nil; votes[k]=nil }
                absences[k]=min(2,(absences[k] ?? 0)+1)
                if absences[k]==2 { evidence[k]=nil; votes[k]=nil }
            case .absent:
                if evidence[k]?.confirmed != true {
                    evidence[k]=nil; votes[k]=nil
                    absences[k]=min(2,(absences[k] ?? 0)+1)
                    if absences[k]==2 { evidence[k]=nil; votes[k]=nil }
                }
            case .unknown:
                if evidence[k]?.confirmed != true { evidence[k]=nil; votes[k]=nil }
                absences[k]=0
            case .chart(let r):
                absences[k]=0
                if r.level == nil && evidence[k]?.confirmed != true { evidence[k]=nil; votes[k]=nil; continue }
                if var old=evidence[k], old.agrees(r) {
                    if r.level != nil {
                        contraryNumber[k]=nil
                        old.readings=min(2,old.readings+1)
                        old.lastNumber=now
                        evidence[k]=old
                    }
                } else if let old=evidence[k], old.confirmed, old.difficulty==r.difficulty,
                          let n=r.level, (votes[k] != nil || contraryNumber[k] != n) {
                    // A same-hue one-frame number contradiction must not
                    // discard a chart already validated against its title.
                    // On any hue contradiction we still clear immediately.
                    contraryNumber[k]=n
                    continue
                } else {
                    contraryNumber[k]=nil
                    votes[k]=nil
                    evidence[k]=PlateEvidence(difficulty:r.difficulty,level:r.level,since:now,
                                              lastNumber:now,readings:r.level == nil ? 0 : 1)
                }
            }
        }
        finishIfReady(at:now)
    }

    var scanTargets: [Int:PlateEvidence] {
        guard !contentLocked else { return [:] }
        return evidence.filter { visible.contains($0.key) && $0.value.level != nil && (absences[$0.key] ?? 0)==0 &&
                                 (votes[$0.key]?.count ?? 0)<2 }
    }

    mutating func reconcile(_ scan:[Int:AROverlayItem], captured:CFTimeInterval, now:CFTimeInterval) {
        guard grid != nil,!contentLocked,now-captured<=1.25 else { return }
        for (k,row) in scan {
            guard visible.contains(k), let live=evidence[k], (absences[k] ?? 0)==0, live.since<=captured,
                  live.difficulty==row.difficulty,live.level==row.level else { continue }
            if firstTitle == nil { firstTitle=now }
            if let previous=votes[k],previous.row.id==row.id {
                votes[k]=(row,min(2,previous.count+1))
            } else {
                votes[k]=(row,1)
            }
        }
        finishIfReady(at:now)
    }

    private mutating func finishIfReady(at now: CFTimeInterval) {
        guard visible.count>=5, visible.contains(0) else { return }
        let confirmed=visible.filter { evidence[$0]?.confirmed == true && (votes[$0]?.count ?? 0)>=2 }
        let complete=visible.allSatisfy { (absences[$0] ?? 0)>=2 || confirmed.contains($0) }
        // A genuinely unreadable row (blur/occlusion) cannot prevent every
        // other row from appearing forever. Keep exact confirmed rows only,
        // in one snapshot. Continue retries if incomplete, stop OCR when complete.
        let skipped=visible.filter { (absences[$0] ?? 0)>=2 }.count
        let bounded=(firstTitle.map { now-$0>=2.40 } ?? false) &&
                    confirmed.count>=max(4,(visible.count-skipped+1)*2/3)
        guard !confirmed.isEmpty && (complete || bounded) else { return }
        let verified=Dictionary(uniqueKeysWithValues:visible.compactMap { k -> (Int, AROverlayItem)? in
            guard confirmed.contains(k), let v=votes[k], !v.row.lamp.isEmpty || !v.row.tier.isEmpty else { return nil }
            return (k,v.row)
        })
        if complete { identities=verified }
        else { identities.merge(verified) { old,_ in old } }
        if !latestAligned.isEmpty { anchor=latestAligned }
        latestAligned.removeAll(keepingCapacity:true)
        contentLocked=complete
    }
}

final class ARCameraController: NSObject, ObservableObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    @Published var items: [AROverlayItem] = []
    @Published var isMoving: Bool = false
    @Published var permissionDenied: Bool = false
    @Published var zoomFactor: CGFloat = 1.0

    let session = AVCaptureSession()
    weak var previewLayer: AVCaptureVideoPreviewLayer?

    private let sessionQueue = DispatchQueue(label: "dog.iidx.ar.session", qos: .userInitiated)
    private let visionQueue = DispatchQueue(label: "dog.iidx.ar.vision", qos: .userInitiated)
    private let trackQueue = DispatchQueue(label: "dog.iidx.ar.track", qos: .userInteractive)
    private let videoOutput = AVCaptureVideoDataOutput()
    private var captureDevice: AVCaptureDevice?

    private weak var store: CatalogStore?
    private var currentMode: BattleOverlayMode = .dbr
    private var isProcessingVision = false
    private var lastOcrTs: CFTimeInterval = 0
    private var tracking = RowTracking()
    private var generation = 0
    private var previewOrientation: AVCaptureVideoOrientation? // main only
    private var outputOrientation: AVCaptureVideoOrientation = .portrait // sessionQueue
    private var lastViewSize: CGSize = .zero

    func configure(store: CatalogStore) {
        self.store = store
        self.currentMode = store.mode
        checkPermissionAndStart()
    }

    func updateMode(_ mode: BattleOverlayMode) {
        trackQueue.async {
            guard self.currentMode != mode else { return }
            self.currentMode = mode
            self.resetTracking()
        }
    }

    private func resetTracking() {
        generation += 1
        tracking = RowTracking()
        lastOcrTs = 0
        publishRows()
    }

    private func publishRows() {
        let rows = tracking.rows
        DispatchQueue.main.async { self.items = rows }
    }

    func updateViewSize(_ size: CGSize) {
        trackQueue.async {
            guard self.lastViewSize != size else { return }
            self.lastViewSize = size
            self.resetTracking()
        }
    }

    func updateOrientation(_ interfaceOrientation: UIInterfaceOrientation) {
        guard interfaceOrientation != .unknown else { return }
        let videoOrient: AVCaptureVideoOrientation
        switch interfaceOrientation {
        case .landscapeLeft:  videoOrient = .landscapeLeft
        case .landscapeRight: videoOrient = .landscapeRight
        case .portraitUpsideDown: videoOrient = .portraitUpsideDown
        default: videoOrient = .portrait
        }

        // SwiftUI calls updateUIView on every publication, not just rotation.
        if let conn = previewLayer?.connection, conn.isVideoOrientationSupported,
           conn.videoOrientation != videoOrient {
            conn.videoOrientation = videoOrient
        }
        guard previewOrientation != videoOrient else { return }
        previewOrientation = videoOrient
        sessionQueue.async {
            self.outputOrientation = videoOrient
            if let conn = self.videoOutput.connection(with: .video), conn.isVideoOrientationSupported {
                conn.videoOrientation = videoOrient
            }
            self.trackQueue.async { self.resetTracking() }
        }
    }

    func setZoom(_ factor: CGFloat) {
        guard let dev = captureDevice else { return }
        let clamped = max(1.0, min(min(dev.activeFormat.videoMaxZoomFactor, 4.0), factor))
        sessionQueue.async {
            do {
                try dev.lockForConfiguration()
                dev.videoZoomFactor = clamped
                dev.unlockForConfiguration()
                DispatchQueue.main.async { self.zoomFactor = clamped }
            } catch {}
        }
    }

    func focus(at viewPoint: CGPoint) {
        guard let dev = captureDevice, let layer = previewLayer else { return }
        let devicePt = layer.captureDevicePointConverted(fromLayerPoint: viewPoint)
        sessionQueue.async {
            do {
                try dev.lockForConfiguration()
                if dev.isFocusPointOfInterestSupported {
                    dev.focusPointOfInterest = devicePt
                    dev.focusMode = .continuousAutoFocus
                }
                if dev.isExposurePointOfInterestSupported {
                    dev.exposurePointOfInterest = devicePt
                    dev.exposureMode = .continuousAutoExposure
                }
                dev.unlockForConfiguration()
            } catch {}
        }
    }

    private func checkPermissionAndStart() {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            startSession()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { granted in
                DispatchQueue.main.async {
                    if granted { self.startSession() }
                    else { self.permissionDenied = true }
                }
            }
        default:
            DispatchQueue.main.async { self.permissionDenied = true }
        }
    }

    private func startSession() {
        sessionQueue.async {
            guard self.session.inputs.isEmpty else {
                if !self.session.isRunning { self.session.startRunning() }
                return
            }
            self.session.beginConfiguration()
            self.session.sessionPreset = .hd1280x720

            guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
                  let input = try? AVCaptureDeviceInput(device: device),
                  self.session.canAddInput(input) else {
                self.session.commitConfiguration()
                return
            }
            self.captureDevice = device
            self.session.addInput(input)

            self.videoOutput.videoSettings = [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA
            ]
            self.videoOutput.alwaysDiscardsLateVideoFrames = true
            self.videoOutput.setSampleBufferDelegate(self, queue: self.trackQueue)
            if self.session.canAddOutput(self.videoOutput) {
                self.session.addOutput(self.videoOutput)
            }
            if let conn = self.videoOutput.connection(with: .video), conn.isVideoOrientationSupported {
                conn.videoOrientation = self.outputOrientation
            }
            self.session.commitConfiguration()
            self.session.startRunning()
        }
    }

    func stopSession() {
        sessionQueue.async {
            if self.session.isRunning { self.session.stopRunning() }
            self.trackQueue.async { self.resetTracking() }
        }
    }

    // MARK: - AVCaptureVideoDataOutputSampleBufferDelegate

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        let now = CACurrentMediaTime()
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }

        let size = lastViewSize
        guard size.width > 0, size.height > 0 else { return }

        let w = CVPixelBufferGetWidth(pixelBuffer)
        let h = CVPixelBufferGetHeight(pixelBuffer)
        guard CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly) == kCVReturnSuccess else { return }
        let boxes: [CGRect]
        if let ptr = CVPixelBufferGetBaseAddress(pixelBuffer) {
            boxes = WheelGrid.boxes(ptr.assumingMemoryBound(to: UInt8.self), width: w, height: h,
                                    stride: CVPixelBufferGetBytesPerRow(pixelBuffer))
        } else {
            boxes = []
        }
        let grid = CVPixelBufferGetBaseAddress(pixelBuffer).flatMap { ptr in
            WheelGrid.locked(ptr.assumingMemoryBound(to:UInt8.self),width:w,height:h,
                             stride:CVPixelBufferGetBytesPerRow(pixelBuffer),boxes:boxes,view:size)
        }
        let hadRows = !tracking.identities.isEmpty
        let beforePage = tracking.pageRevision
        let acceptedGeometry = tracking.update(grid, at:now)
        var target=[Int:PlateEvidence]()
        var sampler: WheelSampling?
        if acceptedGeometry, let fresh=grid, let ptr=CVPixelBufferGetBaseAddress(pixelBuffer) {
            let base=ptr.assumingMemoryBound(to:UInt8.self)
            let sample=WheelSampling(fresh,width:w,height:h,stride:CVPixelBufferGetBytesPerRow(pixelBuffer),view:size)
            let visible=sample.visible()
            if tracking.note(sample.fingerprints(base,visible),slots:visible) {
                if !tracking.contentLocked {
                    tracking.observe(Dictionary(uniqueKeysWithValues:visible.map { ($0,sample.badge(base,$0)) }),at:now)
                }
                sampler=sample
                target=tracking.scanTargets
            }
        }
        CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly)
        if tracking.pageRevision != beforePage {
            generation += 1
            lastOcrTs = 0
        }
        if hadRows || !tracking.identities.isEmpty { publishRows() }
        guard let sampling=sampler,!target.isEmpty,!isProcessingVision,now-lastOcrTs>=0.22 else { return }
        isProcessingVision=true
        lastOcrTs=now
        let epoch=generation
        let mode=currentMode
        let evidence=target
        visionQueue.async { [weak self] in
            guard let self=self else { return }
            let rows=self.store.flatMap { scanWheelTitles(on:pixelBuffer,mode:mode,sampling:sampling,evidence:evidence,store:$0) }
            self.trackQueue.async {
                self.isProcessingVision=false
                guard self.generation==epoch, let rows=rows else { return }
                self.tracking.reconcile(rows,captured:now,now:CACurrentMediaTime())
                if self.tracking.contentLocked { self.publishRows() }
            }
        }
    }


}


private func scanWheelTitles(on pixelBuffer: CVPixelBuffer, mode: BattleOverlayMode,
                               sampling: WheelSampling, evidence: [Int:PlateEvidence], store: CatalogStore) -> [Int: AROverlayItem]? {
    guard var hits=scanWheelAtlas(on:pixelBuffer,mode:mode,sampling:sampling,evidence:evidence,store:store,enhanced:false) else { return nil }
    // Contrast-normalized fallback only for rows missed by the primary pass.
    let missing=evidence.filter { hits[$0.key]==nil }
    if !missing.isEmpty, let fallback=scanWheelAtlas(on:pixelBuffer,mode:mode,sampling:sampling,evidence:missing,store:store,enhanced:true) {
        hits.merge(fallback) { old,_ in old }
    }
    return hits
}
private func scanWheelAtlas(on pixelBuffer: CVPixelBuffer, mode: BattleOverlayMode,
                               sampling: WheelSampling, evidence: [Int:PlateEvidence], store: CatalogStore, enhanced: Bool) -> [Int: AROverlayItem]? {
    guard !evidence.isEmpty, CVPixelBufferLockBaseAddress(pixelBuffer,.readOnly)==kCVReturnSuccess else { return nil }
        var context=Set(evidence.keys)
        // Nearby rows provide OCR segmentation context only, never votes.
        if context.count<=3 {
            for k in evidence.keys { for delta in -2...2 where (-6...8).contains(k+delta) { context.insert(k+delta) } }
        }
        let slots=context.sorted()
        let band=54, width=420, height=54*slots.count
        var atlas=[UInt8](repeating:0,count:width*height*4)
        if let base=CVPixelBufferGetBaseAddress(pixelBuffer)?.assumingMemoryBound(to:UInt8.self) {
            for (slot,k) in slots.enumerated() {
                for y in 7..<47 {
                    let v=(CGFloat(y)-26.5)*0.018
                    for x in 0..<width {
                        let u=0.51+CGFloat(x)*0.015
                        guard let p=sampling.sample(base,k,u,v) else { continue }
                        let idx=(slot*band*width+y*width+x)*4
                        if enhanced {
                            let low=min(p[0],p[1],p[2]), high=max(p[0],p[1],p[2])
                            let ink = max(0, min(255, (Int(low)-96)*4-Int(high-low)*2))
                            atlas[idx]=UInt8(ink); atlas[idx+1]=UInt8(ink); atlas[idx+2]=UInt8(ink)
                        } else {atlas[idx]=p[0];atlas[idx+1]=p[1];atlas[idx+2]=p[2]}
                        atlas[idx+3]=255
                    }
                }
            }
        }
        CVPixelBufferUnlockBaseAddress(pixelBuffer,.readOnly)
        guard let provider=CGDataProvider(data:Data(atlas) as CFData),
              let image=CGImage(width:width,height:height,bitsPerComponent:8,bitsPerPixel:32,
                               bytesPerRow:width*4,space:CGColorSpaceCreateDeviceRGB(),
                               bitmapInfo:[.byteOrder32Little,CGBitmapInfo(rawValue:CGImageAlphaInfo.noneSkipFirst.rawValue)],
                               provider:provider,decode:nil,shouldInterpolate:false,intent:.defaultIntent) else { return nil }
        let req=VNRecognizeTextRequest()
        req.recognitionLevel = .accurate
        req.usesLanguageCorrection = false
        req.recognitionLanguages = enhanced ? ["en-US","ja-JP"] : ["ja-JP","en-US"]
        req.minimumTextHeight = 7.3/Float(height)
        do { try VNImageRequestHandler(cgImage:image,orientation:.up,options:[:]).perform([req]) }
        catch { return nil }
        var hits=[Int:AROverlayItem]()
        for obs in req.results ?? [] {
            let candidates=obs.topCandidates(4)
            guard let top=candidates.first else { continue }
            let y=(1-obs.boundingBox.midY)*CGFloat(height)
            let slot=Int(y/CGFloat(band))
            guard slots.indices.contains(slot) else { continue }
            let k=slots[slot]
            guard let plate=evidence[k], let level=plate.level, hits[k]==nil,
                  obs.boundingBox.height*CGFloat(height)<CGFloat(band)*0.88,
                  obs.boundingBox.minX<0.30 else { continue }
            let text=top.string.trimmingCharacters(in:.whitespacesAndNewlines)
            // Vision occasionally reports only the first letter of the
            // real title "AA". Before treating a single Latin glyph as an
            // exact title, require it to start at the first glyph position
            // and have no adjacent right glyph. The left badge rim is not
            // another letter, and real wide glyphs can exceed 1.19x height.
            if text.unicodeScalars.count == 1, let scalar=text.unicodeScalars.first,
               scalar.isASCII, CharacterSet.alphanumerics.contains(scalar) {
                let rect=obs.boundingBox
                let inkHeight=rect.height*CGFloat(height)
                guard rect.width*CGFloat(width) <= 1.65*inkHeight else { continue }
                let x1=Int((rect.maxX*CGFloat(width)).rounded(.up))
                let y0=max(slot*band+7,Int(((1-rect.maxY)*CGFloat(height)).rounded(.up))+2)
                let y1=min(slot*band+47,Int(((1-rect.minY)*CGFloat(height)).rounded(.down))-2)
                if y1>y0 {
                    let extra=Int(inkHeight*0.98)
                    let pad=max(2,Int(inkHeight*0.12))
                    func nearbyInk(_ first:Int,_ last:Int)->Bool {
                        let lo=max(0,first),hi=min(width,last)
                        guard hi>lo else { return false }
                        var seen=0
                        for x in lo..<hi {
                            var bright=0
                            for y in y0..<y1 {
                                let offset=(y*width+x)*4
                                let b=Int(atlas[offset]),g=Int(atlas[offset+1]),r=Int(atlas[offset+2])
                                if min(b,g,r)>=129 && max(b,g,r)-min(b,g,r)<=37 { bright+=1 }
                            }
                            if bright>=max(2,(y1-y0)/5) { seen+=1 }
                        }
                        return seen >= max(3,Int(inkHeight*0.19))
                    }
                    if rect.minX > 0.145 || nearbyInk(x1+pad,x1+extra) { continue }
                }
            }
            let plausibleAlternative = candidates.dropFirst().filter { $0.confidence >= top.confidence*0.78 }
            let exact=store.matchRow(ocrText:text,difficulty:plate.difficulty,level:level,mode:mode,exactOnly:true)
            let others=plausibleAlternative.compactMap { candidate -> MatchedRow? in
                let q=candidate.string.trimmingCharacters(in:.whitespacesAndNewlines)
                guard q.count>=3 else { return nil } // not an alternate A/AA bypass
                return store.matchRow(ocrText:q,difficulty:plate.difficulty,level:level,mode:mode,exactOnly:true)
            }
            let alternative=Set(others.map(\.songKey)).count==1 ? others.first : nil
            guard !text.isEmpty,let matched=exact ?? alternative ??
                store.matchRow(ocrText:text,difficulty:plate.difficulty,level:level,mode:mode) else { continue }
            let id="\(matched.songKey)|\(matched.difficulty)"
            hits[k]=AROverlayItem(id:id,lampRightX:0,centerY:0,rowHeight:sampling.grid.pitch*0.88,
                                  title:matched.title,difficulty:matched.difficulty,level:level,
                                  lamp:matched.lamp,tier:matched.tier)
        }
        return hits
    }

struct CameraPreviewView: UIViewRepresentable {
    let controller: ARCameraController

    final class PreviewUIView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
        var onLayout: ((CGSize) -> Void)?

        override func layoutSubviews() {
            super.layoutSubviews()
            previewLayer.frame = bounds
            onLayout?(bounds.size)
        }
    }

    func makeUIView(context: Context) -> PreviewUIView {
        let view = PreviewUIView()
        view.backgroundColor = .black
        view.previewLayer.session = controller.session
        view.previewLayer.videoGravity = .resizeAspectFill
        controller.previewLayer = view.previewLayer
        view.onLayout = { size in
            controller.updateViewSize(size)
            if let orient = view.window?.windowScene?.interfaceOrientation {
                controller.updateOrientation(orient)
            }
        }
        return view
    }

    func updateUIView(_ uiView: PreviewUIView, context: Context) {
        if let orient = uiView.window?.windowScene?.interfaceOrientation {
            controller.updateOrientation(orient)
        }
    }
}
