//! v0.1.712（SEC-26）：桌面应用标识 com.example.ai-credit-manager →
//! asia.xandr.aicube（Ethan 自有域名 xandr.asia 的反写）的存量迁移。
//!
//! 影响面盘点（改标识前逐项核过）：
//! - 主数据 ~/.ai-credit-manager/（local-store 实体文件、device-key、
//!   保持解锁副本、Agent 凭据/保险箱、更新诊断）与标识无关，不动。
//! - 标识键控目录：macOS ~/Library/Application Support/<id>（持久化镜像
//!   acm-local-backup.json + silent_start.flag）、~/Library/WebKit/<id>
//!   （主窗 localStorage/IndexedDB + 各登录窗 data_store_identifier 持久
//!   store）、~/Library/HTTPStorages/<id>、~/Library/Preferences/<id>.plist；
//!   Windows %APPDATA%/<id> + %LOCALAPPDATA%/<id>（WebView2 数据）；
//!   Linux ~/.local/share/<id> + ~/.config/<id>。本模块在 Tauri Builder
//!   之前（任何 WebView 打开存储之前）把旧目录 merge-copy 到新目录：
//!   只补缺失文件、绝不覆盖新目录已有文件、旧目录原样保留作备份，
//!   失败逐项记入标记文件并由前端弹窗明示，下次启动自动重试补缺。
//! - 系统钥匙串：本 App 无自有条目（525 已撤 keyring 托管，旧条目弃用
//!   不读不删）；WebKit 的「<App> WebCrypto Master Key」条目 ACL 绑旧
//!   标识，迁移不动它（读它必弹系统密码窗，违 525 定案）——灵犀等登录
//!   窗 IndexedDB 迁过去后若主密钥读不到，页面会重新生成、可能弹一次
//!   钥匙串窗或需重登一次，弹窗文案明示。
//! - TCC 权限（辅助功能/屏幕录制/麦克风/相机/语音识别/通知）：系统按
//!   标识+签名认人，无法迁移，新标识首次使用各功能时需重新授权，弹窗明示。
//! - 开机自启 LaunchAgent：plist 文件名按应用名、ProgramArguments 是
//!   .app 路径（更新替换同路径），标识变更不影响拉起；仅
//!   AssociatedBundleIdentifiers 里的旧标识需换新，本模块顺手修正
//!   （只动同时含旧标识与本应用名的 plist）。
//! - 应用内更新：快速通道与官方 updater 都是按 .app 路径整包替换、
//!   relaunch 按路径 open，不按标识寻址，旧标识版升新标识版路径不变。
//! - 安卓 applicationId 本版不改：改包名=新应用，无法覆盖安装、旧包
//!   私有数据新包读不到（不同 uid），需过渡版先做同步/备份确认再切换，
//!   见前端 identifierMigration.ts 与发版说明。

use std::path::{Path, PathBuf};

pub const OLD_DESKTOP_ID: &str = "com.example.ai-credit-manager";
pub const NEW_DESKTOP_ID: &str = "asia.xandr.aicube";

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// 迁移标记/报告文件：放标识无关的主数据目录，跨标识存活。
fn marker_path() -> Option<PathBuf> {
    home_dir().map(|h| h.join(".ai-credit-manager").join("identifier-migration.json"))
}

/// 平台标识键控目录对（标签，旧路径，新路径）。纯函数，platform 取
/// "macos" | "windows" | "linux"，便于跨平台单测形状。
fn migration_pairs(
    platform: &str,
    home: &Path,
    appdata: Option<&Path>,
    local_appdata: Option<&Path>,
) -> Vec<(&'static str, PathBuf, PathBuf)> {
    let mut out: Vec<(&'static str, PathBuf, PathBuf)> = Vec::new();
    let mut push = |label: &'static str, base: PathBuf| {
        out.push((label, base.join(OLD_DESKTOP_ID), base.join(NEW_DESKTOP_ID)));
    };
    match platform {
        "macos" => {
            let lib = home.join("Library");
            push("应用数据（持久化镜像/静默启动标记）", lib.join("Application Support"));
            push("WebView 存储（主窗与登录窗）", lib.join("WebKit"));
            push("HTTP 存储", lib.join("HTTPStorages"));
            out.push((
                "偏好设置",
                lib.join("Preferences").join(format!("{OLD_DESKTOP_ID}.plist")),
                lib.join("Preferences").join(format!("{NEW_DESKTOP_ID}.plist")),
            ));
        }
        "windows" => {
            if let Some(roaming) = appdata {
                push("应用数据（持久化镜像/静默启动标记）", roaming.to_path_buf());
            }
            if let Some(local) = local_appdata {
                push("WebView2 存储", local.to_path_buf());
            }
        }
        "linux" => {
            push("应用数据（持久化镜像/静默启动标记）", home.join(".local").join("share"));
            push("应用配置", home.join(".config"));
        }
        _ => {}
    }
    out
}

fn current_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "other"
    }
}

#[derive(Default)]
struct CopyStats {
    copied_files: u64,
    copied_bytes: u64,
    skipped_existing: u64,
    errors: Vec<String>,
}

impl CopyStats {
    fn err(&mut self, msg: String) {
        if self.errors.len() < 20 {
            self.errors.push(msg);
        }
    }
}

/// merge-copy：只补新目录缺失的文件，绝不覆盖已有文件（重试/半成品/
/// 新版已先跑过一轮都安全）；符号链接按链接复制；socket/fifo 等特殊
/// 文件跳过并记错（WebKit 目录里不应有，出现即明示而非静默）。
fn copy_merge(src: &Path, dst: &Path, stats: &mut CopyStats) {
    let meta = match std::fs::symlink_metadata(src) {
        Ok(m) => m,
        Err(e) => {
            stats.err(format!("读取 {} 失败：{e}", src.display()));
            return;
        }
    };
    let ft = meta.file_type();
    if ft.is_symlink() {
        if dst.symlink_metadata().is_ok() {
            stats.skipped_existing += 1;
            return;
        }
        match std::fs::read_link(src) {
            Ok(target) => {
                if let Some(parent) = dst.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                #[cfg(unix)]
                {
                    if let Err(e) = std::os::unix::fs::symlink(&target, dst) {
                        stats.err(format!("复制链接 {} 失败：{e}", src.display()));
                    } else {
                        stats.copied_files += 1;
                    }
                }
                #[cfg(not(unix))]
                {
                    // Windows 无免特权符号链接：跟随链接复制目标文件内容
                    copy_merge(&target, dst, stats);
                }
            }
            Err(e) => stats.err(format!("读取链接 {} 失败：{e}", src.display())),
        }
        return;
    }
    if ft.is_dir() {
        if let Err(e) = std::fs::create_dir_all(dst) {
            stats.err(format!("创建目录 {} 失败：{e}", dst.display()));
            return;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(
                dst,
                std::fs::Permissions::from_mode(meta.permissions().mode()),
            );
        }
        match std::fs::read_dir(src) {
            Ok(entries) => {
                for entry in entries.flatten() {
                    copy_merge(&entry.path(), &dst.join(entry.file_name()), stats);
                }
            }
            Err(e) => stats.err(format!("读取目录 {} 失败：{e}", src.display())),
        }
        return;
    }
    if !ft.is_file() {
        stats.err(format!("跳过特殊文件 {}", src.display()));
        return;
    }
    if dst.symlink_metadata().is_ok() {
        stats.skipped_existing += 1;
        return;
    }
    if let Some(parent) = dst.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            stats.err(format!("创建目录 {} 失败：{e}", parent.display()));
            return;
        }
    }
    // 先写临时名再 rename：进程中途被杀不留半截文件冒充已迁移
    let tmp = dst.with_extension(format!("acm-migrating-{}", std::process::id()));
    match std::fs::copy(src, &tmp) {
        Ok(bytes) => {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(
                    &tmp,
                    std::fs::Permissions::from_mode(meta.permissions().mode()),
                );
            }
            match std::fs::rename(&tmp, dst) {
                Ok(()) => {
                    stats.copied_files += 1;
                    stats.copied_bytes += bytes;
                }
                Err(e) => {
                    let _ = std::fs::remove_file(&tmp);
                    stats.err(format!("落盘 {} 失败：{e}", dst.display()));
                }
            }
        }
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            stats.err(format!("复制 {} 失败：{e}", src.display()));
        }
    }
}

/// macOS 自启 plist 的 AssociatedBundleIdentifiers 换新标识：只动同时
/// 含旧标识与本应用名的 plist，返回修正的文件数。
fn fix_launch_agents(home: &Path) -> u64 {
    let dir = home.join("Library").join("LaunchAgents");
    let mut fixed = 0u64;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().map(|e| e != "plist").unwrap_or(true) {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            if !text.contains(OLD_DESKTOP_ID) {
                continue;
            }
            // 注意旧标识本身含 "ai-credit-manager" 子串，不能拿它当本应用标记
            if !(text.contains("AI Cube") || text.contains("AI 魔方") || text.contains("/ai-credit-manager")) {
                continue;
            }
            let next = text.replace(OLD_DESKTOP_ID, NEW_DESKTOP_ID);
            if std::fs::write(&path, next).is_ok() {
                fixed += 1;
            }
        }
    }
    fixed
}

fn read_marker() -> Option<serde_json::Value> {
    let text = std::fs::read_to_string(marker_path()?).ok()?;
    serde_json::from_str(&text).ok()
}

fn write_marker(value: &serde_json::Value) {
    if let Some(path) = marker_path() {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let tmp = path.with_extension(format!("json.acm-tmp-{}", std::process::id()));
        if std::fs::write(&tmp, value.to_string()).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        }
    }
}

/// Builder 之前调用：旧标识目录存在则 merge-copy 到新标识目录并写报告
/// 标记；已迁移完成（status=migrated/no-legacy）直接跳过；partial/failed
/// 每启动重试补缺。任何失败都不阻断启动、旧目录原样保留。
pub fn run_before_builder() {
    let Some(home) = home_dir() else { return };
    let prev = read_marker();
    let prev_status = prev
        .as_ref()
        .and_then(|m| m.get("status"))
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();
    if prev_status == "migrated" || prev_status == "no-legacy" {
        return;
    }
    let appdata = std::env::var_os("APPDATA").map(PathBuf::from);
    let local_appdata = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let pairs = migration_pairs(
        current_platform(),
        &home,
        appdata.as_deref(),
        local_appdata.as_deref(),
    );
    let legacy: Vec<_> = pairs.iter().filter(|(_, old, _)| old.exists()).collect();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if legacy.is_empty() {
        // 全新安装（或旧数据已清）：无事可迁，不弹窗
        write_marker(&serde_json::json!({
            "oldId": OLD_DESKTOP_ID, "newId": NEW_DESKTOP_ID,
            "status": "no-legacy", "at": now, "acknowledged": true,
            "copiedFiles": 0, "copiedBytes": 0, "skippedExisting": 0,
            "errors": [], "legacyPaths": [],
        }));
        return;
    }
    let mut stats = CopyStats::default();
    let mut labels: Vec<String> = Vec::new();
    let mut legacy_paths: Vec<String> = Vec::new();
    for (label, old, new) in &legacy {
        labels.push((*label).to_string());
        legacy_paths.push(old.to_string_lossy().to_string());
        copy_merge(old, new, &mut stats);
    }
    #[cfg(target_os = "macos")]
    let launch_agents_fixed = fix_launch_agents(&home);
    #[cfg(not(target_os = "macos"))]
    let launch_agents_fixed = 0u64;
    let status = if stats.errors.is_empty() {
        "migrated"
    } else if stats.copied_files > 0 {
        "partial"
    } else {
        "failed"
    };
    // 此前失败已被用户确认、这次重试成功：重新弹窗告知成功；其余沿用确认态
    let prev_ack = prev
        .as_ref()
        .and_then(|m| m.get("acknowledged"))
        .and_then(|a| a.as_bool())
        .unwrap_or(false);
    let acknowledged = prev_ack && status != "migrated";
    crate::update_diag(
        "identifier-migration",
        &format!(
            "status={status} copied={} bytes={} skipped={} errors={} launchAgentsFixed={launch_agents_fixed}",
            stats.copied_files,
            stats.copied_bytes,
            stats.skipped_existing,
            stats.errors.len()
        ),
    );
    write_marker(&serde_json::json!({
        "oldId": OLD_DESKTOP_ID, "newId": NEW_DESKTOP_ID,
        "status": status, "at": now, "acknowledged": acknowledged,
        "copiedFiles": stats.copied_files, "copiedBytes": stats.copied_bytes,
        "skippedExisting": stats.skipped_existing,
        "errors": stats.errors, "labels": labels, "legacyPaths": legacy_paths,
        "launchAgentsFixed": launch_agents_fixed,
    }));
}

/// 前端读迁移报告（弹窗明示用）；无标记返回 None。
#[tauri::command]
pub fn identifier_migration_status() -> Option<serde_json::Value> {
    read_marker()
}

/// 用户点「知道了」后确认，弹窗不再出现（失败重试不受影响）。
#[tauri::command]
pub fn identifier_migration_ack() {
    if let Some(mut marker) = read_marker() {
        marker["acknowledged"] = serde_json::json!(true);
        write_marker(&marker);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "acm-idmig-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn pairs_cover_macos_identifier_dirs() {
        let home = Path::new("/Users/u");
        let pairs = migration_pairs("macos", home, None, None);
        let olds: Vec<String> = pairs.iter().map(|(_, o, _)| o.to_string_lossy().to_string()).collect();
        assert!(olds.iter().any(|p| p == "/Users/u/Library/Application Support/com.example.ai-credit-manager"));
        assert!(olds.iter().any(|p| p == "/Users/u/Library/WebKit/com.example.ai-credit-manager"));
        assert!(olds.iter().any(|p| p == "/Users/u/Library/Preferences/com.example.ai-credit-manager.plist"));
        for (_, old, new) in &pairs {
            assert!(new.to_string_lossy().contains(NEW_DESKTOP_ID));
            assert!(!new.to_string_lossy().contains("com.example"));
            assert_ne!(old, new);
        }
    }

    #[test]
    fn pairs_cover_windows_and_linux() {
        let home = Path::new("C:/Users/u");
        let pairs = migration_pairs(
            "windows",
            home,
            Some(Path::new("C:/Users/u/AppData/Roaming")),
            Some(Path::new("C:/Users/u/AppData/Local")),
        );
        assert_eq!(pairs.len(), 2);
        let pairs = migration_pairs("linux", Path::new("/home/u"), None, None);
        assert_eq!(pairs.len(), 2);
        assert!(migration_pairs("other", home, None, None).is_empty());
    }

    #[test]
    fn copy_merge_copies_missing_and_never_overwrites() {
        let root = tmpdir("merge");
        let old = root.join(OLD_DESKTOP_ID);
        let new = root.join(NEW_DESKTOP_ID);
        std::fs::create_dir_all(old.join("sub")).unwrap();
        std::fs::write(old.join("acm-local-backup.json"), "mirror").unwrap();
        std::fs::write(old.join("sub").join("ls.sqlite"), "old-ls").unwrap();
        std::fs::create_dir_all(new.join("sub")).unwrap();
        std::fs::write(new.join("sub").join("ls.sqlite"), "new-ls").unwrap();
        let mut stats = CopyStats::default();
        copy_merge(&old, &new, &mut stats);
        assert_eq!(std::fs::read_to_string(new.join("acm-local-backup.json")).unwrap(), "mirror");
        // 新目录已有文件绝不覆盖
        assert_eq!(std::fs::read_to_string(new.join("sub").join("ls.sqlite")).unwrap(), "new-ls");
        assert_eq!(stats.copied_files, 1);
        assert_eq!(stats.skipped_existing, 1);
        assert!(stats.errors.is_empty());
        // 旧目录原样保留作备份
        assert_eq!(std::fs::read_to_string(old.join("sub").join("ls.sqlite")).unwrap(), "old-ls");
        // 重试幂等：全部已存在、零复制零错误
        let mut again = CopyStats::default();
        copy_merge(&old, &new, &mut again);
        assert_eq!(again.copied_files, 0);
        assert!(again.errors.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn copy_merge_preserves_mode_and_symlink() {
        use std::os::unix::fs::PermissionsExt;
        let root = tmpdir("mode");
        let old = root.join("old");
        let new = root.join("new");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("secret.json"), "s").unwrap();
        std::fs::set_permissions(old.join("secret.json"), std::fs::Permissions::from_mode(0o600)).unwrap();
        std::os::unix::fs::symlink("secret.json", old.join("link.json")).unwrap();
        let mut stats = CopyStats::default();
        copy_merge(&old, &new, &mut stats);
        assert!(stats.errors.is_empty(), "{:?}", stats.errors);
        let mode = std::fs::metadata(new.join("secret.json")).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert_eq!(std::fs::read_link(new.join("link.json")).unwrap(), PathBuf::from("secret.json"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn fix_launch_agents_only_touches_own_plist() {
        let home = tmpdir("launchagents");
        let dir = home.join("Library").join("LaunchAgents");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("AI Cube.plist"),
            format!("<plist><string>AI Cube</string><string>{OLD_DESKTOP_ID}</string></plist>"),
        )
        .unwrap();
        std::fs::write(
            dir.join("other.plist"),
            format!("<plist><string>Other</string><string>{OLD_DESKTOP_ID}</string></plist>"),
        )
        .unwrap();
        assert_eq!(fix_launch_agents(&home), 1);
        let own = std::fs::read_to_string(dir.join("AI Cube.plist")).unwrap();
        assert!(own.contains(NEW_DESKTOP_ID) && !own.contains(OLD_DESKTOP_ID));
        let other = std::fs::read_to_string(dir.join("other.plist")).unwrap();
        assert!(other.contains(OLD_DESKTOP_ID));
        let _ = std::fs::remove_dir_all(&home);
    }
}
