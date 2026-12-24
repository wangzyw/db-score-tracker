import Foundation
import Combine

enum BattleOverlayMode: String, CaseIterable, Identifiable {
    case dbr = "DBR"
    case dbm = "DBM"
    var id: String { rawValue }
}

struct SongEntry {
    let key: String
    let title: String
    let characters: [Character]
    let normalizedTitle: String
    let inAC: Bool
    let levels: [String:Int] // Battle doubles an SP chart, not the DP chart.
}

struct ChartMeta {
    var dbrLamp: String = ""
    var dbrTier: String = ""
    var dbmLamp: String = ""
    var dbmTier: String = ""
}

struct MatchedRow {
    let songKey: String
    let title: String
    let difficulty: String
    let lamp: String
    let tier: String
}

final class CatalogStore: ObservableObject {
    @Published var apiToken: String {
        didSet { UserDefaults.standard.set(apiToken, forKey: "iidx_api_token") }
    }
    @Published var serverURL: String {
        didSet { UserDefaults.standard.set(serverURL, forKey: "iidx_server_url") }
    }
    @Published var mode: BattleOverlayMode {
        didSet { UserDefaults.standard.set(mode.rawValue, forKey: "iidx_overlay_mode") }
    }
    @Published var userId: Int
    @Published var djName: String
    @Published var statusText: String = "未同步"
    @Published var isSyncing: Bool = false
    @Published var songCount: Int = 0
    @Published var chartMetaCount: Int = 0

    private var songs: [SongEntry] = []
    private var exactTitleIndices: [String:[Int]] = [:]
    // Arrays retain catalog order and do not discard normalized-key collisions.
    private func replaceSongsLocked(_ rows: [SongEntry]) {
        songs = rows
        exactTitleIndices = Dictionary(grouping: rows.indices, by: { rows[$0].normalizedTitle })
    }
    private var metaMap: [String: ChartMeta] = [:]
    private let lock = NSLock()

    private var cacheDir: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    }

    init() {
        self.apiToken = UserDefaults.standard.string(forKey: "iidx_api_token") ?? ""
        self.serverURL = UserDefaults.standard.string(forKey: "iidx_server_url") ?? "https://iidx.dog"
        let rawMode = UserDefaults.standard.string(forKey: "iidx_overlay_mode") ?? "DBR"
        self.mode = BattleOverlayMode(rawValue: rawMode) ?? .dbr
        let savedUid = UserDefaults.standard.integer(forKey: "iidx_user_id")
        self.userId = savedUid > 0 ? savedUid : 1
        self.djName = UserDefaults.standard.string(forKey: "iidx_dj_name") ?? ""

        loadFromCache()
        Task { await syncFromServer() }
    }

    static func normalizeTitle(_ s: String) -> String {
        let folded = s.folding(options: [.diacriticInsensitive, .caseInsensitive, .widthInsensitive], locale: .current)
        var out = ""
        out.reserveCapacity(folded.count)
        for ch in folded {
            if ch.isLetter || ch.isNumber {
                out.append(ch)
            }
        }
        return out
    }

    private static func lampRank(_ lamp: String) -> Int {
        switch lamp {
        case "FC", "FULLCOMBO": return 7
        case "EXH", "EXH-CLEAR": return 6
        case "H-CLEAR": return 5
        case "CLEAR": return 4
        case "E-CLEAR": return 3
        case "A-CLEAR": return 2
        case "FAILED": return 1
        default: return 0
        }
    }

    private static func mapDiffKey(_ ck: String) -> String {
        switch ck {
        case "A": return "ANOTHER"
        case "H": return "HYPER"
        case "N": return "NORMAL"
        case "L": return "LEGGENDARIA"
        default: return "BEGINNER"
        }
    }

    private func loadFromCache() {
        if let d = try? Data(contentsOf: cacheDir.appendingPathComponent("catalog.json")) {
            _ = parseCatalog(d)
        }
        if let d = try? Data(contentsOf: cacheDir.appendingPathComponent("dbr.json")) {
            parseTable(d, isDBM: false)
        }
        if let d = try? Data(contentsOf: cacheDir.appendingPathComponent("dbm.json")) {
            parseTable(d, isDBM: true)
        }
        if let d = try? Data(contentsOf: cacheDir.appendingPathComponent("scores.json")) {
            parseScores(d)
        }
        lock.lock()
        let sc = songs.count
        let mc = metaMap.count
        lock.unlock()
        self.songCount = sc
        self.chartMetaCount = mc
        if sc > 0 {
            self.statusText = djName.isEmpty ? "已加载缓存 (\(sc) 曲)" : "\(djName) · 缓存 (\(sc) 曲)"
        }
    }

    @MainActor
    func syncFromServer() async {
        guard !isSyncing else { return }
        isSyncing = true
        statusText = "正在同步 iidx.dog..."
        defer { isSyncing = false }

        var base = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        while base.hasSuffix("/") { base.removeLast() }
        if base.isEmpty { base = "https://iidx.dog" }

        let token = apiToken.trimmingCharacters(in: .whitespacesAndNewlines)
        var resolvedUid = userId > 0 ? userId : 1
        var resolvedDJ = djName

        // 1) Resolve user_id via Bearer token if provided
        if !token.isEmpty, let url = URL(string: "\(base)/api/auth/me") {
            var req = URLRequest(url: url, timeoutInterval: 10)
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            if let (data, resp) = try? await URLSession.shared.data(for: req),
               let http = resp as? HTTPURLResponse, http.statusCode == 200,
               let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let auth = root["authenticated"] as? Bool, auth,
               let user = root["user"] as? [String: Any],
               let uid = user["id"] as? Int {
                resolvedUid = uid
                resolvedDJ = (user["dj_name"] as? String) ?? (user["username"] as? String) ?? "User #\(uid)"
                self.userId = resolvedUid
                self.djName = resolvedDJ
                UserDefaults.standard.set(resolvedUid, forKey: "iidx_user_id")
                UserDefaults.standard.set(resolvedDJ, forKey: "iidx_dj_name")
            } else {
                statusText = "Token 验证失败，请检查"
                return
            }
        }

        // 2) Fetch catalog + DBR table + DBM table + user scores concurrently
        let finalBase = base
        let finalUid = resolvedUid
        async let catData = fetchData("\(finalBase)/ocr/iidx_database.json", token: token)
        async let dbrData = fetchData("\(finalBase)/api/dbr-table?user_id=\(finalUid)", token: token)
        async let dbmData = fetchData("\(finalBase)/api/dbm-table?user_id=\(finalUid)", token: token)
        async let scData  = fetchData("\(finalBase)/api/scores?user_id=\(finalUid)", token: token)

        let (cD, rD, mD, sD) = await (catData, dbrData, dbmData, scData)

        var newSongs: [SongEntry] = []
        if let cD = cD {
            try? cD.write(to: cacheDir.appendingPathComponent("catalog.json"))
            newSongs = Self.decodeCatalog(cD)
        }

        var newMeta: [String: ChartMeta] = [:]
        if let rD = rD {
            try? rD.write(to: cacheDir.appendingPathComponent("dbr.json"))
            Self.mergeTable(rD, isDBM: false, into: &newMeta)
        }
        if let mD = mD {
            try? mD.write(to: cacheDir.appendingPathComponent("dbm.json"))
            Self.mergeTable(mD, isDBM: true, into: &newMeta)
        }
        if let sD = sD {
            try? sD.write(to: cacheDir.appendingPathComponent("scores.json"))
            Self.mergeScores(sD, into: &newMeta)
        }

        let (finalSongs, finalMeta) = commitSyncedData(newSongs: newSongs, newMeta: newMeta)

        self.songCount = finalSongs
        self.chartMetaCount = finalMeta
        if finalSongs > 0 {
            let who = resolvedDJ.isEmpty ? "ID:\(resolvedUid)" : resolvedDJ
            self.statusText = "\(who) · 已同步 \(finalSongs) 曲 / \(finalMeta) 谱"
        } else {
            self.statusText = "同步失败，请检查网络"
        }
    }

    private func commitSyncedData(newSongs: [SongEntry], newMeta: [String: ChartMeta]) -> (Int, Int) {
        lock.lock()
        defer { lock.unlock() }
        if !newSongs.isEmpty { replaceSongsLocked(newSongs) }
        if !newMeta.isEmpty { metaMap = newMeta }
        return (songs.count, metaMap.count)
    }

    private func fetchData(_ urlString: String, token: String) async -> Data? {
        guard let url = URL(string: urlString) else { return nil }
        var req = URLRequest(url: url, timeoutInterval: 15)
        if !token.isEmpty {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        guard let (data, resp) = try? await URLSession.shared.data(for: req),
              let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            return nil
        }
        return data
    }

    private func parseCatalog(_ data: Data) -> Bool {
        let parsed = Self.decodeCatalog(data)
        guard !parsed.isEmpty else { return false }
        lock.lock()
        replaceSongsLocked(parsed)
        lock.unlock()
        return true
    }

    private func parseTable(_ data: Data, isDBM: Bool) {
        lock.lock()
        Self.mergeTable(data, isDBM: isDBM, into: &metaMap)
        lock.unlock()
    }

    private func parseScores(_ data: Data) {
        lock.lock()
        Self.mergeScores(data, into: &metaMap)
        lock.unlock()
    }

    private static func decodeCatalog(_ data: Data) -> [SongEntry] {
        guard let arr = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return [] }
        var out: [SongEntry] = []
        out.reserveCapacity(arr.count)
        for item in arr {
            guard let key = item["key"] as? String, let title = item["title"] as? String else { continue }
            let inAC = (item["tag"] as? String) == "ac_current"
            guard let sp = item["SP"] as? [String: Any] else { continue }
            var levels: [String:Int] = [:]
            for (ck, object) in sp {
                guard ["N","H","A","L"].contains(ck), let chart = object as? [String:Any],
                      let level = chart["level"] as? Int, (1...12).contains(level) else { continue }
                levels[mapDiffKey(ck)] = level
            }
            guard !levels.isEmpty else { continue }
            let normalized = normalizeTitle(title)
            out.append(SongEntry(
                key: key,
                title: title,
                characters: Array(normalized),
                normalizedTitle: normalized,
                inAC: inAC,
                levels: levels
            ))
        }
        return out
    }

    private static func mergeTable(_ data: Data, isDBM: Bool, into map: inout [String: ChartMeta]) {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let tiers = root["tiers"] as? [[String: Any]] else { return }
        for td in tiers {
            let tierName = (td["tier"] as? String) ?? ""
            guard let charts = td["charts"] as? [[String: Any]] else { continue }
            for cd in charts {
                guard let sk = cd["song_key"] as? String, let diff = cd["difficulty"] as? String else { continue }
                let k = "\(sk)|\(diff)"
                var meta = map[k] ?? ChartMeta()
                let lamp = (cd["lamp"] as? String) ?? ""
                if isDBM {
                    if !tierName.isEmpty && tierName != "未划分" { meta.dbmTier = tierName }
                    if lampRank(lamp) > lampRank(meta.dbmLamp) { meta.dbmLamp = lamp }
                } else {
                    if !tierName.isEmpty && tierName != "未划分" {
                        let isCN = (cd["is_cn_isolated"] as? Bool) ?? false
                        meta.dbrTier = isCN ? "\(tierName)CN" : tierName
                    }
                    if lampRank(lamp) > lampRank(meta.dbrLamp) { meta.dbrLamp = lamp }
                }
                map[k] = meta
            }
        }
    }

    private static func mergeScores(_ data: Data, into map: inout [String: ChartMeta]) {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let scores = root["scores"] as? [[String: Any]] else { return }
        for sd in scores {
            guard let sk = sd["song_key"] as? String,
                  let diff = sd["difficulty"] as? String,
                  let bt = sd["battle_type"] as? String else { continue }
            let lamp = (sd["true_lamp"] as? String) ?? (sd["clear_lamp"] as? String) ?? ""
            guard !lamp.isEmpty else { continue }
            let k = "\(sk)|\(diff)"
            var meta = map[k] ?? ChartMeta()
            if bt == "DBM" {
                if lampRank(lamp) > lampRank(meta.dbmLamp) { meta.dbmLamp = lamp }
            } else if bt == "DBR" {
                if lampRank(lamp) > lampRank(meta.dbrLamp) { meta.dbrLamp = lamp }
            }
            map[k] = meta
        }
    }

    func matchRow(ocrText: String, difficulty: String, level: Int, mode: BattleOverlayMode, exactOnly: Bool = false) -> MatchedRow? {
        let q = Self.normalizeTitle(ocrText)
        guard !q.isEmpty else { return nil }

        lock.lock()
        let exact = exactTitleIndices[q]
        let snapSongs = songs
        let snapMeta = metaMap
        lock.unlock()

        let chars = Array(q), length = chars.count
        if (exactOnly || length == 1) && exact == nil { return nil }
        if length==1 {
            let keys=Set((exact ?? []).map { snapSongs[$0] }.filter { $0.levels[difficulty]==level }.map(\.key))
            guard keys.count==1 else { return nil }
        }
        var bestScore: Double = 0
        var bestSong: SongEntry?

        // Best fuzzy score including the AC bonus is 195, below any exact (200).
        for pos in 0..<(exact?.count ?? snapSongs.count) {
            let s = snapSongs[exact?[pos] ?? pos]
            let t = s.normalizedTitle
            if t.isEmpty || ((length == 1 || exactOnly) && (t != q || s.levels[difficulty] != level)) { continue }

            var sc: Double = 0
            if t == q {
                sc = 200
            } else if length >= 6 && t.hasPrefix(q) {
                sc = 165 + min(20, Double(length))
            } else if min(s.characters.count, length) >= 5 && (t.contains(q) || q.contains(t)) {
                sc = 150
            } else if abs(s.characters.count - length) <= max(3, s.characters.count / 3) {
                let longest = max(s.characters.count, length)
                guard 100 * abs(s.characters.count-length) <= 28 * longest else { continue }
                let sim = Self.levenshteinSim(s.characters, chars)
                if sim >= 0.72 { sc = sim * 145 }
            }
            if sc <= 0 { continue }
            if s.inAC { sc += 10 }
            if sc > bestScore {
                bestScore = sc
                bestSong = s
            }
        }

        guard let song = bestSong, bestScore >= 110 else { return nil }
        // Resolve the title first. Never let a conflicting level select a
        // similar title or borrow another difficulty's lamp or tier.
        guard (1...12).contains(level), song.levels[difficulty] == level else { return nil }
        let useDiff = difficulty
        let meta = snapMeta["\(song.key)|\(useDiff)"] ?? ChartMeta()

        var lamp = (mode == .dbm) ? meta.dbmLamp : meta.dbrLamp
        let tier = (mode == .dbm) ? meta.dbmTier : meta.dbrTier
        if lamp == "NO_PLAY" { lamp = "" }

        return MatchedRow(songKey: song.key, title: song.title, difficulty: useDiff, lamp: lamp, tier: tier)
    }

    private static func levenshteinSim(_ a: [Character], _ b: [Character]) -> Double {
        let m = a.count, n = b.count
        if m == 0 || n == 0 { return 0 }
        var dp = Array(0...n)
        for i in 1...m {
            var prev = dp[0]
            dp[0] = i
            for j in 1...n {
                let tmp = dp[j]
                if a[i - 1] == b[j - 1] {
                    dp[j] = prev
                } else {
                    dp[j] = 1 + min(prev, dp[j], dp[j - 1])
                }
                prev = tmp
            }
        }
        return 1.0 - Double(dp[n]) / Double(max(m, n))
    }
}
