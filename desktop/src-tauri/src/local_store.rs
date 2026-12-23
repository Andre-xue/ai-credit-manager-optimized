// v0.1.714 DUP-04 大文件拆分：本机关键数据文件存储（local-store 与持久化备份）。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

// ---- 本机关键数据文件存储（v0.1.510） ----
// 背景：Agent 工作台的设置/任务/账本与静默更新开关等关键本机数据原存 WebView
// localStorage，App 更新换包时这块存储被重置（2026-11-27 实报：507 上开过的
// Agent 开关装 508 后全关）。改存 ~/.ai-credit-manager/local-store/ 实体文件
// （更新只换 .app 包、动不到这里），localStorage 退为镜像。name 走白名单，
// 只许读写下列固定文件，防任意路径访问。

pub(crate) fn local_store_path(name: &str) -> Result<std::path::PathBuf, String> {
    let file = match name {
        "agents-settings" => "agents-settings.json",
        "agents-tasks" => "agents-tasks.json",
        "agents-ledger" => "agents-ledger.json",
        "agents-vault-prune-log" => "agents-vault-prune-log.json",
        "agents-draft" => "agents-draft.json",
        "agents-hidden-sessions" => "agents-hidden-sessions.json",
        // v0.1.589：流程模板记录（步骤任务 id + 确认清单）
        "agents-flows" => "agents-flows.json",
        // v0.1.525：桌面「保持解锁」的主密码托管副本（deviceKey 加密密文，TS 侧管理）
        "vault-keepalive" => "vault-keepalive.json",
        // v0.1.705（SEC-06）：桌面设备密钥本体（0600 文件，不进系统钥匙串——
        // 525 定案自签证书更新读钥匙串必弹系统密码窗，绝不引入）
        "device-key" => "device-key.json",
        "prefs" => "prefs.json",
        _ => return Err(format!("不允许的本机存储名：{}", name)),
    };
    let home = std::env::var("HOME").map_err(|_| "HOME 未设置".to_string())?;
    Ok(std::path::PathBuf::from(home)
        .join(".ai-credit-manager")
        .join("local-store")
        .join(file))
}

/// v0.1.705（SEC-14）：敏感本机文件权限收紧——文件 0600、目录 0700，
/// 只防其他本机用户读取，不防本机用户本人/已以该用户运行的进程。
/// Windows 降级明示：无 Unix 模式位，靠用户目录 ACL（%USERPROFILE% 默认
/// 仅本人与管理员），本函数在 Windows 为无操作，不声称已设 0600。
#[cfg(unix)]
pub(crate) fn restrict_file_owner_only(path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}
#[cfg(not(unix))]
pub(crate) fn restrict_file_owner_only(_path: &std::path::Path) {}

#[cfg(unix)]
pub(crate) fn restrict_dir_owner_only(path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700));
}
#[cfg(not(unix))]
pub(crate) fn restrict_dir_owner_only(_path: &std::path::Path) {}

/// 收紧敏感文件及其父目录链中 App 自有目录（~/.ai-credit-manager 与
/// local-store / appDataDir 本身）；只动传入的目录，不向上改用户主目录。
pub(crate) fn restrict_sensitive_path(path: &std::path::Path) {
    if path.exists() {
        restrict_file_owner_only(path);
    }
    if let Some(dir) = path.parent() {
        restrict_dir_owner_only(dir);
        // local-store 的上一级 ~/.ai-credit-manager 同为 App 自有目录
        if dir.file_name().map(|n| n == "local-store").unwrap_or(false) {
            if let Some(parent) = dir.parent() {
                restrict_dir_owner_only(parent);
            }
        }
    }
}

/// 原子写敏感文件：临时文件以 0600 创建（Unix OpenOptions mode，写内容前
/// 就已收紧，不留默认 umask 窗口）、写完 rename、落盘后再收紧一次。
pub(crate) fn write_sensitive_file_atomic(path: &std::path::Path, content: &str) -> Result<(), String> {
    use std::io::Write;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建敏感文件目录失败：{}", e))?;
        restrict_dir_owner_only(dir);
        if dir.file_name().map(|n| n == "local-store").unwrap_or(false) {
            if let Some(parent) = dir.parent() {
                restrict_dir_owner_only(parent);
            }
        }
    }
    let tmp = path.with_extension("json.tmp");
    {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp).map_err(|e| format!("创建临时文件失败：{}", e))?;
        // 临时文件可能是上次崩溃残留的旧文件（mode 只对新建生效），补收紧
        restrict_file_owner_only(&tmp);
        f.write_all(content.as_bytes()).map_err(|e| format!("写入敏感文件失败：{}", e))?;
        let _ = f.sync_all();
    }
    std::fs::rename(&tmp, path).map_err(|e| format!("落盘敏感文件失败：{}", e))?;
    restrict_file_owner_only(path);
    Ok(())
}

/// 读一份本机存储：文件不存在返回 None；读失败返回 Err（前端据此回落镜像，不静默丢数据）。
/// 705：读时一并收紧存量文件/目录权限（旧版按 umask 创建的 vault-keepalive、
/// prefs 等不等下次写入，启动 hydrate 读到即收紧）。
#[tauri::command]
pub(crate) fn local_store_read(name: String) -> Result<Option<String>, String> {
    let path = local_store_path(&name)?;
    restrict_sensitive_path(&path);
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取本机存储失败：{}", e)),
    }
}

/// 写一份本机存储：原子替换 + 0600/0700（705 SEC-14，含 vault-keepalive、
/// device-key、prefs 等全部 local-store 文件）
#[tauri::command]
pub(crate) fn local_store_write(name: String, content: String) -> Result<(), String> {
    let path = local_store_path(&name)?;
    write_sensitive_file_atomic(&path, &content)
}

/// v0.1.705（SEC-14）：持久化镜像 acm-local-backup.json 的专用读写命令。
/// 路径在 Rust 侧固定为 appDataDir 下该文件，前端不传路径（不扩大任意
/// 路径写面）；含保险箱盐/校验记录，落盘 0600、目录 0700，读时收紧存量。
pub(crate) fn persistence_backup_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_data_dir()
        .map(|d| d.join("acm-local-backup.json"))
        .map_err(|e| format!("无法定位应用数据目录：{}", e))
}

#[tauri::command]
pub(crate) fn persistence_backup_read(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let path = persistence_backup_path(&app)?;
    restrict_sensitive_path(&path);
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取持久化镜像失败：{}", e)),
    }
}

#[tauri::command]
pub(crate) fn persistence_backup_write(app: tauri::AppHandle, content: String) -> Result<(), String> {
    let path = persistence_backup_path(&app)?;
    write_sensitive_file_atomic(&path, &content)
}

#[tauri::command]
pub(crate) fn persistence_backup_delete(app: tauri::AppHandle) -> Result<(), String> {
    let path = persistence_backup_path(&app)?;
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除持久化镜像失败：{}", e)),
    }
}

/// 删一份本机存储：文件不存在视为成功（幂等）。v0.1.525 为「保持解锁」关开关
/// 清副本引入（关掉必须真删文件，不许只写空串留残文件）。
#[tauri::command]
pub(crate) fn local_store_delete(name: String) -> Result<(), String> {
    let path = local_store_path(&name)?;
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除本机存储失败：{}", e)),
    }
}


