import SwiftUI

struct ContentView: View {
    @EnvironmentObject var store: CatalogStore
    @StateObject private var camera = ARCameraController()
    @State private var showSettings = false
    @State private var baseZoom: CGFloat = 1.0

    var body: some View {
        ZStack {
            // 1) Full-screen live camera (portrait & landscape)
            CameraPreviewView(controller: camera)
                .ignoresSafeArea()
                .gesture(
                    MagnificationGesture()
                        .onChanged { val in
                            camera.setZoom(baseZoom * val)
                        }
                        .onEnded { _ in
                            baseZoom = camera.zoomFactor
                        }
                )
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onEnded { val in
                            let dx = val.translation.width, dy = val.translation.height
                            if dx * dx + dy * dy < 100 {
                                camera.focus(at: val.location)
                            }
                        }
                )

            // 2) AR Lamp + Tier Overlay
            OverlayCanvasView(items: camera.items, mode: store.mode)
                .ignoresSafeArea()

            // 3) Camera permission warning if denied
            if camera.permissionDenied {
                VStack(spacing: 12) {
                    Image(systemName: "camera.fill")
                        .font(.largeTitle)
                        .foregroundColor(.yellow)
                    Text("请在系统设置中允许 IIDXDOG AR 访问相机")
                        .font(.headline)
                        .foregroundColor(.white)
                }
                .padding(24)
                .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 16))
            }

            // 4) Minimal floating top HUD (DBR/DBM quick toggle + Settings gear)
            VStack {
                HStack(alignment: .center) {
                    // Quick DBR / DBM toggle pill
                    HStack(spacing: 2) {
                        ForEach(BattleOverlayMode.allCases) { m in
                            Button {
                                store.mode = m
                                camera.updateMode(m)
                            } label: {
                                Text(m.rawValue)
                                    .font(.system(size: 13, weight: .bold, design: .rounded))
                                    .foregroundColor(store.mode == m ? .black : .white.opacity(0.85))
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 6)
                                    .background(
                                        Capsule().fill(
                                            store.mode == m
                                                ? (m == .dbm ? Color(red: 0.30, green: 0.88, blue: 1.0) : Color(red: 0.82, green: 0.55, blue: 1.0))
                                                : Color.clear
                                        )
                                    )
                            }
                        }
                    }
                    .padding(3)
                    .background(Capsule().fill(Color.black.opacity(0.62)))
                    .overlay(Capsule().stroke(Color.white.opacity(0.22), lineWidth: 1))

                    Spacer()

                    // Tiny status dot + Settings gear
                    Button {
                        showSettings = true
                    } label: {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(store.songCount > 0 ? Color.green : Color.orange)
                                .frame(width: 7, height: 7)
                            Image(systemName: "gearshape.fill")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundColor(.white)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(Capsule().fill(Color.black.opacity(0.62)))
                        .overlay(Capsule().stroke(Color.white.opacity(0.22), lineWidth: 1))
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)

                Spacer()
            }
        }
        .onAppear {
            camera.configure(store: store)
        }
        .onDisappear {
            camera.stopSession()
        }
        .onChange(of: store.mode) { newMode in
            camera.updateMode(newMode)
        }
        .sheet(isPresented: $showSettings) {
            SettingsSheet()
                .environmentObject(store)
        }
    }
}

struct SettingsSheet: View {
    @EnvironmentObject var store: CatalogStore
    @Environment(\.dismiss) var dismiss

    var body: some View {
        NavigationView {
            Form {
                Section(header: Text("显示模式")) {
                    Picker("Battle 模式", selection: $store.mode) {
                        ForEach(BattleOverlayMode.allCases) { m in
                            Text(m == .dbr ? "DBR (随机)" : "DBM (镜像)").tag(m)
                        }
                    }
                    .pickerStyle(.segmented)
                }

                Section(header: Text("iidx.dog 账号"), footer: Text("在 iidx.dog 个人设置里复制个人 API Token 填入即可，自动识别你的账号并拉取全部灯与表内难度。")) {
                    SecureField("API Token (iidx_...)", text: $store.apiToken)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)
                    TextField("服务器地址", text: $store.serverURL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)
                }

                Section(header: Text("数据状态")) {
                    HStack {
                        Text("状态")
                        Spacer()
                        Text(store.statusText)
                            .foregroundColor(.secondary)
                            .font(.footnote)
                    }
                    Button {
                        Task { await store.syncFromServer() }
                    } label: {
                        HStack {
                            Spacer()
                            if store.isSyncing {
                                ProgressView()
                            } else {
                                Text("立即同步云端灯与难度表")
                                    .fontWeight(.semibold)
                            }
                            Spacer()
                        }
                    }
                    .disabled(store.isSyncing)
                }
            }
            .navigationTitle("IIDXDOG AR 设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") {
                        Task { await store.syncFromServer() }
                        dismiss()
                    }
                }
            }
        }
    }
}
