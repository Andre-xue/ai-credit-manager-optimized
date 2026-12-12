import { describe, expect, it } from 'vitest'
import {
  GLASS_SELECTOR, MAX_GLASS_SURFACES, glassPriority, isOversizedSurface, parseRadius,
  selectSurfaces, springStep, supportsWebGL2, type GlassRect,
} from './liquidGlass'

describe('liquidGlass 真折射层纯逻辑', () => {
  it('选择器只含小控件，大面与密数据区不进（593 巨框修复）', () => {
    expect(GLASS_SELECTOR).toContain('.jelly-toggle')
    expect(GLASS_SELECTOR).toContain('.bottom-nav')
    expect(GLASS_SELECTOR).not.toContain('.sidebar')
    expect(GLASS_SELECTOR).not.toContain('.modal')
    expect(GLASS_SELECTOR).not.toContain('.set-modal')
    expect(GLASS_SELECTOR).not.toContain('.ai-model-menu')
    expect(GLASS_SELECTOR).not.toContain('.cmdk-panel')
    expect(GLASS_SELECTOR).not.toContain('table')
    expect(GLASS_SELECTOR).not.toContain('task')
    expect(GLASS_SELECTOR).not.toContain('account-card')
  })

  it('大面判定：宽/高超视口 45% 且短边不薄才算大面，长薄条放行', () => {
    expect(isOversizedSurface(920, 760, 1440, 900)).toBe(true) // 设置弹窗
    expect(isOversizedSurface(240, 900, 1440, 900)).toBe(true) // 侧边栏
    expect(isOversizedSurface(390, 64, 430, 900)).toBe(false) // 手机底栏长薄条
    expect(isOversizedSurface(600, 40, 1440, 900)).toBe(false) // 标签条
    expect(isOversizedSurface(120, 36, 1440, 900)).toBe(false) // 主按钮
  })

  it('优先级：底栏/迷你窗标签 > 普通控件', () => {
    expect(glassPriority('bottom-nav phone-bottom-nav', false)).toBe(1)
    expect(glassPriority('', true)).toBe(1)
    expect(glassPriority('btn primary', false)).toBe(2)
    expect(glassPriority('jelly-toggle is-on', false)).toBe(2)
  })

  it('selectSurfaces 过滤零尺寸并按优先级截断', () => {
    const mk = (priority: number, w = 100): GlassRect => ({ x: 0, y: 0, w, h: 40, r: 12, priority })
    const many = Array.from({ length: 80 }, () => mk(2))
    many.push(mk(1), mk(1), mk(1, 0))
    many.push({ x: 0, y: 0, w: 920, h: 760, r: 26, priority: 1 }) // 大面应被滤掉
    const out = selectSurfaces(many, MAX_GLASS_SURFACES, { w: 1440, h: 900 })
    expect(out).toHaveLength(MAX_GLASS_SURFACES)
    expect(out[0].priority).toBe(1)
    expect(out[1].priority).toBe(1)
    expect(out.every((s) => s.w > 2 && s.w < 900)).toBe(true)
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
