import AppKit

// Works on the first click without taking focus from the game.
final class HUDButton: NSButton {
    private var hover = false
    private var hoverArea: NSTrackingArea?
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if hoverArea != nil { return }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        hoverArea = area
    }
    override func mouseEntered(with event: NSEvent) { hover = true; needsDisplay = true }
    override func mouseExited(with event: NSEvent) { hover = false; needsDisplay = true }
    override func draw(_ dirtyRect: NSRect) {
        if isEnabled && (hover || isHighlighted) {
            NSColor.white.withAlphaComponent(isHighlighted ? 0.26 : 0.14).setFill()
            NSBezierPath(ovalIn: bounds).fill()
        }
        super.draw(dirtyRect)
    }
}

// Everything except the buttons drags the panel.
final class HUDView: NSVisualEffectView {
    var tip = ""
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? {
        guard let hit = super.hitTest(point) else { return nil }
        return hit is NSButton ? hit : self
    }
    override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }
    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        removeAllToolTips()
        addToolTip(bounds, owner: self, userData: nil)
    }
    // Read on demand, so live updates never dismiss a visible tooltip.
    @objc(view:stringForToolTip:point:userData:)
    func tooltip(_ view: NSView, tag: NSView.ToolTipTag, point: NSPoint, data: UnsafeMutableRawPointer?) -> String {
        let hit = hitTest(superview?.convert(point, from: self) ?? point)
        return (hit as? NSButton)?.toolTip ?? tip
    }
}

// One controller survives transitions between clips. Only the recorder opens devices.
final class PlaytestControls: NSObject {
    let base: URL
    let supervisor = getppid()
    let height: CGFloat = 40
    let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 240, height: 40),
                        styleMask: [.borderless, .nonactivatingPanel],
                        backing: .buffered, defer: false)
    let back = HUDView()
    let stack = NSStackView()
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    let light = NSImageView()
    let timer = NSTextField(labelWithString: "00:00")
    let title = NSTextField(labelWithString: "")
    let inputsIcon = NSImageView()
    let toggle: NSButton = HUDButton()
    let stop: NSButton = HUDButton()
    let menuStatus = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    let menuDetail = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    let menuInputs = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    let menuWarning = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    let menuReveal = NSMenuItem(title: "Hide Controls", action: #selector(toggleControls), keyEquivalent: "")
    let menuToggle = NSMenuItem(title: "Pause", action: #selector(toggleCapture), keyEquivalent: "")
    let menuStop = NSMenuItem(title: "Stop and Save", action: #selector(stopCapture), keyEquivalent: "")
    var part = 0
    var state = ""
    var ending = false
    var inputWarning = ""
    var controlFailedUntil = Date.distantPast
    var announced = Set<String>()
    var sound: () -> Void = { NSSound.beep() }

    // Bring back hidden controls once per problem, without taking keyboard focus.
    func warn(_ key: String) {
        guard announced.insert(key).inserted else { return }
        panel.orderFrontRegardless()
        menuReveal.title = "Hide Controls"
        sound()
    }

    @objc func dismiss() { NSApp.terminate(nil) }

    @objc func showFiles() {
        let run = read(base.appendingPathComponent("run.json"))
        let folder = (run?["session_path"] as? String).map { URL(fileURLWithPath: $0) } ?? base
        NSWorkspace.shared.open(folder)
    }

    init(_ base: URL) { self.base = base }

    func show() {
        panel.title = "Human Playtest"
        panel.appearance = NSAppearance(named: .vibrantDark)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.hidesOnDeactivate = false
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.sharingType = .none
        if let frame = NSScreen.main?.visibleFrame {
            panel.setFrameOrigin(NSPoint(x: frame.maxX - panel.frame.width - 18, y: frame.minY + 18))
        }

        let radius = height / 2
        let mask = NSImage(size: NSSize(width: height + 1, height: height + 1), flipped: false) { rect in
            NSColor.black.setFill()
            NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).fill()
            return true
        }
        mask.capInsets = NSEdgeInsets(top: radius, left: radius, bottom: radius, right: radius)
        mask.resizingMode = .stretch
        back.material = .hudWindow
        back.blendingMode = .behindWindow
        back.state = .active
        back.maskImage = mask
        back.wantsLayer = true
        back.layer?.cornerRadius = radius
        back.layer?.borderWidth = 0.5
        back.layer?.borderColor = NSColor.white.withAlphaComponent(0.18).cgColor
        panel.contentView = back

        timer.font = .monospacedDigitSystemFont(ofSize: 13, weight: .semibold)
        timer.textColor = .labelColor
        title.font = .systemFont(ofSize: 12)
        inputsIcon.image = symbol("cursorarrow.motionlines", 12, "Recording inputs")
        for (button, action) in [(toggle, #selector(toggleCapture)), (stop, #selector(stopCapture))] {
            button.title = ""
            button.isBordered = false
            button.imagePosition = .imageOnly
            button.target = self
            button.action = action
            button.widthAnchor.constraint(equalToConstant: 28).isActive = true
            button.heightAnchor.constraint(equalToConstant: 28).isActive = true
        }
        stop.image = symbol("stop.fill", 14, "Stop and save")
        stop.contentTintColor = .systemRed
        stop.toolTip = "Stop and save"
        stop.setAccessibilityLabel("Stop and save")

        stack.orientation = .horizontal
        stack.alignment = .centerY
        stack.spacing = 8
        stack.edgeInsets = NSEdgeInsets(top: 0, left: 14, bottom: 0, right: 7)
        for view in [light, timer, title, inputsIcon, toggle, stop] as [NSView] { stack.addArrangedSubview(view) }
        stack.setCustomSpacing(12, after: title)
        stack.setCustomSpacing(10, after: inputsIcon)
        stack.setCustomSpacing(2, after: toggle)
        stack.setHuggingPriority(.required, for: .horizontal)
        stack.translatesAutoresizingMaskIntoConstraints = false
        back.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.trailingAnchor.constraint(equalTo: back.trailingAnchor),
            stack.centerYAnchor.constraint(equalTo: back.centerYAnchor),
        ])

        let menu = NSMenu()
        menu.autoenablesItems = false
        for entry in [menuStatus, menuDetail, menuInputs, menuWarning] {
            entry.isEnabled = false
            menu.addItem(entry)
        }
        menu.addItem(.separator())
        for entry in [menuToggle, menuStop, menuReveal] {
            entry.target = self
            menu.addItem(entry)
        }
        item.menu = menu
        item.button?.imagePosition = .imageLeading
        item.button?.font = .monospacedDigitSystemFont(ofSize: NSFont.menuBarFont(ofSize: 0).pointSize, weight: .regular)

        refresh()
        panel.orderFrontRegardless()
        try? Data().write(to: base.appendingPathComponent("controls-ready"), options: .atomic)
        let poll = Timer(timeInterval: 0.25, target: self, selector: #selector(refresh), userInfo: nil, repeats: true)
        RunLoop.main.add(poll, forMode: .common)
    }

    func symbol(_ name: String, _ size: CGFloat, _ label: String?) -> NSImage? {
        NSImage(systemSymbolName: name, accessibilityDescription: label)?
            .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: size, weight: .semibold))
    }

    @objc func toggleControls() {
        if panel.isVisible { panel.orderOut(nil) } else { panel.orderFrontRegardless() }
        menuReveal.title = panel.isVisible ? "Hide Controls" : "Show Controls"
    }
    @objc func toggleCapture() { send(state == "paused" ? "resume" : "pause") }
    @objc func stopCapture() { send("stop") }

    func send(_ action: String) {
        do {
            try atomicJSON(["part": part], base.appendingPathComponent(action + ".json"))
            toggle.isEnabled = false
            menuToggle.isEnabled = false
        } catch {
            warn("control")
            controlFailedUntil = Date().addingTimeInterval(4)
            refresh()
        }
    }

    func read(_ url: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    func setLight(_ name: String, _ color: NSColor, _ label: String) {
        light.image = symbol(name, name == "circle.fill" ? 9 : 12, label)
        light.contentTintColor = color
    }

    // The right edge stays put, so the buttons never move under the pointer.
    func resize() {
        let width = ceil(stack.fittingSize.width)
        guard abs(panel.frame.width - width) > 0.5 else { return }
        var frame = panel.frame
        frame.origin.x = frame.maxX - width
        frame.size.width = width
        if let visible = panel.screen?.visibleFrame, frame.minX < visible.minX { frame.origin.x = visible.minX }
        panel.setFrame(frame, display: true)
        panel.invalidateShadow()
    }

    @objc func refresh() {
        if ending { return }
        let orphaned = getppid() != supervisor
        guard let run = read(base.appendingPathComponent("run.json")),
              let phase = run["state"] as? String, let parts = run["parts"] as? [[String: Any]] else { exit(1) }
        state = phase
        part = parts.count
        let paused = phase == "paused"
        let active = phase == "recording"
        let reason = run["stop_reason"] as? String ?? ""
        let finished = ["stopped", "failed"].contains(phase)
        if !finished && orphaned {
            // The recorder also monitors its parent and stops independently.
            finish(alert: ["title": "Playtest interrupted", "detail": "Connection to recorder lost"],
                   clock: timer.stringValue, size: "")
            resize()
            return
        }
        let partURL = URL(fileURLWithPath: parts.last?["session_path"] as? String ?? base.path)
        let live = active ? read(partURL.appendingPathComponent("native-status.json")) ?? [:] : [:]
        let bytes = (run["finished_bytes"] as? Int64 ?? 0) + (live["session_bytes"] as? Int64 ?? 0)
        let seconds = Int((run["finished_seconds"] as? Double ?? 0) + (live["elapsed_seconds"] as? Double ?? 0))
        let clock = seconds < 3600 ? String(format: "%02d:%02d", seconds / 60, seconds % 60)
            : String(format: "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
        let left = live["estimated_seconds_left"] as? Double
        var facts = [sizeLabel(bytes)]
        if let left { facts.append("~" + timeLabel(left) + " left") }
        if let rate = live["observed_bytes_per_second"] as? Double { facts.append(rateLabel(rate)) }
        let detail = facts.joined(separator: "  ·  ")
        var notices = live["warnings"] as? [String] ?? []
        if parts.contains(where: { ($0["warnings"] as? [String])?.contains("Video gap") == true }),
           !notices.contains("Video gap") { notices.append("Video gap") }
        let videoGap = notices.contains("Video gap")
        if active { inputWarning = live["input_warning"] as? String ?? "" }
        let interrupted = active && ["stopping", "failed", "stopped"].contains(live["state"] as? String ?? "")
            && !["user_requested", "paused"].contains(live["stop_reason"] as? String ?? "")
        // Native status normally updates once per second, even for a static screen.
        let stale = active && !interrupted && hostTime() - (live["monotonic_seconds"] as? Double ?? 0) > 6
        if stale { notices.append("Recorder status unavailable") }
        if interrupted { notices.append("Recording stopped") }
        if active && !inputWarning.isEmpty { notices.append("Input warning") }
        let warnings = notices.joined(separator: " ")
        let endingSoon = (left ?? .infinity) < 120
        let warning = !warnings.isEmpty || endingSoon
        let status = interrupted ? "Recording stopped" : stale ? "Status unknown" : active ? "Recording" : phase.capitalized

        // Panel
        timer.stringValue = clock
        if interrupted {
            title.stringValue = "Recording stopped"
            warn("stopped")
        } else if stale {
            title.stringValue = "No recorder updates"
            warn("stale")
        } else if active && videoGap {
            title.stringValue = "Video gap"
            warn("gap")
        } else if active && !inputWarning.isEmpty {
            title.stringValue = "Check inputs"
            warn("inputs")
        } else {
            title.stringValue = endingSoon ? "~" + timeLabel(left ?? 0) + " left" : status
        }
        title.isHidden = active && !warning && Date() >= controlFailedUntil
        title.textColor = warning ? .systemOrange : .secondaryLabelColor
        if Date() < controlFailedUntil {
            title.stringValue = "Control unavailable"
            title.textColor = .systemOrange
        }
        if warning { setLight("exclamationmark.triangle.fill", .systemOrange, "Warning") }
        else if active { setLight("circle.fill", .systemRed, status) }
        else if paused { setLight("pause.circle.fill", .systemYellow, status) }
        else { setLight("circle.fill", .tertiaryLabelColor, status) }
        toggle.image = symbol(paused ? "play.fill" : "pause.fill", 14, paused ? "Resume" : "Pause")
        toggle.contentTintColor = .labelColor
        let toggleTip = paused ? "Resume" : "Pause"
        if toggle.toolTip != toggleTip {
            toggle.toolTip = toggleTip
            toggle.setAccessibilityLabel(toggleTip)
        }
        toggle.isEnabled = (active && !interrupted) || paused
        stop.isEnabled = !finished && !interrupted && phase != "saving"

        // Inputs
        let inputs = run["inputs"] as? Bool ?? false
        inputsIcon.isHidden = !inputs || finished
        inputsIcon.contentTintColor = inputWarning.isEmpty ? .secondaryLabelColor : .systemOrange
        menuInputs.isHidden = !inputs
        menuInputs.title = inputWarning.isEmpty ? "Inputs on" : "Inputs · " + inputWarning

        // Menu bar
        item.button?.image = NSImage(systemSymbolName: warning ? "exclamationmark.circle.fill"
            : paused ? "pause.circle.fill" : "record.circle", accessibilityDescription: status)
        item.button?.contentTintColor = warning ? .systemOrange : active ? .systemRed : .secondaryLabelColor
        item.button?.title = " " + clock
        item.button?.setAccessibilityLabel("Human Playtest, \(status), \(clock)")
        menuStatus.title = status + "  ·  " + clock
        menuDetail.title = detail
        menuWarning.title = warnings
        menuWarning.isHidden = warnings.isEmpty
        menuToggle.title = toggleTip
        menuToggle.isEnabled = toggle.isEnabled
        menuStop.isEnabled = stop.isEnabled
        var tips = [status + "  ·  " + detail]
        if !warnings.isEmpty { tips.append(warnings) }
        if inputs { tips.append(menuInputs.title) }
        back.tip = tips.joined(separator: "\n")

        if finished {
            var alert = run["alert"] as? [String: String]
            if alert == nil && (phase == "failed" || reason != "user_requested") {
                alert = ["title": "Playtest interrupted", "detail": "Check the recording details"]
            }
            finish(alert: alert, clock: clock, size: sizeLabel(bytes))
        }
        resize()
    }

    func finish(alert: [String: String]?, clock: String, size: String) {
        ending = true
        let message = alert?["title"] ?? (part == 0 ? "Cancelled" : "Saved")
        let detail = alert?["detail"] ?? (part == 0 ? "No recording" : size)
        title.isHidden = false
        title.stringValue = part == 0 ? detail : clock + "  ·  " + detail
        title.textColor = alert == nil ? .secondaryLabelColor : .systemOrange
        timer.stringValue = message
        inputsIcon.isHidden = true
        back.tip = message + "  ·  " + title.stringValue
        menuStatus.title = message
        menuDetail.title = title.stringValue
        menuWarning.isHidden = true
        menuInputs.isHidden = true
        guard alert != nil else {
            setLight("checkmark.circle.fill", .systemGreen, message)
            toggle.isHidden = true
            stop.isHidden = true
            stack.edgeInsets.right = 16
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { exit(0) }
            return
        }

        // Stay visible until acknowledged. Closing the notice never changes the recording.
        setLight("exclamationmark.triangle.fill", .systemOrange, message)
        item.button?.image = symbol("exclamationmark.triangle.fill", 14, message)
        item.button?.contentTintColor = .systemOrange
        item.button?.title = " " + message
        item.button?.setAccessibilityLabel(back.tip)
        for (button, entry, icon, label, action) in [
            (toggle, menuToggle, "folder", "Show files", #selector(showFiles)),
            (stop, menuStop, "xmark", "Dismiss", #selector(dismiss))
        ] {
            button.image = symbol(icon, 14, label)
            button.contentTintColor = .labelColor
            button.toolTip = label
            button.setAccessibilityLabel(label)
            button.action = action
            button.isEnabled = true
            entry.title = label
            entry.action = action
            entry.isEnabled = true
        }
        menuReveal.isHidden = true
        panel.level = .statusBar
        panel.orderFrontRegardless()
        warn("stopped")
    }
}
