import { describe, expect, it } from 'vitest'
import {
  GLASS_SELECTOR, MAX_GLASS_SURFACES, glassPriority, parseRadius,
  selectSurfaces, springStep, supportsWebGL2, type GlassRect,
} from './liquidGlass'

describe('liquidGlass 真折射层纯逻辑', () => {
  it('选择器只含指定控件，不含密数据区', () => {
    expect(GLASS_SELECTOR).toContain('.sidebar')
    expect(GLASS_SELECTOR).toContain('.jelly-toggle')
    expect(GLASS_SELECTOR).toContain('.bottom-nav')
    expect(GLASS_SELECTOR).not.toContain('table')
    expect(GLASS_SELECTOR).not.toContain('task')
    expect(GLASS_SELECTOR).not.toContain('account-card')
  })

  it('优先级：弹窗 > 底栏/侧边栏/迷你窗标签 > 普通控件', () => {
    expect(glassPriority('modal', false)).toBe(0)
    expect(glassPriority('bottom-nav phone-bottom-nav', false)).toBe(1)
    expect(glassPriority('sidebar', false)).toBe(1)
    expect(glassPriority('', true)).toBe(1)
    expect(glassPriority('btn primary', false)).toBe(2)
    expect(glassPriority('jelly-toggle is-on', false)).toBe(2)
  })

  it('selectSurfaces 过滤零尺寸并按优先级截断', () => {
    const mk = (priority: number, w = 100): GlassRect => ({ x: 0, y: 0, w, h: 40, r: 12, priority })
    const many = Array.from({ length: 80 }, () => mk(2))
    many.push(mk(0), mk(1), mk(0, 0))
    const out = selectSurfaces(many)
    expect(out).toHaveLength(MAX_GLASS_SURFACES)
    expect(out[0].priority).toBe(0)
    expect(out[1].priority).toBe(1)
    expect(out.every((s) => s.w > 2)).toBe(true)
  })

  it('弹簧收敛到目标，reduced-motion 直接落点', () => {
    let pos = 0
    let vel = 0
    let settled = false
    for (let i = 0; i < 240 && !settled; i++) {
      const s = springStep(pos, vel, 1, 1 / 60)
      pos = s.pos; vel = s.vel; settled = s.settled
    }
    expect(settled).toBe(true)
    expect(pos).toBe(1)
    expect(springStep(0, 5, 1, 1 / 60, 260, 22, true)).toEqual({ pos: 1, vel: 0, settled: true })
  })

  it('WebGL2 探测失败回落，不抛错', () => {
    expect(supportsWebGL2(() => ({ getContext: () => ({}) }))).toBe(true)
    expect(supportsWebGL2(() => ({ getContext: () => null }))).toBe(false)
    expect(supportsWebGL2(() => null)).toBe(false)
    expect(supportsWebGL2(() => { throw new Error('no gl') })).toBe(false)
  })

  it('圆角解析夹到半高，非法值回落', () => {
    expect(parseRadius('18px', 80)).toBe(18)
    expect(parseRadius('999px', 40)).toBe(20)
    expect(parseRadius('', 40)).toBe(14)
    expect(parseRadius('abc', 20)).toBe(10)
  })
})
