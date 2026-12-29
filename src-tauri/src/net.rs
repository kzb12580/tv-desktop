use crate::models::{ProxyInfo, ProxyTestResult, Settings};
use crate::ssrf::validate_url_with_dns;
use once_cell::sync::Lazy;
use reqwest::header::HeaderMap;
use reqwest::redirect::Policy;
use reqwest::{Client, Proxy, Response};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::net::TcpStream;
use url::Url;

const HOST_ROUTE_TTL: Duration = Duration::from_secs(15 * 60);
const PROXY_FIRST_HOSTS: &[&str] = &["api.bgm.tv", "next.bgm.tv", "lain.bgm.tv", "bgm.tv"];

static HOST_ROUTE_CACHE: Lazy<Mutex<HashMap<String, (bool, Instant)>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

fn host_of(url: &str) -> String {
    Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|s| s.to_lowercase()))
        .unwrap_or_default()
}

fn should_prefer_proxy(host: &str) -> bool {
    let now = Instant::now();
    if let Ok(mut map) = HOST_ROUTE_CACHE.lock() {
        if let Some(&(prefer_proxy, expires_at)) = map.get(host) {
            if expires_at > now {
                return prefer_proxy;
            }
            map.remove(host);
        }
    }
    PROXY_FIRST_HOSTS
        .iter()
        .any(|h| host == *h || host.ends_with(&format!(".{h}")))
}

fn record_host_route(host: &str, prefer_proxy: bool) {
    if host.is_empty() {
        return;
    }
    if let Ok(mut map) = HOST_ROUTE_CACHE.lock() {
        if map.len() > 200 {
            let now = Instant::now();
            map.retain(|_, &mut (_, exp)| exp > now);
        }
        map.insert(host.to_string(), (prefer_proxy, Instant::now() + HOST_ROUTE_TTL));
    }
}

const COMMON_LOCAL_PROXY_PORTS: &[(u16, &str, &str)] = &[
    (7890, "http", "Clash 默认端口 7890"),
    (7897, "http", "Clash Verge 默认端口 7897"),
    (10809, "http", "v2rayN HTTP 端口 10809"),
    (10808, "socks5h", "v2rayN SOCKS5 端口 10808"),
    (7891, "socks5h", "Clash SOCKS5 端口 7891"),
    (2081, "http", "Nekoray HTTP 端口 2081"),
    (2080, "socks5h", "Nekoray SOCKS5 端口 2080"),
];

pub fn parse_windows_proxy_server(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Format 1: "http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:7891"
    if trimmed.contains('=') {
        let mut https_val = None;
        let mut http_val = None;
        let mut socks_val = None;
        for part in trimmed.split(';') {
            let mut kv = part.splitn(2, '=');
            let k = kv.next()?.trim().to_lowercase();
            let v = kv.next()?.trim();
            if v.is_empty() {
                continue;
            }
            match k.as_str() {
                "https" => https_val = Some(normalize_proxy_url(v, "http")),
                "http" => http_val = Some(normalize_proxy_url(v, "http")),
                "socks" => socks_val = Some(normalize_proxy_url(v, "socks5h")),
                _ => {}
            }
        }
        return https_val.or(http_val).or(socks_val);
    }
    // Format 2: "127.0.0.1:7890" or "http://127.0.0.1:7890"
    Some(normalize_proxy_url(trimmed, "http"))
}

pub fn normalize_proxy_url(raw: &str, default_scheme: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.contains("://") {
        // Convert socks5:// to socks5h:// so DNS resolves via proxy
        if let Some(rest) = trimmed.strip_prefix("socks5://") {
            return format!("socks5h://{rest}");
        }
        return trimmed.to_string();
    }
    format!("{default_scheme}://{trimmed}")
}

#[cfg(windows)]
fn read_windows_system_proxy() -> Option<(String, String)> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = hkcu
        .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings")
        .ok()?;
    let enabled: u32 = key.get_value("ProxyEnable").unwrap_or(0);
    if enabled != 1 {
        return None;
    }
    let server: String = key.get_value("ProxyServer").ok()?;
    let url = parse_windows_proxy_server(&server)?;
    Some((url, format!("Windows 系统代理 ({server})")))
}

#[cfg(not(windows))]
fn read_windows_system_proxy() -> Option<(String, String)> {
    None
}

fn read_env_proxy() -> Option<(String, String)> {
    for var in ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"] {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                let url = normalize_proxy_url(trimmed, "http");
                return Some((url, format!("环境变量 {var}")));
            }
        }
    }
    None
}

async fn probe_local_proxy_port() -> Option<(String, String)> {
    for &(port, scheme, label) in COMMON_LOCAL_PROXY_PORTS {
        let addr: SocketAddr = ([127, 0, 0, 1], port).into();
        if tokio::time::timeout(Duration::from_millis(180), TcpStream::connect(addr))
            .await
            .map(|r| r.is_ok())
            .unwrap_or(false)
        {
            return Some((format!("{scheme}://127.0.0.1:{port}"), label.to_string()));
        }
    }
    None
}

pub async fn detect_proxy(settings: &Settings) -> ProxyInfo {
    if settings.proxy_mode == "custom" && !settings.proxy_url.trim().is_empty() {
        let normalized = normalize_proxy_url(&settings.proxy_url, "http");
        return ProxyInfo {
            detected: true,
            url: normalized,
            source: "custom".to_string(),
            detail: "用户自定义代理".to_string(),
        };
    }
    if settings.proxy_mode == "direct" {
        return ProxyInfo {
            detected: false,
            url: String::new(),
            source: "none".to_string(),
            detail: "已设置为强制直连".to_string(),
        };
    }
    if let Some((url, detail)) = read_windows_system_proxy() {
        return ProxyInfo {
            detected: true,
            url,
            source: "system".to_string(),
            detail,
        };
    }
    if let Some((url, detail)) = read_env_proxy() {
        return ProxyInfo {
            detected: true,
            url,
            source: "env".to_string(),
            detail,
        };
    }
    if let Some((url, detail)) = probe_local_proxy_port().await {
        return ProxyInfo {
            detected: true,
            url,
            source: "local_port".to_string(),
            detail,
        };
    }
    ProxyInfo {
        detected: false,
        url: String::new(),
        source: "none".to_string(),
        detail: "未检测到系统或常见本地代理，将使用直连".to_string(),
    }
}

pub struct HttpPool {
    direct_client: Client,
    proxy_clients: Mutex<HashMap<String, Client>>,
}

impl Default for HttpPool {
    fn default() -> Self {
        Self::new()
    }
}

impl HttpPool {
    pub fn new() -> Self {
        let direct_client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .pool_max_idle_per_host(16)
            .connect_timeout(Duration::from_secs(6))
            .build()
            .expect("build direct reqwest client");
        Self {
            direct_client,
            proxy_clients: Mutex::new(HashMap::new()),
        }
    }

    pub fn direct(&self) -> Client {
        self.direct_client.clone()
    }

    pub fn for_proxy(&self, proxy_url: &str) -> Result<Client, String> {
        let normalized = normalize_proxy_url(proxy_url, "http");
        if let Ok(map) = self.proxy_clients.lock() {
            if let Some(c) = map.get(&normalized) {
                return Ok(c.clone());
            }
        }
        let proxy = Proxy::all(&normalized).map_err(|e| format!("无效代理地址 {normalized}: {e}"))?;
        let client = Client::builder()
            .proxy(proxy)
            .redirect(Policy::none())
            .pool_max_idle_per_host(8)
            .connect_timeout(Duration::from_secs(8))
            .build()
            .map_err(|e| format!("创建代理客户端失败: {e}"))?;
        if let Ok(mut map) = self.proxy_clients.lock() {
            if map.len() > 8 {
                map.clear();
            }
            map.insert(normalized, client.clone());
        }
        Ok(client)
    }

    /// 安全 GET（每跳执行 SSRF URL + DNS 校验，禁用自动重定向，最多 3 跳）
    pub async fn safe_get(
        &self,
        client: &Client,
        initial_url: &str,
        headers: Option<HeaderMap>,
        timeout: Duration,
        max_redirects: usize,
        skip_dns_check_for_proxy: bool,
    ) -> Result<(Response, String), String> {
        let mut current = initial_url.to_string();
        for hop in 0..=max_redirects {
            if skip_dns_check_for_proxy {
                crate::ssrf::validate_url_sync(&current)?;
            } else {
                validate_url_with_dns(&current).await?;
            }
            let mut req = client.get(&current).timeout(timeout);
            if let Some(ref h) = headers {
                req = req.headers(h.clone());
            }
            let resp = req.send().await.map_err(|e| {
                if e.is_timeout() {
                    format!("Request timeout after {}ms", timeout.as_millis())
                } else {
                    e.to_string()
                }
            })?;
            let status = resp.status().as_u16();
            if matches!(status, 301 | 302 | 303 | 307 | 308) {
                if let Some(loc) = resp.headers().get("location").and_then(|v| v.to_str().ok()) {
                    if hop == max_redirects {
                        return Err(format!("Too many redirects (>{max_redirects})"));
                    }
                    let base = url::Url::parse(&current).map_err(|e| e.to_string())?;
                    let next = base.join(loc).map_err(|e| e.to_string())?;
                    current = next.to_string();
                    continue;
                }
            }
            return Ok((resp, current));
        }
        Err("Unexpected redirect loop".to_string())
    }

    /// 拉取订阅源、豆瓣、Bangumi、海报专用：
    /// - direct：仅直连
    /// - custom：仅自定义代理
    /// - auto：先直连（6s 超时），失败或非 2xx 则自动尝试已检测到的系统/本地代理
    pub async fn fetch_smart(
        &self,
        url: &str,
        settings: &Settings,
        headers: Option<HeaderMap>,
        timeout: Duration,
    ) -> Result<(Response, String, Option<String>), String> {
        if settings.proxy_mode == "direct" {
            let (resp, final_url) = self
                .safe_get(&self.direct(), url, headers, timeout, 3, false)
                .await?;
            return Ok((resp, final_url, None));
        }
        if settings.proxy_mode == "custom" {
            let proxy_url = settings.proxy_url.trim();
            if proxy_url.is_empty() {
                return Err("已选择自定义代理模式，但未填写代理地址".to_string());
            }
            let normalized = normalize_proxy_url(proxy_url, "http");
            let client = self.for_proxy(&normalized)?;
            let (resp, final_url) = self
                .safe_get(&client, url, headers, timeout, 3, true)
                .await?;
            return Ok((resp, final_url, Some(normalized)));
        }

        // auto mode: consult per-host route memory + known proxy-first hosts (e.g. bgm.tv)
        let host = host_of(url);
        let prefer_proxy = should_prefer_proxy(&host);
        let detected = detect_proxy(settings).await;
        let has_proxy = detected.detected && !detected.url.is_empty();

        if prefer_proxy && has_proxy {
            if let Ok(client) = self.for_proxy(&detected.url) {
                match self
                    .safe_get(&client, url, headers.clone(), timeout, 3, true)
                    .await
                {
                    Ok((resp, final_url)) if resp.status().is_success() => {
                        record_host_route(&host, true);
                        return Ok((resp, final_url, Some(detected.url)));
                    }
                    _ => {
                        // Fall through to direct attempt
                    }
                }
            }
        }

        let direct_timeout = if has_proxy {
            timeout.min(Duration::from_millis(3500))
        } else {
            timeout.min(Duration::from_secs(6))
        };
        let direct_err = match self
            .safe_get(&self.direct(), url, headers.clone(), direct_timeout, 3, false)
            .await
        {
            Ok((resp, final_url)) => {
                if resp.status().is_success() {
                    record_host_route(&host, false);
                    return Ok((resp, final_url, None));
                }
                format!("HTTP {}", resp.status().as_u16())
            }
            Err(e) => e,
        };

        if !prefer_proxy && has_proxy {
            if let Ok(client) = self.for_proxy(&detected.url) {
                match self
                    .safe_get(&client, url, headers, timeout, 3, true)
                    .await
                {
                    Ok((resp, final_url)) => {
                        if resp.status().is_success() {
                            record_host_route(&host, true);
                        }
                        return Ok((resp, final_url, Some(detected.url)));
                    }
                    Err(proxy_err) => {
                        return Err(format!("直连失败({direct_err})，代理重试也失败({proxy_err})"));
                    }
                }
            }
        }
        Err(direct_err)
    }

    pub async fn test_connectivity(&self, settings: &Settings) -> ProxyTestResult {
        let start = Instant::now();
        let test_url = "https://api.bgm.tv/calendar";
        match self
            .fetch_smart(test_url, settings, None, Duration::from_secs(10))
            .await
        {
            Ok((resp, _, used_proxy)) => {
                let latency_ms = start.elapsed().as_millis() as u64;
                let ok = resp.status().is_success();
                let message = match &used_proxy {
                    Some(p) => format!("通过代理连通 ({p}) · HTTP {}", resp.status().as_u16()),
                    None => format!("直连连通 · HTTP {}", resp.status().as_u16()),
                };
                ProxyTestResult {
                    ok,
                    used_proxy,
                    latency_ms,
                    message,
                }
            }
            Err(e) => ProxyTestResult {
                ok: false,
                used_proxy: None,
                latency_ms: start.elapsed().as_millis() as u64,
                message: format!("连通失败: {e}"),
            },
        }
    }

    pub fn video_client(&self, settings: &Settings, detected_proxy: Option<&str>) -> (Client, bool) {
        if !settings.proxy_for_video {
            return (self.direct(), false);
        }
        if settings.proxy_mode == "custom" && !settings.proxy_url.trim().is_empty() {
            if let Ok(c) = self.for_proxy(&settings.proxy_url) {
                return (c, true);
            }
        } else if settings.proxy_mode == "auto" {
            if let Some(p) = detected_proxy {
                if !p.is_empty() {
                    if let Ok(c) = self.for_proxy(p) {
                        return (c, true);
                    }
                }
            }
        }
        (self.direct(), false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_windows_proxy_formats() {
        assert_eq!(
            parse_windows_proxy_server("127.0.0.1:7890"),
            Some("http://127.0.0.1:7890".to_string())
        );
        assert_eq!(
            parse_windows_proxy_server("http=127.0.0.1:10809;https=127.0.0.1:10810"),
            Some("http://127.0.0.1:10810".to_string())
        );
        assert_eq!(
            parse_windows_proxy_server("socks=127.0.0.1:10808"),
            Some("socks5h://127.0.0.1:10808".to_string())
        );
        assert_eq!(
            normalize_proxy_url("socks5://127.0.0.1:10808", "http"),
            "socks5h://127.0.0.1:10808"
        );
        assert_eq!(parse_windows_proxy_server("   "), None);
        assert!(should_prefer_proxy("api.bgm.tv"));
        assert!(should_prefer_proxy("lain.bgm.tv"));
        assert!(!should_prefer_proxy("m.douban.com"));
    }
}
