// Local, synthetic media only. Takes an audio file and an empty working directory.
import AVFoundation

@main
struct RollingFixture {
    static func checkWindowStack() {
        let screen = CGRect(x: -1600, y: 120, width: 1600, height: 900)
        let point = CGPoint(x: -400, y: 500)
        let pointer = CGRect(x: -406, y: 494, width: 28, height: 40)
        func surface(_ id: Int, _ level: Int, _ frame: CGRect, alpha: Double = 1) -> WindowSurface? {
            WindowSurface([kCGWindowNumber as String: id, kCGWindowOwnerPID as String: 123,
                           kCGWindowBounds as String: frame.dictionaryRepresentation,
                           kCGWindowLayer as String: level, kCGWindowAlpha as String: alpha], displays: [screen])
        }
        let cursor = surface(92, Int(CGWindowLevelForKey(.cursorWindow)), pointer)
        let game = surface(93, 0, screen)
        let floating = surface(94, 3, pointer)
        let invisible = surface(95, 0, pointer, alpha: 0)
        let input = InputScope(area: screen, window: 93, owner: 123)
        func hit(_ stack: [WindowSurface?]) -> CGWindowID? {
            stack.compactMap { $0 }.first { $0.bounds.contains(point) }?.id
        }
        precondition(cursor == nil && invisible == nil)
        precondition(hit([cursor, invisible, game]) == 93)
        precondition(input.point(point, hit: hit([cursor, game])) != nil)
        // A real panel at the exact same size and location must still block the game.
        precondition(hit([cursor, floating, game]) == 94)
        precondition(input.point(point, hit: hit([cursor, floating, game])) == nil)
        precondition(hit([cursor]) == nil)
    }

    @MainActor static func main() async throws {
        checkWindowStack()
        let plan = planCapture(width: 1920, height: 1080, video: true, interval: nil, microphone: false,
                               free: 32 << 30, maxBytes: 5 << 30, maxSeconds: nil)
        precondition(plan.duration == "~44 min – 2 h 58 min")
        let mixed = planCapture(width: 1920, height: 1080, video: true, interval: 1, microphone: true,
                                free: 32 << 30, maxBytes: 5 << 30, maxSeconds: 300)
        precondition(mixed.duration == "~5 min" && mixed.rate != plan.rate)
        var sample = LiveEstimate()
        sample.update(elapsed: 0, recorded: 0, used: 0, free: 2 << 30, maxBytes: nil, maxSeconds: nil)
        sample.update(elapsed: 5, recorded: 1000, used: 400, free: diskReserve + 800, maxBytes: 2000, maxSeconds: 30)
        precondition(sample.rate == 200 && sample.seconds == 4)
        let scope = InputScope(area: CGRect(x: -300, y: 80, width: 200, height: 100), window: 4, owner: 5)
        precondition(scope.point(CGPoint(x: -200, y: 100), hit: 4)?["u"] as? Double == 0.5)
        precondition(scope.point(CGPoint(x: -200, y: 100), hit: 9) == nil)
        precondition(scope.point(.zero, hit: 4) == nil)
        precondition(scope.key(123, focused: 4, active: 5, secure: false) == "Left")
        precondition(scope.key(13, focused: 4, active: 5, secure: true) == nil)
        precondition(scope.key(13, focused: 6, active: 5, secure: false) == nil)
        precondition(scope.key(13, focused: 4, active: 7, secure: false) == nil)
        precondition(scope.key(14, focused: 4, active: 5, secure: false) == nil)
        var windows = SpeechWindows(lookback: 6)
        windows.include(from: 2, to: 4)
        windows.include(from: 8, to: 11)
        windows.include(from: 22, to: 23)
        windows.include(from: 45, to: 46)
        precondition(windows.spans == [0..<28, 39..<51])
        precondition(!windows.keep(28..<39))
        precondition(windows.keep(25..<30))
        let session = URL(fileURLWithPath: CommandLine.arguments[2])
        let source = AVURLAsset(url: URL(fileURLWithPath: CommandLine.arguments[1]))
        let reader = try AVAssetReader(asset: source)
        let track = try await source.loadTracks(withMediaType: .audio)[0]
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: [AVFormatIDKey: kAudioFormatLinearPCM])
        reader.add(output)
        precondition(reader.startReading())
        let queue = DispatchQueue.main
        var errors: [String] = []
        let exerciseGap = CommandLine.arguments.contains("--gap")
        var gaps = 0
        let video = try RollingVideo(session: session, lookback: exerciseGap ? 30 : 6,
                                     queue: queue, onGap: { _ in gaps += 1 }) { errors.append($0) }
        // Meter and finalizer can see the same URL within a single run-loop turn.
        let growing = session.appendingPathComponent("size-probe")
        try Data().write(to: growing)
        precondition(video.fileSize(growing) == 0)
        try Data(repeating: 1, count: 1024).write(to: growing)
        precondition(video.fileSize(growing) == 1024)
        try Data(repeating: 2, count: 4096).write(to: growing)
        precondition(video.fileSize(growing) == 4096)
        try FileManager.default.removeItem(at: growing)
        precondition(video.fileSize(growing) == nil)
        let mic = try MicWriter(session.appendingPathComponent("mic.m4a"))
        var pixel: CVPixelBuffer?
        precondition(CVPixelBufferCreate(nil, 160, 90, kCVPixelFormatType_32BGRA, nil, &pixel) == kCVReturnSuccess)
        let image = pixel!
        CVPixelBufferLockBaseAddress(image, [])
        memset(CVPixelBufferGetBaseAddress(image), 128, CVPixelBufferGetDataSize(image))
        CVPixelBufferUnlockBaseAddress(image, [])
        var next = 0.0, end = 0.0
        var peak = 0
        while let sample = output.copyNextSampleBuffer() {
            let time = sample.presentationTimeStamp.seconds
            end = time + sample.duration.seconds
            while mic.writer.status == .writing && !mic.input.isReadyForMoreMediaData {
                try await Task.sleep(nanoseconds: 1_000_000)
            }
            try mic.append(sample)
            try video.audio(sample)
            if time >= next {
                // A static screen between 30 and 45 seconds must still roll.
                if exerciseGap || next < 30 || next > 45 { try video.video(image, at: next) }
                if exerciseGap && next == 55 {
                    // A burst can saturate the encoder without interrupting the audio.
                    for i in 1...200 { try video.video(image, at: next + Double(i) / 1000) }
                }
                // This fixture advances faster than real time. Let the classifier
                // catch up so CPU contention doesn't simulate a 12-second stall.
                while next - (video.analyzedThrough ?? 0) > 5 && errors.isEmpty {
                    try await Task.sleep(nanoseconds: 2_000_000)
                }
                try video.tick(at: next, image: image)
                // Poll during writing, including before the encoder emits its first bytes.
                _ = video.bytes
                if exerciseGap && next == 65 {
                    // Move one test file out of reach before its completion callback.
                    try FileManager.default.moveItem(at: session.appendingPathComponent("rolling/000012.mov"),
                                                     to: session.appendingPathComponent("unavailable.mov"))
                }
                next += 0.25
                try await Task.sleep(nanoseconds: 4_000_000)
                peak = max(peak, try FileManager.default.contentsOfDirectory(atPath: session.appendingPathComponent("rolling").path).count)
            }
        }
        precondition(reader.status == .completed)
        await withCheckedContinuation { done in video.finish(at: end, preserve: exerciseGap) { done.resume() } }
        await withCheckedContinuation { done in mic.finish { error in precondition(error == nil); done.resume() } }
        if !errors.isEmpty { throw CaptureError.message(errors.joined(separator: ", ")) }
        precondition(gaps == (exerciseGap ? 1 : 0))
        let recorded = AVURLAsset(url: session.appendingPathComponent("mic.m4a"))
        let duration = try await recorded.load(.duration)
        precondition(abs(duration.seconds - end) < 0.1)
        print("bytes", video.bytes, "peak files", peak)
    }
}
