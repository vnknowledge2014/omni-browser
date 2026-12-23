// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/webui/omni_shell/omni_adblock_manager.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <deque>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "base/barrier_callback.h"
#include "base/base64.h"
#include "base/files/file_path.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/no_destructor.h"
#include "base/scoped_observation.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_split.h"
#include "base/strings/string_util.h"
#include "base/synchronization/lock.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/thread_pool.h"
#include "base/time/time.h"
#include "brave/browser/brave_browser_process.h"
#include "brave/browser/ui/omni_shell/omni_shell_host.h"
#include "brave/browser/ui/webui/omni_shell/omni_tab_helper.h"
#include "components/gcm_driver/gcm_buildflags.h"
#if !BUILDFLAG(USE_GCM_FROM_PLATFORM)
#include "brave/browser/gcm_driver/brave_gcm_channel_status.h"
#endif
#include "brave/components/brave_shields/content/browser/ad_block_custom_filters_provider.h"
#include "brave/components/brave_shields/content/browser/ad_block_service.h"
#include "brave/components/brave_shields/content/browser/ad_block_subscription_download_manager.h"
#include "brave/components/brave_shields/content/browser/ad_block_subscription_service_manager.h"
#include "brave/components/brave_shields/core/browser/ad_block_component_service_manager.h"
#include "brave/components/brave_shields/core/browser/brave_shields_utils.h"
#include "brave/components/brave_shields/core/common/pref_names.h"
#include "chrome/browser/browser_process.h"
#include "chrome/browser/content_settings/host_content_settings_map_factory.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/common/pref_names.h"
#include "components/content_settings/core/browser/cookie_settings.h"
#include "components/content_settings/core/browser/host_content_settings_map.h"
#include "components/content_settings/core/common/content_settings.h"
#include "components/content_settings/core/common/content_settings_types.h"
#include "components/content_settings/core/common/pref_names.h"
#include "components/prefs/pref_service.h"
#include "net/traffic_annotation/network_traffic_annotation.h"
#include "services/network/public/cpp/resource_request.h"
#include "services/network/public/cpp/shared_url_loader_factory.h"
#include "services/network/public/cpp/simple_url_loader.h"
#include "services/network/public/mojom/fetch_api.mojom.h"
#include "services/network/public/mojom/url_response_head.mojom.h"
#include "ui/base/l10n/time_format.h"
#include "url/gurl.h"

namespace omni_shell {

namespace {

std::atomic<bool> g_omni_adblock_shutting_down{false};

constexpr int kAdGuardProvisionedVersion = 1;
constexpr size_t kMaxFilteringLogEntries = 250;

constexpr char kSeedBeginMarker[] =
    "! --- BEGIN OMNI ADGUARD YOUTUBE SEED v1 ---";
constexpr char kSeedEndMarker[] =
    "! --- END OMNI ADGUARD YOUTUBE SEED v1 ---";

constexpr char kStealthBeginMarker[] =
    "! --- BEGIN OMNI ADGUARD STEALTH v1 ---";
constexpr char kStealthEndMarker[] =
    "! --- END OMNI ADGUARD STEALTH v1 ---";

constexpr char kAllowlistBeginMarker[] =
    "! --- BEGIN OMNI ADGUARD ALLOWLIST v1 ---";
constexpr char kAllowlistEndMarker[] =
    "! --- END OMNI ADGUARD ALLOWLIST v1 ---";

constexpr char kRawUserB64Prefix[] = "! --- OMNI_RAW_USER_B64:";
constexpr char kStealthMetaB64Prefix[] = "! --- OMNI_STEALTH_JSON_B64:";
constexpr char kCoopMetaB64Prefix[] = "! --- OMNI_COOP_JSON_B64:";
constexpr char kGeneralMetaB64Prefix[] = "! --- OMNI_GENERAL_JSON_B64:";
constexpr char kAllowlistMetaB64Prefix[] = "! --- OMNI_ALLOWLIST_JSON_B64:";
constexpr char kCustomTitlesMetaB64Prefix[] = "! --- OMNI_CUSTOM_TITLES_B64:";
constexpr char kCustomCategoriesMetaB64Prefix[] =
    "! --- OMNI_CUSTOM_CATEGORIES_B64:";
constexpr char kMetaSuffix[] = " ---";

struct AdGuardCatalogItem {
  const char* id;
  int filter_id;
  const char* name;
  const char* category;
  const char* description;
  const char* url;
  const char* homepage;
  bool default_enabled;
  const char* languages = "";
};

// 6 default-enabled lists (cold-boot invariant) + 15 optional lists across
// all 7 categories (Ads, Privacy, Social, Annoyances, Security, Regional, YouTube).
constexpr std::array<AdGuardCatalogItem, 21> kAdGuardCatalog = {{
    {"adguard-base", 2, "AdGuard Base Filter", "Ads",
     "Core display, banner, pop-up & video ad blocking (AdGuard)",
     "https://filters.adtidy.org/extension/ublock/filters/2.txt",
     "https://adguard.com/en/adguard-filters/overview.html", true},
    {"adguard-tracking", 3, "AdGuard Tracking Protection", "Privacy",
     "Blocks analytics scripts, tracking pixels & telemetry beacons",
     "https://filters.adtidy.org/extension/ublock/filters/3.txt",
     "https://adguard.com/en/adguard-filters/overview.html", true},
    {"adguard-url-tracking", 17, "AdGuard URL Tracking", "Privacy",
     "Strips utm_*, fbclid, gclid & click-tracking query parameters",
     "https://filters.adtidy.org/extension/ublock/filters/17.txt",
     "https://adguard.com/en/adguard-filters/overview.html", true},
    {"adguard-annoyances", 14, "AdGuard Annoyances", "Annoyances",
     "Removes cookie consent banners, floating widgets & social prompts",
     "https://filters.adtidy.org/extension/ublock/filters/14.txt",
     "https://adguard.com/en/adguard-filters/overview.html", true},
    {"adguard-vietnamese", 214, "AdGuard Vietnamese (ABPVN)", "Regional",
     "Vietnamese adblocking rules for local web & video sites (ABPVN)",
     "https://filters.adtidy.org/extension/ublock/filters/214.txt",
     "https://abpvn.com/", true, "vi,vietnamese,tieng viet,viet nam,abpvn"},
    {"ubo-quick-fixes", 0, "YouTube & Anti-Adblock Quick Fixes", "YouTube",
     "Rapid-response YouTube player & anti-adblock bypass rules",
     "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/"
     "quick-fixes.txt",
     "https://github.com/uBlockOrigin/uAssets", true},
    {"adguard-mobile", 11, "AdGuard Mobile Ads", "Ads",
     "Blocks mobile web ads, interstitials & responsive ad units",
     "https://filters.adtidy.org/extension/ublock/filters/11.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false},
    {"adguard-search-ads", 10, "AdGuard Search Ads & Self-Promotion", "Ads",
     "Filter useful search ads and website self-promotion notices",
     "https://filters.adtidy.org/extension/ublock/filters/10.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false},
    {"adguard-social", 4, "AdGuard Social Media", "Social",
     "Blocks social share buttons, Like widgets & embedded social trackers",
     "https://filters.adtidy.org/extension/ublock/filters/4.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false},
    {"adguard-cookie-notices", 18, "AdGuard Cookie Notices", "Annoyances",
     "Hides GDPR/CCPA cookie consent banners and privacy notices",
     "https://filters.adtidy.org/extension/ublock/filters/18.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false},
    {"adguard-popups", 19, "AdGuard Popups", "Annoyances",
     "Blocks promotional overlays, newsletter modals & floating popups",
     "https://filters.adtidy.org/extension/ublock/filters/19.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false},
    {"adguard-mobile-banners", 20, "AdGuard Mobile App Banners", "Annoyances",
     "Hides 'Open in app' smart banners and mobile app install prompts",
     "https://filters.adtidy.org/extension/ublock/filters/20.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false},
    {"adguard-other-annoyances", 21, "AdGuard Other Annoyances", "Annoyances",
     "Removes chat bubbles, survey prompts & non-ad page clutter",
     "https://filters.adtidy.org/extension/ublock/filters/21.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false},
    {"adguard-widgets", 22, "AdGuard Widgets", "Annoyances",
     "Blocks third-party page widgets, feedback tabs & online assistants",
     "https://filters.adtidy.org/extension/ublock/filters/22.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false},
    {"adguard-malicious", 208, "Online Malicious URL Blocklist", "Security",
     "Blocks known malware, ransomware & malicious script domains",
     "https://filters.adtidy.org/extension/ublock/filters/208.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false},
    {"adguard-phishing", 255, "Phishing URL Blocklist", "Security",
     "Blocks credential-harvesting and phishing websites",
     "https://filters.adtidy.org/extension/ublock/filters/255.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false},
    {"adguard-nocoin", 242, "NoCoin Filter List", "Security",
     "Prevents browser-based cryptocurrency mining scripts",
     "https://filters.adtidy.org/extension/ublock/filters/242.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false},
    {"adguard-german", 6, "AdGuard German", "Regional",
     "Regional adblocking rules for German websites",
     "https://filters.adtidy.org/extension/ublock/filters/6.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false,
     "de,german,deutsch,germany"},
    {"adguard-japanese", 7, "AdGuard Japanese", "Regional",
     "Regional adblocking rules for Japanese websites",
     "https://filters.adtidy.org/extension/ublock/filters/7.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false,
     "ja,japanese,nihongo,japan"},
    {"adguard-spanish", 9, "AdGuard Spanish/Portuguese", "Regional",
     "Regional adblocking rules for Spanish & Portuguese websites",
     "https://filters.adtidy.org/extension/ublock/filters/9.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false,
     "es,pt,spanish,portuguese,espanol,portugues,spain,brazil,latam"},
    {"adguard-french", 16, "AdGuard French", "Regional",
     "Regional adblocking rules for French websites",
     "https://filters.adtidy.org/extension/ublock/filters/16.txt",
     "https://adguard.com/en/adguard-filters/overview.html", false,
     "fr,french,francais,france"},
}};

// 50 additional official AdGuard Group 7 (Language-specific / Regional)
// filter lists so users have full parity with the AdGuard extension picker.
constexpr std::array<AdGuardCatalogItem, 50> kAdGuardRegionalExtraCatalog = {{
    {"adguard-russian", 1, "AdGuard Russian", "Regional",
     "Blocks ads on websites in Russian language",
     "https://filters.adtidy.org/extension/ublock/filters/1.txt",
     "https://adguard.com/kb/general/ad-filtering/adguard-filters/", false,
     "ru,russian,russia"},
    {"adguard-dutch", 8, "AdGuard Dutch", "Regional",
     "EasyList Dutch + AdGuard Dutch regional filter",
     "https://filters.adtidy.org/extension/ublock/filters/8.txt",
     "https://adguard.com/kb/general/ad-filtering/adguard-filters/", false,
     "nl,dutch,nederlands,netherlands,belgium"},
    {"adguard-turkish", 13, "AdGuard Turkish", "Regional",
     "Removes ads on websites in Turkish language",
     "https://filters.adtidy.org/extension/ublock/filters/13.txt",
     "https://adguard.com/kb/general/ad-filtering/adguard-filters/", false,
     "tr,turkish,turkce,turkey,turkiye"},
    {"adguard-ukrainian", 23, "AdGuard Ukrainian", "Regional",
     "Enables ad blocking on websites in Ukrainian language",
     "https://filters.adtidy.org/extension/ublock/filters/23.txt",
     "https://adguard.com/kb/general/ad-filtering/adguard-filters/", false,
     "uk,ua,ukrainian,ukraine"},
    {"adguard-italian", 26, "AdGuard Italian", "Regional",
     "EasyList Italy + AdGuard Italian regional filter",
     "https://filters.adtidy.org/extension/ublock/filters/26.txt",
     "https://adguard.com/kb/general/ad-filtering/adguard-filters/", false,
     "it,italian,italiano,italy"},
    {"adguard-polish", 27, "AdGuard Polish", "Regional",
     "Official Polish filters + AdGuard Polish regional rules",
     "https://filters.adtidy.org/extension/ublock/filters/27.txt",
     "https://adguard.com/kb/general/ad-filtering/adguard-filters/", false,
     "pl,polish,polski,poland"},
    {"abpindo", 102, "ABPindo (Indonesian & Malay)", "Regional",
     "Regional filter list for websites in Indonesian and Malay",
     "https://filters.adtidy.org/extension/ublock/filters/102.txt",
     "https://github.com/ABPindo/indonesianadblockrules", false,
     "id,ms,indonesian,malay,indonesia,malaysia"},
    {"bulgarian-list", 103, "Bulgarian Adblock List", "Regional",
     "Regional filter list for websites in Bulgarian",
     "https://filters.adtidy.org/extension/ublock/filters/103.txt",
     "https://github.com/RealEnder/adblockbg/", false,
     "bg,bulgarian,bulgaria"},
    {"easylist-china", 104, "EasyList China", "Regional",
     "Regional filter list for websites in Simplified Chinese",
     "https://filters.adtidy.org/extension/ublock/filters/104.txt",
     "https://github.com/easylist/easylistchina", false,
     "zh,cn,chinese,china"},
    {"easylist-czech-slovak", 105, "EasyList Czech & Slovak", "Regional",
     "Regional filter list for websites in Czech and Slovak",
     "https://filters.adtidy.org/extension/ublock/filters/105.txt",
     "https://github.com/tomasko126/easylistczechandslovak", false,
     "cs,sk,czech,slovak,czechia,slovakia"},
    {"easylist-dutch", 106, "EasyList Dutch", "Regional",
     "Regional EasyList supplement for Dutch websites",
     "https://filters.adtidy.org/extension/ublock/filters/106.txt",
     "https://github.com/easylist/easylistdutch/", false, "nl,dutch"},
    {"easylist-germany", 107, "EasyList Germany", "Regional",
     "Regional EasyList supplement for German websites",
     "https://filters.adtidy.org/extension/ublock/filters/107.txt",
     "https://github.com/easylist/easylistgermany/", false, "de,german"},
    {"easylist-hebrew", 108, "EasyList Hebrew", "Regional",
     "Regional filter list for websites in Hebrew",
     "https://filters.adtidy.org/extension/ublock/filters/108.txt",
     "https://github.com/easylist/EasyListHebrew", false,
     "he,iw,hebrew,israel"},
    {"easylist-italy", 109, "EasyList Italy", "Regional",
     "Regional EasyList supplement for Italian websites",
     "https://filters.adtidy.org/extension/ublock/filters/109.txt",
     "https://github.com/easylist/easylistitaly/", false, "it,italian"},
    {"easylist-lithuania", 110, "EasyList Lithuania", "Regional",
     "Regional filter list for websites in Lithuanian",
     "https://filters.adtidy.org/extension/ublock/filters/110.txt",
     "https://github.com/EasyList-Lithuania/easylist_lithuania", false,
     "lt,lithuanian,lithuania"},
    {"latvian-list", 111, "Latvian List", "Regional",
     "Regional filter list for websites in Latvian",
     "https://filters.adtidy.org/extension/ublock/filters/111.txt",
     "https://github.com/Latvian-List/adblock-latvian", false,
     "lv,latvian,latvia"},
    {"liste-ar", 112, "Liste AR (Arabic)", "Regional",
     "Regional filter list for websites in Arabic",
     "https://filters.adtidy.org/extension/ublock/filters/112.txt",
     "https://github.com/easylist/listear", false, "ar,arabic"},
    {"liste-fr", 113, "Liste FR", "Regional",
     "Regional EasyList supplement for French websites",
     "https://filters.adtidy.org/extension/ublock/filters/113.txt",
     "https://github.com/easylist/listefr", false, "fr,french"},
    {"rolist", 114, "ROList (Romanian)", "Regional",
     "Regional filter list for websites in Romanian",
     "https://filters.adtidy.org/extension/ublock/filters/114.txt",
     "https://www.zoso.ro/rolist", false, "ro,romanian,romania"},
    {"icelandic-abp", 119, "Icelandic ABP List", "Regional",
     "Regional filter list for websites in Icelandic",
     "https://filters.adtidy.org/extension/ublock/filters/119.txt",
     "https://github.com/brave/adblock-lists/", false,
     "is,icelandic,iceland"},
    {"adblockid", 120, "AdBlockID (Indonesian)", "Regional",
     "Additional regional filter for websites in Indonesian and Malay",
     "https://filters.adtidy.org/extension/ublock/filters/120.txt",
     "https://github.com/realodix/AdBlockID", false,
     "id,ms,indonesian,malay,indonesia"},
    {"greek-adblock", 121, "Greek AdBlock Filter", "Regional",
     "Regional filter list for websites in Greek",
     "https://filters.adtidy.org/extension/ublock/filters/121.txt",
     "https://github.com/kargig/greek-adblockplus-filter", false,
     "el,gr,greek,greece"},
    {"easylist-portuguese", 124, "EasyList Portuguese", "Regional",
     "Regional filter list for Spanish and Portuguese websites",
     "https://filters.adtidy.org/extension/ublock/filters/124.txt",
     "https://github.com/easylist/easylistportuguese", false,
     "pt,portuguese,portugal,brazil"},
    {"easylist-thailand", 202, "EasyList Thailand", "Regional",
     "Blocks ads on Thai websites",
     "https://filters.adtidy.org/extension/ublock/filters/202.txt",
     "https://github.com/easylist-thailand/", false, "th,thai,thailand"},
    {"hungarian-filter", 203, "Hungarian Filter (Hufilter)", "Regional",
     "Blocks ads and trackers on Hungarian websites",
     "https://filters.adtidy.org/extension/ublock/filters/203.txt",
     "https://hufilter.hu/", false, "hu,hungarian,hungary"},
    {"xfiles-italian", 206, "Xfiles (Italian)", "Regional",
     "Italian regional adblock filter list",
     "https://filters.adtidy.org/extension/ublock/filters/206.txt",
     "https://xfiles.noads.it/", false, "it,italian,italy"},
    {"ru-adlist-counters", 212, "RU AdList: Counters", "Regional",
     "RU AdList supplement for Russian analytics and counters",
     "https://filters.adtidy.org/extension/ublock/filters/212.txt",
     "https://forums.lanik.us/viewforum.php?f=102", false, "ru,russian"},
    {"polish-official", 216, "Official Polish Filters", "Regional",
     "Community Polish filter list for AdBlock & AdGuard",
     "https://filters.adtidy.org/extension/ublock/filters/216.txt",
     "https://github.com/MajkiIT/polish-ads-filter", false, "pl,polish"},
    {"polish-gdpr-cookies", 217, "Polish GDPR-Cookies Filters", "Regional",
     "Polish filter list for cookie notices blocking",
     "https://filters.adtidy.org/extension/ublock/filters/217.txt",
     "https://github.com/MajkiIT/polish-ads-filter", false, "pl,polish"},
    {"estonian-list", 218, "Estonian List", "Regional",
     "Regional adblocking filter for Estonian websites",
     "https://filters.adtidy.org/extension/ublock/filters/218.txt",
     "https://github.com/sander85/uBO-et", false, "et,estonian,estonia"},
    {"cjx-annoyances", 220, "CJX's Annoyances List (Chinese)", "Regional",
     "Supplement for EasyList China & EasyPrivacy",
     "https://filters.adtidy.org/extension/ublock/filters/220.txt",
     "https://github.com/cjx82630/cjxlist/", false, "zh,cn,chinese"},
    {"polish-social", 221, "Polish Social Filters", "Regional",
     "Polish filter list for social widgets and popups",
     "https://filters.adtidy.org/extension/ublock/filters/221.txt",
     "https://github.com/MajkiIT/polish-ads-filter", false, "pl,polish"},
    {"adguard-chinese", 224, "AdGuard Chinese", "Regional",
     "EasyList China + AdGuard Chinese regional filter",
     "https://filters.adtidy.org/extension/ublock/filters/224.txt",
     "https://adguard.com/kb/general/ad-filtering/adguard-filters/", false,
     "zh,cn,tw,chinese,mandarin,china,taiwan"},
    {"filterslist-ko", 227, "filterslist-KO (Korean)", "Regional",
     "Korean regional filter list blocking ads & anti-adblock",
     "https://filters.adtidy.org/extension/ublock/filters/227.txt",
     "https://github.com/FilteringDev/filterslists-KO", false,
     "ko,kr,korean,korea,hanguk"},
    {"xinggsf-chinese", 228, "xinggsf Chinese Video Filter", "Regional",
     "Blocks ads on Chinese video platforms (MangoTV, DouYu, etc.)",
     "https://filters.adtidy.org/extension/ublock/filters/228.txt",
     "https://github.com/xinggsf/Adblock-Plus-Rule/", false,
     "zh,cn,chinese,video"},
    {"easylist-spanish", 231, "EasyList Spanish", "Regional",
     "Regional filter list for websites in Spanish",
     "https://filters.adtidy.org/extension/ublock/filters/231.txt",
     "https://github.com/easylist/easylistspanish", false, "es,spanish"},
    {"kad-anti-scam", 232, "KAD - Anti-Scam (Polish)", "Regional",
     "Protects against scam domains in the Polish web",
     "https://filters.adtidy.org/extension/ublock/filters/232.txt",
     "https://github.com/FiltersHeroes/KAD", false, "pl,polish,scam"},
    {"finnish-adblock", 233, "Adblock List for Finland", "Regional",
     "Finnish regional adblocking filter list",
     "https://filters.adtidy.org/extension/ublock/filters/233.txt",
     "https://github.com/finnish-easylist-addition/finnish-easylist-addition",
     false, "fi,finnish,finland"},
    {"rolist2", 234, "ROLIST2 (Romanian Annoyances)", "Regional",
     "Complementary list for ROList blocking Romanian annoyances",
     "https://filters.adtidy.org/extension/ublock/filters/234.txt",
     "https://zoso.ro/rolist/", false, "ro,romanian"},
    {"persian-blocker", 235, "Persian Blocker", "Regional",
     "Blocks ads and trackers on websites in Persian",
     "https://filters.adtidy.org/extension/ublock/filters/235.txt",
     "https://github.com/PersianBlocker/PersianBlocker/", false,
     "fa,tg,ps,persian,farsi,iran"},
    {"road-block-light", 236, "ROad-Block Light (Romanian)", "Regional",
     "Lightweight Romanian regional adblocking subscription",
     "https://filters.adtidy.org/extension/ublock/filters/236.txt",
     "https://github.com/tcptomato/ROad-Block", false, "ro,romanian"},
    {"polish-annoyances", 237, "Polish Annoyances Filters", "Regional",
     "Hides pop-ups, widgets, newsletters & push notifications on Polish sites",
     "https://filters.adtidy.org/extension/ublock/filters/237.txt",
     "https://polishannoyancefilters.netlify.app", false, "pl,polish"},
    {"frellwit-swedish", 243, "Frellwit's Swedish Filter", "Regional",
     "Removes regional Swedish ads, tracking and annoyances",
     "https://filters.adtidy.org/extension/ublock/filters/243.txt",
     "https://github.com/lassekongo83/Frellwit-s-filter-lists", false,
     "sv,se,swedish,sweden"},
    {"youslist-korean", 244, "YousList (Korean)", "Regional",
     "Community filter list blocking ads on Korean sites",
     "https://filters.adtidy.org/extension/ublock/filters/244.txt",
     "https://github.com/yous/YousList/", false, "ko,kr,korean,korea"},
    {"easylist-polish", 246, "EasyList Polish", "Regional",
     "Additional regional filter list for Polish websites",
     "https://filters.adtidy.org/extension/ublock/filters/246.txt",
     "https://github.com/easylistpolish/easylistpolish/", false, "pl,polish"},
    {"polish-anti-annoying", 247, "Polish Anti-Annoying Supplement", "Regional",
     "Blocks RSS elements & newsletter remnants on Polish websites",
     "https://filters.adtidy.org/extension/ublock/filters/247.txt",
     "https://github.com/FiltersHeroes/PolishAntiAnnoyingSpecialSupplement/",
     false, "pl,polish"},
    {"dandelion-nordic", 249, "Dandelion Sprout's Nordic Filters", "Regional",
     "Covers Norway, Denmark, Iceland & Nordic websites",
     "https://filters.adtidy.org/extension/ublock/filters/249.txt",
     "https://github.com/DandelionSprout/adfilt", false,
     "no,nb,nn,da,is,fo,norwegian,danish,nordic,norway,denmark"},
    {"dandelion-serbo-croatian", 252, "Dandelion Sprout's Serbo-Croatian List",
     "Regional",
     "Filter list for Serbian, Montenegrin, Croatian, and Bosnian websites",
     "https://filters.adtidy.org/extension/ublock/filters/252.txt",
     "https://github.com/DandelionSprout/adfilt", false,
     "sr,hr,bs,serbian,croatian,bosnian"},
    {"indianlist", 253, "IndianList (Hindi, Tamil & Indic)", "Regional",
     "Regional filter list for Hindi, Tamil & other Indic websites",
     "https://filters.adtidy.org/extension/ublock/filters/253.txt",
     "https://github.com/mediumkreation/IndianList", false,
     "hi,ta,te,bn,indian,hindi,tamil,india"},
    {"macedonian-adblock", 254, "Macedonian adBlock Filters", "Regional",
     "Blocks ads and trackers on Macedonian websites",
     "https://filters.adtidy.org/extension/ublock/filters/254.txt",
     "https://github.com/DeepSpaceHarbor/Macedonian-adBlock-Filters", false,
     "mk,macedonian,macedonia"},
}};

// Core non-YouTube cold-boot rules active at 0ms before async list downloads.
constexpr const char* kCoreAdGuardSeedRules[] = {
    "||doubleclick.net^",
    "||googlesyndication.com^",
    "||googleadservices.com^",
    "||googletagservices.com^",
    "||adservice.google.com^",
    "||2mdn.net^",
    "||googlesyndication.com/pagead/js/adsbygoogle.js$script,redirect=googlesyndication_adsbygoogle.js",
    "||googletagservices.com/tag/js/gpt.js$script,redirect=googletagservices_gpt.js",
    "||doubleclick.net/tag/js/gpt.js$script,redirect=googletagservices_gpt.js",
    "||google-analytics.com^",
    "||googletagmanager.com^",
    "||analytics.google.com^",
    "||amazon-adsystem.com^",
    "||adsrvr.org^",
    "||adnxs.com^",
    "||rubiconproject.com^",
    "||pubmatic.com^",
    "||openx.net^",
    "||casalemedia.com^",
    "||criteo.com^",
    "||criteo.net^",
    "||taboola.com^",
    "||outbrain.com^",
    "||mgid.com^",
    "||revcontent.com^",
    "||teads.tv^",
    "||scorecardresearch.com^",
    "||quantserve.com^",
    "||hotjar.com^",
    "||fullstory.com^",
    "||clarity.ms^",
    "||bat.bing.com^",
    "||connect.facebook.net/*/fbevents.js",
    "||facebook.com/tr/",
    "||analytics.tiktok.com^",
    "||ads.tiktok.com^",
    "##.adsbygoogle",
    "##ins.adsbygoogle",
    "##div[id^=\"div-gpt-ad\"]",
    "##div[data-google-query-id]",
    "##iframe[src*=\"doubleclick.net\"]",
    "##iframe[src*=\"googlesyndication.com\"]",
};

// Cold-boot YouTube network/cosmetic rules (never blocks /api/stats/atr or
// normal MSE videoplayback; keeps #player-ads bait via #@##player-ads).
constexpr const char* kYouTubeAdGuardSeedRules[] = {
    "||imasdk.googleapis.com/js/sdkloader/ima3.js$script,redirect=google-ima.js",
    "||doubleclick.net/instream/ad_status.js$script,redirect=doubleclick_instream_ad_status.js",
    "||youtube.com/api/stats/ads$redirect=noopjson",
    "||m.youtube.com/api/stats/ads$redirect=noopjson",
    "||youtube.com/youtubei/v1/player/ad_break$redirect=noopjson",
    "||youtube.com/get_midroll_$redirect=noopjson",
    "||youtube.com/pagead/$redirect=nooptext",
    "||m.youtube.com/pagead/$redirect=nooptext",
    "||youtube-nocookie.com/pagead/$redirect=nooptext",
    "||youtube.com/ptracking",
    "||youtube.com/pcs/activeview",
    "/videoplayback?*ctier=L&*&oad=",
    "||googlevideo.com/initplayback?*oad=",
    "youtube.com##ytd-ad-slot-renderer",
    "youtube.com##ytd-in-feed-ad-layout-renderer",
    "youtube.com##ytd-banner-promo-renderer",
    "youtube.com##ytd-display-ad-renderer",
    "youtube.com##ytd-statement-banner-renderer",
    "youtube.com##ytd-promoted-sparkles-web-renderer",
    "youtube.com##ytd-promoted-sparkles-text-search-renderer",
    "youtube.com##ytd-compact-promoted-video-renderer",
    "youtube.com##ytd-player-legacy-desktop-watch-ads-renderer",
    "youtube.com##ytd-engagement-panel-section-list-renderer[target-id=\"engagement-panel-ads\"]",
    "youtube.com##ytd-merch-shelf-renderer",
    "youtube.com##ytd-reel-video-renderer[is-ad]",
    "youtube.com###masthead-ad",
    "youtube.com#@##player-ads",
    "youtube.com##.ytp-ad-module",
    "youtube.com##.ytp-ad-overlay-container",
    "youtube.com##.ytp-ad-message-container",
    "youtube.com##.ytp-featured-product",
    "youtube.com##ytd-enforcement-message-view-model",
    "youtube.com##tp-yt-paper-dialog:has(ytd-enforcement-message-view-model)",
};

constexpr const char* kStealthStripTrackingRules[] = {
    "*$removeparam=utm_source",   "*$removeparam=utm_medium",
    "*$removeparam=utm_campaign", "*$removeparam=utm_term",
    "*$removeparam=utm_content",  "*$removeparam=fbclid",
    "*$removeparam=gclid",        "*$removeparam=yclid",
    "*$removeparam=mc_cid",       "*$removeparam=mc_eid",
    "*$removeparam=_hsenc",       "*$removeparam=_hsmi",
    "*$removeparam=igshid",       "*$removeparam=si",
    "*$removeparam=srsltid",      "*$removeparam=ref_src",
    "*$removeparam=mkt_tok",      "*$removeparam=_openstat",
    "*$removeparam=vero_conv",    "*$removeparam=vero_id",
};

struct GeneralMeta {
  bool explicitly_configured = false;
  bool enabled = true;
  bool block_search_ads = false;
  bool auto_activate_language_filters = true;
  int update_interval_hours = 6;
  bool show_blocked_count_badge = true;
  double last_update_check_ms = 0.0;
  bool filtering_log_paused = false;
};

struct StealthMeta {
  bool explicitly_configured = false;
  bool enabled = false;
  // General
  bool strip_tracking_params = true;
  bool hide_search_queries = true;
  bool send_gpc_and_dnt = false;
  bool block_third_party_auth = false;
  // Tracking Methods
  bool block_third_party_cookies = false;
  int third_party_cookie_ttl_mins = 180;
  bool block_first_party_cookies = false;
  int first_party_cookie_ttl_mins = 4320;
  bool disable_third_party_cache = false;
  bool hide_referrer = false;
  // Browser API
  bool prevent_webrtc_leak = false;
  bool block_push_api = false;
  bool block_location_api = false;
  bool hide_user_agent = false;
  std::string custom_user_agent;
};

struct CoopMeta {
  std::optional<bool> configured;
  bool yield_active = false;
  bool yt_before_coop = true;
};

struct ManagedFilterState {
  GeneralMeta general;
  StealthMeta stealth;
  CoopMeta coop;
  std::vector<std::string> allowlist_domains;
  bool allowlist_inverted = false;
  std::vector<std::string> allowlist_inverted_domains;
  std::map<std::string, std::string> custom_titles;
  std::map<std::string, std::string> custom_categories;
  std::string transpiled_user_filters;
  std::optional<std::string> raw_user_filters_override;
};

struct TranspileResult {
  std::string transpiled_rules;
  int transpiled_rule_count = 0;
  std::vector<std::string> warnings;
};

struct FilteringLogStore {
  base::Lock lock;
  uint64_t next_id = 1;
  bool paused = false;
  std::deque<base::DictValue> entries;
};

struct ParsedUserCosmeticRule {
  std::vector<std::string> domains;
  std::vector<std::string> excluded;
  std::string selector;
  bool is_exception = false;
};

struct UserCosmeticCacheStore {
  std::string last_raw_filters;
  bool allowlist_inverted = false;
  std::vector<std::string> allowlist_domains;
  std::vector<std::string> allowlist_inverted_domains;
  std::vector<ParsedUserCosmeticRule> rules;
};

UserCosmeticCacheStore& GetUserCosmeticCacheStore() {
  static base::NoDestructor<UserCosmeticCacheStore> cache;
  return *cache;
}

void InvalidateUserCosmeticCache() {
  GetUserCosmeticCacheStore().last_raw_filters.clear();
}

std::vector<std::string> CollectMergedUserFilterLines(
    const ManagedFilterState& st) {
  std::vector<std::string> out;
  std::set<std::string> seen;
  auto ingest = [&](std::string_view src) {
    std::vector<std::string> lines = base::SplitString(
        src, "\n", base::KEEP_WHITESPACE, base::SPLIT_WANT_ALL);
    for (const std::string& l : lines) {
      std::string trimmed(base::TrimWhitespaceASCII(l, base::TRIM_ALL));
      if (trimmed.empty()) continue;
      if (seen.insert(trimmed).second) {
        out.push_back(std::move(trimmed));
      }
    }
  };
  if (st.raw_user_filters_override.has_value()) {
    ingest(*st.raw_user_filters_override);
  }
  ingest(st.transpiled_user_filters);
  return out;
}

bool IsStandardCosmeticSelectorSafe(std::string_view sel) {
  if (sel.empty() || sel.size() > 1024) return false;
  for (char c : sel) {
    if (c == '{' || c == '}' || c == ';' || c == '<' || c == '\n' ||
        c == '\r') {
      return false;
    }
  }
  static constexpr std::string_view kProcedural[] = {
      ":has-text(", ":-abp-", ":xpath(", ":matches-css(", ":upward(",
      ":remove(", ":style(", ":watch-attr(", ":min-text-length("};
  std::string lower = base::ToLowerASCII(sel);
  for (std::string_view tok : kProcedural) {
    if (lower.find(tok) != std::string::npos) return false;
  }
  return true;
}

std::string NormalizeCosmeticDomainToken(std::string_view raw) {
  std::string d = base::ToLowerASCII(base::TrimWhitespaceASCII(raw, base::TRIM_ALL));
  if (base::StartsWith(d, "www.")) {
    d = d.substr(4);
  }
  while (!d.empty() && d.back() == '.') {
    d.pop_back();
  }
  return d;
}

bool CosmeticHostMatchesDomain(std::string_view host, std::string_view dom) {
  if (host.empty() || dom.empty()) return false;
  if (host == dom) return true;
  if (host.size() <= dom.size() + 1) return false;
  return host[host.size() - dom.size() - 1] == '.' &&
         base::EndsWith(host, dom, base::CompareCase::SENSITIVE);
}

std::vector<ParsedUserCosmeticRule> ParseUserCosmeticRulesFromState(
    const ManagedFilterState& st) {
  std::vector<ParsedUserCosmeticRule> out;
  for (const std::string& line : CollectMergedUserFilterLines(st)) {
    if (line.empty() || line[0] == '!') continue;
    size_t marker_pos = std::string::npos;
    bool is_exception = false;
    size_t marker_len = 0;
    if (size_t ex_pos = line.find("#@#"); ex_pos != std::string::npos) {
      marker_pos = ex_pos;
      is_exception = true;
      marker_len = 3;
    } else if (size_t hide_pos = line.find("##"); hide_pos != std::string::npos) {
      // Skip extended / scriptlet / HTML filters (#?#, #$#, #+js, $$)
      if (hide_pos > 0 && (line[hide_pos - 1] == '$' || line[hide_pos - 1] == '?')) {
        continue;
      }
      if (hide_pos + 2 < line.size() &&
          (line[hide_pos + 2] == '+' || line[hide_pos + 2] == '^')) {
        continue;
      }
      marker_pos = hide_pos;
      is_exception = false;
      marker_len = 2;
    } else {
      continue;
    }
    std::string lhs(base::TrimWhitespaceASCII(
        std::string_view(line).substr(0, marker_pos), base::TRIM_ALL));
    if (!lhs.empty() && lhs[0] == '#') {
      continue;
    }
    std::string sel(base::TrimWhitespaceASCII(
        std::string_view(line).substr(marker_pos + marker_len), base::TRIM_ALL));
    if (!IsStandardCosmeticSelectorSafe(sel)) {
      continue;
    }
    ParsedUserCosmeticRule rule;
    rule.selector = std::move(sel);
    rule.is_exception = is_exception;
    if (!lhs.empty()) {
      for (const std::string& tok :
           base::SplitString(lhs, ",", base::TRIM_WHITESPACE,
                             base::SPLIT_WANT_NONEMPTY)) {
        if (tok.empty()) continue;
        if (tok[0] == '~') {
          std::string nd = NormalizeCosmeticDomainToken(std::string_view(tok).substr(1));
          if (!nd.empty()) rule.excluded.push_back(std::move(nd));
        } else {
          std::string nd = NormalizeCosmeticDomainToken(tok);
          if (!nd.empty()) rule.domains.push_back(std::move(nd));
        }
      }
    }
    out.push_back(std::move(rule));
  }
  return out;
}

FilteringLogStore& GetFilteringLogStore() {
  static base::NoDestructor<FilteringLogStore> store;
  return *store;
}

bool IsLegacyPoisonRule(std::string_view line) {
  std::string trimmed(base::TrimWhitespaceASCII(line, base::TRIM_ALL));
  return trimmed ==
             "||googlevideo.com/videoplayback*$xhr,3p,domain=youtube.com" ||
         trimmed == "||youtube.com/api/stats/atr" ||
         trimmed == "youtube.com###player-ads";
}

std::string NormalizeAllowlistDomain(std::string_view raw) {
  std::string s(base::TrimWhitespaceASCII(raw, base::TRIM_ALL));
  if (s.empty()) {
    return "";
  }
  if (base::StartsWith(s, "@@", base::CompareCase::SENSITIVE)) {
    s = s.substr(2);
  }
  if (base::StartsWith(s, "||", base::CompareCase::SENSITIVE)) {
    s = s.substr(2);
  }
  if (size_t caret = s.find('^'); caret != std::string::npos) {
    s = s.substr(0, caret);
  }
  if (size_t dollar = s.find('$'); dollar != std::string::npos) {
    s = s.substr(0, dollar);
  }
  if (s.find("://") != std::string::npos) {
    GURL u(s);
    if (u.is_valid() && u.has_host()) {
      s = std::string(u.host());
    }
  } else {
    GURL u("https://" + s);
    if (u.is_valid() && u.has_host()) {
      s = std::string(u.host());
    }
  }
  s = base::ToLowerASCII(base::TrimWhitespaceASCII(s, base::TRIM_ALL));
  if (base::StartsWith(s, "www.")) {
    s = s.substr(4);
  }
  if (s.empty() || s.find_first_of(" \t\r\n/\\?*") != std::string::npos) {
    return "";
  }
  return s;
}

std::optional<std::string> DecodeBase64MarkerLine(std::string_view trimmed,
                                                  std::string_view prefix) {
  if (!base::StartsWith(trimmed, prefix) ||
      !base::EndsWith(trimmed, kMetaSuffix)) {
    return std::nullopt;
  }
  const size_t body_len =
      trimmed.size() - prefix.size() - std::string_view(kMetaSuffix).size();
  std::string_view b64 = trimmed.substr(prefix.size(), body_len);
  std::string decoded;
  if (!base::Base64Decode(b64, &decoded)) {
    return std::nullopt;
  }
  return decoded;
}

std::string EncodeBase64MarkerLine(std::string_view prefix,
                                   std::string_view payload) {
  return std::string(prefix) + base::Base64Encode(payload) + kMetaSuffix;
}

GeneralMeta GeneralMetaFromDict(const base::DictValue& d) {
  GeneralMeta meta;
  meta.explicitly_configured = d.FindBool("explicitlyConfigured").value_or(true);
  meta.enabled = d.FindBool("enabled").value_or(true);
  meta.block_search_ads = d.FindBool("blockSearchAds").value_or(false);
  meta.auto_activate_language_filters =
      d.FindBool("autoActivateLanguageFilters").value_or(true);
  meta.update_interval_hours =
      std::clamp(d.FindInt("updateIntervalHours").value_or(6), 0, 168);
  meta.show_blocked_count_badge =
      d.FindBool("showBlockedCountBadge").value_or(true);
  meta.last_update_check_ms =
      d.FindDouble("lastUpdateCheckMs").value_or(0.0);
  meta.filtering_log_paused = d.FindBool("filteringLogPaused").value_or(false);
  return meta;
}

base::DictValue GeneralMetaToDict(const GeneralMeta& meta) {
  base::DictValue d;
  d.Set("explicitlyConfigured", meta.explicitly_configured);
  d.Set("enabled", meta.enabled);
  d.Set("blockSearchAds", meta.block_search_ads);
  d.Set("autoActivateLanguageFilters", meta.auto_activate_language_filters);
  d.Set("updateIntervalHours", meta.update_interval_hours);
  d.Set("showBlockedCountBadge", meta.show_blocked_count_badge);
  d.Set("lastUpdateCheckMs", meta.last_update_check_ms);
  d.Set("filteringLogPaused", meta.filtering_log_paused);
  return d;
}

StealthMeta StealthMetaFromDict(const base::DictValue& d) {
  StealthMeta meta;
  meta.explicitly_configured =
      d.FindBool("explicitlyConfigured").value_or(true);
  meta.enabled = d.FindBool("enabled").value_or(false);
  meta.strip_tracking_params = d.FindBool("stripTrackingParams").value_or(true);
  meta.hide_search_queries = d.FindBool("hideSearchQueries").value_or(true);
  meta.send_gpc_and_dnt = d.FindBool("sendGpcAndDnt").value_or(false);
  meta.block_third_party_auth =
      d.FindBool("blockThirdPartyAuth").value_or(false);
  meta.block_third_party_cookies =
      d.FindBool("blockThirdPartyCookies").value_or(false);
  meta.third_party_cookie_ttl_mins =
      std::clamp(d.FindInt("thirdPartyCookieTtlMins").value_or(180), 0, 525600);
  meta.block_first_party_cookies =
      d.FindBool("blockFirstPartyCookies").value_or(false);
  meta.first_party_cookie_ttl_mins =
      std::clamp(d.FindInt("firstPartyCookieTtlMins").value_or(4320), 0, 525600);
  meta.disable_third_party_cache =
      d.FindBool("disableThirdPartyCache").value_or(false);
  meta.hide_referrer = d.FindBool("hideReferrer").value_or(false);
  meta.prevent_webrtc_leak = d.FindBool("preventWebRtcLeak").value_or(false);
  meta.block_push_api = d.FindBool("blockPushApi").value_or(false);
  meta.block_location_api = d.FindBool("blockLocationApi").value_or(false);
  meta.hide_user_agent = d.FindBool("hideUserAgent").value_or(false);
  if (const std::string* ua = d.FindString("customUserAgent")) {
    meta.custom_user_agent =
        std::string(base::TrimWhitespaceASCII(*ua, base::TRIM_ALL));
  }
  return meta;
}

base::DictValue StealthMetaToDict(const StealthMeta& meta) {
  base::DictValue d;
  d.Set("explicitlyConfigured", meta.explicitly_configured);
  d.Set("enabled", meta.enabled);
  d.Set("stripTrackingParams", meta.strip_tracking_params);
  d.Set("hideSearchQueries", meta.hide_search_queries);
  d.Set("sendGpcAndDnt", meta.send_gpc_and_dnt);
  d.Set("blockThirdPartyAuth", meta.block_third_party_auth);
  d.Set("blockThirdPartyCookies", meta.block_third_party_cookies);
  d.Set("thirdPartyCookieTtlMins", meta.third_party_cookie_ttl_mins);
  d.Set("blockFirstPartyCookies", meta.block_first_party_cookies);
  d.Set("firstPartyCookieTtlMins", meta.first_party_cookie_ttl_mins);
  d.Set("disableThirdPartyCache", meta.disable_third_party_cache);
  d.Set("hideReferrer", meta.hide_referrer);
  d.Set("preventWebRtcLeak", meta.prevent_webrtc_leak);
  d.Set("blockPushApi", meta.block_push_api);
  d.Set("blockLocationApi", meta.block_location_api);
  d.Set("hideUserAgent", meta.hide_user_agent);
  d.Set("customUserAgent", meta.custom_user_agent);
  return d;
}

ManagedFilterState ParseManagedFilterState(std::string_view all_filters) {
  ManagedFilterState state;
  std::vector<std::string> lines = base::SplitString(
      all_filters, "\n", base::KEEP_WHITESPACE, base::SPLIT_WANT_ALL);
  std::vector<std::string> user_lines;
  enum class BlockKind { kNone, kSeed, kStealth, kAllowlist };
  BlockKind current_block = BlockKind::kNone;

  for (const std::string& raw : lines) {
    std::string trimmed(base::TrimWhitespaceASCII(raw, base::TRIM_ALL));
    if (trimmed == kSeedBeginMarker) {
      current_block = BlockKind::kSeed;
      continue;
    }
    if (trimmed == kSeedEndMarker) {
      current_block = BlockKind::kNone;
      continue;
    }
    if (trimmed == kStealthBeginMarker) {
      current_block = BlockKind::kStealth;
      continue;
    }
    if (trimmed == kStealthEndMarker) {
      current_block = BlockKind::kNone;
      continue;
    }
    if (trimmed == kAllowlistBeginMarker) {
      current_block = BlockKind::kAllowlist;
      continue;
    }
    if (trimmed == kAllowlistEndMarker) {
      current_block = BlockKind::kNone;
      continue;
    }

    if (current_block == BlockKind::kAllowlist) {
      std::string domain = NormalizeAllowlistDomain(trimmed);
      if (!domain.empty() &&
          std::find(state.allowlist_domains.begin(),
                    state.allowlist_domains.end(),
                    domain) == state.allowlist_domains.end()) {
        state.allowlist_domains.push_back(domain);
      }
      continue;
    }
    if (current_block != BlockKind::kNone || IsLegacyPoisonRule(trimmed)) {
      continue;
    }

    if (auto raw_decoded = DecodeBase64MarkerLine(trimmed, kRawUserB64Prefix)) {
      state.raw_user_filters_override = std::move(*raw_decoded);
      continue;
    }
    if (auto stealth_json =
            DecodeBase64MarkerLine(trimmed, kStealthMetaB64Prefix)) {
      if (auto parsed = base::JSONReader::ReadDict(
              *stealth_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
        state.stealth = StealthMetaFromDict(*parsed);
      }
      continue;
    }
    if (auto coop_json = DecodeBase64MarkerLine(trimmed, kCoopMetaB64Prefix)) {
      if (auto parsed = base::JSONReader::ReadDict(
              *coop_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
        state.coop.configured = parsed->FindBool("configured");
        state.coop.yield_active =
            parsed->FindBool("yieldActive").value_or(false);
        state.coop.yt_before_coop =
            parsed->FindBool("ytBeforeCoop").value_or(true);
      }
      continue;
    }
    if (auto gen_json = DecodeBase64MarkerLine(trimmed, kGeneralMetaB64Prefix)) {
      if (auto parsed = base::JSONReader::ReadDict(
              *gen_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
        state.general = GeneralMetaFromDict(*parsed);
      }
      continue;
    }
    if (auto wl_json =
            DecodeBase64MarkerLine(trimmed, kAllowlistMetaB64Prefix)) {
      if (auto parsed = base::JSONReader::ReadDict(
              *wl_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
        state.allowlist_inverted =
            parsed->FindBool("inverted").value_or(false);
        if (const base::ListValue* inv_list =
                parsed->FindList("invertedDomains")) {
          for (const base::Value& iv : *inv_list) {
            if (!iv.is_string()) continue;
            std::string dom = NormalizeAllowlistDomain(iv.GetString());
            if (!dom.empty() &&
                std::find(state.allowlist_inverted_domains.begin(),
                          state.allowlist_inverted_domains.end(),
                          dom) == state.allowlist_inverted_domains.end()) {
              state.allowlist_inverted_domains.push_back(dom);
            }
          }
        }
      }
      continue;
    }
    if (auto titles_json =
            DecodeBase64MarkerLine(trimmed, kCustomTitlesMetaB64Prefix)) {
      if (auto parsed = base::JSONReader::ReadDict(
              *titles_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
        for (const auto [k, v] : *parsed) {
          if (v.is_string() && !v.GetString().empty()) {
            state.custom_titles[k] = v.GetString();
          }
        }
      }
      continue;
    }
    if (auto cats_json =
            DecodeBase64MarkerLine(trimmed, kCustomCategoriesMetaB64Prefix)) {
      if (auto parsed = base::JSONReader::ReadDict(
              *cats_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
        for (const auto [k, v] : *parsed) {
          if (v.is_string() && !v.GetString().empty()) {
            state.custom_categories[k] = v.GetString();
          }
        }
      }
      continue;
    }

    if (!trimmed.empty() || !user_lines.empty()) {
      user_lines.push_back(raw);
    }
  }

  while (!user_lines.empty() &&
         base::TrimWhitespaceASCII(user_lines.back(), base::TRIM_ALL).empty()) {
    user_lines.pop_back();
  }
  state.transpiled_user_filters = base::JoinString(user_lines, "\n");
  return state;
}

std::vector<std::string> ParseScriptletArgs(std::string_view inner) {
  std::vector<std::string> args;
  size_t i = 0;
  const size_t n = inner.size();
  while (i < n) {
    while (i < n && std::isspace(static_cast<unsigned char>(inner[i]))) {
      i++;
    }
    if (i >= n) break;
    if (inner[i] == ',') {
      i++;
      continue;
    }
    char quote = inner[i];
    if (quote == '\'' || quote == '"') {
      i++;
      std::string tok;
      while (i < n) {
        char c = inner[i];
        if (c == '\\' && i + 1 < n) {
          tok.push_back(inner[i + 1]);
          i += 2;
          continue;
        }
        if (c == quote) {
          i++;
          break;
        }
        tok.push_back(c);
        i++;
      }
      args.push_back(
          std::string(base::TrimWhitespaceASCII(tok, base::TRIM_ALL)));
      while (i < n && inner[i] != ',') {
        i++;
      }
      if (i < n && inner[i] == ',') i++;
    } else {
      size_t comma = inner.find(',', i);
      std::string_view tok = comma == std::string_view::npos
                                 ? inner.substr(i)
                                 : inner.substr(i, comma - i);
      std::string cleaned(base::TrimWhitespaceASCII(tok, base::TRIM_ALL));
      if (!cleaned.empty()) {
        args.push_back(std::move(cleaned));
      }
      i = comma == std::string_view::npos ? n : comma + 1;
    }
  }
  return args;
}

std::optional<size_t> FindCosmeticMarkerIfPrecedingStandard(
    std::string_view line,
    std::string_view marker) {
  size_t pos = line.find(marker);
  if (pos == std::string_view::npos) {
    return std::nullopt;
  }
  std::string_view prefix = line.substr(0, pos);
  if (prefix.find("##") != std::string_view::npos ||
      prefix.find("#@#") != std::string_view::npos) {
    return std::nullopt;
  }
  return pos;
}

std::optional<size_t> FindNetworkOptionsDollar(std::string_view trimmed) {
  if (trimmed.empty()) return std::nullopt;
  size_t scan_start = 0;
  bool is_regex = false;
  if (base::StartsWith(trimmed, "@@/")) {
    scan_start = 3;
    is_regex = true;
  } else if (trimmed[0] == '/') {
    scan_start = 1;
    is_regex = true;
  }
  if (is_regex) {
    bool escaped = false;
    size_t close_slash = std::string_view::npos;
    for (size_t i = scan_start; i < trimmed.size(); ++i) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (trimmed[i] == '\\') {
        escaped = true;
        continue;
      }
      if (trimmed[i] == '/') {
        close_slash = i;
        break;
      }
    }
    if (close_slash == std::string_view::npos) {
      return std::nullopt;
    }
    size_t dollar = trimmed.find('$', close_slash + 1);
    return dollar == std::string_view::npos ? std::nullopt
                                            : std::optional<size_t>(dollar);
  }
  size_t dollar = trimmed.rfind('$');
  return dollar == std::string_view::npos ? std::nullopt
                                          : std::optional<size_t>(dollar);
}

TranspileResult TranspileAdGuardRules(std::string_view raw_rules) {
  TranspileResult result;
  std::string normalized(raw_rules);
  base::ReplaceSubstringsAfterOffset(&normalized, 0, "\r\n", "\n");
  std::vector<std::string> lines = base::SplitString(
      normalized, "\n", base::KEEP_WHITESPACE, base::SPLIT_WANT_ALL);

  // Drop trailing purely-empty lines when input was empty.
  while (!lines.empty() &&
         base::TrimWhitespaceASCII(lines.back(), base::TRIM_ALL).empty()) {
    lines.pop_back();
  }

  std::vector<std::string> out_lines;
  for (size_t idx = 0; idx < lines.size(); ++idx) {
    const int line_no = static_cast<int>(idx + 1);
    const std::string& raw_line = lines[idx];
    std::string trimmed(base::TrimWhitespaceASCII(raw_line, base::TRIM_ALL));

    if (trimmed.empty() || trimmed[0] == '!' || trimmed[0] == '[') {
      out_lines.push_back(raw_line);
      continue;
    }

    // 1. AdGuard scriptlet / JS injection: #%# / #@%#
    bool is_scriptlet_ex = false;
    std::optional<size_t> scriptlet_pos =
        FindCosmeticMarkerIfPrecedingStandard(trimmed, "#@%#");
    if (scriptlet_pos.has_value()) {
      is_scriptlet_ex = true;
    } else {
      scriptlet_pos = FindCosmeticMarkerIfPrecedingStandard(trimmed, "#%#");
    }
    if (scriptlet_pos.has_value()) {
      size_t marker_len = is_scriptlet_ex ? 4 : 3;
      std::string domain(
          base::TrimWhitespaceASCII(trimmed.substr(0, *scriptlet_pos),
                                    base::TRIM_ALL));
      std::string body(base::TrimWhitespaceASCII(
          trimmed.substr(*scriptlet_pos + marker_len), base::TRIM_ALL));
      while (!body.empty() && body.back() == ';') {
        body.pop_back();
        body = std::string(base::TrimWhitespaceASCII(body, base::TRIM_ALL));
      }
      if (base::StartsWith(body, "//scriptlet(") && body.back() == ')') {
        std::string_view inner =
            std::string_view(body).substr(12, body.size() - 13);
        std::vector<std::string> args = ParseScriptletArgs(inner);
        if (!args.empty()) {
          std::string converted = domain + (is_scriptlet_ex ? "#@#" : "##") +
                                  "+js(" + base::JoinString(args, ", ") + ")";
          out_lines.push_back(std::move(converted));
          result.transpiled_rule_count++;
        } else {
          result.warnings.push_back(
              "Line " + base::NumberToString(line_no) +
              ": Empty #%#//scriptlet() rule skipped");
        }
      } else {
        result.warnings.push_back(
            "Line " + base::NumberToString(line_no) +
            ": Raw #%# JavaScript injection is unsupported in Chromium native "
            "engine; use #%#//scriptlet(...)");
      }
      continue;
    }

    // 2. AdGuard CSS injection: #$# / #@$#
    bool is_css_ex = false;
    std::optional<size_t> css_pos =
        FindCosmeticMarkerIfPrecedingStandard(trimmed, "#@$#");
    if (css_pos.has_value()) {
      is_css_ex = true;
    } else {
      css_pos = FindCosmeticMarkerIfPrecedingStandard(trimmed, "#$#");
    }
    if (css_pos.has_value()) {
      size_t marker_len = is_css_ex ? 4 : 3;
      std::string domain(base::TrimWhitespaceASCII(trimmed.substr(0, *css_pos),
                                                   base::TRIM_ALL));
      std::string body(base::TrimWhitespaceASCII(
          trimmed.substr(*css_pos + marker_len), base::TRIM_ALL));
      size_t open_brace = body.find('{');
      size_t close_brace = body.rfind('}');
      if (open_brace != std::string::npos && close_brace != std::string::npos &&
          close_brace > open_brace) {
        std::string sel(base::TrimWhitespaceASCII(body.substr(0, open_brace),
                                                  base::TRIM_ALL));
        std::string css(base::TrimWhitespaceASCII(
            body.substr(open_brace + 1, close_brace - open_brace - 1),
            base::TRIM_ALL));
        if (!sel.empty() && !css.empty()) {
          out_lines.push_back(domain + (is_css_ex ? "#@#" : "##") + sel +
                              ":style(" + css + ")");
          result.transpiled_rule_count++;
        } else {
          result.warnings.push_back("Line " + base::NumberToString(line_no) +
                                    ": Empty selector or CSS in #$# rule");
        }
      } else {
        result.warnings.push_back("Line " + base::NumberToString(line_no) +
                                  ": Malformed #$# rule (expected 'sel { css }')");
      }
      continue;
    }

    // 3. AdGuard Extended CSS: #?# / #@?#
    bool is_ext_css_ex = false;
    std::optional<size_t> ext_css_pos =
        FindCosmeticMarkerIfPrecedingStandard(trimmed, "#@?#");
    if (ext_css_pos.has_value()) {
      is_ext_css_ex = true;
    } else {
      ext_css_pos = FindCosmeticMarkerIfPrecedingStandard(trimmed, "#?#");
    }
    if (ext_css_pos.has_value()) {
      size_t marker_len = is_ext_css_ex ? 4 : 3;
      std::string domain(base::TrimWhitespaceASCII(
          trimmed.substr(0, *ext_css_pos), base::TRIM_ALL));
      std::string sel(base::TrimWhitespaceASCII(
          trimmed.substr(*ext_css_pos + marker_len), base::TRIM_ALL));
      if (!sel.empty()) {
        out_lines.push_back(domain + (is_ext_css_ex ? "#@#" : "##") + sel);
        result.transpiled_rule_count++;
      } else {
        result.warnings.push_back("Line " + base::NumberToString(line_no) +
                                  ": Empty selector in #?# rule");
      }
      continue;
    }

    // 4. Network rule unsupported $app=... stripping
    if (trimmed.find("##") == std::string::npos &&
        trimmed.find("#@#") == std::string::npos) {
      if (auto dollar_pos = FindNetworkOptionsDollar(trimmed)) {
        std::string lhs = trimmed.substr(0, *dollar_pos);
        std::string rhs = trimmed.substr(*dollar_pos + 1);
        std::vector<std::string> opts = base::SplitString(
            rhs, ",", base::TRIM_WHITESPACE, base::SPLIT_WANT_NONEMPTY);
        std::vector<std::string> kept;
        bool stripped_app = false;
        for (const std::string& opt : opts) {
          std::string lower = base::ToLowerASCII(opt);
          if (base::StartsWith(lower, "app=") ||
              base::StartsWith(lower, "~app=")) {
            stripped_app = true;
            continue;
          }
          kept.push_back(opt);
        }
        if (stripped_app) {
          result.warnings.push_back(
              "Line " + base::NumberToString(line_no) +
              ": Stripped AdGuard-only $app= option");
          if (kept.empty()) {
            out_lines.push_back(lhs);
          } else {
            out_lines.push_back(lhs + "$" + base::JoinString(kept, ","));
          }
          result.transpiled_rule_count++;
          continue;
        }
      }
    }

    out_lines.push_back(raw_line);
    result.transpiled_rule_count++;
  }

  result.transpiled_rules = base::JoinString(out_lines, "\n");
  return result;
}

std::string ComposeFullCustomFilters(bool youtube_adblock_enabled,
                                     const ManagedFilterState& state) {
  std::vector<std::string> out;
  if (state.general.enabled) {
    out.push_back(kSeedBeginMarker);
    for (const char* rule : kCoreAdGuardSeedRules) {
      out.emplace_back(rule);
    }
    if (youtube_adblock_enabled) {
      for (const char* rule : kYouTubeAdGuardSeedRules) {
        out.emplace_back(rule);
      }
    }
    out.push_back(kSeedEndMarker);

    if (state.stealth.enabled && state.stealth.strip_tracking_params) {
      out.push_back(kStealthBeginMarker);
      for (const char* rule : kStealthStripTrackingRules) {
        out.emplace_back(rule);
      }
      out.push_back(kStealthEndMarker);
    }

    if (!state.allowlist_inverted && !state.allowlist_domains.empty()) {
      out.push_back(kAllowlistBeginMarker);
      for (const std::string& domain : state.allowlist_domains) {
        if (!domain.empty()) {
          out.push_back("@@||" + domain + "^$document");
        }
      }
      out.push_back(kAllowlistEndMarker);
    }
  }

  if (state.general.explicitly_configured || !state.general.enabled) {
    std::string general_json;
    base::JSONWriter::Write(GeneralMetaToDict(state.general), &general_json);
    out.push_back(
        EncodeBase64MarkerLine(kGeneralMetaB64Prefix, general_json));
  }

  if (state.allowlist_inverted || !state.allowlist_inverted_domains.empty()) {
    base::DictValue al_meta;
    al_meta.Set("inverted", state.allowlist_inverted);
    base::ListValue inv;
    for (const std::string& dom : state.allowlist_inverted_domains) {
      if (!dom.empty()) inv.Append(dom);
    }
    al_meta.Set("invertedDomains", std::move(inv));
    std::string al_json;
    base::JSONWriter::Write(al_meta, &al_json);
    out.push_back(EncodeBase64MarkerLine(kAllowlistMetaB64Prefix, al_json));
  }

  if (!state.custom_titles.empty()) {
    base::DictValue td;
    for (const auto& [url_key, title_val] : state.custom_titles) {
      if (!url_key.empty() && !title_val.empty()) {
        td.Set(url_key, title_val);
      }
    }
    std::string td_json;
    base::JSONWriter::Write(td, &td_json);
    out.push_back(
        EncodeBase64MarkerLine(kCustomTitlesMetaB64Prefix, td_json));
  }

  if (!state.custom_categories.empty()) {
    base::DictValue cd_cat;
    for (const auto& [url_key, cat_val] : state.custom_categories) {
      if (!url_key.empty() && !cat_val.empty()) {
        cd_cat.Set(url_key, cat_val);
      }
    }
    std::string cd_cat_json;
    base::JSONWriter::Write(cd_cat, &cd_cat_json);
    out.push_back(
        EncodeBase64MarkerLine(kCustomCategoriesMetaB64Prefix, cd_cat_json));
  }

  if (state.stealth.explicitly_configured || state.stealth.enabled) {
    std::string stealth_json;
    base::JSONWriter::Write(StealthMetaToDict(state.stealth), &stealth_json);
    out.push_back(EncodeBase64MarkerLine(kStealthMetaB64Prefix, stealth_json));
  }

  if (state.coop.configured.has_value() || state.coop.yield_active) {
    base::DictValue cd;
    if (state.coop.configured.has_value()) {
      cd.Set("configured", *state.coop.configured);
    }
    cd.Set("yieldActive", state.coop.yield_active);
    cd.Set("ytBeforeCoop", state.coop.yt_before_coop);
    std::string coop_json;
    base::JSONWriter::Write(cd, &coop_json);
    out.push_back(EncodeBase64MarkerLine(kCoopMetaB64Prefix, coop_json));
  }

  if (state.raw_user_filters_override.has_value() &&
      *state.raw_user_filters_override != state.transpiled_user_filters) {
    out.push_back(EncodeBase64MarkerLine(kRawUserB64Prefix,
                                         *state.raw_user_filters_override));
  }

  if (!state.transpiled_user_filters.empty()) {
    out.push_back("");
    out.push_back(state.transpiled_user_filters);
  }
  return base::JoinString(out, "\n") + "\n";
}

size_t ManagedSeedRuleCount(bool youtube_adblock_enabled) {
  return std::size(kCoreAdGuardSeedRules) +
         (youtube_adblock_enabled ? std::size(kYouTubeAdGuardSeedRules) : 0);
}

const AdGuardCatalogItem* FindCatalogItemByUrl(std::string_view url) {
  for (const auto& item : kAdGuardCatalog) {
    if (url == item.url) {
      return &item;
    }
  }
  for (const auto& item : kAdGuardRegionalExtraCatalog) {
    if (url == item.url) {
      return &item;
    }
  }
  return nullptr;
}

const AdGuardCatalogItem* FindCatalogItemByFilterId(int filter_id) {
  if (filter_id <= 0) return nullptr;
  for (const auto& item : kAdGuardCatalog) {
    if (item.filter_id == filter_id) {
      return &item;
    }
  }
  for (const auto& item : kAdGuardRegionalExtraCatalog) {
    if (item.filter_id == filter_id) {
      return &item;
    }
  }
  return nullptr;
}

std::string NormalizeSubscriptionCategory(std::string_view raw) {
  std::string lower =
      base::ToLowerASCII(base::TrimWhitespaceASCII(raw, base::TRIM_ALL));
  if (lower == "ads") return "Ads";
  if (lower == "privacy") return "Privacy";
  if (lower == "social") return "Social";
  if (lower == "annoyances") return "Annoyances";
  if (lower == "security") return "Security";
  if (lower == "regional" || lower == "language" ||
      lower == "language-specific") {
    return "Regional";
  }
  if (lower == "youtube") return "YouTube";
  if (lower == "custom") return "Custom";
  return "";
}

bool IsValidSubscriptionUrl(const GURL& url) {
  if (!url.is_valid()) {
    return false;
  }
  return url.SchemeIs(url::kHttpsScheme) ||
         (url.SchemeIs(url::kHttpScheme) &&
          (url.host() == "127.0.0.1" || url.host() == "localhost"));
}

constexpr net::NetworkTrafficAnnotationTag kOmniAdGuardSyncTrafficAnnotation =
    net::DefineNetworkTrafficAnnotation("omni_adguard_filter_sync", R"(
      semantics {
        sender: "Omni Browser AdGuard Filter Sync"
        description:
          "Downloads enabled AdGuard and user-subscribed adblock filter lists "
          "directly into the browser profile cache."
        trigger:
          "First-run AdGuard provisioning or user clicking Sync Lists / "
          "adding a custom filter subscription."
        data:
          "GET request for public filter list text with credentials omitted."
        destination: WEBSITE
      }
      policy {
        cookies_allowed: NO
        setting:
          "Configured in Omni Settings -> Privacy & AdGuard Engine."
      })");

struct CatalogSyncTracker {
  bool shutting_down = false;
  bool retry_scheduled = false;
  int retry_count = 0;
  uint64_t reload_epoch = 0;
  bool deferred_reload_pending = false;
  int pending_compiles = 0;
  int cached_net_rules = 0;
  int cached_cos_rules = 0;
  int cached_regex_cnt = 0;
  bool adguard_ext_detected = false;
  bool adguard_ext_enabled = false;
  bool initial_rule_count_scan_started = false;
  base::TimeTicks last_mutation_at;
  std::vector<base::OnceClosure> compile_waiters;
  std::map<std::string, base::TimeTicks> last_kick_by_url;
  std::map<std::string, int> rule_counts_by_url;
  std::map<std::string, std::unique_ptr<network::SimpleURLLoader>>
      active_loaders;
  std::map<std::string, std::vector<base::OnceCallback<void(bool)>>>
      inflight_callbacks;
};

CatalogSyncTracker& GetCatalogSyncTracker() {
  static base::NoDestructor<CatalogSyncTracker> tracker;
  return *tracker;
}

int CountSubscriptionRules(std::string_view content) {
  int count = 0;
  size_t pos = 0;
  const size_t n = content.size();
  while (pos < n) {
    size_t nl = content.find('\n', pos);
    std::string_view line =
        (nl == std::string_view::npos) ? content.substr(pos)
                                       : content.substr(pos, nl - pos);
    pos = (nl == std::string_view::npos) ? n : nl + 1;
    std::string_view trimmed = base::TrimWhitespaceASCII(line, base::TRIM_ALL);
    if (trimmed.empty() || trimmed[0] == '!' ||
        base::StartsWith(trimmed, "# ") || trimmed == "#") {
      continue;
    }
    if (base::StartsWith(trimmed, "[") && trimmed.back() == ']') {
      continue;
    }
    count++;
  }
  return count;
}

base::DictValue BuildStateSnapshotSync(int debug_network_rules,
                                       int debug_cosmetic_rules,
                                       int debug_regex_count);

void BroadcastAdblockStateUpdated() {
  auto& tracker = GetCatalogSyncTracker();
  if (tracker.shutting_down) {
    return;
  }
  if (OmniShellHost* main_host = FindPrimaryMainOmniShellHost()) {
    main_host->DispatchOmniEvent(
        "arc:adblock-state-updated",
        base::Value(BuildStateSnapshotSync(tracker.cached_net_rules,
                                           tracker.cached_cos_rules,
                                           tracker.cached_regex_cnt)));
  }
}

class OmniAdBlockCompileObserver
    : public brave_shields::AdBlockService::Observer {
 public:
  static OmniAdBlockCompileObserver* GetInstance() {
    static base::NoDestructor<OmniAdBlockCompileObserver> instance;
    return instance.get();
  }

  void EnsureAttached(brave_shields::AdBlockService* service) {
    if (!service || GetCatalogSyncTracker().shutting_down) {
      return;
    }
    if (!observation_.IsObservingSource(service)) {
      observation_.Reset();
      observation_.Observe(service);
    }
  }

  void OnFilterListLoaded(
      bool is_default_engine,
      brave_shields::AdBlockService::FilterListLoadResult result) override {
    if (is_default_engine) {
      return;
    }
    auto& tracker = GetCatalogSyncTracker();
    if (tracker.shutting_down) {
      return;
    }
    tracker.last_mutation_at = base::TimeTicks();
    if (tracker.pending_compiles > 0) {
      tracker.pending_compiles--;
    }
    if (tracker.pending_compiles == 0) {
      std::vector<base::OnceClosure> waiters =
          std::move(tracker.compile_waiters);
      tracker.compile_waiters.clear();
      for (auto& w : waiters) {
        if (w) {
          std::move(w).Run();
        }
      }
      BroadcastAdblockStateUpdated();
    }
  }

  void Detach() { observation_.Reset(); }

 private:
  base::ScopedObservation<brave_shields::AdBlockService,
                          brave_shields::AdBlockService::Observer>
      observation_{this};
};

void WaitForPendingCompilesOrTimeout(base::OnceClosure cb) {
  auto& tracker = GetCatalogSyncTracker();
  if (tracker.shutting_down || tracker.pending_compiles <= 0) {
    std::move(cb).Run();
    return;
  }
  auto* svc = (g_brave_browser_process &&
               g_brave_browser_process->ad_block_service())
                  ? g_brave_browser_process->ad_block_service()
                  : nullptr;
  OmniAdBlockCompileObserver::GetInstance()->EnsureAttached(svc);

  auto shared_done =
      std::make_shared<std::pair<bool, base::OnceClosure>>(false, std::move(cb));
  tracker.compile_waiters.push_back(base::BindOnce(
      [](std::shared_ptr<std::pair<bool, base::OnceClosure>> state) {
        if (state->first) return;
        state->first = true;
        if (state->second) std::move(state->second).Run();
      },
      shared_done));
  if (base::SequencedTaskRunner::HasCurrentDefault()) {
    base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
        FROM_HERE,
        base::BindOnce(
            [](std::shared_ptr<std::pair<bool, base::OnceClosure>> state) {
              if (state->first || GetCatalogSyncTracker().shutting_down) {
                return;
              }
              state->first = true;
              GetCatalogSyncTracker().pending_compiles = 0;
              if (state->second) std::move(state->second).Run();
            },
            shared_done),
        base::Seconds(12));
  }
}

void ReleaseAdditionalGateIfPossible() {
  if (!g_brave_browser_process || !g_brave_browser_process->ad_block_service()) {
    return;
  }
  if (auto* csm = g_brave_browser_process->ad_block_service()
                      ->component_service_manager()) {
    csm->ReleaseAdditionalGateIfPending();
  }
}

void FlushDeferredSubscriptionReload() {
  auto& tracker = GetCatalogSyncTracker();
  if (tracker.shutting_down || !tracker.deferred_reload_pending) {
    return;
  }
  tracker.deferred_reload_pending = false;
  tracker.reload_epoch++;
  ReleaseAdditionalGateIfPossible();
  if (g_brave_browser_process && g_brave_browser_process->ad_block_service()) {
    auto* svc = g_brave_browser_process->ad_block_service();
    OmniAdBlockCompileObserver::GetInstance()->EnsureAttached(svc);
    if (auto* sub_mgr = svc->subscription_service_manager()) {
      if (sub_mgr->TriggerSubscriptionReload()) {
        tracker.pending_compiles++;
      }
    }
  }
}

void FinishInFlightFetch(const std::string& key, bool ok) {
  auto& inflight = GetCatalogSyncTracker().inflight_callbacks;
  auto it = inflight.find(key);
  if (it == inflight.end()) {
    return;
  }
  std::vector<base::OnceCallback<void(bool)>> callbacks =
      std::move(it->second);
  inflight.erase(it);
  for (auto& cb : callbacks) {
    if (cb) {
      std::move(cb).Run(ok);
    }
  }
}

bool WriteSubscriptionFileAtomically(const base::FilePath& dest_path,
                                     std::string content) {
  if (g_omni_adblock_shutting_down.load(std::memory_order_relaxed) ||
      dest_path.empty() || !base::CreateDirectory(dest_path.DirName())) {
    return false;
  }
  const base::FilePath tmp_path =
      dest_path.AddExtension(FILE_PATH_LITERAL("tmp"));
  if (!base::WriteFile(tmp_path, content)) {
    base::DeleteFile(tmp_path);
    return false;
  }
  if (g_omni_adblock_shutting_down.load(std::memory_order_relaxed) ||
      !base::ReplaceFile(tmp_path, dest_path, nullptr)) {
    base::DeleteFile(tmp_path);
    return false;
  }
  return true;
}

void OnSubscriptionFileWritten(const GURL& sub_url,
                               bool immediate_reload,
                               bool ok) {
  auto& tracker = GetCatalogSyncTracker();
  if (tracker.shutting_down) {
    FinishInFlightFetch(sub_url.spec(), false);
    return;
  }
  if (ok) {
    ReleaseAdditionalGateIfPossible();
    tracker.deferred_reload_pending = true;
    if (g_brave_browser_process && g_brave_browser_process->ad_block_service()) {
      auto* svc = g_brave_browser_process->ad_block_service();
      OmniAdBlockCompileObserver::GetInstance()->EnsureAttached(svc);
      if (auto* sub_mgr = svc->subscription_service_manager()) {
        sub_mgr->NotifyDownloadedForSubscription(sub_url, false);
      }
    }
    if (immediate_reload) {
      FlushDeferredSubscriptionReload();
    } else {
      const uint64_t scheduled_epoch = tracker.reload_epoch;
      if (base::SequencedTaskRunner::HasCurrentDefault()) {
        base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
            FROM_HERE,
            base::BindOnce(
                [](uint64_t epoch) {
                  auto& t = GetCatalogSyncTracker();
                  if (!t.shutting_down && t.reload_epoch == epoch) {
                    FlushDeferredSubscriptionReload();
                  }
                },
                scheduled_epoch),
            base::Seconds(2));
      }
    }
  }
  FinishInFlightFetch(sub_url.spec(), ok);
}

void OnSubscriptionFetched(const GURL& sub_url,
                           bool immediate_reload,
                           std::optional<std::string> response_body) {
  const std::string key = sub_url.spec();
  auto& tracker = GetCatalogSyncTracker();
  std::unique_ptr<network::SimpleURLLoader> owned_loader;
  if (auto loader_it = tracker.active_loaders.find(key);
      loader_it != tracker.active_loaders.end()) {
    owned_loader = std::move(loader_it->second);
    tracker.active_loaders.erase(loader_it);
  }
  if (tracker.shutting_down || !response_body || response_body->empty()) {
    FinishInFlightFetch(key, false);
    return;
  }
  if (owned_loader && owned_loader->ResponseInfo()) {
    const std::string mime =
        base::ToLowerASCII(owned_loader->ResponseInfo()->mime_type);
    if (!mime.empty() && mime.find("html") != std::string::npos) {
      FinishInFlightFetch(key, false);
      return;
    }
  }
  const std::string_view trimmed_head = base::TrimWhitespaceASCII(
      std::string_view(*response_body).substr(0, 256), base::TRIM_LEADING);
  if (base::StartsWith(trimmed_head, "<!doctype html",
                       base::CompareCase::INSENSITIVE_ASCII) ||
      base::StartsWith(trimmed_head, "<html",
                       base::CompareCase::INSENSITIVE_ASCII)) {
    FinishInFlightFetch(key, false);
    return;
  }

  auto* sub_mgr =
      (g_brave_browser_process && g_brave_browser_process->ad_block_service())
          ? g_brave_browser_process->ad_block_service()
                ->subscription_service_manager()
          : nullptr;
  if (!sub_mgr) {
    FinishInFlightFetch(key, false);
    return;
  }
  const base::FilePath dest_path =
      sub_mgr->GetListFilePathForSubscription(sub_url);
  if (dest_path.empty()) {
    FinishInFlightFetch(key, false);
    return;
  }
  tracker.rule_counts_by_url[key] = CountSubscriptionRules(*response_body);

  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE,
      {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
       base::TaskShutdownBehavior::SKIP_ON_SHUTDOWN},
      base::BindOnce(&WriteSubscriptionFileAtomically, dest_path,
                     std::move(*response_body)),
      base::BindOnce(&OnSubscriptionFileWritten, sub_url, immediate_reload));
}

bool FetchSubscriptionDirectly(const GURL& sub_url,
                               base::OnceCallback<void(bool)> on_done,
                               bool immediate_reload = true) {
  auto& tracker = GetCatalogSyncTracker();
  if (tracker.shutting_down || !IsValidSubscriptionUrl(sub_url) ||
      !g_browser_process) {
    if (on_done) std::move(on_done).Run(false);
    return false;
  }
  scoped_refptr<network::SharedURLLoaderFactory> url_loader_factory =
      g_browser_process->shared_url_loader_factory();
  if (!url_loader_factory) {
    if (on_done) std::move(on_done).Run(false);
    return false;
  }

  const std::string key = sub_url.spec();
  auto inflight_it = tracker.inflight_callbacks.find(key);
  if (inflight_it != tracker.inflight_callbacks.end()) {
    if (on_done) {
      inflight_it->second.push_back(std::move(on_done));
    }
    return true;
  }

  std::vector<base::OnceCallback<void(bool)>> callbacks;
  if (on_done) {
    callbacks.push_back(std::move(on_done));
  }
  tracker.inflight_callbacks.emplace(key, std::move(callbacks));
  tracker.last_kick_by_url[key] = base::TimeTicks::Now();

  auto request = std::make_unique<network::ResourceRequest>();
  request->url = sub_url;
  request->method = "GET";
  request->credentials_mode = network::mojom::CredentialsMode::kOmit;
  request->headers.SetHeader("Accept", "text/plain,*/*;q=0.8");

  auto loader = network::SimpleURLLoader::Create(
      std::move(request), kOmniAdGuardSyncTrafficAnnotation);
  loader->SetAllowHttpErrorResults(false);
  loader->SetRetryOptions(
      1, network::SimpleURLLoader::RETRY_ON_5XX |
             network::SimpleURLLoader::RETRY_ON_NETWORK_CHANGE);
  loader->SetTimeoutDuration(base::Seconds(18));

  auto* raw_loader = loader.get();
  tracker.active_loaders[key] = std::move(loader);
  raw_loader->DownloadToString(
      url_loader_factory.get(),
      base::BindOnce(&OnSubscriptionFetched, sub_url, immediate_reload),
      24u * 1024u * 1024u);
  return true;
}

void SchedulePendingCatalogSync(base::TimeDelta delay);

void RunPendingCatalogSync() {
  auto& tracker = GetCatalogSyncTracker();
  tracker.retry_scheduled = false;

  if (tracker.shutting_down || !g_brave_browser_process ||
      !g_brave_browser_process->ad_block_service()) {
    return;
  }
  ReleaseAdditionalGateIfPossible();
  auto* sub_mgr = g_brave_browser_process->ad_block_service()
                      ->subscription_service_manager();
  if (!sub_mgr) {
    return;
  }
  if (!g_browser_process || !g_browser_process->shared_url_loader_factory()) {
    if (tracker.retry_count < 6) {
      tracker.retry_count++;
      SchedulePendingCatalogSync(base::Milliseconds(600));
    }
    return;
  }

  const base::TimeTicks now = base::TimeTicks::Now();
  std::vector<GURL> pending;
  for (const auto& s : sub_mgr->GetSubscriptions()) {
    if (!s.enabled || !s.last_successful_update_attempt.is_null()) {
      continue;
    }
    if (!FindCatalogItemByUrl(s.subscription_url.spec())) {
      continue;
    }
    const std::string key = s.subscription_url.spec();
    auto it = tracker.last_kick_by_url.find(key);
    if (it == tracker.last_kick_by_url.end() ||
        (now - it->second) >= base::Seconds(20)) {
      pending.push_back(s.subscription_url);
    }
  }
  if (pending.empty()) {
    return;
  }
  const bool immediate = pending.size() == 1;
  auto barrier = base::BarrierCallback<bool>(
      pending.size(),
      base::BindOnce([](std::vector<bool> results) {
        FlushDeferredSubscriptionReload();
      }));
  for (const GURL& url : pending) {
    FetchSubscriptionDirectly(url, barrier, immediate);
  }
}

void SchedulePendingCatalogSync(base::TimeDelta delay) {
  auto& tracker = GetCatalogSyncTracker();
  if (tracker.shutting_down || tracker.retry_scheduled ||
      !base::SequencedTaskRunner::HasCurrentDefault()) {
    return;
  }
  tracker.retry_scheduled = true;
  base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
      FROM_HERE, base::BindOnce(&RunPendingCatalogSync), delay);
}

brave_shields::AdBlockCustomFiltersProvider* GetCustomFiltersProvider() {
  if (!g_brave_browser_process || !g_brave_browser_process->ad_block_service()) {
    return nullptr;
  }
  return g_brave_browser_process->ad_block_service()->custom_filters_provider();
}

void SyncManagedCustomFilters(bool youtube_adblock_enabled) {
  if (GetCatalogSyncTracker().shutting_down) {
    return;
  }
  ReleaseAdditionalGateIfPossible();
  auto* custom_provider = GetCustomFiltersProvider();
  if (!custom_provider) {
    return;
  }
  std::string existing = custom_provider->GetCustomFilters();
  ManagedFilterState state = ParseManagedFilterState(existing);
  std::string desired = ComposeFullCustomFilters(youtube_adblock_enabled, state);
  if (existing != desired) {
    custom_provider->UpdateCustomFilters(desired);
  }
}

base::DictValue BuildStateSnapshotSync(int debug_network_rules,
                                       int debug_cosmetic_rules,
                                       int debug_regex_count) {
  base::DictValue res;
  res.Set("ok", true);
  const bool yt_enabled = OmniAdblockManager::IsYouTubeAdblockEnabled();
  res.Set("youtubeAdblockEnabled", yt_enabled);

  base::ListValue subs_out;
  base::ListValue catalog_out;
  int active_count = 0;
  int downloaded_count = 0;
  std::set<std::string> seen_urls;

  brave_shields::AdBlockService* service =
      g_brave_browser_process ? g_brave_browser_process->ad_block_service()
                              : nullptr;
  auto* sub_mgr = service ? service->subscription_service_manager() : nullptr;
  std::vector<brave_shields::SubscriptionInfo> live_subs =
      sub_mgr ? sub_mgr->GetSubscriptions()
              : std::vector<brave_shields::SubscriptionInfo>();

  auto& tracker = GetCatalogSyncTracker();
  ManagedFilterState managed_state;
  if (service && service->custom_filters_provider()) {
    managed_state = ParseManagedFilterState(
        service->custom_filters_provider()->GetCustomFilters());
  }

  const base::Time now = base::Time::Now();
  auto build_sub_dict = [&](const brave_shields::SubscriptionInfo* live,
                            const AdGuardCatalogItem* cat,
                            bool* out_enabled,
                            bool* out_downloaded) {
    const std::string url_str =
        live ? live->subscription_url.spec() : (cat ? cat->url : "");
    bool enabled = live ? live->enabled : false;
    bool downloaded =
        live && !live->last_successful_update_attempt.is_null();
    if (out_enabled) *out_enabled = enabled;
    if (out_downloaded) *out_downloaded = downloaded;

    std::string custom_title;
    if (auto it = managed_state.custom_titles.find(url_str);
        it != managed_state.custom_titles.end()) {
      custom_title = it->second;
    }
    std::string custom_category;
    if (auto it = managed_state.custom_categories.find(url_str);
        it != managed_state.custom_categories.end()) {
      custom_category = NormalizeSubscriptionCategory(it->second);
    }
    const int rule_count =
        tracker.rule_counts_by_url.contains(url_str)
            ? tracker.rule_counts_by_url.at(url_str)
            : 0;

    base::DictValue d;
    d.Set("id", cat ? cat->id : "");
    d.Set("filterId", cat ? cat->filter_id : 0);
    d.Set("url", url_str);
    d.Set("name",
          cat ? cat->name
              : (!custom_title.empty()
                     ? custom_title
                     : (live && live->title && !live->title->empty()
                            ? *live->title
                            : url_str)));
    if (!custom_title.empty()) {
      d.Set("customTitle", custom_title);
    }
    d.Set("ruleCount", rule_count);
    d.Set("category",
          cat ? cat->category
              : (!custom_category.empty() ? custom_category : "Custom"));
    if (!custom_category.empty()) {
      d.Set("customCategory", custom_category);
    }
    d.Set("languages", (cat && cat->languages) ? cat->languages : "");
    d.Set("description",
          cat ? cat->description
              : (live && live->homepage && !live->homepage->empty()
                     ? *live->homepage
                     : "Custom AdGuard / ABP filter subscription"));
    d.Set("homepage",
          cat ? cat->homepage
              : (live && live->homepage ? *live->homepage : ""));
    d.Set("isBuiltin", cat != nullptr);
    d.Set("defaultEnabled", cat ? cat->default_enabled : false);
    d.Set("installed", live != nullptr);
    d.Set("enabled", enabled);
    d.Set("downloaded", downloaded);
    d.Set("lastUpdateAttemptMs",
          live ? live->last_update_attempt.InMillisecondsFSinceUnixEpoch()
               : 0.0);
    d.Set("lastSuccessfulUpdateMs",
          live ? live->last_successful_update_attempt
                     .InMillisecondsFSinceUnixEpoch()
               : 0.0);
    if (downloaded) {
      auto elapsed = now - live->last_successful_update_attempt;
      d.Set("lastUpdatedText",
            ui::TimeFormat::Simple(ui::TimeFormat::Format::FORMAT_ELAPSED,
                                   ui::TimeFormat::Length::LENGTH_SHORT,
                                   std::max(base::TimeDelta(), elapsed)));
    } else if (enabled && live && !live->last_update_attempt.is_null()) {
      d.Set("lastUpdatedText", "Updating…");
    } else {
      d.Set("lastUpdatedText",
            live ? (enabled ? "Queued" : "Disabled") : "Available");
    }
    return d;
  };

  // Populate availableCatalog (all 20 items across all 7 categories) and
  // installed subscriptions (only live_subs so fresh boot keeps exact count 6).
  for (const auto& cat : kAdGuardCatalog) {
    const brave_shields::SubscriptionInfo* match = nullptr;
    for (const auto& s : live_subs) {
      if (s.subscription_url.spec() == cat.url) {
        match = &s;
        break;
      }
    }
    bool enabled = false;
    bool downloaded = false;
    base::DictValue item_dict =
        build_sub_dict(match, &cat, &enabled, &downloaded);
    catalog_out.Append(item_dict.Clone());
    if (match && !seen_urls.contains(cat.url)) {
      seen_urls.insert(cat.url);
      if (enabled) active_count++;
      if (downloaded) downloaded_count++;
      subs_out.Append(std::move(item_dict));
    }
  }
  for (const auto& s : live_subs) {
    const std::string spec = s.subscription_url.spec();
    if (!seen_urls.contains(spec)) {
      seen_urls.insert(spec);
      bool enabled = false;
      bool downloaded = false;
      const AdGuardCatalogItem* extra_cat = FindCatalogItemByUrl(spec);
      base::DictValue item_dict =
          build_sub_dict(&s, extra_cat, &enabled, &downloaded);
      if (enabled) active_count++;
      if (downloaded) downloaded_count++;
      subs_out.Append(std::move(item_dict));
    }
  }

  base::ListValue regional_catalog_out;
  auto append_regional_item = [&](const AdGuardCatalogItem& cat) {
    const brave_shields::SubscriptionInfo* match = nullptr;
    for (const auto& s : live_subs) {
      if (s.subscription_url.spec() == cat.url) {
        match = &s;
        break;
      }
    }
    regional_catalog_out.Append(build_sub_dict(match, &cat, nullptr, nullptr));
  };
  for (const auto& cat : kAdGuardCatalog) {
    if (std::string_view(cat.category) == "Regional") {
      append_regional_item(cat);
    }
  }
  for (const auto& cat : kAdGuardRegionalExtraCatalog) {
    append_regional_item(cat);
  }

  const std::string raw_user =
      managed_state.raw_user_filters_override.has_value()
          ? *managed_state.raw_user_filters_override
          : managed_state.transpiled_user_filters;
  TranspileResult tx = TranspileAdGuardRules(raw_user);

  base::ListValue warnings_out;
  for (const std::string& w : tx.warnings) {
    warnings_out.Append(w);
  }
  base::ListValue allowlist_out;
  for (const std::string& dom : managed_state.allowlist_domains) {
    allowlist_out.Append(dom);
  }
  base::ListValue allowlist_inv_out;
  for (const std::string& dom : managed_state.allowlist_inverted_domains) {
    allowlist_inv_out.Append(dom);
  }

  int regional_total = 0;
  int regional_enabled = 0;
  base::ListValue regional_lists_out;
  if (service && service->component_service_manager()) {
    base::ListValue regional =
        service->component_service_manager()->GetRegionalLists();
    regional_total = static_cast<int>(regional.size());
    for (const base::Value& v : regional) {
      if (const base::DictValue* d = v.GetIfDict()) {
        if (d->FindBool("enabled").value_or(false)) {
          regional_enabled++;
        }
        regional_lists_out.Append(d->Clone());
      }
    }
  }

  const bool coop_effective =
      tracker.adguard_ext_enabled &&
      managed_state.coop.configured.value_or(true);
  GeneralMeta live_general = managed_state.general;
  {
    auto& log_store = GetFilteringLogStore();
    base::AutoLock auto_lock(log_store.lock);
    live_general.filtering_log_paused = log_store.paused;
  }

  res.Set("adguardActiveCount", active_count);
  res.Set("adguardDownloadedCount", downloaded_count);
  res.Set("adguardTotalCount", static_cast<int>(subs_out.size()));
  res.Set("seedRuleCount",
          static_cast<int>(ManagedSeedRuleCount(yt_enabled)));
  res.Set("regionalEnabledCount", regional_enabled);
  res.Set("regionalTotalCount", regional_total);
  res.Set("regionalLists", std::move(regional_lists_out));
  res.Set("compiledNetworkRules", debug_network_rules);
  res.Set("compiledCosmeticRules", debug_cosmetic_rules);
  res.Set("compiledRegexCount", debug_regex_count);
  res.Set("userCustomFilters", raw_user);
  res.Set("transpiledRules", tx.transpiled_rules);
  res.Set("transpiledRuleCount", tx.transpiled_rule_count);
  res.Set("syntaxWarnings", std::move(warnings_out));
  res.Set("allowlist", std::move(allowlist_out));
  res.Set("allowlistInverted", managed_state.allowlist_inverted);
  res.Set("allowlistInvertedDomains", std::move(allowlist_inv_out));
  res.Set("general", GeneralMetaToDict(live_general));
  res.Set("stealth", StealthMetaToDict(managed_state.stealth));
  res.Set("adguardExtensionDetected", tracker.adguard_ext_detected);
  res.Set("adguardExtensionEnabled", tracker.adguard_ext_enabled);
  res.Set("adguardExtensionCoop", coop_effective);
  res.Set("subscriptions", std::move(subs_out));
  res.Set("availableCatalog", std::move(catalog_out));
  res.Set("regionalCatalog", std::move(regional_catalog_out));
  return res;
}

void ApplyStealthToProfile(Profile* profile, const StealthMeta& meta) {
  if (!profile) {
    return;
  }
  const bool active = meta.enabled;
  if (PrefService* prefs = profile->GetPrefs()) {
    prefs->SetBoolean(::prefs::kEnableDoNotTrack,
                      active && meta.send_gpc_and_dnt);
    prefs->SetString(::prefs::kWebRTCIPHandlingPolicy,
                     (active && meta.prevent_webrtc_leak)
                         ? "disable_non_proxied_udp"
                         : "default_public_interface_only");
    if (HostContentSettingsMap* map =
            HostContentSettingsMapFactory::GetForProfile(profile)) {
      map->SetDefaultContentSetting(
          ContentSettingsType::BRAVE_REFERRERS,
          (active && meta.hide_referrer) ? CONTENT_SETTING_BLOCK
                                         : CONTENT_SETTING_ALLOW);
      if (active && meta.block_third_party_cookies) {
        map->SetDefaultContentSetting(ContentSettingsType::COOKIES,
                                      CONTENT_SETTING_ALLOW);
        prefs->SetInteger(
            ::prefs::kCookieControlsMode,
            static_cast<int>(
                content_settings::CookieControlsMode::kBlockThirdParty));
      } else {
        prefs->SetInteger(
            ::prefs::kCookieControlsMode,
            static_cast<int>(content_settings::CookieControlsMode::kOff));
      }
      if (meta.explicitly_configured) {
        map->SetDefaultContentSetting(
            ContentSettingsType::NOTIFICATIONS,
            (active && meta.block_push_api) ? CONTENT_SETTING_BLOCK
                                            : CONTENT_SETTING_ASK);
        map->SetDefaultContentSetting(
            ContentSettingsType::GEOLOCATION,
            (active && meta.block_location_api) ? CONTENT_SETTING_BLOCK
                                                : CONTENT_SETTING_ASK);
#if !BUILDFLAG(USE_GCM_FROM_PLATFORM)
        if (!profile->IsOffTheRecord()) {
          if (auto* gcm_status =
                  gcm::BraveGCMChannelStatus::GetForProfile(profile)) {
            gcm_status->SetGCMEnabled(!(active && meta.block_push_api));
          }
        }
#endif
      }
    }
  }
}

void ApplyAllowlistDomainToShields(Profile* profile,
                                   const std::string& domain,
                                   bool allowlisted) {
  if (!profile || domain.empty()) {
    return;
  }
  HostContentSettingsMap* map =
      HostContentSettingsMapFactory::GetForProfile(profile);
  if (!map) {
    return;
  }
  brave_shields::SetBraveShieldsEnabled(
      map, !allowlisted, GURL("https://" + domain + "/"),
      g_browser_process ? g_browser_process->local_state() : nullptr);
}

void SetYouTubeAdblockPrefOnly(bool enabled) {
  if (g_browser_process && g_browser_process->local_state()) {
    g_browser_process->local_state()->SetBoolean(
        brave_shields::prefs::kOmniYouTubeAdblockEnabled, enabled);
  }
  SyncManagedCustomFilters(enabled);
}

}  // namespace

// static
void OmniAdblockManager::EnsureProvisioned() {
  if (GetCatalogSyncTracker().shutting_down || !g_brave_browser_process ||
      !g_brave_browser_process->ad_block_service()) {
    return;
  }
  auto* svc = g_brave_browser_process->ad_block_service();
  OmniAdBlockCompileObserver::GetInstance()->EnsureAttached(svc);
  PrefService* local_state =
      g_browser_process ? g_browser_process->local_state() : nullptr;
  SyncManagedCustomFilters(IsYouTubeAdblockEnabled());

  auto* sub_mgr = svc->subscription_service_manager();
  if (!sub_mgr || !local_state) {
    return;
  }

  const int provisioned_ver = local_state->GetInteger(
      brave_shields::prefs::kOmniAdGuardProvisionedVersion);
  std::vector<brave_shields::SubscriptionInfo> current_subs =
      sub_mgr->GetSubscriptions();

  if (provisioned_ver < kAdGuardProvisionedVersion) {
    for (const auto& cat : kAdGuardCatalog) {
      if (!cat.default_enabled) continue;
      bool exists = false;
      for (const auto& s : current_subs) {
        if (s.subscription_url.spec() == cat.url) {
          exists = true;
          break;
        }
      }
      if (!exists) {
        sub_mgr->CreateSubscription(GURL(cat.url));
      }
    }
    local_state->SetInteger(
        brave_shields::prefs::kOmniAdGuardProvisionedVersion,
        kAdGuardProvisionedVersion);
    current_subs = sub_mgr->GetSubscriptions();
  }

  auto& tracker = GetCatalogSyncTracker();
  const base::TimeTicks now = base::TimeTicks::Now();
  std::vector<GURL> pending;
  for (const auto& s : current_subs) {
    if (s.enabled && s.last_successful_update_attempt.is_null() &&
        FindCatalogItemByUrl(s.subscription_url.spec())) {
      const std::string key = s.subscription_url.spec();
      auto it = tracker.last_kick_by_url.find(key);
      if (it == tracker.last_kick_by_url.end() ||
          (now - it->second) >= base::Seconds(20)) {
        pending.push_back(s.subscription_url);
      }
    }
  }
  if (!pending.empty()) {
    if (g_browser_process && g_browser_process->shared_url_loader_factory()) {
      const bool immediate = pending.size() == 1;
      auto barrier = base::BarrierCallback<bool>(
          pending.size(),
          base::BindOnce([](std::vector<bool> results) {
            FlushDeferredSubscriptionReload();
          }));
      for (const GURL& url : pending) {
        FetchSubscriptionDirectly(url, barrier, immediate);
      }
    } else {
      SchedulePendingCatalogSync(base::Milliseconds(500));
    }
  }
  if (!tracker.initial_rule_count_scan_started) {
    tracker.initial_rule_count_scan_started = true;
    std::vector<std::pair<std::string, base::FilePath>> files_to_count;
    for (const auto& s : current_subs) {
      const std::string key = s.subscription_url.spec();
      if (!tracker.rule_counts_by_url.contains(key)) {
        base::FilePath p =
            sub_mgr->GetListFilePathForSubscription(s.subscription_url);
        if (!p.empty()) {
          files_to_count.emplace_back(key, p);
        }
      }
    }
    if (!files_to_count.empty() && base::SequencedTaskRunner::HasCurrentDefault()) {
      base::ThreadPool::PostTaskAndReplyWithResult(
          FROM_HERE,
          {base::MayBlock(), base::TaskPriority::BEST_EFFORT,
           base::TaskShutdownBehavior::SKIP_ON_SHUTDOWN},
          base::BindOnce(
              [](std::vector<std::pair<std::string, base::FilePath>> paths) {
                std::vector<std::pair<std::string, int>> counts;
                for (const auto& [url_key, path] : paths) {
                  if (g_omni_adblock_shutting_down.load(
                          std::memory_order_relaxed)) {
                    break;
                  }
                  std::string content;
                  if (base::ReadFileToString(path, &content) &&
                      !content.empty()) {
                    counts.emplace_back(url_key, CountSubscriptionRules(content));
                  }
                }
                return counts;
              },
              std::move(files_to_count)),
          base::BindOnce([](std::vector<std::pair<std::string, int>> counts) {
            if (GetCatalogSyncTracker().shutting_down || counts.empty()) {
              return;
            }
            auto& t = GetCatalogSyncTracker();
            for (const auto& [k, cnt] : counts) {
              if (!t.rule_counts_by_url.contains(k)) {
                t.rule_counts_by_url[k] = cnt;
              }
            }
            BroadcastAdblockStateUpdated();
          }));
    }
  }
}

// static
base::DictValue OmniAdblockManager::GetGeneralState(Profile* profile) {
  EnsureProvisioned();
  ManagedFilterState state;
  if (auto* custom_provider = GetCustomFiltersProvider()) {
    state = ParseManagedFilterState(custom_provider->GetCustomFilters());
  }
  {
    auto& log_store = GetFilteringLogStore();
    base::AutoLock auto_lock(log_store.lock);
    state.general.filtering_log_paused = log_store.paused;
  }
  if (profile) {
    if (HostContentSettingsMap* map =
            HostContentSettingsMapFactory::GetForProfile(profile)) {
      if (!state.general.explicitly_configured) {
        state.general.enabled = brave_shields::IsBraveShieldsEnabled(map, GURL());
      }
    }
  }
  base::DictValue res = GeneralMetaToDict(state.general);
  res.Set("ok", true);
  return res;
}

// static
base::DictValue OmniAdblockManager::SetGeneralSettings(
    Profile* profile,
    const base::DictValue& cfg) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    return err;
  }
  EnsureProvisioned();
  auto* custom_provider = GetCustomFiltersProvider();
  if (!custom_provider) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error", "Custom filters provider unavailable");
    return err;
  }
  ManagedFilterState state =
      ParseManagedFilterState(custom_provider->GetCustomFilters());
  GeneralMeta& gen = state.general;
  const bool prev_search_ads = gen.block_search_ads;
  gen.explicitly_configured = true;
  if (auto v = cfg.FindBool("enabled")) gen.enabled = *v;
  if (auto v = cfg.FindBool("blockSearchAds")) gen.block_search_ads = *v;
  if (auto v = cfg.FindBool("autoActivateLanguageFilters"))
    gen.auto_activate_language_filters = *v;
  if (auto v = cfg.FindInt("updateIntervalHours"))
    gen.update_interval_hours = std::clamp(*v, 0, 168);
  if (auto v = cfg.FindBool("showBlockedCountBadge"))
    gen.show_blocked_count_badge = *v;
  if (auto v = cfg.FindBool("filteringLogPaused")) {
    gen.filtering_log_paused = *v;
    auto& log_store = GetFilteringLogStore();
    base::AutoLock auto_lock(log_store.lock);
    log_store.paused = *v;
  }

  custom_provider->UpdateCustomFilters(
      ComposeFullCustomFilters(IsYouTubeAdblockEnabled(), state));
  if (profile) {
    if (HostContentSettingsMap* map =
            HostContentSettingsMapFactory::GetForProfile(profile)) {
      brave_shields::SetBraveShieldsEnabled(
          map, gen.enabled, GURL(),
          g_browser_process ? g_browser_process->local_state() : nullptr);
    }
  }
  if (gen.block_search_ads != prev_search_ads ||
      cfg.FindBool("blockSearchAds").has_value()) {
    ToggleSubscription("https://filters.adtidy.org/extension/ublock/filters/10.txt",
                       gen.block_search_ads);
  }
  auto& tracker = GetCatalogSyncTracker();
  tracker.last_mutation_at = base::TimeTicks::Now();
  BroadcastAdblockStateUpdated();
  InvalidateUserCosmeticCache();
  OmniTabHelper::RefreshUserCosmeticRulesForAllTabs();
  base::DictValue res = BuildStateSnapshotSync(
      tracker.cached_net_rules, tracker.cached_cos_rules,
      tracker.cached_regex_cnt);
  if (profile) {
    res.Set("stealth", GetStealthState(profile));
  }
  return res;
}

// static
base::DictValue OmniAdblockManager::ResetToDefaults(Profile* profile) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    return err;
  }
  EnsureProvisioned();
  if (auto* custom_provider = GetCustomFiltersProvider()) {
    ManagedFilterState prev =
        ParseManagedFilterState(custom_provider->GetCustomFilters());
    for (const std::string& old_dom : prev.allowlist_domains) {
      ApplyAllowlistDomainToShields(profile, old_dom, false);
    }
    ManagedFilterState fresh;
    fresh.general.explicitly_configured = true;
    fresh.stealth.explicitly_configured = true;
    custom_provider->UpdateCustomFilters(
        ComposeFullCustomFilters(true, fresh));
    ApplyStealthToProfile(profile, fresh.stealth);
  }
  SetYouTubeAdblockPrefOnly(true);
  if (profile) {
    if (HostContentSettingsMap* map =
            HostContentSettingsMapFactory::GetForProfile(profile)) {
      brave_shields::SetBraveShieldsEnabled(
          map, true, GURL(),
          g_browser_process ? g_browser_process->local_state() : nullptr);
    }
  }
  if (g_brave_browser_process && g_brave_browser_process->ad_block_service()) {
    if (auto* sub_mgr = g_brave_browser_process->ad_block_service()
                            ->subscription_service_manager()) {
      for (const auto& s : sub_mgr->GetSubscriptions()) {
        const AdGuardCatalogItem* cat =
            FindCatalogItemByUrl(s.subscription_url.spec());
        if (cat) {
          sub_mgr->EnableSubscription(s.subscription_url, cat->default_enabled);
        } else {
          sub_mgr->DeleteSubscription(s.subscription_url);
        }
      }
      for (const auto& cat : kAdGuardCatalog) {
        if (!cat.default_enabled) continue;
        bool exists = false;
        for (const auto& s : sub_mgr->GetSubscriptions()) {
          if (s.subscription_url.spec() == cat.url) {
            exists = true;
            break;
          }
        }
        if (!exists) {
          sub_mgr->CreateSubscription(GURL(cat.url));
        }
      }
    }
  }
  ClearFilteringLog();
  {
    auto& log_store = GetFilteringLogStore();
    base::AutoLock auto_lock(log_store.lock);
    log_store.paused = false;
  }
  auto& tracker = GetCatalogSyncTracker();
  tracker.last_mutation_at = base::TimeTicks::Now();
  BroadcastAdblockStateUpdated();
  InvalidateUserCosmeticCache();
  OmniTabHelper::RefreshUserCosmeticRulesForAllTabs();
  base::DictValue res = BuildStateSnapshotSync(
      tracker.cached_net_rules, tracker.cached_cos_rules,
      tracker.cached_regex_cnt);
  res.Set("reset", true);
  return res;
}

// static
bool OmniAdblockManager::IsYouTubeAdblockEnabled() {
  if (!g_browser_process || !g_browser_process->local_state()) {
    return true;
  }
  return g_browser_process->local_state()->GetBoolean(
      brave_shields::prefs::kOmniYouTubeAdblockEnabled);
}

// static
base::DictValue OmniAdblockManager::SetYouTubeAdblockEnabled(bool enabled) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    return err;
  }
  EnsureProvisioned();
  if (auto* custom_provider = GetCustomFiltersProvider()) {
    ManagedFilterState state =
        ParseManagedFilterState(custom_provider->GetCustomFilters());
    if (enabled && state.coop.yield_active) {
      // Explicit user re-enable overrides co-op auto-yield.
      state.coop.configured = false;
      state.coop.yield_active = false;
      custom_provider->UpdateCustomFilters(
          ComposeFullCustomFilters(enabled, state));
    }
  }
  SetYouTubeAdblockPrefOnly(enabled);
  auto& tracker = GetCatalogSyncTracker();
  tracker.last_mutation_at = base::TimeTicks::Now();
  if (auto* svc = (g_brave_browser_process &&
                   g_brave_browser_process->ad_block_service())
                      ? g_brave_browser_process->ad_block_service()
                      : nullptr) {
    OmniAdBlockCompileObserver::GetInstance()->EnsureAttached(svc);
  }
  base::DictValue res = BuildStateSnapshotSync(
      tracker.cached_net_rules, tracker.cached_cos_rules,
      tracker.cached_regex_cnt);
  res.Set("youtubeAdblockEnabled", enabled);
  return res;
}

// static
base::DictValue OmniAdblockManager::ToggleSubscription(const std::string& url,
                                                         bool enabled) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    return err;
  }
  EnsureProvisioned();
  std::string trimmed(base::TrimWhitespaceASCII(url, base::TRIM_ALL));
  if (base::StartsWith(trimmed, "component:", base::CompareCase::SENSITIVE)) {
    std::string uuid = trimmed.substr(std::string_view("component:").size());
    if (!uuid.empty() && g_brave_browser_process &&
        g_brave_browser_process->ad_block_service()) {
      if (auto* csm = g_brave_browser_process->ad_block_service()
                          ->component_service_manager()) {
        csm->EnableFilterList(uuid, enabled);
      }
    }
    auto& tracker = GetCatalogSyncTracker();
    tracker.last_mutation_at = base::TimeTicks::Now();
    BroadcastAdblockStateUpdated();
    return BuildStateSnapshotSync(tracker.cached_net_rules,
                                  tracker.cached_cos_rules,
                                  tracker.cached_regex_cnt);
  }
  GURL gurl(trimmed);
  if (!IsValidSubscriptionUrl(gurl)) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error", "Invalid subscription URL");
    return err;
  }
  auto* sub_mgr =
      (g_brave_browser_process && g_brave_browser_process->ad_block_service())
          ? g_brave_browser_process->ad_block_service()
                ->subscription_service_manager()
          : nullptr;
  if (!sub_mgr) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error", "AdBlock service unavailable");
    return err;
  }

  std::optional<bool> current_enabled;
  bool already_downloaded = false;
  for (const auto& s : sub_mgr->GetSubscriptions()) {
    if (s.subscription_url == gurl) {
      current_enabled = s.enabled;
      already_downloaded = !s.last_successful_update_attempt.is_null();
      break;
    }
  }
  if (!current_enabled.has_value()) {
    if (enabled) {
      sub_mgr->CreateSubscription(gurl);
      FetchSubscriptionDirectly(gurl, base::DoNothing());
    }
  } else if (*current_enabled != enabled) {
    sub_mgr->EnableSubscription(gurl, enabled);
    if (enabled && !already_downloaded) {
      FetchSubscriptionDirectly(gurl, base::DoNothing());
    }
  }
  auto& tracker = GetCatalogSyncTracker();
  tracker.last_mutation_at = base::TimeTicks::Now();
  if (auto* svc = g_brave_browser_process->ad_block_service()) {
    OmniAdBlockCompileObserver::GetInstance()->EnsureAttached(svc);
  }
  return BuildStateSnapshotSync(tracker.cached_net_rules,
                                tracker.cached_cos_rules,
                                tracker.cached_regex_cnt);
}

// static
base::DictValue OmniAdblockManager::AddSubscription(const std::string& url) {
  return AddSubscriptionWithTitle(url, "");
}

// static
base::DictValue OmniAdblockManager::AddSubscriptionWithTitle(
    const std::string& url,
    const std::string& title) {
  return AddSubscriptionWithMetadata(url, title, "");
}

// static
base::DictValue OmniAdblockManager::AddSubscriptionWithMetadata(
    const std::string& url,
    const std::string& title,
    const std::string& category) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    return err;
  }
  EnsureProvisioned();
  std::string trimmed(base::TrimWhitespaceASCII(url, base::TRIM_ALL));
  if (base::StartsWith(trimmed, "component:", base::CompareCase::SENSITIVE)) {
    return ToggleSubscription(trimmed, true);
  }
  GURL gurl(trimmed);
  if (!IsValidSubscriptionUrl(gurl)) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error",
            "Subscription URL must use https:// (or http://localhost)");
    return err;
  }
  auto* sub_mgr =
      (g_brave_browser_process && g_brave_browser_process->ad_block_service())
          ? g_brave_browser_process->ad_block_service()
                ->subscription_service_manager()
          : nullptr;
  if (!sub_mgr) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error", "AdBlock service unavailable");
    return err;
  }
  std::string clean_title(base::TrimWhitespaceASCII(title, base::TRIM_ALL));
  std::string clean_cat = NormalizeSubscriptionCategory(category);
  if (!clean_title.empty() || !clean_cat.empty()) {
    if (auto* custom_provider = GetCustomFiltersProvider()) {
      ManagedFilterState state =
          ParseManagedFilterState(custom_provider->GetCustomFilters());
      bool updated = false;
      if (!clean_title.empty()) {
        state.custom_titles[gurl.spec()] = clean_title;
        updated = true;
      }
      if (!clean_cat.empty()) {
        state.custom_categories[gurl.spec()] = clean_cat;
        updated = true;
      }
      if (updated) {
        custom_provider->UpdateCustomFilters(
            ComposeFullCustomFilters(IsYouTubeAdblockEnabled(), state));
      }
    }
  }
  std::optional<bool> current_enabled;
  for (const auto& s : sub_mgr->GetSubscriptions()) {
    if (s.subscription_url == gurl) {
      current_enabled = s.enabled;
      break;
    }
  }
  if (!current_enabled.has_value()) {
    sub_mgr->CreateSubscription(gurl);
  } else if (!*current_enabled) {
    sub_mgr->EnableSubscription(gurl, true);
  }
  FetchSubscriptionDirectly(gurl, base::DoNothing());
  auto& tracker = GetCatalogSyncTracker();
  tracker.last_mutation_at = base::TimeTicks::Now();
  OmniAdBlockCompileObserver::GetInstance()->EnsureAttached(
      g_brave_browser_process->ad_block_service());
  BroadcastAdblockStateUpdated();
  return BuildStateSnapshotSync(tracker.cached_net_rules,
                                tracker.cached_cos_rules,
                                tracker.cached_regex_cnt);
}

// static
base::DictValue OmniAdblockManager::DeleteSubscription(const std::string& url) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    return err;
  }
  EnsureProvisioned();
  GURL gurl(base::TrimWhitespaceASCII(url, base::TRIM_ALL));
  auto* sub_mgr =
      (g_brave_browser_process && g_brave_browser_process->ad_block_service())
          ? g_brave_browser_process->ad_block_service()
                ->subscription_service_manager()
          : nullptr;
  if (sub_mgr && gurl.is_valid()) {
    for (const auto& s : sub_mgr->GetSubscriptions()) {
      if (s.subscription_url == gurl) {
        sub_mgr->DeleteSubscription(gurl);
        break;
      }
    }
    if (auto* custom_provider = GetCustomFiltersProvider()) {
      ManagedFilterState state =
          ParseManagedFilterState(custom_provider->GetCustomFilters());
      const bool erased_title = state.custom_titles.erase(gurl.spec()) > 0;
      const bool erased_cat = state.custom_categories.erase(gurl.spec()) > 0;
      if (erased_title || erased_cat) {
        custom_provider->UpdateCustomFilters(
            ComposeFullCustomFilters(IsYouTubeAdblockEnabled(), state));
      }
    }
  }
  auto& tracker = GetCatalogSyncTracker();
  tracker.last_mutation_at = base::TimeTicks::Now();
  if (g_brave_browser_process && g_brave_browser_process->ad_block_service()) {
    OmniAdBlockCompileObserver::GetInstance()->EnsureAttached(
        g_brave_browser_process->ad_block_service());
  }
  BroadcastAdblockStateUpdated();
  return BuildStateSnapshotSync(tracker.cached_net_rules,
                                tracker.cached_cos_rules,
                                tracker.cached_regex_cnt);
}

// static
base::DictValue OmniAdblockManager::SaveUserCustomFilters(
    const std::string& user_rules) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    return err;
  }
  EnsureProvisioned();
  auto* custom_provider = GetCustomFiltersProvider();
  if (!custom_provider) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error", "Custom filters provider unavailable");
    return err;
  }

  ManagedFilterState state =
      ParseManagedFilterState(custom_provider->GetCustomFilters());
  // Preserve raw user input losslessly if transpilation alters any rule.
  std::string cleaned_raw = ParseManagedFilterState(user_rules).transpiled_user_filters;
  if (cleaned_raw.empty()) {
    cleaned_raw =
        std::string(base::TrimWhitespaceASCII(user_rules, base::TRIM_ALL));
  }
  TranspileResult tx = TranspileAdGuardRules(cleaned_raw);
  state.transpiled_user_filters = tx.transpiled_rules;
  if (cleaned_raw != tx.transpiled_rules) {
    state.raw_user_filters_override = cleaned_raw;
  } else {
    state.raw_user_filters_override.reset();
  }

  const std::string composed =
      ComposeFullCustomFilters(IsYouTubeAdblockEnabled(), state);
  const bool updated = custom_provider->UpdateCustomFilters(composed);
  InvalidateUserCosmeticCache();
  OmniTabHelper::RefreshUserCosmeticRulesForAllTabs();
  auto& tracker = GetCatalogSyncTracker();
  tracker.last_mutation_at = base::TimeTicks::Now();
  OmniAdBlockCompileObserver::GetInstance()->EnsureAttached(
      g_brave_browser_process->ad_block_service());
  base::DictValue res = BuildStateSnapshotSync(
      tracker.cached_net_rules, tracker.cached_cos_rules,
      tracker.cached_regex_cnt);
  res.Set("ok", updated);
  return res;
}

// static
base::DictValue OmniAdblockManager::AppendUserCustomRule(
    const std::string& rule) {
  std::string trimmed(base::TrimWhitespaceASCII(rule, base::TRIM_ALL));
  if (trimmed.empty()) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error", "Empty filter rule");
    return err;
  }
  EnsureProvisioned();
  std::vector<std::string> existing_lines;
  if (auto* custom_provider = GetCustomFiltersProvider()) {
    ManagedFilterState st =
        ParseManagedFilterState(custom_provider->GetCustomFilters());
    existing_lines = CollectMergedUserFilterLines(st);
  }
  bool already_present = false;
  for (const std::string& l : existing_lines) {
    if (l == trimmed) {
      already_present = true;
      break;
    }
  }
  if (!already_present) {
    existing_lines.push_back(trimmed);
  }
  return SaveUserCustomFilters(base::JoinString(existing_lines, "\n"));
}

// static
base::DictValue OmniAdblockManager::RemoveUserCustomRule(
    const std::string& rule) {
  std::string trimmed(base::TrimWhitespaceASCII(rule, base::TRIM_ALL));
  EnsureProvisioned();
  std::vector<std::string> existing_lines;
  if (auto* custom_provider = GetCustomFiltersProvider()) {
    ManagedFilterState st =
        ParseManagedFilterState(custom_provider->GetCustomFilters());
    existing_lines = CollectMergedUserFilterLines(st);
  }
  std::vector<std::string> kept;
  for (const std::string& l : existing_lines) {
    if (l != trimmed) {
      kept.push_back(l);
    }
  }
  return SaveUserCustomFilters(base::JoinString(kept, "\n"));
}

// static
std::string OmniAdblockManager::GetUserCosmeticCssForUrl(const GURL& url) {
  if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS()) {
    return std::string();
  }
  std::string host = NormalizeCosmeticDomainToken(url.host());
  if (host.empty()) {
    return std::string();
  }
  auto* custom_provider = GetCustomFiltersProvider();
  if (!custom_provider) {
    return std::string();
  }
  std::string raw_all = custom_provider->GetCustomFilters();
  UserCosmeticCacheStore& cache = GetUserCosmeticCacheStore();
  if (raw_all != cache.last_raw_filters) {
    ManagedFilterState st = ParseManagedFilterState(raw_all);
    cache.allowlist_inverted = st.allowlist_inverted;
    cache.allowlist_domains = st.allowlist_domains;
    cache.allowlist_inverted_domains = st.allowlist_inverted_domains;
    cache.rules = ParseUserCosmeticRulesFromState(st);
    cache.last_raw_filters = std::move(raw_all);
  }
  if (cache.allowlist_inverted) {
    bool in_inverted = false;
    for (const std::string& d : cache.allowlist_inverted_domains) {
      if (CosmeticHostMatchesDomain(host, d)) {
        in_inverted = true;
        break;
      }
    }
    if (!in_inverted) {
      return std::string();
    }
  } else {
    for (const std::string& d : cache.allowlist_domains) {
      if (CosmeticHostMatchesDomain(host, d)) {
        return std::string();
      }
    }
  }

  std::vector<std::string> include_order;
  std::set<std::string> include_seen;
  std::set<std::string> excluded_selectors;
  for (const ParsedUserCosmeticRule& r : cache.rules) {
    bool matches = r.domains.empty();
    if (!matches) {
      for (const std::string& d : r.domains) {
        if (CosmeticHostMatchesDomain(host, d)) {
          matches = true;
          break;
        }
      }
    }
    if (matches && !r.excluded.empty()) {
      for (const std::string& ex : r.excluded) {
        if (CosmeticHostMatchesDomain(host, ex)) {
          matches = false;
          break;
        }
      }
    }
    if (!matches) continue;
    if (r.is_exception) {
      excluded_selectors.insert(r.selector);
    } else if (include_seen.insert(r.selector).second) {
      include_order.push_back(r.selector);
    }
  }

  std::vector<std::string> active;
  active.reserve(include_order.size());
  for (const std::string& sel : include_order) {
    if (!excluded_selectors.contains(sel)) {
      active.push_back(sel);
    }
  }
  if (active.empty()) {
    return std::string();
  }
  return base::JoinString(active, ",\n") +
         "\n{ display: none !important; visibility: hidden !important; }";
}

// static
base::DictValue OmniAdblockManager::GetStealthState(Profile* profile) {
  EnsureProvisioned();
  StealthMeta meta;
  if (auto* custom_provider = GetCustomFiltersProvider()) {
    meta = ParseManagedFilterState(custom_provider->GetCustomFilters()).stealth;
  }
  if (!meta.explicitly_configured && profile) {
    if (PrefService* prefs = profile->GetPrefs()) {
      meta.send_gpc_and_dnt = prefs->GetBoolean(::prefs::kEnableDoNotTrack);
      meta.prevent_webrtc_leak =
          prefs->GetString(::prefs::kWebRTCIPHandlingPolicy) ==
          "disable_non_proxied_udp";
      meta.block_third_party_cookies =
          prefs->GetInteger(::prefs::kCookieControlsMode) ==
          static_cast<int>(
              content_settings::CookieControlsMode::kBlockThirdParty);
    }
    if (HostContentSettingsMap* map =
            HostContentSettingsMapFactory::GetForProfile(profile)) {
      meta.hide_referrer =
          map->GetDefaultContentSetting(ContentSettingsType::BRAVE_REFERRERS) ==
          CONTENT_SETTING_BLOCK;
    }
  }
  base::DictValue res = StealthMetaToDict(meta);
  res.Set("ok", true);
  return res;
}

// static
base::DictValue OmniAdblockManager::SetStealthState(
    Profile* profile,
    const base::DictValue& cfg) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    return err;
  }
  EnsureProvisioned();
  auto* custom_provider = GetCustomFiltersProvider();
  if (!custom_provider) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error", "Custom filters provider unavailable");
    return err;
  }

  ManagedFilterState state =
      ParseManagedFilterState(custom_provider->GetCustomFilters());
  StealthMeta& meta = state.stealth;
  meta.explicitly_configured = true;
  if (auto v = cfg.FindBool("enabled")) meta.enabled = *v;
  if (auto v = cfg.FindBool("stripTrackingParams"))
    meta.strip_tracking_params = *v;
  if (auto v = cfg.FindBool("hideSearchQueries")) meta.hide_search_queries = *v;
  if (auto v = cfg.FindBool("sendGpcAndDnt")) meta.send_gpc_and_dnt = *v;
  if (auto v = cfg.FindBool("blockThirdPartyAuth"))
    meta.block_third_party_auth = *v;
  if (auto v = cfg.FindBool("blockThirdPartyCookies"))
    meta.block_third_party_cookies = *v;
  if (auto v = cfg.FindInt("thirdPartyCookieTtlMins"))
    meta.third_party_cookie_ttl_mins = std::clamp(*v, 0, 525600);
  if (auto v = cfg.FindBool("blockFirstPartyCookies"))
    meta.block_first_party_cookies = *v;
  if (auto v = cfg.FindInt("firstPartyCookieTtlMins"))
    meta.first_party_cookie_ttl_mins = std::clamp(*v, 0, 525600);
  if (auto v = cfg.FindBool("disableThirdPartyCache"))
    meta.disable_third_party_cache = *v;
  if (auto v = cfg.FindBool("hideReferrer")) meta.hide_referrer = *v;
  if (auto v = cfg.FindBool("preventWebRtcLeak")) meta.prevent_webrtc_leak = *v;
  if (auto v = cfg.FindBool("blockPushApi")) meta.block_push_api = *v;
  if (auto v = cfg.FindBool("blockLocationApi")) meta.block_location_api = *v;
  if (auto v = cfg.FindBool("hideUserAgent")) meta.hide_user_agent = *v;
  if (const std::string* ua = cfg.FindString("customUserAgent")) {
    meta.custom_user_agent =
        std::string(base::TrimWhitespaceASCII(*ua, base::TRIM_ALL));
  }

  custom_provider->UpdateCustomFilters(
      ComposeFullCustomFilters(IsYouTubeAdblockEnabled(), state));
  ApplyStealthToProfile(profile, meta);

  GetCatalogSyncTracker().last_mutation_at = base::TimeTicks::Now();
  BroadcastAdblockStateUpdated();
  base::DictValue res = StealthMetaToDict(meta);
  res.Set("ok", true);
  return res;
}

// static
base::DictValue OmniAdblockManager::GetAllowlistState() {
  EnsureProvisioned();
  ManagedFilterState state;
  if (auto* custom_provider = GetCustomFiltersProvider()) {
    state = ParseManagedFilterState(custom_provider->GetCustomFilters());
  }
  const std::vector<std::string>& active_list =
      state.allowlist_inverted ? state.allowlist_inverted_domains
                               : state.allowlist_domains;
  base::ListValue domains_out;
  base::ListValue rules_out;
  for (const std::string& d : active_list) {
    domains_out.Append(d);
    rules_out.Append("@@||" + d + "^$document");
  }
  base::ListValue normal_out;
  for (const std::string& d : state.allowlist_domains) {
    normal_out.Append(d);
  }
  base::ListValue inv_out;
  for (const std::string& d : state.allowlist_inverted_domains) {
    inv_out.Append(d);
  }
  base::DictValue res;
  res.Set("ok", true);
  res.Set("inverted", state.allowlist_inverted);
  res.Set("allowlistInverted", state.allowlist_inverted);
  res.Set("count", static_cast<int>(active_list.size()));
  res.Set("domains", std::move(domains_out));
  res.Set("normalDomains", std::move(normal_out));
  res.Set("invertedDomains", inv_out.Clone());
  res.Set("allowlistInvertedDomains", std::move(inv_out));
  res.Set("rules", std::move(rules_out));
  return res;
}

// static
base::DictValue OmniAdblockManager::AddAllowlistDomain(
    Profile* profile,
    const std::string& domain) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    return err;
  }
  EnsureProvisioned();
  std::string norm = NormalizeAllowlistDomain(domain);
  if (norm.empty()) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error", "Invalid domain");
    return err;
  }
  auto* custom_provider = GetCustomFiltersProvider();
  if (!custom_provider) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error", "Custom filters provider unavailable");
    return err;
  }
  ManagedFilterState state =
      ParseManagedFilterState(custom_provider->GetCustomFilters());
  std::vector<std::string>& target =
      state.allowlist_inverted ? state.allowlist_inverted_domains
                               : state.allowlist_domains;
  if (std::find(target.begin(), target.end(), norm) == target.end()) {
    target.push_back(norm);
    custom_provider->UpdateCustomFilters(
        ComposeFullCustomFilters(IsYouTubeAdblockEnabled(), state));
    GetCatalogSyncTracker().last_mutation_at = base::TimeTicks::Now();
  }
  if (!state.allowlist_inverted) {
    ApplyAllowlistDomainToShields(profile, norm, true);
  }
  InvalidateUserCosmeticCache();
  OmniTabHelper::RefreshUserCosmeticRulesForAllTabs();
  BroadcastAdblockStateUpdated();

  base::DictValue res = GetAllowlistState();
  res.Set("domain", norm);
  res.Set("allowlisted", true);
  return res;
}

// static
base::DictValue OmniAdblockManager::AddAllowlistDomainsBulk(
    Profile* profile,
    const std::string& domains_text) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    return err;
  }
  EnsureProvisioned();
  auto* custom_provider = GetCustomFiltersProvider();
  if (!custom_provider) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error", "Custom filters provider unavailable");
    return err;
  }
  std::vector<std::string> tokens = base::SplitString(
      domains_text, "\r\n,;\t ", base::TRIM_WHITESPACE, base::SPLIT_WANT_NONEMPTY);
  ManagedFilterState state =
      ParseManagedFilterState(custom_provider->GetCustomFilters());
  std::vector<std::string>& target =
      state.allowlist_inverted ? state.allowlist_inverted_domains
                               : state.allowlist_domains;
  int added = 0;
  for (const std::string& tok : tokens) {
    std::string norm = NormalizeAllowlistDomain(tok);
    if (!norm.empty() &&
        std::find(target.begin(), target.end(), norm) == target.end()) {
      target.push_back(norm);
      if (!state.allowlist_inverted) {
        ApplyAllowlistDomainToShields(profile, norm, true);
      }
      added++;
    }
  }
  if (added > 0) {
    custom_provider->UpdateCustomFilters(
        ComposeFullCustomFilters(IsYouTubeAdblockEnabled(), state));
    GetCatalogSyncTracker().last_mutation_at = base::TimeTicks::Now();
    InvalidateUserCosmeticCache();
    OmniTabHelper::RefreshUserCosmeticRulesForAllTabs();
    BroadcastAdblockStateUpdated();
  }
  base::DictValue res = GetAllowlistState();
  res.Set("addedCount", added);
  return res;
}

// static
base::DictValue OmniAdblockManager::RemoveAllowlistDomain(
    Profile* profile,
    const std::string& domain) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    return err;
  }
  EnsureProvisioned();
  std::string norm = NormalizeAllowlistDomain(domain);
  if (norm.empty()) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error", "Invalid domain");
    return err;
  }
  auto* custom_provider = GetCustomFiltersProvider();
  if (!custom_provider) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error", "Custom filters provider unavailable");
    return err;
  }
  ManagedFilterState state =
      ParseManagedFilterState(custom_provider->GetCustomFilters());
  std::vector<std::string>& target =
      state.allowlist_inverted ? state.allowlist_inverted_domains
                               : state.allowlist_domains;
  auto it = std::remove(target.begin(), target.end(), norm);
  if (it != target.end()) {
    target.erase(it, target.end());
    custom_provider->UpdateCustomFilters(
        ComposeFullCustomFilters(IsYouTubeAdblockEnabled(), state));
    GetCatalogSyncTracker().last_mutation_at = base::TimeTicks::Now();
  }
  if (!state.allowlist_inverted) {
    ApplyAllowlistDomainToShields(profile, norm, false);
  }
  InvalidateUserCosmeticCache();
  OmniTabHelper::RefreshUserCosmeticRulesForAllTabs();
  BroadcastAdblockStateUpdated();

  base::DictValue res = GetAllowlistState();
  res.Set("domain", norm);
  res.Set("allowlisted", false);
  return res;
}

// static
base::DictValue OmniAdblockManager::SetAllowlistInverted(Profile* profile,
                                                         bool inverted) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    return err;
  }
  EnsureProvisioned();
  if (auto* custom_provider = GetCustomFiltersProvider()) {
    ManagedFilterState state =
        ParseManagedFilterState(custom_provider->GetCustomFilters());
    if (state.allowlist_inverted != inverted) {
      for (const std::string& dom : state.allowlist_domains) {
        ApplyAllowlistDomainToShields(profile, dom, !inverted);
      }
      state.allowlist_inverted = inverted;
      custom_provider->UpdateCustomFilters(
          ComposeFullCustomFilters(IsYouTubeAdblockEnabled(), state));
      GetCatalogSyncTracker().last_mutation_at = base::TimeTicks::Now();
      InvalidateUserCosmeticCache();
      OmniTabHelper::RefreshUserCosmeticRulesForAllTabs();
      BroadcastAdblockStateUpdated();
    }
  }
  return GetAllowlistState();
}

// static
base::DictValue OmniAdblockManager::ClearAllowlist(Profile* profile) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    return err;
  }
  EnsureProvisioned();
  if (auto* custom_provider = GetCustomFiltersProvider()) {
    ManagedFilterState state =
        ParseManagedFilterState(custom_provider->GetCustomFilters());
    if (state.allowlist_inverted) {
      state.allowlist_inverted_domains.clear();
    } else {
      for (const std::string& dom : state.allowlist_domains) {
        ApplyAllowlistDomainToShields(profile, dom, false);
      }
      state.allowlist_domains.clear();
    }
    custom_provider->UpdateCustomFilters(
        ComposeFullCustomFilters(IsYouTubeAdblockEnabled(), state));
    GetCatalogSyncTracker().last_mutation_at = base::TimeTicks::Now();
    InvalidateUserCosmeticCache();
    OmniTabHelper::RefreshUserCosmeticRulesForAllTabs();
    BroadcastAdblockStateUpdated();
  }
  return GetAllowlistState();
}

// static
base::DictValue OmniAdblockManager::ToggleSiteAllowlist(
    Profile* profile,
    const std::string& host,
    std::optional<bool> force_enabled) {
  std::string norm = NormalizeAllowlistDomain(host);
  if (norm.empty()) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error", "Invalid site host");
    return err;
  }
  EnsureProvisioned();
  bool currently_allowlisted = false;
  if (auto* custom_provider = GetCustomFiltersProvider()) {
    ManagedFilterState state =
        ParseManagedFilterState(custom_provider->GetCustomFilters());
    currently_allowlisted =
        std::find(state.allowlist_domains.begin(),
                  state.allowlist_domains.end(),
                  norm) != state.allowlist_domains.end();
  }
  if (!currently_allowlisted && profile) {
    if (HostContentSettingsMap* map =
            HostContentSettingsMapFactory::GetForProfile(profile)) {
      currently_allowlisted = !brave_shields::IsBraveShieldsEnabled(
          map, GURL("https://" + norm + "/"));
    }
  }
  const bool next_allowlisted =
      force_enabled.has_value() ? *force_enabled : !currently_allowlisted;
  base::DictValue res = next_allowlisted
                            ? AddAllowlistDomain(profile, norm)
                            : RemoveAllowlistDomain(profile, norm);
  res.Set("host", norm);
  res.Set("shieldsEnabled", !next_allowlisted);
  return res;
}

// static
base::DictValue OmniAdblockManager::RecordFilteringLogEntry(
    const std::string& tab_id,
    const std::string& page_host,
    const std::string& request_url,
    const std::string& request_host,
    const std::string& category,
    const std::string& action) {
  auto& store = GetFilteringLogStore();
  base::AutoLock auto_lock(store.lock);
  if (store.paused) {
    return base::DictValue();
  }
  const std::string p_host = base::ToLowerASCII(page_host);
  const std::string r_host = base::ToLowerASCII(request_host);
  const bool third_party =
      !p_host.empty() && !r_host.empty() && p_host != r_host &&
      !base::EndsWith(r_host, "." + p_host) &&
      !base::EndsWith(p_host, "." + r_host);

  base::DictValue entry;
  entry.Set("id", "log_" + base::NumberToString(store.next_id++));
  entry.Set("timestamp", base::Time::Now().InMillisecondsFSinceUnixEpoch());
  entry.Set("tabId", tab_id);
  entry.Set("pageHost", page_host);
  entry.Set("requestUrl", request_url);
  entry.Set("requestHost", request_host);
  entry.Set("category", category);
  entry.Set("action", action);
  entry.Set("thirdParty", third_party);

  base::DictValue ret = entry.Clone();
  store.entries.push_back(std::move(entry));
  while (store.entries.size() > kMaxFilteringLogEntries) {
    store.entries.pop_front();
  }
  return ret;
}

// static
base::DictValue OmniAdblockManager::GetFilteringLog() {
  auto& store = GetFilteringLogStore();
  base::AutoLock auto_lock(store.lock);
  base::ListValue entries_out;
  for (auto it = store.entries.rbegin(); it != store.entries.rend(); ++it) {
    entries_out.Append(it->Clone());
  }
  base::DictValue res;
  res.Set("ok", true);
  res.Set("paused", store.paused);
  res.Set("count", static_cast<int>(entries_out.size()));
  res.Set("entries", std::move(entries_out));
  return res;
}

// static
base::DictValue OmniAdblockManager::ClearFilteringLog() {
  auto& store = GetFilteringLogStore();
  base::AutoLock auto_lock(store.lock);
  store.entries.clear();
  base::DictValue res;
  res.Set("ok", true);
  res.Set("paused", store.paused);
  res.Set("count", 0);
  res.Set("entries", base::ListValue());
  return res;
}

// static
base::DictValue OmniAdblockManager::SetFilteringLogPaused(bool paused) {
  {
    auto& store = GetFilteringLogStore();
    base::AutoLock auto_lock(store.lock);
    store.paused = paused;
  }
  if (auto* custom_provider = GetCustomFiltersProvider()) {
    ManagedFilterState state =
        ParseManagedFilterState(custom_provider->GetCustomFilters());
    state.general.explicitly_configured = true;
    state.general.filtering_log_paused = paused;
    custom_provider->UpdateCustomFilters(
        ComposeFullCustomFilters(IsYouTubeAdblockEnabled(), state));
  }
  BroadcastAdblockStateUpdated();
  return GetFilteringLog();
}

// static
bool OmniAdblockManager::IsAdGuardExtensionDetected() {
  return GetCatalogSyncTracker().adguard_ext_detected;
}

// static
bool OmniAdblockManager::IsAdGuardExtensionEnabled() {
  return GetCatalogSyncTracker().adguard_ext_enabled;
}

// static
bool OmniAdblockManager::IsAdGuardExtensionCoopEnabled() {
  const auto& tracker = GetCatalogSyncTracker();
  if (!tracker.adguard_ext_enabled) {
    return false;
  }
  if (auto* custom_provider = GetCustomFiltersProvider()) {
    ManagedFilterState st =
        ParseManagedFilterState(custom_provider->GetCustomFilters());
    return st.coop.configured.value_or(true);
  }
  return true;
}

// static
void OmniAdblockManager::SyncExtensionCoopState(bool adguard_ext_detected,
                                                bool adguard_ext_enabled) {
  auto& tracker = GetCatalogSyncTracker();
  tracker.adguard_ext_detected = adguard_ext_detected;
  tracker.adguard_ext_enabled = adguard_ext_enabled;
  if (tracker.shutting_down) {
    return;
  }
  auto* custom_provider = GetCustomFiltersProvider();
  if (!custom_provider) {
    return;
  }
  ManagedFilterState state =
      ParseManagedFilterState(custom_provider->GetCustomFilters());
  const bool want_yield =
      adguard_ext_enabled && state.coop.configured.value_or(true);

  if (want_yield && !state.coop.yield_active) {
    state.coop.yt_before_coop = IsYouTubeAdblockEnabled();
    state.coop.yield_active = true;
    custom_provider->UpdateCustomFilters(ComposeFullCustomFilters(
        state.coop.yt_before_coop ? false : IsYouTubeAdblockEnabled(), state));
    if (state.coop.yt_before_coop) {
      SetYouTubeAdblockPrefOnly(false);
    }
  } else if (!want_yield && state.coop.yield_active) {
    const bool restore_yt = state.coop.yt_before_coop;
    state.coop.yield_active = false;
    custom_provider->UpdateCustomFilters(
        ComposeFullCustomFilters(restore_yt, state));
    SetYouTubeAdblockPrefOnly(restore_yt);
  }
}

// static
base::DictValue OmniAdblockManager::SetExtensionCoopConfigured(
    bool enabled,
    bool adguard_ext_detected,
    bool adguard_ext_enabled) {
  EnsureProvisioned();
  auto& tracker = GetCatalogSyncTracker();
  tracker.adguard_ext_detected = adguard_ext_detected;
  tracker.adguard_ext_enabled = adguard_ext_enabled;

  if (auto* custom_provider = GetCustomFiltersProvider()) {
    ManagedFilterState state =
        ParseManagedFilterState(custom_provider->GetCustomFilters());
    state.coop.configured = enabled;
    custom_provider->UpdateCustomFilters(
        ComposeFullCustomFilters(IsYouTubeAdblockEnabled(), state));
  }
  SyncExtensionCoopState(adguard_ext_detected, adguard_ext_enabled);

  base::DictValue res;
  res.Set("ok", true);
  res.Set("configured", enabled);
  res.Set("adguardExtensionDetected", tracker.adguard_ext_detected);
  res.Set("adguardExtensionEnabled", tracker.adguard_ext_enabled);
  res.Set("adguardExtensionCoop", IsAdGuardExtensionCoopEnabled());
  res.Set("youtubeAdblockEnabled", IsYouTubeAdblockEnabled());
  return res;
}

// static
base::DictValue OmniAdblockManager::ExportConfig(Profile* profile,
                                                 const std::string& format,
                                                 const std::string& scope) {
  EnsureProvisioned();
  std::string fmt = base::ToLowerASCII(
      base::TrimWhitespaceASCII(format, base::TRIM_ALL));
  if (fmt != "txt") {
    fmt = "json";
  }
  std::string sc = base::ToLowerASCII(
      base::TrimWhitespaceASCII(scope, base::TRIM_ALL));

  ManagedFilterState state;
  if (auto* custom_provider = GetCustomFiltersProvider()) {
    state = ParseManagedFilterState(custom_provider->GetCustomFilters());
  }
  const std::string raw_user =
      state.raw_user_filters_override.has_value()
          ? *state.raw_user_filters_override
          : state.transpiled_user_filters;

  if (fmt == "txt") {
    std::vector<std::string> lines;
    std::string fname = "omni-adguard-rules.txt";
    if (sc == "user-rules") {
      fname = "omni-adguard-user-rules.txt";
      if (!raw_user.empty()) {
        lines.push_back(raw_user);
      }
    } else if (sc == "allowlist") {
      fname = "omni-adguard-allowlist.txt";
      const std::vector<std::string>& doms =
          state.allowlist_inverted ? state.allowlist_inverted_domains
                                   : state.allowlist_domains;
      for (const std::string& dom : doms) {
        lines.push_back(dom);
      }
    } else {
      lines.push_back("! Omni AdGuard Filter Rules Export");
      if (!raw_user.empty()) {
        lines.push_back(raw_user);
      }
      for (const std::string& dom : state.allowlist_domains) {
        lines.push_back("@@||" + dom + "^$document");
      }
    }
    base::DictValue res;
    res.Set("ok", true);
    res.Set("format", "txt");
    res.Set("filename", fname);
    res.Set("content",
            lines.empty() ? "" : (base::JoinString(lines, "\n") + "\n"));
    return res;
  }

  base::ListValue enabled_filter_ids;
  base::ListValue custom_filters_list;
  if (g_brave_browser_process && g_brave_browser_process->ad_block_service()) {
    if (auto* sub_mgr = g_brave_browser_process->ad_block_service()
                            ->subscription_service_manager()) {
      for (const auto& s : sub_mgr->GetSubscriptions()) {
        const std::string spec = s.subscription_url.spec();
        const AdGuardCatalogItem* cat = FindCatalogItemByUrl(spec);
        if (cat && cat->filter_id > 0) {
          if (s.enabled) {
            enabled_filter_ids.Append(cat->filter_id);
          }
        } else {
          std::string custom_t;
          if (auto it = state.custom_titles.find(spec);
              it != state.custom_titles.end()) {
            custom_t = it->second;
          }
          std::string custom_cat;
          if (auto it = state.custom_categories.find(spec);
              it != state.custom_categories.end()) {
            custom_cat = NormalizeSubscriptionCategory(it->second);
          }
          base::DictValue cf;
          cf.Set("customUrl", spec);
          cf.Set("title",
                 cat ? cat->name
                     : (!custom_t.empty()
                            ? custom_t
                            : (s.title && !s.title->empty() ? *s.title
                                                            : spec)));
          if (!custom_cat.empty()) {
            cf.Set("category", custom_cat);
          }
          cf.Set("enabled", s.enabled);
          custom_filters_list.Append(std::move(cf));
        }
      }
    }
  }

  base::DictValue user_filter_dict;
  user_filter_dict.Set("enabled", true);
  user_filter_dict.Set("rules", raw_user);
  user_filter_dict.Set("disabled-rules", "");

  base::ListValue wl_domains;
  for (const std::string& dom : state.allowlist_domains) {
    wl_domains.Append(dom);
  }
  base::ListValue inv_domains;
  for (const std::string& dom : state.allowlist_inverted_domains) {
    inv_domains.Append(dom);
  }
  base::DictValue whitelist_dict;
  whitelist_dict.Set("enabled", true);
  whitelist_dict.Set("inverted", state.allowlist_inverted);
  whitelist_dict.Set("domains", std::move(wl_domains));
  whitelist_dict.Set("inverted-domains", std::move(inv_domains));

  base::DictValue filters_dict;
  filters_dict.Set("enabled-filters", std::move(enabled_filter_ids));
  filters_dict.Set("custom-filters", std::move(custom_filters_list));
  filters_dict.Set("user-filter", std::move(user_filter_dict));
  filters_dict.Set("whitelist", std::move(whitelist_dict));

  base::DictValue live_stealth = GetStealthState(profile);
  const bool st_enabled = live_stealth.FindBool("enabled").value_or(false);
  const bool st_strip =
      live_stealth.FindBool("stripTrackingParams").value_or(true);
  const bool st_ref = live_stealth.FindBool("hideReferrer").value_or(false);
  const bool st_dnt = live_stealth.FindBool("sendGpcAndDnt").value_or(false);
  const bool st_webrtc =
      live_stealth.FindBool("preventWebRtcLeak").value_or(false);
  const bool st_cookies =
      live_stealth.FindBool("blockThirdPartyCookies").value_or(false);

  base::DictValue stealth_dict = std::move(live_stealth);
  stealth_dict.Remove("ok");
  stealth_dict.Set("stealth_disable_stealth_mode", !st_enabled);
  stealth_dict.Set("stealth-strip-url", st_strip);
  stealth_dict.Set("stealth-hide-referrer", st_ref);
  stealth_dict.Set("stealth-send-do-not-track", st_dnt);
  stealth_dict.Set("stealth-block-webrtc", st_webrtc);
  stealth_dict.Set("stealth-block-third-party-cookies", st_cookies);

  base::DictValue general_dict = GeneralMetaToDict(state.general);
  general_dict.Set("youtubeAdblockEnabled", IsYouTubeAdblockEnabled());

  base::DictValue root;
  root.Set("protocol-version", "1.0");
  root.Set("general", std::move(general_dict));
  root.Set("filters", std::move(filters_dict));
  root.Set("stealth", std::move(stealth_dict));

  std::string serialized;
  base::JSONWriter::WriteWithOptions(
      root, base::JSONWriter::OPTIONS_PRETTY_PRINT, &serialized);

  base::DictValue res;
  res.Set("ok", true);
  res.Set("format", "json");
  res.Set("filename", "omni-adguard-config.json");
  res.Set("content", std::move(serialized));
  res.Set("config", std::move(root));
  return res;
}

// static
base::DictValue OmniAdblockManager::ImportConfig(Profile* profile,
                                                 const std::string& content,
                                                 const std::string& format) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    return err;
  }
  EnsureProvisioned();
  std::string trimmed(base::TrimWhitespaceASCII(content, base::TRIM_ALL));
  if (trimmed.empty()) {
    base::DictValue err;
    err.Set("ok", false);
    err.Set("error", "Empty configuration content");
    return err;
  }

  int imported_filters = 0;
  int imported_rules_count = 0;
  int imported_allowlist_count = 0;
  std::string detected_format = "txt";

  std::optional<base::DictValue> parsed_json;
  if (base::ToLowerASCII(format) != "txt") {
    parsed_json = base::JSONReader::ReadDict(
        trimmed, base::JSON_PARSE_CHROMIUM_EXTENSIONS);
  }

  if (parsed_json) {
    detected_format = "json";
    const base::DictValue* filters = parsed_json->FindDict("filters");

    // 1. Enabled built-in AdGuard filter IDs
    if (filters) {
      if (const base::ListValue* enabled_ids =
              filters->FindList("enabled-filters")) {
        std::set<int> id_set;
        for (const base::Value& v : *enabled_ids) {
          if (v.is_int()) {
            id_set.insert(v.GetInt());
          }
        }
        for (int fid : id_set) {
          if (const AdGuardCatalogItem* cat = FindCatalogItemByFilterId(fid)) {
            ToggleSubscription(cat->url, true);
            imported_filters++;
          }
        }
        if (!id_set.empty()) {
          if (auto* svc = g_brave_browser_process
                              ? g_brave_browser_process->ad_block_service()
                              : nullptr) {
            if (auto* sub_mgr = svc->subscription_service_manager()) {
              for (const auto& s : sub_mgr->GetSubscriptions()) {
                if (const AdGuardCatalogItem* cat =
                        FindCatalogItemByUrl(s.subscription_url.spec())) {
                  if (cat->filter_id > 0 && !id_set.contains(cat->filter_id) &&
                      s.enabled) {
                    sub_mgr->EnableSubscription(s.subscription_url, false);
                  }
                }
              }
            }
          }
        }
      }

      if (const base::ListValue* custom_list =
              filters->FindList("custom-filters")) {
        for (const base::Value& v : *custom_list) {
          const base::DictValue* cd = v.GetIfDict();
          if (!cd) continue;
          const std::string* u = cd->FindString("customUrl");
          if (!u) u = cd->FindString("url");
          if (!u || u->empty()) continue;
          const std::string* custom_title_str = cd->FindString("title");
          const std::string* custom_cat_str = cd->FindString("category");
          bool en = cd->FindBool("enabled").value_or(true);
          if (en) {
            AddSubscriptionWithMetadata(
                *u, custom_title_str ? *custom_title_str : "",
                custom_cat_str ? *custom_cat_str : "");
            imported_filters++;
          } else {
            GURL gurl(*u);
            if (IsValidSubscriptionUrl(gurl)) {
              if ((custom_title_str && !custom_title_str->empty()) ||
                  (custom_cat_str && !custom_cat_str->empty())) {
                AddSubscriptionWithMetadata(
                    *u, custom_title_str ? *custom_title_str : "",
                    custom_cat_str ? *custom_cat_str : "");
              }
              ToggleSubscription(*u, false);
            }
          }
        }
      }
    }

    // 2. User filter rules
    const base::DictValue* user_filter =
        filters ? filters->FindDict("user-filter")
                : parsed_json->FindDict("user-filter");
    if (!user_filter) {
      user_filter = parsed_json->FindDict("user-filter");
    }
    if (user_filter) {
      std::string rules_str;
      if (const std::string* rs = user_filter->FindString("rules")) {
        rules_str = *rs;
      } else if (const base::ListValue* rl = user_filter->FindList("rules")) {
        std::vector<std::string> parts;
        for (const base::Value& v : *rl) {
          if (v.is_string()) parts.push_back(v.GetString());
        }
        rules_str = base::JoinString(parts, "\n");
      }
      base::DictValue saved = SaveUserCustomFilters(rules_str);
      imported_rules_count = saved.FindInt("transpiledRuleCount").value_or(0);
    }

    // 3. Whitelist domains
    const base::DictValue* whitelist =
        filters ? filters->FindDict("whitelist")
                : parsed_json->FindDict("whitelist");
    if (!whitelist) {
      whitelist = parsed_json->FindDict("whitelist");
    }
    if (whitelist) {
      if (auto inv_flag = whitelist->FindBool("inverted")) {
        SetAllowlistInverted(profile, *inv_flag);
      }
      if (const base::ListValue* inv_domains =
              whitelist->FindList("inverted-domains")) {
        if (auto* custom_provider = GetCustomFiltersProvider()) {
          ManagedFilterState st =
              ParseManagedFilterState(custom_provider->GetCustomFilters());
          st.allowlist_inverted_domains.clear();
          for (const base::Value& dv : *inv_domains) {
            if (!dv.is_string()) continue;
            std::string norm = NormalizeAllowlistDomain(dv.GetString());
            if (!norm.empty()) {
              st.allowlist_inverted_domains.push_back(norm);
            }
          }
          custom_provider->UpdateCustomFilters(
              ComposeFullCustomFilters(IsYouTubeAdblockEnabled(), st));
        }
      }
      if (const base::ListValue* domains = whitelist->FindList("domains")) {
        if (auto* custom_provider = GetCustomFiltersProvider()) {
          ManagedFilterState st =
              ParseManagedFilterState(custom_provider->GetCustomFilters());
          // Clear previous Shields allowlist for replaced domains.
          for (const std::string& old_dom : st.allowlist_domains) {
            ApplyAllowlistDomainToShields(profile, old_dom, false);
          }
          st.allowlist_domains.clear();
          for (const base::Value& dv : *domains) {
            if (!dv.is_string()) continue;
            std::string norm = NormalizeAllowlistDomain(dv.GetString());
            if (!norm.empty() &&
                std::find(st.allowlist_domains.begin(),
                          st.allowlist_domains.end(),
                          norm) == st.allowlist_domains.end()) {
              st.allowlist_domains.push_back(norm);
              ApplyAllowlistDomainToShields(profile, norm, true);
              imported_allowlist_count++;
            }
          }
          custom_provider->UpdateCustomFilters(
              ComposeFullCustomFilters(IsYouTubeAdblockEnabled(), st));
          InvalidateUserCosmeticCache();
          OmniTabHelper::RefreshUserCosmeticRulesForAllTabs();
        }
      }
    }

    // 4. Stealth settings
    if (const base::DictValue* stealth = parsed_json->FindDict("stealth")) {
      base::DictValue cfg;
      if (auto v = stealth->FindBool("stealth_disable_stealth_mode")) {
        cfg.Set("enabled", !*v);
      } else if (auto v2 = stealth->FindBool("enabled")) {
        cfg.Set("enabled", *v2);
      }
      if (auto v = stealth->FindBool("stealth-strip-url")) {
        cfg.Set("stripTrackingParams", *v);
      } else if (auto v2 = stealth->FindBool("stripTrackingParams")) {
        cfg.Set("stripTrackingParams", *v2);
      }
      if (auto v = stealth->FindBool("stealth-hide-referrer")) {
        cfg.Set("hideReferrer", *v);
      } else if (auto v2 = stealth->FindBool("hideReferrer")) {
        cfg.Set("hideReferrer", *v2);
      }
      if (auto v = stealth->FindBool("stealth-send-do-not-track")) {
        cfg.Set("sendGpcAndDnt", *v);
      } else if (auto v2 = stealth->FindBool("sendGpcAndDnt")) {
        cfg.Set("sendGpcAndDnt", *v2);
      }
      if (auto v = stealth->FindBool("stealth-block-webrtc")) {
        cfg.Set("preventWebRtcLeak", *v);
      } else if (auto v2 = stealth->FindBool("preventWebRtcLeak")) {
        cfg.Set("preventWebRtcLeak", *v2);
      }
      if (auto v = stealth->FindBool("stealth-block-third-party-cookies")) {
        cfg.Set("blockThirdPartyCookies", *v);
      } else if (auto v2 = stealth->FindBool("blockThirdPartyCookies")) {
        cfg.Set("blockThirdPartyCookies", *v2);
      }
      for (const char* k :
           {"hideSearchQueries", "blockThirdPartyAuth", "blockFirstPartyCookies",
            "disableThirdPartyCache", "blockPushApi", "blockLocationApi",
            "hideUserAgent"}) {
        if (auto v = stealth->FindBool(k)) {
          cfg.Set(k, *v);
        }
      }
      for (const char* ik :
           {"thirdPartyCookieTtlMins", "firstPartyCookieTtlMins"}) {
        if (auto v = stealth->FindInt(ik)) {
          cfg.Set(ik, *v);
        }
      }
      if (const std::string* ua = stealth->FindString("customUserAgent")) {
        cfg.Set("customUserAgent", *ua);
      }
      if (!cfg.empty()) {
        SetStealthState(profile, cfg);
      }
    }

    if (const base::DictValue* gen = parsed_json->FindDict("general")) {
      SetGeneralSettings(profile, *gen);
      if (auto yt = gen->FindBool("youtubeAdblockEnabled")) {
        SetYouTubeAdblockEnabled(*yt);
      }
    }
  } else {
    // Plain text .txt rule list import.
    std::string norm_txt = trimmed;
    base::ReplaceSubstringsAfterOffset(&norm_txt, 0, "\r\n", "\n");
    std::vector<std::string> lines = base::SplitString(
        norm_txt, "\n", base::KEEP_WHITESPACE, base::SPLIT_WANT_ALL);
    std::vector<std::string> rule_lines;
    for (const std::string& l : lines) {
      std::string lt(base::TrimWhitespaceASCII(l, base::TRIM_ALL));
      if (base::StartsWith(lt, "@@||") &&
          lt.find("$document") != std::string::npos) {
        std::string dom = NormalizeAllowlistDomain(lt);
        if (!dom.empty()) {
          AddAllowlistDomain(profile, dom);
          imported_allowlist_count++;
          continue;
        }
      }
      rule_lines.push_back(l);
    }
    base::DictValue saved =
        SaveUserCustomFilters(base::JoinString(rule_lines, "\n"));
    imported_rules_count = saved.FindInt("transpiledRuleCount").value_or(0);
  }

  auto& tracker = GetCatalogSyncTracker();
  tracker.last_mutation_at = base::TimeTicks::Now();
  base::DictValue state = BuildStateSnapshotSync(
      tracker.cached_net_rules, tracker.cached_cos_rules,
      tracker.cached_regex_cnt);
  base::DictValue res;
  res.Set("ok", true);
  res.Set("format", detected_format);
  res.Set("importedFilters", imported_filters);
  res.Set("importedRulesCount", imported_rules_count);
  res.Set("importedAllowlistCount", imported_allowlist_count);
  res.Set("state", std::move(state));
  return res;
}

// static
void OmniAdblockManager::GetStateAsync(
    base::OnceCallback<void(base::DictValue)> callback) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    std::move(callback).Run(std::move(err));
    return;
  }
  EnsureProvisioned();
  brave_shields::AdBlockService* service =
      g_brave_browser_process ? g_brave_browser_process->ad_block_service()
                              : nullptr;
  if (!service) {
    std::move(callback).Run(BuildStateSnapshotSync(0, 0, 0));
    return;
  }
  OmniAdBlockCompileObserver::GetInstance()->EnsureAttached(service);
  auto& tracker = GetCatalogSyncTracker();
  if (tracker.cached_net_rules > 0 && !tracker.last_mutation_at.is_null() &&
      (base::TimeTicks::Now() - tracker.last_mutation_at) <
          base::Seconds(15)) {
    std::move(callback).Run(BuildStateSnapshotSync(
        tracker.cached_net_rules, tracker.cached_cos_rules,
        tracker.cached_regex_cnt));
    return;
  }
  service->GetDebugInfoAsync(base::BindOnce(
      [](base::OnceCallback<void(base::DictValue)> cb,
         std::pair<base::DictValue, base::DictValue> debug_pair) {
        int net_rules = 0;
        int cos_rules = 0;
        int regex_cnt = 0;
        auto tally = [&](const base::DictValue& engine_dict) {
          regex_cnt += engine_dict.FindInt("compiled_regex_count").value_or(0);
          if (const base::ListValue* sources =
                  engine_dict.FindList("source_info")) {
            for (const base::Value& s : *sources) {
              if (const base::DictValue* sd = s.GetIfDict()) {
                net_rules += sd->FindInt("network_filter_count").value_or(0);
                cos_rules += sd->FindInt("cosmetic_filter_count").value_or(0);
              }
            }
          }
        };
        tally(debug_pair.first);
        tally(debug_pair.second);
        auto& t = GetCatalogSyncTracker();
        t.cached_net_rules = net_rules;
        t.cached_cos_rules = cos_rules;
        t.cached_regex_cnt = regex_cnt;
        t.last_mutation_at = base::TimeTicks();
        std::move(cb).Run(
            BuildStateSnapshotSync(net_rules, cos_rules, regex_cnt));
      },
      std::move(callback)));
}

// static
void OmniAdblockManager::RefreshFiltersAsync(
    const std::string& optional_url,
    base::OnceCallback<void(base::DictValue)> callback) {
  if (GetCatalogSyncTracker().shutting_down) {
    base::DictValue err;
    err.Set("ok", false);
    std::move(callback).Run(std::move(err));
    return;
  }
  EnsureProvisioned();
  brave_shields::AdBlockService* service =
      g_brave_browser_process ? g_brave_browser_process->ad_block_service()
                              : nullptr;
  if (!service) {
    std::move(callback).Run(BuildStateSnapshotSync(0, 0, 0));
    return;
  }

  std::vector<GURL> targets;
  const std::string trimmed(
      base::TrimWhitespaceASCII(optional_url, base::TRIM_ALL));
  if (auto* sub_mgr = service->subscription_service_manager()) {
    if (!trimmed.empty()) {
      GURL target(trimmed);
      if (IsValidSubscriptionUrl(target)) {
        targets.push_back(target);
      }
    } else {
      for (const auto& s : sub_mgr->GetSubscriptions()) {
        if (s.enabled && IsValidSubscriptionUrl(s.subscription_url)) {
          targets.push_back(s.subscription_url);
        }
      }
    }
  }

  auto finish_refresh = base::BindOnce(
      [](std::string opt_url, int triggered,
         base::OnceCallback<void(base::DictValue)> cb,
         std::vector<bool> results) {
        int succeeded = 0;
        for (bool ok : results) {
          if (ok) succeeded++;
        }
        FlushDeferredSubscriptionReload();
        auto finalize_with_debug = base::BindOnce(
            [](int trig, int succ, bool comp_ok,
               base::OnceCallback<void(base::DictValue)> final_cb) {
              WaitForPendingCompilesOrTimeout(base::BindOnce(
                  [](int t2, int s2, bool c_ok2,
                     base::OnceCallback<void(base::DictValue)> inner_final) {
                    auto* svc2 =
                        (!GetCatalogSyncTracker().shutting_down &&
                         g_brave_browser_process)
                            ? g_brave_browser_process->ad_block_service()
                            : nullptr;
                    if (!svc2) {
                      base::DictValue res = BuildStateSnapshotSync(0, 0, 0);
                      res.Set("refreshedSubscriptions", t2);
                      res.Set("succeededSubscriptions", s2);
                      res.Set("componentUpdateOk", c_ok2);
                      std::move(inner_final).Run(std::move(res));
                      return;
                    }
                    svc2->GetDebugInfoAsync(base::BindOnce(
                        [](int t, int s, bool c_ok,
                           base::OnceCallback<void(base::DictValue)> inner,
                           std::pair<base::DictValue, base::DictValue>
                               debug_pair) {
                          int net_rules = 0;
                          int cos_rules = 0;
                          int regex_cnt = 0;
                          auto tally = [&](const base::DictValue& engine_dict) {
                            regex_cnt +=
                                engine_dict.FindInt("compiled_regex_count")
                                    .value_or(0);
                            if (const base::ListValue* sources =
                                    engine_dict.FindList("source_info")) {
                              for (const base::Value& src : *sources) {
                                if (const base::DictValue* sd =
                                        src.GetIfDict()) {
                                  net_rules +=
                                      sd->FindInt("network_filter_count")
                                          .value_or(0);
                                  cos_rules +=
                                      sd->FindInt("cosmetic_filter_count")
                                          .value_or(0);
                                }
                              }
                            }
                          };
                          tally(debug_pair.first);
                          tally(debug_pair.second);
                          auto& tracker_ref = GetCatalogSyncTracker();
                          tracker_ref.cached_net_rules = net_rules;
                          tracker_ref.cached_cos_rules = cos_rules;
                          tracker_ref.cached_regex_cnt = regex_cnt;
                          tracker_ref.last_mutation_at = base::TimeTicks();
                          if (auto* cp = GetCustomFiltersProvider()) {
                            ManagedFilterState mst =
                                ParseManagedFilterState(cp->GetCustomFilters());
                            mst.general.explicitly_configured = true;
                            mst.general.last_update_check_ms =
                                base::Time::Now()
                                    .InMillisecondsFSinceUnixEpoch();
                            cp->UpdateCustomFilters(ComposeFullCustomFilters(
                                IsYouTubeAdblockEnabled(), mst));
                          }
                          base::DictValue res = BuildStateSnapshotSync(
                              net_rules, cos_rules, regex_cnt);
                          res.Set("refreshedSubscriptions", t);
                          res.Set("succeededSubscriptions", s);
                          res.Set("componentUpdateOk", c_ok);
                          BroadcastAdblockStateUpdated();
                          std::move(inner).Run(std::move(res));
                        },
                        t2, s2, c_ok2, std::move(inner_final)));
                  },
                  trig, succ, comp_ok, std::move(final_cb)));
            });
        auto* svc = g_brave_browser_process
                        ? g_brave_browser_process->ad_block_service()
                        : nullptr;
        if (svc && svc->component_service_manager() && opt_url.empty()) {
          svc->component_service_manager()->UpdateFilterLists(base::BindOnce(
              [](base::OnceCallback<void(
                     int, int, bool, base::OnceCallback<void(base::DictValue)>)>
                     next,
                 int trig, int succ,
                 base::OnceCallback<void(base::DictValue)> inner_cb,
                 bool comp_ok) {
                std::move(next).Run(trig, succ, comp_ok, std::move(inner_cb));
              },
              std::move(finalize_with_debug), triggered, succeeded,
              std::move(cb)));
          return;
        }
        std::move(finalize_with_debug)
            .Run(triggered, succeeded, true, std::move(cb));
      },
      trimmed, static_cast<int>(targets.size()), std::move(callback));

  if (targets.empty()) {
    std::move(finish_refresh).Run({});
    return;
  }

  const bool immediate = targets.size() == 1;
  auto barrier =
      base::BarrierCallback<bool>(targets.size(), std::move(finish_refresh));
  for (const GURL& target : targets) {
    FetchSubscriptionDirectly(target, barrier, immediate);
  }
}

// static
void OmniAdblockManager::Shutdown() {
  g_omni_adblock_shutting_down.store(true, std::memory_order_relaxed);
  auto& tracker = GetCatalogSyncTracker();
  tracker.shutting_down = true;
  tracker.deferred_reload_pending = false;
  tracker.retry_scheduled = false;
  tracker.pending_compiles = 0;
  tracker.reload_epoch++;
  tracker.active_loaders.clear();
  tracker.inflight_callbacks.clear();
  tracker.compile_waiters.clear();
  OmniAdBlockCompileObserver::GetInstance()->Detach();
}

}  // namespace omni_shell
