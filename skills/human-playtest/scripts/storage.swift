import Foundation

func timeLabel(_ seconds: Double) -> String {
    if seconds >= 86400 * 365 { return "1 yr+" }
    if seconds >= 86400 { return String(format: "%.1f d", seconds / 86400) }
    let n = Int(max(0, seconds))
    if n < 60 { return n == 0 ? "<1 s" : "\(n) s" }
    if n < 3600 { return "\(n / 60) min" }
    let minutes = n % 3600 / 60
    return "\(n / 3600) h" + (minutes == 0 ? "" : " \(minutes) min")
}

private func megabytes(_ rate: Double) -> String {
    let value = rate * 60 / 1048576
    if value < 0.1 { return "<0.1" }
    return String(format: value < 10 ? "%.1f" : "%.0f", value)
}

func rateLabel(_ rate: Double) -> String { megabytes(rate) + " MiB/min" }

// Planning assumptions, not encoder settings. Assume all rolling video is kept.
func planCapture(width: Double, height: Double, video: Bool, interval: Double?, microphone: Bool,
                 free: Int64, maxBytes: Int64?, maxSeconds: Double?) -> (duration: String, rate: String) {
    let factor = video ? min(1, 4096 / max(width, height, 1)) : 1
    let pixels = max(4, width * height * factor * factor)
    let movie = video ? pixels / (1920 * 1080) : 0
    let png = interval.map { pixels / max(0.01, $0) } ?? 0
    let low = movie * 500000 + png * 0.25 + (microphone ? 12000 : 0)
    let high = movie * 2000000 + png * 2 + (microphone ? 24000 : 0)
    let budget = Double(min(max(0, free - diskReserve), maxBytes ?? .max))
    func duration(_ rate: Double) -> String {
        timeLabel(min(maxSeconds ?? .infinity, budget / max(1, rate)))
    }
    let a = duration(high), b = duration(low)
    return ("~" + a + (a == b ? "" : " – " + b), megabytes(low) + "–" + rateLabel(high))
}

struct LiveEstimate {
    private var samples: [(Double, Int64)] = []
    private(set) var seconds: Double?
    private(set) var rate: Double?

    mutating func update(elapsed: Double, recorded: Int64, used: Int64, free: Int64,
                         maxBytes: Int64?, maxSeconds: Double?) {
        samples.append((elapsed, recorded))
        while samples.count > 1 && elapsed - samples[1].0 >= 30 { samples.removeFirst() }
        let (start, bytes) = samples[0]
        if elapsed - start >= 3 && recorded > bytes {
            rate = Double(recorded - bytes) / (elapsed - start)
        }
        let budget = max(0, min(free - diskReserve, (maxBytes ?? .max) - used))
        seconds = maxSeconds.map { max(0, $0 - elapsed) }
        if let rate { seconds = min(seconds ?? .infinity, Double(budget) / rate) }
    }
}
