package com.aicube.screenremote

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.graphics.SurfaceTexture
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * 屏幕远程原生层（v0.1.546，v0.1.558 修闪退，v0.1.568 二期）：在 WebView 之上
 * 叠一层原生画面（MediaCodec 硬解），触摸在原生层拦截后经加密长连接回传。
 * 网页层只负责会话建立与 UI，逐帧数据不经过 WebView。
 *
 * v0.1.558 闪退根因（勿重蹈）：Capacitor 8 的 WebView 父容器是
 * CoordinatorLayout，把 FrameLayout.LayoutParams 直接赋给它的子 View 会在
 * 布局时强转抛 ClassCastException。定位一律用 MarginLayoutParams 新增（父
 * 容器 addView 时按自身类型安全转换）、已有参数原地改字段；全部入口与
 * posted 任务都 try/catch 兜底，失败经 screenState 事件回人话错误。
 *
 * v0.1.568 结构变更（横屏全屏 + 双指缩放）：
 * - SurfaceView 换 TextureView 并套一层裁剪容器（FrameLayout = 壳给的区
 *   域）：SurfaceView 的内容铺满自身、无「视图内裁剪」能力，做不了卡片内
 *   缩放；TextureView 是普通 View，缩放靠把播放 View 摆成显示矩形大小、
 *   由容器裁掉溢出（z>1 露中间、z<1 留黑边），数学见 ScreenZoomMath。
 * - 手势分工在本层：双指永远本地缩放（ScaleGestureDetector + pinch 锚点
 *   变换）；仅观看时单指拖动 = 平移、双击 = 复位；控制时单指照常发 Mac
 *   （坐标按当前缩放逆变换——播放 View 本地坐标 / 视图尺寸即画面归一化，
 *   与缩放态无关，见 routeSingleTouch 的映射）；控制且已放大时点按先扣住
 *   一个双击窗口，双击则复位缩放、不把两次点按误发成 Mac 双击。
 * - 画面右下角的 ⛶ 全屏按钮长在本层（DOM 盖不住原生画面层）：点击经
 *   screenChrome 事件回壳进入横屏全屏；缩放倍率经 screenZoom 事件回壳。
 * v0.1.578：横屏工具条改本层悬浮条覆盖画面顶部（setFsChrome 同步文案、
 * screenChrome 回传点击）——旧 DOM 工具条排在画面上方占高，fitRect 被
 * 剩余高度卡住、画面缩成中间一条；悬浮条不占布局，画面铺满全屏高度。
 */
@CapacitorPlugin(name = "ScreenRemote")
class ScreenRemotePlugin : Plugin() {

    private var container: FrameLayout? = null
    private var textureView: TextureView? = null
    private var chromeButton: ImageButton? = null
    // v0.1.578 横屏悬浮工具条（覆盖画面顶部）：DOM 工具条盖不住原生画面层，
    // 且排在画面上方占高会把 fitRect 卡矮——工具条改长在本层、画面铺满全屏
    private var fsBar: LinearLayout? = null
    private var fsStatsText: TextView? = null
    private var fsResetBtn: Button? = null
    private var fsModeBtn: Button? = null
    private var fsKbBtn: Button? = null
    private var session: ScreenSession? = null
    private var textureSurface: Surface? = null

    // 区域（父容器像素，show() 给定）与流信息（startSession 给定）
    private var baseX = 0
    private var baseY = 0
    private var baseW = 0
    private var baseH = 0
    private var streamW = 0
    private var streamH = 0
    private var controlAllowed = true
    private var chromeEnabled = false

    // 缩放态（区域像素口径，与 ScreenZoomMath 同式）
    private var zoomScale = 1.0
    private var zoomPanX = 0.0
    private var zoomPanY = 0.0
    private var lastZoomNotified = 1.0

    private val mainHandler = Handler(Looper.getMainLooper())

    // 手势状态
    private var scaleDetector: ScaleGestureDetector? = null
    private var viewGestureDetector: GestureDetector? = null
    private var pinching = false
    private var swallowRest = false
    private var lastFocusAreaX = 0.0
    private var lastFocusAreaY = 0.0
    // 控制模式已放大时的点按仲裁：扣住点按等双击窗口
    private var heldDown: Pair<Float, Float>? = null
    private var heldUp: Pair<Float, Float>? = null
    private var heldDragging = false
    private var secondTapSwallow = false
    private var flushRunnable: Runnable? = null

    private fun notifyError(message: String) {
        try {
            val obj = JSObject()
            obj.put("state", "error")
            obj.put("message", message)
            notifyListeners("screenState", obj)
        } catch (_: Exception) { /* 通知失败也不能再抛 */ }
    }

    private fun notifyZoom() {
        try {
            val obj = JSObject()
            obj.put("scale", zoomScale)
            notifyListeners("screenZoom", obj)
        } catch (_: Exception) { /* 忽略 */ }
    }

    // ---------- 会话 ----------

    /** 631 插件探活：JS 连接前先确认插件已注册且响应 */
    @PluginMethod
    fun probe(call: PluginCall) {
        try {
            val obj = JSObject()
            obj.put("ok", true)
            obj.put("sessionActive", session != null)
            call.resolve(obj)
        } catch (e: Exception) {
            call.reject("插件探活失败：${e.message ?: "未知原因"}")
        }
    }

    @PluginMethod
    fun startSession(call: PluginCall) {
        try {
            val addr = call.getString("addr") ?: run { call.reject("缺少 Mac 地址"); return }
            val port = call.getInt("port") ?: 18923
            val deviceId = call.getString("deviceId") ?: run { call.reject("缺少设备 id"); return }
            val token = call.getString("token") ?: ""
            // 704：握手证明（HMAC，JS 侧算好）；有证明时令牌本体不上线
            val proof = call.getString("proof") ?: ""
            val proofTs = call.getLong("ts") ?: 0L
            // 711：TLS 指纹钉扎（空 = 旧版 Mac 明文兼容）
            val tlsFingerprint = call.getString("tlsFingerprint") ?: ""
            if (token.isEmpty() && proof.isEmpty()) { call.reject("缺少设备令牌"); return }
            val keyB64 = call.getString("keyB64") ?: run { call.reject("缺少会话密钥"); return }
            val key = try {
                Base64.decode(keyB64, Base64.DEFAULT)
            } catch (e: Exception) {
                call.reject("会话密钥格式不对"); return
            }
            if (key.size != 32) { call.reject("会话密钥长度不对"); return }
            val control = call.getBoolean("controlAllowed") ?: true
            val width = call.getInt("width") ?: 0
            val height = call.getInt("height") ?: 0

            controlAllowed = control
            streamW = width
            streamH = height
            resetZoomState()
            // 新流尺寸下重设纹理缓冲尺寸（视图操作须回 UI 线程）
            bridge.webView.post {
                try {
                    if (streamW > 0 && streamH > 0) {
                        textureView?.surfaceTexture?.setDefaultBufferSize(streamW, streamH)
                    }
                } catch (_: Exception) { /* 忽略 */ }
            }

            session?.stop()
            val s = ScreenSession(
                addr = addr, port = port, deviceId = deviceId, token = token, proof = proof, proofTs = proofTs,
                tlsFingerprint = tlsFingerprint,
                key = key, controlAllowedInit = control,
                streamWidth = width, streamHeight = height, wifiNetwork = findWifiNetwork(),
                onState = { state, message ->
                    try {
                        val obj = JSObject()
                        obj.put("state", state)
                        if (message != null) obj.put("message", message)
                        notifyListeners("screenState", obj)
                    } catch (_: Exception) { /* 忽略 */ }
                },
                onMessage = { text ->
                    try {
                        val obj = JSObject()
                        obj.put("json", text)
                        notifyListeners("screenMessage", obj)
                    } catch (_: Exception) { /* 忽略 */ }
                },
                onDiag = { d ->
                    try {
                        val obj = JSObject()
                        obj.put("stage", d.stage)
                        obj.put("framesReceived", d.framesReceived)
                        obj.put("keyframes", d.keyframes)
                        obj.put("framesDecoded", d.framesDecoded)
                        obj.put("firstFrame", d.firstFrameAtMs > 0)
                        obj.put("surfaceAttached", d.surfaceAttached)
                        obj.put("codecConfigured", d.codecConfigured)
                        if (d.decodeError != null) obj.put("decodeError", d.decodeError)
                        obj.put("viewWidth", baseW)
                        obj.put("viewHeight", baseH)
                        obj.put("viewVisible", container?.visibility == View.VISIBLE)
                        notifyListeners("screenDiag", obj)
                    } catch (_: Exception) { /* 忽略 */ }
                },
                onStats = { st ->
                    try {
                        val obj = JSObject()
                        obj.put("fps", st.fps)
                        obj.put("bitrateKbps", st.bitrateKbps)
                        obj.put("width", st.width)
                        obj.put("height", st.height)
                        obj.put("rttMs", st.rttMs)
                        notifyListeners("screenStats", obj)
                    } catch (_: Exception) { /* 忽略 */ }
                },
            )
            session = s
            s.emitDiag() // session-created 段即时回报（631）
            textureSurface?.let { s.attachSurface(it) }
            s.start()
            call.resolve()
        } catch (e: Exception) {
            call.reject("画面会话启动失败：${e.message ?: "未知原因"}")
        }
    }

    @PluginMethod
    fun stopSession(call: PluginCall) {
        try {
            session?.stop()
            session = null
            call.resolve()
        } catch (e: Exception) {
            // 停会话失败不许拖垮进程：当作已停处理
            session = null
            call.resolve()
        }
    }

    // ---------- 原生画面层定位 ----------

    @PluginMethod
    fun show(call: PluginCall) {
        try {
            val x = call.getDouble("x") ?: 0.0
            val y = call.getDouble("y") ?: 0.0
            val w = call.getDouble("width") ?: 0.0
            val h = call.getDouble("height") ?: 0.0
            chromeEnabled = call.getBoolean("chrome") ?: false
            // 不用 Plugin.activity：Capacitor 8 里它的类型是 AppCompatActivity，
            // 插件 classpath 没有 appcompat 会编译失败。改走 WebView 贴回 UI 线程、
            // 画面层挂 WebView 父容器。
            val webView = bridge.webView
            webView.post {
                try {
                    val fl = ensureViews()
                    val density = webView.resources.displayMetrics.density
                    baseX = (x * density).toInt()
                    baseY = (y * density).toInt()
                    baseW = (w * density).toInt().coerceAtLeast(1)
                    baseH = (h * density).toInt().coerceAtLeast(1)
                    positionContainer(fl, baseX, baseY, baseW, baseH)
                    fl.visibility = View.VISIBLE
                    fl.bringToFront()
                    applyZoom(notify = false)
                    updateChromeVisibility()
                    try {
                        val sess = session
                        if (sess != null) sess.emitDiag() else {
                            val obj = JSObject()
                            obj.put("stage", "no-session")
                            obj.put("framesReceived", 0)
                            obj.put("keyframes", 0)
                            obj.put("framesDecoded", 0)
                            obj.put("firstFrame", false)
                            obj.put("surfaceAttached", textureSurface != null)
                            obj.put("codecConfigured", false)
                            obj.put("viewWidth", baseW)
                            obj.put("viewHeight", baseH)
                            obj.put("viewVisible", true)
                            notifyListeners("screenDiag", obj)
                        }
                    } catch (_: Exception) {}
                } catch (e: Exception) {
                    notifyError("画面层打开失败：${e.message ?: "未知原因"}")
                }
            }
            call.resolve()
        } catch (e: Exception) {
            call.reject("画面层打开失败：${e.message ?: "未知原因"}")
        }
    }

    @PluginMethod
    fun hide(call: PluginCall) {
        try {
            bridge.webView.post {
                try {
                    cancelHeldTap()
                    container?.visibility = View.GONE
                    chromeButton?.visibility = View.GONE
                } catch (_: Exception) { /* 忽略 */ }
            }
            call.resolve()
        } catch (_: Exception) {
            call.resolve()
        }
    }

    /**
     * 把裁剪容器定位到 (x, y, w, h)（像素）。父容器是 CoordinatorLayout：
     * 新增时用 MarginLayoutParams（addView 内部会按父容器类型安全转换并
     * 保留边距）；已挂载时只原地改现有参数对象的字段——绝不把一种
     * LayoutParams 直接赋给另一种父容器的子 View（v0.1.558 闪退根因）。
     */
    private fun positionContainer(fl: FrameLayout, x: Int, y: Int, w: Int, h: Int) {
        val cur = fl.layoutParams
        if (fl.parent == null) {
            val parent = bridge.webView.parent as? ViewGroup ?: return
            val lp = ViewGroup.MarginLayoutParams(w, h)
            lp.leftMargin = x
            lp.topMargin = y
            parent.addView(fl, lp)
            return
        }
        if (cur is ViewGroup.MarginLayoutParams) {
            cur.width = w
            cur.height = h
            cur.leftMargin = x
            cur.topMargin = y
            fl.layoutParams = cur // 同一对象回填，仅触发重新布局
        } else if (cur != null) {
            cur.width = w
            cur.height = h
            fl.requestLayout()
        }
    }

    private fun ensureViews(): FrameLayout {
        container?.let { return it }
        val ctx = bridge.context
        val density = ctx.resources.displayMetrics.density
        val fl = FrameLayout(ctx)
        fl.setBackgroundColor(Color.BLACK)

        val tv = TextureView(ctx)
        tv.isOpaque = true
        tv.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(st: SurfaceTexture, width: Int, height: Int) {
                try {
                    if (streamW > 0 && streamH > 0) st.setDefaultBufferSize(streamW, streamH)
                    val surf = Surface(st)
                    textureSurface = surf
                    try { session?.attachSurface(surf) } catch (_: Exception) { /* 会话层自理 */ }
                    applyZoom(notify = false)
                } catch (_: Exception) { /* 忽略 */ }
            }

            override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, width: Int, height: Int) {}

            override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean {
                try { session?.detachSurface() } catch (_: Exception) { /* 会话层自理 */ }
                try { textureSurface?.release() } catch (_: Exception) { /* 忽略 */ }
                textureSurface = null
                return true
            }

            override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}
        }
        installTouch(tv)
        fl.addView(tv, FrameLayout.LayoutParams(1, 1))
        textureView = tv

        // 画面右下角 ⛶ 全屏按钮（原生层）：半透明深色圆角底 + 白色展开图标
        val btn = ImageButton(ctx)
        val bg = GradientDrawable()
        bg.shape = GradientDrawable.RECTANGLE
        bg.cornerRadius = 10f * density
        bg.setColor(Color.argb(150, 14, 14, 18))
        btn.background = bg
        try {
            btn.setImageResource(R.drawable.ic_screen_expand)
        } catch (_: Exception) { /* 图标缺失时按钮仍可点（壳里另有旋转自动全屏兜底） */ }
        btn.contentDescription = "横屏全屏"
        btn.setPadding((8 * density).toInt(), (8 * density).toInt(), (8 * density).toInt(), (8 * density).toInt())
        btn.setOnClickListener {
            try {
                val obj = JSObject()
                obj.put("action", "enterFullscreen")
                notifyListeners("screenChrome", obj)
            } catch (_: Exception) { /* 忽略 */ }
        }
        val blp = FrameLayout.LayoutParams((40 * density).toInt(), (40 * density).toInt())
        blp.gravity = Gravity.BOTTOM or Gravity.END
        val m = (8 * density).toInt()
        blp.setMargins(0, 0, m, m)
        btn.visibility = View.GONE
        fl.addView(btn, blp)
        chromeButton = btn

        // v0.1.578 横屏悬浮工具条：半透明深色条覆盖画面顶部（不占布局高度，
        // 画面按全屏高适配）；按钮点击经 screenChrome 事件回壳执行，文案与
        // 显隐由壳经 setFsChrome 同步。条本身不吃触摸（空白处落回画面层），
        // 只有按钮消费点击。
        val bar = LinearLayout(ctx)
        bar.orientation = LinearLayout.HORIZONTAL
        bar.gravity = Gravity.CENTER_VERTICAL
        bar.setBackgroundColor(Color.argb(170, 8, 8, 12))
        val padH = (8 * density).toInt()
        bar.setPadding(padH, 0, padH, 0)
        fun barButton(text: String, action: String, color: Int = Color.WHITE): Button {
            val b = Button(ctx)
            b.text = text
            b.textSize = 13f
            b.setTextColor(color)
            b.setBackgroundColor(Color.TRANSPARENT)
            b.stateListAnimator = null
            b.minWidth = 0
            b.minimumWidth = 0
            b.setPadding((8 * density).toInt(), 0, (8 * density).toInt(), 0)
            b.setOnClickListener {
                try {
                    val obj = JSObject()
                    obj.put("action", action)
                    notifyListeners("screenChrome", obj)
                } catch (_: Exception) { /* 忽略 */ }
            }
            return b
        }
        bar.addView(barButton("退出横屏", "exitFullscreen"))
        val statsTv = TextView(ctx)
        statsTv.textSize = 11f
        statsTv.setTextColor(Color.rgb(207, 211, 220))
        statsTv.isSingleLine = true
        statsTv.ellipsize = android.text.TextUtils.TruncateAt.END
        val statsLp = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        bar.addView(statsTv, statsLp)
        fsStatsText = statsTv
        val resetBtn = barButton("复位缩放", "resetZoom")
        resetBtn.visibility = View.GONE
        bar.addView(resetBtn)
        fsResetBtn = resetBtn
        val modeBtn = barButton("触控", "toggleMode")
        bar.addView(modeBtn)
        fsModeBtn = modeBtn
        val kbBtn = barButton("键盘", "toggleKeyboard")
        bar.addView(kbBtn)
        fsKbBtn = kbBtn
        bar.addView(barButton("断开", "disconnect", Color.rgb(255, 180, 180)))
        val barLp = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, (44 * density).toInt(),
        )
        barLp.gravity = Gravity.TOP
        bar.visibility = View.GONE
        fl.addView(bar, barLp)
        fsBar = bar

        val parent = bridge.webView.parent as? ViewGroup
        parent?.addView(fl, ViewGroup.MarginLayoutParams(1, 1))
        container = fl
        return fl
    }

    private fun updateChromeVisibility() {
        val btn = chromeButton ?: return
        btn.visibility = if (chromeEnabled && container?.visibility == View.VISIBLE) View.VISIBLE else View.GONE
    }

    // ---------- 缩放 ----------

    private fun resetZoomState() {
        zoomScale = 1.0
        zoomPanX = 0.0
        zoomPanY = 0.0
        lastZoomNotified = 1.0
    }

    /** 把播放 View 摆成当前缩放态的显示矩形（容器内 FrameLayout 参数，原点可为负） */
    private fun applyZoom(notify: Boolean) {
        val tv = textureView ?: return
        if (baseW <= 0 || baseH <= 0) return
        val d = ScreenZoomMath.dispRect(
            baseW.toDouble(), baseH.toDouble(), zoomScale, zoomPanX, zoomPanY,
        )
        val cur = tv.layoutParams
        val lp = if (cur is FrameLayout.LayoutParams) cur else FrameLayout.LayoutParams(1, 1)
        lp.width = d.w.toInt().coerceAtLeast(1)
        lp.height = d.h.toInt().coerceAtLeast(1)
        lp.leftMargin = d.x.toInt()
        lp.topMargin = d.y.toInt()
        lp.gravity = Gravity.TOP or Gravity.START
        tv.layoutParams = lp
        if (notify || kotlin.math.abs(zoomScale - lastZoomNotified) > 0.001) {
            lastZoomNotified = zoomScale
            notifyZoom()
        }
    }

    @PluginMethod
    fun resetZoom(call: PluginCall) {
        try {
            bridge.webView.post {
                try {
                    cancelHeldTap()
                    try { session?.cancelPendingTouch() } catch (_: Exception) { /* 忽略 */ }
                    resetZoomState()
                    applyZoom(notify = true)
                } catch (_: Exception) { /* 忽略 */ }
            }
            call.resolve()
        } catch (_: Exception) {
            call.resolve()
        }
    }

    /**
     * v0.1.578：同步横屏悬浮工具条（壳在状态变化时调用）：visible 控制整条
     * 显隐，statsText 为通道/延迟/帧率行，复位缩放键只在倍率≠100% 时出现，
     * 键盘/触控模式键只在可控制时出现。条是容器的子 View，容器隐藏时随之隐藏。
     */
    @PluginMethod
    fun setFsChrome(call: PluginCall) {
        try {
            val visible = call.getBoolean("visible") ?: false
            val stats = call.getString("statsText") ?: ""
            val zoom = call.getDouble("zoomScale") ?: 1.0
            val control = call.getBoolean("control") ?: false
            val mode = call.getString("mode") ?: "touch"
            bridge.webView.post {
                try {
                    fsBar?.visibility = if (visible) View.VISIBLE else View.GONE
                    fsStatsText?.text = stats
                    fsResetBtn?.let {
                        it.visibility = if (kotlin.math.abs(zoom - 1.0) > 0.001) View.VISIBLE else View.GONE
                        it.text = "复位缩放 ${(zoom * 100).toInt()}%"
                    }
                    fsKbBtn?.visibility = if (control) View.VISIBLE else View.GONE
                    fsModeBtn?.let {
                        it.visibility = if (control) View.VISIBLE else View.GONE
                        it.text = if (mode == "mouse") "鼠标" else "触控"
                    }
                } catch (_: Exception) { /* 忽略 */ }
            }
            call.resolve()
        } catch (_: Exception) {
            call.resolve()
        }
    }

    // ---------- 方向 ----------

    @PluginMethod
    fun setOrientation(call: PluginCall) {
        val mode = call.getString("mode") ?: "default"
        try {
            bridge.webView.post {
                try {
                    val act = findActivity(bridge.webView.context)
                    if (act == null) {
                        call.reject("找不到当前窗口，方向设置未生效")
                        return@post
                    }
                    act.requestedOrientation = when (mode) {
                        "landscape" -> ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
                        "user" -> ActivityInfo.SCREEN_ORIENTATION_USER
                        else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                    }
                    call.resolve()
                } catch (e: Exception) {
                    call.reject("方向设置失败：${e.message ?: "未知原因"}")
                }
            }
        } catch (e: Exception) {
            call.reject("方向设置失败：${e.message ?: "未知原因"}")
        }
    }

    /** 从任意 Context 沿 ContextWrapper 链找 Activity（只用框架类，不引 appcompat） */
    private fun findActivity(context: Context): Activity? {
        var ctx: Context? = context
        while (ctx is ContextWrapper) {
            if (ctx is Activity) return ctx
            ctx = ctx.baseContext
        }
        return null
    }

    // ---------- 手势 ----------

    private fun installTouch(tv: TextureView) {
        val ctx = tv.context
        scaleDetector = ScaleGestureDetector(ctx, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
            override fun onScaleBegin(detector: ScaleGestureDetector): Boolean {
                pinching = true
                // 双指接管：先收束/作废未完成的单指输入，Mac 侧不留半截拖拽
                cancelHeldTap()
                try { session?.cancelPendingTouch() } catch (_: Exception) { /* 忽略 */ }
                val d = currentDisp()
                lastFocusAreaX = d.x + detector.focusX
                lastFocusAreaY = d.y + detector.focusY
                return true
            }

            override fun onScale(detector: ScaleGestureDetector): Boolean {
                val d = currentDisp()
                val fx = d.x + detector.focusX
                val fy = d.y + detector.focusY
                val r = ScreenZoomMath.pinchTransform(
                    baseW.toDouble(), baseH.toDouble(), zoomScale, zoomPanX, zoomPanY,
                    lastFocusAreaX, lastFocusAreaY, fx, fy,
                    zoomScale * detector.scaleFactor,
                )
                zoomScale = r.z
                zoomPanX = r.panX
                zoomPanY = r.panY
                lastFocusAreaX = fx
                lastFocusAreaY = fy
                applyZoom(notify = false)
                return true
            }

            override fun onScaleEnd(detector: ScaleGestureDetector) {
                lastZoomNotified = zoomScale
                notifyZoom()
            }
        })
        viewGestureDetector = GestureDetector(ctx, object : GestureDetector.SimpleOnGestureListener() {
            override fun onScroll(
                e1: MotionEvent?, e2: MotionEvent, distanceX: Float, distanceY: Float,
            ): Boolean {
                // 仅观看模式：单指拖动 = 平移画面（distance 为自上次事件的位移）
                val p = ScreenZoomMath.clampPan(
                    baseW.toDouble(), baseH.toDouble(), zoomScale,
                    zoomPanX - distanceX, zoomPanY - distanceY,
                )
                zoomPanX = p.panX
                zoomPanY = p.panY
                applyZoom(notify = false)
                return true
            }

            override fun onDoubleTap(e: MotionEvent): Boolean {
                resetZoomState()
                applyZoom(notify = true)
                return true
            }
        })
        tv.setOnTouchListener { v, ev ->
            try {
                routeTouch(v, ev)
            } catch (_: Exception) { /* 触摸处理异常不许崩 */ }
            true
        }
    }

    private fun currentDisp(): ScreenZoomMath.DispRect =
        ScreenZoomMath.dispRect(baseW.toDouble(), baseH.toDouble(), zoomScale, zoomPanX, zoomPanY)

    /** 视图本地坐标 → 画面归一化：播放 View 恒显示整幅画面，local/视图尺寸即归一化（与缩放态无关） */
    private fun normOf(v: View, x: Float, y: Float): Pair<Double, Double> {
        val w = v.width.coerceAtLeast(1)
        val h = v.height.coerceAtLeast(1)
        return Pair((x / w).toDouble(), (y / h).toDouble())
    }

    private fun routeTouch(v: View, ev: MotionEvent) {
        if (baseW <= 0 || baseH <= 0) return // 区域未定（show 未到）时手势无意义
        scaleDetector?.onTouchEvent(ev)
        if (pinching || ev.pointerCount > 1) {
            if (ev.actionMasked == MotionEvent.ACTION_POINTER_UP && ev.pointerCount == 2) {
                // 双指剩一指：剩余手指的后续事件全吞，直到全部抬起（不许变成 Mac 输入）
                pinching = false
                swallowRest = true
            }
            if (ev.actionMasked == MotionEvent.ACTION_UP || ev.actionMasked == MotionEvent.ACTION_CANCEL) {
                pinching = false
                swallowRest = false
            }
            return
        }
        if (swallowRest) {
            if (ev.actionMasked == MotionEvent.ACTION_UP || ev.actionMasked == MotionEvent.ACTION_CANCEL) {
                swallowRest = false
            }
            return
        }
        val s = session ?: return
        if (!controlAllowed) {
            // 仅观看：单指手势全归本地（拖动平移/双击复位），不发任何输入
            viewGestureDetector?.onTouchEvent(ev)
            return
        }
        if (zoomScale == 1.0) {
            forwardToSession(s, v, ev)
            return
        }
        routeZoomedControlTouch(s, v, ev)
    }

    /** z=1 时单指直通会话层（按下/移动/抬起按动作转交，坐标在入口处归一化） */
    private fun forwardToSession(s: ScreenSession, v: View, ev: MotionEvent) {
        val (nx, ny) = normOf(v, ev.x, ev.y)
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> s.touchDown(nx, ny)
            MotionEvent.ACTION_MOVE -> s.touchMove(nx, ny)
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> s.touchUp(nx, ny)
        }
    }

    /**
     * 控制模式且已放大（z≠1）时的点按仲裁：点按先扣住一个双击窗口——
     * 窗口内来第二次按下 = 双击复位缩放（两次点按都不发 Mac）；窗口内拖出
     * 阈值 = 立即补发按下转拖拽；窗口到期 = 补发点按（Mac 收到一次普通点击）。
     * 代价仅限放大态的点按延迟一个双击窗口（约 300ms），z=1 时零延迟直通。
     */
    private fun routeZoomedControlTouch(s: ScreenSession, v: View, ev: MotionEvent) {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                if (heldDown != null) {
                    // 双击：复位缩放，两次点按都吞掉
                    cancelHeldTap()
                    secondTapSwallow = true
                    resetZoomState()
                    applyZoom(notify = true)
                } else {
                    heldDown = Pair(ev.x, ev.y)
                    heldUp = null
                    heldDragging = false
                    scheduleFlush(s, v)
                }
            }
            MotionEvent.ACTION_MOVE -> {
                val held = heldDown
                if (held != null && !heldDragging) {
                    val dist = kotlin.math.abs(ev.x - held.first) + kotlin.math.abs(ev.y - held.second)
                    val slop = ViewConfiguration.get(v.context).scaledTouchSlop
                    if (dist > slop) {
                        cancelFlush()
                        val (nx, ny) = normOf(v, held.first, held.second)
                        s.touchDown(nx, ny)
                        heldDragging = true
                        val (mx, my) = normOf(v, ev.x, ev.y)
                        s.touchMove(mx, my)
                    }
                } else if (heldDragging) {
                    val (mx, my) = normOf(v, ev.x, ev.y)
                    s.touchMove(mx, my)
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                if (secondTapSwallow) {
                    secondTapSwallow = false
                    return
                }
                if (heldDragging) {
                    val (nx, ny) = normOf(v, ev.x, ev.y)
                    s.touchUp(nx, ny)
                    heldDown = null
                    heldDragging = false
                    cancelFlush()
                } else if (heldDown != null) {
                    // 点按完成：先记下抬起位置，等双击窗口到期由 flush 一并补发
                    heldUp = Pair(ev.x, ev.y)
                }
            }
        }
    }

    private fun scheduleFlush(s: ScreenSession, v: View) {
        cancelFlush()
        val r = Runnable {
            flushRunnable = null
            val held = heldDown ?: return@Runnable
            val (nx, ny) = normOf(v, held.first, held.second)
            val up = heldUp
            if (up != null) {
                s.touchDown(nx, ny)
                val (ux, uy) = normOf(v, up.first, up.second)
                s.touchUp(ux, uy)
                heldDown = null
                heldUp = null
            } else {
                // 长按未抬：补发按下并转入直通拖拽，后续 move/up 走 heldDragging 分支
                s.touchDown(nx, ny)
                heldDragging = true
            }
        }
        flushRunnable = r
        mainHandler.postDelayed(r, ViewConfiguration.getDoubleTapTimeout().toLong())
    }

    private fun cancelFlush() {
        flushRunnable?.let { mainHandler.removeCallbacks(it) }
        flushRunnable = null
    }

    /** 丢弃扣住的点按（不发送）；若已补发成拖拽则由会话层 cancelPendingTouch 收束 */
    private fun cancelHeldTap() {
        cancelFlush()
        heldDown = null
        heldUp = null
        heldDragging = false
    }

    // ---------- 控制 ----------

    @PluginMethod
    fun setMode(call: PluginCall) {
        try {
            val mode = call.getString("mode") ?: "touch"
            session?.mode = if (mode == "mouse") "mouse" else "touch"
            call.resolve()
        } catch (e: Exception) {
            call.reject("切换模式失败：${e.message ?: "未知原因"}")
        }
    }

    @PluginMethod
    fun sendText(call: PluginCall) {
        try {
            val text = call.getString("text") ?: ""
            if (text.isNotEmpty()) session?.sendTextInput(text)
            call.resolve()
        } catch (e: Exception) {
            call.reject("发送文字失败：${e.message ?: "未知原因"}")
        }
    }

    @PluginMethod
    fun sendKey(call: PluginCall) {
        try {
            val key = call.getString("key") ?: ""
            if (key.isNotEmpty()) session?.sendKeyInput(key)
            call.resolve()
        } catch (e: Exception) {
            call.reject("发送按键失败：${e.message ?: "未知原因"}")
        }
    }

    @PluginMethod
    fun sendJson(call: PluginCall) {
        val json = call.getString("json") ?: run { call.reject("缺少 json"); return }
        val s = session ?: run { call.reject("会话未连接"); return }
        s.sendRawJson(json)
        call.resolve()
    }

    @PluginMethod
    fun setControlAllowed(call: PluginCall) {
        val allowed = call.getBoolean("allowed") ?: true
        controlAllowed = allowed
        session?.controlAllowed = allowed
        call.resolve()
    }

    override fun handleOnDestroy() {
        try { session?.stop() } catch (_: Exception) { /* 忽略 */ }
        session = null
        super.handleOnDestroy()
    }

    /** 636：找 Wi-Fi 网络供帧通道绑 socket 绕 VPN */
    private fun findWifiNetwork(): Network? {
        return try {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            cm.allNetworks.firstOrNull { n ->
                val caps = cm.getNetworkCapabilities(n)
                caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
                    !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
            }
        } catch (_: Exception) { null }
    }
}
