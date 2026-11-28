import Foundation
import LocalAuthentication

// acm_biometric check -> exit 0 若支持生物识别
// acm_biometric auth  -> 请求 Touch ID，成功 exit 0
// v0.1.525：策略改纯指纹（deviceOwnerAuthenticationWithBiometrics）——旧策略
// deviceOwnerAuthentication 允许系统改弹 Mac 登录密码窗（Ethan 2026-11-28 实撞
// 并定案：敏感操作只许保险箱主密码+指纹、永不验证系统密码）。纯指纹策略下
// 系统没有密码选项，指纹不可用直接失败，App 侧回落输保险箱主密码。
let args = CommandLine.arguments
let cmd = args.count > 1 ? args[1] : ""
let ctx = LAContext()
ctx.localizedReason = "AI 魔方验证指纹以查看密钥"
var err: NSError?
guard ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &err) else { exit(2) }
if cmd == "check" { exit(0) }
let sem = DispatchSemaphore(value: 0); var ok = false
ctx.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: "验证指纹以查看 API Key") { success, _ in
    ok = success; sem.signal()
}
sem.wait()
exit(ok ? 0 : 3)
