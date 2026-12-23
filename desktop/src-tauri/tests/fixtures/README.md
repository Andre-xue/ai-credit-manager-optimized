# 测试夹具说明（SEC-25）

`localhost-cert.pem` / `localhost-key.pem` 是邮件 TLS 集成测试
（`tests/mail_tls_integration.rs`）本地假 IMAP 服务器用的自签 localhost
证书与私钥，不是生产密钥、不被任何部署或客户端信任。发布包只含
`tauri.conf.json` bundle 清单内的文件，tests/ 目录不进安装包。
