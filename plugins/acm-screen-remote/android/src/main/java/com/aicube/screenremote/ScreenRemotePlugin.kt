package com.aicube.screenremote

import android.util.Base64
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * 屏幕远程原生层（v0.1.546，v0.1.558 修闪退）：在 WebView 之上叠一层
 * SurfaceView 播 Mac 的实时画面（MediaCodec 硬解），触摸在原生层拦截后
 * 经加密长连接回传。网页层只负责会话建立与 UI，逐帧数据不经过 WebView。
 *
 * v0.1.558 闪退根因：Capacitor 8 的 WebView 父容器是 CoordinatorLayout，
 * 旧代码把 FrameLayout.LayoutParams 直接赋给它的子 View（layoutParams =），
 * 布局时强转 CoordinatorLayout.LayoutParams 抛 ClassCastException——发生
 * 在 webView.post 的裸 runnable 里、无人接 → 进程被带走（点「打开 Mac
 * 画面」即闪退回桌面，真机两次复现）。修法：定位一律用 MarginLayoutParams
 * 新增（父容器 addView 时会按自身类型安全转换）、已有参数原地改字段，
 * 绝不跨类型赋值；且全部入口与 posted 任务都 try/catch 兜底，失败经
 * screenState 事件回人话错误给网页层显示，绝不让异常逃出进程。
 */
@CapacitorPlugin(name = "ScreenRemote")
class ScreenRemotePlugin : Plugin() {

    private var surfaceView: SurfaceView? = null
    private var session: ScreenSession? = null
    private var surfaceReady = false

    private fun notifyError(message: String) {
        try {
            val obj = JSObject()
            obj.put("state", "error")
            obj.put("message", message)
            notifyListeners("screenState", obj)
        } catch (_: Exception) { /* 通知失败也不能再抛 */ }
    }

    // ---------- 会话 ----------

    @PluginMethod
    fun startSession(call: PluginCall) {
        try {
            val addr = call.getString("addr") ?: run { call.reject("缺少 Mac 地址"); return }
            val port = call.getInt("port") ?: 18923
            val deviceId = call.getString("deviceId") ?: run { call.reject("缺少设备 id"); return }
            val token = call.getString("token") ?: run { call.reject("缺少设备令牌"); return }
            val keyB64 = call.getString("keyB64") ?: run { call.reject("缺少会话密钥"); return }
            val key = try {
                Base64.decode(keyB64, Base64.DEFAULT)
            } catch (e: Exception) {
                call.reject("会话密钥格式不对"); return
            }
            if (key.size != 32) { call.reject("会话密钥长度不对"); return }
            val controlAllowed = call.getBoolean("controlAllowed") ?: true
            val width = call.getInt("width") ?: 0
            val height = call.getInt("height") ?: 0

            session?.stop()
            val s = ScreenSession(
                addr = addr, port = port, deviceId = deviceId, token = token,
                key = key, controlAllowed = controlAllowed,
                streamWidth = width, streamHeight = height,
                onState = { state, message ->
                    try {
                        val obj = JSObject()
                        obj.put("state", state)
                        if (message != null) obj.put("message", message)
                        notifyListeners("screenState", obj)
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
            if (surfaceReady) {
                surfaceView?.holder?.surface?.let { s.attachSurface(it) }
            }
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
            // 不用 Plugin.activity：Capacitor 8 里它的类型是 AppCompatActivity，
            // 插件 classpath 没有 appcompat 会编译失败。改走 WebView 贴回 UI 线程、
            // 画面层挂 WebView 父容器。
            val webView = bridge.webView
            webView.post {
                try {
                    val sv = ensureSurfaceView()
                    val density = webView.resources.displayMetrics.density
                    positionSurface(
                        sv,
                        (x * density).toInt(),
                        (y * density).toInt(),
                        (w * density).toInt().coerceAtLeast(1),
                        (h * density).toInt().coerceAtLeast(1),
                    )
                    sv.visibility = View.VISIBLE
                    sv.bringToFront()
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
                    surfaceView?.visibility = View.GONE
                } catch (_: Exception) { /* 忽略 */ }
            }
            call.resolve()
        } catch (_: Exception) {
            call.resolve()
        }
    }

    /**
     * 把画面层定位到 (x, y, w, h)（像素）。父容器是 CoordinatorLayout：
     * 新增时用 MarginLayoutParams（addView 内部会按父容器类型安全转换并
     * 保留边距）；已挂载时只原地改现有参数对象的字段——绝不把一种
     * LayoutParams 直接赋给另一种父容器的子 View（v0.1.558 闪退根因）。
     */
    private fun positionSurface(sv: SurfaceView, x: Int, y: Int, w: Int, h: Int) {
        val cur = sv.layoutParams
        if (sv.parent == null) {
            val parent = bridge.webView.parent as? ViewGroup ?: return
            val lp = ViewGroup.MarginLayoutParams(w, h)
            lp.leftMargin = x
            lp.topMargin = y
            parent.addView(sv, lp)
            return
        }
        if (cur is ViewGroup.MarginLayoutParams) {
            cur.width = w
            cur.height = h
            cur.leftMargin = x
            cur.topMargin = y
            sv.layoutParams = cur // 同一对象回填，仅触发重新布局
        } else if (cur != null) {
            cur.width = w
            cur.height = h
            sv.requestLayout()
        }
    }

    private fun ensureSurfaceView(): SurfaceView {
        surfaceView?.let { return it }
        val sv = SurfaceView(bridge.context)
        sv.holder.addCallback(object : SurfaceHolder.Callback {
            override fun surfaceCreated(holder: SurfaceHolder) {
                surfaceReady = true
                try { session?.attachSurface(holder.surface) } catch (_: Exception) { /* 会话层自理 */ }
            }

            override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {}

            override fun surfaceDestroyed(holder: SurfaceHolder) {
                surfaceReady = false
                try { session?.detachSurface() } catch (_: Exception) { /* 会话层自理 */ }
            }
        })
        sv.setOnTouchListener { v, ev ->
            try {
                val s = session
                if (s != null) {
                    s.handleTouch(ev.actionMasked, ev.x, ev.y, v.width.coerceAtLeast(1), v.height.coerceAtLeast(1))
                }
            } catch (_: Exception) { /* 触摸处理异常不许崩 */ }
            true
        }
        val parent = bridge.webView.parent as? ViewGroup
        parent?.addView(sv, ViewGroup.MarginLayoutParams(1, 1))
        surfaceView = sv
        return sv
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

    override fun handleOnDestroy() {
        try { session?.stop() } catch (_: Exception) { /* 忽略 */ }
        session = null
        super.handleOnDestroy()
    }
}
