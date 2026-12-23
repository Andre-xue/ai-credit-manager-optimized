#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::time::{SystemTime, UNIX_EPOCH};
use std::sync::OnceLock;
// v0.1.714 DUP-04：原 lib.rs 中段的桌面外壳 use 上提到 crate 根并 pub(crate)，
// 各域模块经 use crate::* 拿到 Emitter/Manager 等 trait（原单文件全域可见）。
pub(crate) use tauri::menu::{MenuBuilder, MenuItem};
pub(crate) use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
pub(crate) use tauri::{Emitter, Manager};
pub(crate) use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
pub(crate) use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

mod dlna;
mod identifier_migration;
pub mod mail_imap;
pub mod translator;

// v0.1.714 DUP-04：lib.rs 按域拆分（远程/更新/文件/Agent/本地服务等），
// 各模块整块移出、逻辑原样；pub(crate) 再导出保持原单文件命名空间的互通口径，
// Tauri 命令在 generate_handler 中改用模块限定路径注册，命令名不变。
mod net;
mod plugin;
mod skill_install;
mod agent;
mod agent_work;
mod mcp_files;
mod update;
mod local_store;
mod media;
mod local_services;
mod voice;
mod local_models;
mod shell;
mod gateway;
mod remote_tls;
mod remote;
mod screen_remote;
mod desktop_remote;
pub(crate) use net::*;
pub(crate) use plugin::*;
pub(crate) use skill_install::*;
pub(crate) use agent::*;
pub(crate) use agent_work::*;
pub(crate) use mcp_files::*;
pub(crate) use update::*;
pub(crate) use local_store::*;
pub(crate) use media::*;
pub(crate) use local_services::*;
pub(crate) use voice::*;
pub(crate) use local_models::*;
pub(crate) use shell::*;
pub(crate) use gateway::*;
pub(crate) use remote_tls::*;
pub(crate) use remote::*;
pub(crate) use screen_remote::*;
pub(crate) use desktop_remote::*;

pub fn run() {
    // v0.1.712（SEC-26）：应用标识变更存量迁移必须赶在 Builder/WebView
    // 打开新标识存储之前，把旧标识目录 merge-copy 过来（见模块注释）。
    identifier_migration::run_before_builder();
    // v0.1.447：进程级安装 rustls CryptoProvider（ring）。不装的话任何
    // ClientConfig::builder() 都 panic（邮箱 TLS 握手真机必崩的总根源）；
    // 装一次全局生效：邮箱 IMAP、reqwest、tokio-tungstenite 等所有走
    // rustls 的路径都受益。必须赶在任何 TLS 使用之前，故放 run() 首行。
    mail_imap::ensure_crypto_provider();
    // v0.1.462：panic 落盘钩子（写翻译助手 diag.log）：任何线程 panic 先留
    // 位置与消息再走默认钩子，「打开翻译助手闪退」若源于 panic 下次可定位。
    translator::install_diag_panic_hook();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--autostart"])))
        .register_uri_scheme_protocol("acmplugin", |_app, request| plugin_frame_response(request))
        .setup(|app| setup_desktop_shell(app))
        .invoke_handler(tauri::generate_handler![local_services::proxy_usage, net::call_provider_api, net::call_provider_transcribe, local_services::send_notification, media::open_url, local_services::open_protocol_url, local_services::open_mic_settings, local_services::open_speech_settings, mcp_files::biometric_available, mcp_files::biometric_auth, mcp_files::choose_save_dir, mcp_files::write_file_to_dir, mcp_files::write_binary_to_dir, mcp_files::sync_file_read, mcp_files::sync_file_write, local_store::local_store_read, local_store::local_store_write, local_store::local_store_delete, local_store::persistence_backup_read, local_store::persistence_backup_write, local_store::persistence_backup_delete, identifier_migration::identifier_migration_status, identifier_migration::identifier_migration_ack, mcp_files::icloud_drive_dir, mcp_files::video_thumb, mcp_files::media_thumb, mcp_files::asset_scope_allow, mcp_files::gallery_scan, mcp_files::photos_library_dir, update::update_fast_install, update::update_fast_download, update::update_install_downloaded, update::update_close_arm, update::update_close_proceed, update::update_diag_note, update::update_diag_read, update::update_diag_dir, mcp_files::photos_db_assets, mcp_files::photos_access_probe, local_services::is_app_installed, local_services::open_local_app, local_services::detect_local_services, local_services::get_system_memory_gb, voice::check_local_service, voice::start_local_service, voice::stop_local_service, voice::is_service_app_managed, voice::qwentts_status, voice::qwentts_setup, voice::qwentts_test, voice::qwentts_synthesize, voice::qwentts_cancel_synthesize, voice::tts_test_direct, voice::tts_clone_direct, voice::tts_synthesize_direct, voice::edge_tts_synthesize, voice::voicestudio_test, voice::voicestudio_list, voice::voicestudio_clone, voice::voicestudio_synthesize, local_models::fetch_local_models, local_models::choose_model_file, local_models::ollama_embed, voice::stop_service_by_port, voice::reconcile_local_service, local_models::comfyui_api, local_models::comfyui_checkpoints, shell::show_main, shell::mini_hide, shell::mini_refresh_balances, shell::quit_app, shell::set_window_glass, shell::autostart_is_enabled, shell::autostart_set, shell::silent_start_get, shell::silent_start_set, shell::shortcuts_apply, shell::mini_hover, shell::mini_interacted, shell::icon_display_apply, gateway::gateway_set_routes, gateway::gateway_start, gateway::gateway_stop, gateway::gateway_status, remote::remote_start, remote::remote_stop, remote::remote_status, remote_tls::remote_tls_fingerprint, remote::remote_set_devices, remote::remote_pair_resolve, remote::remote_respond, remote::remote_local_ip, screen_remote::screen_cast_start, screen_remote::screen_cast_stop, screen_remote::screen_cast_status, screen_remote::remote_screen_set_keys, screen_remote::remote_screen_set_control, desktop_remote::remote_desktop_set_self, desktop_remote::remote_desktop_discover, desktop_remote::remote_desktop_connect, desktop_remote::remote_desktop_input, desktop_remote::remote_desktop_disconnect, plugin::plugin_http, plugin::plugin_http_b64, plugin::plugin_http_media, plugin::plugin_frame_put, plugin::plugin_frame_remove, plugin::plugin_process_start, plugin::plugin_process_stop, plugin::plugin_process_running, plugin::plugin_process_output, skill_install::skill_install, agent::agent_detect, agent_work::agent_launch_app, agent::agent_account_probe, agent::agent_account_create_dir, agent::agent_account_delete_dir, agent_work::agent_dsh_account_patch, agent::agent_which, agent::agent_agy_setup_entry, agent::agent_agy_unlock_keychain, agent::agent_agy_ensure_search_list, agent_work::agent_list_sessions, agent_work::agent_git_info, agent_work::agent_worktree_add, agent_work::agent_worktree_diff, agent_work::agent_worktree_merge, agent_work::agent_worktree_remove, agent_work::agent_run_start, agent_work::agent_run_poll, agent_work::agent_run_stop, agent_work::agent_vault_scan, agent_work::agent_vault_baseline, agent_work::agent_vault_poll, agent_work::agent_vault_list, agent_work::agent_vault_restore, agent_work::agent_vault_delete_entries, agent_work::agent_vault_prune, agent_work::agent_vault_stats, agent_work::agent_vault_delete_baseline, agent_work::agent_attachment_write, agent_work::agent_project_import, agent_work::agent_task_result_list, mcp_files::open_external_path, mcp_files::mcp_start, mcp_files::mcp_write, mcp_files::mcp_read, mcp_files::mcp_stop, mcp_files::mcp_running, mcp_files::mcp_logs, media::list_media_apps, media::list_installed_apps, media::open_media_external, shell::open_epic_browser, shell::open_checkin_login, shell::open_xhx_manual_claim, shell::close_xhx_manual_claim, shell::open_oauth_capture, dlna::dlna_discover, dlna::dlna_play, dlna::dlna_pause, dlna::dlna_resume, dlna::dlna_stop, mail_imap::mail_imap_connect, mail_imap::mail_imap_cancel_connect, mail_imap::mail_imap_disconnect, mail_imap::mail_imap_list_folders, mail_imap::mail_imap_fetch_headers, mail_imap::mail_imap_fetch_message, mail_imap::mail_imap_fetch_structure, mail_imap::mail_imap_fetch_sections, mail_imap::mail_imap_store_flags, mail_imap::mail_imap_delete_messages, mail_imap::mail_imap_folder_counts, mail_imap::mail_imap_idle_start, mail_imap::mail_imap_idle_stop, mail_imap::mail_imap_search_all, mail_imap::mail_oauth_listen_start, mail_imap::mail_oauth_listen_result, mail_imap::mail_oauth_listen_stop, translator::translator_permissions, translator::translator_diag_note, translator::translator_request_accessibility, translator::translator_request_screen, translator::translator_open_settings, translator::translator_shortcuts_apply, translator::translator_get_selection, translator::translator_clipboard_write, translator::translator_clipboard_read, translator::translator_paste_text, translator::translator_show_pop, translator::translator_update_pop, translator::translator_show_input, translator::translator_pop_payload, translator::translator_hide_pop, translator::translator_pop_set_on_top, translator::translator_pop_geom_save, translator::translator_start_capture, translator::translator_capture_finish, translator::translator_capture_cancel, translator::agent_ax_trusted, translator::agent_app_probe, translator::agent_activate_app, translator::agent_paste_deliver])
        .build(tauri::generate_context!())
        .expect("error while running tauri application");
    // macOS：主窗口隐藏到菜单栏常驻后，点击 Dock 图标只会发来 Reopen 事件；
    // 不接住它，点 Dock 就毫无反应、只能去点菜单栏图标（Ethan 实机反馈，v0.1.313 修）。
    app.run(|app_handle, event| {
        // 待安装更新已布防时，⌘Q / 应用菜单「退出」也必须过关窗闸门（v0.1.495 补）：
        // 此前闸门只接了红 X 关窗、托盘退出、quit_app 三路，⌘Q 走 ExitRequested
        // 直退出、绕过闸门，选了「稍后」关窗安装也永不触发。布防中拦下并广播
        // 给前端（前端装完自带重启，或放行时先解除布防，不会死循环）。
        if let tauri::RunEvent::ExitRequested { api, .. } = &event {
            if update_close_gate(app_handle, "exit") {
                api.prevent_exit();
            }
        }
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            show_main_window(app_handle, None);
        }
        let _ = &event;
    });
}

#[cfg(test)]
mod local_service_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn edge_gec_v2_golden() {
        // 金标准来自 edge-tts 参考实现（drm.py）在同时间戳的输出，逐字节对拍
        assert_eq!(edge_gec_v2_at(1764042000), "1ABB96183A2C256D-73B639A3F44394AE3242A9C6C8F2630C9D2E0665AD6F71D066E6B2DE285DA1FC");
        assert_eq!(edge_gec_v2_at(1764000000), "BB2B3ADE6A8DD1F3-B07567543B86F99C3539F563D8D3368C59A22CAF50BF1E35F42DA34792F80A76");
        assert_eq!(edge_gec_v2_at(1700000000), "2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2");
    }

    #[test]
    fn ollama_fingerprint_matches_only_ollama_shape() {
        assert!(fp_ollama(&json!({"models": [{"name": "llama3"}]})));
        assert!(!fp_ollama(&json!({"status": "ok"})));
        assert!(!fp_ollama(&json!({})));
    }

    #[test]
    fn comfyui_fingerprint_requires_system_and_devices() {
        assert!(fp_comfyui(&json!({"system": {}, "devices": []})));
        assert!(!fp_comfyui(&json!({"system": {}}))); // 缺 devices 不算
        assert!(!fp_comfyui(&json!({"hello": "world"})));
    }

    #[test]
    fn lmstudio_fingerprint_matches_openai_models_shape() {
        assert!(fp_lmstudio(&json!({"data": [{"id": "m"}]})));
        assert!(!fp_lmstudio(&json!({"models": []}))); // Ollama 形状不算 LM Studio
        assert!(!fp_lmstudio(&json!({})));
    }

    /// v0.1.499 回归钉测：复刻真机故障——App spawn 的服务子进程在记录 PID 后句柄被
    /// 丢弃、无人 waitpid；进程被 SIGKILL 后停在僵尸态，此时 pid_alive 必须判死，
    /// 否则 stop_pids_confirmed / stop_service_by_port 会永远误报「仍有进程未退出」。
    #[cfg(unix)]
    #[test]
    fn killed_unreaped_child_is_not_alive() {
        use std::process::{Command, Stdio};
        let child = Command::new("sleep").arg("30")
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
            .spawn().expect("spawn sleep");
        let pid = child.id();
        drop(child); // 与 start_local_service 一致：只记 PID，句柄立即丢弃
        assert!(pid_alive(pid), "刚启动的子进程应判活");
        signal_pid(pid, true);
        let mut dead = false;
        for _ in 0..25 {
            if !pid_alive(pid) { dead = true; break; }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        assert!(dead, "被 SIGKILL 且未被回收的子进程（僵尸态）不应再被 pid_alive 判为存活");
        assert!(pid_is_zombie(pid) || !pid_alive(pid));
    }

    #[test]
    fn parse_macos_memsize() {
        let bytes_16g = 16u64 * 1024 * 1024 * 1024;
        assert_eq!(parse_memsize_bytes_macos(&bytes_16g.to_string()), Some(16.0));
        assert_eq!(parse_memsize_bytes_macos("17179869184\n"), Some(16.0));
        assert_eq!(parse_memsize_bytes_macos("invalid"), None);
    }

    #[test]
    fn parse_linux_meminfo() {
        let meminfo = "MemTotal:       16384256 kB\nMemFree:         1234567 kB\n";
        let gb = parse_meminfo_linux(meminfo).unwrap();
        assert!(gb > 15.0 && gb < 17.0, "解析结果 {} 应接近 16GB", gb);
        assert_eq!(parse_meminfo_linux("no mem here"), None);
    }

    #[test]
    fn parse_embed_vector_ok() {
        let j = serde_json::json!({"model":"nomic-embed-text","embeddings":[[0.1, -0.2, 0.3]]});
        let v = parse_embed_vector(&j).unwrap();
        assert_eq!(v.len(), 3);
        assert!((v[1] + 0.2).abs() < 1e-9);
        let j2 = serde_json::json!({"embedding":[1.0, 2.0]});
        assert_eq!(parse_embed_vector(&j2).unwrap().len(), 2);
        assert!(parse_embed_vector(&serde_json::json!({})).is_none());
    }

    #[test]
    fn parse_ollama_models_ok() {
        let j = serde_json::json!({"models":[{"name":"llama3:latest"},{"name":"qwen2.5:7b"}]});
        assert_eq!(parse_ollama_models(&j), vec!["llama3:latest", "qwen2.5:7b"]);
        assert!(parse_ollama_models(&serde_json::json!({})).is_empty());
    }

    #[test]
    fn parse_openai_models_ok() {
        let j = serde_json::json!({"data":[{"id":"model-a"},{"id":"model-b"}]});
        assert_eq!(parse_openai_models(&j), vec!["model-a", "model-b"]);
        assert!(parse_openai_models(&serde_json::json!({"data":[]})).is_empty());
    }

    #[test]
    fn service_port_ok() {
        assert_eq!(service_port("ollama"), Some(11434));
        assert_eq!(service_port("comfyui"), Some(8188));
        assert_eq!(service_port("lmstudio"), Some(1234));
        assert_eq!(service_port("unknown"), None);
    }

    #[test]
    fn parse_clone_voice_id_ok() {
        let j = serde_json::json!({"request_id":"x","output":{"voice_id":"cosyvoice-v2-abc-123"}});
        assert_eq!(parse_clone_voice_id(&j), Some("cosyvoice-v2-abc-123".to_string()));
        assert_eq!(parse_clone_voice_id(&serde_json::json!({"output":{}})), None);
    }

    #[test]
    fn parse_synthesize_url_ok() {
        let j = serde_json::json!({"output":{"audio":{"url":"https://oss.example/a.wav"},"finish_reason":"stop"}});
        assert_eq!(parse_synthesize_url(&j), Some("https://oss.example/a.wav".to_string()));
        assert_eq!(parse_synthesize_url(&serde_json::json!({"output":{"audio":{"data":""}}})), None);
    }

    #[test]
    fn parse_test_ok_requires_request_id() {
        assert!(parse_test_ok(&serde_json::json!({"request_id":"req-1","output":{"voice_list":[]}})));
        assert!(!parse_test_ok(&serde_json::json!({"error":"bad key"})));
    }

    #[test]
    fn base64_encode_standard() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
    }

    #[test]
    fn qwentts_fingerprint_requires_status_ok_and_model() {
        assert!(fp_qwentts(&json!({"status": "ok", "model": "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit", "uptime": 42.0})));
        assert!(!fp_qwentts(&json!({"status": "ok"}))); // 缺 model 不算（无关 Web 服务也常回 status ok）
        assert!(!fp_qwentts(&json!({"status": "error", "model": "x"})));
        assert!(!fp_qwentts(&json!({})));
    }

    #[test]
    fn local_service_ports_are_distinct() {
        assert_eq!(service_port("ollama"), Some(11434));
        assert_eq!(service_port("comfyui"), Some(8188));
        assert_eq!(service_port("lmstudio"), Some(1234));
        assert_eq!(service_port("qwentts"), Some(18123));
        assert_eq!(service_port("unknown"), None);
    }

    #[test]
    fn unrelated_services_do_not_match_any_fingerprint() {
        // 占用 8080/5000 的无关 Web 服务响应，不应被误判为任何本地模型服务
        for body in [json!({"status": "ok"}), json!({"hello": "world"}), json!({"version": "1.0"})] {
            assert!(!fp_ollama(&body) && !fp_comfyui(&body) && !fp_lmstudio(&body) && !fp_qwentts(&body));
        }
    }
}

#[cfg(test)]
mod update_relaunch_tests {
    use super::*;

    #[test]
    fn shell_single_quote_wraps_and_escapes() {
        assert_eq!(shell_single_quote("/Applications/AI Cube.app"), "'/Applications/AI Cube.app'");
        assert_eq!(shell_single_quote("a'b"), "'a'\\''b'");
        assert_eq!(shell_single_quote(""), "''");
    }

    #[test]
    fn relaunch_script_carries_all_slots_and_no_placeholder_left() {
        let s = build_relaunch_script(
            4242,
            "/Applications/AI Cube.app",
            "/Users/x/.ai-credit-manager/update/diag.log",
            "0.1.500",
            "com.aicube.update.relaunch.4242",
        );
        assert!(s.contains("OLD_PID=4242"));
        assert!(s.contains("BUNDLE='/Applications/AI Cube.app'"));
        assert!(s.contains("DIAG='/Users/x/.ai-credit-manager/update/diag.log'"));
        assert!(s.contains("EXPECT='0.1.500'"));
        assert!(s.contains("LABEL='com.aicube.update.relaunch.4242'"));
        assert!(!s.contains("__ACM_"), "占位符必须全部替换干净");
        // 关键行为必须在脚本里：等 PID 带上限与僵尸判定、版本核对、
        // open 重试 5 次逐次记退出码、成败事件、launchd 自摘
        assert!(s.contains("relaunch-script-start"));
        assert!(s.contains("relaunch-wait-done"));
        assert!(s.contains("relaunch-version-check"));
        assert!(s.contains("relaunch-attempt n=$n exit=$code"));
        assert!(s.contains("relaunch-ok"));
        assert!(s.contains("relaunch-fail"));
        assert!(s.contains("-le 5"));
        assert!(s.contains("\"$st\" = \"Z\""));
        assert!(s.contains("remove \"$LABEL\""));
        // 日志行格式与 Rust update_diag 对齐：UTC 时间戳 + 事件 + 详情
        assert!(s.contains("date -u '+%Y-%m-%d %H:%M:%SZ'"));
    }

    #[test]
    fn sess_decode_cwd_candidates_examples() {
        // v0.1.519（③）：任务书钉死的两个例子 + 非编码名不解
        assert_eq!(sess_decode_cwd_candidates("--Users-andre--"), vec!["/Users/andre".to_string()]);
        assert_eq!(sess_decode_cwd_candidates("--root--"), vec!["/".to_string(), "/root".to_string()]);
        assert!(sess_decode_cwd_candidates("sessions").is_empty());
        assert!(sess_decode_cwd_candidates("").is_empty());
        // 根目录候选按存在性挑："/" 在任何 unix 上都存在
        assert_eq!(sess_cwd_from_dirname("--root--"), "/");
        // 不存在的解码结果不冒充工作目录
        assert_eq!(sess_cwd_from_dirname("--no-such-dir-zzz--"), "");
    }

    #[test]
    fn sess_dsh_zstd_fixture_extracts_title_and_cwd() {
        // v0.1.519（③）：真 zstd 小夹具（只含假数据）——头部流式解压后能提出
        // 会话 id / cwd / 首条用户输入标题（截断 40 字、来源 first-input）
        let jsonl = concat!(
            "{\"type\":\"session\",\"sessionId\":\"00000000-1111-2222-3333-444444444444\",\"cwd\":\"/tmp/fake-proj\"}\n",
            "{\"type\":\"user_input\",\"text\":\"帮我给登录页加一个记住我选项顺便把按钮样式也调一下这是第十个字之后的填充内容继续填充\"}\n",
            "{\"type\":\"final\",\"text\":\"done\"}\n",
        );
        let compressed = zstd::stream::encode_all(jsonl.as_bytes(), 3).expect("zstd 压缩夹具应成功");
        let dir = std::env::temp_dir().join(format!("acm-sess-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("session.v4.jsonl.zstd");
        std::fs::write(&file, &compressed).expect("写夹具应成功");
        let lines = sess_read_archive_head_lines(&file, 160, 256 * 1024);
        assert!(lines.len() >= 2, "应解出至少前两行，实际 {} 行", lines.len());
        let (id, title, title_source, cwd) = sess_dsh_extract(&lines);
        assert_eq!(id, "00000000-1111-2222-3333-444444444444");
        assert_eq!(cwd, "/tmp/fake-proj");
        assert_eq!(title_source, "first-input");
        assert!(title.starts_with("帮我给登录页加一个记住我选项"), "标题应取自首条输入，实际：{}", title);
        assert!(title.chars().count() <= 41, "首条输入标题应截断到 40 字上下，实际 {} 字", title.chars().count());
        let _ = std::fs::remove_dir_all(&dir);
        // 坏存档（不是 zstd）不许 panic、返回空行走兜底
        let bad = dir.join("bad.jsonl.zstd");
        let _ = std::fs::create_dir_all(&dir);
        std::fs::write(&bad, b"this is not zstd at all").expect("写坏夹具应成功");
        assert!(sess_read_archive_head_lines(&bad, 10, 1024).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_store_path_whitelist() {
        // 白名单内的名字落到 ~/.ai-credit-manager/local-store/ 对应文件
        for (name, file) in [
            ("agents-settings", "agents-settings.json"),
            ("agents-tasks", "agents-tasks.json"),
            ("agents-ledger", "agents-ledger.json"),
            ("agents-vault-prune-log", "agents-vault-prune-log.json"),
            ("agents-draft", "agents-draft.json"),
            ("agents-hidden-sessions", "agents-hidden-sessions.json"),
            ("vault-keepalive", "vault-keepalive.json"),
            ("device-key", "device-key.json"),
            ("prefs", "prefs.json"),
        ] {
            let p = local_store_path(name).expect("HOME 应已设置");
            assert!(p.ends_with(file), "{} 应落到 {}", name, file);
            assert!(p.to_string_lossy().contains("local-store"));
        }
        // 白名单外一律拒绝（防任意路径读写）
        assert!(local_store_path("../etc/passwd").is_err());
        assert!(local_store_path("agents").is_err());
        assert!(local_store_path("").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn sensitive_file_write_is_owner_only() {
        // 705 SEC-14：敏感文件落盘 0600、目录 0700，存量宽松文件读路径收紧
        use std::os::unix::fs::PermissionsExt;
        let base = std::env::temp_dir().join(format!("acm-perm-test-{}", std::process::id()));
        let dir = base.join("local-store");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&dir).expect("建目录");
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).expect("放宽目录");
        let path = dir.join("vault-keepalive.json");
        write_sensitive_file_atomic(&path, "cipher").expect("原子写");
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(std::fs::metadata(&base).unwrap().permissions().mode() & 0o777, 0o700);
        // 存量宽松文件：restrict_sensitive_path 收紧
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).expect("放宽文件");
        restrict_sensitive_path(&path);
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn parse_short_version_reads_plist_xml() {
        let plist = "<?xml version=\"1.0\"?><plist><dict>\
            <key>CFBundleShortVersionString</key><string>0.1.500</string>\
            <key>CFBundleVersion</key><string>0.1.500</string></dict></plist>";
        assert_eq!(parse_short_version(plist).as_deref(), Some("0.1.500"));
        assert_eq!(parse_short_version("<dict></dict>"), None);
        assert_eq!(parse_short_version(""), None);
    }

    #[test]
    fn judge_pending_install_confirmed_stale_and_garbage() {
        let marker = "{\"version\":\"0.1.500\",\"armed_at\":1795761300}";
        assert_eq!(
            judge_pending_install(marker, "0.1.500"),
            Some(("0.1.500".to_string(), PendingInstallVerdict::Confirmed))
        );
        assert_eq!(
            judge_pending_install(marker, "0.1.499"),
            Some(("0.1.500".to_string(), PendingInstallVerdict::Stale))
        );
        assert_eq!(judge_pending_install("not json", "0.1.500"), None);
        assert_eq!(judge_pending_install("{\"armed_at\":1}", "0.1.500"), None);
    }
}

#[cfg(test)]
mod agent_vault_tests {
    use super::*;

    #[test]
    fn copy_outcome_truth_table() {
        // 与前端 core/agentVault.ts 的 apfsCopyOutcome 同一真值表
        assert_eq!(vault_copy_outcome(true, true), "cloned");
        assert_eq!(vault_copy_outcome(true, false), "copied");
        assert_eq!(vault_copy_outcome(false, true), "copied");
        assert_eq!(vault_copy_outcome(false, false), "copied");
    }

    #[test]
    fn copy_file_roundtrip_and_fallback() {
        // 沙箱/CI 非 APFS 环境下走普通复制回落，内容必须一致（真机 APFS 走克隆路径）
        let dir = std::env::temp_dir().join(format!("acm-vault-test-{}", vault_now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("a.txt");
        let dst = dir.join("sub").join("a.txt");
        std::fs::write(&src, b"hello vault").unwrap();
        std::fs::create_dir_all(dst.parent().unwrap()).unwrap();
        let how = vault_copy_file(&src, &dst).unwrap();
        assert!(how == "cloned" || how == "copied");
        assert_eq!(std::fs::read(&dst).unwrap(), b"hello vault");
        // 目标已存在时也能覆盖成功（克隆路径会先删目标）
        std::fs::write(&src, b"v2").unwrap();
        assert!(vault_copy_file(&src, &dst).is_ok());
        assert_eq!(std::fs::read(&dst).unwrap(), b"v2");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dir_bytes_sums_recursively() {
        let dir = std::env::temp_dir().join(format!("acm-vault-bytes-{}", vault_now_ms()));
        std::fs::create_dir_all(dir.join("x/y")).unwrap();
        std::fs::write(dir.join("a.bin"), vec![0u8; 100]).unwrap();
        std::fs::write(dir.join("x/y/b.bin"), vec![0u8; 23]).unwrap();
        assert_eq!(vault_dir_bytes(&dir), 123);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod agent_attachment_tests {
    use super::*;

    #[test]
    fn task_id_and_filename_validation() {
        assert!(agent_task_id_ok("task-123_abc"));
        assert!(!agent_task_id_ok(""));
        assert!(!agent_task_id_ok("../task"));
        assert!(!agent_task_id_ok("task/id"));
        assert!(safe_filename("报告.pdf").is_ok());
        assert!(safe_filename("../报告.pdf").is_err());
        assert!(safe_filename("a/b.pdf").is_err());
        assert!(safe_filename("a\\b.pdf").is_err());
    }

    #[test]
    fn project_safe_join_rejects_traversal() {
        let base = std::path::Path::new("/tmp/acm-project");
        assert_eq!(
            agent_safe_join(base, std::path::Path::new("src/main.rs")).unwrap(),
            base.join("src").join("main.rs")
        );
        assert!(agent_safe_join(base, std::path::Path::new("../secret.txt")).is_err());
        assert!(agent_safe_join(base, std::path::Path::new("/etc/passwd")).is_err());
        assert!(agent_safe_join(base, std::path::Path::new("a\\..\\secret.txt")).is_err());
        assert!(agent_safe_join(base, std::path::Path::new("")).is_err());
    }
}

#[cfg(test)]
mod write_dir_guard_tests {
    use super::*;

    fn tmp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("acm-guard-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::canonicalize(&dir).unwrap()
    }

    #[test]
    fn dir_within_allowed_prefix_and_rejects_outside() {
        let allowed = tmp_dir("allowed");
        let outside = tmp_dir("outside");
        let list = vec![allowed.clone()];
        assert!(dir_within_allowed(allowed.to_str().unwrap(), &list).is_ok());
        let sub = allowed.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        assert!(dir_within_allowed(sub.to_str().unwrap(), &list).is_ok());
        // 尚不存在的子目录（sync 建目录）以祖先判定放行
        assert!(dir_within_allowed(allowed.join("new/nested").to_str().unwrap(), &list).is_ok());
        assert!(dir_within_allowed(outside.to_str().unwrap(), &list).is_err());
        assert!(dir_within_allowed("relative/path", &list).is_err());
        assert!(dir_within_allowed(allowed.join("../outside").to_str().unwrap(), &list).is_err());
        let _ = std::fs::remove_dir_all(&allowed);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn sensitive_dirs_rejected_even_when_allowed() {
        let base = tmp_dir("sens");
        let ssh = base.join(".ssh");
        std::fs::create_dir_all(&ssh).unwrap();
        assert!(is_sensitive_path(&ssh));
        assert!(dir_within_allowed(ssh.to_str().unwrap(), &[base.clone()]).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn checked_open_path_rejects_executables_and_missing() {
        let base = tmp_dir("open");
        let doc = base.join("报告.pdf");
        std::fs::write(&doc, b"x").unwrap();
        assert!(checked_open_path(doc.to_str().unwrap()).is_ok());
        assert!(checked_open_path(base.to_str().unwrap()).is_ok());
        let script = base.join("run.sh");
        std::fs::write(&script, b"#!/bin/sh\n").unwrap();
        assert!(checked_open_path(script.to_str().unwrap()).is_err());
        assert!(checked_open_path(base.join("不存在.pdf").to_str().unwrap()).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }
}

#[cfg(test)]
mod update_signature_tests {
    use super::*;

    // minisign-verify 官方文档示例向量：公钥/签名对明文 "test" 验签通过
    const DOC_PK_B64: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkKUldRZjZMUkNHQTlpNTNtbFllY080SXpUNTFUR1Bwdld1Y05TQ2gxQ0JNMFFUYUxuNzNZN0dGTzMK";
    const DOC_SIG_B64: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIG1pbmlzaWduIHNlY3JldCBrZXkKUlVRZjZMUkNHQTlpNTU5cjNnN1YxcU55SkRBcEdpcDhNZnFjYWRJZ1Q5Q3VoVjNFTWhIb04xbUdUa1VpZEYvejdTcmxRZ1hkeThvZmpiN2JOSkp5bERPb2NyQ284S0x6WndvPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNjMzNzAwODM1CWZpbGU6dGVzdAlwcmVoYXNoZWQKd0xNRGp5OUZMQXV4WjNxNE5sRXZrZ3R5aHJyMGd0VHU2S0M0S0JKZElUYmJPZUFpMXpCSVlvMHY0aVRndDhqSnBJaWRSSm5wOTRBQlFrSkFnQW9vQlE9PQo=";

    #[test]
    fn minisign_doc_vector_verifies_and_tamper_rejected() {
        assert!(verify_minisign(DOC_PK_B64, b"test", DOC_SIG_B64).is_ok());
        assert!(verify_minisign(DOC_PK_B64, b"test!", DOC_SIG_B64).is_err());
        assert!(verify_minisign(DOC_PK_B64, b"test", "not-base64!!").is_err());
        assert!(verify_minisign("bad", b"test", DOC_SIG_B64).is_err());
    }

    #[test]
    fn builtin_pubkey_parses_from_tauri_conf() {
        // 内置公钥必须能从 tauri.conf.json 读出且可被 minisign 解析
        let pk_b64 = updater_pubkey_b64().expect("tauri.conf 应带 updater pubkey");
        let pk_text = decode_b64_text(&pk_b64).expect("pubkey 应为 base64 文本");
        assert!(minisign_verify::PublicKey::decode(&pk_text).is_ok());
    }

    #[test]
    fn validate_update_path_shape() {
        let ok = validate_update_path(
            "releases/download/v0.1.702/macOS-arm64-AI.Cube.app.tar.gz",
            "macOS-arm64-AI.Cube.app.tar.gz",
            Some("0.1.702"),
        );
        assert_eq!(ok.as_deref(), Ok("0.1.702"));
        // 版本不一致、文件名不一致、路径穿越、异形路径一律拒绝
        assert!(validate_update_path("releases/download/v0.1.701/x.tar.gz", "x.tar.gz", Some("0.1.702")).is_err());
        assert!(validate_update_path("releases/download/v0.1.702/y.tar.gz", "x.tar.gz", None).is_err());
        assert!(validate_update_path("releases/download/v0.1.702/../x.tar.gz", "x.tar.gz", None).is_err());
        assert!(validate_update_path("releases/latest/download/x.tar.gz", "x.tar.gz", None).is_err());
        assert!(validate_update_path("releases/download/v0.1.702/x.tar.gz", "../x.tar.gz", None).is_err());
        assert!(validate_update_path("releases/download/v0.1.702/x.tar.gz", "a/b.tar.gz", None).is_err());
    }

    #[test]
    fn verify_downloaded_package_rejects_outside_dir_and_missing_meta() {
        // 更新目录外的文件：哪怕存在也拒绝
        let outside = std::env::temp_dir().join(format!("acm-outside-{}.tar.gz", std::process::id()));
        std::fs::write(&outside, b"fake").unwrap();
        let name = outside.file_name().unwrap().to_string_lossy().to_string();
        assert!(verify_downloaded_package(&outside, &name, None).is_err());
        let _ = std::fs::remove_file(&outside);
        // 更新目录内但无校验记录侧车：拒绝（旧版待安装包走重新下载/官方通道）
        let dir = update_tmp_dir();
        std::fs::create_dir_all(&dir).unwrap();
        let inside = dir.join("acm-test-nometa.app.tar.gz");
        std::fs::write(&inside, b"fake").unwrap();
        let _ = std::fs::remove_file(update_meta_path(&inside));
        assert!(verify_downloaded_package(&inside, "acm-test-nometa.app.tar.gz", None).is_err());
        let _ = std::fs::remove_file(&inside);
        // 不存在的文件：拒绝
        assert!(verify_downloaded_package(&dir.join("nope.app.tar.gz"), "nope.app.tar.gz", None).is_err());
    }
}
