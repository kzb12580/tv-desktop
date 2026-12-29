use crate::filter::{is_adult_source, is_yellow_type_name};
use crate::models::{
    FakeSearchCheckItem, ProbeResultItem, SearchResultItem, SearchStreamEvent, Settings,
    SourceEntry,
};
use crate::net::HttpPool;
use crate::source_health::SourceHealthTracker;
use once_cell::sync::Lazy;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, USER_AGENT};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tokio::sync::{watch, Semaphore};

const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SEARCH_NONSENSE_KW: &str = "zzqx998877nofound";

static HTML_TAG_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"<[^>]+>").expect("html tag regex"));
static YEAR_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\d{4}").expect("year regex"));
static M3U8_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(https?://[^"'\s]+?\.m3u8)"#).expect("m3u8 regex"));
static H1_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?s)<h1[^>]*>([^<]+)</h1>").expect("h1 regex"));
static SKETCH_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?s)<div[^>]*class=["']sketch["'][^>]*>(.*?)</div>"#).expect("sketch regex")
});
static JPG_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(https?://[^"'\s]+?\.jpg)"#).expect("jpg regex"));
static SPECIAL_M3U8_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"\$(https?://[^"'\s]+?\.m3u8)"#).expect("special m3u8 regex"));
static FFZY_M3U8_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"\$(https?://[^"'\s]+?/\d{8}/\d+_[a-f0-9]+/index\.m3u8)"#).expect("ffzy regex")
});
static HTML_YEAR_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r">(\d{4})<").expect("html year regex"));

pub fn search_headers() -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert(USER_AGENT, HeaderValue::from_static(DEFAULT_UA));
    h.insert(ACCEPT, HeaderValue::from_static("application/json"));
    h
}

pub fn clean_html_tags(input: &str) -> String {
    let stripped = HTML_TAG_RE.replace_all(input, "");
    stripped
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .trim()
        .to_string()
}

pub fn encode_q(raw: &str) -> String {
    utf8_percent_encode(raw, NON_ALPHANUMERIC).to_string()
}

pub fn parse_episodes(vod_play_url: &str) -> (Vec<String>, Vec<String>) {
    let mut best_eps: Vec<String> = Vec::new();
    let mut best_titles: Vec<String> = Vec::new();
    let mut best_is_playable = false;

    if vod_play_url.is_empty() {
        return (best_eps, best_titles);
    }

    for source in vod_play_url.split("$$$") {
        let mut eps = Vec::new();
        let mut titles = Vec::new();
        let mut direct_count = 0usize;
        for part in source.split('#') {
            if let Some(idx) = part.find('$') {
                if idx > 0 {
                    let ep_title = part[..idx].trim();
                    let ep_url = part[idx + 1..].trim();
                    let lower = ep_url.to_lowercase();
                    let is_direct = lower.contains(".m3u8") || lower.contains(".mp4");
                    if is_direct
                        || ep_url.starts_with("http://")
                        || ep_url.starts_with("https://")
                        || ep_url.contains("/stream")
                    {
                        if is_direct {
                            direct_count += 1;
                        }
                        titles.push(ep_title.to_string());
                        eps.push(ep_url.to_string());
                    }
                }
            }
        }
        if eps.is_empty() {
            continue;
        }
        let is_playable = direct_count > 0;
        let is_better = match (is_playable, best_is_playable) {
            (true, false) => true,
            (false, true) => false,
            _ => eps.len() > best_eps.len(),
        };
        if is_better {
            best_eps = eps;
            best_titles = titles;
            best_is_playable = is_playable;
        }
    }

    (best_eps, best_titles)
}

fn is_girigiri(site: &SourceEntry) -> bool {
    site.key == "girigirilove" || site.api.contains("girigirilove.com")
}

fn value_as_string(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn extract_year(raw: &str) -> String {
    YEAR_RE
        .find(raw)
        .map(|m| m.as_str().to_string())
        .unwrap_or_default()
}

pub fn parse_subscription_json(raw: &str) -> Result<Vec<SourceEntry>, String> {
    let cleaned = raw.trim_start_matches('\u{feff}').trim();
    let root: Value =
        serde_json::from_str(cleaned).map_err(|e| format!("订阅 JSON 格式错误: {e}"))?;

    let mut out = Vec::new();
    let mut seen_keys = HashSet::new();

    let mut push_item = |key_hint: Option<&str>, obj: &serde_json::Map<String, Value>| {
        let api = obj
            .get("api")
            .or_else(|| obj.get("url"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .trim_end_matches('/')
            .to_string();
        if !api.starts_with("http://") && !api.starts_with("https://") {
            return;
        }
        let name = obj
            .get("name")
            .or_else(|| obj.get("title"))
            .and_then(|v| v.as_str())
            .or(key_hint)
            .unwrap_or("未命名源")
            .trim()
            .to_string();
        let detail = obj
            .get("detail")
            .or_else(|| obj.get("home"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .trim_end_matches('/')
            .to_string();
        let key_base = key_hint
            .or_else(|| obj.get("key").and_then(|v| v.as_str()))
            .or_else(|| obj.get("id").and_then(|v| v.as_str()))
            .map(|s| s.to_string())
            .unwrap_or_else(|| generate_key_from_api(&api));
        let mut key = sanitize_key(&key_base);
        if key.is_empty() {
            key = generate_key_from_api(&api);
        }
        let orig = key.clone();
        let mut idx = 2usize;
        while seen_keys.contains(&key) {
            key = format!("{orig}_{idx}");
            idx += 1;
        }
        seen_keys.insert(key.clone());

        let explicit_adult = obj
            .get("is_adult")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let is_adult = is_adult_source(&key, &name, &api, &detail, explicit_adult);
        let latency_ms = obj.get("latency_ms").and_then(|v| v.as_u64());

        out.push(SourceEntry {
            key,
            name,
            api,
            detail,
            is_adult,
            disabled: false,
            origin: "subscription".to_string(),
            latency_ms,
        });
    };

    match &root {
        Value::Array(arr) => {
            for item in arr {
                if let Some(obj) = item.as_object() {
                    push_item(None, obj);
                }
            }
        }
        Value::Object(map) => {
            let mut matched_container = false;
            for field in ["api_site", "sites", "sources"] {
                if let Some(container) = map.get(field) {
                    matched_container = true;
                    match container {
                        Value::Object(inner) => {
                            for (k, v) in inner {
                                if let Some(obj) = v.as_object() {
                                    push_item(Some(k), obj);
                                }
                            }
                        }
                        Value::Array(arr) => {
                            for v in arr {
                                if let Some(obj) = v.as_object() {
                                    push_item(None, obj);
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            if !matched_container {
                for (k, v) in map {
                    if let Some(obj) = v.as_object() {
                        if obj.contains_key("api") || obj.contains_key("url") {
                            push_item(Some(k), obj);
                        }
                    }
                }
            }
        }
        _ => return Err("无法识别的订阅 JSON 结构".to_string()),
    }

    if out.is_empty() {
        return Err("订阅中未解析到任何有效视频源（需包含 http/https api 字段）".to_string());
    }
    Ok(out)
}

fn sanitize_key(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim_matches('_')
        .chars()
        .take(48)
        .collect()
}

pub fn generate_key_from_api(api: &str) -> String {
    let host = url::Url::parse(api)
        .ok()
        .and_then(|u| u.host_str().map(|s| s.to_lowercase()))
        .unwrap_or_else(|| "source".to_string());
    let base = sanitize_key(&host.replace("www.", "").replace('.', "_"));
    if base.starts_with(|c: char| c.is_ascii_digit()) {
        format!("s_{base}")
    } else if base.is_empty() {
        "api_source".to_string()
    } else {
        base
    }
}

fn parse_search_page_json(
    site: &SourceEntry,
    text: &str,
    latency_ms: u64,
) -> Result<(Vec<SearchResultItem>, usize), String> {
    let cleaned = text.trim_start_matches('\u{feff}').trim();
    let data: Value =
        serde_json::from_str(cleaned).map_err(|_| "Upstream returned non-JSON".to_string())?;
    let page_count = data
        .get("pagecount")
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
        })
        .unwrap_or(1)
        .max(1) as usize;
    let list = match data.get("list").and_then(|v| v.as_array()) {
        Some(arr) => arr,
        None => return Ok((Vec::new(), page_count)),
    };
    let mut results = Vec::new();
    for item in list {
        let id = value_as_string(item.get("vod_id"));
        let title = value_as_string(item.get("vod_name"))
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if id.is_empty() || title.is_empty() {
            continue;
        }
        let play_url = value_as_string(item.get("vod_play_url"));
        let (episodes, episodes_titles) = parse_episodes(&play_url);
        if episodes.is_empty() {
            continue;
        }
        let poster = value_as_string(item.get("vod_pic"));
        let class_name = value_as_string(item.get("vod_class"));
        let year = extract_year(&value_as_string(item.get("vod_year")));
        let desc = clean_html_tags(&value_as_string(item.get("vod_content")));
        let type_name = value_as_string(item.get("type_name"));
        let douban_id = item
            .get("vod_douban_id")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);

        results.push(SearchResultItem {
            id,
            title,
            poster,
            episodes,
            episodes_titles,
            source: site.key.clone(),
            source_name: site.name.clone(),
            class_name,
            year,
            desc,
            type_name,
            douban_id,
            latency_ms,
        });
    }
    Ok((results, page_count))
}

async fn fetch_source_url(
    http: &HttpPool,
    settings: &Settings,
    detected_proxy: Option<&str>,
    url: &str,
    timeout: Duration,
) -> Result<(reqwest::Response, String), String> {
    let (client, skip_dns) = http.video_client(settings, detected_proxy);
    http.safe_get(&client, url, Some(search_headers()), timeout, 3, skip_dns)
        .await
}

async fn search_one_site(
    site: &SourceEntry,
    query: &str,
    max_pages: usize,
    http: &HttpPool,
    health: &SourceHealthTracker,
    settings: &Settings,
    detected_proxy: Option<&str>,
    gen_rx: &watch::Receiver<u64>,
    my_gen: u64,
) -> Result<Vec<SearchResultItem>, String> {
    if health.is_circuit_open(&site.key) || *gen_rx.borrow() != my_gen {
        return Ok(Vec::new());
    }

    if is_girigiri(site) {
        return search_girigiri(site, query, http, health, settings, detected_proxy).await;
    }

    let base_api = site.api.trim_end_matches('/');
    let sep = if base_api.contains('?') { '&' } else { '?' };
    let first_url = format!("{base_api}{sep}ac=videolist&wd={}", encode_q(query));

    let started = Instant::now();
    let (resp, _) = match fetch_source_url(
        http,
        settings,
        detected_proxy,
        &first_url,
        Duration::from_secs(8),
    )
    .await
    {
        Ok(ok) => ok,
        Err(err) => {
            if *gen_rx.borrow() == my_gen {
                health.record_failure(
                    &site.key,
                    &site.name,
                    &err,
                    None,
                    Some(started.elapsed().as_millis() as u64),
                );
            }
            return Err(err);
        }
    };
    let latency_ms = started.elapsed().as_millis() as u64;
    let status = resp.status().as_u16();
    if !resp.status().is_success() {
        health.record_failure(
            &site.key,
            &site.name,
            &format!("HTTP {status}"),
            Some(status),
            Some(latency_ms),
        );
        return Err(format!("HTTP {status}"));
    }

    let text = resp.text().await.map_err(|e| e.to_string())?;
    let (mut results, page_count) = match parse_search_page_json(site, &text, latency_ms) {
        Ok(ok) => {
            health.record_success(&site.key, &site.name, latency_ms);
            ok
        }
        Err(err) => {
            health.record_failure(&site.key, &site.name, &err, Some(status), Some(latency_ms));
            return Err(err);
        }
    };

    let extra_pages = page_count.min(max_pages.clamp(1, 10)).saturating_sub(1);
    if extra_pages > 0 && *gen_rx.borrow() == my_gen {
        let mut page_futures = Vec::new();
        for pg in 2..=(extra_pages + 1) {
            let page_url = format!("{base_api}{sep}ac=videolist&wd={}&pg={pg}", encode_q(query));
            page_futures.push(async move {
                if *gen_rx.borrow() != my_gen {
                    return Vec::new();
                }
                let t0 = Instant::now();
                if let Ok((r, _)) = fetch_source_url(
                    http,
                    settings,
                    detected_proxy,
                    &page_url,
                    Duration::from_secs(5),
                )
                .await
                {
                    if r.status().is_success() {
                        if let Ok(body) = r.text().await {
                            let lat = t0.elapsed().as_millis() as u64;
                            if let Ok((items, _)) = parse_search_page_json(site, &body, lat) {
                                return items;
                            }
                        }
                    }
                }
                Vec::new()
            });
        }
        let pages_out = futures_util::future::join_all(page_futures).await;
        for items in pages_out {
            results.extend(items);
        }
    }

    if settings.adult_filter_enabled {
        results.retain(|item| !is_yellow_type_name(&item.type_name));
    }

    Ok(results)
}

async fn search_girigiri(
    site: &SourceEntry,
    query: &str,
    http: &HttpPool,
    health: &SourceHealthTracker,
    settings: &Settings,
    detected_proxy: Option<&str>,
) -> Result<Vec<SearchResultItem>, String> {
    let base = site.api.trim_end_matches('/');
    let url = format!("{base}/get_list?vod_name={}&offset=0&limit=12", encode_q(query));
    let started = Instant::now();
    let (resp, _) =
        fetch_source_url(http, settings, detected_proxy, &url, Duration::from_secs(8)).await?;
    let latency = started.elapsed().as_millis() as u64;
    if !resp.status().is_success() {
        health.record_failure(
            &site.key,
            &site.name,
            &format!("HTTP {}", resp.status().as_u16()),
            Some(resp.status().as_u16()),
            Some(latency),
        );
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let data: Value = resp.json().await.map_err(|e| e.to_string())?;
    health.record_success(&site.key, &site.name, latency);
    let rows = match data
        .get("info")
        .and_then(|v| v.get("rows"))
        .and_then(|v| v.as_array())
    {
        Some(r) => r,
        None => return Ok(Vec::new()),
    };

    let ids: Vec<String> = rows
        .iter()
        .take(4)
        .map(|row| value_as_string(row.get("vod_id")))
        .filter(|id| !id.is_empty())
        .collect();
    let mut futures = Vec::with_capacity(ids.len());
    for id in &ids {
        futures.push(get_video_detail(site, id, http, settings, detected_proxy));
    }
    let settled = futures_util::future::join_all(futures).await;
    Ok(settled
        .into_iter()
        .filter_map(|r| r.ok())
        .filter(|item| !item.episodes.is_empty())
        .collect())
}

pub async fn get_video_detail(
    site: &SourceEntry,
    id: &str,
    http: &HttpPool,
    settings: &Settings,
    detected_proxy: Option<&str>,
) -> Result<SearchResultItem, String> {
    let base = site.api.trim_end_matches('/');
    if is_girigiri(site) {
        let url = format!("{base}/get_detail?vod_id={}", encode_q(id));
        let started = Instant::now();
        let (resp, _) =
            fetch_source_url(http, settings, detected_proxy, &url, Duration::from_secs(10)).await?;
        let latency_ms = started.elapsed().as_millis() as u64;
        if !resp.status().is_success() {
            return Err(format!("详情请求失败: HTTP {}", resp.status().as_u16()));
        }
        let data: Value = resp.json().await.map_err(|e| e.to_string())?;
        let info = data
            .get("info")
            .ok_or_else(|| "获取到的动漫详情无效".to_string())?;
        let (episodes, episodes_titles) =
            parse_episodes(&value_as_string(info.get("vod_play_url")));
        return Ok(SearchResultItem {
            id: value_as_string(info.get("vod_id")),
            title: value_as_string(info.get("vod_name")).trim().to_string(),
            poster: value_as_string(info.get("vod_pic")),
            episodes,
            episodes_titles,
            source: site.key.clone(),
            source_name: site.name.clone(),
            class_name: value_as_string(info.get("vod_class")),
            year: extract_year(&value_as_string(info.get("vod_year"))),
            desc: clean_html_tags(&value_as_string(
                info.get("vod_blurb").or_else(|| info.get("vod_content")),
            )),
            type_name: value_as_string(info.get("type_name")),
            douban_id: info
                .get("vod_douban_id")
                .and_then(|v| v.as_i64())
                .unwrap_or(0),
            latency_ms,
        });
    }

    if !site.detail.trim().is_empty() && site.key == "ffzy" {
        if let Ok(item) = fetch_special_detail(site, id, http, settings, detected_proxy).await {
            if !item.episodes.is_empty() {
                return Ok(item);
            }
        }
    }

    let sep = if base.contains('?') { '&' } else { '?' };
    let url = format!("{base}{sep}ac=videolist&ids={}", encode_q(id));
    let started = Instant::now();
    let (resp, _) =
        fetch_source_url(http, settings, detected_proxy, &url, Duration::from_secs(10)).await?;
    let latency_ms = started.elapsed().as_millis() as u64;
    if !resp.status().is_success() {
        return Err(format!("详情请求失败: HTTP {}", resp.status().as_u16()));
    }
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let data: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|_| "详情返回非 JSON".to_string())?;
    let v = data
        .get("list")
        .and_then(|l| l.as_array())
        .and_then(|a| a.first())
        .ok_or_else(|| "详情内容为空".to_string())?;

    let (mut episodes, episodes_titles) = parse_episodes(&value_as_string(v.get("vod_play_url")));
    let desc_raw = value_as_string(v.get("vod_content"));
    if episodes.is_empty() && !desc_raw.is_empty() {
        for m in M3U8_RE.find_iter(&desc_raw) {
            episodes.push(m.as_str().to_string());
        }
    }
    let titles = if episodes_titles.len() == episodes.len() {
        episodes_titles
    } else {
        (1..=episodes.len()).map(|i| i.to_string()).collect()
    };

    Ok(SearchResultItem {
        id: id.to_string(),
        title: value_as_string(v.get("vod_name")).trim().to_string(),
        poster: value_as_string(v.get("vod_pic")),
        episodes,
        episodes_titles: titles,
        source: site.key.clone(),
        source_name: site.name.clone(),
        class_name: value_as_string(v.get("vod_class")),
        year: extract_year(&value_as_string(v.get("vod_year"))),
        desc: clean_html_tags(&desc_raw),
        type_name: value_as_string(v.get("type_name")),
        douban_id: v.get("vod_douban_id").and_then(|x| x.as_i64()).unwrap_or(0),
        latency_ms,
    })
}

async fn fetch_special_detail(
    site: &SourceEntry,
    id: &str,
    http: &HttpPool,
    settings: &Settings,
    detected_proxy: Option<&str>,
) -> Result<SearchResultItem, String> {
    let url = format!(
        "{}/index.php/vod/detail/id/{}.html",
        site.detail.trim_end_matches('/'),
        encode_q(id)
    );
    let started = Instant::now();
    let (resp, _) =
        fetch_source_url(http, settings, detected_proxy, &url, Duration::from_secs(10)).await?;
    let latency_ms = started.elapsed().as_millis() as u64;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let html = resp.text().await.map_err(|e| e.to_string())?;
    let mut matches: Vec<String> = FFZY_M3U8_RE
        .captures_iter(&html)
        .filter_map(|c| c.get(1).map(|m| m.as_str().to_string()))
        .collect();
    if matches.is_empty() {
        matches = SPECIAL_M3U8_RE
            .captures_iter(&html)
            .filter_map(|c| c.get(1).map(|m| m.as_str().to_string()))
            .collect();
    }
    let mut seen = HashSet::new();
    let episodes: Vec<String> = matches
        .into_iter()
        .map(|s| s.split('(').next().unwrap_or(&s).to_string())
        .filter(|s| seen.insert(s.clone()))
        .collect();
    let episodes_titles = (1..=episodes.len()).map(|i| i.to_string()).collect();
    let title = H1_RE
        .captures(&html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim().to_string())
        .unwrap_or_default();
    let desc = SKETCH_RE
        .captures(&html)
        .and_then(|c| c.get(1))
        .map(|m| clean_html_tags(m.as_str()))
        .unwrap_or_default();
    let poster = JPG_RE
        .find(&html)
        .map(|m| m.as_str().to_string())
        .unwrap_or_default();
    let year = HTML_YEAR_RE
        .captures(&html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .unwrap_or_default();

    Ok(SearchResultItem {
        id: id.to_string(),
        title,
        poster,
        episodes,
        episodes_titles,
        source: site.key.clone(),
        source_name: site.name.clone(),
        class_name: String::new(),
        year,
        desc,
        type_name: String::new(),
        douban_id: 0,
        latency_ms,
    })
}

pub fn spawn_streaming_search(
    on_event: Channel<SearchStreamEvent>,
    generation: u64,
    query: String,
    sources: Vec<SourceEntry>,
    http: Arc<HttpPool>,
    health: Arc<SourceHealthTracker>,
    settings: Settings,
    detected_proxy: Option<String>,
    gen_rx: watch::Receiver<u64>,
) {
    tauri::async_runtime::spawn(async move {
        let total = sources.len();
        let _ = on_event.send(SearchStreamEvent::Start {
            generation,
            query: query.clone(),
            total_sources: total,
        });
        if total == 0 {
            let _ = on_event.send(SearchStreamEvent::Complete {
                generation,
                total_results: 0,
                completed_sources: 0,
                total_sources: 0,
                cancelled: false,
            });
            return;
        }

        let concurrency = settings.search_concurrency.clamp(4, 32);
        let sem = Arc::new(Semaphore::new(concurrency));
        let completed = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let total_results = Arc::new(std::sync::atomic::AtomicUsize::new(0));

        let mut handles = Vec::with_capacity(total);
        for site in sources {
            let sem = sem.clone();
            let http = http.clone();
            let health = health.clone();
            let on_event = on_event.clone();
            let query = query.clone();
            let settings = settings.clone();
            let detected_proxy = detected_proxy.clone();
            let rx = gen_rx.clone();
            let mut cancel_rx = gen_rx.clone();
            let completed = completed.clone();
            let total_results = total_results.clone();

            handles.push(tauri::async_runtime::spawn(async move {
                let _permit = match sem.acquire().await {
                    Ok(p) => p,
                    Err(_) => return,
                };
                if *rx.borrow() != generation {
                    return;
                }
                let res = tokio::select! {
                    r = search_one_site(
                        &site,
                        &query,
                        settings.max_search_pages,
                        &http,
                        &health,
                        &settings,
                        detected_proxy.as_deref(),
                        &rx,
                        generation,
                    ) => r,
                    _ = async {
                        loop {
                            if cancel_rx.changed().await.is_err() || *cancel_rx.borrow() != generation {
                                break;
                            }
                        }
                    } => {
                        return;
                    }
                };
                if *rx.borrow() != generation {
                    return;
                }
                let done = completed.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
                match res {
                    Ok(items) => {
                        total_results
                            .fetch_add(items.len(), std::sync::atomic::Ordering::SeqCst);
                        let _ = on_event.send(SearchStreamEvent::SourceResult {
                            generation,
                            source: site.key,
                            source_name: site.name,
                            results: items,
                            completed_sources: done,
                            total_sources: total,
                        });
                    }
                    Err(error) => {
                        let _ = on_event.send(SearchStreamEvent::SourceError {
                            generation,
                            source: site.key,
                            source_name: site.name,
                            error,
                            completed_sources: done,
                            total_sources: total,
                        });
                    }
                }
            }));
        }

        for h in handles {
            if h.await.is_err() && *gen_rx.borrow() == generation {
                completed.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        }
        let cancelled = *gen_rx.borrow() != generation;
        if !cancelled {
            let _ = on_event.send(SearchStreamEvent::Complete {
                generation,
                total_results: total_results.load(std::sync::atomic::Ordering::SeqCst),
                completed_sources: completed.load(std::sync::atomic::Ordering::SeqCst),
                total_sources: total,
                cancelled: false,
            });
        }
    });
}

pub async fn probe_sources(
    sources: Vec<SourceEntry>,
    query: &str,
    http: Arc<HttpPool>,
    health: Arc<SourceHealthTracker>,
    settings: Settings,
    detected_proxy: Option<String>,
) -> Vec<ProbeResultItem> {
    let sem = Arc::new(Semaphore::new(10));
    let mut handles = Vec::with_capacity(sources.len());
    for site in sources {
        let sem = sem.clone();
        let http = http.clone();
        let health = health.clone();
        let settings = settings.clone();
        let detected_proxy = detected_proxy.clone();
        let q = query.to_string();

        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire().await.ok();
            let base = site.api.trim_end_matches('/');
            let sep = if base.contains('?') { '&' } else { '?' };
            let url = if is_girigiri(&site) {
                format!("{base}/get_list?vod_name={}&offset=0&limit=1", encode_q(&q))
            } else {
                format!("{base}{sep}ac=videolist&wd={}", encode_q(&q))
            };
            let started = Instant::now();
            match fetch_source_url(
                &http,
                &settings,
                detected_proxy.as_deref(),
                &url,
                Duration::from_secs(8),
            )
            .await
            {
                Ok((resp, _)) => {
                    let status = resp.status().as_u16();
                    let ok = resp.status().is_success();
                    drop(resp);
                    let latency_ms = started.elapsed().as_millis() as u64;
                    if ok {
                        health.record_success(&site.key, &site.name, latency_ms);
                        ProbeResultItem {
                            key: site.key,
                            name: site.name,
                            ok: true,
                            status_code: Some(status),
                            latency_ms,
                            error: None,
                        }
                    } else {
                        let msg = format!("HTTP {status}");
                        health.record_failure(&site.key, &site.name, &msg, Some(status), Some(latency_ms));
                        ProbeResultItem {
                            key: site.key,
                            name: site.name,
                            ok: false,
                            status_code: Some(status),
                            latency_ms,
                            error: Some(msg),
                        }
                    }
                }
                Err(e) => {
                    let latency_ms = started.elapsed().as_millis() as u64;
                    health.record_failure(&site.key, &site.name, &e, None, Some(latency_ms));
                    ProbeResultItem {
                        key: site.key,
                        name: site.name,
                        ok: false,
                        status_code: None,
                        latency_ms,
                        error: Some(e),
                    }
                }
            }
        }));
    }

    let mut out = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(item) = h.await {
            out.push(item);
        }
    }
    out
}

pub fn looks_like_fake_search(text: &str) -> (bool, usize, u64, String) {
    let cleaned = text.trim_start_matches('\u{feff}').trim();
    let data: Value = match serde_json::from_str(cleaned) {
        Ok(v) => v,
        Err(_) => return (false, 0, 0, String::new()),
    };
    let list = match data.get("list").and_then(|v| v.as_array()) {
        Some(a) => a,
        None => return (false, 0, 0, String::new()),
    };
    if list.len() < 2 {
        return (false, list.len(), 0, String::new());
    }
    let total = data
        .get("total")
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
        })
        .unwrap_or(0);
    let names: Vec<String> = list
        .iter()
        .take(20)
        .map(|x| value_as_string(x.get("vod_name")).trim().to_string())
        .collect();
    let sample = names.first().cloned().unwrap_or_default();
    let none_match = names
        .iter()
        .all(|n| !n.to_lowercase().contains(SEARCH_NONSENSE_KW));
    let is_fake = none_match && (list.len() >= 5 || total >= 50);
    (is_fake, list.len(), total, sample)
}

pub async fn check_fake_search_sources(
    sources: Vec<SourceEntry>,
    http: Arc<HttpPool>,
    settings: Settings,
    detected_proxy: Option<String>,
) -> Vec<FakeSearchCheckItem> {
    let sem = Arc::new(Semaphore::new(10));
    let mut handles = Vec::with_capacity(sources.len());
    for site in sources {
        if is_girigiri(&site) {
            continue;
        }
        let sem = sem.clone();
        let http = http.clone();
        let settings = settings.clone();
        let detected_proxy = detected_proxy.clone();
        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire().await.ok();
            let base = site.api.trim_end_matches('/');
            let sep = if base.contains('?') { '&' } else { '?' };
            let url = format!("{base}{sep}ac=videolist&wd={}", encode_q(SEARCH_NONSENSE_KW));
            if let Ok((resp, _)) = fetch_source_url(
                &http,
                &settings,
                detected_proxy.as_deref(),
                &url,
                Duration::from_secs(8),
            )
            .await
            {
                if resp.status().is_success() {
                    if let Ok(text) = resp.text().await {
                        let (is_fake, cnt, total, sample) = looks_like_fake_search(&text);
                        return Some(FakeSearchCheckItem {
                            key: site.key,
                            name: site.name,
                            is_fake,
                            nonsense_count: cnt,
                            nonsense_total: total,
                            sample_title: sample,
                        });
                    }
                }
            }
            None
        }));
    }
    let mut out = Vec::new();
    for h in handles {
        if let Ok(Some(item)) = h.await {
            if item.is_fake {
                out.push(item);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_multi_source_episodes() {
        let raw = "第1集$https://a.com/1.m3u8$$$第1集$https://b.com/1.m3u8#第2集$https://b.com/2.m3u8";
        let (eps, titles) = parse_episodes(raw);
        assert_eq!(eps, vec!["https://b.com/1.m3u8", "https://b.com/2.m3u8"]);
        assert_eq!(titles, vec!["第1集", "第2集"]);

        // Prefer direct .m3u8 over /play/ HTML page of equal length
        let guangsu = "第1集$https://v.gsuus.com/play/abc#第2集$https://v.gsuus.com/play/def$$$第1集$https://v.gsuus.com/play/abc/index.m3u8#第2集$https://v.gsuus.com/play/def/index.m3u8";
        let (eps2, _) = parse_episodes(guangsu);
        assert!(eps2.iter().all(|u| u.ends_with(".m3u8")));
    }

    #[test]
    fn parses_subscription_and_tags_adult() {
        let json = r#"{
            "api_site": {
                "normal_src": {"name": "TV-量子", "api": "https://lz.example/api.php/provide/vod", "is_adult": false},
                "adult_src": {"name": "AV-示例", "api": "https://av.example/vod", "is_adult": true}
            }
        }"#;
        let items = parse_subscription_json(json).unwrap();
        assert_eq!(items.len(), 2);
        assert!(!items.iter().find(|x| x.key == "normal_src").unwrap().is_adult);
        assert!(items.iter().find(|x| x.key == "adult_src").unwrap().is_adult);
    }

    #[test]
    fn detects_fake_search_dump() {
        let fake = serde_json::json!({
            "total": 127591,
            "list": (0..20).map(|i| serde_json::json!({"vod_name": format!("片名{i}")})).collect::<Vec<_>>()
        })
        .to_string();
        assert!(looks_like_fake_search(&fake).0);

        let good = serde_json::json!({"total": 0, "list": []}).to_string();
        assert!(!looks_like_fake_search(&good).0);

        let fuzzy = serde_json::json!({"total": 1, "list": [{"vod_name": "fuzzy"}]}).to_string();
        assert!(!looks_like_fake_search(&fuzzy).0);
    }

    #[test]
    fn keeps_valid_source_map_entry() {
        let map_json = r#"{"k1":{"name":"源1","api":"https://s1.example/vod"}}"#;
        let items = parse_subscription_json(map_json).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].key, "k1");
    }

    #[test]
    fn watch_send_replace_updates_without_active_receivers() {
        let (tx, _) = watch::channel(0u64);
        let next = *tx.borrow() + 1;
        tx.send_replace(next);
        let rx = tx.subscribe();
        assert_eq!(*rx.borrow(), 1);
    }
}
