// 安卓原生式返回（v0.1.549）：应用内导航历史栈 + 浮层登记表。
//
// 背景：此前安卓端从未接管系统返回键，WebView 无页面历史，手势/按键一划
// 就直接退出应用（Ethan 548 真机实证）。本模块提供与原生应用一致的返回
// 语义——怎么进来的怎么退回去：
//   1) 有浮层（面板/抽屉/弹窗）开着 → 先关最顶层浮层；
//   2) 浮层关完 → 按视图历史栈逐级回退到上一个视图；
//   3) 栈空且已在根视图（助手页）→ 才允许退出应用。
// 历史栈与返回决策是纯函数（可单测）；浮层登记表是模块级单例，组件在
// 浮层打开时登记关闭回调、关闭时自动注销，App 层的 backButton 处理器
// 只问登记表与历史栈，不侵入各组件内部状态。
import { useEffect, useRef } from 'react'

export const NAV_ROOT_VIEW = 'ai'
const NAV_STACK_CAP = 50

export interface NavHistoryState {
  /** 回退栈：越靠后越新（栈顶 = 最近的上一个视图） */
  views: string[]
  /** 当前视图 */
  current: string
}

export function createNavHistory(current: string): NavHistoryState {
  return { views: [], current }
}

/** 视图级跳转入栈：把当前视图压栈后切到 next；同视图跳转不入栈。 */
export function navNavigate(state: NavHistoryState, next: string): NavHistoryState {
  if (next === state.current) return state
  const views = [...state.views, state.current]
  return { views: views.slice(-NAV_STACK_CAP), current: next }
}

/**
 * 弹栈：返回应回退到的视图并给出新状态。
 * 栈非空 → 弹栈顶；栈空但不在根视图（如深链直达子页）→ 回根视图；
 * 栈空且在根视图 → target=null（调用方据此退出应用）。
 */
export function navBack(state: NavHistoryState): { state: NavHistoryState; target: string | null } {
  if (state.views.length) {
    const target = state.views[state.views.length - 1]
    return { state: { views: state.views.slice(0, -1), current: target }, target }
  }
  if (state.current !== NAV_ROOT_VIEW) {
    return { state: { views: [], current: NAV_ROOT_VIEW }, target: NAV_ROOT_VIEW }
  }
  return { state, target: null }
}

export type BackAction =
  | { kind: 'overlay'; id: string }
  | { kind: 'view'; view: string }
  | { kind: 'exit' }

/** 一次返回键的决策：浮层优先于视图栈，视图栈优先于退出。 */
export function resolveBack(overlayIds: string[], hist: NavHistoryState): BackAction {
  if (overlayIds.length) return { kind: 'overlay', id: overlayIds[overlayIds.length - 1] }
  const { target } = navBack(hist)
  return target ? { kind: 'view', view: target } : { kind: 'exit' }
}

// ---------- 浮层登记表（运行时单例） ----------

interface OverlayEntry { id: string; close: () => void }
const overlayStack: OverlayEntry[] = []

/** 登记一个已打开的浮层；返回注销函数（浮层关闭时调用）。 */
export function registerOverlay(id: string, close: () => void): () => void {
  const entry: OverlayEntry = { id, close }
  overlayStack.push(entry)
  return () => {
    const i = overlayStack.indexOf(entry)
    if (i >= 0) overlayStack.splice(i, 1)
  }
}

export function overlayIds(): string[] {
  return overlayStack.map(e => e.id)
}

export function topOverlayId(): string | null {
  return overlayStack.length ? overlayStack[overlayStack.length - 1].id : null
}

/** 关闭最顶层浮层；有关闭成功返回 true，没有浮层返回 false。 */
export function closeTopOverlay(): boolean {
  const entry = overlayStack[overlayStack.length - 1]
  if (!entry) return false
  entry.close()
  return true
}

/** React 接线：open 为真时把浮层登记进返回栈，关闭/卸载时自动注销。 */
export function useOverlayRegistration(id: string, open: boolean, close: () => void): void {
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => {
    if (!open) return
    return registerOverlay(id, () => closeRef.current())
  }, [id, open])
}
