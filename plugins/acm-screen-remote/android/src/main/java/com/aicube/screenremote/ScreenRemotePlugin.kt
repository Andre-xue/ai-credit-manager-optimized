package com.aicube.screenremote

import android.util.Base64
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * 屏幕远程原生层（v0.1.546）：在 WebView 之上叠一层 SurfaceView 播 Mac 的
 * 实时画面（MediaCodec 硬解），触摸在原生层拦截后经加密长连接回传。
 * 网页层只负责会话建立与 UI，逐帧数据不经过 WebView。
 */
@CapacitorPlugin(name = "ScreenRemote")
class ScreenRemotePlugin : Plugin() {

    private var surfaceView: SurfaceView? = null
    private var session: ScreenSession? = null
    private var surfaceReady = false

    // ---------- 会话 ----------

    @PluginMethod
    fun startSession(call: PluginCall) {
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
                val obj = JSObject()
                obj.put("state", state)
                if (message != null) obj.put("message", message)
                notifyListeners("screenState", obj)
            },
            onStats = { st ->
                val obj = JSObject()
                obj.put("fps", st.fps)
                obj.put("bitrateKbps", st.bitrateKbps)
                obj.put("width", st.width)
                obj.put("height", st.height)
                obj.put("rttMs", st.rttMs)
                notifyListeners("screenStats", obj)
            },
        )
        session = s
        if (surfaceReady) {
            surfaceView?.holder?.surface?.let { s.attachSurface(it) }
        }
        s.start()
        call.resolve()
    }

    @PluginMethod
    fun stopSession(call: PluginCall) {
        session?.stop()
        session = null
        call.resolve()
    }

    // ---------- 原生画面层定位 ----------

    @PluginMethod
    fun show(call: PluginCall) {
        val x = call.getDouble("x") ?: 0.0
        val y = call.getDouble("y") ?: 0.0
        val w = call.getDouble("width") ?: 0.0
        val h = call.getDouble("height") ?: 0.0
        // 不用 Plugin.activity：Capacitor 8 里它的类型是 AppCompatActivity，
        // 插件 classpath 没有 appcompat 会编译失败。改走 WebView 贴回 UI 线程、
        // 画面层挂 WebView 父容器。
        val webView = bridge.webView
        webView.post {
            val sv = ensureSurfaceView()
            val density = webView.resources.displayMetrics.density
            val lp = FrameLayout.LayoutParams(
                (w * density).toInt().coerceAtLeast(1),
                (h * density).toInt().coerceAtLeast(1),
            )
            lp.leftMargin = (x * density).toInt()
            lp.topMargin = (y * density).toInt()
            if (sv.parent == null) {
                (webView.parent as? ViewGroup)?.addView(sv, lp)
            } else {
                sv.layoutParams = lp
            }
            sv.visibility = View.VISIBLE
            sv.bringToFront()
        }
        call.resolve()
    }

    @PluginMethod
    fun hide(call: PluginCall) {
        bridge.webView.post {
            surfaceView?.visibility = View.GONE
        }
        call.resolve()
    }

    private fun ensureSurfaceView(): SurfaceView {
        surfaceView?.let { return it }
        val sv = SurfaceView(bridge.context)
        sv.holder.addCallback(object : SurfaceHolder.Callback {
            override fun surfaceCreated(holder: SurfaceHolder) {
                surfaceReady = true
                session?.attachSurface(holder.surface)
            }

            override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {}

            override fun surfaceDestroyed(holder: SurfaceHolder) {
                surfaceReady = false
                session?.detachSurface()
            }
        })
        sv.setOnTouchListener { v, ev ->
            val s = session
            if (s != null) {
                s.handleTouch(ev.actionMasked, ev.x, ev.y, v.width.coerceAtLeast(1), v.height.coerceAtLeast(1))
            }
            true
        }
        val parent = bridge.webView.parent as? ViewGroup
        parent?.addView(sv, FrameLayout.LayoutParams(1, 1))
        surfaceView = sv
        return sv
    }

    // ---------- 控制 ----------

    @PluginMethod
    fun setMode(call: PluginCall) {
        val mode = call.getString("mode") ?: "touch"
        session?.mode = if (mode == "mouse") "mouse" else "touch"
        call.resolve()
    }

    @PluginMethod
    fun sendText(call: PluginCall) {
        val text = call.getString("text") ?: ""
        if (text.isNotEmpty()) session?.sendTextInput(text)
        call.resolve()
    }

    @PluginMethod
    fun sendKey(call: PluginCall) {
        val key = call.getString("key") ?: ""
        if (key.isNotEmpty()) session?.sendKeyInput(key)
        call.resolve()
    }

    override fun handleOnDestroy() {
        session?.stop()
        session = null
        super.handleOnDestroy()
    }
}
