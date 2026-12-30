mod crawler;
mod db;
mod filter;
mod metadata;
mod models;
mod net;
mod proxy_server;
mod resolution;
mod source_health;
mod ssrf;

use chrono::Utc;
use db::Database;
use filter::is_adult_source;
use models::*;
use net::{detect_proxy, HttpPool};
use rand::RngCore;
use source_health::SourceHealthTracker;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{Manager, State};
use tokio::sync::watch;

pub struct AppState {
    pub db: Arc<Database>,
    pub http: Arc<HttpPool>,
    pub health: Arc<SourceHealthTracker>,
    pub proxy_base_url: String,
    pub proxy_token: String,
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
    pub search_gen_tx: watch::Sender<u64>,
}

fn generate_token() -> String {
    let mut bytes = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn active_sources_for_search(db: &Database, settings: &Settings) -> Result<Vec<SourceEntry>, String> {
    let mut sources = db.list_sources()?;
    sources.retain(|s| !s.disabled);
    if settings.adult_filter_enabled {
        sources.retain(|s| !is_adult_source(&s.key, &s.name, &s.api, &s.detail, s.is_adult));
    }
    Ok(sources)
}

#[tauri::command]
fn get_runtime_info(state: State<'_, AppState>) -> RuntimeInfo {
    RuntimeInfo {
        proxy_base_url: state.proxy_base_url.clone(),
        proxy_token: state.proxy_token.clone(),
        data_dir: state.data_dir.to_string_lossy().to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Result<Settings, String> {
    state.db.get_settings()
}

#[tauri::command]
fn save_settings(state: State<'_, AppState>, settings: Settings) -> Result<(), String> {
    let mut clean = settings;
    clean.max_search_pages = clean.max_search_pages.clamp(1, 10);
    clean.search_concurrency = clean.search_concurrency.clamp(4, 32);
    if !matches!(clean.proxy_mode.as_str(), "auto" | "direct" | "custom") {
        clean.proxy_mode = "auto".to_string();
    }
    state.db.save_settings(&clean)
}

#[tauri::command]
async fn detect_current_proxy(state: State<'_, AppState>) -> Result<ProxyInfo, String> {
    let settings = state.db.get_settings()?;
    Ok(detect_proxy(&settings).await)
}

#[tauri::command]
async fn test_proxy_connectivity(state: State<'_, AppState>) -> Result<ProxyTestResult, String> {
    let settings = state.db.get_settings()?;
    Ok(state.http.test_connectivity(&settings).await)
}

#[tauri::command]
fn list_sources(state: State<'_, AppState>) -> Result<Vec<SourceEntry>, String> {
    state.db.list_sources()
}

#[tauri::command]
fn save_source(state: State<'_, AppState>, mut source: SourceEntry) -> Result<SourceEntry, String> {
    source.api = source.api.trim().trim_end_matches('/').to_string();
    ssrf::validate_url_sync(&source.api)?;
    source.name = source.name.trim().to_string();
    if source.name.is_empty() {
        return Err("源名称不能为空".to_string());
    }
    if source.key.trim().is_empty() {
        source.key = crawler::generate_key_from_api(&source.api);
    }
    source.is_adult = is_adult_source(
        &source.key,
        &source.name,
        &source.api,
        &source.detail,
        source.is_adult,
    );
    source.origin = "custom".to_string();
    state.db.save_source(&source)?;
    Ok(source)
}

#[tauri::command]
fn delete_source(state: State<'_, AppState>, key: String) -> Result<(), String> {
    state.db.delete_source(&key)
}

#[tauri::command]
fn toggle_source(state: State<'_, AppState>, key: String, disabled: bool) -> Result<(), String> {
    state.db.set_source_disabled(&key, disabled)
}

#[tauri::command]
fn batch_disable_sources(
    state: State<'_, AppState>,
    keys: Vec<String>,
    disabled: bool,
) -> Result<usize, String> {
    state.db.batch_disable_sources(&keys, disabled)
}

#[tauri::command]
fn clear_sources(state: State<'_, AppState>) -> Result<(), String> {
    state.db.clear_sources()
}

#[tauri::command]
async fn fetch_subscription(
    state: State<'_, AppState>,
    url: String,
) -> Result<SubscriptionFetchResult, String> {
    let trimmed = url.trim().to_string();
    if trimmed.is_empty() {
        return Err("订阅地址不能为空".to_string());
    }
    let mut settings = state.db.get_settings()?;
    let (resp, _, used_proxy) = state
        .http
        .fetch_smart(&trimmed, &settings, None, Duration::from_secs(15))
        .await?;
    if !resp.status().is_success() {
        return Err(format!("订阅请求失败: HTTP {}", resp.status().as_u16()));
    }
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let parsed = crawler::parse_subscription_json(&text)?;
    let total_parsed = parsed.len();
    let (added, updated, total_sources) =
        state.db.merge_subscription_sources_with_prune(&parsed, true)?;

    settings.subscription_url = trimmed;
    settings.last_subscription_check = Utc::now().to_rfc3339();
    let _ = state.db.save_settings(&settings);

    Ok(SubscriptionFetchResult {
        total_parsed,
        added,
        updated,
        used_proxy,
        total_sources,
    })
}

#[tauri::command]
fn import_subscription_json(
    state: State<'_, AppState>,
    raw_json: String,
) -> Result<SubscriptionFetchResult, String> {
    let parsed = crawler::parse_subscription_json(&raw_json)?;
    let total_parsed = parsed.len();
    let (added, updated, total_sources) = state.db.merge_subscription_sources(&parsed)?;
    Ok(SubscriptionFetchResult {
        total_parsed,
        added,
        updated,
        used_proxy: None,
        total_sources,
    })
}

#[tauri::command]
fn get_source_health(state: State<'_, AppState>) -> Result<Vec<SourceHealthSnapshot>, String> {
    let sources = state.db.list_sources()?;
    Ok(sources
        .into_iter()
        .map(|s| state.health.get_snapshot(&s.key, &s.name))
        .collect())
}

#[tauri::command]
fn reset_source_health(state: State<'_, AppState>, key: Option<String>) {
    state.health.reset(key.as_deref());
}

#[tauri::command]
async fn probe_sources_cmd(
    state: State<'_, AppState>,
    query: Option<String>,
) -> Result<Vec<ProbeResultItem>, String> {
    let settings = state.db.get_settings()?;
    let sources = state
        .db
        .list_sources()?
        .into_iter()
        .filter(|s| !s.disabled)
        .collect();
    let detected = if settings.proxy_for_video && settings.proxy_mode == "auto" {
        let info = detect_proxy(&settings).await;
        if info.detected {
            Some(info.url)
        } else {
            None
        }
    } else {
        None
    };
    let q = query
        .unwrap_or_else(|| "猫".to_string())
        .trim()
        .to_string();
    Ok(crawler::probe_sources(
        sources,
        if q.is_empty() { "猫" } else { &q },
        state.http.clone(),
        state.health.clone(),
        settings,
        detected,
    )
    .await)
}

#[tauri::command]
async fn check_fake_sources(state: State<'_, AppState>) -> Result<Vec<FakeSearchCheckItem>, String> {
    let settings = state.db.get_settings()?;
    let sources = state
        .db
        .list_sources()?
        .into_iter()
        .filter(|s| !s.disabled)
        .collect();
    let detected = if settings.proxy_for_video && settings.proxy_mode == "auto" {
        let info = detect_proxy(&settings).await;
        if info.detected {
            Some(info.url)
        } else {
            None
        }
    } else {
        None
    };
    Ok(crawler::check_fake_search_sources(sources, state.http.clone(), settings, detected).await)
}

#[tauri::command]
async fn start_search(
    state: State<'_, AppState>,
    query: String,
    on_event: Channel<SearchStreamEvent>,
) -> Result<u64, String> {
    let trimmed = query.trim().chars().take(100).collect::<String>();
    if trimmed.is_empty() {
        return Err("搜索关键词不能为空".to_string());
    }
    let _ = state.db.add_search_history(&trimmed);
    let settings = state.db.get_settings()?;
    let sources = active_sources_for_search(&state.db, &settings)?;
    let detected = if settings.proxy_for_video && settings.proxy_mode == "auto" {
        let info = detect_proxy(&settings).await;
        if info.detected {
            Some(info.url)
        } else {
            None
        }
    } else {
        None
    };

    let next_gen = *state.search_gen_tx.borrow() + 1;
    state.search_gen_tx.send_replace(next_gen);

    crawler::spawn_streaming_search(
        on_event,
        next_gen,
        trimmed,
        sources,
        state.http.clone(),
        state.health.clone(),
        settings,
        detected,
        state.search_gen_tx.subscribe(),
    );
    Ok(next_gen)
}

#[tauri::command]
fn cancel_search(state: State<'_, AppState>) {
    let next_gen = *state.search_gen_tx.borrow() + 1;
    state.search_gen_tx.send_replace(next_gen);
}

#[tauri::command]
async fn get_video_detail(
    state: State<'_, AppState>,
    source_key: String,
    video_id: String,
) -> Result<SearchResultItem, String> {
    let settings = state.db.get_settings()?;
    let sources = active_sources_for_search(&state.db, &settings)?;
    let site = sources
        .into_iter()
        .find(|s| s.key == source_key)
        .ok_or_else(|| format!("未找到视频源或该源已被过滤/禁用: {source_key}"))?;
    let detected = if settings.proxy_for_video && settings.proxy_mode == "auto" {
        let info = detect_proxy(&settings).await;
        if info.detected {
            Some(info.url)
        } else {
            None
        }
    } else {
        None
    };
    crawler::get_video_detail(&site, &video_id, &state.http, &settings, detected.as_deref()).await
}

#[tauri::command]
async fn get_douban_hot(
    state: State<'_, AppState>,
    kind: String,
    category: String,
    sub_type: String,
    start: usize,
    limit: usize,
) -> Result<Vec<DoubanItem>, String> {
    let settings = state.db.get_settings()?;
    metadata::douban_hot(&state.http, &settings, &kind, &category, &sub_type, start, limit).await
}

#[tauri::command]
async fn get_douban_recommend(
    state: State<'_, AppState>,
    kind: String,
    category: String,
    region: String,
    year: String,
    sort: String,
    start: usize,
    limit: usize,
) -> Result<Vec<DoubanItem>, String> {
    let settings = state.db.get_settings()?;
    metadata::douban_recommend(
        &state.http,
        &settings,
        &kind,
        &category,
        &region,
        &year,
        &sort,
        start,
        limit,
    )
    .await
}

#[tauri::command]
async fn get_douban_top250(
    state: State<'_, AppState>,
    start: usize,
) -> Result<Vec<DoubanItem>, String> {
    let settings = state.db.get_settings()?;
    metadata::douban_top250(&state.http, &settings, start).await
}

#[tauri::command]
async fn get_bangumi_calendar(state: State<'_, AppState>) -> Result<Vec<BgmCalendarDay>, String> {
    let settings = state.db.get_settings()?;
    metadata::bangumi_calendar(&state.http, &settings).await
}

#[tauri::command]
async fn get_bangumi_trending(
    state: State<'_, AppState>,
    start: usize,
    limit: usize,
) -> Result<Vec<DoubanItem>, String> {
    let settings = state.db.get_settings()?;
    metadata::bangumi_trending(&state.http, &settings, start, limit).await
}

#[tauri::command]
async fn get_bangumi_season(
    state: State<'_, AppState>,
    year: String,
    season: String,
    sort: String,
    start: usize,
    limit: usize,
) -> Result<Vec<DoubanItem>, String> {
    let settings = state.db.get_settings()?;
    metadata::bangumi_season(&state.http, &settings, &year, &season, &sort, start, limit).await
}

#[tauri::command]
fn list_play_records(state: State<'_, AppState>) -> Result<Vec<PlayRecord>, String> {
    state.db.list_play_records()
}

#[tauri::command]
fn save_play_record(state: State<'_, AppState>, record: PlayRecord) -> Result<(), String> {
    state.db.save_play_record(&record)
}

#[tauri::command]
fn delete_play_record(
    state: State<'_, AppState>,
    source: String,
    video_id: String,
) -> Result<(), String> {
    state.db.delete_play_record(&source, &video_id)
}

#[tauri::command]
fn clear_play_records(state: State<'_, AppState>) -> Result<(), String> {
    state.db.clear_play_records()
}

#[tauri::command]
fn list_favorites(state: State<'_, AppState>) -> Result<Vec<FavoriteItem>, String> {
    state.db.list_favorites()
}

#[tauri::command]
fn save_favorite(state: State<'_, AppState>, favorite: FavoriteItem) -> Result<(), String> {
    state.db.save_favorite(&favorite)
}

#[tauri::command]
fn delete_favorite(
    state: State<'_, AppState>,
    source: String,
    video_id: String,
) -> Result<(), String> {
    state.db.delete_favorite(&source, &video_id)
}

#[tauri::command]
fn clear_favorites(state: State<'_, AppState>) -> Result<(), String> {
    state.db.clear_favorites()
}

#[tauri::command]
fn list_search_history(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    state.db.list_search_history()
}

#[tauri::command]
fn add_search_history(state: State<'_, AppState>, keyword: String) -> Result<(), String> {
    state.db.add_search_history(&keyword)
}

#[tauri::command]
fn delete_search_history(state: State<'_, AppState>, keyword: String) -> Result<(), String> {
    state.db.delete_search_history(&keyword)
}

#[tauri::command]
fn clear_search_history(state: State<'_, AppState>) -> Result<(), String> {
    state.db.clear_search_history()
}

#[tauri::command]
fn get_skip_config(
    state: State<'_, AppState>,
    source: String,
    video_id: String,
) -> Result<Option<SkipConfig>, String> {
    state.db.get_skip_config(&source, &video_id)
}

#[tauri::command]
fn save_skip_config(state: State<'_, AppState>, config: SkipConfig) -> Result<(), String> {
    state.db.save_skip_config(&config)
}

#[tauri::command]
fn delete_skip_config(
    state: State<'_, AppState>,
    source: String,
    video_id: String,
) -> Result<(), String> {
    state.db.delete_skip_config(&source, &video_id)
}

#[tauri::command]
async fn probe_source_resolutions(
    state: State<'_, AppState>,
    items: Vec<resolution::ResolutionProbeInput>,
) -> Result<Vec<resolution::ResolutionProbeOutput>, String> {
    let settings = state.db.get_settings()?;
    Ok(resolution::probe_batch(items, state.http.clone(), settings).await)
}

#[tauri::command]
fn get_app_stats(state: State<'_, AppState>) -> Result<AppStats, String> {
    let sources = state.db.list_sources()?;
    let enabled_sources = sources.iter().filter(|s| !s.disabled).count();
    let adult_sources = sources
        .iter()
        .filter(|s| is_adult_source(&s.key, &s.name, &s.api, &s.detail, s.is_adult))
        .count();
    let (play_records, favorites, search_history) = state.db.counts()?;
    let db_size_bytes = std::fs::metadata(&state.db_path)
        .map(|m| m.len())
        .unwrap_or(0);
    Ok(AppStats {
        total_sources: sources.len(),
        enabled_sources,
        adult_sources,
        play_records,
        favorites,
        search_history,
        db_size_bytes,
    })
}

#[tauri::command]
fn open_data_dir(state: State<'_, AppState>) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&state.data_dir)
            .spawn()
            .map_err(|e| format!("打开目录失败: {e}"))?;
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = &state.data_dir;
        Ok(())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::current_dir().unwrap_or_default().join("data"));
            std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
            let db_path = data_dir.join("vpsmootv.db");
            let db = Arc::new(Database::open(&db_path)?);
            let http = Arc::new(HttpPool::new());
            let health = Arc::new(SourceHealthTracker::default());
            let proxy_token = generate_token();
            let (search_gen_tx, _) = watch::channel(0u64);

            let proxy_base_url = tauri::async_runtime::block_on(proxy_server::start_local_proxy(
                http.clone(),
                db.clone(),
                proxy_token.clone(),
            ))?;

            app.manage(AppState {
                db,
                http,
                health,
                proxy_base_url,
                proxy_token,
                data_dir,
                db_path,
                search_gen_tx,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_runtime_info,
            get_settings,
            save_settings,
            detect_current_proxy,
            test_proxy_connectivity,
            list_sources,
            save_source,
            delete_source,
            toggle_source,
            batch_disable_sources,
            clear_sources,
            fetch_subscription,
            import_subscription_json,
            get_source_health,
            reset_source_health,
            probe_sources_cmd,
            check_fake_sources,
            start_search,
            cancel_search,
            get_video_detail,
            get_douban_hot,
            get_douban_recommend,
            get_douban_top250,
            get_bangumi_calendar,
            get_bangumi_trending,
            get_bangumi_season,
            list_play_records,
            save_play_record,
            delete_play_record,
            clear_play_records,
            list_favorites,
            save_favorite,
            delete_favorite,
            clear_favorites,
            list_search_history,
            add_search_history,
            delete_search_history,
            clear_search_history,
            get_skip_config,
            save_skip_config,
            delete_skip_config,
            get_app_stats,
            open_data_dir,
            probe_source_resolutions,
        ])
        .run(tauri::generate_context!())
        .expect("error while running vpsmootv desktop");
}
