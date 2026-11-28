import Foundation
import Security
import Darwin

// acm-keychain —— Antigravity 隔离条目钥匙串直建小助手（v0.1.528 建、v0.1.529 扩 info、v0.1.533 扩 register）
//   acm-keychain create   <钥匙串路径>   SecKeychainCreate 直建钥匙串文件
//   acm-keychain unlock   <钥匙串路径>   SecKeychainOpen + SecKeychainUnlock 解锁
//   acm-keychain info     <钥匙串路径>   SecKeychainOpen + SecKeychainGetStatus 状态校验（不要密码）
//   acm-keychain register <钥匙串路径>   把该钥匙串登记进「本进程 HOME 域」的钥匙串
//                                        搜索列表（SecKeychainAddToSearchList，不要密码）
// register 的调用方（Rust）会以 HOME=<条目目录> 启动本助手：钥匙串搜索列表按
// HOME 域存放在 $HOME/Library/Preferences/com.apple.security.plist，登记只落
// 隔离 HOME 域，绝不碰用户真实 HOME 的搜索列表。为什么必须登记：SecKeychainCreate
// 只建文件、不登记；终端里以条目 HOME 跑 agy 时它按搜索列表找钥匙串，找不到就
// 弹「找不到用于储存 "antigravity" 的钥匙串」（v0.1.533 真机实证）。早前用户在
// /tmp 隔离 HOME 里用终端 create-keychain 建串能一次成功，正是因为那个命令会
// 顺带登记——本动作补齐的正是这一步。已在列表里时幂等成功（自愈可反复调用）。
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
guard args.count == 3, args[1] == "create" || args[1] == "unlock" || args[1] == "info" || args[1] == "register" else {
    FileHandle.standardError.write("用法：acm-keychain create|unlock|info|register <钥匙串路径>（create/unlock 的密码走 stdin）\n".data(using: .utf8)!)
    exit(2)
}
let action = args[1]
let path = args[2]

let stdinData = FileHandle.standardInput.readDataToEndOfFile()
let stdinText = String(data: stdinData, encoding: .utf8) ?? ""
let password = stdinText.components(separatedBy: "\n").first?
    .trimmingCharacters(in: CharacterSet(charactersIn: "\r")) ?? ""
if action != "info" && action != "register" {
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
var alreadyInList = false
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
    } else if action == "register" {
        var keychain: SecKeychain?
        status = SecKeychainOpen(cPath, &keychain)
        if status == errSecSuccess, let kc = keychain {
            // 先查本进程 HOME 域的搜索列表里有没有这把串（按路径比对）：在就
            // 幂等成功，不在才补登记。列表与登记都走 Security framework 的域
            // 语义——调用方以 HOME=<条目目录> 启动本进程，落点就是隔离 HOME。
            var listRef: CFArray?
            status = SecKeychainCopySearchList(&listRef)
            if status == errSecSuccess, let arr = listRef {
                let count = CFArrayGetCount(arr)
                for i in 0..<count {
                    guard let raw = CFArrayGetValueAtIndex(arr, i) else { continue }
                    let item = Unmanaged<SecKeychain>.fromOpaque(raw).takeUnretainedValue()
                    var buf = [CChar](repeating: 0, count: 4096)
                    var len = UInt32(buf.count)
                    if SecKeychainGetPath(item, &len, &buf) == errSecSuccess, String(cString: buf) == path {
                        alreadyInList = true
                        break
                    }
                }
                if !alreadyInList {
                    // SecKeychainAddToSearchList 未被 Swift 的 Security 模块收录
                    // （v0.1.533 CI 实证：cannot find in scope；同族的
                    // SecKeychainCopySearchList / SecKeychainGetPath 则可用），
                    // 经 dlsym 直调 C 符号补上，语义与框架 API 本体一致；
                    // 符号缺失如实失败，不静默假装登记成功。
                    typealias AddToSearchListFn = @convention(c) (SecKeychain) -> OSStatus
                    let rtldDefault = UnsafeMutableRawPointer(bitPattern: -2) // RTLD_DEFAULT
                    if let sym = dlsym(rtldDefault, "SecKeychainAddToSearchList") {
                        status = unsafeBitCast(sym, to: AddToSearchListFn.self)(kc)
                    } else {
                        FileHandle.standardError.write("OSStatus -1：dlsym 找不到 SecKeychainAddToSearchList 符号，无法登记搜索列表\n".data(using: .utf8)!)
                        exit(1)
                    }
                }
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
if action == "register" {
    FileHandle.standardError.write(alreadyInList
        ? "钥匙串已在该 HOME 的搜索列表中\n".data(using: .utf8)!
        : "钥匙串已登记进该 HOME 的搜索列表\n".data(using: .utf8)!)
}
exit(0)
