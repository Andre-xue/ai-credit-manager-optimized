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
        var pending: ((String?, String?) -> Unit)? = null
    }

    @PluginMethod
    fun capture(call: PluginCall) {
        val url = call.getString("url") ?: run { call.reject("缺少登录地址"); return }
        if (!url.startsWith("https://")) { call.reject("只允许 https 登录页"); return }
        pending = { cookie, error ->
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
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }

    private fun jsonArrayToList(call: PluginCall, key: String): List<String> {
        val arr = call.getArray(key) ?: return emptyList()
        return (0 until arr.length()).mapNotNull { arr.optString(it, "").takeIf { s -> s.isNotBlank() } }
    }
}
