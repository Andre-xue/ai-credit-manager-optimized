#!/usr/bin/env python3
"""给 CI 生成的 AndroidManifest.xml 接入 network_security_config（幂等）。

704 SEC-08：此前 base-config 全局放行明文 http，任何公网 http 都不被
系统拦。现收紧为：base-config 禁止明文，仅 localhost/127.0.0.1 域名
放行（本机服务）。局域网/Tailscale 直连 Mac 的 http://<私有地址> 不走
系统 HTTP 栈——由原生插件 acm-direct-http 在插件内校验目标为私网地址
后用 raw socket 发（不受 NSC 约束、且公网地址在插件层被拒），故 NSC
无需、也不支持 CIDR 网段写法枚举私有段。公网请求一律 https。

用法: python3 assets/inject-android-cleartext.py <AndroidManifest.xml路径>
res 目录由清单路径推导（.../src/main/AndroidManifest.xml -> .../src/main/res）。
"""
import os
import re
import sys

NSC_XML = '''<?xml version="1.0" encoding="utf-8"?>
<!-- 704 SEC-08: 明文默认禁止；仅本机回环放行。局域网/Tailscale 直连
     经原生插件私网校验 + raw socket，不经系统 HTTP 栈。 -->
<network-security-config>
    <base-config cleartextTrafficPermitted="false" />
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">localhost</domain>
        <domain includeSubdomains="false">127.0.0.1</domain>
    </domain-config>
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
    # 704：显式 usesCleartextTraffic=false（旧版注入的 true 也纠正过来；
    # 有 networkSecurityConfig 时系统以其为准，此处作双保险口径一致）
    if 'android:usesCleartextTraffic="true"' in new_tag:
        new_tag = new_tag.replace(
            'android:usesCleartextTraffic="true"',
            'android:usesCleartextTraffic="false"',
        )
        print('usesCleartextTraffic corrected to false')
    elif 'android:usesCleartextTraffic' not in new_tag:
        new_tag = new_tag.replace(
            '<application',
            '<application android:usesCleartextTraffic="false"',
            1,
        )
        print('usesCleartextTraffic=false injected')
    if new_tag != tag:
        content = content[:app_m.start()] + new_tag + content[app_m.end():]
        with open(path, 'w', encoding='utf-8') as f:
            f.write(content)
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
