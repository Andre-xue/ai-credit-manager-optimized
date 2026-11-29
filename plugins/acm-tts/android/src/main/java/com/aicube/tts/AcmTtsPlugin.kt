package com.aicube.tts

import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * 本机朗读原生层（v0.1.558）：远程结果朗读的兜底通道——Mac 合成（Edge
 * 音色）不可达时，网页层明确告知用户后改走这里，用系统 TextToSpeech
 * 离线出声。不走 WebView 的 speechSynthesis（vivo 等 ROM 上不可靠）。
 * speak 逐片调用：说完一片 resolve 一片，网页层据此顺序推进；stop 立即
 * 停声并把挂起的 speak 全部 resolve（网页层靠自己的代次计数收尾）。
 * 全部入口 try/catch：引擎缺失/初始化失败都回人话 reject，绝不崩进程。
 */
@CapacitorPlugin(name = "AcmTts")
class AcmTtsPlugin : Plugin() {

    private var tts: TextToSpeech? = null
    @Volatile private var ttsReady = false
    @Volatile private var ttsFailed = false
    private val pending = ConcurrentHashMap<String, PluginCall>()
    private val initWaiters = mutableListOf<(Boolean) -> Unit>()

    private fun ensureTts(onReady: (Boolean) -> Unit) {
        if (ttsReady) { onReady(true); return }
        if (ttsFailed) { onReady(false); return }
        synchronized(initWaiters) { initWaiters.add(onReady) }
        if (tts != null) return // 初始化进行中，等回调
        try {
            tts = TextToSpeech(context) { status ->
                val ok = status == TextToSpeech.SUCCESS
                if (ok) {
                    try {
                        val engine = tts
                        val r = engine?.setLanguage(Locale.SIMPLIFIED_CHINESE)
                        if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                            engine?.setLanguage(Locale.getDefault())
                        }
                        engine?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                            override fun onStart(utteranceId: String?) {}
                            override fun onDone(utteranceId: String?) {
                                utteranceId?.let { pending.remove(it)?.resolve() }
                            }
                            @Deprecated("旧版回调")
                            override fun onError(utteranceId: String?) {
                                utteranceId?.let { pending.remove(it)?.reject("本机朗读出错") }
                            }
                            override fun onError(utteranceId: String?, errorCode: Int) {
                                utteranceId?.let { pending.remove(it)?.reject("本机朗读出错（代码 $errorCode）") }
                            }
                        })
                        ttsReady = true
                    } catch (_: Exception) {
                        ttsFailed = true
                    }
                } else {
                    ttsFailed = true
                }
                val waiters: List<(Boolean) -> Unit>
                synchronized(initWaiters) { waiters = initWaiters.toList(); initWaiters.clear() }
                for (w in waiters) { try { w(ttsReady) } catch (_: Exception) { /* 忽略 */ } }
            }
        } catch (_: Exception) {
            ttsFailed = true
            val waiters: List<(Boolean) -> Unit>
            synchronized(initWaiters) { waiters = initWaiters.toList(); initWaiters.clear() }
            for (w in waiters) { try { w(false) } catch (_: Exception) { /* 忽略 */ } }
        }
    }

    @PluginMethod
    fun isAvailable(call: PluginCall) {
        try {
            ensureTts { ok ->
                val ret = JSObject()
                ret.put("available", ok)
                call.resolve(ret)
            }
        } catch (_: Exception) {
            val ret = JSObject()
            ret.put("available", false)
            call.resolve(ret)
        }
    }

    @PluginMethod
    fun speak(call: PluginCall) {
        val text = call.getString("text")?.trim().orEmpty()
        if (text.isEmpty()) { call.reject("没有可朗读的内容"); return }
        ensureTts { ok ->
            if (!ok) { call.reject("这台手机的本机朗读引擎不可用"); return@ensureTts }
            try {
                val engine = tts ?: run { call.reject("本机朗读引擎还没准备好"); return@ensureTts }
                val id = "acm-" + UUID.randomUUID().toString()
                pending[id] = call
                val r = engine.speak(text, TextToSpeech.QUEUE_ADD, null, id)
                if (r != TextToSpeech.SUCCESS) {
                    pending.remove(id)
                    call.reject("本机朗读没能开始")
                }
            } catch (e: Exception) {
                call.reject("本机朗读失败：${e.message ?: "未知原因"}")
            }
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        try {
            tts?.stop()
        } catch (_: Exception) { /* 忽略 */ }
        // 挂起的 speak 全部放行：网页层会按代次计数自行收尾
        val stuck = pending.values.toList()
        pending.clear()
        for (c in stuck) { try { c.resolve() } catch (_: Exception) { /* 忽略 */ } }
        call.resolve()
    }

    override fun handleOnDestroy() {
        try { tts?.stop() } catch (_: Exception) { /* 忽略 */ }
        try { tts?.shutdown() } catch (_: Exception) { /* 忽略 */ }
        tts = null
        ttsReady = false
        super.handleOnDestroy()
    }
}
