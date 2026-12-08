import AVFoundation
import Foundation

/// Procedural soft ascending-fifth chime (D5 -> A5) played gently when a podcast ad break is skipped.
@MainActor
final class SkipBumper {
    private var player: AVAudioPlayer?
    private var lastPlayedAt: Date = .distantPast
    private lazy var wavData: Data = Self.buildChimeWAV()

    func play() {
        let now = Date()
        guard now.timeIntervalSince(lastPlayedAt) >= 0.6 else { return }
        lastPlayedAt = now
        do {
            let audio = try AVAudioPlayer(data: wavData)
            audio.volume = 0.22
            audio.prepareToPlay()
            audio.play()
            player = audio
        } catch {
            // Best-effort soft cue; playback continues either way.
        }
    }

    /// Synthesizes a 300ms 16-bit mono PCM WAV buffer with a soft D5 (587.33 Hz) -> A5 (880 Hz) chime.
    nonisolated static func buildChimeWAV() -> Data {
        let sampleRate = 44_100
        let totalSamples = Int(Double(sampleRate) * 0.30)
        var pcm = Data(capacity: totalSamples * 2)

        let notes: [(freq: Double, start: Double, dur: Double, peak: Double)] = [
            (587.33, 0.0, 0.14, 0.45),
            (880.00, 0.075, 0.21, 0.55)
        ]

        for i in 0..<totalSamples {
            let t = Double(i) / Double(sampleRate)
            var sample = 0.0
            for note in notes {
                let dt = t - note.start
                guard dt >= 0 && dt <= note.dur else { continue }
                let attack = min(1.0, dt / 0.012)
                let decay = exp(-dt * 16.0)
                let env = attack * decay * note.peak
                // Soft fundamental + gentle second harmonic for warm mellow tone.
                let wave = sin(2.0 * .pi * note.freq * dt) * 0.85 + sin(4.0 * .pi * note.freq * dt) * 0.15
                sample += wave * env
            }
            let clamped = max(-1.0, min(1.0, sample))
            var int16 = Int16(clamped * Double(Int16.max)).littleEndian
            withUnsafeBytes(of: &int16) { pcm.append(contentsOf: $0) }
        }

        // Standard 44-byte WAV header
        var wav = Data(capacity: 44 + pcm.count)
        let dataSize = UInt32(pcm.count)
        let chunkSize = 36 + dataSize
        func appendU32(_ v: UInt32) { var le = v.littleEndian; withUnsafeBytes(of: &le) { wav.append(contentsOf: $0) } }
        func appendU16(_ v: UInt16) { var le = v.littleEndian; withUnsafeBytes(of: &le) { wav.append(contentsOf: $0) } }

        wav.append(contentsOf: "RIFF".utf8)
        appendU32(chunkSize)
        wav.append(contentsOf: "WAVE".utf8)
        wav.append(contentsOf: "fmt ".utf8)
        appendU32(16) // PCM chunk size
        appendU16(1)  // PCM format
        appendU16(1)  // mono
        appendU32(UInt32(sampleRate))
        appendU32(UInt32(sampleRate * 2)) // byte rate
        appendU16(2)  // block align
        appendU16(16) // bits per sample
        wav.append(contentsOf: "data".utf8)
        appendU32(dataSize)
        wav.append(pcm)
        return wav
    }
}
