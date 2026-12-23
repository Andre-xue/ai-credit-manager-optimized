package com.aicube.screenremote

import android.media.MediaCodec
import android.media.MediaFormat
import android.view.Surface
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.DataInputStream
import java.io.IOException
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * 屏幕远程会话（v0.1.546）：一条到 Mac 的直连长连接（局域网/Tailscale）。
 * 握手是极简 HTTP（POST /remote/screen + 设备令牌头，与 Mac 侧 543 的令牌
 * 哈希校验同口径），之后是帧协议：[u32 BE 总长][u8 kind][12B IV][AES-GCM
 * 密文]，明文与 Mac 侧 Swift 助手的上行帧同构（'V' = flags+pts+Annex B，
 * 'J' = JSON）。解码走 MediaCodec 硬解到 Surface；输入（触摸/键盘）以 'J'
 * 记录回传，方向字节 'P' 与 Mac 下行的 'M'/'S' 隔离 nonce 计数空间。
 * 仅观看（controlAllowed=false）时本层根本不发输入，双保险在 Mac 侧 Rust。
 */
class ScreenSession(
    private val addr: String,
    private val port: Int,
    private val deviceId: String,
    private val token: String,
    private val proof: String = "",
    private val proofTs: Long = 0L,
    /** 711：Mac TLS 证书指纹钉扎；非空走 TLS 且只认该指纹，
     *  空 = 旧版 Mac 明文兼容（网页层明示风险，不静默降级） */
    private val tlsFingerprint: String = "",
    private val key: ByteArray,
    controlAllowedInit: Boolean,
    private val streamWidth: Int,
    private val streamHeight: Int,
    private val onState: (String, String?) -> Unit,
    private val onStats: (Stats) -> Unit,
    private val onMessage: (String) -> Unit = {},
    private val onDiag: (Diag) -> Unit = {},
    private val wifiNetwork: android.net.Network? = null,
) {
    @Volatile var controlAllowed: Boolean = controlAllowedInit
    data class Stats(val fps: Int, val bitrateKbps: Int, val width: Int, val height: Int, val rttMs: Int)
    /** 620 诊断：逐段计数，界面明示卡在哪一段（连接/帧到达/解码/首帧） */
    data class Diag(
        val stage: String, val framesReceived: Long, val keyframes: Long,
        val framesDecoded: Long, val firstFrameAtMs: Long,
        val surfaceAttached: Boolean, val codecConfigured: Boolean,
        val decodeError: String?,
    )

    @Volatile var mode: String = "touch"
    @Volatile private var running = false
    @Volatile private var userStopped = false
    @Volatile private var liveNotified = false
    @Volatile private var errorReported = false

    private var socket: Socket? = null
    private var outStream: OutputStream? = null
    private val writeLock = Any()
    private var sendCounter = SecureRandom().nextLong()

    private var decoder: MediaCodec? = null
    @Volatile private var surface: Surface? = null
    @Volatile private var codecConfigured = false
    private var sps: ByteArray? = null
    private var pps: ByteArray? = null
    private val codecLock = Any()

    // 鼠标模式的虚拟光标（归一化坐标）与触控节流（v0.1.568 起坐标全归一化：
    // 手势分工与缩放逆变换在插件层完成，这里只收画面归一化坐标 0..1）
    private var cursorX = 0.5
    private var cursorY = 0.5
    private var lastNx = 0.0
    private var lastNy = 0.0
    private var downNx = 0.0
    private var downNy = 0.0
    private var downAtMs = 0L
    private var touchDownSent = false
    private var lastMoveSentMs = 0L

    @Volatile private var diagStage = "session-created"
    @Volatile private var framesReceivedTotal = 0L
    @Volatile private var keyframesTotal = 0L
    @Volatile private var framesDecodedTotal = 0L
    @Volatile private var firstFrameAtMs = 0L
    @Volatile private var lastDecodeError: String? = null

    fun emitDiag() {
        try {
            onDiag(Diag(diagStage, framesReceivedTotal, keyframesTotal, framesDecodedTotal,
                firstFrameAtMs, surface != null, codecConfigured, lastDecodeError))
        } catch (_: Exception) {}
    }

    // 统计窗口
    private var framesRendered = 0
    private var bytesIn = 0L
    private var windowStartMs = System.currentTimeMillis()
    @Volatile private var rttMs = 0

    fun start() {
        running = true
        diagStage = "tcp-connecting"
        emitDiag() // 631：会话一建就回报，诊断不再停在等待原生层
        onState("connecting", null)
        Thread { runConnection() }.apply { isDaemon = true; start() }
    }

    fun stop() {
        userStopped = true
        running = false
        try { socket?.close() } catch (_: Exception) {}
        releaseDecoder()
        onState("closed", null)
    }

    // ---------- 连接 ----------

    private fun runConnection() {
        try {
            val plain = Socket()
            // 636：局域网地址绑 Wi-Fi 网络发包，绕开手机 VPN TUN 隧道
            if (wifiNetwork != null && isPrivateLanAddr(addr)) {
                try { wifiNetwork.bindSocket(plain) } catch (_: Exception) { /* 绑失败走默认路由，连接结果说话 */ }
            }
            plain.tcpNoDelay = true
            plain.connect(InetSocketAddress(addr, port), 6000)
            // 711：有钉扎指纹走 TLS（只认该指纹证书，不全局信任自签）；
            // 指纹不一致握手即失败、绝不回落明文。无指纹 = 旧版 Mac
            // 明文兼容，网页层已明示风险。
            val s: Socket = if (tlsFingerprint.isNotEmpty()) {
                val pin = tlsFingerprint.lowercase()
                val tm = object : X509TrustManager {
                    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                        throw CertificateException("不接受客户端证书")
                    }
                    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                        val leaf = chain?.firstOrNull() ?: throw CertificateException("对端没有出示证书")
                        val fp = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
                            .joinToString("") { "%02x".format(it) }
                        if (!MessageDigest.isEqual(fp.toByteArray(), pin.toByteArray())) {
                            throw CertificateException(
                                "TLS_PIN_MISMATCH: Mac 证书指纹与已钉扎的不一致（已钉扎 ${pin.take(16)}…，对端 ${fp.take(16)}…），已拒绝连接且不回落明文：请与 Mac 屏幕上显示的指纹核对，确认换证后在手机上清除钉扎重新确认"
                            )
                        }
                    }
                    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
                }
                val ctx = SSLContext.getInstance("TLS")
                ctx.init(null, arrayOf<TrustManager>(tm), SecureRandom())
                val ssl = ctx.socketFactory.createSocket(plain, "ai-cube.local", port, true) as SSLSocket
                try {
                    val params = ssl.sslParameters
                    params.serverNames = listOf(SNIHostName("ai-cube.local"))
                    ssl.sslParameters = params
                } catch (_: Exception) { /* SNI 只是形状，钉扎不靠它 */ }
                ssl.tcpNoDelay = true
                ssl.startHandshake()
                ssl
            } else {
                plain
            }
            socket = s
            diagStage = "handshake"
            emitDiag()
            val out = s.getOutputStream()
            outStream = out
            // 704：有 HMAC 证明只发证明头，令牌本体不走明文；无证明（旧壳）
            // 才回落令牌头兼容旧 Mac
            val authHeaders = if (proof.isNotEmpty()) {
                "X-Proof: $proof\r\nX-Ts: $proofTs\r\n"
            } else {
                "X-Device-Token: $token\r\n"
            }
            val req = "POST /remote/screen HTTP/1.1\r\n" +
                "Host: $addr:$port\r\n" +
                "X-Device-Id: $deviceId\r\n" +
                authHeaders +
                "Content-Length: 0\r\n\r\n"
            out.write(req.toByteArray(Charsets.US_ASCII))
            out.flush()
            val rawIn = s.getInputStream()
            val head = readHeaderBlock(rawIn) ?: throw IOException("Mac 关闭了连接")
            val status = head.split(" ").getOrNull(1)?.toIntOrNull() ?: 0
            if (status != 200) {
                val msg = readErrorBody(rawIn, head) ?: "Mac 返回 HTTP $status"
                errorReported = true
                diagStage = "error"
                lastDecodeError = "握手 HTTP $status：$msg"
                emitDiag()
                onState("error", msg)
                return
            }
            diagStage = "connected-waiting-frame"
            emitDiag()
            Thread { pingLoop() }.apply { isDaemon = true; start() }
            val inp = DataInputStream(BufferedInputStream(rawIn, 256 * 1024))
            while (running) {
                val total = try { inp.readInt() } catch (_: Exception) { break }
                if (total <= 0 || total > 16_777_216) break
                val body = ByteArray(total)
                try { inp.readFully(body) } catch (_: Exception) { break }
                bytesIn += total + 4
                val kind = body[0]
                val payload = body.copyOfRange(1, body.size)
                val plain = unseal(payload) ?: continue
                when (kind) {
                    'V'.code.toByte() -> {
                        if (plain.size > 9) {
                            val isKey = (plain[0].toInt() and 1) == 1
                            framesReceivedTotal++
                            if (isKey) keyframesTotal++
                            if (diagStage == "connected-waiting-frame") diagStage = "frames-arriving"
                            onVideoFrame(plain.copyOfRange(9, plain.size), isKey)
                        }
                    }
                    'J'.code.toByte() -> handleJson(String(plain, Charsets.UTF_8))
                }
                maybeEmitStats()
            }
        } catch (e: Exception) {
            if (!userStopped && !errorReported) {
                errorReported = true
                diagStage = "error"
                lastDecodeError = friendlyError(e)
                emitDiag()
                onState("error", friendlyError(e))
            }
        } finally {
            running = false
            try { socket?.close() } catch (_: Exception) {}
            releaseDecoder()
            if (!userStopped && !errorReported) {
                onState(if (liveNotified) "closed" else "error", if (liveNotified) null else "连接已断开")
            }
        }
    }

    /** 读到 \r\n\r\n 为止的响应头（字节级，头之后紧跟帧流不能多读） */
    private fun readHeaderBlock(inp: java.io.InputStream): String? {
        val buf = java.io.ByteArrayOutputStream()
        var matched = 0
        val pat = byteArrayOf('\r'.code.toByte(), '\n'.code.toByte(), '\r'.code.toByte(), '\n'.code.toByte())
        while (buf.size() < 8192) {
            val b = inp.read()
            if (b < 0) return if (buf.size() > 0) String(buf.toByteArray(), Charsets.US_ASCII) else null
            buf.write(b)
            matched = if (b.toByte() == pat[matched]) matched + 1 else if (b.toByte() == pat[0]) 1 else 0
            if (matched == 4) break
        }
        return String(buf.toByteArray(), Charsets.US_ASCII)
    }

    private fun readErrorBody(inp: java.io.InputStream, head: String): String? {
        return try {
            val m = Regex("(?i)content-length:\\s*(\\d+)").find(head) ?: return null
            val len = m.groupValues[1].toInt().coerceIn(0, 65536)
            if (len == 0) return null
            val buf = ByteArray(len)
            var got = 0
            while (got < len) {
                val n = inp.read(buf, got, len - got)
                if (n < 0) break
                got += n
            }
            val json = JSONObject(String(buf, 0, got, Charsets.UTF_8))
            json.optJSONObject("error")?.optString("message")?.takeIf { it.isNotEmpty() }
        } catch (_: Exception) { null }
    }

    private fun isPrivateLanAddr(a: String): Boolean {
        val parts = a.split(".").mapNotNull { it.toIntOrNull() }
        if (parts.size != 4) return false
        return parts[0] == 10 || (parts[0] == 192 && parts[1] == 168) ||
            (parts[0] == 172 && parts[1] in 16..31)
    }

    private fun friendlyError(e: Exception): String = when {
        // 711：指纹不一致/握手失败原文带人话原因，不许被通用文案吞掉
        (e.message ?: "").contains("TLS_PIN_MISMATCH") -> e.message!!
        e is javax.net.ssl.SSLException ->
            "与 Mac 建立加密屏幕通道失败（${e.message ?: "TLS 握手失败"}）：确认 Mac 魔方已更新到支持加密直连的版本；已钉扎指纹时不会回落明文"
        e is java.net.ConnectException || e is java.net.SocketTimeoutException || e is java.net.UnknownHostException ->
            "连不上 Mac 的屏幕通道（确认 Mac 开着、屏幕远程已打开、还在同一网络或 Tailscale 里）"
        else -> e.message?.takeIf { it.isNotEmpty() } ?: "画面连接出错"
    }

    private fun pingLoop() {
        while (running) {
            try { Thread.sleep(2000) } catch (_: InterruptedException) { return }
            if (!running) return
            val obj = JSONObject()
            obj.put("type", "ping")
            obj.put("t", System.currentTimeMillis())
            sendJson(obj)
            emitDiag()
        }
    }

    private fun handleJson(text: String) {
        try {
            val obj = JSONObject(text)
            when (obj.optString("type")) {
                "pong" -> {
                    val t = obj.optLong("t", 0)
                    if (t > 0) rttMs = (System.currentTimeMillis() - t).toInt().coerceIn(0, 60_000)
                }
                "clipboard", "clipboard-ack", "file-ack" -> onMessage(text)
                "status" -> {
                    if (obj.optString("state") == "ended") {
                        errorReported = true
                        onState("closed", obj.optString("message").takeIf { it.isNotEmpty() })
                        running = false
                        try { socket?.close() } catch (_: Exception) {}
                    }
                }
            }
        } catch (_: Exception) { /* 坏 JSON 忽略 */ }
    }

    // ---------- 封帧 ----------

    private fun seal(plain: ByteArray): ByteArray {
        val iv = ByteArray(12)
        iv[0] = 'P'.code.toByte()
        val c = sendCounter++
        for (i in 0..7) iv[1 + i] = (c shr (56 - 8 * i)).toByte()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        val ct = cipher.doFinal(plain)
        val out = java.io.ByteArrayOutputStream(5 + 12 + ct.size)
        val total = 1 + 12 + ct.size
        out.write(byteArrayOf((total shr 24).toByte(), (total shr 16).toByte(), (total shr 8).toByte(), total.toByte()))
        out.write('J'.code)
        out.write(iv)
        out.write(ct)
        return out.toByteArray()
    }

    private fun unseal(payload: ByteArray): ByteArray? {
        if (payload.size < 12 + 16) return null
        return try {
            val iv = payload.copyOfRange(0, 12)
            val ct = payload.copyOfRange(12, payload.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
            cipher.doFinal(ct)
        } catch (_: Exception) { null }
    }

    private fun sendJson(obj: JSONObject) {
        if (!running) return
        val out = outStream ?: return
        try {
            val rec = seal(obj.toString().toByteArray(Charsets.UTF_8))
            synchronized(writeLock) {
                out.write(rec)
                out.flush()
            }
        } catch (_: Exception) { /* 连接断开时读循环会统一报错 */ }
    }

    // ---------- 输入 ----------

    private fun sendMouse(action: String, x: Double, y: Double) {
        if (!controlAllowed) return
        val obj = JSONObject()
        obj.put("type", "input")
        obj.put("kind", "mouse")
        obj.put("action", action)
        obj.put("button", "left")
        obj.put("x", x)
        obj.put("y", y)
        sendJson(obj)
    }

    /** 通用 JSON 上行（617 工具面板：剪贴板/文件/画质控制走同一密封通道） */
    fun sendRawJson(json: String) {
        try { sendJson(JSONObject(json)) } catch (_: Exception) { /* 坏 JSON 不发 */ }
    }

    fun sendTextInput(text: String) {
        if (!controlAllowed) return
        val obj = JSONObject()
        obj.put("type", "input")
        obj.put("kind", "text")
        obj.put("text", text)
        sendJson(obj)
    }

    fun sendKeyInput(keyName: String) {
        if (!controlAllowed) return
        val obj = JSONObject()
        obj.put("type", "input")
        obj.put("kind", "key")
        obj.put("key", keyName)
        sendJson(obj)
    }

    // 鼠标模式「轻点」判定阈值（归一化位移）：旧口径 24px / 典型视图宽 ~800 ≈ 0.03
    private val tapSlopNorm = 0.03

    /**
     * 单指按下（插件手势层转交，坐标为画面归一化 0..1、已按当前缩放逆变换）。
     * 触控模式 = 直接在该点按住（拖拽起点）；鼠标模式 = 记下起点、等滑动移光标。
     */
    fun touchDown(nx: Double, ny: Double) {
        if (!controlAllowed || !running) return
        val cx = nx.coerceIn(0.0, 1.0)
        val cy = ny.coerceIn(0.0, 1.0)
        lastNx = cx; lastNy = cy
        if (mode == "touch") {
            sendMouse("down", cx, cy)
            touchDownSent = true
        } else {
            downNx = cx; downNy = cy
            downAtMs = System.currentTimeMillis()
        }
    }

    /** 单指移动：触控模式转发拖拽（16ms 节流）；鼠标模式按位移推虚拟光标 */
    fun touchMove(nx: Double, ny: Double) {
        if (!controlAllowed || !running) return
        val cx = nx.coerceIn(0.0, 1.0)
        val cy = ny.coerceIn(0.0, 1.0)
        val now = System.currentTimeMillis()
        if (mode == "touch") {
            lastNx = cx; lastNy = cy
            if (touchDownSent && now - lastMoveSentMs >= 16) {
                lastMoveSentMs = now
                sendMouse("move", cx, cy)
            }
        } else {
            val dx = cx - lastNx
            val dy = cy - lastNy
            lastNx = cx; lastNy = cy
            cursorX = (cursorX + dx * 1.4).coerceIn(0.0, 1.0)
            cursorY = (cursorY + dy * 1.4).coerceIn(0.0, 1.0)
            if (now - lastMoveSentMs >= 16) {
                lastMoveSentMs = now
                sendMouse("move", cursorX, cursorY)
            }
        }
    }

    /** 单指抬起：触控模式收束拖拽；鼠标模式短按小位移 = 在光标处点击 */
    fun touchUp(nx: Double, ny: Double) {
        if (!controlAllowed || !running) return
        val cx = nx.coerceIn(0.0, 1.0)
        val cy = ny.coerceIn(0.0, 1.0)
        lastNx = cx; lastNy = cy
        if (mode == "touch") {
            if (touchDownSent) {
                sendMouse("up", cx, cy)
                touchDownSent = false
            }
        } else {
            val moved = kotlin.math.abs(cx - downNx) + kotlin.math.abs(cy - downNy)
            if (System.currentTimeMillis() - downAtMs < 300 && moved < tapSlopNorm) {
                sendMouse("click", cursorX, cursorY)
            }
            downAtMs = 0L
        }
    }

    /**
     * 双指手势接管时取消未完成的单指输入：触控模式补发 up 收束 Mac 侧拖拽
     * （不然 Mac 会以为鼠标一直按着）；鼠标模式作废待决点击（downAtMs 清零）。
     */
    fun cancelPendingTouch() {
        if (mode == "touch") {
            if (touchDownSent) {
                sendMouse("up", lastNx, lastNy)
                touchDownSent = false
            }
        } else {
            downAtMs = 0L
        }
    }

    // ---------- 解码 ----------

    fun attachSurface(s: Surface) {
        surface = s
        synchronized(codecLock) {
            if (!codecConfigured && sps != null && pps != null) configureDecoderLocked()
        }
        // 画面层晚于帧流就绪时，之前的 IDR 已错过：主动要关键帧，
        // 不等编码器 2 秒周期、也不拿 delta 帧喂未同步的解码器
        requestKeyframe()
        emitDiag()
    }

    private fun requestKeyframe() {
        val obj = JSONObject()
        obj.put("type", "control")
        obj.put("action", "request-keyframe")
        sendJson(obj)
    }

    fun detachSurface() {
        surface = null
        releaseDecoder()
    }

    private fun releaseDecoder() {
        synchronized(codecLock) {
            try { decoder?.stop() } catch (_: Exception) {}
            try { decoder?.release() } catch (_: Exception) {}
            decoder = null
            codecConfigured = false
        }
    }

    /** 扫描 Annex B 访问单元里的 NAL（返回 type 与不含起始码的数据区间） */
    private fun scanNals(au: ByteArray, cb: (type: Int, start: Int, end: Int) -> Unit) {
        var i = 0
        var nalStart = -1
        var nalType = -1
        fun emit(end: Int) { if (nalStart >= 0) cb(nalType, nalStart, end) }
        while (i + 3 <= au.size) {
            val isSc3 = au[i].toInt() == 0 && au[i + 1].toInt() == 0 && au[i + 2].toInt() == 1
            val isSc4 = i + 4 <= au.size && au[i].toInt() == 0 && au[i + 1].toInt() == 0 &&
                au[i + 2].toInt() == 0 && au[i + 3].toInt() == 1
            if (isSc3 || isSc4) {
                val scLen = if (isSc4) 4 else 3
                emit(i)
                val hdr = i + scLen
                if (hdr < au.size) {
                    nalType = au[hdr].toInt() and 0x1F
                    // 620 根因修复：SPS/PPS 必须含 NAL 头字节（0x67/0x68），
                    // 旧代码从 hdr+1 摘取丢了头字节，csd-0/csd-1 错位，
                    // MediaCodec 配置/解码静默失败 → 连接成功却永远无画面
                    nalStart = hdr
                } else {
                    nalStart = -1
                }
                i = hdr + 1
            } else {
                i++
            }
        }
        emit(au.size)
    }

    private fun onVideoFrame(au: ByteArray, isKey: Boolean) {
        // 关键帧里带 SPS/PPS：先摘出来用于（重新）配置解码器
        if (isKey) {
            var newSps: ByteArray? = null
            var newPps: ByteArray? = null
            scanNals(au) { type, start, end ->
                if (type == 7) newSps = au.copyOfRange(start, end)
                if (type == 8) newPps = au.copyOfRange(start, end)
            }
            if (newSps != null && newPps != null) {
                val changed = !(newSps.contentEquals(sps ?: ByteArray(0)) && newPps.contentEquals(pps ?: ByteArray(0)))
                sps = newSps
                pps = newPps
                if (changed) {
                    synchronized(codecLock) {
                        if (codecConfigured) {
                            try { decoder?.stop() } catch (_: Exception) {}
                            try { decoder?.release() } catch (_: Exception) {}
                            decoder = null
                            codecConfigured = false
                        }
                        if (surface != null) configureDecoderLocked()
                    }
                }
            }
        }
        val dec = synchronized(codecLock) {
            if (!codecConfigured && surface != null && sps != null && pps != null) configureDecoderLocked()
            decoder
        } ?: return
        try {
            val inIdx = dec.dequeueInputBuffer(10_000)
            if (inIdx < 0 && isKey) {
                // 634：关键帧因输入缓冲忙被丢时主动再要一帧，不等编码器周期
                lastDecodeError = "关键帧输入缓冲忙，已请求新关键帧"
                emitDiag()
                requestKeyframe()
            }
            if (inIdx >= 0) {
                val buf = dec.getInputBuffer(inIdx)
                if (buf != null) {
                    buf.clear()
                    if (au.size <= buf.capacity()) {
                        buf.put(au)
                        dec.queueInputBuffer(
                            inIdx, 0, au.size,
                            System.nanoTime() / 1000,
                            if (isKey) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0,
                        )
                    } else {
                        dec.queueInputBuffer(inIdx, 0, 0, 0, 0)
                    }
                }
            }
            val info = MediaCodec.BufferInfo()
            // 631：首帧输出常晚于输入几十毫秒，0 超时只在下一帧到达时才收割；
            // 静态画面帧稀时首帧会滞留解码器。未出首帧时等一轮 50ms 收割。
            var outIdx = dec.dequeueOutputBuffer(info, if (liveNotified) 0 else 50_000)
            while (outIdx >= 0) {
                dec.releaseOutputBuffer(outIdx, true)
                framesRendered++
                framesDecodedTotal++
                if (!liveNotified) {
                    liveNotified = true
                    firstFrameAtMs = System.currentTimeMillis()
                    diagStage = "live"
                    onState("live", null)
                    emitDiag()
                }
                outIdx = dec.dequeueOutputBuffer(info, 0)
            }
        } catch (e: Exception) {
            // 解码器异常：原文记入诊断明示（不再静默吞），释放后要关键帧重配
            lastDecodeError = "${e.javaClass.simpleName}: ${e.message ?: ""}".trim()
            diagStage = "decode-error"
            emitDiag()
            releaseDecoder()
            requestKeyframe()
        }
    }

    private fun configureDecoderLocked(): Boolean {
        val s = surface ?: return false
        val spsBytes = sps ?: return false
        val ppsBytes = pps ?: return false
        return try {
            val w = if (streamWidth > 0) streamWidth else 1280
            val h = if (streamHeight > 0) streamHeight else 720
            val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, w, h)
            format.setByteBuffer("csd-0", java.nio.ByteBuffer.wrap(withStartCode(spsBytes)))
            format.setByteBuffer("csd-1", java.nio.ByteBuffer.wrap(withStartCode(ppsBytes)))
            val dec = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
            dec.configure(format, s, null, 0)
            dec.start()
            decoder = dec
            codecConfigured = true
            lastDecodeError = null
            true
        } catch (e: Exception) {
            lastDecodeError = "configure ${e.javaClass.simpleName}: ${e.message ?: ""}".trim()
            diagStage = "decode-error"
            emitDiag()
            false
        }
    }

    private fun withStartCode(nal: ByteArray): ByteArray {
        val out = ByteArray(4 + nal.size)
        out[3] = 1
        System.arraycopy(nal, 0, out, 4, nal.size)
        return out
    }

    // ---------- 统计 ----------

    private fun maybeEmitStats() {
        val now = System.currentTimeMillis()
        val elapsed = now - windowStartMs
        if (elapsed < 2000) return
        val fps = (framesRendered * 1000 / elapsed).toInt()
        val kbps = (bytesIn * 8 / (elapsed / 1000.0) / 1000).toInt()
        onStats(Stats(fps, kbps, streamWidth, streamHeight, rttMs))
        framesRendered = 0
        bytesIn = 0
        windowStartMs = now
    }
}
