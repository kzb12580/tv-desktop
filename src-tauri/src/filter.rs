use once_cell::sync::Lazy;
use regex::Regex;

pub const YELLOW_WORDS: &[&str] = &[
    "伦理片",
    "福利",
    "里番动漫",
    "门事件",
    "萝莉少女",
    "制服诱惑",
    "国产传媒",
    "cosplay",
    "黑丝诱惑",
    "无码",
    "日本无码",
    "有码",
    "日本有码",
    "swag",
    "网红主播",
    "色情片",
    "同性片",
    "福利视频",
    "福利片",
    "写真热舞",
    "倫理片",
    "理论片",
    "韩国伦理",
    "港台三级",
    "伦理",
    "日本伦理",
    "国产自拍",
    "国产情色",
    "自拍偷拍",
    "偷拍自拍",
    "av明星",
    "ai换脸",
    "明星换脸",
    "中文字幕",
    "三级自慰",
    "三级片",
    "成人动漫",
    "童颜巨乳",
    "邻家人妻",
    "强奸乱伦",
    "激情乱伦",
    "sm重味",
    "sm调教",
    "91探花",
    "口交视频",
    "网曝门",
    "主播直播",
    "国产主播",
    "情色",
    "丝袜美腿",
    "巨乳美乳",
];

const ADULT_SOURCE_HINTS: &[&str] = &[
    "av-",
    "🔞",
    "成人",
    "福利",
    "麻豆",
    "番号",
    "伦理",
    "情色",
    "黄色",
    "黄黄",
    "老色",
    "色猫",
    "色南",
    "色嗨",
    "白嫖",
    "淫",
    "香奶",
    "奶香",
    "大奶",
    "大咪咪",
    "杏吧",
    "小鸡",
    "桃花",
    "黑料",
    "黄av",
    "豆豆",
    "滴滴",
    "辣椒",
    "玉兔",
    "鲨鱼",
    "souav",
    "gayapi",
    "xrbsp",
    "kxgav",
    "msnii",
    "gdlsp",
    "danaizi",
    "thzy",
    "heiliao",
    "semao",
    "hsck",
    "apilsbzy",
    "aosika",
    "jingpinx",
    "slapibf",
    "jkun",
    "apiyutu",
    "naixx",
    "shayuapi",
    "apilj",
    "douapi",
    "ddapi",
    "xingba",
    "lajiaozy",
    "11bat.com",
    "dadiapi.com",
    "ckzy",
    "155api",
    "91md",
];

// Rust `regex` crate does not support lookbehind; match boundaries explicitly
static ADULT_WORD_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)(?:^|[^a-z])(?:av|sex|sese|caoliu|91porn|nsfw|r18)(?:$|[^a-z])")
        .expect("valid adult word regex")
});

/// 大小写不敏感地判定分类名是否属于成人/敏感分类
pub fn is_yellow_type_name(type_name: &str) -> bool {
    let trimmed = type_name.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_lowercase();
    YELLOW_WORDS.iter().any(|word| lower.contains(word))
}

/// 判定视频源是否属于成人源（优先信任显式 is_adult 标记，兜底识别命名与域名特征）
pub fn is_adult_source(key: &str, name: &str, api: &str, detail: &str, is_adult_flag: bool) -> bool {
    if is_adult_flag {
        return true;
    }
    let combined = format!("{key} {name} {api} {detail}").to_lowercase();
    if ADULT_SOURCE_HINTS.iter().any(|hint| combined.contains(hint)) {
        return true;
    }
    ADULT_WORD_RE.is_match(&combined)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn yellow_type_name_case_insensitive() {
        assert!(is_yellow_type_name("Cosplay"));
        assert!(is_yellow_type_name("SWAG"));
        assert!(is_yellow_type_name("国产自拍"));
        assert!(is_yellow_type_name("91探花"));
        assert!(is_yellow_type_name("中文字幕"));
        assert!(is_yellow_type_name("伦理片"));
        assert!(!is_yellow_type_name("国产剧"));
        assert!(!is_yellow_type_name("剧情片"));
        assert!(!is_yellow_type_name("精品推荐"));
        assert!(!is_yellow_type_name(""));
    }

    #[test]
    fn adult_source_detection_safe() {
        assert!(is_adult_source("x", "普通名", "https://a.example", "", true));
        assert!(is_adult_source("s1", "AV-辣椒资源", "https://a.example", "", false));
        assert!(is_adult_source("s2", "🔞森林资源", "https://a.example", "", false));
        assert!(is_adult_source("s3", "TV-大地资源", "https://dadiapi.com/api.php", "", false));
        assert!(is_adult_source("s4", "普通", "https://155api.com/api.php/provide/vod", "", false));
        assert!(!is_adult_source("ikunzyapi_com_2", "🔵爱坤资源json", "https://ikunzyapi.com/vod", "", false));
        assert!(!is_adult_source("iqiyizyapi_com_2", "🎬-爱奇艺-", "https://iqiyizyapi.com/vod", "", false));
        assert!(!is_adult_source("available_site", "TV-金鹰资源", "https://jyzyapi.com/vod", "", false));
    }
}
