import SwiftUI

@main
struct IIDXDogARApp: App {
    @StateObject private var store = CatalogStore()

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(store)
                .preferredColorScheme(.dark)
                .statusBarHidden(true)
        }
    }
}
