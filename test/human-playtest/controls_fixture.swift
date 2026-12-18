// Manual AppKit smoke test. Pass an empty test directory, compile with the
// recorder sources and -DROLLING_TEST. No capture devices or system sounds.
import AppKit

@main
struct ControlsFixture {
    @MainActor static func main() throws {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let base = URL(fileURLWithPath: CommandLine.arguments[1])
        let folder = base.appendingPathComponent("controls-fixture")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        let run = folder.appendingPathComponent("run.json")
        let live = folder.appendingPathComponent("native-status.json")
        let panel = PlaytestControls(folder)
        var sounds = 0
        panel.sound = { sounds += 1 }
        var state: [String: Any] = ["state": "recording", "parts": [["session_path": folder.path]]]
        try atomicJSON(state, run)
        try atomicJSON(["monotonic_seconds": hostTime(), "state": "recording"], live)
        panel.show()
        precondition(sounds == 0 && panel.toggle.isEnabled && panel.stop.isEnabled)
        panel.toggle.performClick(nil)
        precondition(panel.read(folder.appendingPathComponent("pause.json"))?["part"] as? Int == 1)
        state["state"] = "paused"
        try atomicJSON(state, run)
        panel.refresh()
        precondition(sounds == 0 && panel.menuToggle.title == "Resume")
        let menu = panel.item.menu!
        menu.performActionForItem(at: menu.index(of: panel.menuToggle))
        precondition(panel.read(folder.appendingPathComponent("resume.json"))?["part"] as? Int == 1)
        state["state"] = "recording"
        try atomicJSON(state, run)
        panel.toggleControls()
        try atomicJSON(["monotonic_seconds": hostTime() - 10, "state": "recording"], live)
        panel.refresh()
        precondition(panel.panel.isVisible && sounds == 1 && panel.title.stringValue == "No recorder updates")
        panel.toggleControls()
        try atomicJSON(["monotonic_seconds": hostTime(), "state": "recording", "warnings": ["Video gap"]], live)
        panel.refresh()
        panel.refresh()
        precondition(panel.panel.isVisible && sounds == 2 && panel.toggle.isEnabled)
        panel.toggleControls()
        try atomicJSON(["state": "stopping", "stop_reason": "rolling_error"], live)
        panel.refresh()
        precondition(panel.panel.isVisible && sounds == 3 && !panel.toggle.isEnabled)
        state["state"] = "failed"
        state["finished_seconds"] = 60
        state["alert"] = ["title": "Test recording stopped", "detail": "Test complete"]
        try atomicJSON(state, run)
        panel.refresh()
        precondition(panel.stop.toolTip == "Dismiss" && panel.menuToggle.title == "Show files")
        precondition(panel.title.stringValue.contains("01:00") && sounds == 3)
        // The previous controller exited after eight seconds, even for a failure.
        DispatchQueue.main.asyncAfter(deadline: .now() + 9) {
            precondition(panel.panel.isVisible && panel.ending && sounds == 3)
            print("Persistent alert visible after 9 seconds. Dismissing.")
            fflush(stdout)
            panel.stop.performClick(nil)
            exit(2)
        }
        app.run()
    }
}
