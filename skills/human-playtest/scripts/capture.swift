// Built with picker.swift by playtest.py.
// macOS 15+. All media is written directly into the explicitly selected session.
import AppKit
import AVFoundation
import CoreImage
import ScreenCaptureKit
import UniformTypeIdentifiers
import Darwin

func wallTime() -> String {
    let format = ISO8601DateFormatter()
    format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return format.string(from: Date())
}

func hostTime() -> Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds }

func finiteJSON(_ value: Any, path: String, warnings: inout [String]) -> Any {
    if let number = value as? NSNumber, !number.doubleValue.isFinite {
        warnings.append("\(path): non-finite native numeric value \(number); serialized as null (unavailable), not zero")
        return NSNull()
    }
    if let object = value as? [String: Any] {
        var result: [String: Any] = [:]
        for (key, item) in object {
            result[key] = finiteJSON(item, path: "\(path).\(key)", warnings: &warnings)
        }
        return result
    }
    if let array = value as? [Any] {
        return array.enumerated().map { index, item in finiteJSON(item, path: "\(path)[\(index)]", warnings: &warnings) }
    }
    return value
}

func jsonData(_ value: Any) throws -> Data {
    var warnings: [String] = []
    var safeValue = finiteJSON(value, path: "$", warnings: &warnings)
    if !warnings.isEmpty, var object = safeValue as? [String: Any] {
        object["serialization_warnings"] = warnings.sorted()
        safeValue = object
    }
    // Foundation can raise an Objective-C exception for NaN rather than a catchable Swift error.
    guard JSONSerialization.isValidJSONObject(safeValue) else {
        throw CaptureError.message("Metadata contains an unsupported JSON value after numeric sanitization")
    }
    return try JSONSerialization.data(withJSONObject: safeValue, options: [.sortedKeys])
}

func atomicJSON(_ value: Any, _ url: URL) throws {
    try jsonData(value).write(to: url, options: .atomic)
}

// O_APPEND keeps each short JSONL record indivisible relative to the wrapper.
func appendJSON(_ value: Any, _ url: URL) throws {
    var data = try jsonData(value)
    data.append(0x0a)
    let fd = open(url.path, O_WRONLY | O_CREAT | O_APPEND, S_IRUSR | S_IWUSR)
    guard fd >= 0 else { throw CaptureError.message("Cannot open \(url.path): \(errno)") }
    defer { close(fd) }
    let count = data.withUnsafeBytes { write(fd, $0.baseAddress, data.count) }
    guard count == data.count else { throw CaptureError.message("Incomplete JSONL write: \(url.path)") }
}

enum CaptureError: Error, CustomStringConvertible {
    case message(String)
    var description: String { switch self { case .message(let message): return message } }
}

struct Options {
    let session: URL
    let type: String
    let id: UInt32
    let interval: Double
    let audio: String
    let mode: String
    let lookback: Double?
    let inputs: Bool
    let shots: Bool
    let controller: Int32?
    var movie: Bool { mode == "video" }
    var rect: CGRect?
    let owner: Int32?
    let size: String?

    init(_ arguments: [String]) throws {
        var args: [String: String] = [:]
        var index = 0
        let allowed = Set(["--session", "--target-type", "--target-id", "--interval", "--audio", "--owner", "--size", "--mode", "--rect", "--lookback", "--screenshots", "--controller", "--inputs"])
        while index < arguments.count {
            let name = arguments[index]
            guard allowed.contains(name), index + 1 < arguments.count, args[name] == nil else {
                throw CaptureError.message("Invalid or repeated argument: \(name)")
            }
            args[name] = arguments[index + 1]
            index += 2
        }
        guard let path = args["--session"], path.hasPrefix("/"),
              let type = args["--target-type"], ["window", "display"].contains(type),
              let rawID = args["--target-id"], let id = UInt32(rawID), id > 0 else {
            throw CaptureError.message("Required: --session ABS_DIR --target-type window|display --target-id INT")
        }
        let interval = Double(args["--interval"] ?? "") ?? .nan
        guard interval.isFinite, interval > 0 else {
            throw CaptureError.message("--interval must be positive and finite")
        }
        let audio = args["--audio"] ?? "none"
        guard ["microphone", "none"].contains(audio) else {
            throw CaptureError.message("--audio must be microphone or none")
        }
        self.session = URL(fileURLWithPath: path, isDirectory: true).standardizedFileURL
        self.type = type
        self.id = id
        self.interval = interval
        guard let mode = args["--mode"], ["video", "screenshots", "rolling"].contains(mode) else {
            throw CaptureError.message("Choose video, rolling or screenshots")
        }
        guard let flag = args["--screenshots"], ["yes", "no"].contains(flag),
              mode != "screenshots" || flag == "yes" else {
            throw CaptureError.message("Missing or inconsistent screenshot selection")
        }
        controller = args["--controller"].flatMap(Int32.init)
        inputs = args["--inputs"] == "yes"
        shots = flag == "yes"
        self.mode = mode
        if mode == "rolling" {
            guard audio == "microphone", let value = Double(args["--lookback"] ?? ""),
                  value.isFinite, value > 0, value <= 86400 else {
                throw CaptureError.message("Rolling video requires microphone audio and a positive lead-in up to 24h")
            }
            lookback = value
        } else { lookback = nil }
        owner = args["--owner"].flatMap { Int32($0) }
        size = args["--size"]
        if let value = args["--rect"] {
            let parts = value.components(separatedBy: ",")
            guard type == "display", parts.count == 4, let x = Int(parts[0]), let y = Int(parts[1]),
                  let w = Int(parts[2]), let h = Int(parts[3]), x >= 0, y >= 0, w >= 2, h >= 2 else {
                throw CaptureError.message("Invalid display region")
            }
            rect = CGRect(x: x, y: y, width: w, height: h)
        }
        self.audio = audio
    }
}

@available(macOS 15.0, *)
final class Capture: NSObject, SCStreamOutput, SCStreamDelegate, SCRecordingOutputDelegate, @unchecked Sendable {
    let options: Options
    let supervisor = getppid()
    let queue = DispatchQueue(label: "human-playtest.capture")
    let context = CIContext(options: [.cacheIntermediates: false])
    let began = hostTime()
    let beganWall = wallTime()
    var stream: SCStream?
    var recording: SCRecordingOutput?
    var microphone: MicWriter?
    var rolling: RollingVideo?
    var outputsClosing = false
    var lastImage: String?
    var remaining: Int64?
    var estimate = LiveEstimate()
    var lastWindowSize = CGSize.zero
    var lastDisplay: UInt32 = 0
    var monitor: InputMonitor?
    var inputCount = 0
    var inputWarning: String?
    var indicator: NSStatusItem?
    var timer: DispatchSourceTimer?
    var frameTimer: DispatchSourceTimer?
    var signals: [DispatchSourceSignal] = []
    var latest: CVPixelBuffer?
    var latestPTS: Double?
    var firstPTS: Double?
    var micFirstPTS: Double?
    var micLastPTS: Double?
    var micSamples = 0
    var receivedVideoSamples = 0
    var recordingStarted = false
    var captureStartPending = false
    var recordingFinished = false
    var recordingFailed = false
    var stopping = false
    var stopComplete = false
    var finalized = false
    var ready = false
    var firstFrameWall: String?
    var readyWall: String?
    var recordingStartHost: Double?
    var frames = 0
    var missed = 0
    var repeated = 0
    var previousSavedPTS: Double?
    var firstSavedHost: Double?
    var lastSavedHost: Double?
    var minSavedInterval: Double?
    var maxSavedInterval: Double?
    var nextFrame: Double?
    var stopReason: String?
    var errors: [String] = []
    var warnings = Set<String>()
    var target: [String: Any] = [:]
    var lastTargetCheck = 0.0
    var lastStatus = 0.0
    var windowLost = false
    var maxSeconds: Double?
    var maxBytes: Int64?
    var bytes: Int64 = 0
    var pngBytes: Int64 = 0
    var initialNestedBytes: Int64 = 0
    var nativeDiagnostics: [String] = []
    var sampleScale: Double?
    var sampleContentScale: Double?
    var stopBegan: Double?

    init(_ options: Options) { self.options = options }
    func url(_ path: String) -> URL { options.session.appendingPathComponent(path) }

    func event(_ type: String, _ detail: [String: Any] = [:]) {
        var event = detail
        event["type"] = type
        event["source"] = "native"
        event["wall_time"] = wallTime()
        event["monotonic_seconds"] = hostTime()
        event["media_seconds"] = firstPTS.map { hostTime() - $0 } ?? NSNull()
        do { try appendJSON(event, url("events.jsonl")) }
        catch { errors.append("Event write failed: \(error)") }
    }

    func summary(_ state: String) -> [String: Any] {
        [
            "schema_version": 1, "state": state, "ready": ready && !stopping,
            "pid": getpid(), "started_at": beganWall, "updated_at": wallTime(),
            "ready_at": readyWall ?? NSNull(), "first_frame_at": firstFrameWall ?? NSNull(),
            "elapsed_seconds": hostTime() - began, "monotonic_seconds": hostTime(),
            "media_seconds": firstPTS.map { hostTime() - $0 } ?? NSNull(),
            "first_video_pts_seconds": firstPTS ?? NSNull(),
            "last_video_pts_seconds": latestPTS ?? NSNull(),
            "recording_callback_monotonic_seconds": recordingStartHost ?? NSNull(),
            "media_time_basis": "Native times are relative to the first complete screen sample. Inspect final tracks and microphone offset before correlating speech.",
            "recording_started": recordingStarted, "recording_finished": recordingFinished,
            "target": target, "audio_requested": options.audio, "system_audio_enabled": false,
            "microphone_sample_buffers": micSamples,
            "microphone_first_pts_seconds": micFirstPTS ?? NSNull(),
            "microphone_last_pts_seconds": micLastPTS ?? NSNull(),
            "microphone_video_offset_seconds": micFirstPTS.flatMap { mic in firstPTS.map { mic - $0 } } ?? NSNull(),
            "mode": options.mode, "lookback_seconds": options.lookback ?? NSNull(),
            "speech_windows": rolling?.highlights ?? NSNull(),
            "rolling_dropped_frames": rolling?.droppedFrames ?? NSNull(),
            "screenshots": options.shots, "inputs": options.inputs, "input_count": inputCount,
            "input_warning": inputWarning ?? NSNull(),
            "estimated_seconds_left": estimate.seconds ?? NSNull(),
            "observed_bytes_per_second": estimate.rate ?? NSNull(),
            "free_bytes": remaining ?? NSNull(), "warnings": Array(warnings),
            "screenshot_interval_seconds": options.shots ? options.interval as Any : NSNull(),
            "frames_written": frames, "frames_missed": missed, "frames_repeated_source": repeated,
            "first_screenshot_monotonic_seconds": firstSavedHost ?? NSNull(),
            "last_screenshot_monotonic_seconds": lastSavedHost ?? NSNull(),
            "achieved_screenshot_hz": frames > 1 ? Double(frames - 1) / (lastSavedHost! - firstSavedHost!) : NSNull(),
            "screenshot_interval_min_seconds": minSavedInterval ?? NSNull(),
            "screenshot_interval_max_seconds": maxSavedInterval ?? NSNull(),
            "screenshot_interval_mean_seconds": frames > 1 ? (lastSavedHost! - firstSavedHost!) / Double(frames - 1) : NSNull(),
            "video_sample_buffers": receivedVideoSamples,
            "session_bytes": bytes, "max_seconds": maxSeconds ?? NSNull(), "max_bytes": maxBytes ?? NSNull(),
            "stop_reason": stopReason ?? NSNull(), "window_lost": windowLost,
            "errors": errors, "native_diagnostics": nativeDiagnostics,
            "movie": options.movie ? "screen.mov" as Any : NSNull(),
            "rolling_index": options.lookback != nil ? "rolling.json" as Any : NSNull(),
            "audio_file": microphone == nil ? NSNull() : "mic.m4a" as Any,
            "frame_index": options.shots ? "frames/index.jsonl" as Any : NSNull(),
            "storage_accounting": "Live PNGs, retained and buffered video, root files and frame index; pre-existing nested files counted once. Recursive reconciliation at finalization. Do not add/delete nested session files while recording.",
            "limit_semantics": "Polled every 0.25 seconds; PNG encoding, OS buffering and movie finalization can overshoot caps. Rolling mode expires unselected video only."
        ]
    }

    func status(_ state: String) {
        do { try atomicJSON(summary(state), url("native-status.json")) }
        catch { errors.append("Status write failed: \(error)") }
    }

    func start() async {
        do {
            try FileManager.default.createDirectory(at: options.session, withIntermediateDirectories: true)
            // A session may already contain wrapper metadata, but media is never overwritten.
            for path in ["inputs.jsonl", "rolling", "rolling.json", "mic.m4a", "screen.mov", "frames/index.jsonl", "native-final.json", "native-status.json"] {
                if FileManager.default.fileExists(atPath: url(path).path) {
                    fputs("Refusing existing capture artifact: \(path)\n", stderr)
                    exit(2)
                }
            }
            if let contents = try? FileManager.default.contentsOfDirectory(atPath: url("frames").path), !contents.isEmpty {
                fputs("Refusing nonempty frames directory\n", stderr)
                exit(2)
            }
            if options.shots { try FileManager.default.createDirectory(at: url("frames"), withIntermediateDirectories: true) }
            guard try freeSpace(options.session) > diskReserve else { throw CaptureError.message("Low disk space") }
            // Nested pre-existing artifacts are immutable during capture. Root metadata remains live.
            let initialChildren = try FileManager.default.contentsOfDirectory(at: options.session, includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            for child in initialChildren where child.lastPathComponent != "frames" {
                let values = try child.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
                if values.isDirectory == true, values.isSymbolicLink != true {
                    initialNestedBytes += recursiveBytes(child)
                }
            }
            queue.sync { status("starting"); installTimers() }
            // Preflight avoids initiating unexpected system permission dialogs.
            guard CGPreflightScreenCaptureAccess() else {
                throw CaptureError.message("Screen Recording permission is not granted. Grant it to the invoking app/helper in System Settings, then retry; no capture started.")
            }
            if options.audio == "microphone" {
                guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
                    throw CaptureError.message("Microphone permission is not granted. Authorize the invoking app/helper before requesting microphone capture; no microphone was opened.")
                }
                guard AVCaptureDevice.default(for: .audio) != nil else {
                    throw CaptureError.message("No default microphone device is available")
                }
            }
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
            let filter: SCContentFilter
            var selected: [String: Any]
            if options.type == "window" {
                guard let window = content.windows.first(where: { $0.windowID == options.id }) else {
                    throw CaptureError.message("Exact window ID \(options.id) no longer exists; target was not broadened")
                }
                guard options.owner == window.owningApplication?.processID else {
                    throw CaptureError.message("Selected window owner changed")
                }
                guard window.frame.width > 0, window.frame.height > 0 else {
                    throw CaptureError.message("Selected window has empty dimensions")
                }
                filter = SCContentFilter(desktopIndependentWindow: window)
                selected = windowInfo(window)
                selected["host_display_id"] = displayContaining(window.frame)
            } else {
                guard let display = content.displays.first(where: { $0.displayID == options.id }) else {
                    throw CaptureError.message("Exact display ID \(options.id) no longer exists; target was not broadened")
                }
                guard options.size == "\(display.width),\(display.height)" else {
                    throw CaptureError.message("Display geometry changed")
                }
                let controls = content.applications.filter { $0.processID == options.controller || $0.processID == getpid() }
                filter = SCContentFilter(display: display, excludingApplications: controls, exceptingWindows: [])
                selected = displayInfo(display)
                selected["display_pixel_width"] = CGDisplayPixelsWide(display.displayID)
                selected["display_pixel_height"] = CGDisplayPixelsHigh(display.displayID)
            }
            selected["type"] = options.type
            let config = SCStreamConfiguration()
            let scale = Double(filter.pointPixelScale)
            let bounds = CGRect(origin: .zero, size: filter.contentRect.size)
            if let rect = options.rect {
                guard bounds.contains(rect) else { throw CaptureError.message("Region outside display") }
                config.sourceRect = rect
                selected["rect"] = [rect.minX, rect.minY, rect.width, rect.height]
            }
            let area = options.rect ?? bounds
            let factor = options.mode == "screenshots" ? scale : min(scale, 4096 / max(area.width, area.height))
            config.width = max(2, Int(ceil(area.width * factor / 2)) * 2)
            config.height = max(2, Int(ceil(area.height * factor / 2)) * 2)
            config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
            config.queueDepth = 5
            config.pixelFormat = kCVPixelFormatType_32BGRA
            config.showsCursor = true
            config.capturesAudio = false
            config.captureMicrophone = options.audio == "microphone"
            config.ignoreShadowsSingleWindow = true
            config.shouldBeOpaque = true
            selected["capture_width"] = config.width
            selected["capture_height"] = config.height
            selected["point_pixel_scale"] = scale
            var output: SCRecordingOutput?
            if options.movie {
                let movie = SCRecordingOutputConfiguration()
                movie.outputURL = url("screen.mov")
                guard movie.availableOutputFileTypes.contains(.mov) else {
                    throw CaptureError.message("ScreenCaptureKit does not offer QuickTime MOV on this OS")
                }
                movie.outputFileType = .mov
                movie.videoCodecType = .h264
                output = SCRecordingOutput(configuration: movie, delegate: self)
            }
            let mic = !options.movie && options.audio == "microphone" ? try MicWriter(url("mic.m4a")) : nil
            let rolling = try options.lookback.map { seconds in
                try RollingVideo(session: options.session, lookback: seconds, queue: queue, onGap: { [weak self] gap in
                    self?.warnings.insert("Video gap")
                    self?.event("rolling_video_gap", gap)
                }) { [weak self] message in
                    self?.errors.append(message)
                    self?.stop("rolling_error")
                }
            }
            let capture = SCStream(filter: filter, configuration: config, delegate: self)
            try capture.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
            if options.audio == "microphone" {
                try capture.addStreamOutput(self, type: .microphone, sampleHandlerQueue: queue)
            }
            if let output { try capture.addRecordingOutput(output) }
            let proceed = queue.sync { () -> Bool in
                guard !stopping else { return false }
                self.target = selected
                self.stream = capture
                self.recording = output
                self.microphone = mic
                self.rolling = rolling
                self.captureStartPending = true
                status("starting")
                event("target_verified", selected)
                return true
            }
            guard proceed else { return }
            try await capture.startCapture()
            queue.async {
                self.captureStartPending = false
                if !self.options.movie {
                    self.recordingStarted = true
                    self.recordingStartHost = hostTime()
                    self.checkReady()
                }
                if self.stopping { self.stopStream() }
            }
        } catch {
            queue.async {
                self.captureStartPending = false
                self.recordingFailed = true
                self.errors.append(String(describing: error))
                if self.stopping { self.stopStream() }
                else { self.stop("startup_error") }
            }
        }
    }

    func installTimers() {
        for number in [SIGINT, SIGTERM] {
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: queue)
            source.setEventHandler { self.stop(number == SIGTERM ? "sigterm" : "sigint") }
            source.resume()
            signals.append(source)
        }
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: 0.25, leeway: .milliseconds(1))
        timer.setEventHandler { self.tick() }
        timer.resume()
        self.timer = timer
    }

    func pollControl() {
        do {
            let data = try Data(contentsOf: url("control.json"))
            guard let control = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                throw CaptureError.message("control.json must be a JSON object")
            }
            if let reason = control["stop_reason"] as? String, !reason.isEmpty {
                stop(reason)
                return
            }
            if let raw = control["max_seconds"], !(raw is NSNull) {
                guard let value = raw as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(), value.doubleValue.isFinite, value.doubleValue > 0 else { throw CaptureError.message("Invalid max_seconds") }
                maxSeconds = value.doubleValue
            } else { maxSeconds = nil }
            if let raw = control["max_bytes"], !(raw is NSNull) {
                guard let value = raw as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(), value.int64Value > 0,
                      value.doubleValue.rounded(.down) == value.doubleValue,
                      value.compare(NSNumber(value: Int64.max)) != .orderedDescending else { throw CaptureError.message("Invalid max_bytes") }
                maxBytes = value.int64Value
            } else { maxBytes = nil }
        } catch {
            // Atomic wrapper writes prevent transient malformed controls; fail closed if control is lost.
            errors.append("Control read failed: \(error)")
            stop("control_error")
        }
    }

    func recursiveBytes(_ directory: URL) -> Int64 {
        guard let enumerator = FileManager.default.enumerator(at: directory,
            includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey]) else { return 0 }
        var total: Int64 = 0
        for case let file as URL in enumerator {
            guard let values = try? file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey]) else { continue }
            if values.isSymbolicLink == true { enumerator.skipDescendants(); continue }
            if values.isRegularFile == true { total += Int64(values.fileSize ?? 0) }
        }
        return total
    }

    func fileBytes(_ file: URL) -> Int64 {
        guard let values = try? file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey]),
              values.isRegularFile == true, values.isSymbolicLink != true else { return 0 }
        return Int64(values.fileSize ?? 0)
    }

    func sessionBytes() -> Int64 {
        let rootFiles = (try? FileManager.default.contentsOfDirectory(at: options.session, includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])) ?? []
        let movieGrowth = max(0, Int64(recording?.recordedFileSize ?? 0) - fileBytes(url("screen.mov")))
        return movieGrowth + initialNestedBytes + pngBytes + (rolling?.bytes ?? 0) + fileBytes(url("frames/index.jsonl")) + rootFiles.reduce(0) { $0 + fileBytes($1) }
    }

    func windowSnapshot() -> [String: Any]? {
        let info = CGWindowListCopyWindowInfo(.optionIncludingWindow, options.id) as? [[String: Any]] ?? []
        return info.first { ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value == options.id &&
            ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == (target["pid"] as? Int32) }
    }

    func displayContaining(_ frame: CGRect) -> UInt32 {
        var display: CGDirectDisplayID = 0
        var count: UInt32 = 0
        CGGetDisplaysWithPoint(CGPoint(x: frame.midX, y: frame.midY), 1, &display, &count)
        return count > 0 ? display : 0
    }

    func checkReady() {
        guard !ready, !stopping, recordingStarted, options.shots ? frames > 0 : receivedVideoSamples > 0,
              options.audio == "none" || micSamples > 0 else { return }
        ready = true
        readyWall = wallTime()
        if options.inputs { beginInputs() }
        event("native_ready")
        status("recording")
        updateIndicator()
    }

    func beginInputs() {
        let file = url("inputs.jsonl")
        guard FileManager.default.createFile(atPath: file.path, contents: nil, attributes: [.posixPermissions: 0o600]) else {
            inputWarning = "Cannot save input events"
            return
        }
        DispatchQueue.main.async { [self] in
            let monitor = InputMonitor(self.options, emit: { [weak self] time, action in
                guard let self else { return }
                self.queue.async {
                    guard !self.stopping, let origin = self.firstPTS else { return }
                    var row = action
                    row["media_seconds"] = time - origin
                    do {
                        try appendJSON(row, file)
                        self.inputCount += 1
                    } catch { self.inputWarning = "Input write failed" }
                }
            }, warn: { [weak self] message in
                guard let self else { return }
                self.queue.async { self.inputWarning = message; self.event("input_warning", ["message": message]) }
            })
            self.monitor = monitor
            monitor.start()
        }
    }

    @objc func stopFromMenu() { queue.async { self.stop("user_requested") } }

    func updateIndicator() {
        guard options.controller == nil else { return }
        let used = sizeLabel(bytes)
        let budget = maxBytes.map { " / " + sizeLabel($0) } ?? ""
        let saved = rolling.map { "  ·  \($0.highlights) speech windows" } ?? ""
        let eta = estimate.seconds.map { "  ·  ~" + timeLabel($0) + " left" } ?? ""
        let rate = estimate.rate.map { "  ·  " + rateLabel($0) } ?? ""
        let seconds = Int(hostTime() - began)
        let title = String(format: " %@ %02d:%02d", warnings.isEmpty ? "Stop" : "Stop ⚠", seconds / 60, seconds % 60)
        let near = !warnings.isEmpty || (estimate.seconds ?? .infinity) < 120
        DispatchQueue.main.async {
            if self.indicator == nil {
                let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
                item.button?.image = NSImage(systemSymbolName: "stop.circle.fill", accessibilityDescription: "Stop playtest")
                item.button?.imagePosition = .imageLeading
                item.button?.contentTintColor = .systemRed
                item.button?.target = self
                item.button?.action = #selector(self.stopFromMenu)
                self.indicator = item
            }
            self.indicator?.button?.title = title + (near ? eta : "")
            self.indicator?.button?.toolTip = "Stop playtest  ·  " + used + budget + rate + eta + saved
        }
    }

    func tick() {
        let now = hostTime()
        if stopping {
            if let stopBegan, now - stopBegan > 20, !finalized {
                errors.append("Timed out waiting for native recording finalization; movie may be incomplete")
                finish()
            }
            return
        }
        if let controller = options.controller,
           getppid() != supervisor || (kill(controller, 0) != 0 && errno == ESRCH) {
            stop("controls_closed")
            return
        }
        pollControl()
        guard !stopping else { return }
        do { try rolling?.tick(at: now, image: latest) }
        catch { errors.append(String(describing: error)); stop("rolling_error"); return }
        bytes = sessionBytes()
        do {
            let free = try freeSpace(options.session)
            remaining = free
            if free <= diskReserve { stop("disk_reserve"); return }
        } catch {
            errors.append("Disk check failed: \(error)")
            stop("disk_error")
            return
        }
        let elapsed = now - began
        let recorded = bytes + (rolling?.expiredBytes ?? 0)
        estimate.update(elapsed: elapsed, recorded: recorded, used: bytes, free: remaining ?? 0,
                        maxBytes: maxBytes, maxSeconds: maxSeconds)
        for (kind, ratio) in [("duration", maxSeconds.map { elapsed / $0 }), ("storage", maxBytes.map { Double(bytes) / Double($0) })] {
            if (ratio ?? 0) < 0.9 { warnings.remove(kind) }
            if let ratio, ratio >= 0.9, warnings.insert(kind).inserted {
                event("cap_approaching", ["cap": kind, "fraction": ratio, "session_bytes": bytes])
            }
        }
        if let maxSeconds, elapsed >= maxSeconds { stop("duration_cap"); return }
        if let maxBytes, bytes >= maxBytes { stop("storage_cap"); return }
        if !ready, elapsed > 15 {
            errors.append("Readiness timeout: recording_started=\(recordingStarted), frames=\(frames), microphone_buffers=\(micSamples)")
            stop("readiness_timeout")
            return
        }
        if !target.isEmpty, recordingStarted, now - lastTargetCheck >= 1 {
            lastTargetCheck = now
            let exists: Bool
            if options.type == "window" {
                let info = windowSnapshot()
                exists = info != nil
                if let bounds = info?[kCGWindowBounds as String] as? [String: Any],
                   let width = bounds["Width"] as? Double, let height = bounds["Height"] as? Double,
                   let x = bounds["X"] as? Double, let y = bounds["Y"] as? Double {
                    let frame = CGRect(x: x, y: y, width: width, height: height)
                    let display = displayContaining(frame)
                    if width != lastWindowSize.width || height != lastWindowSize.height || display != lastDisplay {
                        lastWindowSize = frame.size
                        lastDisplay = display
                        event("window_layout", ["width": width, "height": height, "host_display_id": display])
                    }
                }
            } else {
                exists = CGDisplayIsOnline(options.id) != 0
                if exists && (CGDisplayPixelsWide(options.id) != target["display_pixel_width"] as? Int || CGDisplayPixelsHigh(options.id) != target["display_pixel_height"] as? Int) {
                    event("target_geometry_changed")
                    stop("target_geometry_changed")
                    return
                }
            }
            if !exists { windowLost = true; event("target_lost"); stop("target_lost"); return }
        }
        if now - lastStatus >= 1 {
            lastStatus = now
            status(ready ? "recording" : "starting")
            if ready { updateIndicator() }
        }
    }

    func screenshotTick() {
        guard !stopping else { return }
        let now = hostTime()
        if let due = nextFrame, now >= due {
            // Count missed slots rather than synthesizing a burst. Saturate for impractically tiny intervals.
            let estimate = max(0, (now - due) / options.interval)
            let skips = estimate < Double(Int.max / 2) ? Int(estimate) : Int.max / 2
            missed = min(Int.max / 2, missed + skips)
            let remainder = (now - due).truncatingRemainder(dividingBy: options.interval)
            nextFrame = now + options.interval - remainder
            saveFrame(scheduled: now - remainder)
        }
    }

    func saveFrame(scheduled: Double) {
        guard !stopping, let buffer = latest, let pts = latestPTS, let origin = firstPTS else { missed += 1; return }
        let now = hostTime()
        let isRepeated = previousSavedPTS == pts
        let relative: String
        if isRepeated, let lastImage {
            relative = lastImage
        } else {
            let image = CIImage(cvPixelBuffer: buffer)
            guard let cgImage = context.createCGImage(image, from: image.extent) else {
                errors.append("Cannot render screenshot buffer"); stop("frame_error"); return
            }
            relative = String(format: "frames/%06d.png", frames)
            guard let destination = CGImageDestinationCreateWithURL(url(relative) as CFURL, UTType.png.identifier as CFString, 1, nil) else {
                errors.append("Cannot create PNG destination"); stop("frame_error"); return
            }
            CGImageDestinationAddImage(destination, cgImage, nil)
            guard CGImageDestinationFinalize(destination) else {
                errors.append("PNG write failed"); stop("frame_error"); return
            }
            pngBytes += fileBytes(url(relative))
            lastImage = relative
        }
        do {
            try appendJSON([
                "file": relative, "sequence": frames, "media_seconds": now - origin,
                "source_media_seconds": pts - origin, "source_pts_seconds": pts,
                "monotonic_seconds": now, "wall_time": wallTime(),
                "scheduled_monotonic_seconds": scheduled, "scheduler_lateness_seconds": now - scheduled,
                "source_age_seconds": max(0, now - pts), "repeated_source": isRepeated,
                "width": CVPixelBufferGetWidth(buffer), "height": CVPixelBufferGetHeight(buffer)
            ], url("frames/index.jsonl"))
            if isRepeated { repeated += 1 }
            previousSavedPTS = pts
            if let lastSavedHost {
                let interval = now - lastSavedHost
                minSavedInterval = min(minSavedInterval ?? interval, interval)
                maxSavedInterval = max(maxSavedInterval ?? interval, interval)
            }
            if firstSavedHost == nil { firstSavedHost = now }
            lastSavedHost = now
            frames += 1
            if firstFrameWall == nil { firstFrameWall = wallTime() }
            checkReady()
        } catch { errors.append("Frame index failed: \(error)"); stop("frame_error") }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard !stopping, sampleBuffer.isValid else { return }
        let pts = sampleBuffer.presentationTimeStamp.seconds
        guard pts.isFinite else { return }
        if type == .microphone {
            guard sampleBuffer.numSamples > 0 else { return }
            do {
                try microphone?.append(sampleBuffer)
                try rolling?.audio(sampleBuffer)
            }
            catch { errors.append("Microphone write failed: \(error)"); stop("audio_error"); return }
            if micFirstPTS == nil { micFirstPTS = pts }
            micLastPTS = pts
            micSamples += 1
            checkReady()
        } else if type == .screen {
            guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
                  let raw = attachments.first?[.status] as? Int,
                  SCFrameStatus(rawValue: raw) == .complete,
                  let buffer = sampleBuffer.imageBuffer else { return }
            let scale = attachments.first?[.scaleFactor] as? Double
            let contentScale = attachments.first?[.contentScale] as? Double
            if receivedVideoSamples > 0, scale != sampleScale || contentScale != sampleContentScale {
                event("sample_scale_changed", ["sample_scale": scale ?? NSNull(), "content_scale": contentScale ?? NSNull()])
            }
            sampleScale = scale
            sampleContentScale = contentScale
            do { try rolling?.video(buffer, at: pts) }
            catch { errors.append(String(describing: error)); stop("rolling_error"); return }
            latest = buffer
            latestPTS = pts
            receivedVideoSamples += 1
            if firstPTS == nil {
                firstPTS = pts
                guard options.shots else { checkReady(); return }
                let now = hostTime()
                nextFrame = now + options.interval
                let frameTimer = DispatchSource.makeTimerSource(queue: queue)
                // Keep DispatchTime conversion bounded even for a valid enormous custom interval.
                let wakeInterval = min(86_400, max(0.01, options.interval))
                frameTimer.schedule(deadline: .now() + wakeInterval, repeating: wakeInterval, leeway: .milliseconds(1))
                frameTimer.setEventHandler { self.screenshotTick() }
                frameTimer.resume()
                self.frameTimer = frameTimer
                saveFrame(scheduled: now)
            }
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        queue.async {
            let nativeError = error as NSError
            let targetGone = nativeError.domain == SCStreamErrorDomain && nativeError.code == -3815
                || (self.options.type == "window" && self.windowSnapshot() == nil)
                || (self.options.type == "display" && CGDisplayIsOnline(self.options.id) == 0)
            if targetGone {
                self.windowLost = true
                self.nativeDiagnostics.append("Target disappeared: \(error)")
                self.event("target_lost")
            } else { self.errors.append("Stream stopped: \(error)") }
            self.stop(targetGone ? "target_lost" : "stream_error", streamAlreadyStopped: true)
        }
    }

    func recordingOutputDidStartRecording(_ recordingOutput: SCRecordingOutput) {
        queue.async {
            self.recordingStarted = true
            self.recordingStartHost = hostTime()
            self.event("recording_started")
            self.checkReady()
        }
    }

    func recordingOutput(_ recordingOutput: SCRecordingOutput, didFailWithError error: Error) {
        queue.async {
            self.recordingFailed = true
            self.errors.append("Recording failed: \(error)")
            self.stop("recording_error")
            self.maybeFinish()
        }
    }

    func recordingOutputDidFinishRecording(_ recordingOutput: SCRecordingOutput) {
        queue.async {
            self.recordingFinished = true
            self.event("recording_finalized")
            if !self.stopping {
                // Native finalization can precede the source-lost delegate callback.
                self.queue.asyncAfter(deadline: .now() + 0.1) {
                    guard !self.stopping else { return }
                    let gone = self.options.type == "window" ? self.windowSnapshot() == nil : CGDisplayIsOnline(self.options.id) == 0
                    if gone {
                        self.windowLost = true
                        self.event("target_lost")
                        self.stop("target_lost", streamAlreadyStopped: true)
                    } else { self.stop("recording_ended") }
                }
            }
            self.maybeFinish()
        }
    }

    func stop(_ reason: String, streamAlreadyStopped: Bool = false) {
        if streamAlreadyStopped { stopComplete = true }
        guard !stopping else { maybeFinish(); return }
        stopping = true
        if options.inputs { DispatchQueue.main.async { self.monitor?.stop(); self.monitor = nil } }
        frameTimer?.cancel()
        stopBegan = hostTime()
        stopReason = reason
        event("capture_stopping", ["reason": reason])
        status("stopping")
        if streamAlreadyStopped { maybeFinish(); return }
        if captureStartPending { return }
        stopStream()
    }

    func stopStream() {
        guard let stream else { stopComplete = true; finish(); return }
        stream.stopCapture { error in
            self.queue.async {
                if let error {
                    let nativeError = error as NSError
                    if nativeError.domain == SCStreamErrorDomain, nativeError.code == -3808, self.recordingFinished {
                        self.nativeDiagnostics.append("Stream was already stopped after recording finalized: \(error)")
                    } else { self.errors.append("Stop capture failed: \(error)") }
                }
                self.stopComplete = true
                self.maybeFinish()
            }
        }
    }

    func maybeFinish() {
        guard stopComplete else { return }
        if options.movie {
            if recordingFinished || recordingFailed { finish() }
            return
        }
        guard !outputsClosing else { return }
        outputsClosing = true
        let group = DispatchGroup()
        if let microphone {
            group.enter()
            microphone.finish { error in
                self.queue.async {
                    if let error { self.errors.append(error) }
                    group.leave()
                }
            }
        }
        if let rolling {
            group.enter()
            rolling.finish(at: stopBegan ?? hostTime(), preserve: !errors.isEmpty) { group.leave() }
        }
        group.notify(queue: queue) {
            self.recordingFinished = self.errors.isEmpty
            self.finish()
        }
    }

    func finish() {
        guard !finalized else { return }
        finalized = true
        timer?.cancel()
        frameTimer?.cancel()
        bytes = recursiveBytes(options.session)
        let state = errors.isEmpty ? "stopped" : "failed"
        var report = summary(state)
        report["stopped_at"] = wallTime()
        report["ever_ready"] = ready
        report["recording_duration_seconds"] = recording.map { $0.recordedDuration.seconds } ?? NSNull()
        report["recording_duration_source"] = "SCRecordingOutput.recordedDuration; may be unavailable or coarse. Final asset duration is reported separately."
        report["recording_reported_bytes"] = recording.map { $0.recordedFileSize } ?? NSNull()
        if options.shots {
            report["screenshot_policy"] = "One index entry per sample. Repeated source buffers reuse the PNG."
            if !options.movie && microphone == nil { publish(report); return }
        }
        let asset = AVURLAsset(url: url(options.movie ? "screen.mov" : "mic.m4a"))
        Task {
            var inspectionErrors: [String] = []
            do {
                let tracks = try await asset.load(.tracks)
                var trackInfo: [[String: Any]] = []
                for track in tracks {
                    let range = try await track.load(.timeRange)
                    trackInfo.append(["type": track.mediaType.rawValue, "start_seconds": range.start.seconds, "duration_seconds": range.duration.seconds])
                }
                if self.options.movie && !trackInfo.contains(where: { $0["type"] as? String == AVMediaType.video.rawValue }) {
                    inspectionErrors.append("Finalized movie has no video track")
                }
                report["movie_tracks"] = trackInfo
                report["movie_duration_seconds"] = try await asset.load(.duration).seconds
                report["movie_timing_source"] = "AVURLAsset.duration and AVAssetTrack.timeRange after recording finalization; non-finite native values are null with serialization_warnings."
                if self.options.audio == "microphone", !trackInfo.contains(where: { $0["type"] as? String == AVMediaType.audio.rawValue }) {
                    inspectionErrors.append("Finalized media has no audio track despite requested microphone")
                }
            } catch {
                report["movie_inspection_error"] = String(describing: error)
                if self.recordingStarted { inspectionErrors.append("Final movie inspection failed: \(error)") }
            }
            self.queue.async {
                self.errors.append(contentsOf: inspectionErrors)
                self.publish(report)
            }
        }
    }

    func publish(_ initial: [String: Any]) {
        var report = initial
        report["errors"] = errors
        report["state"] = errors.isEmpty ? "stopped" : "failed"
        report["session_bytes"] = recursiveBytes(options.session)
        do {
            try atomicJSON(report, url("native-final.json"))
            try atomicJSON(report, url("native-status.json"))
        } catch {
            fputs("Final metadata write failed: \(error)\n", stderr)
            endProcess(failed: true)
            return
        }
        endProcess(failed: !errors.isEmpty)
    }

    func endProcess(failed: Bool) {
        let result: Int32 = failed ? 1 : 0
        // Interactive runs have independent controls. Direct CLI runs have only
        // a menu item, so keep a local alert after publishing the final receipt.
        let gap = warnings.contains("Video gap")
        guard options.controller == nil, failed || gap || stopReason != "user_requested" else { exit(result) }
        let reason = stopReason ?? "unknown"
        DispatchQueue.main.async {
            if let indicator = self.indicator { NSStatusBar.system.removeStatusItem(indicator) }
            let alert = NSAlert()
            alert.messageText = failed ? "Playtest recording failed" :
                reason == "user_requested" ? "Saved with a video gap" : "Playtest recording stopped"
            alert.informativeText = reason == "user_requested" ? "Check the saved media before continuing." :
                "Capture ended. Check the recording details (\(reason.replacingOccurrences(of: "_", with: " ")))."
            alert.addButton(withTitle: "Dismiss")
            alert.addButton(withTitle: "Show files")
            alert.window.level = .statusBar
            NSSound.beep()
            if alert.runModal() == .alertSecondButtonReturn { NSWorkspace.shared.open(self.options.session) }
            exit(result)
        }
    }
}

func windowInfo(_ window: SCWindow) -> [String: Any] {
    ["id": window.windowID, "title": window.title ?? "", "pid": window.owningApplication?.processID ?? 0,
     "application": window.owningApplication?.applicationName ?? "", "bundle_id": window.owningApplication?.bundleIdentifier ?? "",
     "width": Double(window.frame.width), "height": Double(window.frame.height), "x": Double(window.frame.minX), "y": Double(window.frame.minY),
     "on_screen": window.isOnScreen]
}

func displayInfo(_ display: SCDisplay) -> [String: Any] {
    ["id": display.displayID, "width": display.width, "height": display.height,
     "x": display.frame.minX, "y": display.frame.minY]
}

#if !ROLLING_TEST
@main
struct Main {
    static var capture: AnyObject?
    static func main() {
        guard #available(macOS 15.0, *) else { fputs("macOS 15 or later is required\n", stderr); exit(2) }
        let args = Array(CommandLine.arguments.dropFirst())
        guard let command = args.first else { fputs("Use playtest.py pick, start or targets.\n", stderr); exit(2) }
        if command == "authorize-microphone", args.count == 1 {
            guard Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription") is String else {
                fputs("Microphone authorization requires compiling with an embedded Info.plist containing NSMicrophoneUsageDescription. Use the skill wrapper build.\n", stderr)
                exit(2)
            }
            AVCaptureDevice.requestAccess(for: .audio) { granted in
                let data = try! jsonData(["permission": "microphone", "granted": granted, "recording_started": false])
                FileHandle.standardOutput.write(data)
                FileHandle.standardOutput.write(Data([10]))
                exit(granted ? 0 : 1)
            }
        } else if command == "authorize-screen", args.count == 1 {
            let granted = CGRequestScreenCaptureAccess()
            let data = try! jsonData(["permission": "screen", "granted": granted, "recording_started": false])
            FileHandle.standardOutput.write(data)
            FileHandle.standardOutput.write(Data([10]))
            exit(granted ? 0 : 1)
        } else if command == "targets", args.count == 1 {
            Task {
                do {
                    guard CGPreflightScreenCaptureAccess() else { throw CaptureError.message("Screen Recording permission is not granted") }
                    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                    let data = try jsonData(["windows": content.windows.map(windowInfo), "displays": content.displays.map(displayInfo)])
                    FileHandle.standardOutput.write(data)
                    FileHandle.standardOutput.write(Data([10]))
                    exit(0)
                } catch { fputs("\(error)\n", stderr); exit(1) }
            }
        } else if command == "pick", args.count == 2 || args.count == 3 {
            guard let settings = try? JSONSerialization.jsonObject(with: Data(args[1].utf8)) as? [String: Any] else { exit(2) }
            let app = NSApplication.shared
            app.setActivationPolicy(.accessory)
            let picker = Picker(settings)
            capture = picker
            picker.show()
            if args.count == 3 {
                try? atomicJSON(["opened_at": wallTime()], URL(fileURLWithPath: args[2]))
            }
            app.run()
        } else if command == "controls", args.count == 2 {
            let app = NSApplication.shared
            app.setActivationPolicy(.accessory)
            let controls = PlaytestControls(URL(fileURLWithPath: args[1]))
            capture = controls
            controls.show()
            app.run()
        } else if command == "run" {
            do {
                let runner = Capture(try Options(Array(args.dropFirst())))
                capture = runner
                let app = NSApplication.shared
                app.setActivationPolicy(.accessory)
                Task { await runner.start() }
                app.run()
            } catch { fputs("\(error)\n", stderr); exit(2) }
        } else { fputs("Unknown command or unexpected arguments\n", stderr); exit(2) }
        dispatchMain()
    }
}

#endif

// Encode microphone buffers independently so screenshot sessions never write video.
final class MicWriter {
    let writer: AVAssetWriter
    let input: AVAssetWriterInput
    private(set) var finishing = false

    init(_ url: URL) throws {
        writer = try AVAssetWriter(outputURL: url, fileType: .m4a)
        input = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000,
            AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 96000
        ])
        input.expectsMediaDataInRealTime = true
        guard writer.canAdd(input) else { throw CaptureError.message("AAC encoding unavailable") }
        writer.add(input)
    }

    func append(_ buffer: CMSampleBuffer) throws {
        if writer.status == .unknown {
            guard writer.startWriting() else { throw writer.error ?? CaptureError.message("Cannot open microphone output") }
            writer.startSession(atSourceTime: buffer.presentationTimeStamp)
        }
        guard input.isReadyForMoreMediaData, input.append(buffer) else {
            throw writer.error ?? CaptureError.message("Microphone encoder could not keep up")
        }
    }

    func finish(_ done: @escaping (String?) -> Void) {
        finishing = true
        guard writer.status == .writing else { done("No writable microphone stream"); return }
        input.markAsFinished()
        writer.finishWriting {
            done(self.writer.status == .completed ? nil : "Incomplete audio: \(String(describing: self.writer.error))")
        }
    }
}
