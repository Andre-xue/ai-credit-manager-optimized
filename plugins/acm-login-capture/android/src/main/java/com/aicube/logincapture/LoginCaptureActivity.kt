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
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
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
    // 690 与桌面同口径：游客基线门 + 关窗/返回恢复快照
    private var baseline: Map<String, String>? = null
    private var stableTicks = 0
    private var lastMerged: Map<String, String> = emptyMap()
    private var wholeMode = false
    private var injectToken = ""
    private var freshCred: String? = null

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
        val injectCookies = intent.getStringArrayListExtra("injectCookies") ?: arrayListOf()

        // 700 安卓多账号隔离（形态差异明示）：安卓 WebView 无每账号
        // data store（CookieManager/WebStorage 全局共享），等价隔离 =
        // 开窗前清 cookie（等回调完成，700 前传 null 回调是异步竞态：
        // 清除可能在注入/加载之后才生效，旧账号 cookie 残留或新注入
        // 被清掉）+ 按 origin 清 WebStorage（localStorage/IndexedDB，
        // 只清目标平台 origin、不动 App 自身存储；700 前 localStorage
        // 从不清，小浣熊登录态在 localStorage，上个账号自动登录带入、
        // 只能登一个账号）+ 只注入本账号 cookie + 关窗回存前端按
        // 服务端用户 id 校验目标账号。清完才注入、才加载页面。
        var beginLoad: (() -> Unit)? = null
        CookieManager.getInstance().removeAllCookies {
            handler.post { beginLoad?.invoke() }
        }

        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val hint = TextView(this).apply {
            text = if (mode == "manual") "点「领取积分」过滑块，领完自动检测到账并关闭" else "在官方页面登录，成功后自动保存凭据"
            setPadding(32, 20, 32, 20); textSize = 14f
        }
        root.addView(hint)
        wholeMode = mode == "whole"
        if (wholeMode) {
            // 690 窗内恢复：自动抓取没触发时点它，整罐立刻交前端验证裁决
            val captureBtn = Button(this).apply {
                text = "已登录，抓取凭据"
                setOnClickListener {
                    val raw = lastMerged.entries
                        .filter { it.key != "acm_ls_capture" && it.key != "acm_doc_cookie" }
                        .joinToString("; ") { "${it.key}=${it.value}" }
                    if (raw.isNotBlank()) finishWith(raw)
                }
            }
            root.addView(captureBtn)
        }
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
            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                super.onPageStarted(view, url, favicon)
                // 697：695 只种 cookie 页面仍未登录；页面 JS 前后注入
                // localStorage/sessionStorage/document.cookie 登录态键名
                if (mode == "manual" && injectToken.isNotEmpty()
                    && (url ?: "").contains("xiaohuanxiong.com")) {
                    val t = org.json.JSONObject.quote(injectToken)
                    view?.evaluateJavascript(
                        "(function(){try{var t=$t;var f='acm_xhx_injected';" +
                        "if(sessionStorage.getItem(f)!==t){try{localStorage.clear()}catch(e){}sessionStorage.setItem(f,t)}" +
                        "var ks=['xhx_token','raccoon_token','token','access_token','accessToken','auth_token','Authorization'];" +
                        "for(var i=0;i<ks.length;i++){try{localStorage.setItem(ks[i],t);sessionStorage.setItem(ks[i],t)}catch(e){}}" +
                        "document.cookie='xhx_token='+t+'; Path=/; Secure; SameSite=Lax';" +
                        "var tries=0;var iv=setInterval(function(){try{tries++;" +
                        "var tx=(document.body&&document.body.innerText)||'';" +
                        "if(/注册\\/登录/.test(tx)&&!/领取积分|积分余额|退出登录/.test(tx)){clearInterval(iv);return}" +
                        "var els=document.querySelectorAll('button,a,[role=button]');" +
                        "for(var j=0;j<els.length;j++){var et=(els[j].innerText||'').trim();" +
                        "if(et==='领取积分'||et==='立即领取'){els[j].click();clearInterval(iv);return}}" +
                        "if(tries>20)clearInterval(iv)}catch(e){}},1000);" +
                        "}catch(e){}})()", null)
                }
            }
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

        val poll = object : Runnable {
            override fun run() {
                if (done) return
                ticks++
                if (mode == "callback") {
                    if (ticks >= 300) { finishError("登录超时（5 分钟），请重试"); return }
                    handler.postDelayed(this, 1000); return
                }
                if (mode == "manual") {
                    // 697 兜底：窗内扫码登录后 token 变化，关窗带新凭据回存
                    val raw = CookieManager.getInstance().getCookie("https://xiaohuanxiong.com") ?: ""
                    for (part in raw.split(";")) {
                        val i = part.indexOf('=')
                        if (i > 0) {
                            val n = part.substring(0, i).trim()
                            val v = part.substring(i + 1).trim()
                            if ((n == "xhx_token" || n.endsWith("raccoon_token"))
                                && v.isNotEmpty() && v != injectToken) freshCred = "$n=$v"
                        }
                    }
                    if (ticks >= 600) { finishManual("timeout"); return }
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
                if (merged.isNotEmpty()) lastMerged = LinkedHashMap(merged)
                if (baseline == null && ticks >= 2) baseline = LinkedHashMap(merged)
                val raw = merged.entries.joinToString("; ") { "${it.key}=${it.value}" }
                val curPath = if (cur.isNotBlank()) Uri.parse(cur).path ?: "" else ""
                // 682 小浣熊：登录页先有游客 token，必须等微信扫码后跳回 /work 才抓，
                // 否则扫码前就关窗、验证不过，用户根本登不上。
                val onSuccessPage = successPathPrefixes.isEmpty() || successPathPrefixes.any { curPath.startsWith(it) }
                if (raw.isNotBlank() && onSuccessPage && credentialReady(raw, mode, cookieNames, cookieNameSuffixes, requiredAny, requiredAll)
                    && baselineGatePassed(merged, mode, requiredAny, requiredAll)) {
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
                if (ticks >= 300) {
                    // 690：超时同关窗恢复，有已登录证据整罐交前端验证裁决
                    if (loggedEvidence()) finishWith(lastRaw()) else finishError("登录超时（5 分钟），" + failMsg())
                    return
                }
                handler.postDelayed(this, 1000)
            }
        }
        beginLoad = {
            for (host in allowed) {
                WebStorage.getInstance().deleteOrigin("https://$host")
                WebStorage.getInstance().deleteOrigin("https://www.$host")
            }
            if (mode == "manual") {
                LoginCapturePlugin.manualActivity = this
                for (pair in injectCookies) {
                    CookieManager.getInstance().setCookie("https://xiaohuanxiong.com", "$pair; Path=/; Secure; SameSite=Lax")
                    val i = pair.indexOf('=')
                    if (i > 0 && injectToken.isEmpty()) injectToken = pair.substring(i + 1)
                }
            }
            CookieManager.getInstance().flush()
            wv.loadUrl(url)
            handler.postDelayed(poll, 1000)
        }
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
        LoginCapturePlugin.pending?.invoke(cookie, null, null)
        finish()
    }
    private fun finishError(msg: String) {
        if (done) return; done = true
        LoginCapturePlugin.pending?.invoke(null, msg, null)
        finish()
    }
    private fun failMsg(): String {
        val where = if (lastPath.isBlank()) "登录页" else "停在 $lastPath"
        val names = if (seenNames.isEmpty()) "还没读到任何登录 Cookie" else "只读到 Cookie：" + seenNames.joinToString("、")
        return "未抓到凭据（$where，$names）。请确认已登录成功并进入应用内页后稍等自动抓取，或按使用说明粘贴凭据兜底"
    }
    // 689/690 游客基线门（桌面同口径）：required cookie 未登录就下发时，
    // 必须等登录后值变化并稳定 2 秒才抓，90 秒兜底防卡死。
    private fun baselineGatePassed(merged: Map<String, String>, mode: String, requiredAny: List<String>, requiredAll: List<String>): Boolean {
        if (mode != "whole") return true
        val base = baseline ?: return false
        val required = requiredAny + requiredAll
        if (required.isEmpty()) return true
        val baseSatisfied = (requiredAny.isEmpty() || requiredAny.any { base[it]?.isNotEmpty() == true })
            && requiredAll.all { base[it]?.isNotEmpty() == true }
        if (!baseSatisfied) return true
        if (ticks >= 90) return true
        val changed = required.any { merged[it] != null && merged[it] != base[it] }
        stableTicks = if (changed) stableTicks + 1 else 0
        return stableTicks >= 2
    }

    private fun loggedEvidence(): Boolean {
        if (!wholeMode || lastMerged.isEmpty()) return false
        if (lastMerged["uid"]?.isNotEmpty() == true) return true
        val base = baseline ?: return false
        return lastMerged.keys.any { it != "acm_doc_cookie" && it != "acm_ls_capture" && it !in base }
    }

    private fun lastRaw(): String = lastMerged.entries
        .filter { it.key != "acm_ls_capture" && it.key != "acm_doc_cookie" }
        .joinToString("; ") { "${it.key}=${it.value}" }

    /** 695 手动领取关窗回报（用户返回/前端检测到账关窗/超时） */
    fun finishManual(outcome: String) {
        if (done) return; done = true
        LoginCapturePlugin.manualActivity = null
        LoginCapturePlugin.pending?.invoke(outcome, null, freshCred)
        finish()
    }

    override fun onBackPressed() {
        if (intent.getStringExtra("mode") == "manual") { finishManual("closed"); return }
        // 690 关窗恢复：登录成功后返回不算失败，快照整罐交前端验证裁决
        if (loggedEvidence()) finishWith(lastRaw())
        else finishError("登录窗口已关闭，" + failMsg())
    }
    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        webView?.destroy(); webView = null
        super.onDestroy()
    }
}
