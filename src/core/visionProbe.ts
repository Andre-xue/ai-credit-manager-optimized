// 视觉真读图校验（v0.1.531）：判定一个模型「真的能看图」的唯一可信口径。
//
// 背景（531 根因）：旧版把「用户带图发送且调用成功」被动记为 visionOk=true，
// 但自有账户发送路径根本没把图片放进请求（callChat 纯文本），且就算放了，
// 只回文字的接口忽略图片部分照样返回 200——「成功」证明不了「读了图」。
// Ethan 真机实证：DeepSeek V4.1 Flash（纯文字模型）被这样误记成视觉可用、
// 在助手下拉进了「文本（视图）」组。
//
// 本模块的校验法：生成一张写有随机验证码的图片，要求模型只复述验证码；
// 回复里含验证码才算真读图。验证码每次随机，模型没看到图就答不出来。
// 纯函数（验证码生成/回复校验）可单测；渲染走 canvas（浏览器/桌面 webview 都有）。

/** 验证码字符集：去掉易混字符（0/O、1/l/I），模型 OCR 与人眼都好认 */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const VISION_CODE_LENGTH = 5

/** 生成一个验证码（random 可注入以便单测） */
export function makeVisionCode(random: () => number = Math.random): string {
  let code = ''
  for (let i = 0; i < VISION_CODE_LENGTH; i++) {
    code += CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length) % CODE_ALPHABET.length]
  }
  return code
}

/** 发给模型的校验提问：要求只复述验证码，别的不说 */
export function visionChallengePrompt(code: string): string {
  void code
  return '图片里写着一串验证码。请只回复那串验证码本身，不要输出任何其他文字、标点或解释。'
}

/**
 * 回复是否证明真读了图：去掉空白/标点后包含完整验证码（不分大小写）。
 * 模型复述时可能带「验证码是：XXXXX」之类前后缀——包含即算读到；
 * 只对上部分字符不算（防蒙对）。
 */
export function visionReplyProvesReading(reply: string | null | undefined, code: string): boolean {
  if (!reply || !code) return false
  const clean = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const r = clean(reply)
  const c = clean(code)
  return c.length >= 4 && r.includes(c)
}

/**
 * 把验证码渲染成 PNG data URL（白底黑字、大字号、轻微干扰线）。
 * 无 DOM 环境（单测/SSR）返回 null，调用方据此跳过校验、不乱下结论。
 */
export function renderVisionChallengeImage(code: string): string | null {
  try {
    if (typeof document === 'undefined') return null
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 128
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    // 干扰线（不挡字，只防把图当纯色块蒙混）
    ctx.strokeStyle = 'rgba(90,90,140,0.35)'
    for (let i = 0; i < 3; i++) {
      ctx.beginPath()
      ctx.moveTo(0, 20 + i * 40)
      ctx.bezierCurveTo(100, 10 + i * 45, 220, 60 + i * 30, 320, 30 + i * 40)
      ctx.stroke()
    }
    ctx.fillStyle = '#141428'
    ctx.font = 'bold 56px ui-monospace, Menlo, Consolas, monospace'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(code.split('').join(' '), canvas.width / 2, canvas.height / 2)
    return canvas.toDataURL('image/png')
  } catch { return null }
}
