import { describe, it, expect } from 'vitest'
import {
  createNavHistory, navNavigate, navBack, resolveBack,
  registerOverlay, closeTopOverlay, topOverlayId, overlayIds,
} from './navBack'

describe('navBack 视图历史栈', () => {
  it('入栈：切页把当前视图压栈，同视图跳转不入栈', () => {
    let s = createNavHistory('ai')
    s = navNavigate(s, 'more')
    expect(s).toEqual({ views: ['ai'], current: 'more' })
    s = navNavigate(s, 'keys')
    expect(s).toEqual({ views: ['ai', 'more'], current: 'keys' })
    const same = navNavigate(s, 'keys')
    expect(same.views).toEqual(['ai', 'more'])
    expect(same.current).toBe('keys')
  })

  it('弹栈：按入栈逆序逐级回退，怎么进来怎么退回去', () => {
    let s = createNavHistory('ai')
    s = navNavigate(s, 'dashboard')
    s = navNavigate(s, 'checkin')
    const b1 = navBack(s)
    expect(b1.target).toBe('dashboard')
    const b2 = navBack(b1.state)
    expect(b2.target).toBe('ai')
    expect(b2.state.views).toEqual([])
  })

  it('栈空：在根视图返回 null（可退出）；不在根视图先回根视图', () => {
    const atRoot = navBack(createNavHistory('ai'))
    expect(atRoot.target).toBeNull()
    const deepLinked = navBack(createNavHistory('keys'))
    expect(deepLinked.target).toBe('ai')
    expect(deepLinked.state.current).toBe('ai')
  })

  it('栈深封顶：连续跳转不会无限增长', () => {
    let s = createNavHistory('ai')
    for (let i = 0; i < 80; i++) s = navNavigate(s, i % 2 ? 'more' : 'keys')
    expect(s.views.length).toBeLessThanOrEqual(50)
  })
})

describe('navBack 返回决策', () => {
  it('浮层优先：有浮层时先关最顶层浮层，不动视图栈', () => {
    let s = createNavHistory('ai')
    s = navNavigate(s, 'keys')
    const a = resolveBack(['settings', 'keys-filter'], s)
    expect(a).toEqual({ kind: 'overlay', id: 'keys-filter' })
  })

  it('浮层关完才弹视图栈；栈空且在根视图才退出', () => {
    let s = createNavHistory('ai')
    s = navNavigate(s, 'more')
    expect(resolveBack([], s)).toEqual({ kind: 'view', view: 'ai' })
    expect(resolveBack([], createNavHistory('ai'))).toEqual({ kind: 'exit' })
    expect(resolveBack([], createNavHistory('usage'))).toEqual({ kind: 'view', view: 'ai' })
  })
})

describe('navBack 浮层登记表', () => {
  it('登记/注销/关顶层按后进先出', () => {
    const closed: string[] = []
    const un1 = registerOverlay('a', () => closed.push('a'))
    const un2 = registerOverlay('b', () => closed.push('b'))
    expect(topOverlayId()).toBe('b')
    expect(closeTopOverlay()).toBe(true)
    expect(closed).toEqual(['b'])
    un2()
    expect(topOverlayId()).toBe('a')
    un1()
    expect(overlayIds()).toEqual([])
    expect(closeTopOverlay()).toBe(false)
  })
})
