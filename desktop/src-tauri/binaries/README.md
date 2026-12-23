# binaries/ 占位说明（DUP-10）

三个 `acm-*-aarch64-apple-darwin` 都是文本占位脚本，不是预编译二进制。
Tauri externalBin 要求打包时文件存在；release.yml 在 Tauri build 之前用
swiftc 从对应 Swift 源码（biometric/、keychain/、screencast/）现编覆盖，
编译失败 job 直接失败，绝不把占位文件打包发出去。本地打包前需同样现编。
