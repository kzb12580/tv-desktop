use crate::crawler::encode_q;
use crate::models::{BgmCalendarDay, DoubanItem, Settings};
use crate::net::HttpPool;
use once_cell::sync::Lazy;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, CONTENT_TYPE, ORIGIN, REFERER, USER_AGENT};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Duration;

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

static YEAR_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(\d{4})").expect("year regex"));
static BGM_YEAR_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(\d{4})年").expect("bgm year regex"));
static TOP250_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?s)<div class="item">.*?<a[^>]+href="https?://movie\.douban\.com/subject/(\d+)/".*?<img[^>]+alt="([^"]+)"[^>]*src="([^"]+)".*?<span class="rating_num"[^>]*>([^<]*)</span>.*?</div>"#)
        .expect("top250 regex")
});

fn parse_rexxar_items(data: &Value) -> Vec<DoubanItem> {
    let items = data
        .get("items")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    items
        .into_iter()
        .map(|it| {
            let id = it
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let title = it
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let poster = it
                .get("pic")
                .and_then(|p| p.get("normal").or_else(|| p.get("large")))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let rate = it
                .get("rating")
                .and_then(|r| r.get("value"))
                .and_then(|v| v.as_f64())
                .filter(|&v| v > 0.0)
                .map(|v| format!("{v:.1}"))
                .unwrap_or_default();
            let subtitle = it
                .get("card_subtitle")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let year = YEAR_RE
                .find(subtitle)
                .map(|m| m.as_str().to_string())
                .or_else(|| it.get("year").and_then(|v| v.as_str()).map(|s| s.to_string()))
                .unwrap_or_default();
            DoubanItem {
                id,
                title,
                poster,
                rate,
                year,
            }
        })
        .filter(|it| !it.title.is_empty())
        .collect()
}

fn parse_search_subjects(data: &Value) -> Vec<DoubanItem> {
    let subjects = data
        .get("subjects")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    subjects
        .into_iter()
        .map(|it| DoubanItem {
            id: it
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            title: it
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            poster: it
                .get("cover")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            rate: it
                .get("rate")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            year: String::new(),
        })
        .filter(|it| !it.title.is_empty())
        .collect()
}

async fn fetch_douban_subjects_fallback(
    http: &HttpPool,
    settings: &Settings,
    kind: &str,
    tag: &str,
    start: usize,
    limit: usize,
) -> Result<Vec<DoubanItem>, String> {
    let lim = limit.clamp(1, 50);
    let urls = [
        format!(
            "https://movie.douban.com/j/search_subjects?type={}&tag={}&sort=recommend&page_limit={lim}&page_start={start}",
            encode_q(kind),
            encode_q(tag)
        ),
        format!(
            "https://movie.douban.cmliussss.com/j/search_subjects?type={}&tag={}&sort=recommend&page_limit={lim}&page_start={start}",
            encode_q(kind),
            encode_q(tag)
        ),
    ];
    let mut last_err = String::new();
    for url in urls {
        match http
            .fetch_smart(&url, settings, Some(douban_headers()), Duration::from_secs(8))
            .await
        {
            Ok((resp, _, _)) if resp.status().is_success() => {
                if let Ok(data) = resp.json::<Value>().await {
                    let parsed = parse_search_subjects(&data);
                    if !parsed.is_empty() {
                        return Ok(parsed);
                    }
                }
            }
            Ok((resp, _, _)) => {
                last_err = format!("HTTP {}", resp.status().as_u16());
            }
            Err(e) => {
                last_err = e;
            }
        }
    }
    Err(if last_err.is_empty() {
        "豆瓣备用接口返回空数据".to_string()
    } else {
        last_err
    })
}

fn douban_headers() -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert(USER_AGENT, HeaderValue::from_static(UA));
    h.insert(REFERER, HeaderValue::from_static("https://movie.douban.com/"));
    h.insert(ORIGIN, HeaderValue::from_static("https://movie.douban.com"));
    h.insert(
        ACCEPT,
        HeaderValue::from_static("application/json, text/plain, */*"),
    );
    h
}

fn bgm_headers() -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert(USER_AGENT, HeaderValue::from_static(UA));
    h.insert(ACCEPT, HeaderValue::from_static("application/json"));
    h
}

pub async fn douban_hot(
    http: &HttpPool,
    settings: &Settings,
    kind: &str,
    category: &str,
    sub_type: &str,
    start: usize,
    limit: usize,
) -> Result<Vec<DoubanItem>, String> {
    let lim = limit.clamp(1, 50);
    // 电影接口官方要求 type=全部 才有数据（type=热门 会返回空数组）
    let eff_type = if kind == "movie" && (sub_type.is_empty() || sub_type == category) {
        "全部"
    } else {
        sub_type
    };
    let urls = [
        format!(
            "https://m.douban.com/rexxar/api/v2/subject/recent_hot/{}?start={start}&limit={lim}&category={}&type={}",
            encode_q(kind),
            encode_q(category),
            encode_q(eff_type)
        ),
        format!(
            "https://m.douban.cmliussss.com/rexxar/api/v2/subject/recent_hot/{}?start={start}&limit={lim}&category={}&type={}",
            encode_q(kind),
            encode_q(category),
            encode_q(eff_type)
        ),
    ];

    let mut last_err = String::new();
    for url in urls {
        match http
            .fetch_smart(&url, settings, Some(douban_headers()), Duration::from_secs(8))
            .await
        {
            Ok((resp, _, _)) if resp.status().is_success() => {
                if let Ok(data) = resp.json::<Value>().await {
                    let parsed = parse_rexxar_items(&data);
                    if !parsed.is_empty() {
                        return Ok(parsed);
                    }
                }
            }
            Ok((resp, _, _)) => {
                last_err = format!("HTTP {}", resp.status().as_u16());
            }
            Err(e) => {
                last_err = e;
            }
        }
    }

    // 自动轮询回退到 movie.douban.com/j/search_subjects（官方及 CDN 镜像）
    let fallback_tag = if kind == "tv" && (sub_type == "tv" || sub_type == "全部") {
        "热门"
    } else if kind == "tv" && sub_type == "show" {
        "综艺"
    } else if eff_type == "全部" {
        category
    } else {
        sub_type
    };
    fetch_douban_subjects_fallback(http, settings, kind, fallback_tag, start, lim)
        .await
        .map_err(|fb_err| {
            if last_err.is_empty() {
                format!("获取豆瓣数据失败: {fb_err}")
            } else {
                format!("获取豆瓣数据失败: {last_err} / {fb_err}")
            }
        })
}

pub async fn douban_recommend(
    http: &HttpPool,
    settings: &Settings,
    kind: &str,
    category: &str,
    region: &str,
    year: &str,
    sort: &str,
    start: usize,
    limit: usize,
) -> Result<Vec<DoubanItem>, String> {
    let mut selected = serde_json::Map::new();
    selected.insert(
        "类型".to_string(),
        Value::String(if category == "all" { "" } else { category }.to_string()),
    );
    if !region.is_empty() && region != "all" {
        selected.insert("地区".to_string(), Value::String(region.to_string()));
    }
    let mut tags = Vec::new();
    for t in [category, region, year] {
        if !t.is_empty() && t != "all" {
            tags.push(t);
        }
    }
    let selected_json = serde_json::to_string(&Value::Object(selected)).unwrap_or_default();
    let lim = limit.clamp(1, 50);
    let sort_suffix = if !sort.is_empty() && sort != "T" {
        format!("&sort={}", encode_q(sort))
    } else {
        String::new()
    };
    let urls = [
        format!(
            "https://m.douban.com/rexxar/api/v2/{}/recommend?refresh=0&start={start}&count={lim}&selected_categories={}&uncollect=false&score_range=0,10&tags={}{sort_suffix}",
            encode_q(kind),
            encode_q(&selected_json),
            encode_q(&tags.join(","))
        ),
        format!(
            "https://m.douban.cmliussss.com/rexxar/api/v2/{}/recommend?refresh=0&start={start}&count={lim}&selected_categories={}&uncollect=false&score_range=0,10&tags={}{sort_suffix}",
            encode_q(kind),
            encode_q(&selected_json),
            encode_q(&tags.join(","))
        ),
    ];
    let mut last_err = String::new();
    for url in urls {
        match http
            .fetch_smart(&url, settings, Some(douban_headers()), Duration::from_secs(8))
            .await
        {
            Ok((resp, _, _)) if resp.status().is_success() => {
                if let Ok(data) = resp.json::<Value>().await {
                    let parsed: Vec<DoubanItem> = parse_rexxar_items(&data);
                    if !parsed.is_empty() {
                        return Ok(parsed);
                    }
                }
            }
            Ok((resp, _, _)) => {
                last_err = format!("HTTP {}", resp.status().as_u16());
            }
            Err(e) => {
                last_err = e;
            }
        }
    }

    let fb_tag = if !category.is_empty() && category != "all" {
        category
    } else if !region.is_empty() && region != "all" {
        region
    } else {
        "热门"
    };
    fetch_douban_subjects_fallback(http, settings, kind, fb_tag, start, lim)
        .await
        .map_err(|fb_err| format!("豆瓣推荐失败: {last_err} / {fb_err}"))
}

pub async fn douban_top250(
    http: &HttpPool,
    settings: &Settings,
    start: usize,
) -> Result<Vec<DoubanItem>, String> {
    let url = format!("https://movie.douban.com/top250?start={start}&filter=");
    let (resp, _, _) = http
        .fetch_smart(&url, settings, Some(douban_headers()), Duration::from_secs(12))
        .await?;
    if !resp.status().is_success() {
        return Err(format!("豆瓣 Top250 返回 HTTP {}", resp.status().as_u16()));
    }
    let html = resp.text().await.map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for cap in TOP250_RE.captures_iter(&html) {
        out.push(DoubanItem {
            id: cap[1].to_string(),
            title: cap[2].to_string(),
            poster: cap[3].replacen("http:", "https:", 1),
            rate: cap[4].to_string(),
            year: String::new(),
        });
    }
    Ok(out)
}

pub async fn bangumi_calendar(
    http: &HttpPool,
    settings: &Settings,
) -> Result<Vec<BgmCalendarDay>, String> {
    let (resp, _, _) = http
        .fetch_smart(
            "https://api.bgm.tv/calendar",
            settings,
            Some(bgm_headers()),
            Duration::from_secs(12),
        )
        .await?;
    if !resp.status().is_success() {
        return Err(format!("Bangumi 日历返回 HTTP {}", resp.status().as_u16()));
    }
    let raw: Vec<Value> = resp.json().await.map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for day in raw {
        let weekday = day
            .get("weekday")
            .and_then(|w| w.get("id"))
            .and_then(|v| v.as_u64())
            .unwrap_or(1) as u8;
        let name = day
            .get("weekday")
            .and_then(|w| w.get("cn"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let items = day
            .get("items")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|it| {
                        let imgs = it.get("images")?;
                        let poster = imgs
                            .get("large")
                            .or_else(|| imgs.get("common"))
                            .or_else(|| imgs.get("medium"))
                            .and_then(|v| v.as_str())?
                            .replacen("http://", "https://", 1);
                        let title = it
                            .get("name_cn")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                            .or_else(|| it.get("name").and_then(|v| v.as_str()))
                            .unwrap_or("")
                            .to_string();
                        if title.is_empty() {
                            return None;
                        }
                        let rate = it
                            .get("rating")
                            .and_then(|r| r.get("score"))
                            .and_then(|v| v.as_f64())
                            .filter(|&v| v > 0.0)
                            .map(|v| format!("{v:.1}"))
                            .unwrap_or_default();
                        let year = it
                            .get("air_date")
                            .and_then(|v| v.as_str())
                            .and_then(|s| s.split('-').next())
                            .unwrap_or("")
                            .to_string();
                        Some(DoubanItem {
                            id: it.get("id").and_then(|v| v.as_i64()).unwrap_or(0).to_string(),
                            title,
                            poster,
                            rate,
                            year,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.push(BgmCalendarDay {
            weekday,
            name,
            items,
        });
    }
    Ok(out)
}

pub async fn bangumi_trending(
    http: &HttpPool,
    settings: &Settings,
    start: usize,
    limit: usize,
) -> Result<Vec<DoubanItem>, String> {
    let url = format!(
        "https://next.bgm.tv/p1/trending/subjects?type=2&limit={}&offset={}",
        limit.clamp(1, 50),
        start
    );
    let (resp, _, _) = http
        .fetch_smart(&url, settings, Some(bgm_headers()), Duration::from_secs(12))
        .await?;
    if !resp.status().is_success() {
        return Err(format!("Bangumi 热门返回 HTTP {}", resp.status().as_u16()));
    }
    let data: Value = resp.json().await.map_err(|e| e.to_string())?;
    let list = data
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    Ok(list
        .into_iter()
        .filter_map(|entry| {
            let s = entry.get("subject")?;
            let imgs = s.get("images")?;
            let poster = imgs
                .get("large")
                .or_else(|| imgs.get("common"))
                .or_else(|| imgs.get("medium"))
                .and_then(|v| v.as_str())?
                .replacen("http://", "https://", 1);
            let title = s
                .get("nameCN")
                .and_then(|v| v.as_str())
                .filter(|x| !x.is_empty())
                .or_else(|| s.get("name").and_then(|v| v.as_str()))
                .unwrap_or("")
                .to_string();
            let rate = s
                .get("rating")
                .and_then(|r| r.get("score"))
                .and_then(|v| v.as_f64())
                .filter(|&v| v > 0.0)
                .map(|v| format!("{v:.1}"))
                .unwrap_or_default();
            let info = s.get("info").and_then(|v| v.as_str()).unwrap_or("");
            let year = BGM_YEAR_RE
                .captures(info)
                .and_then(|c| c.get(1))
                .map(|m| m.as_str().to_string())
                .unwrap_or_default();
            Some(DoubanItem {
                id: s.get("id").and_then(|v| v.as_i64()).unwrap_or(0).to_string(),
                title,
                poster,
                rate,
                year,
            })
        })
        .collect())
}

pub async fn bangumi_season(
    http: &HttpPool,
    settings: &Settings,
    year: &str,
    season: &str,
    sort: &str,
    start: usize,
    limit: usize,
) -> Result<Vec<DoubanItem>, String> {
    let mut filter = HashMap::new();
    filter.insert("type", json!([2]));
    filter.insert("tag", json!(["日本"]));
    filter.insert("nsfw", json!(false));
    filter.insert(
        "rank",
        if sort == "rank" {
            json!([">0", "<=99999"])
        } else {
            json!([">=0", "<=99999"])
        },
    );
    if let Ok(y) = year.parse::<i32>() {
        if (1980..=2100).contains(&y) {
            let range = match season {
                "winter" => json!([format!(">={y}-01-01"), format!("<{y}-04-01")]),
                "spring" => json!([format!(">={y}-04-01"), format!("<{y}-07-01")]),
                "summer" => json!([format!(">={y}-07-01"), format!("<{y}-10-01")]),
                "autumn" => json!([format!(">={y}-10-01"), format!("<{}-01-01", y + 1)]),
                _ => json!([format!(">={y}-01-01"), format!("<{}-01-01", y + 1)]),
            };
            filter.insert("air_date", range);
        }
    }
    let payload = json!({
        "keyword": "",
        "sort": if sort == "rank" { "rank" } else { "heat" },
        "filter": filter,
    });
    let url = format!(
        "https://api.bgm.tv/v0/search/subjects?limit={}&offset={}",
        limit.clamp(1, 50),
        start
    );
    let mut headers = bgm_headers();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));

    // Bangumi 在国内直连常超时：auto 模式下若检测到代理则优先走代理
    let detected = crate::net::detect_proxy(settings).await;
    let proxy_url_opt = if settings.proxy_mode == "custom" && !settings.proxy_url.trim().is_empty() {
        Some(settings.proxy_url.clone())
    } else if settings.proxy_mode == "auto" && detected.detected {
        Some(detected.url.clone())
    } else {
        None
    };

    let send_once = |c: reqwest::Client, tmo: Duration| {
        let h = headers.clone();
        let body = payload.clone();
        let u = url.clone();
        async move {
            c.post(&u)
                .headers(h)
                .timeout(tmo)
                .json(&body)
                .send()
                .await
        }
    };

    let resp = if let Some(ref pu) = proxy_url_opt {
        let pc = http.for_proxy(pu)?;
        match send_once(pc, Duration::from_secs(10)).await {
            Ok(r) if r.status().is_success() => r,
            _ if settings.proxy_mode == "auto" => send_once(http.direct(), Duration::from_secs(5))
                .await
                .map_err(|e| e.to_string())?,
            Ok(r) => return Err(format!("Bangumi 返回 HTTP {}", r.status().as_u16())),
            Err(e) => return Err(e.to_string()),
        }
    } else {
        send_once(http.direct(), Duration::from_secs(8))
            .await
            .map_err(|e| e.to_string())?
    };
    if !resp.status().is_success() {
        return Err(format!("Bangumi 返回 HTTP {}", resp.status().as_u16()));
    }

    let data: Value = resp.json().await.map_err(|e| e.to_string())?;
    let list = data
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    Ok(list
        .into_iter()
        .filter_map(|s| {
            let imgs = s.get("images")?;
            let poster = imgs
                .get("large")
                .or_else(|| imgs.get("common"))
                .or_else(|| imgs.get("medium"))
                .and_then(|v| v.as_str())?
                .replacen("http://", "https://", 1);
            let title = s
                .get("name_cn")
                .and_then(|v| v.as_str())
                .filter(|x| !x.is_empty())
                .or_else(|| s.get("name").and_then(|v| v.as_str()))
                .unwrap_or("")
                .to_string();
            let rate = s
                .get("rating")
                .and_then(|r| r.get("score"))
                .and_then(|v| v.as_f64())
                .filter(|&v| v > 0.0)
                .map(|v| format!("{v:.1}"))
                .unwrap_or_default();
            let year = s
                .get("date")
                .and_then(|v| v.as_str())
                .and_then(|d| d.split('-').next())
                .unwrap_or("")
                .to_string();
            Some(DoubanItem {
                id: s.get("id").and_then(|v| v.as_i64()).unwrap_or(0).to_string(),
                title,
                poster,
                rate,
                year,
            })
        })
        .collect())
}
