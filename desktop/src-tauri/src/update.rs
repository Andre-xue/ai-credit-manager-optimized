// v0.1.714 DUP-04 大文件拆分：应用更新（镜像下载、签名校验、安装与关窗闸门）。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

/// 更新镜像源（v0.1.346）：GitHub 直连 + 国内常用加速前缀，测速选最快、慢/断自动切换
pub(crate) const UPDATE_MIRRORS: [&str; 4] = [
    "https://gh-proxy.com/https://github.com",
    "https://ghproxy.net/https://github.com",
    "https://ghfast.top/https://github.com",
    "https://github.com",
];
pub(crate) const UPDATE_REPO: &str = "Andre-xue/ai-credit-manager-optimized";

/// 更新下载进度（v0.1.495：通道同时带总大小。此前只报已下载字节，前端算不出
/// 百分比、进度条永远 0%——手动弹窗与后台下载都只能干显示「已下载 X MB」，
/// 正是「点了下载并安装几乎没反馈」的实处。total=0 表示源站未给长度。）
#[derive(Clone, serde::Serialize)]
pub(crate) struct UpdateDlProgress {
    pub(crate) downloaded: u64,
    pub(crate) total: u64,
}

// ---------------- 更新链诊断日志（v0.1.498） ----------------
// ~/.ai-credit-manager/update/diag.log：检查、下载、安装、关窗闸门各环节
// 记一行（事件名 + 版本/通道/字节/耗时/错误类别）。474/495 的更新链无头
// 自测通过、真机未过且无从定位——本日志是下次真机出问题时的定位依据。
// 口径仿 translator diag：只记事件与量，URL 只记主机名，不记任何凭据。

pub(crate) fn update_diag_path() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(std::path::PathBuf::from(home).join(".ai-credit-manager").join("update").join("diag.log"))
}

pub(crate) fn update_utc_stamp(secs: u64) -> String {
    // unix 秒 → UTC YYYY-MM-DD HH:MM:SS（civil-from-days 算法，无外部依赖）
    let days = (secs / 86_400) as i64;
    let tod = secs % 86_400;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}Z",
        year, m, d,
        tod / 3600, (tod % 3600) / 60, tod % 60
    )
}

pub fn update_diag(event: &str, detail: &str) {
    let Some(path) = update_diag_path() else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let clean: String = detail.replace('\n', " ").chars().take(300).collect();
    let line = format!("{} {} {}\n", update_utc_stamp(secs), event, clean);
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = f.write_all(line.as_bytes());
    }
}

/// URL 只取主机名落盘（不记路径与查询参数）
pub(crate) fn update_url_host(url: &str) -> String {
    url.split("://").nth(1).and_then(|r| r.split('/').next()).unwrap_or("").to_string()
}

/// 前端更新链事件落盘（check、gate、install 决策等 TS 侧事件经此进来）
#[tauri::command]
pub(crate) fn update_diag_note(event: String, detail: String) {
    update_diag(&event, &detail);
}

/// 读诊断日志（设置页「复制日志」用；文件过长时只回尾部 64KB）
#[tauri::command]
pub(crate) fn update_diag_read() -> Result<String, String> {
    let Some(path) = update_diag_path() else { return Err("拿不到日志路径".into()) };
    let data = std::fs::read(&path).map_err(|e| e.to_string())?;
    let start = data.len().saturating_sub(64 * 1024);
    Ok(String::from_utf8_lossy(&data[start..]).to_string())
}

/// 诊断日志所在目录（设置页「打开目录」用；不存在时先建）
#[tauri::command]
pub(crate) fn update_diag_dir() -> Result<String, String> {
    let Some(path) = update_diag_path() else { return Err("拿不到日志路径".into()) };
    let dir = path.parent().ok_or("日志路径异常")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

/// 测速：对每个候选源拉前 32KB，按耗时排序（失败排最后）
pub(crate) fn probe_mirror_order(path: &str) -> Vec<String> {
    let client = match reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .connect_timeout(std::time::Duration::from_secs(4))
        .build()
    {
        Ok(c) => c,
        Err(_) => return UPDATE_MIRRORS.iter().map(|m| format!("{m}/{UPDATE_REPO}/{path}")).collect(),
    };
    let mut scored: Vec<(u128, String)> = Vec::new();
    for m in UPDATE_MIRRORS {
        let url = format!("{m}/{UPDATE_REPO}/{path}");
        let t0 = std::time::Instant::now();
        let ok = client
            .get(&url)
            .header("Range", "bytes=0-32767")
            .send()
            .and_then(|r| r.bytes())
            .map(|b| !b.is_empty())
            .unwrap_or(false);
        let ms = if ok { t0.elapsed().as_millis() } else { u128::MAX };
        scored.push((ms, url));
    }
    scored.sort_by_key(|(ms, _)| *ms);
    scored.into_iter().map(|(_, u)| u).collect()
}

/// 更新包临时目录：快速通道下载落盘处，安装时路径必须限在此目录内
/// （v0.1.702，BUG-07）。下载与安装复核共用同一定义，避免两处口径漂移。
pub(crate) fn update_tmp_dir() -> std::path::PathBuf {
    std::env::temp_dir().join("acm-update")
}

/// 校验快速通道的下载路径形状（v0.1.702，SEC-01）：只允许
/// `releases/download/v<版本>/<文件名>`，且文件名与 file_name 一致、
/// 版本与前端声明版本一致。镜像只能加速传输这条固定路径下的字节，
/// 不能把下载指向别的仓库路径或别的版本。返回路径中的版本号。
pub(crate) fn validate_update_path(path: &str, file_name: &str, version: Option<&str>) -> Result<String, String> {
    if file_name.is_empty()
        || file_name.contains('/')
        || file_name.contains('\\')
        || file_name == "."
        || file_name == ".."
    {
        return Err("更新包文件名不合法，已回退官方签名更新通道".into());
    }
    let rest = path
        .strip_prefix("releases/download/v")
        .ok_or("更新包下载路径不合法，已回退官方签名更新通道")?;
    let (ver, file) = rest
        .split_once('/')
        .ok_or("更新包下载路径不合法，已回退官方签名更新通道")?;
    if file != file_name
        || ver.is_empty()
        || ver.contains("..")
        || !ver.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        || !ver.chars().any(|c| c.is_ascii_digit())
    {
        return Err("更新包下载路径不合法，已回退官方签名更新通道".into());
    }
    if let Some(v) = version.map(|s| s.trim().trim_start_matches('v')).filter(|s| !s.is_empty()) {
        if v != ver {
            return Err("更新包版本与下载路径不一致，已回退官方签名更新通道".into());
        }
    }
    Ok(ver.to_string())
}

/// 内置 updater 公钥（v0.1.702，SEC-01）：直接读编译期嵌入的
/// tauri.conf.json 里 plugins.updater.pubkey，与官方签名通道同一把
/// 公钥、单一来源，不在 Rust 里再抄一份常量防漂移。
pub(crate) fn updater_pubkey_b64() -> Result<String, String> {
    let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
        .map_err(|e| format!("内置更新配置解析失败：{e}"))?;
    conf.get("plugins")
        .and_then(|p| p.get("updater"))
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str())
        .filter(|k| !k.trim().is_empty())
        .map(|k| k.trim().to_string())
        .ok_or_else(|| "内置更新公钥缺失，已回退官方签名更新通道".to_string())
}

/// base64 文本 → 原文（Tauri 的 pubkey 与 .sig 资产都是
/// 「minisign 文件文本再 base64 一层」的形态）。
pub(crate) fn decode_b64_text(s: &str) -> Result<String, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(s.trim().as_bytes())
        .map_err(|e| format!("base64 解码失败：{e}"))?;
    String::from_utf8(bytes).map_err(|e| format!("解码后不是文本：{e}"))
}

/// minisign 验签纯函数（v0.1.702，SEC-01）：用给定公钥校验字节与
/// 签名，成功时返回签名 trusted comment 里声明的版本号（若有）。
/// trusted comment 本身带全局签名，verify 通过即其内容可信，可用它
/// 绑定「这份包确实是声明的那个版本」，防镜像拿旧版真包顶替新版。
pub(crate) fn verify_minisign(pubkey_b64: &str, bytes: &[u8], signature_b64: &str) -> Result<Option<String>, String> {
    let pk_text = decode_b64_text(pubkey_b64)?;
    let public_key = minisign_verify::PublicKey::decode(&pk_text)
        .map_err(|e| format!("内置更新公钥解析失败：{e}"))?;
    let sig_text = decode_b64_text(signature_b64)?;
    let signature = minisign_verify::Signature::decode(&sig_text)
        .map_err(|e| format!("更新包签名解析失败：{e}"))?;
    public_key
        .verify(bytes, &signature, false)
        .map_err(|_| "更新包签名校验失败（minisign），已回退官方签名更新通道".to_string())?;
    let trusted_version = sig_text
        .lines()
        .find(|l| l.starts_with("trusted comment:"))
        .and_then(|l| {
            l.split('\t')
                .find_map(|part| part.trim().strip_prefix("version:").map(|v| v.trim().to_string()))
        })
        .filter(|v| !v.is_empty());
    Ok(trusted_version)
}

/// 用内置公钥验签并核对版本绑定（v0.1.702）：期望版本给定时，
/// 签名 trusted comment 必须声明同一版本，否则按校验失败处理。
pub(crate) fn verify_update_signature(bytes: &[u8], signature_b64: &str, expect_version: Option<&str>) -> Result<(), String> {
    let trusted = verify_minisign(&updater_pubkey_b64()?, bytes, signature_b64)?;
    if let Some(expect) = expect_version.map(|s| s.trim().trim_start_matches('v')).filter(|s| !s.is_empty()) {
        match trusted.as_deref() {
            Some(v) if v == expect => {}
            _ => {
                return Err(format!(
                    "更新包签名声明的版本与期望版本 {expect} 不一致，已回退官方签名更新通道"
                ));
            }
        }
    }
    Ok(())
}

/// 收集签名候选（v0.1.702）：前端从权威 latest.json 带入的签名
/// 直接用（验签会核对它与包/版本是否匹配，带错只会验不过并回落
/// 官方通道），不再逐源拉 .sig 拖慢下载；未带签名时才逐源拉
/// `{path}.sig` 资产——签名自带公钥校验、来源不可信也无妨，
/// 镜像给假签名只会验不过，逐个候选试到通过为止。
pub(crate) fn fetch_signature_candidates(
    client: &reqwest::blocking::Client,
    path: &str,
    provided: Option<&str>,
) -> Vec<String> {
    if let Some(sig) = provided.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        return vec![sig.to_string()];
    }
    let mut out: Vec<String> = Vec::new();
    for base in UPDATE_MIRRORS {
        let url = format!("{base}/{UPDATE_REPO}/{path}.sig");
        if let Ok(r) = client.get(&url).timeout(std::time::Duration::from_secs(8)).send() {
            if r.status().is_success() {
                if let Ok(text) = r.text() {
                    let sig = text.trim().to_string();
                    if !sig.is_empty() && !out.contains(&sig) {
                        out.push(sig);
                    }
                }
            }
        }
    }
    out
}

/// 已下载更新包的校验记录侧车文件（v0.1.702，BUG-07）：下载验签
/// 通过后把版本号/文件名/SHA-256/签名记在包旁，安装前据此复核——
/// 下载完成到用户确认安装之间包被替换，复核必失败。
pub(crate) fn update_meta_path(dest: &std::path::Path) -> std::path::PathBuf {
    std::path::PathBuf::from(format!("{}.acm-meta.json", dest.to_string_lossy()))
}

/// 安装前复核已下载更新包（v0.1.702，SEC-01/BUG-07）：路径必须
/// 位于更新临时目录内且文件名一致；侧车记录必须齐全；文件当前
/// SHA-256 必须与下载时记录一致；minisign 签名必须再次验过且
/// 版本绑定一致。任一步失败都拒绝安装，由前端回落官方通道。
pub(crate) fn verify_downloaded_package(
    dest: &std::path::Path,
    file_name: &str,
    expect_version: Option<&str>,
) -> Result<(), String> {
    if file_name.is_empty() || file_name.contains('/') || file_name.contains('\\') {
        return Err("更新包文件名不合法，已回退官方签名更新通道".into());
    }
    let canon = dest
        .canonicalize()
        .map_err(|_| "已下载的更新包不存在（可能已被系统清理），请重新下载".to_string())?;
    let tmp = update_tmp_dir()
        .canonicalize()
        .map_err(|_| "更新临时目录不存在，请重新下载".to_string())?;
    if canon.parent() != Some(tmp.as_path())
        || canon.file_name().map(|n| n.to_string_lossy().to_string()).as_deref() != Some(file_name)
    {
        update_diag("install-verify-fail", &format!("file={file_name} reason=path-outside-update-dir"));
        return Err("更新包不在应用更新目录内，拒绝安装，已回退官方签名更新通道".into());
    }
    let meta_text = std::fs::read_to_string(update_meta_path(&canon)).map_err(|_| {
        update_diag("install-verify-fail", &format!("file={file_name} reason=meta-missing"));
        "已下载更新包缺少校验记录，拒绝安装，已回退官方签名更新通道".to_string()
    })?;
    let meta: serde_json::Value = serde_json::from_str(&meta_text)
        .map_err(|_| "已下载更新包校验记录损坏，拒绝安装，已回退官方签名更新通道".to_string())?;
    let meta_version = meta.get("version").and_then(|v| v.as_str()).unwrap_or("");
    let meta_file = meta.get("fileName").and_then(|v| v.as_str()).unwrap_or("");
    let meta_sha = meta.get("sha256").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
    let meta_sig = meta.get("signature").and_then(|v| v.as_str()).unwrap_or("");
    if meta_file != file_name || meta_version.is_empty() || meta_sha.is_empty() || meta_sig.is_empty() {
        update_diag("install-verify-fail", &format!("file={file_name} reason=meta-incomplete"));
        return Err("已下载更新包校验记录不完整，拒绝安装，已回退官方签名更新通道".into());
    }
    if let Some(expect) = expect_version.map(|s| s.trim().trim_start_matches('v')).filter(|s| !s.is_empty()) {
        if expect != meta_version {
            update_diag("install-verify-fail", &format!("file={file_name} reason=version-mismatch"));
            return Err("已下载更新包版本与待安装版本不一致，拒绝安装，已回退官方签名更新通道".into());
        }
    }
    use sha2::Digest;
    let bytes = std::fs::read(&canon).map_err(|e| e.to_string())?;
    let got = format!("{:x}", sha2::Sha256::digest(&bytes));
    if got != meta_sha {
        update_diag("install-verify-fail", &format!("file={file_name} reason=sha256-mismatch"));
        return Err("已下载更新包哈希复核不一致（文件可能已被替换），拒绝安装，已回退官方签名更新通道".into());
    }
    verify_update_signature(&bytes, meta_sig, Some(meta_version)).inspect_err(|_| {
        update_diag("install-verify-fail", &format!("file={file_name} reason=signature"));
    })?;
    update_diag("install-verify-ok", &format!("file={file_name} version={meta_version}"));
    Ok(())
}

/// 更新包下载（v0.1.346 的下载半段，v0.1.474 拆出；v0.1.702 安全
/// 重做 SEC-01）：镜像只加速传输字节——安装包逐源下载后必须用
/// 内置公钥验 minisign 签名（.sig 候选逐个试），验过才落盘并写
/// 校验记录侧车；旧版只比镜像同源的 SHA256SUMS.txt，镜像可同时
/// 替换清单、校验和与安装包，现已废弃该判定（SHA-256 只在验签
/// 通过后记录，供安装前复核文件未被替换）。只下载不安装——后台
/// 自动更新先把包下好，用户确认或关窗时再调
/// update_install_downloaded 安装；手动流程走 update_fast_install。
pub(crate) fn download_update_package(
    path: &str,
    file_name: &str,
    version: Option<&str>,
    signature: Option<&str>,
    on_progress: &tauri::ipc::Channel<UpdateDlProgress>,
) -> Result<(std::path::PathBuf, String), String> {
    use sha2::Digest;
    let ver = validate_update_path(path, file_name, version)?;
    let order = probe_mirror_order(path);
    // v0.1.498：client 本身只设 connect_timeout——正文读取的卡死防护在
    // download_with_watchdog 里用线程监督实现（reqwest blocking 的 read
    // 没有单步超时，代理掐流时可无限阻塞，见该函数注释）。
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;
    update_diag("download-start", &format!("file={file_name} version={ver} channel=mirror"));
    let dl_t0 = std::time::Instant::now();
    // 先备齐签名候选：一个都拿不到就不必下载安装包，直接回落官方通道。
    let sig_candidates = fetch_signature_candidates(&client, path, signature);
    if sig_candidates.is_empty() {
        update_diag("download-signature-missing", &format!("file={file_name} version={ver}"));
        return Err("拿不到更新包签名（.sig），已回退官方签名更新通道".into());
    }
    let tmp_dir = update_tmp_dir();
    let _ = std::fs::create_dir_all(&tmp_dir);
    let dest = tmp_dir.join(file_name);
    let mut last_err = String::new();
    for url in &order {
        let _ = std::fs::remove_file(&dest);
        let _ = std::fs::remove_file(update_meta_path(&dest));
        if let Err(e) = download_with_watchdog(&client, url, &dest, on_progress) {
            update_diag(
                "download-attempt-fail",
                &format!("host={} err={}", update_url_host(url), e.chars().take(80).collect::<String>()),
            );
            last_err = e;
            continue;
        }
        let bytes = match std::fs::read(&dest) {
            Ok(b) => b,
            Err(e) => {
                last_err = e.to_string();
                continue;
            }
        };
        // 验签：任一候选签名通过即认定包为官方构建；全不过说明该源
        // 字节被替换或损坏，删包换下一源，绝不带着未验包往下走。
        let chosen_sig = sig_candidates
            .iter()
            .find(|sig| verify_update_signature(&bytes, sig, Some(&ver)).is_ok());
        let Some(chosen_sig) = chosen_sig else {
            update_diag(
                "download-signature-fail",
                &format!("file={file_name} version={ver} host={}", update_url_host(url)),
            );
            let _ = std::fs::remove_file(&dest);
            last_err = "更新包签名校验失败（minisign），已回退官方签名更新通道".into();
            continue;
        };
        let sha = format!("{:x}", sha2::Sha256::digest(&bytes));
        let meta = serde_json::json!({
            "version": ver,
            "fileName": file_name,
            "sha256": sha,
            "signature": chosen_sig,
        });
        if let Err(e) = std::fs::write(update_meta_path(&dest), meta.to_string()) {
            let _ = std::fs::remove_file(&dest);
            return Err(format!("更新包校验记录写入失败：{e}，已回退官方签名更新通道"));
        }
        update_diag(
            "download-done",
            &format!(
                "file={file_name} version={ver} channel=mirror host={} bytes={} verified=minisign elapsed_ms={}",
                update_url_host(url),
                bytes.len(),
                dl_t0.elapsed().as_millis()
            ),
        );
        return Ok((dest, url.clone()));
    }
    update_diag("download-fail", &format!("file={file_name} version={ver} channel=mirror elapsed_ms={}", dl_t0.elapsed().as_millis()));
    if last_err.contains("签名校验失败") {
        Err(last_err)
    } else {
        Err(format!("所有镜像下载失败：{last_err}，已回退官方签名更新通道"))
    }
}

/// 更新快速安装（v0.1.346）：下载（测速换源 + minisign 验签）后
/// 安装前再复核一遍（路径/哈希/签名），通过才按平台安装：macOS
/// 解压替换 .app 并重启；Windows 运行安装器；其他平台报错由前端
/// 回退官方 updater。
/// v0.1.503：改 async + spawn_blocking——旧实现是同步命令，Tauri 同步命令
/// 在主线程执行，整段下载（测速+流式拉包+SHA256）把 UI 线程堵死，真机
/// 表现为点下载后 macOS 彩色转圈、窗口无响应（2026-11-27 实证）。
#[tauri::command]
pub(crate) async fn update_fast_install(
    app: tauri::AppHandle,
    path: String,
    file_name: String,
    version: Option<String>,
    signature: Option<String>,
    on_progress: tauri::ipc::Channel<UpdateDlProgress>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (dest, used_url) = download_update_package(
            &path,
            &file_name,
            version.as_deref(),
            signature.as_deref(),
            &on_progress,
        )?;
        verify_downloaded_package(&dest, &file_name, version.as_deref())?;
        install_downloaded_update(&app, &dest, &file_name, version.as_deref())?;
        Ok(used_url)
    })
    .await
    .map_err(|e| format!("更新任务异常结束：{e}"))?
}

/// 后台下载更新包（v0.1.474）：只下载+验签、落盘，返回绝对路径，
/// 不安装。v0.1.503：同 update_fast_install，改 async + spawn_blocking
/// 离主线程。
#[tauri::command]
pub(crate) async fn update_fast_download(
    path: String,
    file_name: String,
    version: Option<String>,
    signature: Option<String>,
    on_progress: tauri::ipc::Channel<UpdateDlProgress>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (dest, _used_url) = download_update_package(
            &path,
            &file_name,
            version.as_deref(),
            signature.as_deref(),
            &on_progress,
        )?;
        Ok(dest.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("下载任务异常结束：{e}"))?
}

/// 安装此前 update_fast_download 已下载并验签过的更新包（v0.1.474；
/// v0.1.702 安装前强制复核 BUG-07：路径限更新临时目录、哈希与
/// 下载记录比对、minisign 签名重验，任一不过拒绝安装）。
/// macOS/Windows 安装成功即重启进新版（进程在本调用内退出/交棒）。
/// v0.1.503：改 async + spawn_blocking——解压/校验/替换 .app 同样是耗时
/// 同步活，留在主线程会冻结界面（安装遮罩动画都转不动）。
#[tauri::command]
pub(crate) async fn update_install_downloaded(
    app: tauri::AppHandle,
    file_path: String,
    file_name: String,
    version: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dest = std::path::PathBuf::from(&file_path);
        verify_downloaded_package(&dest, &file_name, version.as_deref())?;
        install_downloaded_update(&app, &dest, &file_name, version.as_deref())
    })
    .await
    .map_err(|e| format!("安装任务异常结束：{e}"))?
}

/// 下载线程 → 监督线程的消息（v0.1.498 线程监督看门狗）
pub(crate) enum DlMsg {
    Progress(u64),
    Done(Result<(), String>),
}

/// 流式下载 + 双层看门狗（v0.1.498 重做监督方式）：
/// - 速度层（下载线程内）：每 8 秒窗口下载量 <240KB 判定太慢，中断换源；
/// - 卡死层（监督线程）：实际 read 关进下载线程，主线程每收到一口字节就
///   重置 20 秒期限，连续 20 秒无字节 = 连接被掐流卡死，判 stall-timeout
///   换源。此前 read 直接在命令线程里跑且没有任何单步超时——镜像经本机
///   代理中途掐流（连接不断、字节不再来）时 read 无限阻塞，速度看门狗只
///   在 read 返回后才检查、永远轮不到触发，前端无限菊花（2026-11-27 真
///   机实证）。判卡死后下载线程随连接断开自行消亡（每源至多漏一个线程；
///   下一源尝试前会先删目标文件，其迟到写入不影响校验环节）。
pub(crate) fn download_with_watchdog(
    client: &reqwest::blocking::Client,
    url: &str,
    dest: &std::path::Path,
    on_progress: &tauri::ipc::Channel<UpdateDlProgress>,
) -> Result<(), String> {
    use std::sync::mpsc;
    let client = client.clone();
    let url = url.to_string();
    let dest = dest.to_path_buf();
    let ch = on_progress.clone();
    let (tx, rx) = mpsc::channel::<DlMsg>();
    std::thread::spawn(move || {
        let r = download_stream(&client, &url, &dest, &ch, &tx);
        let _ = tx.send(DlMsg::Done(r));
    });
    loop {
        match rx.recv_timeout(std::time::Duration::from_secs(20)) {
            Ok(DlMsg::Progress(_)) => continue,
            Ok(DlMsg::Done(r)) => return r,
            Err(mpsc::RecvTimeoutError::Timeout) => return Err("stall-timeout".into()),
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err("下载线程意外结束".into()),
        }
    }
}

/// 实际流式下载（在下载线程里跑）：逐块落盘 + 进度上报 + 速度看门狗
pub(crate) fn download_stream(
    client: &reqwest::blocking::Client,
    url: &str,
    dest: &std::path::Path,
    on_progress: &tauri::ipc::Channel<UpdateDlProgress>,
    tx: &std::sync::mpsc::Sender<DlMsg>,
) -> Result<(), String> {
    use std::io::{Read, Write};
    let mut resp = client.get(url).send().map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let total = resp.content_length().unwrap_or(0);
    let mut file = std::fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut buf = [0u8; 65536];
    let mut total_bytes: u64 = 0;
    let start = std::time::Instant::now();
    let mut window_start = std::time::Instant::now();
    let mut window_bytes: u64 = 0;
    loop {
        let n = resp.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        total_bytes += n as u64;
        window_bytes += n as u64;
        let _ = on_progress.send(UpdateDlProgress { downloaded: total_bytes, total });
        let _ = tx.send(DlMsg::Progress(total_bytes));
        if window_start.elapsed() >= std::time::Duration::from_secs(8) {
            if start.elapsed() > std::time::Duration::from_secs(10) && window_bytes < 240 * 1024 {
                return Err("该镜像速度过慢，自动切换".into());
            }
            window_start = std::time::Instant::now();
            window_bytes = 0;
        }
    }
    if total_bytes < 1024 * 1024 {
        return Err("下载内容异常过小".into());
    }
    Ok(())
}

// ---------------- 更新后重启布防（v0.1.500 重做） ----------------
// 495 的做法：Command 裸 spawn 一个 /bin/sh -c 一行脚本守 PID 再 open。
// 真机实证（498→499，diag.log 全文）：下载、安装落盘全成，唯独新版没被
// 拉起来，且脚本死活、open 成败在日志里完全无痕。审计结论：
// ① 派发是裸 spawn——没 setsid、没新进程组、stdio 全继承、Child 句柄
//    立即丢弃；脚本与 App 同进程组/会话，存活寄托于「孤儿被 launchd
//    收养」的未受控假设，以进程组为单位的终止/回收会连带带走它；
// ② while kill -0 无超时：PID 僵尸（kill -0 对僵尸仍成功）或被复用
//    时死循环，open 永不执行；
// ③ open 目标是正式安装路径、替换在派脚本前已同步完成——这两项无误；
// ④ open 零记录：退出码无人接收，脚本无任何日志。
// 本版改法：脚本落盘为独立文件（模板 relaunch.sh.tmpl，可事后检查），
// 交 launchd 瞬时任务托管（归 PID 1 管，与本进程会话/进程组脱钩），
// launchctl 不可用时兜底 detached 子进程（新进程组 + stdio 全关）；
// 脚本内等 PID（带僵尸判定与 120 秒上限）→ 等版本标识变为新版 →
// open 重试 5 次，每步追加写 diag.log；Rust 侧另在退出前记
// relaunch-armed 并落「待确认安装」标记，新进程启动时据标记补
// install-done 并清标记（见 confirm_pending_install）。

/// 单引号包裹并转义（脚本生成用纯函数，可单测）
pub(crate) fn shell_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// 生成更新后重启脚本（纯函数，可单测）：模板 relaunch.sh.tmpl 随源码
/// 编译进来，这里只做占位符替换，外部值一律经单引号转义后注入。
pub(crate) fn build_relaunch_script(old_pid: u32, bundle: &str, diag_log: &str, expect_version: &str, label: &str) -> String {
    const TMPL: &str = include_str!("relaunch.sh.tmpl");
    TMPL.replace("__ACM_OLD_PID__", &old_pid.to_string())
        .replace("__ACM_BUNDLE__", &shell_single_quote(bundle))
        .replace("__ACM_DIAG__", &shell_single_quote(diag_log))
        .replace("__ACM_EXPECT__", &shell_single_quote(expect_version))
        .replace("__ACM_LABEL__", &shell_single_quote(label))
}

/// 从 Info.plist 的 XML 文本里取 CFBundleShortVersionString（纯函数，
/// 可单测；plist 为二进制时取不到、返回 None，调用方不因此阻断）
pub(crate) fn parse_short_version(plist_text: &str) -> Option<String> {
    let key = plist_text.find("CFBundleShortVersionString")?;
    let rest = &plist_text[key..];
    let open = rest.find("<string>")? + "<string>".len();
    let close = rest[open..].find("</string>")? + open;
    let v = rest[open..close].trim();
    if v.is_empty() { None } else { Some(v.to_string()) }
}

/// 读某个 .app 当前落盘的版本标识（替换完成后取新包的真实版本）
pub(crate) fn bundle_short_version(bundle: &std::path::Path) -> Option<String> {
    let text = std::fs::read_to_string(bundle.join("Contents").join("Info.plist")).ok()?;
    parse_short_version(&text)
}

pub(crate) fn update_dir_path() -> Option<std::path::PathBuf> {
    update_diag_path().and_then(|p| p.parent().map(|d| d.to_path_buf()))
}

pub(crate) fn pending_install_path() -> Option<std::path::PathBuf> {
    update_dir_path().map(|d| d.join("pending-install.json"))
}

/// 安装退出前落「待确认安装」标记：目标版本号 + 布防时刻（unix 秒）
pub(crate) fn write_pending_install_marker(version: &str) {
    let Some(path) = pending_install_path() else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let ver = version.replace('\\', "\\\\").replace('"', "\\\"");
    let _ = std::fs::write(&path, format!("{{\"version\":\"{ver}\",\"armed_at\":{secs}}}"));
}

#[derive(Debug, PartialEq)]
pub(crate) enum PendingInstallVerdict {
    Confirmed,
    Stale,
}

/// 纯函数：解析待确认标记并判断与当前运行版本的关系（可单测）
pub(crate) fn judge_pending_install(marker_json: &str, current_version: &str) -> Option<(String, PendingInstallVerdict)> {
    let v: serde_json::Value = serde_json::from_str(marker_json).ok()?;
    let ver = v.get("version")?.as_str()?.to_string();
    let verdict = if ver == current_version {
        PendingInstallVerdict::Confirmed
    } else {
        PendingInstallVerdict::Stale
    };
    Some((ver, verdict))
}

/// 新进程启动时核对待确认标记：版本对上 → diag 补 install-done 并清
/// 标记；对不上（标记过期/被手动装了别的版本）→ 记 install-unconfirmed
/// 并清标记，不让陈旧标记反复触发。前端「已更新到 vX」轻提示仍走既有
/// localStorage markJustUpdated/consumeJustUpdated，本标记只补可观测性。
pub(crate) fn confirm_pending_install(current_version: &str) {
    let Some(path) = pending_install_path() else { return };
    let Ok(text) = std::fs::read_to_string(&path) else { return };
    let _ = std::fs::remove_file(&path);
    match judge_pending_install(&text, current_version) {
        Some((ver, PendingInstallVerdict::Confirmed)) => {
            update_diag("install-done", &format!("version={ver} confirmed-by=new-process"))
        }
        Some((ver, PendingInstallVerdict::Stale)) => {
            update_diag("install-unconfirmed", &format!("version={ver} running={current_version}"))
        }
        None => update_diag("install-unconfirmed", "reason=marker-unparsable"),
    }
}

/// 布防重启：把脚本落盘并交给 launchd 托管（兜底 detached 子进程）。
/// 返回实际用上的机制名供 diag 记录；两路都失败才返回 Err。
#[cfg(target_os = "macos")]
pub(crate) fn arm_relaunch_after_install(bundle: &std::path::Path, expect_version: &str) -> Result<String, String> {
    let dir = update_dir_path().ok_or("拿不到更新目录")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let pid = std::process::id();
    let label = format!("com.aicube.update.relaunch.{pid}");
    let diag = dir.join("diag.log");
    let script = build_relaunch_script(
        pid,
        &bundle.to_string_lossy(),
        &diag.to_string_lossy(),
        expect_version,
        &label,
    );
    let script_path = dir.join("relaunch.sh");
    std::fs::write(&script_path, script).map_err(|e| e.to_string())?;
    // 主通道：launchd 瞬时任务——脚本归 PID 1 管，本进程退出方式与
    // 进程组回收都带不走它；脚本结束时自摘任务（见模板末行）。
    let submitted = std::process::Command::new("/bin/launchctl")
        .args(["submit", "-l", &label, "--", "/bin/sh"])
        .arg(&script_path)
        .status()
        .map(|st| st.success())
        .unwrap_or(false);
    if submitted {
        return Ok("launchd".to_string());
    }
    // 兜底：detached 子进程——新进程组 + stdio 全关，尽量脱离本进程。
    use std::os::unix::process::CommandExt;
    std::process::Command::new("/bin/sh")
        .arg(&script_path)
        .process_group(0)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("重启脚本派发失败：{e}"))?;
    Ok("detached".to_string())
}

/// 安装已下载并校验过的更新包（平台分支）。外层包一层 diag（v0.1.498）：
/// install-start / install-done / install-fail 落盘，macOS 成功路径在内层
/// exit(0) 退出进程，install-done 记在退出前由内层分支不可达，故成功以
/// 「install-start 后进程重启、回来 consumeJustUpdated」为据，diag 里有
/// start 无 done 且无 fail 即表示已交棒安装器。
pub(crate) fn install_downloaded_update(app: &tauri::AppHandle, dest: &std::path::Path, file_name: &str, expect_version: Option<&str>) -> Result<(), String> {
    update_diag("install-start", &format!("file={file_name}"));
    let r = install_downloaded_update_inner(app, dest, file_name, expect_version);
    match &r {
        Ok(()) => update_diag("install-done", &format!("file={file_name}")),
        Err(e) => update_diag("install-fail", &format!("file={file_name} err={}", e.chars().take(80).collect::<String>())),
    }
    r
}

pub(crate) fn install_downloaded_update_inner(app: &tauri::AppHandle, dest: &std::path::Path, file_name: &str, expect_version: Option<&str>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        if !file_name.ends_with(".app.tar.gz") {
            return Err("macOS 更新包格式不符".into());
        }
        let extract = std::env::temp_dir().join("acm-update-extract");
        let _ = std::fs::remove_dir_all(&extract);
        std::fs::create_dir_all(&extract).map_err(|e| e.to_string())?;
        let st = std::process::Command::new("tar")
            .args(["-xzf", &dest.to_string_lossy(), "-C", &extract.to_string_lossy()])
            .status()
            .map_err(|e| e.to_string())?;
        if !st.success() {
            return Err("更新包解压失败".into());
        }
        let new_app = find_app_bundle(&extract).ok_or("更新包里没找到 .app")?;
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let bundle = exe
            .ancestors()
            .nth(3)
            .map(|p| p.to_path_buf())
            .filter(|p| p.extension().map(|x| x == "app").unwrap_or(false))
            .ok_or("定位不到当前应用包")?;
        let backup = bundle.with_extension("app.acm-bak");
        let _ = std::fs::remove_dir_all(&backup);
        std::fs::rename(&bundle, &backup).map_err(|e| format!("替换应用失败（权限）：{e}"))?;
        if let Err(e) = std::fs::rename(&new_app, &bundle) {
            let _ = std::fs::rename(&backup, &bundle);
            return Err(format!("写入新应用失败：{e}"));
        }
        let _ = std::fs::remove_dir_all(&backup);
        // 重启必须等本进程完全退出后再拉起新包（v0.1.495 修）：此前直接 open
        // 同一 bundle 再 exit(0)——对仍在运行的同 bundle id 执行 open，
        // LaunchServices 只激活现有实例、不拉新进程，本进程随即退出就变成
        // 「装完 App 直接消失、没有自动重启回来」（2026-11-26 录屏症状；
        // 手动快速通道 update_fast_install 与后台安装共用此函数，同受影响）。
        // 495 改派 detached 小脚本守 PID 再 open，但 498→499 真机实证仍没
        // 回来且脚本零日志无从定位——审计与新机制见上方「更新后重启布防」
        // 一节（v0.1.500）：脚本落盘交 launchd 托管、逐步回写 diag。
        let expect = expect_version
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .or_else(|| bundle_short_version(&bundle))
            .unwrap_or_else(|| "unknown".to_string());
        // 先落待确认标记与布防记录再退出：这两行是旧进程在 diag 里最后
        // 的痕迹，新进程据标记补 install-done（confirm_pending_install）。
        write_pending_install_marker(&expect);
        match arm_relaunch_after_install(&bundle, &expect) {
            Ok(via) => update_diag(
                "relaunch-armed",
                &format!("via={via} pid={} version={expect}", std::process::id()),
            ),
            Err(e) => update_diag(
                "relaunch-arm-fail",
                &format!("version={expect} err={}", e.chars().take(80).collect::<String>()),
            ),
        }
        std::process::exit(0);
        #[allow(unreachable_code)]
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        if !file_name.ends_with(".exe") {
            return Err("Windows 更新包格式不符".into());
        }
        std::process::Command::new(dest).spawn().map_err(|e| e.to_string())?;
        app.exit(0);
        return Ok(());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, dest, file_name, expect_version);
        Err("该平台暂走官方更新通道".into())
    }
}

/// 在解压目录里找 .app（顶层或一层子目录）
pub(crate) fn find_app_bundle(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let rd = std::fs::read_dir(dir).ok()?;
    let mut subdirs = Vec::new();
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            if p.extension().map(|x| x == "app").unwrap_or(false) {
                return Some(p);
            }
            subdirs.push(p);
        }
    }
    for d in subdirs {
        if let Some(found) = find_app_bundle(&d) {
            return Some(found);
        }
    }
    None
}

/// 待安装更新的关窗闸门（v0.1.474）：前端把已下载更新选了「稍后」后经
/// update_close_arm 布防。此后主窗口关闭（隐藏进托盘 / dock 模式退出）、
/// 托盘退出、quit_app 都先被拦下并向主窗口广播 update-close-requested
/// （payload 为原动作 "hide" | "exit"），由前端等进行中的任务（邮件删除/
/// 同步等）结束后再执行安装（安装自带重启）；装不了或不装时前端调
/// update_close_proceed 放行原动作。Rust 只管拦截与放行，不懂更新状态。
pub(crate) static UPDATE_CLOSE_ARMED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub(crate) static UPDATE_CLOSE_BYPASS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub(crate) fn update_close_arm(armed: bool) {
    update_diag("gate-arm", &format!("armed={armed}"));
    UPDATE_CLOSE_ARMED.store(armed, std::sync::atomic::Ordering::SeqCst);
}

#[tauri::command]
pub(crate) fn update_close_proceed(app: tauri::AppHandle, action: String) {
    update_diag("gate-proceed", &format!("action={action}"));
    UPDATE_CLOSE_ARMED.store(false, std::sync::atomic::Ordering::SeqCst);
    UPDATE_CLOSE_BYPASS.store(true, std::sync::atomic::Ordering::SeqCst);
    if action == "exit" {
        app.exit(0);
    } else if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    UPDATE_CLOSE_BYPASS.store(false, std::sync::atomic::Ordering::SeqCst);
}

/// 关窗/退出意图先过闸门：已布防且非放行中时广播给前端并返回 true（已拦截）
pub(crate) fn update_close_gate(app: &tauri::AppHandle, action: &str) -> bool {
    if UPDATE_CLOSE_ARMED.load(std::sync::atomic::Ordering::SeqCst)
        && !UPDATE_CLOSE_BYPASS.load(std::sync::atomic::Ordering::SeqCst)
    {
        update_diag("gate-triggered", &format!("action={action}"));
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.emit("update-close-requested", action);
        }
        return true;
    }
    false
}

