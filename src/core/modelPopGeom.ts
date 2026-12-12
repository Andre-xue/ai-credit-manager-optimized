// 模型选择悬浮弹窗的几何/偏好（v0.1.541，仅本机）：位置与尺寸、置顶、
// 左右两列折叠态都只存本机 localStorage，不云同步。
export interface ModelPopGeom { x: number; y: number; w: number; h: number }
export const POP_GEOM_KEY = 'acm.aiModelPop.geom.v1'
export const POP_PREFS_KEY = 'acm.aiModelPop.prefs.v1'

/**
 * 窗体最小宽度（v0.1.542）：头部两行（类型标签条、搜索框+推理分段控件 178px）
 * 在任何状态下都要完整装得下——541 版折叠窄宽 276px 时推理控件被挤出右
 * 框线、标签条截断（Ethan 录屏实证）。头部所需 ≈ 内边距 24 + 边框 2 +
 * 搜索框可收缩下限 ~120 + 间距 8 + 推理 178 ≈ 332，取 360 留余量。
 * 折叠态宽度与几何恢复下限都以此为准。
 */
export const POP_MIN_W = 360

/** 夹回可视区：尺寸封顶在视口内、位置不许出界（恢复记忆位置时也走这里） */
export function clampModelPopGeom(g: ModelPopGeom, vw: number, vh: number): ModelPopGeom {
  const w = Math.min(Math.max(g.w, POP_MIN_W), Math.max(POP_MIN_W, vw - 16))
  const h = Math.min(Math.max(g.h, 300), Math.max(300, vh - 16))
  const x = Math.min(Math.max(g.x, 8), Math.max(8, vw - w - 8))
  const y = Math.min(Math.max(g.y, 8), Math.max(8, vh - h - 8))
  return { x, y, w, h }
}

/** 默认位置：输入框上方、水平居中（复位/首次打开用） */
export function defaultModelPopGeom(vw: number, vh: number): ModelPopGeom {
  const w = Math.min(780, vw - 16)
  const h = Math.min(540, vh - 110)
  return clampModelPopGeom({ x: Math.round((vw - w) / 2), y: Math.max(8, vh - h - 148), w, h }, vw, vh)
}

export function loadModelPopGeom(): ModelPopGeom | null {
  try {
    const raw = localStorage.getItem(POP_GEOM_KEY)
    if (!raw) return null
    const g = JSON.parse(raw) as ModelPopGeom
    if (![g?.x, g?.y, g?.w, g?.h].every(v => typeof v === 'number' && Number.isFinite(v))) return null
    return g
  } catch { return null }
}

export function saveModelPopGeom(g: ModelPopGeom): void {
  try { localStorage.setItem(POP_GEOM_KEY, JSON.stringify(g)) } catch { /* 忽略 */ }
}

export function clearModelPopGeom(): void {
  try { localStorage.removeItem(POP_GEOM_KEY) } catch { /* 忽略 */ }
}

export interface ModelPopPrefs { pin: boolean; plat: boolean; model: boolean }
export function loadModelPopPrefs(): ModelPopPrefs {
  try {
    const raw = localStorage.getItem(POP_PREFS_KEY)
    if (!raw) return { pin: false, plat: false, model: false }
    const p = JSON.parse(raw) as Partial<ModelPopPrefs>
    return { pin: !!p.pin, plat: !!p.plat, model: !!p.model }
  } catch { return { pin: false, plat: false, model: false } }
}

export function saveModelPopPrefs(p: ModelPopPrefs): void {
  try { localStorage.setItem(POP_PREFS_KEY, JSON.stringify(p)) } catch { /* 忽略 */ }
}

/** v0.1.604：点把手展开侧边栏后弹窗自动右移——左缘贴侧边栏右缘+12 间距，
 * 超出视口 clamp；弹窗保持打开与选中状态（不许被点外关闭逻辑关掉）。 */
export function popGeomAfterSidebarRestore(g: ModelPopGeom, sidebarW: number, vw: number, vh: number): ModelPopGeom {
  return clampModelPopGeom({ ...g, x: Math.max(g.x, sidebarW + 12) }, vw, vh)
}
