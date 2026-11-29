// AI 助手页自有模型凭据的会话级存储（v0.1.567）。
//
// 背景（564 真机实证）：AIView 随页签切换卸载（App 里 {tab==='ai' && <AIView/>}），
// 已验证的主密码存组件 useState 时一切页就丢；564 只靠重挂载时从「保持解锁」
// 托管副本异步重读来恢复，原生钥匙串链上任一环静默失败（写副本失败被吞、
// 读副本的 bound 标记门槛、插件异常被 catch 成 null），回助手就必重弹验证条
// ——Ethan 录屏 30 秒内验了 3 次。
//
// 本模块把已验证密码存模块作用域，与 JS 进程同寿命：
// - 页签来回切换（组件卸载/重挂载）不丢，重挂载同步带回，不再依赖钥匙串重读；
// - 冷启动 = 新进程，天然为空，仍走 persistentUnlock 托管副本静默恢复；
// - 只存内存、绝不落盘；落盘副本仍归 persistentUnlock 托管通道，两者分工不变。
// 安全边界不变：这里存的只是「本次会话已验证」这一事实对应的密码，与 Key 管理
// 页解锁态互不影响；看 Key 明文/删 Key 的 step-up 口径在 Key 管理页，不经此路。

let sessionPassword = ''

export function getAiSessionPassword(): string {
  return sessionPassword
}

export function setAiSessionPassword(password: string): void {
  sessionPassword = password
}

export function clearAiSessionPassword(): void {
  sessionPassword = ''
}
