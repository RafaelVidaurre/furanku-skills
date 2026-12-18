// Picker and recorder run as separate processes. Only Start emits a selection.
import AppKit
import ScreenCaptureKit
import AVFoundation

let diskReserve: Int64 = 1 << 30

func freeSpace(_ url: URL) throws -> Int64 {
    let attributes = try FileManager.default.attributesOfFileSystem(forPath: url.path)
    guard let free = attributes[.systemFreeSize] as? NSNumber else {
        throw CaptureError.message("Cannot measure recording volume space")
    }
    return free.int64Value
}

func sizeLabel(_ bytes: Int64) -> String {
    ByteCountFormatter.string(fromByteCount: bytes, countStyle: .binary)
}

final class SelectionWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}

final class FlippedView: NSView {
    override var isFlipped: Bool { true }
}

// Quartz returns surfaces front to back. Use the same stack for choosing
// a window and deciding whether a pointer event belongs to that window.
struct WindowSurface {
    let id: CGWindowID
    let pid: pid_t
    let bounds: CGRect
    let layer: Int
    private static let cursorLayer = Int(CGWindowLevelForKey(.cursorWindow))

    init?(_ row: [String: Any], displays: [CGRect]) {
        let level = (row[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0
        // The system cursor can itself be the first window at every pointer
        // position. Its size, owner name and window ID are not stable.
        guard level >= 0, level != Self.cursorLayer,
              ((row[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1) > 0,
              let number = row[kCGWindowNumber as String] as? NSNumber,
              let owner = row[kCGWindowOwnerPID as String] as? NSNumber,
              let rect = row[kCGWindowBounds as String] as? NSDictionary,
              let frame = CGRect(dictionaryRepresentation: rect as CFDictionary) else { return nil }
        // The Dock and similar helpers keep clear display-sized surfaces.
        if level > 0 && displays.contains(where: { frame.contains($0) }) { return nil }
        id = number.uint32Value
        pid = owner.int32Value
        bounds = frame
        layer = level
    }

    static func onScreen() -> [WindowSurface] {
        let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                              kCGNullWindowID) as? [[String: Any]] ?? []
        let displays = NSScreen.screens.compactMap { screen -> CGRect? in
            guard let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? UInt32 else { return nil }
            return CGDisplayBounds(id)
        }
        return rows.compactMap { WindowSurface($0, displays: displays) }
    }
}

// Takes keys without activating the app, so Esc works after switching apps or Spaces.
final class PickPanel: NSPanel {
    override var canBecomeKey: Bool { true }
}

func drawPill(_ text: String, at point: NSPoint, size: CGFloat, centered: Bool, in bounds: NSRect) {
    let style: [NSAttributedString.Key: Any] = [.foregroundColor: NSColor.white,
        .font: NSFont.monospacedDigitSystemFont(ofSize: size, weight: .medium)]
    let string = text as NSString
    let measure = string.size(withAttributes: style)
    let pad = NSSize(width: size * 0.8, height: size * 0.35)
    var box = NSRect(x: point.x, y: point.y, width: measure.width + pad.width * 2,
                     height: measure.height + pad.height * 2)
    if centered { box.origin.x -= box.width / 2; box.origin.y -= box.height / 2 }
    box.origin.x = min(max(box.minX, bounds.minX + 8), bounds.maxX - box.width - 8)
    box.origin.y = min(max(box.minY, bounds.minY + 8), bounds.maxY - box.height - 8)
    NSColor.black.withAlphaComponent(0.72).setFill()
    NSBezierPath(roundedRect: box, xRadius: box.height / 2, yRadius: box.height / 2).fill()
    string.draw(at: NSPoint(x: box.minX + pad.width, y: box.minY + pad.height), withAttributes: style)
}

// One per display. Draws the window under the pointer; the picker decides which one that is.
final class PickView: NSView {
    struct Look: Equatable {
        var frame: NSRect?
        var covers: [NSRect] = []
        var label = ""
        var selectable = false
        var hint = false
    }
    var look = Look() { didSet { if look != oldValue { needsDisplay = true } } }
    var onPress: (() -> Void)?
    var onRelease: (() -> Void)?
    var onCancel: (() -> Void)?
    private var cursorArea: NSTrackingArea?

    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if cursorArea != nil { return }
        let area = NSTrackingArea(rect: .zero, options: [.cursorUpdate, .activeAlways, .inVisibleRect],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        cursorArea = area
    }
    override func cursorUpdate(with event: NSEvent) { NSCursor.pointingHand.set() }
    override func cancelOperation(_ sender: Any?) { onCancel?() }
    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { onCancel?() } else { super.keyDown(with: event) }
    }
    override func mouseDown(with event: NSEvent) { onPress?() }
    override func mouseUp(with event: NSEvent) { onRelease?() }

    override func draw(_ dirtyRect: NSRect) {
        let dim = NSColor.black.withAlphaComponent(0.34)
        dim.setFill()
        bounds.fill(using: .copy)
        if let frame = look.frame {
            if look.selectable {
                NSColor.controlAccentColor.withAlphaComponent(0.16).setFill()
                frame.fill(using: .copy)
                NSColor.controlAccentColor.setStroke()
                let border = NSBezierPath(rect: frame.insetBy(dx: 1.5, dy: 1.5))
                border.lineWidth = 3
                border.stroke()
                // Windows in front stay dimmed: they are not part of the choice.
                dim.setFill()
                for cover in look.covers { cover.intersection(frame).fill(using: .copy) }
            }
            let shown = frame.intersection(bounds)
            if !shown.isEmpty {
                drawPill(look.label, at: NSPoint(x: shown.midX, y: shown.midY), size: 15, centered: true, in: bounds)
            }
        }
        if look.hint {
            drawPill("Click a window. Press Esc to cancel.", at: NSPoint(x: bounds.midX, y: bounds.maxY - 64),
                     size: 13, centered: true, in: bounds)
        }
    }
}

final class CropView: NSView {
    var startPoint = NSPoint.zero
    var selection = NSRect.zero
    var done: ((NSRect?) -> Void)?
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .crosshair) }
    override func cancelOperation(_ sender: Any?) { done?(nil) }
    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { done?(nil) } else { super.keyDown(with: event) }
    }
    override func mouseDown(with event: NSEvent) {
        startPoint = convert(event.locationInWindow, from: nil)
        selection = .zero
        needsDisplay = true
    }
    override func mouseDragged(with event: NSEvent) {
        let p = convert(event.locationInWindow, from: nil)
        selection = NSRect(x: min(p.x, startPoint.x), y: min(p.y, startPoint.y),
                           width: abs(p.x - startPoint.x), height: abs(p.y - startPoint.y))
            .integral.intersection(bounds)
        needsDisplay = true
    }
    override func mouseUp(with event: NSEvent) {
        mouseDragged(with: event)
        if selection.width >= 2 && selection.height >= 2 { done?(selection) }
    }
    override func draw(_ dirtyRect: NSRect) {
        NSColor.black.withAlphaComponent(0.38).setFill()
        bounds.fill()
        if selection.isEmpty {
            drawPill("Drag to select an area. Press Esc to cancel.", at: NSPoint(x: bounds.midX, y: bounds.midY),
                     size: 15, centered: true, in: bounds)
            return
        }
        NSColor.clear.setFill()
        selection.fill(using: .copy)
        NSColor.white.setStroke()
        let border = NSBezierPath(rect: selection.insetBy(dx: 0.5, dy: 0.5))
        border.lineWidth = 1
        border.stroke()
        drawPill("\(Int(selection.width)) × \(Int(selection.height))",
                 at: NSPoint(x: selection.minX, y: selection.maxY + 8), size: 12, centered: false, in: bounds)
    }
}

@MainActor
final class Picker: NSObject, NSWindowDelegate, NSTextFieldDelegate {
    private enum Row {
        static let window = 1, display = 2, area = 3, lookback = 6, rollingNote = 7
        static let inputsNote = 10, inputsAccess = 11, estimateRate = 16
    }
    // What the pointer is over, in global top-left coordinates. No window means it cannot be recorded.
    struct PickTarget {
        let window: SCWindow?
        let frame: CGRect
        let covers: [CGRect]
    }
    private let width: CGFloat = 520
    private let column: CGFloat = 372
    private let gib = 1_073_741_824.0

    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 520, height: 520),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
    let kind = NSSegmentedControl(labels: ["Window", "Display", "Area"], trackingMode: .selectOne, target: nil, action: nil)
    let windowIcon = NSImageView()
    let windowApp = NSTextField(labelWithString: "")
    let windowTitle = NSTextField(labelWithString: "")
    let choose = NSButton(title: "Choose Window…", target: nil, action: nil)
    let source = NSPopUpButton()
    let refresh = NSButton()
    let drawArea = NSButton(title: "Select Area…", target: nil, action: nil)
    let areaLabel = NSTextField(labelWithString: "")
    let scope = NSTextField(wrappingLabelWithString: "")
    let video = NSSegmentedControl(labels: ["Full Session", "Around Speech", "Off"], trackingMode: .selectOne, target: nil, action: nil)
    let lookback = NSPopUpButton()
    let rollingNote = NSTextField(wrappingLabelWithString: "")
    let shots = NSButton(checkboxWithTitle: "Every", target: nil, action: nil)
    let rate = NSPopUpButton()
    let mic = NSButton(checkboxWithTitle: "Microphone", target: nil, action: nil)
    let inputs = NSButton(checkboxWithTitle: "Inputs", target: nil, action: nil)
    let inputsNote = NSTextField(wrappingLabelWithString: "")
    let inputsAccess = NSButton(title: "Open System Settings…", target: nil, action: nil)
    let sizeField = NSTextField(string: "")
    let durationField = NSTextField(string: "")
    let spaceNote = NSTextField(wrappingLabelWithString: "")
    let estimate = NSTextField(labelWithString: "")
    let estimateHelp = NSButton()
    let estimateRate = NSTextField(wrappingLabelWithString: "")
    let info = NSTextField(wrappingLabelWithString: "")
    let cancel = NSButton(title: "Cancel", target: nil, action: nil)
    let record = NSButton(title: "Start Recording", target: nil, action: nil)
    let grid = NSGridView()
    let form = FlippedView()
    let scroll = NSScrollView()
    let footer = NSStackView()
    lazy var scrollHeight = scroll.heightAnchor.constraint(equalToConstant: 400)
    var overlay: NSWindow?
    var popover: NSPopover?
    var rect: [Int]?
    var windows: [SCWindow] = []
    var displays: [SCDisplay] = []
    var loading = false
    var problem: String?
    var picked: (id: CGWindowID, pid: pid_t)?
    var lastDisplay: CGDirectDisplayID?
    var previousSource: [String: Any]?
    var pickPanels: [NSPanel] = []
    var pickTimer: Timer?
    var pressed: CGWindowID?
    var icons: [pid_t: NSImage] = [:]
    var minutes = [0.5, 1, 2, 3, 5, 10.0]
    var intervals = [0.25, 0.5, 1, 2, 5, 10.0]
    let savedBytes: Int64?
    let savedSeconds: Double?
    var savedSizeText = ""
    var savedDurationText = ""
    let entry = Picker.formatter(digits: 3)
    let brief = Picker.formatter(digits: 1)
    let settings: [String: Any]

    static let estimateExplanation = "Estimates assume continuous motion and all video saved. The timer updates from actual disk use during recording."

    init(_ settings: [String: Any]) {
        self.settings = settings
        previousSource = settings["picker_source"] as? [String: Any]
        savedBytes = (settings["max_bytes"] as? Int64).flatMap { $0 > 0 ? $0 : nil }
        savedSeconds = (settings["max_seconds"] as? Double).flatMap { $0 > 0 && $0.isFinite ? $0 : nil }
    }

    static func formatter(digits: Int) -> NumberFormatter {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.usesGroupingSeparator = false
        f.minimumFractionDigits = 0
        f.maximumFractionDigits = digits
        return f
    }

    func text(_ value: Double, _ formatter: NumberFormatter) -> String {
        formatter.string(from: NSNumber(value: value)) ?? String(value)
    }

    func number(_ raw: String) -> Double? {
        let t = raw.trimmingCharacters(in: .whitespaces)
        guard let value = Double(t.replacingOccurrences(of: ",", with: ".")),
              value.isFinite else { return nil }
        return value
    }

    func gibText(_ bytes: Int64) -> String { "\(text(Double(bytes) / gib, brief)) GiB" }

    // MARK: Build

    func build() {
        window.title = "Human Playtest"
        window.isReleasedWhenClosed = false
        window.delegate = self

        kind.selectedSegment = ["window": 0, "display": 1, "area": 2][previousSource?["kind"] as? String ?? ""] ?? 0
        kind.segmentDistribution = .fillEqually
        kind.target = self
        kind.action = #selector(populate)

        windowIcon.imageScaling = .scaleProportionallyUpOrDown
        windowApp.font = .systemFont(ofSize: NSFont.systemFontSize, weight: .medium)
        windowTitle.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        windowTitle.textColor = .secondaryLabelColor
        for field in [windowApp, windowTitle] {
            field.lineBreakMode = .byTruncatingTail
            field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        }
        choose.target = self
        choose.action = #selector(chooseWindow)
        choose.setContentHuggingPriority(.required, for: .horizontal)
        choose.setContentCompressionResistancePriority(.required, for: .horizontal)

        source.target = self
        source.action = #selector(resetArea)
        source.lineBreakMode = .byTruncatingMiddle
        source.setContentHuggingPriority(.defaultLow, for: .horizontal)
        source.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        refresh.image = NSImage(systemSymbolName: "arrow.clockwise", accessibilityDescription: "Refresh displays")
        refresh.isBordered = false
        refresh.contentTintColor = .secondaryLabelColor
        refresh.toolTip = "Refresh displays"
        refresh.target = self
        refresh.action = #selector(reload)
        drawArea.target = self
        drawArea.action = #selector(crop)
        areaLabel.font = .monospacedDigitSystemFont(ofSize: NSFont.smallSystemFontSize, weight: .regular)
        areaLabel.textColor = .secondaryLabelColor

        let savedMode = settings["mode"] as? String ?? "video"
        video.segmentDistribution = .fillEqually
        video.selectedSegment = ["video": 0, "rolling": 1, "screenshots": 2][savedMode] ?? 0
        video.setToolTip("Records video for the whole session.", forSegment: 0)
        video.setToolTip("Keeps video only around moments of speech.", forSegment: 1)
        video.setToolTip("No video. Screenshots and audio still work.", forSegment: 2)

        let savedLookback = settings["lookback_minutes"] as? Double ?? 2
        if !minutes.contains(savedLookback) { minutes.append(savedLookback); minutes.sort() }
        for n in minutes {
            lookback.addItem(withTitle: n < 1 ? "\(Int((n * 60).rounded())) s"
                : n.rounded() == n ? "\(Int(n)) min" : String(format: "%g min", n))
        }
        lookback.selectItem(at: minutes.firstIndex(of: savedLookback)!)
        rollingNote.stringValue = "Saves video through 5 s after speech. Keeps all audio and any screenshots."

        shots.state = (settings["screenshots"] as? Bool ?? false) || savedMode == "screenshots" ? .on : .off
        shots.setAccessibilityLabel("Take screenshots every")
        let interval = settings["interval"] as? Double ?? 1
        if !intervals.contains(interval) { intervals.append(interval); intervals.sort() }
        for seconds in intervals { rate.addItem(withTitle: String(format: "%g s", seconds)) }
        rate.selectItem(at: intervals.firstIndex(of: interval)!)
        rate.setAccessibilityLabel("Screenshot interval")
        rate.toolTip = "Shorter intervals use more space."

        mic.state = settings["audio"] as? String == "microphone" ? .on : .off
        inputs.state = (settings["inputs"] as? Bool ?? true) ? .on : .off
        inputs.toolTip = "Pointer, clicks, scroll and gamepad. Window capture adds WASD and navigation keys."
        inputs.target = self
        inputs.action = #selector(toggleInputs)
        inputsAccess.controlSize = .small
        inputsAccess.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        inputsAccess.target = self
        inputsAccess.action = #selector(openInputSettings)

        if let savedBytes { savedSizeText = text(Double(savedBytes) / gib, entry) }
        if let savedSeconds { savedDurationText = text(savedSeconds / 60, entry) }
        for (field, value, name) in [(sizeField, savedSizeText, "Size limit in GiB"),
                                     (durationField, savedDurationText, "Time limit in minutes")] {
            field.stringValue = value
            field.placeholderString = "No limit"
            field.alignment = .right
            field.isBezeled = true
            field.bezelStyle = .roundedBezel
            field.font = .monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)
            field.delegate = self
            field.setAccessibilityLabel(name)
            field.widthAnchor.constraint(equalToConstant: 96).isActive = true
        }

        estimate.font = .monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .semibold)
        estimateHelp.image = NSImage(systemSymbolName: "info.circle", accessibilityDescription: "About this estimate")
        estimateHelp.isBordered = false
        estimateHelp.contentTintColor = .secondaryLabelColor
        estimateHelp.toolTip = Picker.estimateExplanation
        estimateHelp.target = self
        estimateHelp.action = #selector(explainEstimate(_:))

        for control in [video, shots, rate, mic, lookback] as [NSControl] {
            control.target = self
            control.action = #selector(update)
        }
        for caption in [scope, rollingNote, inputsNote, spaceNote, estimateRate] {
            caption.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
            caption.textColor = .secondaryLabelColor
            caption.isSelectable = false
            caption.preferredMaxLayoutWidth = column
        }

        // Form
        func label(_ title: String) -> NSTextField { NSTextField(labelWithString: title) }
        func line(_ views: NSView..., alignment: NSLayoutConstraint.Attribute = .firstBaseline) -> NSStackView {
            let stack = NSStackView(views: views)
            stack.spacing = 8
            stack.alignment = alignment
            return stack
        }
        let names = NSStackView(views: [windowApp, windowTitle])
        names.orientation = .vertical
        names.alignment = .leading
        names.spacing = 1
        let windowLine = line(windowIcon, names, choose, alignment: .centerY)
        windowLine.distribution = .fill
        names.setHuggingPriority(NSLayoutConstraint.Priority(1), for: .horizontal)
        NSLayoutConstraint.activate([
            windowIcon.widthAnchor.constraint(equalToConstant: 28),
            windowIcon.heightAnchor.constraint(equalToConstant: 28),
            windowApp.widthAnchor.constraint(lessThanOrEqualTo: names.widthAnchor),
            windowTitle.widthAnchor.constraint(lessThanOrEqualTo: names.widthAnchor),
        ])
        let sourceLine = line(source, refresh, alignment: .centerY)
        source.widthAnchor.constraint(equalToConstant: column - 32).isActive = true
        for view in [kind, video, sourceLine, windowLine] as [NSView] {
            view.widthAnchor.constraint(equalToConstant: column).isActive = true
        }
        let e = NSGridCell.emptyContentView
        let rows: [[NSView]] = [
            [label("Source"), kind],
            [e, windowLine],
            [e, sourceLine],
            [e, line(drawArea, areaLabel)],
            [e, scope],
            [label("Video"), video],
            [e, line(label("Keep"), lookback, label("before speech"))],
            [e, rollingNote],
            [label("Screenshots"), line(shots, rate)],
            [label("Also record"), line(mic, inputs)],
            [e, inputsNote],
            [e, inputsAccess],
            [label("Size limit"), line(sizeField, label("GiB"))],
            [label("Time limit"), line(durationField, label("min"))],
            [e, spaceNote],
            [label("Estimate"), line(estimate, estimateHelp, alignment: .centerY)],
            [e, estimateRate],
        ]
        for row in rows { grid.addRow(with: row) }
        grid.rowSpacing = 8
        grid.columnSpacing = 12
        grid.yPlacement = .center
        grid.column(at: 0).xPlacement = .trailing
        grid.column(at: 0).width = 88
        grid.column(at: 1).width = column
        for index in [5, 12, 15] { grid.row(at: index).topPadding = 16 }

        grid.translatesAutoresizingMaskIntoConstraints = false
        form.translatesAutoresizingMaskIntoConstraints = false
        form.addSubview(grid)
        scroll.drawsBackground = false
        scroll.borderType = .noBorder
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.documentView = form

        // Footer
        info.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        info.isSelectable = false
        info.preferredMaxLayoutWidth = 220
        info.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        info.setContentHuggingPriority(.defaultLow, for: .horizontal)
        cancel.target = self
        cancel.action = #selector(cancelPicker)
        cancel.keyEquivalent = "\u{1b}"
        record.target = self
        record.action = #selector(confirm)
        record.keyEquivalent = "\r"
        footer.orientation = .horizontal
        footer.setViews([info], in: .leading)
        footer.setViews([cancel, record], in: .trailing)
        footer.alignment = .centerY
        footer.spacing = 12
        footer.edgeInsets = NSEdgeInsets(top: 14, left: 24, bottom: 16, right: 24)
        let separator = NSBox()
        separator.boxType = .separator

        let content = window.contentView!
        for view in [scroll, separator, footer] as [NSView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(view)
        }
        scrollHeight.priority = NSLayoutConstraint.Priority(999)
        NSLayoutConstraint.activate([
            grid.topAnchor.constraint(equalTo: form.topAnchor, constant: 22),
            grid.leadingAnchor.constraint(equalTo: form.leadingAnchor, constant: 24),
            grid.trailingAnchor.constraint(lessThanOrEqualTo: form.trailingAnchor, constant: -24),
            grid.bottomAnchor.constraint(equalTo: form.bottomAnchor, constant: -20),
            form.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
            form.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
            form.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor),
            scroll.topAnchor.constraint(equalTo: content.topAnchor),
            scroll.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            scrollHeight,
            separator.topAnchor.constraint(equalTo: scroll.bottomAnchor),
            separator.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            separator.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            separator.heightAnchor.constraint(equalToConstant: 1),
            footer.topAnchor.constraint(equalTo: separator.bottomAnchor),
            footer.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            footer.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            footer.bottomAnchor.constraint(equalTo: content.bottomAnchor),
        ])
        window.initialFirstResponder = kind
        populate()
    }

    func show() {
        build()
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        reload()
    }

    // MARK: Sources

    func appName(_ w: SCWindow) -> String { w.owningApplication?.applicationName ?? "Unknown App" }

    func title(_ w: SCWindow) -> String { (w.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }

    @objc func reload() { load(thenPick: false) }

    @objc func chooseWindow() { load(thenPick: true) }

    func load(thenPick: Bool) {
        guard !loading, pickPanels.isEmpty else { return }
        loading = true
        populate()
        Task {
            do {
                guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
                    throw CaptureError.message("Allow Screen Recording in System Settings, then reopen Human Playtest.")
                }
                let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
                windows = content.windows.filter {
                    $0.windowLayer == 0 && $0.owningApplication != nil &&
                    $0.owningApplication?.processID != getpid() && $0.frame.width > 1 && $0.frame.height > 1
                }
                displays = content.displays
                problem = nil
            } catch CaptureError.message(let text) {
                problem = text
            } catch {
                problem = error.localizedDescription
            }
            loading = false
            if problem == nil && pickedIndex == nil { picked = nil }
            if problem == nil, let previousSource {
                self.previousSource = nil
                restoreSource(previousSource)
            } else {
                populate()
            }
            if thenPick && problem == nil && kind.selectedSegment == 0 { beginPick() }
        }
    }

    // MARK: Window choice

    // A window ID can be reused. Only offer the same running application's
    // visible window. Never guess by title or switch a missing area to full screen.
    func windowIdentity(_ w: SCWindow) -> String? {
        guard let pid = w.owningApplication?.processID,
              let date = NSRunningApplication(processIdentifier: pid)?.launchDate else { return nil }
        return "\(pid):\(date.timeIntervalSince1970):\(w.windowID)"
    }

    func displayIdentity(_ d: SCDisplay) -> String? {
        guard let uuid = CGDisplayCreateUUIDFromDisplayID(d.displayID)?.takeRetainedValue() else { return nil }
        return "\(CFUUIDCreateString(nil, uuid) as String):\(d.width)x\(d.height)"
    }

    func sourcePreference(_ i: Int) -> [String: Any] {
        if kind.selectedSegment == 0 {
            return ["kind": "window", "id": windows[i].windowID, "identity": windowIdentity(windows[i]) ?? ""]
        }
        var saved: [String: Any] = ["kind": kind.selectedSegment == 2 ? "area" : "display",
                                    "identity": displayIdentity(displays[i]) ?? ""]
        if kind.selectedSegment == 2 { saved["rect"] = rect }
        return saved
    }

    func restoreSource(_ saved: [String: Any]) {
        defer { update() }
        populate()
        guard saved["kind"] as? String == ["window", "display", "area"][kind.selectedSegment],
              let identity = saved["identity"] as? String, !identity.isEmpty else { return }
        if kind.selectedSegment == 0 {
            if let id = saved["id"] as? CGWindowID,
               let w = windows.first(where: { $0.windowID == id && $0.isOnScreen }),
               windowIdentity(w) == identity, let pid = w.owningApplication?.processID {
                picked = (id, pid)
            }
        } else if let i = displays.firstIndex(where: { displayIdentity($0) == identity }) {
            // The separator also has tag 0, the first display's index.
            source.select(source.itemArray.first { !$0.isSeparatorItem && $0.tag == i })
            if kind.selectedSegment == 2, let r = saved["rect"] as? [Int], r.count == 4,
               r[0] >= 0, r[1] >= 0, r[2] >= 2, r[3] >= 2,
               r[0] <= displays[i].width - r[2], r[1] <= displays[i].height - r[3] {
                rect = r
            }
        }
    }

    // Cocoa and Quartz share X. Y flips around the primary display, in both directions.
    func flip(_ r: CGRect) -> CGRect {
        CGRect(x: r.minX, y: (NSScreen.screens.first?.frame.maxY ?? 0) - r.maxY, width: r.width, height: r.height)
    }

    // The frontmost window at the pointer, or nothing. Never looks behind a window it cannot offer.
    func windowUnderPointer() -> PickTarget? {
        windowAt(flip(CGRect(origin: NSEvent.mouseLocation, size: .zero)).origin)
    }

    func windowAt(_ point: CGPoint, in list: [WindowSurface] = WindowSurface.onScreen()) -> PickTarget? {
        var covers: [CGRect] = []
        for surface in list where surface.pid != getpid() {
            let frame = surface.bounds
            guard frame.contains(point) else { covers.append(frame); continue }
            let match = surface.layer == 0
                ? windows.first { $0.windowID == surface.id && $0.owningApplication?.processID == surface.pid } : nil
            return PickTarget(window: match, frame: frame, covers: covers.filter { $0.intersects(frame) })
        }
        return nil
    }

    func beginPick() {
        popover?.close()
        for display in NSScreen.screens {
            let panel = PickPanel(contentRect: display.frame, styleMask: [.borderless, .nonactivatingPanel],
                                  backing: .buffered, defer: false)
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.hasShadow = false
            panel.level = .screenSaver
            panel.hidesOnDeactivate = false
            panel.isReleasedWhenClosed = false
            panel.ignoresMouseEvents = false
            panel.sharingType = .none
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            panel.setFrame(display.frame, display: false)
            let view = PickView(frame: NSRect(origin: .zero, size: display.frame.size))
            view.onPress = { [weak self] in
                guard let self else { return }
                self.trackPointer()
                self.pressed = self.windowUnderPointer()?.window?.windowID
            }
            view.onRelease = { [weak self] in self?.releasePick() }
            view.onCancel = { [weak self] in self?.endPick(nil) }
            panel.contentView = view
            panel.makeFirstResponder(view)
            pickPanels.append(panel)
        }
        guard !pickPanels.isEmpty else { return }
        window.orderOut(nil)
        trackPointer()
        for panel in pickPanels { panel.orderFrontRegardless() }
        pickPanels[0].makeKey()
        NSCursor.pointingHand.set()
        NotificationCenter.default.addObserver(self, selector: #selector(screensChanged),
            name: NSApplication.didChangeScreenParametersNotification, object: nil)
        // Polling also follows windows that move and Spaces that change under a still pointer.
        let timer = Timer(timeInterval: 1.0 / 30, target: self, selector: #selector(trackPointer), userInfo: nil, repeats: true)
        RunLoop.main.add(timer, forMode: .common)
        pickTimer = timer
    }

    @objc func trackPointer() {
        guard !pickPanels.isEmpty else { return }
        if pickPanels[0].isVisible && !pickPanels.contains(where: { $0.isKeyWindow }) { pickPanels[0].makeKey() }
        let target = windowUnderPointer()
        let pointer = NSEvent.mouseLocation
        var label = "This window can't be recorded"
        if let w = target?.window {
            var name = title(w)
            if name.count > 60 { name = String(name.prefix(59)) + "…" }
            label = name.isEmpty ? appName(w) : "\(appName(w))  ·  \(name)"
        }
        for panel in pickPanels {
            guard let view = panel.contentView as? PickView else { continue }
            let origin = panel.frame.origin
            let local = { (r: CGRect) in self.flip(r).offsetBy(dx: -origin.x, dy: -origin.y) }
            view.look = PickView.Look(frame: target.map { local($0.frame) },
                                      covers: target?.covers.map(local) ?? [],
                                      label: label, selectable: target?.window != nil,
                                      hint: NSMouseInRect(pointer, panel.frame, false))
        }
    }

    func releasePick() {
        defer { pressed = nil }
        guard let pressed, let w = windowUnderPointer()?.window, w.windowID == pressed else { return }
        endPick(w)
    }

    @objc func screensChanged() { endPick(nil) }

    func endPick(_ choice: SCWindow?) {
        guard !pickPanels.isEmpty else { return }
        pickTimer?.invalidate()
        pickTimer = nil
        NotificationCenter.default.removeObserver(self, name: NSApplication.didChangeScreenParametersNotification, object: nil)
        if let choice, let pid = choice.owningApplication?.processID { picked = (choice.windowID, pid) }
        let panels = pickPanels
        pickPanels = []
        for panel in panels { panel.orderOut(nil) }
        NSCursor.arrow.set()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        update()
    }

    func showWindowChoice() {
        choose.isEnabled = !loading
        guard let i = pickedIndex else {
            windowIcon.image = NSImage(systemSymbolName: "macwindow", accessibilityDescription: nil)
            windowIcon.contentTintColor = .tertiaryLabelColor
            windowApp.stringValue = "No window chosen"
            windowApp.textColor = .secondaryLabelColor
            windowTitle.stringValue = "Click a visible window."
            windowApp.toolTip = nil
            windowTitle.toolTip = nil
            choose.title = "Choose Window…"
            return
        }
        let w = windows[i]
        let name = title(w)
        windowIcon.image = icon(w.owningApplication)
        windowApp.stringValue = appName(w)
        windowApp.textColor = .labelColor
        windowTitle.stringValue = name.isEmpty ? "\(Int(w.frame.width)) × \(Int(w.frame.height))" : name
        windowApp.toolTip = appName(w)
        windowTitle.toolTip = name.isEmpty ? nil : name
        choose.title = "Change…"
    }

    func icon(_ app: SCRunningApplication?) -> NSImage? {
        guard let pid = app?.processID else { return nil }
        if let cached = icons[pid] { return cached }
        guard let image = NSRunningApplication(processIdentifier: pid)?.icon?.copy() as? NSImage else { return nil }
        image.size = NSSize(width: 28, height: 28)
        icons[pid] = image
        return image
    }

    var pickedIndex: Int? {
        guard let picked else { return nil }
        return windows.firstIndex { $0.windowID == picked.id && $0.owningApplication?.processID == picked.pid }
    }

    var sourceIndex: Int? {
        if kind.selectedSegment == 0 { return pickedIndex }
        guard let item = source.selectedItem, !item.isSeparatorItem, displays.indices.contains(item.tag) else { return nil }
        return item.tag
    }

    @objc func populate() {
        let previous = lastDisplay
        let menu = source.menu ?? NSMenu()
        source.removeAllItems()
        let placeholder = NSMenuItem(title: !displays.isEmpty ? "Choose a Display…"
            : loading ? "Loading…" : "No Displays Found", action: nil, keyEquivalent: "")
        placeholder.tag = -1
        menu.addItem(placeholder)
        if !displays.isEmpty { menu.addItem(.separator()) }
        var match: NSMenuItem?
        for (i, d) in displays.enumerated() {
            let item = NSMenuItem(title: screen(d)?.localizedName ?? "Display \(i + 1)", action: nil, keyEquivalent: "")
            item.tag = i
            item.image = NSImage(systemSymbolName: CGDisplayIsBuiltin(d.displayID) != 0 ? "laptopcomputer" : "display",
                                 accessibilityDescription: nil)
            item.subtitle = "\(d.width) × \(d.height)" + (CGDisplayIsMain(d.displayID) != 0 ? "  ·  Main" : "")
            menu.addItem(item)
            if d.displayID == previous { match = item }
        }
        if source.menu !== menu { source.menu = menu }
        source.select(match ?? placeholder)
        resetArea()
    }

    func screen(_ display: SCDisplay) -> NSScreen? {
        NSScreen.screens.first { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? UInt32) == display.displayID }
    }

    @objc func resetArea() { rect = nil; update() }

    // MARK: State

    var sizeLimit: (valid: Bool, bytes: Int64?) {
        let raw = sizeField.stringValue.trimmingCharacters(in: .whitespaces)
        if raw.isEmpty { return (true, nil) }
        if raw == savedSizeText, let savedBytes { return (true, savedBytes) }
        guard let value = number(raw), value > 0,
              let bytes = Int64(exactly: (value * gib).rounded()), bytes > 0 else { return (false, nil) }
        return (true, bytes)
    }

    var durationLimit: (valid: Bool, seconds: Double?) {
        let raw = durationField.stringValue.trimmingCharacters(in: .whitespaces)
        if raw.isEmpty { return (true, nil) }
        if raw == savedDurationText, let savedSeconds { return (true, savedSeconds) }
        guard let value = number(raw), value > 0, (value * 60).isFinite else { return (false, nil) }
        return (true, value * 60)
    }

    func pixelSize() -> (width: Double, height: Double)? {
        guard let i = sourceIndex else { return nil }
        if kind.selectedSegment == 0 {
            let filter = SCContentFilter(desktopIndependentWindow: windows[i])
            let scale = Double(filter.pointPixelScale)
            return (Double(filter.contentRect.width) * scale, Double(filter.contentRect.height) * scale)
        }
        let filter = SCContentFilter(display: displays[i], excludingWindows: [])
        let scale = Double(filter.pointPixelScale)
        if kind.selectedSegment == 2 {
            guard let rect else { return nil }
            return (Double(rect[2]) * scale, Double(rect[3]) * scale)
        }
        return (Double(filter.contentRect.width) * scale, Double(filter.contentRect.height) * scale)
    }

    func setStatus(_ text: String, problem isProblem: Bool) {
        info.stringValue = text
        info.textColor = isProblem ? .systemRed : .secondaryLabelColor
    }

    func controlTextDidChange(_ obj: Notification) { update() }

    @objc func update() {
        let isWindow = kind.selectedSegment == 0
        let isArea = kind.selectedSegment == 2
        let index = sourceIndex
        if !isWindow && !loading { lastDisplay = index.map { displays[$0].displayID } }
        let rolling = video.selectedSegment == 1
        let videoOn = video.selectedSegment != 2
        let shotsOn = shots.state == .on
        let micOn = mic.state == .on

        showWindowChoice()
        grid.row(at: Row.window).isHidden = !isWindow
        grid.row(at: Row.display).isHidden = isWindow
        grid.row(at: Row.area).isHidden = !isArea
        refresh.isEnabled = !loading
        drawArea.isEnabled = index != nil
        drawArea.title = rect == nil ? "Select Area…" : "Redraw Area…"
        areaLabel.stringValue = rect.map { "\($0[2]) × \($0[3]) at \($0[0]), \($0[1])" } ?? ""
        if isWindow {
            scope.stringValue = index == nil ? "Records only the window you choose." : "Records only this window."
        } else {
            scope.stringValue = isArea ? "Records everything visible inside the area you draw."
                : "Records everything visible on \(index == nil ? "the display you choose" : "this display")."
        }
        grid.row(at: Row.lookback).isHidden = !rolling
        grid.row(at: Row.rollingNote).isHidden = !rolling
        rate.isEnabled = shotsOn

        let inputsOn = inputs.state == .on
        let inputsBlocked = inputsOn && isWindow && !CGPreflightListenEventAccess()
        inputsNote.stringValue = inputsBlocked
            ? "Input Monitoring is off, so inputs may be missing. Allow it in System Settings, or turn off Inputs."
            : isWindow ? "Pointer, clicks, scroll, gamepad, WASD, navigation keys and modifiers."
            : "Pointer, clicks, scroll and gamepad. No keys unless you record a window."
        inputsNote.textColor = inputsBlocked ? .systemOrange : .secondaryLabelColor
        grid.row(at: Row.inputsNote).isHidden = !inputsOn
        grid.row(at: Row.inputsAccess).isHidden = !inputsBlocked

        let size = sizeLimit
        let duration = durationLimit
        sizeField.textColor = size.valid ? .labelColor : .systemRed
        durationField.textColor = duration.valid ? .labelColor : .systemRed

        let free = try? freeSpace(URL(fileURLWithPath: settings["output_root"] as! String))
        let rule = "Stops and saves at the first limit or \(gibText(diskReserve)) free."
        spaceNote.stringValue = free.map { "\(gibText($0)) available. \(rule)" }
            ?? "Free space is unknown. \(rule)"

        var blocker: String?
        var guidance: String?
        if let problem { blocker = problem }
        else if free == nil { blocker = "Cannot check free space at the recording destination." }
        else if free! <= diskReserve { blocker = "Less than \(gibText(diskReserve)) free. Free up space to record." }
        else if !size.valid { blocker = "Enter a size above 0 GiB, or leave it empty." }
        else if !duration.valid { blocker = "Enter minutes above 0, or leave it empty." }
        else if !videoOn && !shotsOn { blocker = "Turn on video or screenshots to record." }
        else if rolling && !micOn { blocker = "Around Speech needs the microphone." }
        else if loading { guidance = "Loading sources…" }
        else if index == nil { guidance = "" }
        else if isArea && rect == nil { guidance = "Select an area to record." }
        record.isEnabled = blocker == nil && guidance == nil
        if let blocker { setStatus(blocker, problem: true) }
        else if settings["picker_warning"] as? Bool == true { setStatus("Couldn't load saved settings. Check your choices.", problem: true) }
        else { setStatus(guidance ?? "", problem: false) }

        var plan: (duration: String, rate: String)?
        if let pixels = pixelSize(), let free, size.valid, duration.valid, videoOn || shotsOn {
            plan = planCapture(width: pixels.width, height: pixels.height, video: videoOn,
                               interval: shotsOn ? intervals[rate.indexOfSelectedItem] : nil, microphone: micOn,
                               free: free, maxBytes: size.bytes, maxSeconds: duration.seconds)
        }
        if let plan {
            estimate.stringValue = plan.duration
            estimate.textColor = .labelColor
            estimateRate.stringValue = rolling ? "\(plan.rate). Less when silent." : plan.rate
        } else {
            estimate.stringValue = index == nil ? "Select a source"
                : isArea && rect == nil ? "Select an area"
                : !(videoOn || shotsOn) ? "Nothing to record"
                : !(size.valid && duration.valid) ? "Check the limits" : "Unavailable"
            estimate.textColor = .secondaryLabelColor
            estimateRate.stringValue = ""
        }
        grid.row(at: Row.estimateRate).isHidden = plan == nil
        fit()
    }

    // Restoring Inputs never prompts for access. Use an explicit control action.
    @objc func toggleInputs() {
        if kind.selectedSegment == 0 && inputs.state == .on && !CGPreflightListenEventAccess() { _ = CGRequestListenEventAccess() }
        update()
    }

    @objc func openInputSettings() {
        if !CGPreflightListenEventAccess() && CGRequestListenEventAccess() { update(); return }
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent") {
            NSWorkspace.shared.open(url)
        }
    }

    // Picks up access granted in System Settings.
    func windowDidBecomeKey(_ notification: Notification) { if inputs.state == .on { update() } }

    func fit() {
        let formHeight = ceil(form.fittingSize.height)
        let footerHeight = ceil(footer.fittingSize.height) + 1
        let chrome = window.frame.height - window.contentRect(forFrameRect: window.frame).height
        let visible = (window.screen ?? NSScreen.main)?.visibleFrame
        let room = (visible?.height ?? 800) - chrome - footerHeight - 16
        let height = max(160, min(formHeight, room))
        if scrollHeight.constant != height { scrollHeight.constant = height }
        let size = NSSize(width: width, height: height + footerHeight)
        guard window.contentRect(forFrameRect: window.frame).size != size else { return }
        let top = window.frame.maxY
        window.setContentSize(size)
        var frame = window.frame
        frame.origin.y = top - frame.height
        if let visible, frame.minY < visible.minY { frame.origin.y = visible.minY }
        window.setFrame(frame, display: true)
    }

    @objc func explainEstimate(_ sender: NSButton) {
        if let popover, popover.isShown { popover.close(); return }
        let text = NSTextField(wrappingLabelWithString: Picker.estimateExplanation)
        text.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        text.isSelectable = false
        text.preferredMaxLayoutWidth = 260
        text.translatesAutoresizingMaskIntoConstraints = false
        let host = NSView()
        host.addSubview(text)
        NSLayoutConstraint.activate([
            text.topAnchor.constraint(equalTo: host.topAnchor, constant: 12),
            text.bottomAnchor.constraint(equalTo: host.bottomAnchor, constant: -12),
            text.leadingAnchor.constraint(equalTo: host.leadingAnchor, constant: 14),
            text.trailingAnchor.constraint(equalTo: host.trailingAnchor, constant: -14),
        ])
        let controller = NSViewController()
        controller.view = host
        let pop = NSPopover()
        pop.behavior = .transient
        pop.contentViewController = controller
        pop.contentSize = host.fittingSize
        pop.show(relativeTo: sender.bounds, of: sender, preferredEdge: .maxX)
        popover = pop
    }

    // MARK: Area

    @objc func crop() {
        guard let i = sourceIndex, kind.selectedSegment != 0, let display = screen(displays[i]) else { reload(); return }
        let panel = SelectionWindow(contentRect: display.frame, styleMask: .borderless, backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.level = .screenSaver
        panel.setFrame(display.frame, display: false)
        guard panel.frame == display.frame else {
            setStatus("Screen geometry changed. Refresh sources.", problem: true)
            return
        }
        panel.isReleasedWhenClosed = false
        let view = CropView(frame: panel.contentView!.bounds)
        view.done = { [weak self] region in
            guard let self else { return }
            self.overlay?.close()
            self.overlay = nil
            if let r = region { self.rect = [Int(r.minX), Int(r.minY), Int(r.width), Int(r.height)] }
            self.window.makeKeyAndOrderFront(nil)
            self.update()
        }
        panel.contentView = view
        overlay = panel
        window.orderOut(nil)
        panel.makeKeyAndOrderFront(nil)
        panel.makeFirstResponder(view)
    }

    // MARK: Output

    func emit(_ data: [String: Any]) -> Never {
        do { FileHandle.standardOutput.write(try jsonData(data)); exit(0) }
        catch { fputs("\(error)\n", stderr); exit(1) }
    }
    func windowWillClose(_ notification: Notification) { cancelPicker() }
    @objc func cancelPicker() { emit(["cancelled": true]) }

    @objc func confirm() {
        guard record.isEnabled, let i = sourceIndex else { return }
        if mic.state == .on && AVCaptureDevice.authorizationStatus(for: .audio) != .authorized {
            if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
                record.isEnabled = false
                Task {
                    let allowed = await AVCaptureDevice.requestAccess(for: .audio)
                    update()
                    setStatus(allowed ? "Microphone access granted. Press Start Recording when ready."
                                      : "Microphone access denied. Turn off Microphone or allow it in System Settings.",
                              problem: !allowed)
                }
            } else {
                setStatus("Allow microphone access in System Settings, or turn off Microphone.", problem: true)
            }
            return
        }
        var target: [String: Any]
        let expected: [String: Any]
        if kind.selectedSegment == 0 {
            let w = windows[i]
            target = ["type": "window", "id": w.windowID]
            expected = ["pid": w.owningApplication!.processID]
        } else {
            let d = displays[i]
            target = ["type": "display", "id": d.displayID]
            expected = ["width": d.width, "height": d.height]
            if kind.selectedSegment == 2 {
                guard let rect else { return }
                target["rect"] = rect
            }
        }
        let size = sizeLimit
        let duration = durationLimit
        guard size.valid, duration.valid else { return }
        window.orderOut(nil)
        emit(["target": target, "expected": expected, "picker_source": sourcePreference(i),
              "mode": ["video", "rolling", "screenshots"][video.selectedSegment],
              "screenshots": shots.state == .on,
              "interval": intervals[rate.indexOfSelectedItem],
              "lookback_minutes": minutes[lookback.indexOfSelectedItem],
              "audio": mic.state == .on ? "microphone" : "none",
              "inputs": inputs.state == .on,
              "max_bytes": size.bytes.map { $0 as Any } ?? NSNull(),
              "max_seconds": duration.seconds.map { $0 as Any } ?? NSNull()])
    }
}
