import { describe, it, expect, vi } from 'vitest'
import {
  keyboardVisibleFromSignals, createKeyboardTracker,
  KEYBOARD_MIN_DROP_PX, KEYBOARD_MAX_RATIO,
} from './keyboardVisibility'

describe('keyboardVisibleFromSignals（v0.1.564 双信号与门）', () => {
  it('聚焦 + 高度大跌 → 键盘可见', () => {
    expect(keyboardVisibleFromSignals({ viewportH: 500, baselineH: 844, editableFocused: true })).toBe(true)
  })
  it('高度大跌但没聚焦 → 不算（旋转/工具栏变化不误判）', () => {
    expect(keyboardVisibleFromSignals({ viewportH: 500, baselineH: 844, editableFocused: false })).toBe(false)
  })
  it('聚焦但高度没变 → 不算（外接键盘/语音输入不误判）', () => {
    expect(keyboardVisibleFromSignals({ viewportH: 844, baselineH: 844, editableFocused: true })).toBe(false)
  })
  it('聚焦 + 小幅下降（工具栏伸缩级）→ 不算', () => {
    expect(keyboardVisibleFromSignals({ viewportH: 844 - KEYBOARD_MIN_DROP_PX + 1, baselineH: 844, editableFocused: true })).toBe(false)
  })
  it('聚焦 + 刚好达到双阈值 → 可见', () => {
    const base = 1000
    const h = Math.floor(base * KEYBOARD_MAX_RATIO)
    expect(base - h).toBeGreaterThanOrEqual(KEYBOARD_MIN_DROP_PX)
    expect(keyboardVisibleFromSignals({ viewportH: h, baselineH: base, editableFocused: true })).toBe(true)
  })
  it('基线/高度非法（0）→ 不可见，不抛错', () => {
    expect(keyboardVisibleFromSignals({ viewportH: 0, baselineH: 0, editableFocused: true })).toBe(false)
    expect(keyboardVisibleFromSignals({ viewportH: 500, baselineH: 0, editableFocused: true })).toBe(false)
  })
})

describe('createKeyboardTracker（只在翻转时回调 + 基线只增）', () => {
  it('聚焦后高度跌落 → 回调 true 一次；继续变小不重复回调；恢复 → 回调 false', () => {
    const cb = vi.fn()
    const tr = createKeyboardTracker(cb)
    tr.update({ viewportH: 844, editableFocused: false })
    tr.update({ viewportH: 844, editableFocused: true })
    expect(cb).not.toHaveBeenCalled()
    tr.update({ viewportH: 520, editableFocused: true })
    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb).toHaveBeenLastCalledWith(true)
    expect(tr.visible).toBe(true)
    tr.update({ viewportH: 480, editableFocused: true })
    expect(cb).toHaveBeenCalledTimes(1)
    tr.update({ viewportH: 844, editableFocused: true })
    expect(cb).toHaveBeenCalledTimes(2)
    expect(cb).toHaveBeenLastCalledWith(false)
    expect(tr.visible).toBe(false)
  })
  it('失焦立即收起判定（高度未恢复也按不可见）', () => {
    const cb = vi.fn()
    const tr = createKeyboardTracker(cb)
    tr.update({ viewportH: 844, editableFocused: true })
    tr.update({ viewportH: 500, editableFocused: true })
    expect(tr.visible).toBe(true)
    tr.update({ viewportH: 500, editableFocused: false })
    expect(tr.visible).toBe(false)
    expect(cb).toHaveBeenLastCalledWith(false)
  })
  it('见过更高视口后基线抬升，后续按新基线判定', () => {
    const cb = vi.fn()
    const tr = createKeyboardTracker(cb)
    tr.update({ viewportH: 700, editableFocused: false })
    expect(tr.baseline).toBe(700)
    tr.update({ viewportH: 900, editableFocused: false })
    expect(tr.baseline).toBe(900)
    // 相对旧基线 700 不算跌、相对新基线 900 跌 320 → 可见
    tr.update({ viewportH: 580, editableFocused: true })
    expect(tr.visible).toBe(true)
  })
})
