import Foundation
import Security
import Darwin

// acm-keychain —— Antigravity 隔离条目钥匙串直建小助手（v0.1.528 建、v0.1.529 扩 info）
//   acm-keychain create   <钥匙串路径>   SecKeychainCreate 直建钥匙串文件
//   acm-keychain unlock   <钥匙串路径>   SecKeychainOpen + SecKeychainUnlock 解锁
//   acm-keychain info     <钥匙串路径>   SecKeychainOpen + SecKeychainGetStatus 状态校验（不要密码）
// v0.1.533 曾扩 register 动作（SecKeychainAddToSearchList 补登记搜索列表），
// v0.1.537 删除：真机实证该框架登记的写路径经用户会话的系统服务落盘、不认
// 外来 HOME 的覆盖，登记根本没落进条目 HOME；搜索列表登记改由 Rust 直写
// 条目 HOME 的 Library/Preferences/com.apple.security.plist（见 lib.rs 的
// agent_agy_register_in_search_list），本助手只管建串/解锁/校验三件事。
// create/unlock 的密码从 stdin 读入（首行），绝不走 argv（ps 可见）；密码绝不
// 出现在任何输出里。失败时 stderr 输出「OSStatus <码>：<系统原文>」并 exit 1，
// 供 App 拼诊断串；info 成功时 stderr 输出一行状态摘要、exit 0。
//
// 为什么不用 CLI：526/528 真机实证（2026-11-29）——CLI 建串这一步本身会触发
// 系统弹「想使用登录钥匙串」密码窗；528 的常驻红框进一步锁定（01:29 截图）：
// 连信息查询子命令在查 login.keychain-db 链接路径时也走同一套登录钥匙串语义、
// 弹窗后报 User canceled，整单死在链接校验。故 529 起 agy 流程内的建串/解锁/
// 信息校验全部改走本助手直调 Security framework，且校验对象永远只是真实文件
// agy.keychain-db，链接路径绝不作为任何外部命令的参数。

let args = CommandLine.arguments
guard args.count == 3, args[1] == "create" || args[1] == "unlock" || args[1] == "info" else {
    FileHandle.standardError.write("用法：acm-keychain create|unlock|info <钥匙串路径>（create/unlock 的密码走 stdin）\n".data(using: .utf8)!)
    exit(2)
}
let action = args[1]
let path = args[2]

let stdinData = FileHandle.standardInput.readDataToEndOfFile()
let stdinText = String(data: stdinData, encoding: .utf8) ?? ""
let password = stdinText.components(separatedBy: "\n").first?
    .trimmingCharacters(in: CharacterSet(charactersIn: "\r")) ?? ""
if action != "info" {
    guard !password.isEmpty else {
        FileHandle.standardError.write("OSStatus \(-50)：密码为空（stdin 未传入）\n".data(using: .utf8)!)
        exit(2)
    }
}
let pwBytes = Array(password.utf8)

func fail(_ status: OSStatus) -> Never {
    var msg = "未知错误"
    if let cf = SecCopyErrorMessageString(status, nil) { msg = cf as String }
    FileHandle.standardError.write("OSStatus \(status)：\(msg)\n".data(using: .utf8)!)
    exit(1)
}

var status: OSStatus = errSecSuccess
var infoStatus: SecKeychainStatus = 0
path.withCString { cPath in
    if action == "create" {
        var keychain: SecKeychain?
        pwBytes.withUnsafeBufferPointer { buf in
            status = SecKeychainCreate(cPath, UInt32(buf.count),
                                       UnsafeRawPointer(buf.baseAddress!), false, nil, &keychain)
        }
    } else if action == "unlock" {
        var keychain: SecKeychain?
        status = SecKeychainOpen(cPath, &keychain)
        if status == errSecSuccess, let kc = keychain {
            pwBytes.withUnsafeBufferPointer { buf in
                status = SecKeychainUnlock(kc, UInt32(buf.count),
                                            UnsafeRawPointer(buf.baseAddress!), true)
            }
        }
    } else {
        var keychain: SecKeychain?
        status = SecKeychainOpen(cPath, &keychain)
        if status == errSecSuccess, let kc = keychain {
            status = SecKeychainGetStatus(kc, &infoStatus)
        }
    }
}
if status != errSecSuccess { fail(status) }
if action == "info" {
    FileHandle.standardError.write("钥匙串可按路径打开（状态值 \(infoStatus)）\n".data(using: .utf8)!)
}
exit(0)
