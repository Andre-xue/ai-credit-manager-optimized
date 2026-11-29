// 手机端软键盘可见性检测（v0.1.564）：键盘弹起时隐藏底部导航，收起恢复。
//
// 方案选型：用 visualViewport 高度变化 + 可编辑元素聚焦双信号，不引
// @capacitor/keyboard 原生插件（免动安卓插件清单/锁文件）。安卓 WebView 是
// adjustResize：键盘弹起时布局视口被压缩，visualViewport.height 同步变小
// （Ethan 录屏里底栏「骑」在键盘上方正是这个形态）。单信号都不可靠：
// - 只看高度：浏览器工具栏收起/旋转也会改高度 → 误判；
// - 只看聚焦：点进输入框但键盘没弹（外接键盘/语音输入）也会误判。
// 双信号与门：聚焦中 且 高度较基线掉够多（≥140px 且 ≤82%）才算键盘可见。
// 基线取监听以来见过的最大高度（键盘打开只会变小，不会污染基线）。
// 已知边界：悬浮键盘/分体键盘不压缩视口时测不到（保持现状显示底栏，可接受）；
// 横屏旋转且输入聚焦时可能误判为键盘——横屏下底栏隐藏本就接近预期，不单独处理。

/** 高度至少掉这么多像素才考虑是键盘（排除工具栏伸缩的小幅变化） */
export const KEYBOARD_MIN_DROP_PX = 140
/** 当前高度须不高于基线的这个比例（双保险，大屏小键盘也不漏检） */
export const KEYBOARD_MAX_RATIO = 0.82

export interface KeyboardSignals {
  /** 当前 visualViewport 高度（无 visualViewport 时用 window.innerHeight） */
  viewportH: number
  /** 基线高度：无键盘时的视口高度（监听以来最大值） */
  baselineH: number
  /** 当前焦点是否在可编辑元素上（input/textarea/select/contentEditable） */
  editableFocused: boolean
}

/** 纯决策：这组信号下软键盘是否可见（可单测） */
export function keyboardVisibleFromSignals(s: KeyboardSignals): boolean {
  if (!s.editableFocused) return false
  if (!(s.baselineH > 0) || !(s.viewportH > 0)) return false
  return s.baselineH - s.viewportH >= KEYBOARD_MIN_DROP_PX
    && s.viewportH <= s.baselineH * KEYBOARD_MAX_RATIO
}

/**
 * 状态跟踪器：喂信号、只在可见性翻转时回调（可单测）。
 * 基线只增不减（旋转到更大高度时自动抬升，避免拿旧基线误判）。
 */
export function createKeyboardTracker(onChange: (visible: boolean) => void) {
  let baseline = 0
  let visible = false
  return {
    update(s: { viewportH: number; editableFocused: boolean }): void {
      if (s.viewportH > baseline) baseline = s.viewportH
      const next = keyboardVisibleFromSignals({ viewportH: s.viewportH, baselineH: baseline, editableFocused: s.editableFocused })
      if (next !== visible) {
        visible = next
        onChange(next)
      }
    },
    get visible() { return visible },
    get baseline() { return baseline },
  }
}

function activeElementEditable(): boolean {
  const ae = document.activeElement as HTMLElement | null
  if (!ae) return false
  return ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || !!ae.isContentEditable
}

/**
 * DOM 适配：监听 visualViewport/window resize 与 focusin/focusout，
 * 把信号喂给 tracker。返回注销函数。仅手机壳挂载（桌面无底栏浮层，不调用）。
 */
export function watchKeyboardVisibility(onChange: (visible: boolean) => void): () => void {
  const tracker = createKeyboardTracker(onChange)
  const vv = window.visualViewport
  let focusOutTimer = 0
  const read = () => {
    tracker.update({ viewportH: vv?.height ?? window.innerHeight, editableFocused: activeElementEditable() })
  }
  const onFocusIn = () => {
    if (focusOutTimer) { window.clearTimeout(focusOutTimer); focusOutTimer = 0 }
    read()
  }
  const onFocusOut = () => {
    // 失焦后键盘收起动画需要时间；稍后复查一次（期间重新聚焦会取消这次复查）
    if (focusOutTimer) window.clearTimeout(focusOutTimer)
    focusOutTimer = window.setTimeout(read, 260)
  }
  const onResize = () => read()
  vv?.addEventListener('resize', onResize)
  window.addEventListener('resize', onResize)
  document.addEventListener('focusin', onFocusIn)
  document.addEventListener('focusout', onFocusOut)
  read()
  return () => {
    if (focusOutTimer) window.clearTimeout(focusOutTimer)
    vv?.removeEventListener('resize', onResize)
    window.removeEventListener('resize', onResize)
    document.removeEventListener('focusin', onFocusIn)
    document.removeEventListener('focusout', onFocusOut)
  }
}
