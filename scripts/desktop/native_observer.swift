import AppKit
import Foundation
DispatchQueue.global().async {
    _ = try? FileHandle.standardInput.read(upToCount: 1)
    exit(0)
}
while true {
    let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1
    let point = NSEvent.mouseLocation
    print("\(ProcessInfo.processInfo.systemUptime) \(pid) \(point.x) \(point.y)")
    fflush(stdout)
    Thread.sleep(forTimeInterval: 0.01)
}
