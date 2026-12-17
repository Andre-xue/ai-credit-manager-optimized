package com.aicube.logincapture

import android.app.Activity
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView

/** 官方登录页 WebView：白名单域名内跳转，轮询 CookieManager（含 HttpOnly）。 */
class LoginCaptureActivity : Activity() {
    private var webView: WebView? = null
    private val handler = Handler(Looper.getMainLooper())
    private var done = false
    private var ticks = 0
    private var lastPath = ""
    private var seenNames: List<String> = emptyList()
    private var navigated = false
    private var loginUrl = ""
    private var docCookie = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val url = intent.getStringExtra("url") ?: ""
        loginUrl = url
        val cookieUrl = intent.getStringExtra("cookieUrl") ?: url
        val allowed = intent.getStringArrayListExtra("allowedHosts") ?: arrayListOf()
        val cookieNames = intent.getStringArrayListExtra("cookieNames") ?: arrayListOf()
        val cookieNameSuffixes = intent.getStringArrayListExtra("cookieNameSuffixes") ?: arrayListOf()
        val successPathPrefixes = intent.getStringArrayListExtra("successPathPrefixes") ?: arrayListOf()
        val requiredAny = intent.getStringArrayListExtra("requiredAny") ?: arrayListOf()
        val requiredAll = intent.getStringArrayListExtra("requiredAll") ?: arrayListOf()
        val cookieUrls = intent.getStringArrayListExtra("cookieUrls") ?: arrayListOf(cookieUrl)
        val storageKeys = intent.getStringArrayListExtra("storageKeys") ?: arrayListOf()
        val mode = intent.getStringExtra("mode") ?: "value"
        val callbackHost = intent.getStringExtra("callbackHost") ?: ""
        val callbackPath = intent.getStringExtra("callbackPath") ?: ""
        title = intent.getStringExtra("title") ?: "登录"

        // 每次登录前清掉旧 cookie，避免抓到已失效凭据
        CookieManager.getInstance().removeAllCookies(null)
        CookieManager.getInstance().flush()

        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val hint = TextView(this).apply {
            text = "在官方页面登录，成功后自动保存凭据"
            setPadding(32, 20, 32, 20); textSize = 14f
        }
        root.addView(hint)
        val wv = WebView(this)
        webView = wv
        wv.layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            // OAuth 回调模式（Marvis）须用客户端 Electron UA，否则服务端 -109 拒
            userAgentString = if (mode == "callback") "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Marvis/1.60.3300.408 Chrome/152.0.7977.130 Electron/44.7.0 Safari/537.36"
                else "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
        }
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true)
        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val u = request?.url ?: return true
                // OAuth 回调拦截：code 一次性，导航前截住不让服务端消费
                if (mode == "callback" && u.host == callbackHost && (u.path ?: "").contains(callbackPath)) {
                    finishWith(u.toString()); return true
                }
                return !hostAllowed(u, allowed)
            }
        }
        root.addView(wv)
        setContentView(root)
        wv.loadUrl(url)

        val poll = object : Runnable {
            override fun run() {
                if (done) return
                ticks++
                if (mode == "callback") {
                    if (ticks >= 300) { finishError("登录超时（5 分钟），请重试"); return }
                    handler.postDelayed(this, 1000); return
                }
                // 当前页 + 配置探测地址一起读（cookie 可能按 Path 下发，如天翼 /teleagent）
                val cur = webView?.url ?: ""
                if (cur.isNotBlank()) { val u = Uri.parse(cur); lastPath = (u.host ?: "") + (u.path ?: "") }
                val merged = LinkedHashMap<String, String>()
                for (probe in cookieUrls + listOfNotNull(cur.takeIf { it.startsWith("https://") })) {
                    val raw = CookieManager.getInstance().getCookie(probe) ?: continue
                    for (part in raw.split(";")) {
                        val i = part.indexOf('=')
                        if (i > 0) merged.putIfAbsent(part.substring(0, i).trim(), part.substring(i + 1).trim())
                    }
                }
                // document.cookie 桥接合并（绕 CookieManager 域名/Path 过滤）
                for (part in docCookie.split(";")) {
                    val i = part.indexOf('=')
                    if (i > 0) merged.putIfAbsent(part.substring(0, i).trim(), part.substring(i + 1).trim())
                }
                if (ticks % 2 == 1) {
                    webView?.evaluateJavascript("document.cookie") { v ->
                        docCookie = v?.trim('"')?.replace("\\u003d", "=")?.takeIf { it != "null" } ?: ""
                    }
                }
                seenNames = merged.keys.filter { it != "acm_ls_capture" && it != "acm_doc_cookie" }
                val raw = merged.entries.joinToString("; ") { "${it.key}=${it.value}" }
                val curPath = if (cur.isNotBlank()) Uri.parse(cur).path ?: "" else ""
                // 682 小浣熊：登录页先有游客 token，必须等微信扫码后跳回 /work 才抓，
                // 否则扫码前就关窗、验证不过，用户根本登不上。
                val onSuccessPage = successPathPrefixes.isEmpty() || successPathPrefixes.any { curPath.startsWith(it) }
                if (raw.isNotBlank() && onSuccessPage && credentialReady(raw, mode, cookieNames, cookieNameSuffixes, requiredAny, requiredAll)) {
                    finishWith(raw); return
                }
                // localStorage 兜底（天翼 user_token 等）
                if (storageKeys.isNotEmpty() && ticks % 3 == 2) {
                    val keys = storageKeys.joinToString(",") { "'$it'" }
                    webView?.evaluateJavascript(
                        "(function(){try{var ks=[$keys];for(var i=0;i<ks.length;i++){var v=localStorage.getItem(ks[i]);if(v)return v;}}catch(e){}return '';})()"
                    ) { v ->
                        val tok = v?.trim('"')?.takeIf { it.isNotBlank() && it != "null" }
                        if (tok != null && !done) finishWith("acm_ls_capture=" + Uri.encode(tok))
                    }
                }
                // 落错页（如应用广场）久等无凭据：自动导航回登录入口换票一次
                if (!navigated && successPathPrefixes.isEmpty() && ticks >= 10 && seenNames.isNotEmpty() && cur.isNotBlank()
                    && Uri.parse(cur).path != Uri.parse(loginUrl).path) {
                    navigated = true
                    webView?.loadUrl(loginUrl)
                }
                if (ticks >= 300) { finishError("登录超时（5 分钟），" + failMsg()); return }
                handler.postDelayed(this, 1000)
            }
        }
        handler.postDelayed(poll, 1000)
    }

    private fun hostAllowed(u: Uri, allowed: List<String>): Boolean {
        if (u.scheme != "https") return false
        val host = u.host ?: return false
        return allowed.any { host == it || host.endsWith(".$it") }
    }

    private fun credentialReady(raw: String, mode: String, cookieNames: List<String>, cookieNameSuffixes: List<String>, requiredAny: List<String>, requiredAll: List<String>): Boolean {
        val names = raw.split(";").mapNotNull {
            val i = it.indexOf('=')
            if (i > 0 && it.substring(i + 1).trim().isNotEmpty()) it.substring(0, i).trim() else null
        }.toSet()
        return if (mode == "whole") (requiredAny.isEmpty() || requiredAny.any { it in names }) && requiredAll.all { it in names } else cookieNames.any { it in names } || cookieNameSuffixes.any { suffix -> names.any { it.endsWith(suffix) } }
    }

    private fun finishWith(cookie: String) {
        if (done) return; done = true
        LoginCapturePlugin.pending?.invoke(cookie, null)
        finish()
    }
    private fun finishError(msg: String) {
        if (done) return; done = true
        LoginCapturePlugin.pending?.invoke(null, msg)
        finish()
    }
    private fun failMsg(): String {
        val where = if (lastPath.isBlank()) "登录页" else "停在 $lastPath"
        val names = if (seenNames.isEmpty()) "还没读到任何登录 Cookie" else "只读到 Cookie：" + seenNames.joinToString("、")
        return "未抓到凭据（$where，$names）。请确认已登录成功并进入应用内页后稍等自动抓取，或按使用说明粘贴凭据兜底"
    }
    override fun onBackPressed() { finishError("登录窗口已关闭，" + failMsg()) }
    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        webView?.destroy(); webView = null
        super.onDestroy()
    }
}
