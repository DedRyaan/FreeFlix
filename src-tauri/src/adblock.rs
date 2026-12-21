use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime};

use adblock::engine::Engine;
use adblock::lists::{FilterSet, ParseOptions, RuleTypes};
use adblock::request::Request;
use reqwest::Client;
use url::Url;

const FILTER_REFRESH_AGE: Duration = Duration::from_secs(24 * 60 * 60);

const UBLOCK_LIST_SOURCES: &[(&str, &str)] = &[
    (
        "ublock-filters.txt",
        "https://ublockorigin.github.io/uAssets/filters/filters.min.txt",
    ),
    (
        "ublock-quick-fixes.txt",
        "https://ublockorigin.github.io/uAssets/filters/quick-fixes.min.txt",
    ),
    (
        "ublock-unbreak.txt",
        "https://ublockorigin.github.io/uAssets/filters/unbreak.min.txt",
    ),
    (
        "ublock-badware.txt",
        "https://ublockorigin.github.io/uAssets/filters/badware.min.txt",
    ),
    (
        "ublock-privacy.txt",
        "https://ublockorigin.github.io/uAssets/filters/privacy.min.txt",
    ),
    (
        "easylist.txt",
        "https://ublockorigin.github.io/uAssets/thirdparties/easylist.txt",
    ),
    (
        "easyprivacy.txt",
        "https://ublockorigin.github.io/uAssets/thirdparties/easyprivacy.txt",
    ),
    (
        "peter-lowe.txt",
        "https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=0&mimetype=plaintext",
    ),
    (
        "ublock-annoyances-others.txt",
        "https://ublockorigin.github.io/uAssets/filters/annoyances-others.min.txt",
    ),
    (
        "ublock-annoyances-widgets.txt",
        "https://ublockorigin.github.io/uAssets/filters/annoyances-widgets.min.txt",
    ),
];

const BLOCKED_DOMAINS: &[&str] = &[
    "doubleclick.net",
    "googlesyndication.com",
    "googleadservices.com",
    "google-analytics.com",
    "googletagmanager.com",
    "adnxs.com",
    "popads.net",
    "popcash.net",
    "propellerads.com",
    "exoclick.com",
    "juicyads.com",
    "trafficjunky.net",
    "histats.com",
    "mc.yandex.ru",
    "scorecardresearch.com",
    "taboola.com",
    "outbrain.com",
    "criteo.com",
    "pubmatic.com",
    "rubiconproject.com",
    "openx.net",
    "smartadserver.com",
    "advertising.com",
    "adsterra.com",
    "hilltopads.net",
    "monetag.com",
    "clickadu.com",
    "adskeeper.com",
    "mgid.com",
    "revcontent.com",
    "bidswitch.net",
    "casalemedia.com",
    "quantserve.com",
    "clarity.ms",
    "hotjar.com",
    "mixpanel.com",
    "segment.io",
    "amplitude.com",
    "sentry.io",
    "1xbet-official.wiki",
    "afders.org",
    "arwf.org",
    "antiadblocksystems.com",
    "horefund.com",
    "ailettefritts.com",
    "kgkjwsubad.com",
    "ijysugjcq.com",
    "coppedfirm.com",
    "acscdn.com",
    "onclkds.com",
    "tsyndicate.com",
    "realsrv.com",
    "popmyads.com",
    "trafficstars.com",
    "betterbanners.org",
    "admaven.com",
    "wpadmngr.com",
    "alwingulla.com",
    "thaudray.com",
    "glimtoro.com",
    "clckd.com",
    "bidgear.com",
    "adtrue.com",
    "a-ads.com",
    "ad-maven.com",
    "adxpansion.com",
    "bidvertiser.com",
    "clkmon.com",
    "directrev.com",
    "ero-advertising.com",
    "livejasmin.com",
    "plugrush.com",
    "popunder.net",
    "popunderjs.com",
    "puhtml.com",
    "reklamstore.com",
    "richpush.co",
    "richads.com",
    "shink.me",
    "shorte.st",
    "skimresources.com",
    "yllix.com",
    "zeroredirect1.com",
    "zeroredirect2.com",
    "cpmstar.com",
    "adcolony.com",
    "applovin.com",
    "chartboost.com",
    "unityads.unity3d.com",
    "vungle.com",
    "inmobi.com",
    "smaato.net",
    "pubfuture.com",
    "mgid.com",
    "vidazoo.com",
    "spotxchange.com",
    "springserve.com",
    "jwpltx.com",
    "imasdk.googleapis.com",
    "pagead2.googlesyndication.com",
    "inpagepush.com",
    "pushwhy.com",
    "pushame.com",
    "notix.io",
    "notifpush.com",
    "evadav.com",
    "galaksion.com",
    "onclicka.com",
    "kadam.net",
    "trafficforce.com",
    "twinrdengine.com",
    "adspyglass.com",
    "pushub.net",
    "megapu.sh",
    "mbidadserv.com",
    "adskeeper.co.uk",
    "magsrv.com",
    "tsyndicate.com",
    "realsrv.com",
    "pubfuture-ad.com",
    "dtscout.com",
    "propu.sh",
    "dolohen.com",
    "o333o.com",
    "f6838.com",
    "tzegilo.com",
    "itweepin.com",
    "highcpmgate.com",
    "highperformanceformat.com",
    "effectivegatecpm.com",
    "profitableratecpm.com",
    "profitabledisplaynetwork.com",
    "adcash.com",
    "exosrv.com",
    "surfe.be",
    "plump-plastic.com",
    "devtools-detector",
    "disable-devtool",
];

const BLOCKED_PATH_PATTERNS: &[&str] = &[
    "/pagead/",
    "/vast/",
    "/vpaid/",
    "/adserver/",
    "/adtag/",
    "/popunder",
    "/preroll-ad",
    "/midroll-ad",
    "/beacon?",
    "/pixel.gif",
    "/ads.html",
    "/ad_beacon",
    "/pop.js",
    "/popunder.js",
    "/antiadblock",
    "/fuckadblock",
    "/blockadblock",
    "/ads/vast",
    "/vast.xml",
    "/vmap.xml",
    "/inpage",
    "/social-bar",
    "/socialbar",
    "/push.js",
    "/ipp.",
    "/sw-check-permissions",
    "/service-worker.js",
    "/devtools-detector",
    "/disable-devtool",
];

// Built-in streaming/popup ABP rules always loaded even before remote uAssets finish fetching.
const BUILTIN_ABP_RULES: &str = r#"
@@||127.0.0.1^
@@||localhost^
@@||tauri.localhost^
@@||api.themoviedb.org^
@@||image.tmdb.org^
@@||api.theintrodb.org^
@@||api.introdb.app^
@@||cloudflare.com^
@@||challenges.cloudflare.com^
@@||primewire.mov/cdn-cgi/challenge-platform/$script,xhr,subdocument
@@||primewire.mov^$document,subdocument
@@||vidlink.pro^$document,subdocument
@@||vidcore.org^$document,subdocument
@@||vidsrc.sh^$document,subdocument
@@||vidsrc.cc^$document,subdocument
@@||vidfast.pro^$document,subdocument
||doubleclick.net^
||googlesyndication.com^
||googleadservices.com^
||google-analytics.com^
||googletagmanager.com^
||imasdk.googleapis.com^
||popads.net^
||popcash.net^
||propellerads.com^
||exoclick.com^
||juicyads.com^
||trafficjunky.net^
||adsterra.com^
||hilltopads.net^
||monetag.com^
||clickadu.com^
||acscdn.com^
||onclkds.com^
||tsyndicate.com^
||realsrv.com^
||admaven.com^
||ad-maven.com^
||wpadmngr.com^
||alwingulla.com^
||thaudray.com^
||glimtoro.com^
||clckd.com^
||arwf.org^
||afders.org^
||1xbet-official.wiki^
||antiadblocksystems.com^
||horefund.com^
||ailettefritts.com^
||kgkjwsubad.com^
||ijysugjcq.com^
||coppedfirm.com^
||spotxchange.com^
||springserve.com^
||vidazoo.com^
||jwpltx.com^
||propu.sh^
||highcpmgate.com^
||highperformanceformat.com^
||effectivegatecpm.com^
||profitableratecpm.com^
||profitabledisplaynetwork.com^
||adcash.com^
||exosrv.com^
||cloudflareinsights.com^
||disable-devtool^$third-party
/popunder*.js$script,third-party
/ads/vast$xmlhttprequest,fetch,third-party
/vast.xml$xmlhttprequest,fetch,third-party
/vpaid/$script,xmlhttprequest,third-party
"#;

const PLAYER_HOST_ALLOWLIST: &[&str] = &[
    "primewire.mov",
    "vidlink.pro",
    "vidcore.org",
    "vidsrc.sh",
    "vidsrc.cc",
    "vidfast.pro",
];

#[derive(Clone)]
pub struct AdblockEngine {
    inner: Arc<RwLock<Engine>>,
    filters_dir: Option<PathBuf>,
}

impl AdblockEngine {
    pub fn load_or_init(app_data_dir: &Path) -> Self {
        let filters_dir = app_data_dir.join("filters");
        let _ = std::fs::create_dir_all(&filters_dir);

        let engine = build_engine_from_dir(Some(&filters_dir));
        Self {
            inner: Arc::new(RwLock::new(engine)),
            filters_dir: Some(filters_dir),
        }
    }

    pub fn in_memory_default() -> Self {
        Self {
            inner: Arc::new(RwLock::new(build_engine_from_dir(None))),
            filters_dir: None,
        }
    }

    pub fn should_block(
        &self,
        url: &str,
        source_url: &str,
        sec_fetch_site: &str,
        request_type: &str,
        method: &str,
    ) -> bool {
        let mut parsed_host = String::new();
        if let Ok(parsed) = Url::parse(url) {
            match parsed.scheme() {
                "http" | "https" => {
                    if let Some(host) = parsed.host_str() {
                        let lower = host.to_ascii_lowercase();
                        parsed_host = lower.clone();
                        if lower == "127.0.0.1"
                            || lower == "localhost"
                            || lower == "tauri.localhost"
                            || lower == "cloudflare.com"
                            || lower.ends_with(".cloudflare.com")
                        {
                            return false;
                        }
                        if parsed.path().starts_with("/cdn-cgi/challenge-platform/")
                            || parsed.path().starts_with("/cdn-cgi/turnstile/")
                        {
                            return false;
                        }
                        if (request_type == "document" || request_type == "subdocument")
                            && PLAYER_HOST_ALLOWLIST
                                .iter()
                                .any(|allowed| lower == *allowed || lower.ends_with(&format!(".{allowed}")))
                        {
                            return false;
                        }
                    }
                }
                _ => return true,
            }
        } else {
            return true;
        }

        if is_blocked_url(url) {
            return true;
        }

        // Critical: WebView2 often omits Referer in WebResourceRequested.
        // Never fall back to `url` for cross-site subresources, otherwise uBlock/EasyList `$third-party` rules fail to match!
        let effective_source =
            if source_url.starts_with("http://") || source_url.starts_with("https://") {
                source_url
            } else if sec_fetch_site.eq_ignore_ascii_case("same-origin")
                || sec_fetch_site.eq_ignore_ascii_case("same-site")
                || parsed_host == "primewire.mov"
                || parsed_host.ends_with(".primewire.mov")
            {
                url
            } else {
                "https://primewire.mov/"
            };

        let Ok(req) = Request::new(url, effective_source, request_type, method) else {
            return false;
        };

        if let Ok(engine) = self.inner.read() {
            let res = engine.check_network_request(&req);
            return res.should_block();
        }

        false
    }

    pub fn spawn_background_refresh(&self, http: Client) {
        let Some(filters_dir) = self.filters_dir.clone() else {
            return;
        };
        let engine_handle = self.clone();

        tauri::async_runtime::spawn(async move {
            let mut any_updated = false;
            let mut tasks = Vec::with_capacity(UBLOCK_LIST_SOURCES.len());

            for &(filename, url) in UBLOCK_LIST_SOURCES {
                let path = filters_dir.join(filename);
                if !needs_refresh(&path) {
                    continue;
                }
                let client = http.clone();
                tasks.push(tauri::async_runtime::spawn(async move {
                    let resp = client
                        .get(url)
                        .timeout(Duration::from_secs(20))
                        .send()
                        .await
                        .ok()?;
                    if !resp.status().is_success() {
                        return None;
                    }
                    let text = resp.text().await.ok()?;
                    if text.len() < 128 {
                        return None;
                    }
                    std::fs::write(&path, &text).ok()?;
                    Some(filename)
                }));
            }

            for t in tasks {
                if matches!(t.await, Ok(Some(_))) {
                    any_updated = true;
                }
            }

            if any_updated {
                let dir_clone = filters_dir.clone();
                if let Ok(compiled) =
                    tauri::async_runtime::spawn_blocking(move || build_engine_from_dir(Some(&dir_clone)))
                        .await
                {
                    if let Ok(mut guard) = engine_handle.inner.write() {
                        *guard = compiled;
                        tracing::info!("uBlock / EasyList Rust filter engine updated and active");
                    }
                }
            }
        });
    }
}

fn needs_refresh(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return true;
    };
    if meta.len() < 128 {
        return true;
    }
    let Ok(modified) = meta.modified() else {
        return true;
    };
    SystemTime::now()
        .duration_since(modified)
        .map(|age| age > FILTER_REFRESH_AGE)
        .unwrap_or(true)
}

fn build_engine_from_dir(filters_dir: Option<&Path>) -> Engine {
    let mut filter_set = FilterSet::new(false);
    let parse_opts = ParseOptions {
        rule_types: RuleTypes::NetworkOnly,
        ..ParseOptions::default()
    };

    filter_set.add_filter_list(BUILTIN_ABP_RULES.to_string(), parse_opts);

    if let Some(dir) = filters_dir {
        let mut loaded_files = 0usize;
        for &(filename, _) in UBLOCK_LIST_SOURCES {
            let path = dir.join(filename);
            if let Ok(contents) = std::fs::read_to_string(&path) {
                filter_set.add_filter_list(contents, parse_opts);
                loaded_files += 1;
            }
        }
        if loaded_files > 0 {
            tracing::info!("Loaded {} cached uBlock/EasyList filter lists", loaded_files);
        }
    }

    Engine::new_with_filter_set(filter_set)
}

pub fn is_blocked_url(raw_url: &str) -> bool {
    let Ok(parsed) = Url::parse(raw_url) else {
        return true;
    };

    match parsed.scheme() {
        "http" | "https" => {}
        _ => return true,
    }

    if let Some(host) = parsed.host_str() {
        let lower_host = host.to_ascii_lowercase();
        for blocked in BLOCKED_DOMAINS {
            if lower_host == *blocked || lower_host.ends_with(&format!(".{blocked}")) {
                return true;
            }
        }
    } else {
        return true;
    }

    let path_and_query = format!(
        "{}{}",
        parsed.path().to_ascii_lowercase(),
        parsed
            .query()
            .map(|q| format!("?{}", q.to_ascii_lowercase()))
            .unwrap_or_default()
    );

    for pat in BLOCKED_PATH_PATTERNS {
        if path_and_query.contains(pat) {
            return true;
        }
    }

    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_known_ad_domains_and_subdomains() {
        assert!(is_blocked_url("https://ad.doubleclick.net/ddm/trackimp"));
        assert!(is_blocked_url("https://popads.net/pop.js"));
        assert!(is_blocked_url("https://cdn.example.com/vast/preroll.xml"));
        assert!(!is_blocked_url("https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8"));
    }

    #[test]
    fn blocks_non_http_schemes() {
        assert!(is_blocked_url("javascript:alert(1)"));
        assert!(is_blocked_url("file:///etc/passwd"));
    }

    #[test]
    fn adblock_engine_blocks_ads_and_allows_player_hosts() {
        let engine = AdblockEngine::in_memory_default();
        assert!(engine.should_block(
            "https://static.doubleclick.net/instream/ad_status.js",
            "https://primewire.mov/embed/tv?tmdb=1668",
            "cross-site",
            "script",
            "GET"
        ));
        assert!(engine.should_block(
            "https://cdn.example.net/js/popunder2.js",
            "",
            "cross-site",
            "script",
            "GET"
        ));
        assert!(!engine.should_block(
            "https://primewire.mov/embed/tv?tmdb=1668&season=1&episode=1",
            "http://127.0.0.1:1420/",
            "cross-site",
            "subdocument",
            "GET"
        ));
        assert!(!engine.should_block(
            "https://challenges.cloudflare.com/turnstile/v0/api.js",
            "https://primewire.mov/embed/tv?tmdb=1668",
            "cross-site",
            "script",
            "GET"
        ));
        assert!(!engine.should_block(
            "https://primewire.mov/cdn-cgi/challenge-platform/scripts/jsd/main.js",
            "https://primewire.mov/embed/tv?tmdb=1668",
            "same-origin",
            "script",
            "GET"
        ));
    }

    #[test]
    fn cached_ublock_lists_allow_primewire_and_turnstile_core_requests() {
        let Some(appdata) = std::env::var_os("APPDATA") else {
            return;
        };
        let app_dir = std::path::PathBuf::from(appdata).join("com.freeflix.desktop");
        if !app_dir.join("filters").exists() {
            return;
        }
        let engine = AdblockEngine::load_or_init(&app_dir);
        let probes = [
            ("https://primewire.mov/embed/tv?tmdb=1668&season=5&episode=17&a=1&autoplay=1", "http://127.0.0.1:1420/", "cross-site", "subdocument"),
            ("https://primewire.mov/js/primesrc-0619604d99663f29d2d283fb4ed5b3d8.js?vsn=d", "https://primewire.mov/embed/tv?tmdb=1668", "same-origin", "script"),
            ("https://primewire.mov/api/v1/s?type=tv&tmdb=1668&season=5&episode=17", "https://primewire.mov/embed/tv?tmdb=1668", "same-origin", "fetch"),
            ("https://primewire.mov/api/v1/l?key=xN7-P&token=abc", "https://primewire.mov/embed/tv?tmdb=1668", "same-origin", "fetch"),
            ("https://primewire.mov/spiderman?l=xN7-P", "https://primewire.mov/embed/tv?tmdb=1668", "same-origin", "fetch"),
            ("https://challenges.cloudflare.com/turnstile/v0/api.js", "https://primewire.mov/embed/tv?tmdb=1668", "cross-site", "script"),
            ("https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/test", "https://primewire.mov/", "cross-site", "subdocument"),
            ("https://voe.sx/e/test123", "https://primewire.mov/", "cross-site", "subdocument"),
            ("https://primevid.click/v/test123", "https://primewire.mov/", "cross-site", "subdocument"),
            ("https://streamcasthub.store/embed/test123", "https://primewire.mov/", "cross-site", "subdocument"),
        ];
        for (url, referer, sfs, rtype) in probes {
            assert!(
                !engine.should_block(url, referer, sfs, rtype, "GET"),
                "Unexpectedly blocked {rtype} -> {url}"
            );
        }
    }
}
