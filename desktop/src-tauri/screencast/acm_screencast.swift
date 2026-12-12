// acm_screencast.swift — 屏幕远程捕获小助手（v0.1.546）
//
// 职责（全部 macOS 原生能力收敛在这一个进程里，主 App 的 Rust 只做转发）：
// - ScreenCaptureKit 捕获主显示器画面 → VideoToolbox 硬件 H.264 编码
//   （M1 硬编、实时、低延迟、无帧重排），Annex B 访问单元经回环 TCP
//   帧协议送给主 App 的 Rust 远程服务，再由 Rust 加密转发到手机。
// - 反向接收控制 JSON：鼠标（CGEvent）、按键（虚拟键码）、文本
//   （Unicode 字符串注入，不动用户剪贴板）。
//
// 协议（与 lib.rs 的 screen hub 对齐）：
//   帧 = [u32 BE 总长(含 kind 字节)][u8 kind][payload]
//   kind 'J'(0x4A)：UTF-8 JSON（状态上行 / 输入下行）
//   kind 'V'(0x56)：[u8 flags(bit0=关键帧)][u64 BE pts 毫秒][Annex B 数据]
//
// 权限口径：录屏权限（TCC Screen Recording）没有就如实上报
// permission-missing 并触发一次系统授权请求，绝不假装在推流；
// 辅助功能（键鼠注入）状态同样如实上报，由界面提示。
import Foundation
import ScreenCaptureKit
import VideoToolbox
import CoreMedia
import CoreVideo
import CoreGraphics
import ApplicationServices
import Darwin

// MARK: - 参数

struct CastArgs {
    var port: Int = 0
    var fps: Int = 30
    var maxWidth: Int = 1920
    var bitrate: Int = 6_000_000
}

func parseArgs() -> CastArgs {
    var a = CastArgs()
    let argv = CommandLine.arguments
    var i = 1
    while i < argv.count {
        let k = argv[i]
        let v = i + 1 < argv.count ? argv[i + 1] : ""
        switch k {
        case "--connect-port": a.port = Int(v) ?? 0; i += 2
        case "--fps": a.fps = max(5, min(60, Int(v) ?? 30)); i += 2
        case "--max-width": a.maxWidth = max(640, min(3840, Int(v) ?? 1920)); i += 2
        case "--bitrate": a.bitrate = max(500_000, min(20_000_000, Int(v) ?? 6_000_000)); i += 2
        default: i += 1
        }
    }
    return a
}

// MARK: - 帧协议 socket（回环 TCP，连回主 App 的 Rust）

final class FrameSocket {
    private var fd: Int32 = -1
    private let sendLock = NSLock()

    func connect(port: Int) -> Bool {
        fd = socket(AF_INET, SOCK_STREAM, 0)
        if fd < 0 { return false }
        var addr = sockaddr_in()
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = in_port_t(port).bigEndian
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
        let rc = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        if rc != 0 { close(fd); fd = -1; return false }
        // 推流写入不攒包：关 Nagle 降延迟
        var one: Int32 = 1
        setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))
        return true
    }

    private func writeAll(_ data: Data) -> Bool {
        if fd < 0 { return false }
        return data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> Bool in
            guard let base = raw.baseAddress else { return true }
            var off = 0
            while off < raw.count {
                let n = Darwin.send(fd, base + off, raw.count - off, 0)
                if n <= 0 { return false }
                off += n
            }
            return true
        }
    }

    func send(kind: UInt8, payload: Data) {
        sendLock.lock()
        defer { sendLock.unlock() }
        var head = Data(count: 5)
        let total = UInt32(1 + payload.count)
        head[0] = UInt8((total >> 24) & 0xff)
        head[1] = UInt8((total >> 16) & 0xff)
        head[2] = UInt8((total >> 8) & 0xff)
        head[3] = UInt8(total & 0xff)
        head[4] = kind
        _ = writeAll(head)
        _ = writeAll(payload)
    }

    func sendJSON(_ obj: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return }
        send(kind: 0x4A, payload: data)
    }

    func sendVideo(flags: UInt8, ptsMs: UInt64, annexb: Data) {
        var payload = Data(count: 9)
        payload[0] = flags
        for i in 0..<8 { payload[1 + i] = UInt8((ptsMs >> UInt64(56 - 8 * i)) & 0xff) }
        payload.append(annexb)
        send(kind: 0x56, payload: payload)
    }

    private func readExact(_ n: Int) -> Data? {
        var buf = Data(count: n)
        var got = 0
        while got < n {
            let r = buf.withUnsafeMutableBytes { (raw: UnsafeMutableRawBufferPointer) -> Int in
                guard let base = raw.baseAddress else { return -1 }
                return Darwin.recv(fd, base + got, n - got, 0)
            }
            if r <= 0 { return nil }
            got += r
        }
        return buf
    }

    /// 阻塞读循环（跑在独立线程）：收到 'J' 帧回调；EOF/出错返回 false
    func recvLoop(onJSON: (Data) -> Void) {
        while true {
            guard let head = readExact(4) else { return }
            let total = (Int(head[0]) << 24) | (Int(head[1]) << 16) | (Int(head[2]) << 8) | Int(head[3])
            if total <= 0 || total > 1_048_576 { return }
            guard let body = readExact(total) else { return }
            if body[0] == 0x4A { onJSON(body.subdata(in: 1..<body.count)) }
        }
    }

    func closeSocket() {
        if fd >= 0 { shutdown(fd, SHUT_RDWR); close(fd); fd = -1 }
    }
}

// MARK: - 编码输出回调（C 函数指针，refcon 回到 CastEngine）

private func vtOutputCallback(
    refCon: UnsafeMutableRawPointer?,
    sourceFrameRefCon: UnsafeMutableRawPointer?,
    status: OSStatus,
    infoFlags: VTEncodeInfoFlags,
    sampleBuffer: CMSampleBuffer?
) {
    guard status == noErr, let sb = sampleBuffer, let refCon = refCon else { return }
    let engine = Unmanaged<CastEngine>.fromOpaque(refCon).takeUnretainedValue()
    engine.handleEncoded(sampleBuffer: sb)
}

// MARK: - 捕获 / 编码 / 注入引擎

final class CastEngine: NSObject, SCStreamOutput, SCStreamDelegate {
    private let args: CastArgs
    private let sock: FrameSocket
    private var stream: SCStream?
    private var encoder: VTCompressionSession?
    private var encoderW: Int32 = 0
    private var encoderH: Int32 = 0
    private let captureQueue = DispatchQueue(label: "acm.screencast.capture")
    private var forceKeyframe = false
    private var curBitrate: Int = 0
    private var curFps: Int = 0
    private var stopped = false

    // 显示器几何（points 用于键鼠坐标，pixels 用于编码尺寸）
    private var pointsW: Double = 0
    private var pointsH: Double = 0
    private var pixelW: Int = 0
    private var pixelH: Int = 0

    // 鼠标状态（相对模式与拖动态）
    private var cursorPos = CGPoint(x: 0, y: 0)
    private var leftDown = false

    init(args: CastArgs, sock: FrameSocket) {
        self.args = args
        self.sock = sock
        super.init()
        if let ev = CGEvent(source: nil) { cursorPos = ev.location }
    }

    func status(_ state: String, _ extra: [String: Any] = [:]) {
        var obj: [String: Any] = ["type": "status", "state": state]
        for (k, v) in extra { obj[k] = v }
        sock.sendJSON(obj)
    }

    // MARK: 启动：权限 → 捕获

    func start() async {
        status("starting", [
            "screenRecording": CGPreflightScreenCaptureAccess(),
            "axTrusted": AXIsProcessTrusted(),
        ])
        if !CGPreflightScreenCaptureAccess() {
            status("permission-missing", [
                "message": "Mac 还没给 AI 魔方「屏幕录制」权限",
                "screenRecording": false,
                "axTrusted": AXIsProcessTrusted(),
            ])
            CGRequestScreenCaptureAccess()
            // 等用户去系统设置里勾选（或下次启动 App 时已授好）；期间不推流
            while !stopped && !CGPreflightScreenCaptureAccess() {
                try? await Task.sleep(nanoseconds: 2_000_000_000)
            }
            if stopped { return }
        }
        do {
            try await startCapture()
        } catch {
            status("error", ["message": "屏幕捕获启动失败：\(error.localizedDescription)"])
        }
    }

    private func startCapture() async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first else {
            status("error", ["message": "没有找到可捕获的显示器"])
            return
        }
        pointsW = Double(display.width)
        pointsH = Double(display.height)
        var pw = Int(CGDisplayPixelsWide(display.displayID))
        var ph = Int(CGDisplayPixelsHigh(display.displayID))
        if pw <= 0 { pw = display.width * 2; ph = display.height * 2 }
        if pw > args.maxWidth {
            let scale = Double(args.maxWidth) / Double(pw)
            pw = args.maxWidth
            ph = Int((Double(ph) * scale).rounded())
        }
        pixelW = pw - (pw % 2)
        pixelH = ph - (ph % 2)

        let filter = SCContentFilter(display: display, excludingWindows: [])
        let config = SCStreamConfiguration()
        config.width = pixelW
        config.height = pixelH
        config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(args.fps))
        config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        config.showsCursor = true
        config.queueDepth = 5

        let s = SCStream(filter: filter, configuration: config, delegate: self)
        try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: captureQueue)
        stream = s
        try await s.startCapture()
        status("live", [
            "width": pixelW, "height": pixelH,
            "pointsWidth": pointsW, "pointsHeight": pointsH,
            "screenRecording": true,
            "axTrusted": AXIsProcessTrusted(),
        ])
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        status("error", ["message": "屏幕捕获中断：\(error.localizedDescription)"])
    }

    // MARK: 帧 → 编码

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of outputType: SCStreamOutputType) {
        guard outputType == .screen, CMSampleBufferIsValid(sampleBuffer) else { return }
        guard let pb = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let w = Int32(CVPixelBufferGetWidth(pb))
        let h = Int32(CVPixelBufferGetHeight(pb))
        if !ensureEncoder(width: w, height: h) { return }
        guard let session = encoder else { return }
        var frameProps: CFDictionary? = nil
        if forceKeyframe {
            forceKeyframe = false
            frameProps = [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary
        }
        var flags = VTEncodeInfoFlags()
        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        VTCompressionSessionEncodeFrame(
            session, imageBuffer: pb, presentationTimeStamp: pts,
            duration: CMTime.invalid, frameProperties: frameProps,
            sourceFrameRefcon: nil, infoFlagsOut: &flags
        )
    }

    private func ensureEncoder(width: Int32, height: Int32) -> Bool {
        if encoder != nil && encoderW == width && encoderH == height { return true }
        if let old = encoder {
            VTCompressionSessionInvalidate(old)
            encoder = nil
        }
        var session: VTCompressionSession?
        let rc = VTCompressionSessionCreate(
            allocator: kCFAllocatorDefault,
            width: width, height: height,
            codecType: kCMVideoCodecType_H264,
            encoderSpecification: nil,
            imageBufferAttributes: nil,
            compressedDataAllocator: nil,
            outputCallback: vtOutputCallback,
            refcon: Unmanaged.passUnretained(self).toOpaque(),
            compressionSessionOut: &session
        )
        guard rc == noErr, let session = session else {
            status("error", ["message": "硬件编码器创建失败（OSStatus \(rc)）"])
            return false
        }
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_ProfileLevel, value: kVTProfileLevel_H264_High_AutoLevel)
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: curBitrate > 0 ? curBitrate : args.bitrate))
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: args.fps * 2))
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, value: NSNumber(value: 2.0))
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: curFps > 0 ? curFps : args.fps))
        let prep = VTCompressionSessionPrepareToEncodeFrames(session)
        guard prep == noErr else {
            status("error", ["message": "硬件编码器准备失败（OSStatus \(prep)）"])
            VTCompressionSessionInvalidate(session)
            return false
        }
        encoder = session
        encoderW = width
        encoderH = height
        forceKeyframe = true
        return true
    }

    // MARK: 编码输出 → Annex B → 上行

    func handleEncoded(sampleBuffer sb: CMSampleBuffer) {
        guard let fmt = CMSampleBufferGetFormatDescription(sb) else { return }
        var isKey = true
        if let atts = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [NSDictionary],
           let first = atts.first {
            let notSync = first[kCMSampleAttachmentKey_NotSync] as? Bool ?? false
            isKey = !notSync
        }
        var out = Data()
        let startCode: [UInt8] = [0, 0, 0, 1]
        if isKey {
            for idx in 0..<2 {
                var ptr: UnsafePointer<UInt8>? = nil
                var size = 0
                let st = CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                    fmt, parameterSetIndex: idx,
                    parameterSetPointerOut: &ptr, parameterSetSizeOut: &size,
                    parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil
                )
                if st == noErr, let ptr = ptr {
                    out.append(contentsOf: startCode)
                    out.append(ptr, count: size)
                }
            }
        }
        guard let bb = CMSampleBufferGetDataBuffer(sb) else { return }
        let total = CMBlockBufferGetDataLength(bb)
        if total <= 0 { return }
        var buf = [UInt8](repeating: 0, count: total)
        let copyRc = buf.withUnsafeMutableBufferPointer { dst -> OSStatus in
            guard let base = dst.baseAddress else { return -1 }
            return CMBlockBufferCopyDataBytes(bb, atOffset: 0, dataLength: total, destination: base)
        }
        if copyRc != noErr { return }
        var off = 0
        while off + 4 <= total {
            let len = (Int(buf[off]) << 24) | (Int(buf[off + 1]) << 16) | (Int(buf[off + 2]) << 8) | Int(buf[off + 3])
            if len <= 0 || off + 4 + len > total { break }
            out.append(contentsOf: startCode)
            out.append(contentsOf: buf[(off + 4)..<(off + 4 + len)])
            off += 4 + len
        }
        if out.isEmpty { return }
        let ptsMs = UInt64(max(0, CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sb))) * 1000)
        sock.sendVideo(flags: isKey ? 1 : 0, ptsMs: ptsMs, annexb: out)
    }

    // MARK: 下行控制（输入注入）

    func handleJSON(_ data: Data) {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        let type = obj["type"] as? String ?? ""
        if type == "control" {
            let action = obj["action"] as? String ?? ""
            if action == "request-keyframe" { forceKeyframe = true }
            if action == "set-quality" { applyQuality(obj) }
            if action == "stop" { shutdown() }
            return
        }
        if type == "input" { inject(obj) }
    }

    private func inject(_ obj: [String: Any]) {
        let kind = obj["kind"] as? String ?? ""
        switch kind {
        case "mouse": injectMouse(obj)
        case "wheel": injectWheel(obj)
        case "key": injectKey(obj)
        case "text": injectText(obj["text"] as? String ?? "")
        default: break
        }
    }

    private func postMouse(_ type: CGEventType, at pos: CGPoint, button: CGMouseButton) {
        guard let ev = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: pos, mouseButton: button) else { return }
        ev.post(tap: .cghidEventTap)
    }

    private func injectMouse(_ obj: [String: Any]) {
        if pointsW <= 0 || pointsH <= 0 { return }
        let action = obj["action"] as? String ?? ""
        let buttonName = obj["button"] as? String ?? "left"
        let button: CGMouseButton = buttonName == "right" ? .right : .left
        var pos = cursorPos
        if let x = obj["x"] as? Double, let y = obj["y"] as? Double {
            pos = CGPoint(x: min(max(x, 0), 1) * pointsW, y: min(max(y, 0), 1) * pointsH)
        } else if let dx = obj["dx"] as? Double, let dy = obj["dy"] as? Double {
            pos = CGPoint(
                x: min(max(cursorPos.x + dx * pointsW, 0), pointsW),
                y: min(max(cursorPos.y + dy * pointsH, 0), pointsH)
            )
        }
        cursorPos = pos
        switch action {
        case "move":
            postMouse(leftDown && button == .left ? .leftMouseDragged : .mouseMoved, at: pos, button: button)
        case "down":
            if button == .left { leftDown = true }
            postMouse(button == .right ? .rightMouseDown : .leftMouseDown, at: pos, button: button)
        case "up":
            if button == .left { leftDown = false }
            postMouse(button == .right ? .rightMouseUp : .leftMouseUp, at: pos, button: button)
        case "click":
            postMouse(button == .right ? .rightMouseDown : .leftMouseDown, at: pos, button: button)
            postMouse(button == .right ? .rightMouseUp : .leftMouseUp, at: pos, button: button)
        default: break
        }
    }

    private static let keyCodes: [String: UInt16] = [
        "return": 36, "enter": 36, "tab": 48, "space": 49, "backspace": 51,
        "delete": 51, "forwarddelete": 117,
        "escape": 53, "esc": 53, "left": 123, "right": 124, "down": 125, "up": 126,
        "home": 115, "end": 119, "pageup": 116, "pagedown": 121, "capslock": 57,
        "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97,
        "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
        "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
        "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26,
        "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35,
        "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "`": 50,
    ]

    private func injectKey(_ obj: [String: Any]) {
        let name = (obj["key"] as? String ?? "").lowercased()
        guard let code = CastEngine.keyCodes[name] else { return }
        // 组合键（617）：mods 数组 → CGEventFlags（Cmd+C/V、Ctrl+方向等）
        var flags: CGEventFlags = []
        for m in (obj["mods"] as? [String] ?? []) {
            switch m {
            case "cmd": flags.insert(.maskCommand)
            case "ctrl": flags.insert(.maskControl)
            case "alt": flags.insert(.maskAlternate)
            case "shift": flags.insert(.maskShift)
            default: break
            }
        }
        for down in [true, false] {
            guard let ev = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(code), keyDown: down) else { continue }
            ev.flags = flags
            ev.post(tap: .cghidEventTap)
        }
    }

    /// 滚轮注入（617）：像素级滚动事件，位置先移到指针处
    private func injectWheel(_ obj: [String: Any]) {
        if pointsW <= 0 || pointsH <= 0 { return }
        if let x = obj["x"] as? Double, let y = obj["y"] as? Double {
            cursorPos = CGPoint(x: min(max(x, 0), 1) * pointsW, y: min(max(y, 0), 1) * pointsH)
            postMouse(.mouseMoved, at: cursorPos, button: .left)
        }
        let dx = Int32(min(max(obj["dx"] as? Double ?? 0, -600), 600))
        let dy = Int32(min(max(obj["dy"] as? Double ?? 0, -600), 600))
        if dx == 0 && dy == 0 { return }
        // CGEvent 滚动方向与浏览器 delta 相反：向下滚 deltaY>0 → wheel1 负
        guard let ev = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: -dy, wheel2: -dx, wheel3: 0) else { return }
        ev.location = cursorPos
        ev.post(tap: .cghidEventTap)
    }

    /// 画质自适应（617）：主控按 fps/队列下发档位，热调编码码率与捕获帧率
    private func applyQuality(_ obj: [String: Any]) {
        let fps = min(max(obj["fps"] as? Int ?? args.fps, 5), 60)
        let bitrate = min(max(obj["bitrate"] as? Int ?? args.bitrate, 500_000), 20_000_000)
        if fps == curFps && bitrate == curBitrate { return }
        curFps = fps
        curBitrate = bitrate
        if let session = encoder {
            VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: bitrate))
            VTSessionSetProperty(session, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: fps))
            VTSessionSetProperty(session, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: fps * 2))
        }
        if let s = stream, pixelW > 0 {
            let config = SCStreamConfiguration()
            config.width = pixelW
            config.height = pixelH
            config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
            config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
            config.showsCursor = true
            config.queueDepth = 5
            Task { try? await s.updateConfiguration(config) }
        }
        forceKeyframe = true
    }

    /// 文本注入：Unicode 字符串键事件（不经剪贴板、不覆盖用户复制内容）
    private func injectText(_ text: String) {
        if text.isEmpty { return }
        let units = Array(text.utf16)
        var i = 0
        while i < units.count {
            let chunk = Array(units[i..<min(i + 16, units.count)])
            for down in [true, false] {
                guard let ev = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down) else { continue }
                chunk.withUnsafeBufferPointer { buf in
                    if let base = buf.baseAddress {
                        ev.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: base)
                    }
                }
                ev.post(tap: .cghidEventTap)
            }
            i += 16
        }
    }

    func shutdown() {
        if stopped { return }
        stopped = true
        if let s = stream { Task { try? await s.stopCapture() } }
        if let e = encoder { VTCompressionSessionInvalidate(e); encoder = nil }
        sock.closeSocket()
        exit(0)
    }
}

// MARK: - main

let castArgs = parseArgs()
if castArgs.port <= 0 {
    FileHandle.standardError.write("usage: acm-screencast --connect-port <port> [--fps 30] [--max-width 1920] [--bitrate 6000000]\n".data(using: .utf8)!)
    exit(2)
}
let sock = FrameSocket()
if !sock.connect(port: castArgs.port) {
    FileHandle.standardError.write("acm-screencast: 无法连接主 App 的回环端口 \(castArgs.port)\n".data(using: .utf8)!)
    exit(2)
}
let engine = CastEngine(args: castArgs, sock: sock)
Thread.detachNewThread {
    sock.recvLoop { data in engine.handleJSON(data) }
    // 主 App 断开（或控制通道关闭）→ 助手随之退出，不留孤儿进程
    engine.shutdown()
}
Task.detached { await engine.start() }
dispatchMain()
