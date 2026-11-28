import Foundation
import Security

// acm-keychain —— Antigravity 隔离条目钥匙串直建小助手（v0.1.528）
//   acm-keychain create <钥匙串路径>   SecKeychainCreate 直建钥匙串文件
//   acm-keychain unlock <钥匙串路径>   SecKeychainOpen + SecKeychainUnlock 解锁自检
// 密码从 stdin 读入（首行），绝不走 argv（ps 可见）；密码绝不出现在任何输出里。
// 失败时 stderr 输出「OSStatus <码>：<系统原文>」并 exit 1，供 App 拼诊断串。
//
// 为什么不用 security CLI 建串：526 真机实证（2026-11-29）——CLI 建串这一步
// 本身会触发系统弹「"security" 想使用 "登录" 钥匙串」密码窗，且输开机密码点
// 好后创建仍断。SecKeychainCreate 按完整路径直建文件、不经 CLI、不碰登录
// 钥匙串，是本版的定案路线；解锁/信息类命令的 CLI 旧证据从未触发该窗，不在此列。

let args = CommandLine.arguments
guard args.count == 3, args[1] == "create" || args[1] == "unlock" else {
    FileHandle.standardError.write("用法：acm-keychain create|unlock <钥匙串路径>（密码走 stdin）\n".data(using: .utf8)!)
    exit(2)
}
let action = args[1]
let path = args[2]

let stdinData = FileHandle.standardInput.readDataToEndOfFile()
let stdinText = String(data: stdinData, encoding: .utf8) ?? ""
let password = stdinText.components(separatedBy: "\n").first?
    .trimmingCharacters(in: CharacterSet(charactersIn: "\r")) ?? ""
guard !password.isEmpty else {
    FileHandle.standardError.write("OSStatus \(-50)：密码为空（stdin 未传入）\n".data(using: .utf8)!)
    exit(2)
}
let pwBytes = Array(password.utf8)

func fail(_ status: OSStatus) -> Never {
    var msg = "未知错误"
    if let cf = SecCopyErrorMessageString(status, nil) { msg = cf as String }
    FileHandle.standardError.write("OSStatus \(status)：\(msg)\n".data(using: .utf8)!)
    exit(1)
}

var status: OSStatus = errSecSuccess
path.withCString { cPath in
    if action == "create" {
        var keychain: SecKeychain?
        pwBytes.withUnsafeBufferPointer { buf in
            status = SecKeychainCreate(cPath, UInt32(buf.count),
                                       UnsafeRawPointer(buf.baseAddress!), false, nil, &keychain)
        }
    } else {
        var keychain: SecKeychain?
        status = SecKeychainOpen(cPath, &keychain)
        if status == errSecSuccess, let kc = keychain {
            pwBytes.withUnsafeBufferPointer { buf in
                status = SecKeychainUnlock(kc, UInt32(buf.count),
                                            UnsafeRawPointer(buf.baseAddress!), true)
            }
        }
    }
}
if status != errSecSuccess { fail(status) }
exit(0)
