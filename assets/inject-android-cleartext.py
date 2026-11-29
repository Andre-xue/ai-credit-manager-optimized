#!/usr/bin/env python3
"""给 CI 生成的 AndroidManifest.xml 接入 network_security_config，放行明文 http（幂等）。

背景（v0.1.554 真机实证）：手机与 Mac 同网段、浏览器打开 Mac 的 /remote/ping 正常、
LocalSend 可达，但 App 内配对报「连不上 Mac」且 Mac 端无请求到达——卡在安卓传输层：
CapacitorHttp 底层 HttpURLConnection 同样受应用的 networkSecurityConfig 约束，
targetSdk 28+ 默认禁止明文，局域网 http://192.168.x.x:18923 被系统直接拦下。

口径：network-security-config 不支持 CIDR 网段写法，配对目标是用户家里任意私有
地址（192.168/10/172.16 等），无法逐个枚举，故 base-config 放行明文；应用对云端
服务的请求仍走 https，本配置只为局域网直连兜底。同时给 <application> 补
usesCleartextTraffic="true" 作双保险（有 networkSecurityConfig 时系统以其为准）。

用法: python3 assets/inject-android-cleartext.py <AndroidManifest.xml路径>
res 目录由清单路径推导（.../src/main/AndroidManifest.xml -> .../src/main/res）。
"""
import os
import re
import sys

NSC_XML = '''<?xml version="1.0" encoding="utf-8"?>
<!-- v0.1.554: 局域网配对/屏幕远程需直连 Mac 的 http://<私有地址>:18923。
     network-security-config 不支持网段写法，配对目标为任意私有局域网地址，
     故 base-config 放行明文；云端请求仍走 https，本配置仅为局域网直连兜底。 -->
<network-security-config>
    <base-config cleartextTrafficPermitted="true" />
</network-security-config>
'''


def main():
    if len(sys.argv) < 2:
        print('usage: inject-android-cleartext.py <manifest>')
        sys.exit(1)
    path = sys.argv[1]
    with open(path, 'r', encoding='utf-8') as f:
        content = f.read()
    app_m = re.search(r'<application\b[^>]*>', content)
    if not app_m:
        print('application tag not found')
        sys.exit(1)
    tag = app_m.group(0)
    new_tag = tag
    if 'android:networkSecurityConfig' not in new_tag:
        new_tag = new_tag.replace(
            '<application',
            '<application android:networkSecurityConfig="@xml/network_security_config"',
            1,
        )
        print('networkSecurityConfig attr injected')
    else:
        print('networkSecurityConfig attr already present')
    if 'android:usesCleartextTraffic' not in new_tag:
        new_tag = new_tag.replace(
            '<application',
            '<application android:usesCleartextTraffic="true"',
            1,
        )
        print('usesCleartextTraffic attr injected')
    else:
        print('usesCleartextTraffic attr already present')
    if new_tag != tag:
        content = content[:app_m.start()] + new_tag + content[app_m.end():]
        with open(path, 'w', encoding='utf-8') as f:
            f.write(content)
    # 写 res/xml/network_security_config.xml（已存在且内容一致则跳过）
    main_dir = os.path.dirname(os.path.abspath(path))
    xml_dir = os.path.join(main_dir, 'res', 'xml')
    os.makedirs(xml_dir, exist_ok=True)
    xml_path = os.path.join(xml_dir, 'network_security_config.xml')
    existing = None
    if os.path.exists(xml_path):
        with open(xml_path, 'r', encoding='utf-8') as f:
            existing = f.read()
    if existing != NSC_XML:
        with open(xml_path, 'w', encoding='utf-8') as f:
            f.write(NSC_XML)
        print('wrote', xml_path)
    else:
        print('network_security_config.xml already up to date')


if __name__ == '__main__':
    main()
