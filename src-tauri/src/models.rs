use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub proxy_base_url: String,
    pub proxy_token: String,
    pub data_dir: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// "auto" | "direct" | "custom"
    pub proxy_mode: String,
    pub proxy_url: String,
    /// When true in custom/auto mode, video playback streams also route through proxy
    pub proxy_for_video: bool,
    /// When true, adult sources and adult categories are blocked
    pub adult_filter_enabled: bool,
    /// Subscription JSON URL (LunaTV/MoonTV/VPSMoonTV api_site format)
    pub subscription_url: String,
    /// Max downstream search pages per source (1..=10)
    pub max_search_pages: usize,
    /// Concurrent source search workers (4..=32)
    pub search_concurrency: usize,
    /// Prefer embedded local relay (axum) for m3u8/segments/keys
    pub use_local_relay: bool,
    pub last_subscription_check: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            proxy_mode: "auto".to_string(),
            proxy_url: String::new(),
            proxy_for_video: false,
            adult_filter_enabled: true,
            subscription_url: String::new(),
            max_search_pages: 5,
            search_concurrency: 16,
            use_local_relay: true,
            last_subscription_check: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceEntry {
    pub key: String,
    pub name: String,
    pub api: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub is_adult: bool,
    #[serde(default)]
    pub disabled: bool,
    /// "subscription" | "custom"
    #[serde(default = "default_origin_custom")]
    pub origin: String,
    #[serde(default)]
    pub latency_ms: Option<u64>,
}

fn default_origin_custom() -> String {
    "custom".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResultItem {
    pub id: String,
    pub title: String,
    pub poster: String,
    pub episodes: Vec<String>,
    pub episodes_titles: Vec<String>,
    pub source: String,
    pub source_name: String,
    #[serde(default)]
    pub class_name: String,
    #[serde(default)]
    pub year: String,
    #[serde(default)]
    pub desc: String,
    #[serde(default)]
    pub type_name: String,
    #[serde(default)]
    pub douban_id: i64,
    #[serde(default)]
    pub latency_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SearchStreamEvent {
    Start {
        generation: u64,
        query: String,
        #[serde(rename = "totalSources")]
        total_sources: usize,
    },
    SourceResult {
        generation: u64,
        source: String,
        #[serde(rename = "sourceName")]
        source_name: String,
        results: Vec<SearchResultItem>,
        #[serde(rename = "completedSources")]
        completed_sources: usize,
        #[serde(rename = "totalSources")]
        total_sources: usize,
    },
    SourceError {
        generation: u64,
        source: String,
        #[serde(rename = "sourceName")]
        source_name: String,
        error: String,
        #[serde(rename = "completedSources")]
        completed_sources: usize,
        #[serde(rename = "totalSources")]
        total_sources: usize,
    },
    Complete {
        generation: u64,
        #[serde(rename = "totalResults")]
        total_results: usize,
        #[serde(rename = "completedSources")]
        completed_sources: usize,
        #[serde(rename = "totalSources")]
        total_sources: usize,
        cancelled: bool,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayRecord {
    pub source: String,
    pub video_id: String,
    pub title: String,
    pub source_name: String,
    pub cover: String,
    pub ep_index: usize,
    pub total_episodes: usize,
    pub play_time: f64,
    pub total_time: f64,
    pub year: String,
    pub save_time: i64,
    pub search_title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteItem {
    pub source: String,
    pub video_id: String,
    pub title: String,
    pub source_name: String,
    pub cover: String,
    pub year: String,
    pub total_episodes: usize,
    pub save_time: i64,
    pub search_title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkipConfig {
    pub source: String,
    pub video_id: String,
    pub intro_sec: f64,
    pub outro_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceHealthSnapshot {
    pub key: String,
    pub name: String,
    /// "healthy" | "degraded" | "open" | "unknown"
    pub state: String,
    pub ok_count: u64,
    pub fail_count: u64,
    pub consecutive_failures: u32,
    pub avg_latency_ms: u64,
    pub last_latency_ms: Option<u64>,
    pub last_ok_at: Option<i64>,
    pub last_fail_at: Option<i64>,
    pub last_error: Option<String>,
    pub last_status_code: Option<u16>,
    pub circuit_open_until: i64,
    pub circuit_trips: u32,
    pub cooldown_remaining_sec: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyInfo {
    pub detected: bool,
    pub url: String,
    /// "system" | "env" | "local_port" | "custom" | "none"
    pub source: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTestResult {
    pub ok: bool,
    pub used_proxy: Option<String>,
    pub latency_ms: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionFetchResult {
    pub total_parsed: usize,
    pub added: usize,
    pub updated: usize,
    pub used_proxy: Option<String>,
    pub total_sources: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResultItem {
    pub key: String,
    pub name: String,
    pub ok: bool,
    pub status_code: Option<u16>,
    pub latency_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FakeSearchCheckItem {
    pub key: String,
    pub name: String,
    pub is_fake: bool,
    pub nonsense_count: usize,
    pub nonsense_total: u64,
    pub sample_title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DoubanItem {
    pub id: String,
    pub title: String,
    pub poster: String,
    pub rate: String,
    pub year: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BgmCalendarDay {
    pub weekday: u8,
    pub name: String,
    pub items: Vec<DoubanItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStats {
    pub total_sources: usize,
    pub enabled_sources: usize,
    pub adult_sources: usize,
    pub play_records: usize,
    pub favorites: usize,
    pub search_history: usize,
    pub db_size_bytes: u64,
}
