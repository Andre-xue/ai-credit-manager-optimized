package com.aicube.logincapture

import android.content.Intent
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "AcmLoginCapture")
class LoginCapturePlugin : Plugin() {
    companion object {
        var pending: ((String?, String?, String?) -> Unit)? = null
        // 695 手动领取窗 Activity 引用，前端检测到账后 closeManualClaim 关窗
        var manualActivity: LoginCaptureActivity? = null
    }

    /** 695 小浣熊一键手动领取：注入该账号登录 cookie 打开已登录工作台，
     *  用户本人过滑块；关窗/超时回报 outcome，前端查状态定性不误报。 */
    @PluginMethod
    fun manualClaim(call: PluginCall) {
        val url = call.getString("url") ?: run { call.reject("缺少领取地址"); return }
        if (url != "https://xiaohuanxiong.com/work/home") { call.reject("只允许小浣熊工作台领取页"); return }
        val cookies = jsonArrayToList(call, "cookies")
        if (cookies.isEmpty() || cookies.any {
            val i = it.indexOf('=')
            i <= 0 || !(it.substring(0, i) == "xhx_token" || it.substring(0, i).endsWith("raccoon_token"))
        }) { call.reject("小浣熊登录凭据不合法，请在账户池重新登录后再领取"); return }
        pending = { outcome, error, credential ->
            pending = null
            if (!outcome.isNullOrBlank()) {
                val ret = JSObject(); ret.put("outcome", outcome)
                if (!credential.isNullOrBlank()) ret.put("credential", credential)
                call.resolve(ret)
            } else {
                call.reject(error ?: "领取窗口已关闭")
            }
        }
        val intent = Intent(context, LoginCaptureActivity::class.java).apply {
            putExtra("url", url)
            putExtra("cookieUrl", url)
            putExtra("title", call.getString("title") ?: "商汤小浣熊领取")
            putExtra("mode", "manual")
            putStringArrayListExtra("allowedHosts", ArrayList(jsonArrayToList(call, "allowedHosts")))
            putStringArrayListExtra("injectCookies", ArrayList(cookies))
            putExtra("accountSlot", call.getString("accountSlot") ?: "")
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }

    @PluginMethod
    fun closeManualClaim(call: PluginCall) {
        manualActivity?.finishManual("closed")
        call.resolve()
    }

    @PluginMethod
    fun capture(call: PluginCall) {
        val url = call.getString("url") ?: run { call.reject("缺少登录地址"); return }
        if (!url.startsWith("https://")) { call.reject("只允许 https 登录页"); return }
        pending = { cookie, error, _ ->
            pending = null
            if (!cookie.isNullOrBlank()) {
                val ret = JSObject(); ret.put("cookie", cookie); call.resolve(ret)
            } else {
                call.reject(error ?: "登录窗口已关闭，未抓到凭据，可重试")
            }
        }
        val intent = Intent(context, LoginCaptureActivity::class.java).apply {
            putExtra("url", url)
            putExtra("cookieUrl", call.getString("cookieUrl") ?: url)
            putExtra("title", call.getString("title") ?: "登录")
            putExtra("mode", call.getString("mode") ?: "value")
            putExtra("callbackHost", call.getString("callbackHost") ?: "")
            putExtra("callbackPath", call.getString("callbackPath") ?: "")
            putStringArrayListExtra("allowedHosts", ArrayList(jsonArrayToList(call, "allowedHosts")))
            putStringArrayListExtra("cookieNames", ArrayList(jsonArrayToList(call, "cookieNames")))
            putStringArrayListExtra("cookieNameSuffixes", ArrayList(jsonArrayToList(call, "cookieNameSuffixes")))
            putStringArrayListExtra("successPathPrefixes", ArrayList(jsonArrayToList(call, "successPathPrefixes")))
            putStringArrayListExtra("requiredAny", ArrayList(jsonArrayToList(call, "requiredAny")))
            putStringArrayListExtra("requiredAll", ArrayList(jsonArrayToList(call, "requiredAll")))
            putStringArrayListExtra("cookieUrls", ArrayList(jsonArrayToList(call, "cookieUrls")))
            putStringArrayListExtra("storageKeys", ArrayList(jsonArrayToList(call, "storageKeys")))
            putExtra("accountSlot", call.getString("accountSlot") ?: "")
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }

    private fun jsonArrayToList(call: PluginCall, key: String): List<String> {
        val arr = call.getArray(key) ?: return emptyList()
        return (0 until arr.length()).mapNotNull { arr.optString(it, "").takeIf { s -> s.isNotBlank() } }
    }
}
