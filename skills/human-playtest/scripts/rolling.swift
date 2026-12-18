import AVFoundation
import SoundAnalysis

// Merge half-open ranges in host time. The index is relative to the first screen sample.
struct SpeechWindows {
    let lookback: Double
    var after = 5.0
    private(set) var spans: [Range<Double>] = []

    mutating func include(from: Double, to: Double) {
        let start = max(0, from - lookback)
        let end = to + after
        guard end > start else { return }
        if let last = spans.last, start <= last.upperBound {
            spans[spans.count - 1] = min(start, last.lowerBound)..<max(last.upperBound, end)
        } else {
            spans.append(start..<end)
        }
    }

    func keep(_ part: Range<Double>) -> Bool { spans.contains { $0.overlaps(part) } }
}

// Classify the same microphone buffers going into the continuous AAC recording.
// Observer callbacks always return to the recorder's serial queue.
private final class SpeechDetector: NSObject, SNResultsObserving {
    let analyzer: SNAudioStreamAnalyzer
    let format: AVAudioFormat
    let first: Double
    let result: (Double, Double, Bool) -> Void
    let complete: (String?) -> Void
    var position: AVAudioFramePosition = 0

    init(sample: CMSampleBuffer, result: @escaping (Double, Double, Bool) -> Void,
         complete: @escaping (String?) -> Void) throws {
        guard let description = sample.formatDescription else { throw CaptureError.message("Missing microphone format") }
        format = AVAudioFormat(cmAudioFormatDescription: description)
        first = sample.presentationTimeStamp.seconds
        analyzer = SNAudioStreamAnalyzer(format: format)
        self.result = result
        self.complete = complete
        super.init()
        let request = try SNClassifySoundRequest(classifierIdentifier: .version1)
        request.windowDuration = CMTime(seconds: 1, preferredTimescale: 1000)
        request.overlapFactor = 0.5
        try analyzer.add(request, withObserver: self)
    }

    func append(_ sample: CMSampleBuffer) throws {
        let count = AVAudioFrameCount(sample.numSamples)
        let elapsed = sample.presentationTimeStamp.seconds - first
        guard abs(elapsed - Double(position) / format.sampleRate) < 0.5,
              let description = sample.formatDescription,
              format == AVAudioFormat(cmAudioFormatDescription: description),
              let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: count) else {
            throw CaptureError.message("Microphone timing or format changed during rolling capture")
        }
        pcm.frameLength = count
        guard CMSampleBufferCopyPCMDataIntoAudioBufferList(sample, at: 0, frameCount: Int32(count),
                                                           into: pcm.mutableAudioBufferList) == noErr else {
            throw CaptureError.message("Cannot read microphone samples for speech detection")
        }
        analyzer.analyze(pcm, atAudioFramePosition: position)
        position += AVAudioFramePosition(count)
    }

    func finish() {
        // Flush even a short utterance at Stop through a complete analysis window.
        let frames = AVAudioFrameCount(format.sampleRate * 1.5)
        if let silence = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) {
            silence.frameLength = frames
            for buffer in UnsafeMutableAudioBufferListPointer(silence.mutableAudioBufferList) {
                if let data = buffer.mData { memset(data, 0, Int(buffer.mDataByteSize)) }
            }
            analyzer.analyze(silence, atAudioFramePosition: position)
        }
        analyzer.completeAnalysis()
    }

    func request(_ request: SNRequest, didProduce result: SNResult) {
        guard let labels = result as? SNClassificationResult else { return }
        let speech = labels.classifications.contains {
            ($0.identifier == "speech" || $0.identifier == "whispering") && $0.confidence >= 0.15
        }
        self.result(first + labels.timeRange.start.seconds, first + labels.timeRange.end.seconds, speech)
    }

    func requestDidComplete(_ request: SNRequest) { complete(nil) }
    func request(_ request: SNRequest, didFailWithError error: Error) { complete(error.localizedDescription) }
}

// Each output file is independently decodable, with a local time origin of zero.
// Keeping a window of speech only pins a subset of these files, never copies them.
private final class VideoPiece {
    let url: URL
    let start: Double
    let writer: AVAssetWriter
    let input: AVAssetWriterInput
    let pixels: AVAssetWriterInputPixelBufferAdaptor
    var last: Double
    var lastImage: CVPixelBuffer?

    init(url: URL, start: Double, image: CVPixelBuffer) throws {
        self.url = url
        self.start = start
        last = start - 1
        writer = try AVAssetWriter(outputURL: url, fileType: .mov)
        input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: CVPixelBufferGetWidth(image),
            AVVideoHeightKey: CVPixelBufferGetHeight(image),
            AVVideoCompressionPropertiesKey: [AVVideoAllowFrameReorderingKey: false]
        ])
        input.expectsMediaDataInRealTime = true
        pixels = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
        guard writer.canAdd(input) else { throw CaptureError.message("Rolling H.264 encoding unavailable") }
        writer.add(input)
        guard writer.startWriting() else { throw writer.error ?? CaptureError.message("Cannot start video piece") }
        writer.startSession(atSourceTime: .zero)
    }

    func append(_ image: CVPixelBuffer, at time: Double) throws {
        guard time > last else { return }
        let pts = CMTime(seconds: time - start, preferredTimescale: 60000)
        guard input.isReadyForMoreMediaData, pixels.append(image, withPresentationTime: pts) else {
            throw writer.error ?? CaptureError.message("Rolling encoder could not keep up")
        }
        last = time
        lastImage = image
    }
}

final class RollingVideo {
    private struct Part {
        let url: URL
        let span: Range<Double>
        let size: Int64
    }

    private let directory: URL
    private let queue: DispatchQueue
    private let failure: (String) -> Void
    private let pending = DispatchGroup()
    private var detector: SpeechDetector?
    private var analysisDone = false
    private var analyzedThrough: Double?
    private var screenOrigin: Double?
    private var windows: SpeechWindows
    private var speech = SpeechWindows(lookback: 0, after: 0)
    private var current: VideoPiece?
    private var closing: [URL] = []
    private var parts: [Part] = []
    private var sequences = 0
    private var discarded = 0
    private(set) var expiredBytes: Int64 = 0
    private var closedBytes: Int64 = 0
    private var failed = false
    private(set) var finishing = false

    init(session: URL, lookback: Double, queue: DispatchQueue, failure: @escaping (String) -> Void) throws {
        directory = session.appendingPathComponent("rolling", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        self.queue = queue
        self.failure = failure
        windows = SpeechWindows(lookback: lookback)
    }

    var bytes: Int64 {
        let open = closing + (current.map { [$0.url] } ?? [])
        return closedBytes + open.reduce(0) { $0 + Int64((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }
    }

    var highlights: Int { windows.spans.count }

    private func fail(_ message: String) {
        guard !failed else { return }
        failed = true
        failure(message)
    }

    func audio(_ sample: CMSampleBuffer) throws {
        if detector == nil {
            detector = try SpeechDetector(sample: sample, result: { [weak self] from, to, detected in
                self?.queue.async { [weak self] in
                    guard let self else { return }
                    if let previous = self.analyzedThrough, to < previous {
                        self.fail("Out-of-order speech analysis")
                        return
                    }
                    self.analyzedThrough = to
                    // Store detector times on the shared host clock until screen origin is known.
                    if detected {
                        self.windows.include(from: from, to: to)
                        self.speech.include(from: from, to: to)
                    }
                }
            }, complete: { [weak self] error in
                self?.queue.async { [weak self] in
                    guard let self, !self.analysisDone else { return }
                    self.analysisDone = true
                    if let error { self.fail("Speech analysis failed: " + error) }
                    self.pending.leave()
                }
            })
            pending.enter()
        }
        guard let detector else { return }
        if let origin = screenOrigin, abs(detector.first - origin) > 30 {
            throw CaptureError.message("Screen and microphone timestamps do not share a usable clock")
        }
        try detector.append(sample)
    }

    func video(_ image: CVPixelBuffer, at pts: Double) throws {
        if screenOrigin == nil { screenOrigin = pts }
        if let piece = current, pts - piece.start >= 5 { close(piece, at: pts) }
        if current == nil {
            let url = directory.appendingPathComponent(String(format: "%06d.mov", sequences))
            sequences += 1
            current = try VideoPiece(url: url, start: pts, image: image)
        }
        try current?.append(image, at: pts)
    }

    func tick(at now: Double, image: CVPixelBuffer?) throws {
        // ScreenCaptureKit may stop delivering samples for a static screen.
        if let image, let piece = current, now - piece.last > 1 {
            try video(image, at: now)
        }
        guard let origin = screenOrigin else { return }
        if now - (analyzedThrough ?? origin) > 12 {
            throw CaptureError.message("Speech analysis stalled. Buffered video preserved.")
        }
        if let analyzedThrough {
            try expire(before: analyzedThrough - windows.lookback - 2)
        }
    }

    private func close(_ piece: VideoPiece, at end: Double) {
        current = nil
        let until = max(piece.last + 1.0 / 60000, end)
        guard piece.writer.status == .writing, let image = piece.lastImage else {
            fail("Rolling video writer stopped unexpectedly")
            return
        }
        // Give a static screen a closing sample. AVAssetWriter can otherwise
        // infer a short last-frame duration from the preceding moving frames.
        if until - piece.last > 0.05 {
            do { try piece.append(image, at: until - 1.0 / 600) }
            catch { fail("Closing static video frame: \(error)") }
        }
        guard piece.writer.status == .writing else { fail("Rolling video writer failed"); return }
        piece.writer.endSession(atSourceTime: CMTime(seconds: until - piece.start, preferredTimescale: 60000))
        piece.input.markAsFinished()
        pending.enter()
        closing.append(piece.url)
        piece.writer.finishWriting {
            self.queue.async {
                defer { self.pending.leave() }
                self.closing.removeAll { $0 == piece.url }
                guard piece.writer.status == .completed,
                      let size = try? piece.url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > 0 else {
                    self.fail("Rolling video finalization failed: \(String(describing: piece.writer.error))")
                    return
                }
                self.parts.append(Part(url: piece.url, span: piece.start..<until, size: Int64(size)))
                self.closedBytes += Int64(size)
            }
        }
    }

    private func expire(before cutoff: Double) throws {
        guard !failed else { return }
        // Only closed pieces authored by this instance are eligible for expiry.
        for i in parts.indices.reversed() {
            let part = parts[i]
            if part.span.upperBound <= cutoff && !windows.keep(part.span) {
                guard unlink(part.url.path) == 0 else { throw CaptureError.message("Could not expire video piece") }
                discarded += 1
                closedBytes -= part.size
                expiredBytes += part.size
                parts.remove(at: i)
            }
        }
    }

    func finish(at end: Double, preserve: Bool, done: @escaping () -> Void) {
        guard !finishing else { return }
        finishing = true
        if let current { close(current, at: end) }
        detector?.finish()
        pending.notify(queue: queue) {
            defer { done() }
            guard let origin = self.screenOrigin else { self.fail("No video timeline"); return }
            if self.analyzedThrough == nil { self.fail("No speech analysis results. Buffered video preserved.") }
            do {
                if !preserve { try self.expire(before: .infinity) }
                let files = self.parts.sorted { $0.span.lowerBound < $1.span.lowerBound }.map { part -> [String: Any] in
                    ["file": "rolling/" + part.url.lastPathComponent,
                     "start": part.span.lowerBound - origin, "end": part.span.upperBound - origin]
                }
                func relative(_ times: SpeechWindows) -> [[Double]] {
                    times.spans.compactMap { span in
                        let a = max(0, span.lowerBound - origin)
                        let b = min(end, span.upperBound) - origin
                        return b > a ? [a, b] : nil
                    }
                }
                try atomicJSON(["version": 1, "lookback_seconds": self.windows.lookback,
                                "after_seconds": self.windows.after, "windows": relative(self.windows),
                                "speech": relative(self.speech), "parts": files,
                                "expired_parts": self.discarded, "analysis_complete": !self.failed],
                               self.directory.deletingLastPathComponent().appendingPathComponent("rolling.json"))
            } catch { self.fail("Rolling index failed: \(error)") }
        }
    }
}
