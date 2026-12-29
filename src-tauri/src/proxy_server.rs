use crate::crawler::encode_q;
use crate::db::Database;
use crate::net::{detect_proxy, HttpPool};
use crate::ssrf::decode_proxy_url_param;
use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use once_cell::sync::Lazy;
use regex::Regex;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tower_http::cors::{AllowOrigin, CorsLayer};
use url::Url;

const PLAYER_UA: &str = "AptvPlayer/1.4.10";
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

static URI_ATTR_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r#"URI="([^"]+)""#).expect("uri regex"));
static DOUBAN_IMG_HOST_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"img\d+\.doubanio\.com").expect("douban img host regex"));

#[derive(Clone)]
pub struct ProxyState {
    pub token: String,
    pub base_url: String,
    pub http: Arc<HttpPool>,
    pub db: Arc<Database>,
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn verify_token(state: &ProxyState, params: &HashMap<String, String>) -> Result<(), Response> {
    let provided = params.get("t").map(|s| s.as_str()).unwrap_or("");
    if !constant_time_eq(provided, &state.token) {
        return Err((StatusCode::FORBIDDEN, "Forbidden: invalid relay token").into_response());
    }
    Ok(())
}

fn error_response(status: StatusCode, msg: String) -> Response {
    (status, msg).into_response()
}

fn map_fetch_error(err: String) -> Response {
    if err.contains("Blocked") || err.contains("not allowed") {
        error_response(StatusCode::FORBIDDEN, err)
    } else if err.contains("timeout") {
        error_response(StatusCode::GATEWAY_TIMEOUT, err)
    } else {
        error_response(StatusCode::BAD_GATEWAY, err)
    }
}

pub fn get_m3u8_base_url(m3u8_url: &str) -> String {
    if let Ok(mut u) = Url::parse(m3u8_url) {
        let path = u.path().to_string();
        let new_path = if path.ends_with(".m3u8") {
            match path.rfind('/') {
                Some(idx) => path[..=idx].to_string(),
                None => "/".to_string(),
            }
        } else if !path.ends_with('/') {
            format!("{path}/")
        } else {
            path
        };
        u.set_path(&new_path);
        u.set_query(None);
        u.set_fragment(None);
        u.to_string()
    } else if m3u8_url.ends_with('/') {
        m3u8_url.to_string()
    } else {
        format!("{m3u8_url}/")
    }
}

pub fn resolve_playlist_url(base_url: &str, relative: &str) -> String {
    if relative.starts_with("http://") || relative.starts_with("https://") {
        return relative.to_string();
    }
    if let Ok(base) = Url::parse(base_url) {
        if let Ok(joined) = base.join(relative) {
            return joined.to_string();
        }
    }
    relative.to_string()
}

pub fn rewrite_m3u8_content(
    content: &str,
    base_url: &str,
    proxy_base: &str,
    token: &str,
    allow_cors: bool,
) -> String {
    let lines: Vec<&str> = content.lines().collect();
    let mut out = Vec::with_capacity(lines.len());
    let mut i = 0;

    while i < lines.len() {
        let raw = lines[i].trim();
        if !raw.is_empty() && !raw.starts_with('#') {
            let resolved = resolve_playlist_url(base_url, raw);
            if allow_cors {
                out.push(resolved);
            } else {
                out.push(format!(
                    "{proxy_base}/proxy/segment?url={}&t={token}",
                    encode_q(&resolved)
                ));
            }
            i += 1;
            continue;
        }

        let mut line = raw.to_string();
        if line.starts_with("#EXT-X-MAP:") {
            line = URI_ATTR_RE
                .replace(&line, |caps: &regex::Captures| {
                    let resolved = resolve_playlist_url(base_url, &caps[1]);
                    format!(
                        "URI=\"{proxy_base}/proxy/segment?url={}&t={token}\"",
                        encode_q(&resolved)
                    )
                })
                .to_string();
        } else if line.starts_with("#EXT-X-KEY:") {
            line = URI_ATTR_RE
                .replace(&line, |caps: &regex::Captures| {
                    let resolved = resolve_playlist_url(base_url, &caps[1]);
                    format!(
                        "URI=\"{proxy_base}/proxy/key?url={}&t={token}\"",
                        encode_q(&resolved)
                    )
                })
                .to_string();
        } else if line.starts_with("#EXT-X-STREAM-INF:") {
            out.push(line);
            if i + 1 < lines.len() {
                i += 1;
                let next = lines[i].trim();
                if !next.is_empty() && !next.starts_with('#') {
                    let resolved = resolve_playlist_url(base_url, next);
                    out.push(format!(
                        "{proxy_base}/proxy/m3u8?url={}&t={token}",
                        encode_q(&resolved)
                    ));
                } else {
                    out.push(next.to_string());
                }
            }
            i += 1;
            continue;
        }

        out.push(line);
        i += 1;
    }

    out.join("\n")
}

async fn handle_m3u8(
    State(state): State<ProxyState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    if let Err(r) = verify_token(&state, &params) {
        return r;
    }
    let raw_url = match params.get("url") {
        Some(u) if !u.trim().is_empty() => u,
        _ => return error_response(StatusCode::BAD_REQUEST, "Missing url".to_string()),
    };
    let allow_cors = params.get("allowCORS").map(|s| s == "true").unwrap_or(false);
    let target = decode_proxy_url_param(raw_url);

    let settings = state.db.get_settings().unwrap_or_default();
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
    let (client, skip_dns) = state.http.video_client(&settings, detected.as_deref());
    let mut headers = HeaderMap::new();
    headers.insert(header::USER_AGENT, HeaderValue::from_static(PLAYER_UA));
    headers.insert(header::ACCEPT, HeaderValue::from_static("*/*"));
    headers.insert(header::ACCEPT_ENCODING, HeaderValue::from_static("identity"));

    let (resp, final_url) = match state
        .http
        .safe_get(
            &client,
            &target,
            Some(headers),
            Duration::from_secs(12),
            3,
            skip_dns,
        )
        .await
    {
        Ok(ok) => ok,
        Err(err) => return map_fetch_error(err),
    };

    if !resp.status().is_success() {
        return error_response(
            StatusCode::BAD_GATEWAY,
            format!("Failed to fetch m3u8: HTTP {}", resp.status().as_u16()),
        );
    }

    let ctype = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();
    let url_looks_m3u8 = final_url
        .split('?')
        .next()
        .unwrap_or("")
        .to_lowercase()
        .ends_with(".m3u8");
    let is_m3u8 = ctype.contains("mpegurl")
        || ctype.contains("octet-stream")
        || ctype.contains("text/plain")
        || url_looks_m3u8;

    if is_m3u8 {
        let content = match resp.text().await {
            Ok(t) => t,
            Err(e) => return error_response(StatusCode::BAD_GATEWAY, e.to_string()),
        };
        if !content.trim_start().starts_with("#EXTM3U")
            && !url_looks_m3u8
            && !ctype.contains("mpegurl")
        {
            return error_response(
                StatusCode::BAD_GATEWAY,
                "Upstream response is not a valid m3u8 playlist".to_string(),
            );
        }
        let base_url = get_m3u8_base_url(&final_url);
        let rewritten = rewrite_m3u8_content(
            &content,
            &base_url,
            &state.base_url,
            &state.token,
            allow_cors,
        );
        Response::builder()
            .status(StatusCode::OK)
            .header(
                header::CONTENT_TYPE,
                "application/vnd.apple.mpegurl; charset=utf-8",
            )
            .header(header::CACHE_CONTROL, "private, max-age=5")
            .header("X-Content-Type-Options", "nosniff")
            .body(Body::from(rewritten))
            .unwrap()
    } else {
        let out_ctype = resp
            .headers()
            .get(header::CONTENT_TYPE)
            .cloned()
            .unwrap_or_else(|| HeaderValue::from_static("application/octet-stream"));
        Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, out_ctype)
            .header("X-Content-Type-Options", "nosniff")
            .body(Body::from_stream(resp.bytes_stream()))
            .unwrap()
    }
}

async fn handle_segment(
    State(state): State<ProxyState>,
    req_headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    if let Err(r) = verify_token(&state, &params) {
        return r;
    }
    let raw_url = match params.get("url") {
        Some(u) if !u.trim().is_empty() => u,
        _ => return error_response(StatusCode::BAD_REQUEST, "Missing url".to_string()),
    };
    let target = decode_proxy_url_param(raw_url);

    let settings = state.db.get_settings().unwrap_or_default();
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
    let (client, skip_dns) = state.http.video_client(&settings, detected.as_deref());
    let mut headers = HeaderMap::new();
    headers.insert(header::USER_AGENT, HeaderValue::from_static(PLAYER_UA));
    headers.insert(header::ACCEPT, HeaderValue::from_static("*/*"));
    headers.insert(header::ACCEPT_ENCODING, HeaderValue::from_static("identity"));
    if let Some(range) = req_headers.get(header::RANGE) {
        headers.insert(header::RANGE, range.clone());
    }

    let (resp, _) = match state
        .http
        .safe_get(
            &client,
            &target,
            Some(headers),
            Duration::from_secs(20),
            3,
            skip_dns,
        )
        .await
    {
        Ok(ok) => ok,
        Err(err) => return map_fetch_error(err),
    };

    let status = resp.status();
    if !status.is_success() && status != StatusCode::PARTIAL_CONTENT {
        return error_response(
            StatusCode::BAD_GATEWAY,
            format!("Failed to fetch segment: HTTP {}", status.as_u16()),
        );
    }

    let mut builder = Response::builder()
        .status(status)
        .header(
            header::CONTENT_TYPE,
            resp.headers()
                .get(header::CONTENT_TYPE)
                .cloned()
                .unwrap_or_else(|| HeaderValue::from_static("video/mp2t")),
        )
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "private, max-age=3600")
        .header("X-Content-Type-Options", "nosniff");
    if let Some(cl) = resp.headers().get(header::CONTENT_LENGTH) {
        builder = builder.header(header::CONTENT_LENGTH, cl.clone());
    }
    if let Some(cr) = resp.headers().get(header::CONTENT_RANGE) {
        builder = builder.header(header::CONTENT_RANGE, cr.clone());
    }
    builder.body(Body::from_stream(resp.bytes_stream())).unwrap()
}

async fn handle_key(
    State(state): State<ProxyState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    if let Err(r) = verify_token(&state, &params) {
        return r;
    }
    let raw_url = match params.get("url") {
        Some(u) if !u.trim().is_empty() => u,
        _ => return error_response(StatusCode::BAD_REQUEST, "Missing url".to_string()),
    };
    let target = decode_proxy_url_param(raw_url);
    let settings = state.db.get_settings().unwrap_or_default();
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
    let (client, skip_dns) = state.http.video_client(&settings, detected.as_deref());
    let mut headers = HeaderMap::new();
    headers.insert(header::USER_AGENT, HeaderValue::from_static(PLAYER_UA));

    let (resp, _) = match state
        .http
        .safe_get(
            &client,
            &target,
            Some(headers),
            Duration::from_secs(10),
            3,
            skip_dns,
        )
        .await
    {
        Ok(ok) => ok,
        Err(err) => return map_fetch_error(err),
    };
    if !resp.status().is_success() {
        return error_response(
            StatusCode::BAD_GATEWAY,
            format!("Failed to fetch key: HTTP {}", resp.status().as_u16()),
        );
    }
    match resp.bytes().await {
        Ok(b) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .header(header::CACHE_CONTROL, "private, max-age=3600")
            .header("X-Content-Type-Options", "nosniff")
            .body(Body::from(b))
            .unwrap(),
        Err(e) => error_response(StatusCode::BAD_GATEWAY, e.to_string()),
    }
}

async fn handle_image(
    State(state): State<ProxyState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    if let Err(r) = verify_token(&state, &params) {
        return r;
    }
    let raw_url = match params.get("url") {
        Some(u) if !u.trim().is_empty() => u,
        _ => return error_response(StatusCode::BAD_REQUEST, "Missing image url".to_string()),
    };
    let target = decode_proxy_url_param(raw_url);
    let settings = state.db.get_settings().unwrap_or_default();

    let mut headers = HeaderMap::new();
    let referer = if target.contains("bgm.tv") {
        "https://bgm.tv/"
    } else {
        "https://movie.douban.com/"
    };
    headers.insert(header::REFERER, HeaderValue::from_static(referer));
    headers.insert(header::USER_AGENT, HeaderValue::from_static(BROWSER_UA));

    let mut candidates = vec![target.clone()];
    if target.contains("doubanio.com") {
        let cdn_url = DOUBAN_IMG_HOST_RE
            .replace(&target, "img.doubanio.cmliussss.com")
            .to_string();
        if cdn_url != target {
            candidates.push(cdn_url);
        }
    }

    let mut last_err = String::new();
    for cand in candidates {
        let (resp, _, _) = match state
            .http
            .fetch_smart(&cand, &settings, Some(headers.clone()), Duration::from_secs(8))
            .await
        {
            Ok(ok) => ok,
            Err(err) => {
                last_err = err;
                continue;
            }
        };
        if !resp.status().is_success() {
            last_err = format!("Image HTTP {}", resp.status().as_u16());
            continue;
        }
        let ctype = resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_lowercase();
        if !ctype.starts_with("image/") {
            last_err = "Upstream is not an image".to_string();
            continue;
        }
        let out_ctype = resp.headers().get(header::CONTENT_TYPE).cloned().unwrap();
        let cl = resp
            .headers()
            .get(header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<usize>().ok());
        // 豆瓣 img9 等节点偶尔返回 HTTP 200 的 <1.5KB 防盗链占位图，自动轮询到 CDN 镜像
        if let Some(len) = cl {
            if cand.contains("doubanio.com") && len < 1500 && !cand.contains("cmliussss.com") {
                last_err = format!("Placeholder image ({len} bytes)");
                continue;
            }
        }
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, out_ctype)
            .header(header::CACHE_CONTROL, "private, max-age=604800")
            .header("X-Content-Type-Options", "nosniff")
            .body(Body::from_stream(resp.bytes_stream()))
            .unwrap();
    }
    map_fetch_error(if last_err.is_empty() {
        "Image fetch failed".to_string()
    } else {
        last_err
    })
}

pub async fn start_local_proxy(
    http: Arc<HttpPool>,
    db: Arc<Database>,
    token: String,
) -> Result<String, String> {
    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .map_err(|e| format!("绑定本地中转端口失败: {e}"))?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    let base_url = format!("http://127.0.0.1:{}", addr.port());

    let state = ProxyState {
        token,
        base_url: base_url.clone(),
        http,
        db,
    };

    let allowed_origins = [
        HeaderValue::from_static("http://tauri.localhost"),
        HeaderValue::from_static("https://tauri.localhost"),
        HeaderValue::from_static("tauri://localhost"),
        HeaderValue::from_static("http://localhost:1420"),
        HeaderValue::from_static("http://127.0.0.1:1420"),
    ];
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(allowed_origins))
        .allow_methods([axum::http::Method::GET, axum::http::Method::OPTIONS])
        .allow_headers([header::RANGE, header::CONTENT_TYPE]);

    let app = Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/proxy/m3u8", get(handle_m3u8))
        .route("/proxy/segment", get(handle_segment))
        .route("/proxy/key", get(handle_key))
        .route("/proxy/image", get(handle_image))
        .layer(cors)
        .with_state(state);

    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    Ok(base_url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_m3u8_segments_keys_and_master_playlist() {
        let master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nsub/index.m3u8\n";
        let out = rewrite_m3u8_content(
            master,
            "https://cdn.example.com/hls/",
            "http://127.0.0.1:9999",
            "tok123",
            false,
        );
        assert!(out.contains("http://127.0.0.1:9999/proxy/m3u8?url=https%3A%2F%2Fcdn%2Eexample%2Ecom%2Fhls%2Fsub%2Findex%2Em3u8&t=tok123"));

        let media = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"enc.key\"\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:6.0,\n../segs/001.ts\n";
        let out2 = rewrite_m3u8_content(
            media,
            "https://cdn.example.com/hls/sub/",
            "http://127.0.0.1:9999",
            "tok123",
            false,
        );
        assert!(out2.contains("/proxy/key?url=https%3A%2F%2Fcdn%2Eexample%2Ecom%2Fhls%2Fsub%2Fenc%2Ekey&t=tok123"));
        assert!(out2.contains("/proxy/segment?url=https%3A%2F%2Fcdn%2Eexample%2Ecom%2Fhls%2Fsub%2Finit%2Emp4&t=tok123"));
        assert!(out2.contains("/proxy/segment?url=https%3A%2F%2Fcdn%2Eexample%2Ecom%2Fhls%2Fsegs%2F001%2Ets&t=tok123"));
    }

    #[test]
    fn constant_time_compare_works() {
        assert!(constant_time_eq("abc123", "abc123"));
        assert!(!constant_time_eq("abc123", "abc124"));
        assert!(!constant_time_eq("abc", "abcd"));
    }
}
