package com.aicube.wol

import android.content.Context
import android.net.wifi.WifiManager
import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress

/**
 * 局域网唤醒原生层（v0.1.556）：WebView 没有 UDP 能力，magic packet 只能
 * 从原生发。网页层负责构造 102 字节唤醒包与广播目标，这里只管按「重复
 * N 轮、间隔递增」把包发到每个目标的 9/7 端口（两种 WoL 监听口都覆盖），
 * 并额外补一路按当前 Wi-Fi 的 DhcpInfo 算出的定向广播——网页层不知道
 * 手机自己的网段掩码，这一路在原生算最准。
 */
@CapacitorPlugin(name = "AcmWol")
class WolPlugin : Plugin() {

    @PluginMethod
    fun sendWol(call: PluginCall) {
        val packetB64 = call.getString("packetBase64") ?: run { call.reject("缺少唤醒包数据"); return }
        val packet = try {
            Base64.decode(packetB64, Base64.DEFAULT)
        } catch (e: Exception) {
            call.reject("唤醒包数据格式不对"); return
        }
        if (packet.size != 102) { call.reject("唤醒包长度不对（应为 102 字节）"); return }

        val targets = LinkedHashSet<String>()
        call.getArray("targets")?.let { arr ->
            for (i in 0 until arr.length()) {
                val t = arr.optString(i, "")
                if (t.isNotBlank()) targets.add(t)
            }
        }
        wifiBroadcastAddress()?.let { targets.add(it) }
        if (targets.isEmpty()) { call.reject("没有可发送的广播地址"); return }

        val port = call.getInt("port") ?: 9
        val repeats = (call.getInt("repeats") ?: 3).coerceIn(1, 8)
        val intervalMs = (call.getInt("intervalMs") ?: 400).toLong().coerceIn(100L, 2000L)
        val ports = if (port == 9) listOf(9, 7) else listOf(port)

        // 发送带递增间隔的睡眠等待，放到后台线程，别堵桥接线程
        Thread {
            var sent = 0
            var lastError: Exception? = null
            try {
                DatagramSocket().use { socket ->
                    socket.broadcast = true
                    for (round in 0 until repeats) {
                        for (target in targets) {
                            val addr = try {
                                InetAddress.getByName(target)
                            } catch (e: Exception) {
                                lastError = e; null
                            } ?: continue
                            for (p in ports) {
                                try {
                                    socket.send(DatagramPacket(packet, packet.size, addr, p))
                                    sent++
                                } catch (e: Exception) {
                                    lastError = e
                                }
                            }
                        }
                        if (round < repeats - 1) Thread.sleep(intervalMs * (round + 1))
                    }
                }
            } catch (e: Exception) {
                lastError = e
            }
            if (sent > 0) {
                val ret = JSObject()
                ret.put("sent", sent)
                call.resolve(ret)
            } else {
                call.reject("唤醒包一个都没发出去：${lastError?.message ?: "未知原因"}")
            }
        }.start()
    }

    /** 当前 Wi-Fi 的定向广播地址：(ip & netmask) | ~netmask（DhcpInfo 是小端 int）；拿不到返回 null */
    private fun wifiBroadcastAddress(): String? {
        return try {
            val wm = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return null
            @Suppress("DEPRECATION")
            val dhcp = wm.dhcpInfo ?: return null
            if (dhcp.ipAddress == 0 || dhcp.netmask == 0) return null
            val broadcast = (dhcp.ipAddress and dhcp.netmask) or dhcp.netmask.inv()
            InetAddress.getByAddress(
                byteArrayOf(
                    (broadcast and 0xff).toByte(),
                    (broadcast shr 8 and 0xff).toByte(),
                    (broadcast shr 16 and 0xff).toByte(),
                    (broadcast shr 24 and 0xff).toByte(),
                )
            ).hostAddress
        } catch (e: Exception) {
            null
        }
    }
}
