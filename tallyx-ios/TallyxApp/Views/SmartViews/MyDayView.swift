import SwiftUI
import SwiftData
import TallyxCore

struct MyDayView: View {
    var body: some View {
        // Wraps the already-Ink TaskListView; canvas ensures the cards sit on
        // the Ink canvas even when MyDayView is presented standalone.
        TaskListView(viewType: .today)
            .inkCanvas()
    }
}

#Preview {
    MyDayView()
        .modelContainer(for: TaskEntity.self, inMemory: true)
        .environmentObject(SyncManager.shared)
}
