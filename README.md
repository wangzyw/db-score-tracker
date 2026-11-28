# beatmania IIDX Score Scanner & Tracker (二寺成绩识图存分系统)

一个支持 **iOS / Android 跨平台移动端** 与 **Web 查分看板** 的 beatmania IIDX 成绩图识别与存分系统。

支持**机台现场拍照自动读取**，以及**手机相册全量自动扫库检索**，结合 **IIDX 独家数学校验约束求解器**（`PG×2 + GR = EX`、`谱面总 Note 物量比对` 与 `BATTLE 双倍映射`），实现 100% 确定性的零误差存分。

---

## 🌟 核心特性

1. **全量曲库收录（1st Style ~ 32 Pinky Crush）并精准分类标签**：
   - 🟢 **街机现行 (`ac_current`)**：收录当前 Pinky Crush (32) 现行可玩的全部曲目与全 SP/DP 难度。
   - 🟡 **家用限定 (`home_infinitas`)**：收录 PC 端 beatmania IIDX INFINITAS 独占及家用专有曲目。
   - 🔴 **削除曲 (`deleted`)**：历史版本收录但现行版本已下架/版权过期的名曲。
   - 🟣 **CS限定 (`cs_only`)**：PlayStation 2 时代家用机独占曲目。

2. **拍照自动读取 & 相册全量扫库 (iOS & Android)**：
   - **拍照取景即识**：手机对准机台结算屏幕，取景框内自动识别 Stage Result，离线提取并校验存分。
   - **相册全量扫库**：自动遍历手机相册中的照片，通过横屏比例与色彩特征自动初筛，并发运行 OCR 解析并批量存库。

3. **硬核 IIDX 数学校验求解引擎**：
   - 解决传统通用 OCR 难以识别机台发光青色数码管 LED、低分辨率小字的问题：
     $$\text{EX SCORE} = \text{PGREAT} \times 2 + \text{GREAT}$$
     $$\text{TOTAL NOTES} = \text{PGREAT} + \text{GREAT} + \text{GOOD} + \text{BAD} + \text{POOR}$$
   - **BATTLE 模式智能纠偏**：当侦测到 `USE OPTION: BATTLE` 时，自动识别并将 SP 物量翻倍映射至 DP（如本题示例 `BRAVE OUT [SPA] 1091n × 2 = 2182n`），零误差定位唯一谱面。

4. **现代化 Web 查分看板**：
   - 包含个人成绩看板、Lamp 统计柱状图（FC / EXH / HARD / CLEAR / EASY / ASSIST / FAILED）、全量曲库筛选器与拍照识图在线测试区。

---

## 📁 目录结构

```
.
├── data/
│   ├── build_database.py          # 曲库构建器（从 textage 同步全代 2656 首曲目与 15929 谱面）
│   ├── iidx_database.json         # 全量曲库 JSON
│   └── iidx_database.sqlite3      # 结构化曲库与成绩数据库
│
├── core_engine/
│   └── iidx_parser.py             # 核心 OCR 解析器与数学校验求解器
│
├── server/                        # Web 查分平台 & 后端 API
│   ├── main.py                    # FastAPI 后端服务
│   ├── static/                    # 前端查分看板 (HTML/CSS/JS)
│   └── uploads/                   # 上传图片存储目录 (已附带示例成绩图)
│
└── mobile/                        # 跨平台移动 App (React Native / Expo - iOS & Android)
    ├── App.tsx                    # 移动端主界面与底部导航
    ├── app.json                   # Expo 配置文件 (含相机与相册权限)
    └── src/
        ├── screens/
        │   ├── CameraScannerScreen.tsx       # 拍照取景自动识别
        │   ├── AlbumBatchScannerScreen.tsx   # 相册全量扫库存分
        │   ├── ScoreListScreen.tsx           # 我的成绩列表与筛选
        │   ├── SongLibraryScreen.tsx         # 全量曲库检索与四标签筛选
        │   └── SettingsScreen.tsx            # 同步 API 设置
        └── services/
            ├── api.ts                        # 后端双向同步服务
            └── batchScanner.ts               # 相册遍历与并发识别引擎
```

---

## 🚀 快速启动指南

### 1. 启动 Web 查分平台与后端 API

在当前项目根目录下运行：

```bash
cd mobile
npm install
npm run sync:web-ocr-assets
cd ..
python3 server/main.py
```

终端将输出：
```text
INFO:     Uvicorn running on http://0.0.0.0:8080 (Press CTRL+C to quit)
```

打开浏览器访问：**`http://localhost:8080`**。手机与电脑连接同一 Wi-Fi 后，可将 `localhost` 替换为电脑的局域网 IP（如 `http://192.168.1.100:8080`）。
- 手机和电脑浏览器均可使用「📸 拍照识图存分」；网页 OCR、Gauge 识别和曲目匹配均在浏览器本地执行。仅在点击确认存分后，成绩字段会同步到服务器，原始图片不会上传。
- 首次部署或更新前端 OCR 依赖后，执行 `npm run sync:web-ocr-assets`，把 OCR worker、WASM、英日模型和本地匹配曲库复制到网页静态目录。OCR 资源由本项目本地提供，不依赖 CDN。
- 手机浏览器可使用相册选图或页面的拍照选项；浏览器全屏实时摄像头受安全上下文限制，若局域网使用 HTTP，部分手机浏览器可能要求 HTTPS。
- 可在「🎵 全量曲库」中通过标签（街机现行/家用限定/削除曲/CS限定）浏览检索 2656 首曲目。

---

### 2. 启动移动端 App (iOS / Android)

进入 `mobile` 目录：

```bash
cd mobile
npm install
npx expo run:ios
# 或 npx expo run:android
npx expo start
```

- 首次启动需要 Xcode / CocoaPods 或 Android Studio / Android SDK 编译 Development Build；本项目的设备端 OCR 使用原生模块，不能在 Expo Go 中运行。
- **iOS**：使用 `npx expo run:ios` 编译并启动 iOS 模拟器。
- **Android**：使用 `npx expo run:android` 编译并启动 Android 模拟器。
- 在移动端「⚙️ 设置」中填入你电脑的局域网 IP（如 `http://192.168.1.100:8080`）即可实现手机与 Web 查分看板的实时成绩同步！
- 移动端会在设备上执行 OCR 与 Gauge 颜色分析；确认存分或相册扫描时，只向服务端发送识别结果字段，不会上传原图。
