// v0.1.714 DUP-04 大文件拆分：媒体阅览方式（本机软件扫描与打开生成媒体）。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

// ---- 阅览方式（v0.1.306）：扫描本机能打开视频/图片的软件 + 用指定软件打开生成的媒体 ----
// macOS 按各 App 在 Info.plist 里声明的文档类型（UTI/扩展名）分类；每次调用都重新扫描，
// 新安装的软件自然会出现。非 macOS 返回空列表（设置里只剩「应用内/系统默认」）。

#[derive(serde::Serialize)]
pub(crate) struct MediaAppInfo {
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) kinds: Vec<String>,
}

#[cfg(target_os = "macos")]
pub(crate) fn scan_media_apps_macos() -> Vec<MediaAppInfo> {
    use std::collections::BTreeMap;
    const VIDEO_UTIS: [&str; 10] = ["public.movie", "public.video", "public.mpeg-4", "com.apple.quicktime-movie", "public.avi", "public.mpeg", "public.3gpp", "public.3gpp2", "com.apple.protected-mpeg-4-video", "public.enhanced-definition-3gpp"];
    const IMAGE_UTIS: [&str; 12] = ["public.image", "public.jpeg", "public.png", "public.heic", "public.heif", "public.tiff", "public.gif", "com.compuserve.gif", "public.svg-image", "public.camera-raw-image", "public.avif", "com.microsoft.bmp"];
    const VIDEO_EXTS: [&str; 13] = ["mp4", "mov", "m4v", "mkv", "avi", "webm", "wmv", "flv", "mpg", "mpeg", "ts", "3gp", "rmvb"];
    const IMAGE_EXTS: [&str; 13] = ["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "bmp", "tif", "tiff", "svg", "avif", "ico"];
    let mut dirs = vec![
        "/Applications".to_string(),
        "/System/Applications".to_string(),
        "/System/Applications/Utilities".to_string(),
    ];
    if let Ok(home) = std::env::var("HOME") {
        dirs.push(format!("{home}/Applications"));
    }
    let mut found: BTreeMap<String, MediaAppInfo> = BTreeMap::new();
    for dir in dirs {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for ent in rd.flatten() {
            let path = ent.path();
            if path.extension().and_then(|e| e.to_str()) != Some("app") { continue }
            let plist = path.join("Contents/Info.plist");
            if !plist.exists() { continue }
            let Ok(out) = std::process::Command::new("/usr/bin/plutil")
                .args(["-convert", "json", "-o", "-", "--"]).arg(&plist).output() else { continue };
            if !out.status.success() { continue }
            let Ok(v) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else { continue };
            // 后台代理类 App（无界面）不列入，避免噪音
            if v.get("LSUIElement").and_then(|x| x.as_bool()) == Some(true) { continue }
            if v.get("LSBackgroundOnly").and_then(|x| x.as_bool()) == Some(true) { continue }
            let name = v.get("CFBundleDisplayName").and_then(|x| x.as_str())
                .or_else(|| v.get("CFBundleName").and_then(|x| x.as_str()))
                .map(|x| x.to_string())
                .unwrap_or_else(|| path.file_stem().and_then(|x| x.to_str()).unwrap_or("").to_string());
            if name.is_empty() { continue }
            let (mut is_video, mut is_image) = (false, false);
            if let Some(types) = v.get("CFBundleDocumentTypes").and_then(|x| x.as_array()) {
                for ty in types {
                    if let Some(utis) = ty.get("LSItemContentTypes").and_then(|x| x.as_array()) {
                        for u in utis.iter().filter_map(|x| x.as_str()) {
                            if VIDEO_UTIS.contains(&u) { is_video = true }
                            if IMAGE_UTIS.contains(&u) { is_image = true }
                        }
                    }
                    if let Some(exts) = ty.get("CFBundleTypeExtensions").and_then(|x| x.as_array()) {
                        for e in exts.iter().filter_map(|x| x.as_str()) {
                            let e = e.to_lowercase();
                            if VIDEO_EXTS.contains(&e.as_str()) { is_video = true }
                            if IMAGE_EXTS.contains(&e.as_str()) { is_image = true }
                        }
                    }
                }
            }
            if !is_video && !is_image { continue }
            let path_str = path.to_string_lossy().to_string();
            let mut kinds = Vec::new();
            if is_video { kinds.push("video".to_string()) }
            if is_image { kinds.push("image".to_string()) }
            found.entry(path_str.clone()).or_insert(MediaAppInfo { name, path: path_str, kinds });
        }
    }
    let mut list: Vec<MediaAppInfo> = found.into_values().collect();
    list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    list
}

#[tauri::command]
pub(crate) async fn list_media_apps() -> Result<Vec<MediaAppInfo>, String> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(scan_media_apps_macos)
            .await
            .map_err(|e| format!("扫描本机软件失败：{e}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(Vec::new())
    }
}

// v0.1.589：脚本模板「应用名」占位符的已装应用选择器——列出常用应用目录下的
// .app（名称 + 路径），去重排序；只读目录名，不读应用内容。非 macOS 返回空。
#[derive(serde::Serialize)]
pub(crate) struct InstalledAppInfo {
    pub(crate) name: String,
    pub(crate) path: String,
}

#[cfg(target_os = "macos")]
pub(crate) fn scan_installed_apps_macos() -> Vec<InstalledAppInfo> {
    use std::collections::BTreeMap;
    let mut dirs = vec![
        std::path::PathBuf::from("/Applications"),
        std::path::PathBuf::from("/System/Applications"),
    ];
    if let Ok(home) = std::env::var("HOME") {
        dirs.push(std::path::PathBuf::from(home).join("Applications"));
    }
    let mut found: BTreeMap<String, InstalledAppInfo> = BTreeMap::new();
    // 顶层 + 一层子目录（如 Utilities），不进 .app 包内部
    let mut scan_dir = |dir: &std::path::Path, collect_subdirs: bool, found: &mut BTreeMap<String, InstalledAppInfo>| -> Vec<std::path::PathBuf> {
        let mut subdirs = Vec::new();
        let Ok(rd) = std::fs::read_dir(dir) else { return subdirs };
        for ent in rd.flatten() {
            let path = ent.path();
            if path.extension().and_then(|e| e.to_str()) == Some("app") {
                let name = path.file_stem().and_then(|x| x.to_str()).unwrap_or("").to_string();
                if name.is_empty() { continue }
                let path_str = path.to_string_lossy().to_string();
                found.entry(path_str.clone()).or_insert(InstalledAppInfo { name, path: path_str });
            } else if collect_subdirs && path.is_dir() {
                subdirs.push(path);
            }
        }
        subdirs
    };
    for dir in dirs {
        for sub in scan_dir(&dir, true, &mut found) {
            scan_dir(&sub, false, &mut found);
        }
    }
    let mut list: Vec<InstalledAppInfo> = found.into_values().collect();
    list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.path.cmp(&b.path)));
    list
}

#[tauri::command]
pub(crate) async fn list_installed_apps() -> Result<Vec<InstalledAppInfo>, String> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(scan_installed_apps_macos)
            .await
            .map_err(|e| format!("扫描已装应用失败：{e}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(Vec::new())
    }
}

pub(crate) fn media_ext_for(mime: &str, kind: &str) -> &'static str {
    match mime {
        "video/mp4" => "mp4",
        "video/quicktime" => "mov",
        "video/webm" => "webm",
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        _ => if kind == "video" { "mp4" } else { "png" },
    }
}

pub(crate) fn write_media_cache(bytes: &[u8], ext: &str) -> Result<std::path::PathBuf, String> {
    let dir = std::env::temp_dir().join("acm-viewer");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建缓存目录失败：{e}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = dir.join(format!("media-{stamp}.{ext}"));
    std::fs::write(&path, bytes).map_err(|e| format!("写入媒体缓存失败：{e}"))?;
    Ok(path)
}

// 用指定软件（或系统默认）打开 AI 生成的媒体：source 可为 data: / http(s): / 本地路径。
#[tauri::command]
pub(crate) async fn open_media_external(source: String, kind: String, app_path: Option<String>) -> Result<String, String> {
    let file_path: std::path::PathBuf = if let Some(rest) = source.strip_prefix("data:") {
        let (meta, data) = rest.split_once(',').ok_or("媒体数据格式不正确")?;
        let mime = meta.split(';').next().unwrap_or("");
        let bytes = if meta.contains("base64") {
            base64_decode(data.trim())?
        } else {
            data.as_bytes().to_vec()
        };
        write_media_cache(&bytes, media_ext_for(mime, &kind))?
    } else if source.starts_with("http://") || source.starts_with("https://") {
        let resp = reqwest::get(&source).await.map_err(|e| format!("下载媒体失败：{e}"))?;
        if !resp.status().is_success() {
            return Err(format!("下载媒体失败：HTTP {}", resp.status()));
        }
        let ct = resp.headers().get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()).unwrap_or("").split(';').next().unwrap_or("").trim().to_string();
        let bytes = resp.bytes().await.map_err(|e| format!("下载媒体失败：{e}"))?;
        write_media_cache(&bytes, media_ext_for(&ct, &kind))?
    } else {
        let p = std::path::PathBuf::from(&source);
        if !p.exists() { return Err("本地媒体文件不存在".into()) }
        p
    };
    let file_str = file_path.to_string_lossy().to_string();
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if let Some(app) = app_path.as_deref().filter(|a| !a.is_empty()) {
            cmd.arg("-a").arg(app);
        }
        let ok = cmd.arg(&file_path).status().map(|s| s.success()).unwrap_or(false);
        if !ok { return Err("打开媒体失败：所选软件可能已卸载".into()) }
    }
    #[cfg(target_os = "windows")]
    {
        let _ = &app_path;
        let ok = std::process::Command::new("cmd").args(["/C", "start", "", &file_str]).status()
            .map(|s| s.success()).unwrap_or(false);
        if !ok { return Err("打开媒体失败".into()) }
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let _ = &app_path;
        let ok = std::process::Command::new("xdg-open").arg(&file_path).status()
            .map(|s| s.success()).unwrap_or(false);
        if !ok { return Err("打开媒体失败".into()) }
    }
    Ok(file_str)
}

#[tauri::command]
pub(crate) async fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("仅允许 http(s) 链接".into())
    }
    // 校验 URL 不含空白与控制字符，杜绝 cmd/shell 元字符注入面
    if url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("链接含非法字符".into())
    }
    // Windows 用 rundll32 直接交给系统处理 URL，不走 cmd，避免 &|^ 等被当作命令分隔符。
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", &url]).status();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&url).status();
    #[cfg(target_os = "linux")]
    let result = std::process::Command::new("xdg-open").arg(&url).status();
    result.map(|_| ()).map_err(|e| format!("打开浏览器失败：{}", e))
}

