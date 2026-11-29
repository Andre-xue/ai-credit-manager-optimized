// 悬浮弹窗几何（v0.1.541）：夹回可视区是防溢出的硬口径，单独锁死
import { describe, it, expect, beforeEach } from 'vitest'
import {
  clampModelPopGeom, defaultModelPopGeom,
  loadModelPopGeom, saveModelPopGeom, clearModelPopGeom,
  loadModelPopPrefs, saveModelPopPrefs,
} from './modelPopGeom'

class MemStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}
;(globalThis as any).localStorage = new MemStorage()

beforeEach(() => { localStorage.clear() })

describe('clampModelPopGeom', () => {
  it('正常几何原样通过', () => {
    expect(clampModelPopGeom({ x: 100, y: 80, w: 700, h: 500 }, 1280, 800)).toEqual({ x: 100, y: 80, w: 700, h: 500 })
  })

  it('小窗口高度下：记忆位置在屏幕外也要整体夹回可视区', () => {
    // 曾在大窗口拖到右下角，换到 900×420 的小窗口恢复
    const g = clampModelPopGeom({ x: 1100, y: 600, w: 780, h: 540 }, 900, 420)
    expect(g.x + g.w).toBeLessThanOrEqual(900 - 8)
    expect(g.y + g.h).toBeLessThanOrEqual(420 - 8)
    expect(g.x).toBeGreaterThanOrEqual(8)
    expect(g.y).toBeGreaterThanOrEqual(8)
    expect(g.h).toBeLessThanOrEqual(420 - 16)
  })

  it('存下的过窄宽度恢复时被最小宽度夹住（542：头部两行装得下）', () => {
    // 541 时期折叠态存下/算出的 276 窄宽，恢复时不得小于 POP_MIN_W
    const g = clampModelPopGeom({ x: 100, y: 80, w: 276, h: 500 }, 1280, 800)
    expect(g.w).toBe(360)
  })

  it('负坐标与过小尺寸被托底', () => {
    const g = clampModelPopGeom({ x: -50, y: -20, w: 100, h: 100 }, 1280, 800)
    expect(g).toEqual({ x: 8, y: 8, w: 360, h: 300 })
  })
})

describe('defaultModelPopGeom', () => {
  it('默认几何完整落在可视区内', () => {
    const g = defaultModelPopGeom(1024, 500)
    expect(g.x).toBeGreaterThanOrEqual(8)
    expect(g.y).toBeGreaterThanOrEqual(8)
    expect(g.x + g.w).toBeLessThanOrEqual(1024 - 8)
    expect(g.y + g.h).toBeLessThanOrEqual(500 - 8)
  })
})

describe('存储往返', () => {
  it('几何存/读/清；坏数据读出 null', () => {
    saveModelPopGeom({ x: 1, y: 2, w: 700, h: 500 })
    expect(loadModelPopGeom()).toEqual({ x: 1, y: 2, w: 700, h: 500 })
    clearModelPopGeom()
    expect(loadModelPopGeom()).toBeNull()
    localStorage.setItem('acm.aiModelPop.geom.v1', '{"x":"a"}')
    expect(loadModelPopGeom()).toBeNull()
  })

  it('偏好（置顶/两列折叠）存读往返，缺省全 false', () => {
    expect(loadModelPopPrefs()).toEqual({ pin: false, plat: false, model: false })
    saveModelPopPrefs({ pin: true, plat: true, model: false })
    expect(loadModelPopPrefs()).toEqual({ pin: true, plat: true, model: false })
  })
})
