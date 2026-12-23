package com.aicube.directhttp

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.Dns
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.SSLContext
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/**
 * IP 直连原生层（v0.1.561）：自建服务通道（账号/WebDAV 同步/远程中转）在
 * 域名路径被规则型代理（Clash/FlClash 等按域名把 cube.xandr.asia 甩去国外
 * 节点）打断时的兜底传输。CapacitorHttp 改不了 DNS，本插件用 OkHttp 自定
 * 义 Dns 把 URL 的域名钉到网页层经 DoH 解析出的公网 IP；URL 本身保持域名，
 * 所以 TLS 的 SNI 与证书校验天然仍按域名进行，安全性与域名直连一致。
 *
 * 只承接兜底请求：是否兜底、何时兜底、IP 从哪来，全由网页层
 * directFallback 编排决定，这里只做一次「钉 IP 的 HTTP 请求」。入参出参
 * 与网页层 httpRequest 对齐（{status, data}）。IP 先验公网性（回环/链路
 * 本地/站点本地/组播一律拒绝），防被污染的解析结果把流量钉到局域网。
 * 全部入口 try/catch，失败 reject 原文，绝不崩进程；请求在后台线程执行。
 */
@CapacitorPlugin(name = "AcmDirectHttp")
class DirectHttpPlugin : Plugin() {

    private val executor = Executors.newCachedThreadPool()

    @PluginMethod
    fun request(call: PluginCall) {
        val url = call.getString("url") ?: run { call.reject("缺少请求地址"); return }
        val ipText = call.getString("ip") ?: run { call.reject("缺少直连 IP"); return }
        val target = try {
            InetAddress.getByName(ipText)
        } catch (e: Exception) {
            call.reject("直连 IP 格式不对：$ipText"); return
        }
        val allowPrivate = call.getBoolean("allowPrivate") ?: false
        if (!allowPrivate && (target.isLoopbackAddress || target.isLinkLocalAddress || target.isSiteLocalAddress || target.isMulticastAddress)) {
            call.reject("直连 IP 不是公网地址，已拒绝"); return
        }
        // 636：手机开 VPN(FlClash TUN)时局域网地址被吞进隧道连不上 Mac；
        // bindWifi 时把 socket 绑到 Wi-Fi 网络，绕开 VPN 走真局域网。
        val bindWifi = call.getBoolean("bindWifi") ?: false
        // 711：私网 https 指纹钉扎。pinFingerprint 有值只信任该指纹证书；
        // captureFingerprint 仅配对/迁移首次接触用（捕获后由网页层经
        // ECDH 信封/E2E 通道核对再钉扎），绝不全局信任自签证书。
        val pinFingerprint = call.getString("pinFingerprint")?.lowercase()?.takeIf { it.isNotEmpty() }
        val captureFingerprint = call.getBoolean("captureFingerprint") ?: false
        val method = (call.getString("method") ?: "GET").uppercase()
        val data = call.getString("data")
        val connectMs = (call.getInt("connectTimeoutMs") ?: 15000).toLong().coerceIn(1000L, 120000L)
        val readMs = (call.getInt("readTimeoutMs") ?: 15000).toLong().coerceIn(1000L, 120000L)
        val headers = LinkedHashMap<String, String>()
        call.getObject("headers")?.let { obj ->
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                obj.optString(k, null)?.let { headers[k] = it }
            }
        }

        executor.execute {
            try {
                // 704 SEC-08：明文 http 只许私网目标且只走本插件 raw socket
                // （Android NSC 已全局禁明文，OkHttp/HttpURLConnection 会被
                // 系统拦；raw socket 不受 NSC 约束，故在此层把关：非私网
                // http 一律拒绝，公网只能 https）。
                if (url.startsWith("http://", ignoreCase = true)) {
                    if (!allowPrivate || !isPrivateDirect(target)) {
                        call.reject("明文 http 只允许局域网/Tailscale 私网地址，已拒绝"); return@execute
                    }
                    if (pinFingerprint != null) {
                        call.reject("带证书指纹钉扎的请求必须走 https，已拒绝明文"); return@execute
                    }
                    val (status, text) = rawHttpRequest(url, target, method, headers, data, bindWifi, connectMs, readMs, null, null)
                    val out = JSObject()
                    out.put("status", status)
                    out.put("data", text)
                    call.resolve(out)
                    return@execute
                }
                // 711：私网 https（远程直连 TLS）只走指纹钉扎 raw 通道；
                // 无钉扎无捕获标记一律拒绝，不许 OkHttp 按系统 CA 验自签
                // 失败后被上层误判、更不许全局信任自签。
                if (allowPrivate && isPrivateDirect(target)) {
                    if (pinFingerprint == null && !captureFingerprint) {
                        call.reject("私网 https 必须带证书指纹钉扎（或配对捕获标记），已拒绝"); return@execute
                    }
                    val captured = AtomicReference<String?>(null)
                    val (status, text) = rawHttpRequest(
                        url, target, method, headers, data, bindWifi, connectMs, readMs,
                        pinFingerprint, captured,
                    )
                    val out = JSObject()
                    out.put("status", status)
                    out.put("data", text)
                    captured.get()?.let { out.put("fingerprint", it) }
                    call.resolve(out)
                    return@execute
                }
                if (pinFingerprint != null || captureFingerprint) {
                    call.reject("证书指纹钉扎只用于局域网/Tailscale 私网直连，已拒绝"); return@execute
                }
                // 钉 IP：该客户端只服务这一个目标主机，Dns 对任意查询都回钉住的 IP
                // （显式 object 实现：OkHttp 4.x 的 Dns 不是 fun interface，SAM lambda 写法编不过）
                val pinnedDns = object : Dns {
                    override fun lookup(hostname: String): List<InetAddress> = listOf(target)
                }
                val builder0 = OkHttpClient.Builder()
                    .dns(pinnedDns)
                if (bindWifi) {
                    val wifi = findWifiNetwork()
                        ?: throw Exception("没找到 Wi-Fi 网络（手机未连 Wi-Fi 时局域网直连不可用）")
                    builder0.socketFactory(wifi.socketFactory)
                }
                val client = builder0
                    .connectTimeout(connectMs, TimeUnit.MILLISECONDS)
                    .readTimeout(readMs, TimeUnit.MILLISECONDS)
                    .writeTimeout(readMs, TimeUnit.MILLISECONDS)
                    // 与桌面 plugin_http 同口径：不跟随重定向（防 302 跳内网绕过校验）
                    .followRedirects(false)
                    .followSslRedirects(false)
                    .build()
                val contentType = headers.entries.firstOrNull { it.key.equals("Content-Type", ignoreCase = true) }?.value
                val mediaType = (contentType ?: "application/json; charset=utf-8").toMediaTypeOrNull()
                val needsBody = data != null || method in setOf("POST", "PUT", "PATCH", "PROPFIND")
                val body = if (needsBody) (data ?: "").toRequestBody(mediaType) else null
                val builder = Request.Builder().url(url)
                for ((k, v) in headers) builder.header(k, v)
                builder.method(method, body)
                client.newCall(builder.build()).execute().use { resp ->
                    val text = resp.body?.string() ?: ""
                    val out = JSObject()
                    out.put("status", resp.code)
                    out.put("data", text)
                    call.resolve(out)
                }
            } catch (e: Exception) {
                call.reject(e.message ?: "直连请求失败")
            }
        }
    }

    /** 私网直连判定：RFC1918 + Tailscale CGNAT 100.64/10 + 回环 + 链路本地 */
    private fun isPrivateDirect(addr: InetAddress): Boolean {
        val b = addr.address
        if (b.size != 4) return addr.isLoopbackAddress
        val a = b[0].toInt() and 0xff
        val c = b[1].toInt() and 0xff
        return a == 10 || (a == 172 && c in 16..31) || (a == 192 && c == 168) ||
            (a == 100 && c in 64..127) || a == 127 || (a == 169 && c == 254)
    }

    /** 私网明文 HTTP/1.1 raw socket 请求（704）：Connection: close 读到 EOF，
     * 支持 Content-Length 与 chunked 响应；上限 16MB 防爆内存。 */
    private fun rawHttpRequest(
        urlText: String, target: InetAddress, method: String,
        headers: Map<String, String>, data: String?, bindWifi: Boolean,
        connectMs: Long, readMs: Long,
        pinFingerprint: String?, capturedFingerprint: AtomicReference<String?>?,
    ): Pair<Int, String> {
        val u = URL(urlText)
        val port = if (u.port > 0) u.port else if (u.protocol.equals("https", true)) 443 else 80
        val path = buildString {
            append(if (u.path.isNullOrEmpty()) "/" else u.path)
            if (!u.query.isNullOrEmpty()) append("?").append(u.query)
        }
        val bodyBytes = data?.toByteArray(Charsets.UTF_8)
        val useTls = urlText.startsWith("https://", ignoreCase = true)
        val plain = Socket()
        var socket: Socket = plain
        try {
            if (bindWifi) {
                val wifi = findWifiNetwork()
                    ?: throw Exception("没找到 Wi-Fi 网络（手机未连 Wi-Fi 时局域网直连不可用）")
                wifi.bindSocket(plain)
            }
            plain.connect(InetSocketAddress(target, port), connectMs.toInt())
            plain.soTimeout = readMs.toInt()
            if (useTls) {
                // 711：指纹钉扎 TLS。信任锚只有钉扎指纹（或捕获模式下
                // 先捕获、网页层核对后再钉扎），系统 CA 与域名校验
                // 都不参与——自签证书按设计只认指纹。
                val tm = PinTrustManager(pinFingerprint, capturedFingerprint)
                val ctx = SSLContext.getInstance("TLS")
                ctx.init(null, arrayOf<TrustManager>(tm), SecureRandom())
                val ssl = ctx.socketFactory.createSocket(plain, "ai-cube.local", port, true) as SSLSocket
                try {
                    val params = ssl.sslParameters
                    params.serverNames = listOf(SNIHostName("ai-cube.local"))
                    ssl.sslParameters = params
                } catch (_: Exception) { /* SNI 只是形状，钉扎不靠它 */ }
                ssl.soTimeout = readMs.toInt()
                ssl.startHandshake()
                socket = ssl
            }
            val head = StringBuilder()
            head.append(method).append(' ').append(path).append(" HTTP/1.1\r\n")
            head.append("Host: ").append(u.host)
            if (u.port > 0) head.append(':').append(u.port)
            head.append("\r\nConnection: close\r\n")
            for ((k, v) in headers) {
                if (k.equals("Host", true) || k.equals("Content-Length", true) ||
                    k.equals("Connection", true)) continue
                head.append(k).append(": ").append(v).append("\r\n")
            }
            if (bodyBytes != null || method in setOf("POST", "PUT", "PATCH", "PROPFIND")) {
                head.append("Content-Length: ").append(bodyBytes?.size ?: 0).append("\r\n")
            }
            head.append("\r\n")
            val out = socket.getOutputStream()
            out.write(head.toString().toByteArray(Charsets.US_ASCII))
            if (bodyBytes != null) out.write(bodyBytes)
            out.flush()
            val buf = ByteArrayOutputStream()
            val chunk = ByteArray(16384)
            val inp = socket.getInputStream()
            while (true) {
                val n = inp.read(chunk)
                if (n < 0) break
                buf.write(chunk, 0, n)
                if (buf.size() > 16 * 1024 * 1024) throw Exception("响应过大")
            }
            val raw = buf.toByteArray()
            val sep = indexOfHeaderEnd(raw)
            if (sep < 0) throw Exception("响应格式不对（无 HTTP 头）")
            val headText = String(raw, 0, sep, Charsets.US_ASCII)
            val status = headText.lineSequence().firstOrNull()
                ?.split(" ")?.getOrNull(1)?.toIntOrNull()
                ?: throw Exception("响应状态行不对")
            var body = raw.copyOfRange(sep + 4, raw.size)
            val lower = headText.lowercase()
            if (lower.contains("transfer-encoding: chunked")) {
                body = decodeChunked(body)
            } else {
                val len = Regex("content-length:\\s*(\\d+)").find(lower)
                    ?.groupValues?.get(1)?.toIntOrNull()
                if (len != null && body.size > len) body = body.copyOf(len)
            }
            return status to String(body, Charsets.UTF_8)
        } finally {
            try { socket.close() } catch (_: Exception) {}
        }
    }

    private fun indexOfHeaderEnd(raw: ByteArray): Int {
        for (i in 0 until raw.size - 3) {
            if (raw[i] == 13.toByte() && raw[i + 1] == 10.toByte() &&
                raw[i + 2] == 13.toByte() && raw[i + 3] == 10.toByte()) return i
        }
        return -1
    }

    private fun decodeChunked(raw: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        var pos = 0
        while (pos < raw.size) {
            var eol = -1
            for (i in pos until raw.size - 1) {
                if (raw[i] == 13.toByte() && raw[i + 1] == 10.toByte()) { eol = i; break }
            }
            if (eol < 0) break
            val sizeText = String(raw, pos, eol - pos, Charsets.US_ASCII).trim().substringBefore(';')
            val size = sizeText.toIntOrNull(16) ?: break
            if (size <= 0) break
            val start = eol + 2
            val end = minOf(start + size, raw.size)
            out.write(raw, start, end - start)
            pos = end + 2
        }
        return out.toByteArray()
    }

    /** 指纹钉扎信任管理器（711）：只认 sha256(叶子证书 DER) 与钉扎
     *  指纹相等；捕获模式（pin 为空）记录指纹后放行，核对责任在
     *  网页层（配对信封/E2E 通道），本层绝不做全局自签信任。 */
    private class PinTrustManager(
        private val pin: String?,
        private val captured: AtomicReference<String?>?,
    ) : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            throw CertificateException("不接受客户端证书")
        }
        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            val leaf = chain?.firstOrNull() ?: throw CertificateException("对端没有出示证书")
            val fp = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
                .joinToString("") { "%02x".format(it) }
            captured?.set(fp)
            if (pin != null && !MessageDigest.isEqual(fp.toByteArray(), pin.toByteArray())) {
                throw CertificateException(
                    "TLS_PIN_MISMATCH: 对端证书指纹与已钉扎的不一致（已钉扎 ${pin.take(16)}…，对端 ${fp.take(16)}…），已拒绝连接且不回落明文"
                )
            }
        }
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }

    /** 找 Wi-Fi 网络（排除 VPN 隧道网络本身）：绑它发包不进 TUN */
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
