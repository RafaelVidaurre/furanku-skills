import AppKit
import Carbon.HIToolbox
import GameController

// Coordinates refer to the selected content, in points from the top left.
// Never persist global coordinates, keyboard text, arbitrary key codes or device IDs.
struct InputScope {
    let area: CGRect
    let window: CGWindowID?
    let owner: pid_t?

    func point(_ position: CGPoint, hit: CGWindowID?) -> [String: Any]? {
        guard !area.isEmpty, area.contains(position), window == nil || window == hit else { return nil }
        let x = position.x - area.minX, y = position.y - area.minY
        return ["x": Double(x), "y": Double(y), "u": Double(x / area.width), "v": Double(y / area.height)]
    }

    func key(_ code: Int64, focused: CGWindowID?, active: pid_t?, secure: Bool) -> String? {
        guard !secure, window != nil, window == focused, owner != nil, owner == active else { return nil }
        // Physical game controls and navigation only. No translation to characters.
        return Self.controls[code]
    }

    static let controls: [Int64: String] = [
        0:"A", 1:"S", 2:"D", 13:"W", 36:"Return", 48:"Tab", 49:"Space", 53:"Escape",
        55:"Command", 54:"Right Command", 56:"Shift", 60:"Right Shift", 58:"Option",
        61:"Right Option", 59:"Control", 62:"Right Control", 115:"Home", 116:"Page Up",
        119:"End", 121:"Page Down", 123:"Left", 124:"Right", 125:"Down", 126:"Up"
    ]
}

// Main run loop only. Drop input on loss of focus or geometry instead of
// substituting a different window. The independent capture queue owns the file.
final class InputMonitor {
    let options: Options
    let emit: (Double, [String: Any]) -> Void
    let warn: (String) -> Void
    var pointer: Any?
    var windowTap: CFMachPort?
    var timer: Timer?
    var sampled = -Double.infinity
    var moved = -Double.infinity
    var scope: InputScope?
    var windows: [(id: CGWindowID, pid: pid_t, bounds: CGRect)] = []
    var pads: [String: Int] = [:]
    var active = true

    init(_ options: Options, emit: @escaping (Double, [String: Any]) -> Void,
         warn: @escaping (String) -> Void) {
        self.options = options
        self.emit = emit
        self.warn = warn
    }

    func refresh(_ now: Double, force: Bool = false) {
        if !force && now - sampled < 0.08 { return }
        sampled = now
        let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        let displays = NSScreen.screens.compactMap { screen -> CGRect? in
            guard let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? UInt32 else { return nil }
            return CGDisplayBounds(id)
        }
        windows = rows.compactMap { row in
            guard let id = row[kCGWindowNumber as String] as? UInt32,
                  let pid = row[kCGWindowOwnerPID as String] as? Int32,
                  let bounds = row[kCGWindowBounds as String] as? [String: Any],
                  let frame = CGRect(dictionaryRepresentation: bounds as CFDictionary),
                  (row[kCGWindowAlpha as String] as? Double ?? 1) > 0 else { return nil }
            let layer = row[kCGWindowLayer as String] as? Int ?? 0
            if layer < 0 || (layer > 0 && displays.contains(where: { frame.contains($0) })) { return nil }
            return (id, pid, frame)
        }
        if options.type == "window" {
            scope = windows.first { $0.id == options.id && $0.pid == options.owner }.map {
                InputScope(area: $0.bounds, window: $0.id, owner: $0.pid)
            }
        } else {
            let frame = CGDisplayBounds(options.id)
            let area = options.rect.map { $0.offsetBy(dx: frame.minX, dy: frame.minY) } ?? frame
            scope = InputScope(area: area, window: nil, owner: nil)
        }
    }

    func mouse(_ event: NSEvent) {
        guard active, let position = event.cgEvent?.location else { return }
        let now = hostTime()
        let motion: Bool
        var type: String
        switch event.type {
        case .mouseMoved: type = "move"; motion = true
        case .leftMouseDragged, .rightMouseDragged, .otherMouseDragged: type = "drag"; motion = true
        case .leftMouseDown, .rightMouseDown, .otherMouseDown: type = "down"; motion = false
        case .leftMouseUp, .rightMouseUp, .otherMouseUp: type = "up"; motion = false
        case .scrollWheel: type = "scroll"; motion = false
        default: return
        }
        guard !motion || now - moved >= 1.0 / 20 else { return }
        if motion { moved = now }
        refresh(now, force: !motion && type != "scroll")
        let hit = windows.first { $0.bounds.contains(position) }
        guard hit?.pid != options.controller || options.controller == nil,
              var row = scope?.point(position, hit: hit?.id) else { return }
        row["type"] = type
        if type == "scroll" {
            row["dx"] = event.scrollingDeltaX
            row["dy"] = event.scrollingDeltaY
            row["precise"] = event.hasPreciseScrollingDeltas
        } else if type != "move" {
            row["button"] = event.buttonNumber
            if !motion { row["clicks"] = event.clickCount }
        }
        emit(now, row)
    }

    func key(_ event: CGEvent, type: CGEventType) {
        guard active else { return }
        guard type == .keyDown || type == .keyUp || type == .flagsChanged,
              event.getIntegerValueField(.keyboardEventAutorepeat) == 0 else { return }
        let code = event.getIntegerValueField(.keyboardEventKeycode)
        guard InputScope.controls[code] != nil else { return }
        let now = hostTime()
        refresh(now, force: true)
        let focused = windows.first { $0.pid == options.owner }?.id
        guard let key = scope?.key(code, focused: focused, active: NSWorkspace.shared.frontmostApplication?.processIdentifier,
                                   secure: IsSecureEventInputEnabled()) else { return }
        var down = type == .keyDown
        if type == .flagsChanged {
            down = CGEventSource.keyState(.combinedSessionState, key: CGKeyCode(code))
        }
        emit(now, ["type": down ? "key_down" : "key_up", "key": key])
    }

    func samplePads() {
        let devices = GCController.controllers()
        guard active, !devices.isEmpty else { pads.removeAll(); return }
        let now = hostTime()
        refresh(now)
        guard let scope, let front = NSWorkspace.shared.frontmostApplication?.processIdentifier,
              let focused = windows.first(where: { $0.pid == front }),
              scope.window.map({ $0 == focused.id }) ?? scope.area.intersects(focused.bounds)
        else { pads.removeAll(); return }
        for (index, device) in devices.enumerated() {
            let profile = device.physicalInputProfile
            func change(_ name: String, _ amount: Float) {
                let key = "\(index)-\(name)"
                let value = abs(amount) < 0.08 ? 0 : Int((amount * 100).rounded())
                guard (pads[key] ?? 0) != value else { return }
                pads[key] = value
                emit(now, ["type": "gamepad", "player": index + 1, "control": name, "value": Double(value) / 100])
            }
            for (name, button) in profile.buttons { change(name, button.value) }
            for (name, pad) in profile.dpads {
                change(name + ".x", pad.xAxis.value)
                change(name + ".y", pad.yAxis.value)
            }
        }
    }

    func start() {
        GCController.shouldMonitorBackgroundEvents = true
        timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] _ in self?.samplePads() }
        // A window session can receive both pointer and control events from
        // just its owner. No keyboard events are requested for a screen or area.
        if let pid = options.owner, options.type == "window" {
            if CGPreflightListenEventAccess() {
                let types: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .mouseMoved, .leftMouseDown,
                    .leftMouseUp, .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp,
                    .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel]
                let mask: CGEventMask = types.reduce(0) { $0 | (1 << $1.rawValue) }
                windowTap = CGEvent.tapCreateForPid(pid: pid, place: .tailAppendEventTap, options: .listenOnly,
                    eventsOfInterest: mask, callback: { _, type, event, context in
                        if let context {
                            let monitor = Unmanaged<InputMonitor>.fromOpaque(context).takeUnretainedValue()
                            switch type {
                            case .keyDown, .keyUp, .flagsChanged: monitor.key(event, type: type)
                            case .tapDisabledByTimeout, .tapDisabledByUserInput: monitor.warn("Window input interrupted")
                            default:
                                if let mouse = NSEvent(cgEvent: event) { monitor.mouse(mouse) }
                            }
                        }
                        return Unmanaged.passUnretained(event)
                    }, userInfo: Unmanaged.passUnretained(self).toOpaque())
                if let windowTap {
                    CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, windowTap, 0), .commonModes)
                    return
                }
            }
            warn("Keys unavailable. Check Input Monitoring.")
        }
        pointer = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp,
            .otherMouseDown, .otherMouseUp, .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged,
            .scrollWheel]) { [weak self] event in self?.mouse(event) }
        if pointer == nil { warn("Pointer events unavailable") }
    }

    func stop() {
        active = false
        if let pointer { NSEvent.removeMonitor(pointer) }
        if let windowTap { CFMachPortInvalidate(windowTap) }
        timer?.invalidate()
        GCController.shouldMonitorBackgroundEvents = false
    }
}
