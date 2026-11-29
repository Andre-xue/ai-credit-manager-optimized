package com.aicube.directhttp

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.net.InetAddress
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.Dns
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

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
        if (target.isLoopbackAddress || target.isLinkLocalAddress || target.isSiteLocalAddress || target.isMulticastAddress) {
            call.reject("直连 IP 不是公网地址，已拒绝"); return
        }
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
                // 钉 IP：该客户端只服务这一个目标主机，Dns 对任意查询都回钉住的 IP
                // （显式 object 实现：OkHttp 4.x 的 Dns 不是 fun interface，SAM lambda 写法编不过）
                val pinnedDns = object : Dns {
                    override fun lookup(hostname: String): List<InetAddress> = listOf(target)
                }
                val client = OkHttpClient.Builder()
                    .dns(pinnedDns)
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
}
