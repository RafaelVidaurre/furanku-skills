// Local, synthetic media only. Takes an audio file and an empty working directory.
import AVFoundation

@main
struct RollingFixture {
    @MainActor static func main() async throws {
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
        let video = try RollingVideo(session: session, lookback: 6, queue: queue) { errors.append($0) }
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
                if next < 30 || next > 45 { try video.video(image, at: next) }
                try video.tick(at: next, image: image)
                next += 0.25
                try await Task.sleep(nanoseconds: 4_000_000)
                peak = max(peak, try FileManager.default.contentsOfDirectory(atPath: session.appendingPathComponent("rolling").path).count)
            }
        }
        precondition(reader.status == .completed)
        await withCheckedContinuation { done in video.finish(at: end, preserve: false) { done.resume() } }
        await withCheckedContinuation { done in mic.finish { error in precondition(error == nil); done.resume() } }
        if !errors.isEmpty { throw CaptureError.message(errors.joined(separator: ", ")) }
        print("peak files", peak)
    }
}
