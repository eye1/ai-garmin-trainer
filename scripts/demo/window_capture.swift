// Local developer helper; no display filter, input, activation or audio capture.
import AppKit
import AVFoundation
import CoreGraphics
import Darwin
import Foundation
import ScreenCaptureKit

private struct Refusal: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

private func permission(
    allowRequest: Bool, preflight: () -> Bool, request: () -> Bool
) -> Bool {
    preflight() || (allowRequest && request())
}

private struct WindowCandidate {
    let id: CGWindowID
    let pid: pid_t?
    let layer: Int
    let visible: Bool
}

private func ownedWindow(_ candidates: [WindowCandidate], pid: pid_t) throws -> CGWindowID {
    let owned = candidates.filter { $0.pid == pid && $0.layer == 0 && $0.visible }
    guard owned.count == 1, let window = owned.first, window.id != 0 else {
        throw Refusal("Expected exactly one visible window owned by the demo process")
    }
    return window.id
}

private struct Owner {
    let pid: pid_t
    let executable: String
    let started: UInt64
    let microseconds: UInt64

    init(pid: pid_t, executable: String) throws {
        let components = URL(fileURLWithPath: executable).pathComponents
        guard components.suffix(4).elementsEqual(["Outbeat.app", "Contents", "MacOS", "garmin-trainer-desktop"]),
              components.count >= 6,
              components[components.count - 5].hasPrefix("ordinary-"),
              UUID(uuidString: String(components[components.count - 5].dropFirst("ordinary-".count))) != nil else {
            throw Refusal("An owned ordinary Outbeat executable path is required")
        }
        let info = try Self.process(pid, executable)
        self.pid = pid
        self.executable = executable
        started = info.pbi_start_tvsec
        microseconds = info.pbi_start_tvusec
    }

    private static func process(_ pid: pid_t, _ executable: String) throws -> proc_bsdinfo {
        var info = proc_bsdinfo()
        let length = Int32(MemoryLayout<proc_bsdinfo>.size)
        var path = [CChar](repeating: 0, count: 4096)
        guard pid > 1, proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, length) == length,
              info.pbi_ppid == UInt32(getppid()),
              proc_pidpath(pid, &path, UInt32(path.count)) > 0,
              String(cString: path) == executable else {
            throw Refusal("The owned demo child or its executable changed")
        }
        return info
    }

    func verify(_ window: CGWindowID) throws {
        let info = try Self.process(pid, executable)
        let windows = CGWindowListCopyWindowInfo(.optionIncludingWindow, window) as? [[String: Any]]
        guard info.pbi_start_tvsec == started, info.pbi_start_tvusec == microseconds,
              let entry = windows?.first, windows?.count == 1,
              entry[kCGWindowNumber as String] as? UInt32 == window,
              entry[kCGWindowOwnerPID as String] as? Int32 == pid,
              entry[kCGWindowIsOnscreen as String] as? Bool == true else {
            throw Refusal("The selected demo window closed, went off-screen or changed; no retarget")
        }
    }
}

@available(macOS 15, *)
private final class RecordingStatus: NSObject, SCRecordingOutputDelegate, SCStreamDelegate {
    enum State { case starting, recording, finished, failed }
    private let lock = NSLock()
    private var state: State = .starting

    func current() -> State { lock.withLock { state } }
    private func update(_ next: State) {
        lock.withLock { if state != .failed { state = next } }
    }
    func recordingOutputDidStartRecording(_ recordingOutput: SCRecordingOutput) { update(.recording) }
    func recordingOutputDidFinishRecording(_ recordingOutput: SCRecordingOutput) { update(.finished) }
    func recordingOutput(_ recordingOutput: SCRecordingOutput, didFailWithError error: any Error) { update(.failed) }
    func stream(_ stream: SCStream, didStopWithError error: any Error) { update(.failed) }
}

@available(macOS 15, *)
private func record(
    filter: SCContentFilter, config: SCStreamConfiguration,
    output: URL, owner: Owner, window: CGWindowID, durationMs: Int
) async throws -> Int {
    let status = RecordingStatus()
    let stream = SCStream(filter: filter, configuration: config, delegate: status)
    let settings = SCRecordingOutputConfiguration()
    settings.outputURL = output
    settings.videoCodecType = .h264
    settings.outputFileType = .mp4
    let recording = SCRecordingOutput(configuration: settings, delegate: status)
    try stream.addRecordingOutput(recording)
    try await stream.startCapture()
    do {
        let clock = ContinuousClock()
        let startDeadline = clock.now + .seconds(5)
        while status.current() == .starting && clock.now < startDeadline {
            try owner.verify(window)
            try await Task.sleep(for: .milliseconds(50))
        }
        let end = clock.now + .milliseconds(durationMs)
        while clock.now < end {
            guard status.current() == .recording else {
                throw Refusal("Window recording did not start or ended early")
            }
            try owner.verify(window)
            try await clock.sleep(until: min(end, clock.now + .milliseconds(100)))
        }
        try owner.verify(window)
        guard status.current() == .recording else { throw Refusal("Window recording ended early") }
    } catch {
        try? await stream.stopCapture()
        throw error
    }
    try await stream.stopCapture()
    let clock = ContinuousClock()
    let finishDeadline = clock.now + .seconds(5)
    while status.current() == .recording && clock.now < finishDeadline {
        try await Task.sleep(for: .milliseconds(50))
    }
    try owner.verify(window)
    let milliseconds = recording.recordedDuration.seconds * 1000
    guard status.current() == .finished, milliseconds.isFinite, milliseconds > 0,
          milliseconds <= Double(durationMs + 2000) else {
        throw Refusal("Window recording did not finish within its bound")
    }
    return Int(milliseconds.rounded())
}

@available(macOS 14, *)
private func capture(_ arguments: [String]) async throws -> [String: Int] {
    guard arguments.count == 5, let pid = pid_t(arguments[1]),
          let duration = Int(arguments[4]) else { throw Refusal("Bounded capture arguments required") }
    let kind = arguments[0]
    let output = URL(fileURLWithPath: arguments[3])
    guard (kind == "window-still" && duration == 0 && output.pathExtension == "png") ||
            (kind == "recording" && (500...60_000).contains(duration) && output.pathExtension == "mp4"),
          !FileManager.default.fileExists(atPath: output.path) else { throw Refusal("Invalid capture or existing output") }
    let owner = try Owner(pid: pid, executable: arguments[2])
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    let identifier = try ownedWindow(content.windows.map { window in
        WindowCandidate(id: window.windowID, pid: window.owningApplication?.processID,
                        layer: window.windowLayer, visible: window.isOnScreen)
    }, pid: pid)
    guard let window = content.windows.first(where: { $0.windowID == identifier }) else {
        throw Refusal("Owned demo window unavailable")
    }
    try owner.verify(identifier)
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let config = SCStreamConfiguration()
    let scale = Double(filter.pointPixelScale)
    let width = filter.contentRect.width * scale
    let height = filter.contentRect.height * scale
    guard (2...4096).contains(width), (2...4096).contains(height) else {
        throw Refusal("Owned demo window exceeds capture dimensions")
    }
    config.width = Int(width / 2) * 2
    config.height = Int(height / 2) * 2
    config.showsCursor = false
    config.capturesAudio = false
    config.ignoreShadowsSingleWindow = true
    config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
    if #available(macOS 14.2, *) { config.includeChildWindows = false }
    var result = ["width": config.width, "height": config.height]
    if kind == "window-still" {
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        try owner.verify(identifier)
        guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else {
            throw Refusal("Owned window PNG encoding failed")
        }
        try png.write(to: output, options: .withoutOverwriting)
        result = ["width": image.width, "height": image.height]
    } else {
        guard #available(macOS 15, *) else { throw Refusal("Window recording requires macOS 15 or later") }
        config.captureMicrophone = false
        result["durationMs"] = try await record(filter: filter, config: config, output: output,
                                                owner: owner, window: identifier, durationMs: duration)
    }
    let size = try output.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    guard (1...128 * 1024 * 1024).contains(size) else { throw Refusal("Window capture output exceeds its byte bound") }
    return result
}

private func selfTest() throws {
    func expect(_ okay: Bool) throws { if !okay { throw Refusal("Owned-window contract self-test failed") } }
    var prompts = 0
    let ask = { prompts += 1; return true }
    try expect(!permission(allowRequest: false, preflight: { false }, request: ask) && prompts == 0)
    try expect(permission(allowRequest: true, preflight: { true }, request: ask) && prompts == 0)
    try expect(permission(allowRequest: true, preflight: { false }, request: ask) && prompts == 1)
    try expect(!permission(allowRequest: true, preflight: { false }, request: { false }))
    let own = WindowCandidate(id: 10, pid: 7, layer: 0, visible: true)
    let foreign = WindowCandidate(id: 11, pid: 8, layer: 0, visible: true)
    let panel = WindowCandidate(id: 12, pid: 7, layer: 1, visible: true)
    let hidden = WindowCandidate(id: 13, pid: 7, layer: 0, visible: false)
    let ambiguous = WindowCandidate(id: 14, pid: 7, layer: 0, visible: true)
    try expect(try ownedWindow([foreign, own, panel, hidden], pid: 7) == 10)
    try expect((try? ownedWindow([foreign, panel, hidden], pid: 7)) == nil)
    try expect((try? ownedWindow([own, ambiguous], pid: 7)) == nil)
}

@main
private enum Main {
    static func main() async {
        let arguments = Array(CommandLine.arguments.dropFirst())
        do {
            if arguments == ["self-test"] {
                try selfTest()
                return
            }
            // Lifetime belongs to the Python runner's pipe, never a saved PID.
            DispatchQueue.global().async {
                _ = try? FileHandle.standardInput.read(upToCount: 1)
                exit(1)
            }
            guard #available(macOS 14, *) else { throw Refusal("Window still capture requires macOS 14 or later") }
            let isPreflight = arguments.first == "preflight"
            let request = arguments == ["preflight", "--request"]
            guard !isPreflight || arguments == ["preflight"] || request else {
                throw Refusal("Invalid permission preflight arguments")
            }
            guard permission(allowRequest: request, preflight: CGPreflightScreenCaptureAccess,
                             request: CGRequestScreenCaptureAccess) else {
                throw Refusal("macOS Screen Recording permission is not available; grant it to the invoking app in System Settings and relaunch the app if macOS requires it")
            }
            if isPreflight { return }
            let result = try await capture(arguments)
            let bytes = try JSONSerialization.data(withJSONObject: result, options: .sortedKeys)
            FileHandle.standardOutput.write(bytes)
        } catch {
            let message = (error as? Refusal)?.message ?? "ScreenCaptureKit did not complete the owned-window capture"
            FileHandle.standardError.write(Data((message + "\n").utf8))
            exit(2)
        }
    }
}
