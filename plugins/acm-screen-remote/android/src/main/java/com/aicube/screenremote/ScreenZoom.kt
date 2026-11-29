package com.aicube.screenremote

/**
 * 屏幕远程缩放纯数学（v0.1.568）——与 TS 侧 src/core/screenZoom.ts 同式镜像，
 * 改一处必须同步另一处（TS 侧有单测覆盖同式；本文件无 Android 依赖、可独立验算）。
 *
 * 模型：「区域」是壳给原生层的画面矩形，恒与画面同比例，fit（z=1）时画面
 * 恰好铺满区域。缩放态 = 倍率 z ∈ [0.5, 2] + 平移 pan（区域像素、相对居中位）。
 * 显示矩形 disp：尺寸 = 区域 × z，左上角 = 居中位 + pan。播放 View 就摆成
 * disp 大小、由裁剪容器（=区域）裁溢出：z>1 露中间一块、z<1 四周留黑。
 * 平移钳制保证：z<=1 画面不出区域、z>1 画面不露空白——任何态双击可回 z=1。
 */
object ScreenZoomMath {
    const val MIN = 0.5
    const val MAX = 2.0

    data class DispRect(val x: Double, val y: Double, val w: Double, val h: Double)
    data class Pan(val panX: Double, val panY: Double)
    data class Zoomed(val z: Double, val panX: Double, val panY: Double)

    fun clampZoom(z: Double): Double = z.coerceIn(MIN, MAX)

    /** 缩放后画面在区域坐标系中的显示矩形 */
    fun dispRect(areaW: Double, areaH: Double, z: Double, panX: Double, panY: Double): DispRect {
        val w = areaW * z
        val h = areaH * z
        return DispRect((areaW - w) / 2 + panX, (areaH - h) / 2 + panY, w, h)
    }

    /** 平移钳制：|pan| 不超过「显示尺寸与区域尺寸之差」的一半（z=1 时恒为 0） */
    fun clampPan(areaW: Double, areaH: Double, z: Double, panX: Double, panY: Double): Pan {
        val mx = kotlin.math.abs(areaW - areaW * z) / 2
        val my = kotlin.math.abs(areaH - areaH * z) / 2
        val norm = { v: Double -> if (v == 0.0) 0.0 else v }
        return Pan(norm(panX.coerceIn(-mx, mx)), norm(panY.coerceIn(-my, my)))
    }

    /**
     * 捏合变换：以上一帧焦点下的画面点为锚，锚点在新倍率下仍落在当前焦点处。
     * 焦点不动 = 定点缩放；焦点平移 = 画面跟手平移（双指拖动）。
     * prevFocal/focal 都是区域坐标；newZ 是目标倍率。
     */
    fun pinchTransform(
        areaW: Double, areaH: Double, z: Double, panX: Double, panY: Double,
        prevFocalX: Double, prevFocalY: Double, focalX: Double, focalY: Double, newZ: Double,
    ): Zoomed {
        val zc = clampZoom(newZ)
        val cur = dispRect(areaW, areaH, z, panX, panY)
        val pnx = (prevFocalX - cur.x) / cur.w
        val pny = (prevFocalY - cur.y) / cur.h
        val w2 = areaW * zc
        val h2 = areaH * zc
        val x2 = focalX - pnx * w2
        val y2 = focalY - pny * h2
        val pan = clampPan(areaW, areaH, zc, x2 - (areaW - w2) / 2, y2 - (areaH - h2) / 2)
        return Zoomed(zc, pan.panX, pan.panY)
    }

    /** 区域坐标 → 画面归一化坐标（不钳制；发送前由会话层钳 0..1） */
    fun containerPointToFrame(
        areaW: Double, areaH: Double, z: Double, panX: Double, panY: Double,
        cx: Double, cy: Double,
    ): Pair<Double, Double> {
        val d = dispRect(areaW, areaH, z, panX, panY)
        return Pair((cx - d.x) / d.w, (cy - d.y) / d.h)
    }
}
