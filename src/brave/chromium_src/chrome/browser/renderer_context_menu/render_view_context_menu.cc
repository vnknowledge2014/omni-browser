/* Copyright (c) 2018 The Brave Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

#include "chrome/browser/renderer_context_menu/render_view_context_menu.h"

#include <optional>
#include <string_view>

#include "base/check.h"
#include "base/check_is_test.h"
#include "base/containers/fixed_flat_map.h"
#include "base/containers/fixed_flat_set.h"
#include "base/feature_list.h"
#include "base/logging.h"
#include "base/notimplemented.h"
#include "base/strings/strcat.h"
#include "base/strings/utf_string_conversions.h"
#include "brave/browser/autocomplete/brave_autocomplete_scheme_classifier.h"
#include "brave/browser/brave_browser_process.h"
#include "brave/browser/brave_shields/brave_shields_tab_helper.h"
#include "brave/browser/cosmetic_filters/cosmetic_filters_tab_helper.h"
#include "brave/browser/misc_metrics/process_misc_metrics.h"
#include "brave/browser/misc_metrics/profile_misc_metrics_service.h"
#include "brave/browser/misc_metrics/profile_misc_metrics_service_factory.h"
#include "brave/browser/renderer_context_menu/brave_spelling_options_submenu_observer.h"
#include "brave/browser/ui/brave_pages.h"
#include "brave/browser/ui/browser_commands.h"
#include "brave/browser/ui/browser_dialogs.h"
#include "brave/browser/ui/omni_shell/omni_shell_host.h"
#include "brave/browser/ui/webui/omni_shell/omni_tab_helper.h"
#include "brave/components/ai_chat/core/common/buildflags/buildflags.h"
#include "brave/components/brave_shields/core/common/features.h"
#include "brave/components/constants/brave_services_key.h"
#include "brave/components/email_aliases/buildflags/buildflags.h"
#include "brave/components/tor/buildflags/buildflags.h"
#include "brave/grit/brave_theme_resources.h"
#include "chrome/browser/autocomplete/chrome_autocomplete_provider_client.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/global_browser_collection.h"
#include "chrome/common/channel_info.h"
#include "components/grit/brave_components_strings.h"
#include "components/infobars/content/content_infobar_manager.h"
#include "components/omnibox/browser/autocomplete_classifier.h"
#include "components/omnibox/browser/autocomplete_controller.h"
#include "components/omnibox/browser/autocomplete_match_type.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/security_principal.h"
#include "content/public/browser/web_contents.h"
#include "net/base/filename_util.h"
#include "ui/base/models/menu_separator_types.h"
#include "ui/base/resource/resource_bundle.h"
#include "ui/gfx/image/image_skia.h"
#include "ui/gfx/paint_vector_icon.h"
#include "url/origin.h"

#if BUILDFLAG(ENABLE_TOR)
#include "brave/browser/tor/tor_profile_manager.h"
#include "brave/browser/tor/tor_profile_service_factory.h"
#include "chrome/browser/ui/incognito_allowed_url.h"
#endif

#if BUILDFLAG(ENABLE_AI_CHAT)
#include "brave/browser/ai_chat/ai_chat_service_factory.h"
#include "brave/browser/ui/ai_chat/utils.h"
#include "brave/browser/ui/side_panel/ai_chat/ai_chat_side_panel_utils.h"
#include "brave/components/ai_chat/content/browser/ai_chat_tab_helper.h"
#include "brave/components/ai_chat/content/browser/associated_web_contents_content.h"
#include "brave/components/ai_chat/core/browser/ai_chat_metrics.h"
#include "brave/components/ai_chat/core/browser/ai_chat_service.h"
#include "brave/components/ai_chat/core/browser/engine/engine_consumer.h"
#include "brave/components/ai_chat/core/browser/utils.h"
#include "brave/components/ai_chat/core/common/features.h"
#include "brave/components/ai_chat/core/common/mojom/ai_chat.mojom.h"
#include "brave/components/ai_chat/core/common/mojom/common.mojom.h"
#include "brave/components/ai_chat/core/common/pref_names.h"
#endif

#if BUILDFLAG(ENABLE_CONTAINERS)
#include "brave/browser/containers/containers_service_factory.h"
#include "brave/components/containers/content/browser/storage_partition_utils.h"
#include "brave/components/containers/core/browser/containers_service.h"
#include "brave/components/containers/core/common/features.h"
#endif  // BUILDFLAG(ENABLE_CONTAINERS)

#if BUILDFLAG(ENABLE_EMAIL_ALIASES)
#include "brave/browser/ui/email_aliases/email_aliases_controller.h"
#include "brave/components/email_aliases/features.h"
#endif

namespace {

AutocompleteMatch GetAutocompleteMatchForText(Profile* profile,
                                              const std::u16string& text) {
  AutocompleteMatch match;
  AutocompleteClassifier classifier(
      std::make_unique<AutocompleteController>(
          std::make_unique<ChromeAutocompleteProviderClient>(profile),
          AutocompleteControllerConfig{
              .provider_types =
                  AutocompleteClassifier::DefaultOmniboxProviders()}),
      std::make_unique<BraveAutocompleteSchemeClassifier>(profile));
  classifier.Classify(text, false, false,
                      metrics::OmniboxEventProto::INVALID_SPEC, &match,
                      nullptr);
  classifier.Shutdown();
  return match;
}

// Upstream classifies the selection with AutocompleteClassifierFactory, which
// has no service for off-the-record profiles, so classify with a temporary
// classifier for those.
GURL BraveResolveSelectionNavigationURL(Profile* profile,
                                        const std::u16string& text,
                                        const GURL& upstream_url) {
  if (!profile->IsOffTheRecord()) {
    return upstream_url;
  }
  return GetAutocompleteMatchForText(profile, text).destination_url;
}

std::optional<GURL> GetSelectedURL(Profile* profile,
                                   const std::u16string& text) {
  auto match = GetAutocompleteMatchForText(profile, text);
  if (match.type != omnibox::AutocompleteMatchType::kUrlWhatYouTyped) {
    return std::nullopt;
  }
  return match.destination_url;
}

base::OnceCallback<void(RenderViewContextMenu*)>* BraveGetMenuShownCallback() {
  static base::NoDestructor<base::OnceCallback<void(RenderViewContextMenu*)>>
      callback;
  return callback.get();
}

}  // namespace

#include <chrome/browser/renderer_context_menu/render_view_context_menu.cc>

namespace {

bool IsOmniShellActiveForMenu(content::WebContents* target_wc,
                              BrowserWindowInterface* browser) {
  if (browser &&
      browser->GetType() != BrowserWindowInterface::Type::TYPE_NORMAL) {
    return false;
  }
  if (!target_wc) {
    return false;
  }
  if (auto* host = omni_shell::FindOmniShellHostForWebContents(target_wc)) {
    return host->OwnsWebContents(target_wc) ||
           (browser && host->GetBrowserWindow() == browser);
  }
  return false;
}

void RemoveMenuItemAndCleanupSeparators(ui::SimpleMenuModel* model,
                                        int command_id) {
  if (!model) {
    return;
  }
  std::optional<size_t> index = model->GetIndexOfCommandId(command_id);
  while (index.has_value()) {
    const size_t idx = *index;
    model->RemoveItemAt(idx);
    if (idx < model->GetItemCount() &&
        model->GetTypeAt(idx) == ui::MenuModel::TYPE_SEPARATOR) {
      if (idx == 0 ||
          model->GetTypeAt(idx - 1) == ui::MenuModel::TYPE_SEPARATOR) {
        model->RemoveItemAt(idx);
      }
    }
    if (model->GetItemCount() > 0 &&
        model->GetTypeAt(model->GetItemCount() - 1) ==
            ui::MenuModel::TYPE_SEPARATOR) {
      model->RemoveItemAt(model->GetItemCount() - 1);
    }
    index = model->GetIndexOfCommandId(command_id);
  }
}

#if BUILDFLAG(ENABLE_TEXT_RECOGNITION)
void OnGetImageForTextCopy(base::WeakPtr<content::WebContents> web_contents,
                           const SkBitmap& image) {
  if (!web_contents) {
    return;
  }

  brave::ShowTextRecognitionDialog(web_contents.get(), image);
}
#endif

#if BUILDFLAG(ENABLE_AI_CHAT)
// Brave Leo context menu actions are replaced with Omni AI below.
#endif  // BUILDFLAG(ENABLE_AI_CHAT)

#if BUILDFLAG(ENABLE_EMAIL_ALIASES)
email_aliases::EmailAliasesController* GetEmailAliasesController(
    BrowserWindowInterface* browser) {
  if (!browser) {
    return nullptr;
  }
  return email_aliases::EmailAliasesController::From(browser);
}
#endif  // BUILDFLAG(ENABLE_EMAIL_ALIASES)

}  // namespace

RenderViewContextMenu::RenderViewContextMenu(
    content::RenderFrameHost& render_frame_host,
    const content::ContextMenuParams& params,
    bool is_paste_enabled,
    bool is_paste_and_match_style_enabled)
    : RenderViewContextMenu_Chromium(render_frame_host,
                                     params,
                                     is_paste_enabled,
                                     is_paste_and_match_style_enabled)
#if BUILDFLAG(ENABLE_AI_CHAT)
      ,
      ai_chat_submenu_model_(this),
      ai_chat_change_tone_submenu_model_(this),
      ai_chat_change_length_submenu_model_(this),
      ai_chat_social_media_post_submenu_model_(this)
#endif
{
}

RenderViewContextMenu::~RenderViewContextMenu() = default;

bool RenderViewContextMenu::IsCommandIdEnabled(int id) const {
  switch (id) {
#if BUILDFLAG(ENABLE_TEXT_RECOGNITION)
    case IDC_CONTENT_CONTEXT_COPY_TEXT_FROM_IMAGE:
      return params_.has_image_contents;
#endif
    case IDC_COPY_CLEAN_LINK:
      return params_.link_url.is_valid() ||
             GetSelectedURL(GetProfile(), params_.selection_text).has_value();
    case IDC_CONTENT_CONTEXT_FORCE_PASTE:
      // only enable if there is plain text data to paste - this is what
      // IsPasteAndMatchStyleEnabled checks internally, but IsPasteEnabled
      // allows non text types
      return IsPasteAndMatchStyleEnabled();
    case IDC_CONTENT_CONTEXT_OPENLINKTOR:
#if BUILDFLAG(ENABLE_TOR)
      if (TorProfileServiceFactory::IsTorDisabled(GetProfile())) {
        return false;
      }

      return params_.link_url.is_valid() &&
             IsURLAllowedInIncognito(params_.link_url) &&
             !GetProfile()->IsTor();
#else
      return false;
#endif
#if BUILDFLAG(ENABLE_AI_CHAT)
    case IDC_AI_CHAT_CONTEXT_SUMMARIZE_TEXT:
    case IDC_AI_CHAT_CONTEXT_LEO_TOOLS:
    case IDC_AI_CHAT_CONTEXT_EXPLAIN:
    case IDC_AI_CHAT_CONTEXT_PARAPHRASE:
    case IDC_AI_CHAT_CONTEXT_CREATE_TAGLINE:
    case IDC_AI_CHAT_CONTEXT_CREATE_SOCIAL_MEDIA_COMMENT_SHORT:
    case IDC_AI_CHAT_CONTEXT_CREATE_SOCIAL_MEDIA_COMMENT_LONG:
    case IDC_AI_CHAT_CONTEXT_IMPROVE:
    case IDC_AI_CHAT_CONTEXT_CHANGE_TONE:
    case IDC_AI_CHAT_CONTEXT_ACADEMICIZE:
    case IDC_AI_CHAT_CONTEXT_PROFESSIONALIZE:
    case IDC_AI_CHAT_CONTEXT_PERSUASIVE_TONE:
    case IDC_AI_CHAT_CONTEXT_CASUALIZE:
    case IDC_AI_CHAT_CONTEXT_FUNNY_TONE:
    case IDC_AI_CHAT_CONTEXT_SHORTEN:
    case IDC_AI_CHAT_CONTEXT_EXPAND:
    case IDC_AI_CHAT_CONTEXT_CHANGE_LENGTH:
    case IDC_AI_CHAT_CONTEXT_CREATE_SOCIAL_MEDIA_POST:
      return IsAIChatEnabled();
#endif  // BUILDFLAG(ENABLE_AI_CHAT)
    case IDC_ADBLOCK_CONTEXT_BLOCK_ELEMENTS:
      return true;
    case IDC_CONTENT_CONTEXT_PARTIAL_TRANSLATE: {
      content::WebContents* target_wc =
          embedder_web_contents_ ? embedder_web_contents_
                                 : source_web_contents_;
      if (IsOmniShellActiveForMenu(target_wc, GetBrowser())) {
        return !params_.selection_text.empty();
      }
      return RenderViewContextMenu_Chromium::IsCommandIdEnabled(id);
    }
    case IDC_CONTENT_CONTEXT_TRANSLATE: {
      if constexpr (std::string_view(BUILDFLAG(BRAVE_SERVICES_KEY)).empty()) {
        content::WebContents* target_wc =
            embedder_web_contents_ ? embedder_web_contents_
                                   : source_web_contents_;
        if (IsOmniShellActiveForMenu(target_wc, GetBrowser())) {
          return true;
        }
        return RenderViewContextMenu_Chromium::IsCommandIdEnabled(id);
      } else {
        return RenderViewContextMenu_Chromium::IsCommandIdEnabled(id);
      }
    }
    case IDC_OPEN_IN_CONTAINER:
      return true;
#if BUILDFLAG(ENABLE_EMAIL_ALIASES)
    case IDC_NEW_EMAIL_ALIAS:
      return !!GetEmailAliasesController(GetBrowser());
#endif
    default:
      return RenderViewContextMenu_Chromium::IsCommandIdEnabled(id);
  }
}

void RenderViewContextMenu::ExecuteCommand(int id, int event_flags) {
  switch (id) {
    case IDC_COPY_CLEAN_LINK: {
      GURL link_url = params_.link_url;
      if (!link_url.is_valid()) {
        auto selected_url =
            GetSelectedURL(GetProfile(), params_.selection_text);
        if (selected_url.has_value()) {
          link_url = selected_url.value();
        } else {
          return;
        }
      }
      brave::CopyLinkWithStrictCleaning(GetBrowser(), link_url);
    }; break;
    case IDC_CONTENT_CONTEXT_FORCE_PASTE: {
      brave::ForcePasteInWebContents(source_web_contents_);
    }; break;
#if BUILDFLAG(ENABLE_TOR)
    case IDC_CONTENT_CONTEXT_OPENLINKTOR:
      TorProfileManager::SwitchToTorProfile(GetProfile(), params_.link_url,
                                            params_.frame_origin);
      break;
#endif
#if BUILDFLAG(ENABLE_TEXT_RECOGNITION)
    case IDC_CONTENT_CONTEXT_COPY_TEXT_FROM_IMAGE:
      CopyTextFromImage();
      break;
#endif
#if BUILDFLAG(ENABLE_AI_CHAT)
    case IDC_AI_CHAT_CONTEXT_SUMMARIZE_TEXT:
    case IDC_AI_CHAT_CONTEXT_EXPLAIN:
    case IDC_AI_CHAT_CONTEXT_PARAPHRASE:
    case IDC_AI_CHAT_CONTEXT_CREATE_TAGLINE:
    case IDC_AI_CHAT_CONTEXT_CREATE_SOCIAL_MEDIA_COMMENT_SHORT:
    case IDC_AI_CHAT_CONTEXT_CREATE_SOCIAL_MEDIA_COMMENT_LONG:
    case IDC_AI_CHAT_CONTEXT_IMPROVE:
    case IDC_AI_CHAT_CONTEXT_ACADEMICIZE:
    case IDC_AI_CHAT_CONTEXT_PROFESSIONALIZE:
    case IDC_AI_CHAT_CONTEXT_PERSUASIVE_TONE:
    case IDC_AI_CHAT_CONTEXT_CASUALIZE:
    case IDC_AI_CHAT_CONTEXT_FUNNY_TONE:
    case IDC_AI_CHAT_CONTEXT_SHORTEN:
    case IDC_AI_CHAT_CONTEXT_EXPAND:
      ExecuteAIChatCommand(id);
      break;
#endif  // BUILDFLAG(ENABLE_AI_CHAT)
    case IDC_ADBLOCK_CONTEXT_BLOCK_ELEMENTS: {
      content::WebContents* target_wc =
          embedder_web_contents_ ? embedder_web_contents_
                                 : source_web_contents_;
      if (target_wc) {
        omni_shell::OmniTabHelper::CreateForWebContents(target_wc);
        if (auto* tab_helper =
                omni_shell::OmniTabHelper::FromWebContents(target_wc)) {
          tab_helper->StartZapMode();
        }
      }
      break;
    }
    case IDC_CONTENT_CONTEXT_PARTIAL_TRANSLATE: {
      content::WebContents* target_wc =
          embedder_web_contents_ ? embedder_web_contents_
                                 : source_web_contents_;
      if (IsOmniShellActiveForMenu(target_wc, GetBrowser())) {
        const std::string selected_text =
            base::UTF16ToUTF8(params_.selection_text);
        if (target_wc && !selected_text.empty()) {
          omni_shell::OmniTabHelper::CreateForWebContents(target_wc);
          if (auto* tab_helper =
                  omni_shell::OmniTabHelper::FromWebContents(target_wc)) {
            tab_helper->TriggerSelectionAi(selected_text, "translate",
                                           params_.x, params_.y);
          }
        }
        return;
      }
      RenderViewContextMenu_Chromium::ExecuteCommand(id, event_flags);
      break;
    }
    case IDC_CONTENT_CONTEXT_TRANSLATE: {
      if constexpr (std::string_view(BUILDFLAG(BRAVE_SERVICES_KEY)).empty()) {
        content::WebContents* target_wc =
            embedder_web_contents_ ? embedder_web_contents_
                                   : source_web_contents_;
        const std::string selected_text =
            base::UTF16ToUTF8(params_.selection_text);
        if (target_wc && !selected_text.empty()) {
          omni_shell::OmniTabHelper::CreateForWebContents(target_wc);
          if (auto* tab_helper =
                  omni_shell::OmniTabHelper::FromWebContents(target_wc)) {
            tab_helper->TriggerSelectionAi(selected_text, "translate",
                                           params_.x, params_.y);
          }
          return;
        }
        omni_shell::OmniShellHost* host =
            target_wc ? omni_shell::FindOmniShellHostForWebContents(target_wc)
                      : nullptr;
        if (!host) {
          host = omni_shell::FindPrimaryMainOmniShellHost();
        }
        if (host) {
          base::DictValue evt;
          evt.Set("type", "open-dia-chat-with-prompt");
          evt.Set("prompt", "/translate");
          base::ListValue mentions;
          mentions.Append("@active-tab");
          evt.Set("mentions", std::move(mentions));
          host->DispatchOmniEvent("arc:tab-event",
                                  base::Value(std::move(evt)));
          return;
        }
        RenderViewContextMenu_Chromium::ExecuteCommand(id, event_flags);
      } else {
        RenderViewContextMenu_Chromium::ExecuteCommand(id, event_flags);
      }
      break;
    }
    case IDC_CONTENT_CONTEXT_OPENLINKNEWWINDOW: {
      content::WebContents* target_wc =
          embedder_web_contents_ ? embedder_web_contents_
                                 : source_web_contents_;
      if (IsOmniShellActiveForMenu(target_wc, GetBrowser()) &&
          params_.link_url.is_valid()) {
        omni_shell::OmniShellHost* host =
            omni_shell::FindOmniShellHostForWebContents(target_wc);
        if (!host) {
          host = omni_shell::FindPrimaryMainOmniShellHost();
        }
        if (host) {
          if (GetProfile() && GetProfile()->IsOffTheRecord()) {
            host->OpenPrivateOrTorWindow(GetProfile()->IsTor(),
                                         params_.link_url);
          } else {
            base::DictValue opts;
            opts.Set("url", params_.link_url.spec());
            host->OpenNewWorkspaceWindow(opts);
          }
          return;
        }
      }
      RenderViewContextMenu_Chromium::ExecuteCommand(id, event_flags);
      break;
    }
#if BUILDFLAG(ENABLE_EMAIL_ALIASES)
    case IDC_NEW_EMAIL_ALIAS:
      if (auto* email_aliases = GetEmailAliasesController(GetBrowser())) {
        email_aliases->ShowBubble(
            source_web_contents_, GetRenderFrameHost(),
            params_.field_renderer_id.value(),
            email_aliases::SettingsPageMethod::kContextMenu);
      }
      break;
#endif
    default:
      RenderViewContextMenu_Chromium::ExecuteCommand(id, event_flags);
  }
}

#if BUILDFLAG(ENABLE_TEXT_RECOGNITION)
void RenderViewContextMenu::CopyTextFromImage() {
  RenderFrameHost* frame_host = GetRenderFrameHost();
  if (frame_host) {
    frame_host->GetImageAt(params_.x, params_.y,
                           base::BindOnce(OnGetImageForTextCopy,
                                          source_web_contents_->GetWeakPtr()));
  }
}
#endif

#if BUILDFLAG(ENABLE_AI_CHAT)
bool RenderViewContextMenu::IsAIChatEnabled() const {
  return embedder_web_contents_ != nullptr && !IsInProgressiveWebApp();
}

void RenderViewContextMenu::ExecuteAIChatCommand(int command) {
  content::WebContents* target_wc =
      embedder_web_contents_ ? embedder_web_contents_ : source_web_contents_;
  if (!target_wc) {
    return;
  }
  omni_shell::OmniShellHost* host =
      omni_shell::FindOmniShellHostForWebContents(target_wc);
  if (!host) {
    host = omni_shell::FindPrimaryMainOmniShellHost();
  }
  const std::string selected_text = base::UTF16ToUTF8(params_.selection_text);
  const std::string page_title = base::UTF16ToUTF8(target_wc->GetTitle());
  const std::string page_url = target_wc->GetLastCommittedURL().spec();

  if (!selected_text.empty()) {
    omni_shell::OmniTabHelper::CreateForWebContents(target_wc);
    auto* tab_helper = omni_shell::OmniTabHelper::FromWebContents(target_wc);
    if (command == IDC_AI_CHAT_CONTEXT_SUMMARIZE_TEXT) {
      if (tab_helper) {
        tab_helper->TriggerSelectionAi(selected_text, "translate", params_.x,
                                       params_.y);
      }
      return;
    }
    if (command == IDC_AI_CHAT_CONTEXT_EXPLAIN) {
      if (tab_helper) {
        tab_helper->TriggerSelectionAi(selected_text, "explain", params_.x,
                                       params_.y);
      }
      return;
    }
    if (command == IDC_AI_CHAT_CONTEXT_IMPROVE && params_.is_editable) {
      if (tab_helper) {
        tab_helper->TriggerInlineWrite();
      }
      return;
    }
    if (host) {
      base::DictValue evt;
      evt.Set("type", "open-dia-chat-with-selection");
      evt.Set("selectedText", selected_text);
      evt.Set("action", "ask");
      evt.Set("pageTitle", page_title);
      evt.Set("pageUrl", page_url);
      host->DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
    }
    return;
  }

  if (!host) {
    return;
  }
  if (command == IDC_AI_CHAT_CONTEXT_SUMMARIZE_TEXT) {
    base::DictValue evt;
    evt.Set("type", "open-dia-chat-with-prompt");
    evt.Set("prompt", "/summarize");
    base::ListValue mentions;
    mentions.Append("@active-tab");
    evt.Set("mentions", std::move(mentions));
    host->DispatchOmniEvent("arc:tab-event", base::Value(std::move(evt)));
  } else {
    host->SendOmniCommand("toggle-dia-chat", base::DictValue());
  }
}

void RenderViewContextMenu::BuildAIChatMenu() {
  if (!IsAIChatEnabled()) {
    return;
  }
  // Never expose Brave Leo tools; provide native Omni AI actions instead.
  if (!params_.selection_text.empty()) {
    ai_chat_submenu_model_.AddItem(IDC_AI_CHAT_CONTEXT_SUMMARIZE_TEXT,
                                   u"Translate with Omni AI");
    ai_chat_submenu_model_.AddItem(IDC_AI_CHAT_CONTEXT_EXPLAIN,
                                   u"Explain with Omni AI");
    ai_chat_submenu_model_.AddItem(IDC_AI_CHAT_CONTEXT_PARAPHRASE,
                                   u"Ask Omni AI about selection");
    if (params_.is_editable) {
      ai_chat_submenu_model_.AddSeparator(ui::NORMAL_SEPARATOR);
      ai_chat_submenu_model_.AddItem(IDC_AI_CHAT_CONTEXT_IMPROVE,
                                     u"Rewrite with Omni AI");
    }
  } else {
    ai_chat_submenu_model_.AddItem(IDC_AI_CHAT_CONTEXT_SUMMARIZE_TEXT,
                                   u"Summarize Page with Omni AI");
    ai_chat_submenu_model_.AddItem(IDC_AI_CHAT_CONTEXT_EXPLAIN,
                                   u"Ask Omni AI");
  }

  std::optional<size_t> anchor_index =
      menu_model_.GetIndexOfCommandId(IDC_PRINT);
  if (!anchor_index.has_value()) {
    anchor_index = menu_model_.GetIndexOfCommandId(IDC_CONTENT_CONTEXT_COPY);
    if (anchor_index.has_value()) {
      anchor_index = *anchor_index + 1;
    }
  }
  if (anchor_index.has_value()) {
    menu_model_.InsertSubMenuAt(*anchor_index, IDC_AI_CHAT_CONTEXT_LEO_TOOLS,
                                u"Omni AI", &ai_chat_submenu_model_);
  } else {
    menu_model_.AddSubMenu(IDC_AI_CHAT_CONTEXT_LEO_TOOLS, u"Omni AI",
                           &ai_chat_submenu_model_);
  }
}
#endif  // BUILDFLAG(ENABLE_AI_CHAT)

#if BUILDFLAG(ENABLE_CONTAINERS)
void RenderViewContextMenu::BuildContainersMenu() {
  if (!base::FeatureList::IsEnabled(containers::features::kContainers) ||
      !params_.link_url.is_valid()) {
    return;
  }

  auto* service = ContainersServiceFactory::GetForProfile(GetProfile());
  if (!service) {
    return;
  }

  if (!service->ShouldShowContainerControls()) {
    return;
  }

  std::optional<size_t> insert_position =
      menu_model_.GetIndexOfCommandId(IDC_CONTENT_CONTEXT_OPENLINKSPLITVIEW);
  if (!insert_position.has_value()) {
    for (size_t i = 0; i < menu_model_.GetItemCount(); ++i) {
      if (menu_model_.GetTypeAt(i) == ui::MenuModel::TYPE_SEPARATOR) {
        insert_position = i;
        break;
      }
    }
  }

  containers_submenu_model_ =
      std::make_unique<containers::ContainersMenuModel>(*this, *service);

  if (insert_position.has_value()) {
    menu_model_.InsertSubMenuWithStringIdAt(
        *insert_position, IDC_OPEN_IN_CONTAINER,
        IDS_CXMENU_OPEN_LINK_IN_CONTAINER, containers_submenu_model_.get());
  } else {
    menu_model_.AddSubMenuWithStringId(IDC_OPEN_IN_CONTAINER,
                                       IDS_CXMENU_OPEN_LINK_IN_CONTAINER,
                                       containers_submenu_model_.get());
  }
}

BrowserWindowInterface* RenderViewContextMenu::GetBrowserToOpenSettings() {
  return GetBrowser();
}

float RenderViewContextMenu::GetScaleFactor() {
  auto* render_frame_host = GetRenderFrameHost();
  CHECK(render_frame_host);
  auto* render_view = render_frame_host->GetView();
  if (!render_view) {
    CHECK_IS_TEST();
    return 1.0f;
  }
  return render_view->GetDeviceScaleFactor();
}
#endif  // BUILDFLAG(ENABLE_CONTAINERS)

void RenderViewContextMenu::AddSpellCheckServiceItem(bool is_checked) {
  // Call our implementation, not the one in the base class.
  // Assumption:
  // Use of spelling service is disabled in Brave profile preferences.
  DCHECK(!GetProfile()->GetPrefs()->GetBoolean(
      spellcheck::prefs::kSpellCheckUseSpellingService));
  AddSpellCheckServiceItem(&menu_model_, is_checked);
}

// static
void RenderViewContextMenu::AddSpellCheckServiceItem(ui::SimpleMenuModel* menu,
                                                     bool is_checked) {
  // Suppress adding "Spellcheck->Ask Brave for suggestions" item.
}

void RenderViewContextMenu::AddAccessibilityLabelsServiceItem(bool is_checked) {
  // Suppress adding "Get image descriptions from Brave"
}

void RenderViewContextMenu::AppendDeveloperItems() {
  RenderViewContextMenu_Chromium::AppendDeveloperItems();

  auto* shields_tab_helper = brave_shields::BraveShieldsTabHelper::From(
      tabs::TabInterface::MaybeGetFromContents(source_web_contents_));
  bool add_block_elements = shields_tab_helper &&
                            shields_tab_helper->IsBraveShieldsEnabled() &&
                            shields_tab_helper->GetAdBlockMode() !=
                                brave_shields::mojom::AdBlockMode::ALLOW;
  add_block_elements &=
      params_.selection_text.empty() || !params_.link_url.is_empty();

  const auto page_url = source_web_contents_->GetLastCommittedURL();
  add_block_elements &= page_url.SchemeIsHTTPOrHTTPS();
  add_block_elements &= base::FeatureList::IsEnabled(
      brave_shields::features::kBraveShieldsElementPicker);

  const auto* profile = GetProfile();
  add_block_elements &=
      profile &&
      (!profile->IsOffTheRecord() ||
       shields_tab_helper->GetAllowElementBlockerInPrivateModeEnabled());
  if (add_block_elements) {
    std::optional<size_t> inspect_index =
        menu_model_.GetIndexOfCommandId(IDC_CONTENT_CONTEXT_INSPECTELEMENT);
    if (inspect_index) {
      menu_model_.InsertItemWithStringIdAt(*inspect_index,
                                           IDC_ADBLOCK_CONTEXT_BLOCK_ELEMENTS,
                                           IDS_ADBLOCK_CONTEXT_BLOCK_ELEMENTS);
    } else {
      menu_model_.AddItemWithStringId(IDC_ADBLOCK_CONTEXT_BLOCK_ELEMENTS,
                                      IDS_ADBLOCK_CONTEXT_BLOCK_ELEMENTS);
    }
  }
}

#if BUILDFLAG(ENABLE_CONTAINERS)
void RenderViewContextMenu::OnContainerSelected(
    const containers::mojom::ContainerPtr& container) {
  if (!params_.link_url.is_valid()) {
    return;
  }

  brave::OpenUrlInContainer(GetBrowser(), params_.link_url, container,
                            /*is_link=*/true, params_.frame_origin,
                            /*started_from_context_menu=*/true);
}

void RenderViewContextMenu::OnNoContainerSelected() {
  if (!params_.link_url.is_valid()) {
    return;
  }

  brave::OpenUrlWithoutContainer(GetBrowser(), params_.link_url,
                                 /*is_link=*/true, params_.frame_origin,
                                 /*started_from_context_menu=*/true);
}

void RenderViewContextMenu::OnNewTemporaryContainerSelected() {
  if (!params_.link_url.is_valid()) {
    return;
  }

  brave::CreateTemporaryContainerAndOpenUrl(
      GetBrowser(), params_.link_url, /*is_link=*/true, params_.frame_origin,
      /*started_from_context_menu=*/true);
}

base::flat_set<std::string> RenderViewContextMenu::GetCurrentContainerIds() {
  CHECK(base::FeatureList::IsEnabled(containers::features::kContainers));

  auto container_id =
      containers::GetContainerIdForWebContents(source_web_contents_);
  if (container_id.empty()) {
    return {};
  }

  return {container_id};
}
#endif  // BUILDFLAG(ENABLE_CONTAINERS)

#if BUILDFLAG(ENABLE_AI_CHAT)
void RenderViewContextMenu::SetAIEngineForTesting(
    std::unique_ptr<ai_chat::EngineConsumer> ai_engine) {
  ai_engine_ = std::move(ai_engine);
}
#endif

void RenderViewContextMenu::InitMenu() {
  RenderViewContextMenu_Chromium::InitMenu();

  // Move "Open link in split view" to the last item of the first section (right
  // before the first separator) when present.
  std::optional<size_t> split_index =
      menu_model_.GetIndexOfCommandId(IDC_CONTENT_CONTEXT_OPENLINKSPLITVIEW);
  if (split_index.has_value()) {
    std::optional<size_t> separator_index;
    for (size_t i = 0; i < menu_model_.GetItemCount(); ++i) {
      if (menu_model_.GetTypeAt(i) == ui::MenuModel::TYPE_SEPARATOR) {
        separator_index = i;
        break;
      }
    }
    if (separator_index.has_value() &&
        split_index.value() < separator_index.value()) {
      // The entry can be either a plain item or a submenu (when
      // `kSplitViewHorizontalDirectAccess` is enabled upstream). Preserve the
      // original type so the submenu's children survive the move.
      if (menu_model_.GetTypeAt(split_index.value()) ==
          ui::MenuModel::TYPE_SUBMENU) {
        menu_model_.InsertSubMenuAt(
            separator_index.value(), IDC_CONTENT_CONTEXT_OPENLINKSPLITVIEW,
            menu_model_.GetLabelAt(split_index.value()),
            menu_model_.GetSubmenuModelAt(split_index.value()));
      } else {
        menu_model_.InsertItemAt(separator_index.value(),
                                 IDC_CONTENT_CONTEXT_OPENLINKSPLITVIEW,
                                 menu_model_.GetLabelAt(split_index.value()));
      }
      menu_model_.SetIcon(separator_index.value(),
                          menu_model_.GetIconAt(split_index.value()));
      menu_model_.RemoveItemAt(split_index.value());
    }
  }

  std::optional<size_t> index = menu_model_.GetIndexOfCommandId(
      IDC_CONTENT_CONTEXT_PASTE_AND_MATCH_STYLE);
  if (index.has_value()) {
    menu_model_.InsertItemWithStringIdAt(
        index.value() + 1, IDC_CONTENT_CONTEXT_FORCE_PASTE, IDS_FORCE_PASTE);
  }
#if BUILDFLAG(ENABLE_TEXT_RECOGNITION)
  const bool media_image = content_type_->SupportsGroup(
      ContextMenuContentType::ITEM_GROUP_MEDIA_IMAGE);
  if (media_image) {
    index =
        menu_model_.GetIndexOfCommandId(IDC_CONTENT_CONTEXT_COPYIMAGELOCATION);
    DCHECK(index);
    menu_model_.InsertItemWithStringIdAt(
        index.value() + 1, IDC_CONTENT_CONTEXT_COPY_TEXT_FROM_IMAGE,
        IDS_CONTENT_CONTEXT_COPY_TEXT_FROM_IMAGE);
  }
#endif

#if BUILDFLAG(ENABLE_TOR)
  // Add Open Link with Tor
  if (!TorProfileServiceFactory::IsTorDisabled(GetProfile()) &&
      content_type_->SupportsGroup(ContextMenuContentType::ITEM_GROUP_LINK) &&
      !params_.link_url.is_empty()) {
    const auto* browser = GetBrowser();
    const bool is_app =
        browser && browser->GetType() == BrowserWindowInterface::TYPE_APP;

    index = menu_model_.GetIndexOfCommandId(
        IDC_CONTENT_CONTEXT_OPENLINKOFFTHERECORD);
    DCHECK(index.has_value());

    menu_model_.InsertItemWithStringIdAt(
        index.value() + 1, IDC_CONTENT_CONTEXT_OPENLINKTOR,
        is_app ? IDS_CONTENT_CONTEXT_OPENLINKTOR_INAPP
               : IDS_CONTENT_CONTEXT_OPENLINKTOR);
  }
#endif
  // Only offer "Copy clean link" when cleaning would actually change the link.
  if (!params_.link_url.is_empty() && params_.link_url.SchemeIsHTTPOrHTTPS() &&
      brave::GetLinkWithStrictCleaning(GetProfile(), params_.link_url) !=
          params_.link_url) {
    std::optional<size_t> link_index =
        menu_model_.GetIndexOfCommandId(IDC_CONTENT_CONTEXT_COPYLINKLOCATION);
    if (link_index.has_value()) {
      menu_model_.InsertItemWithStringIdAt(
          link_index.value() + 1, IDC_COPY_CLEAN_LINK, IDS_COPY_CLEAN_LINK);
    }
  }
  if (GetSelectedURL(GetProfile(), params_.selection_text).has_value()) {
    std::optional<size_t> copy_index =
        menu_model_.GetIndexOfCommandId(IDC_CONTENT_CONTEXT_COPY);
    if (copy_index.has_value() &&
        !menu_model_.GetIndexOfCommandId(IDC_COPY_CLEAN_LINK).has_value()) {
      menu_model_.InsertItemWithStringIdAt(
          copy_index.value() + 1, IDC_COPY_CLEAN_LINK, IDS_COPY_CLEAN_LINK);
    }
  }

#if BUILDFLAG(ENABLE_AI_CHAT)
  BuildAIChatMenu();
#endif  // BUILDFLAG(ENABLE_AI_CHAT)

#if BUILDFLAG(ENABLE_CONTAINERS)
  BuildContainersMenu();
#endif  // BUILDFLAG(ENABLE_CONTAINERS)

#if BUILDFLAG(ENABLE_EMAIL_ALIASES)
  BuildEmailAliasesMenu();
#endif

  content::WebContents* target_wc =
      embedder_web_contents_ ? embedder_web_contents_ : source_web_contents_;
  if (IsOmniShellActiveForMenu(target_wc, GetBrowser())) {
    constexpr int kHiddenCommands[] = {
        IDC_CONTENT_CONTEXT_OPEN_IN_READING_MODE,
        IDC_CONTENT_CONTEXT_OPENLINKSPLITVIEW,
        IDC_NEW_EMAIL_ALIAS,
        IDC_CONTENT_CONTEXT_GENERATE_QR_CODE,
        IDC_SEND_TAB_TO_SELF,
    };
    for (int cmd_id : kHiddenCommands) {
      RemoveMenuItemAndCleanupSeparators(&menu_model_, cmd_id);
    }
  }
}

// static
void RenderViewContextMenu::RegisterMenuShownCallbackForTesting(
    base::OnceCallback<void(RenderViewContextMenu*)> cb) {
  *BraveGetMenuShownCallback() = std::move(cb);
}

void RenderViewContextMenu::NotifyMenuShown() {
  auto* cb = BraveGetMenuShownCallback();
  if (!cb->is_null()) {
    std::move(*cb).Run(this);
  }
}

#if BUILDFLAG(ENABLE_EMAIL_ALIASES)
void RenderViewContextMenu::BuildEmailAliasesMenu() {
  if (!email_aliases::features::IsEmailAliasesEnabled()) {
    return;
  }
  auto* email_aliases = GetEmailAliasesController(GetBrowser());
  if (!email_aliases || !email_aliases->IsAvailableFor(params_)) {
    return;
  }

  const auto autofill_anchor = [&]() -> std::optional<int> {
    constexpr int kAutofillAnchors[] = {
        IDC_CONTENT_CONTEXT_AUTOFILL_FALLBACK_PASSWORDS_SELECT_PASSWORD,
        IDC_CONTENT_CONTEXT_AUTOFILL_FALLBACK_PASSWORDS_SUGGEST_PASSWORD,
        IDC_CONTENT_CONTEXT_AUTOFILL_FALLBACK_PASSWORDS_IMPORT_PASSWORDS,
        IDC_CONTENT_CONTEXT_AUTOFILL_FALLBACK_PASSWORDS_USE_PASSKEY_FROM_ANOTHER_DEVICE};

    for (const auto anchor : kAutofillAnchors) {
      if (const auto index = menu_model_.GetIndexOfCommandId(anchor);
          index.has_value()) {
        return index;
      }
    }

    return std::nullopt;
  }();

  if (autofill_anchor.has_value()) {
    menu_model_.InsertItemWithStringIdAt(autofill_anchor.value() + 1,
                                         IDC_NEW_EMAIL_ALIAS,
                                         IDS_IDC_NEW_EMAIL_ALIAS);
  } else {
    menu_model_.AddSeparator(ui::NORMAL_SEPARATOR);
    menu_model_.AddItemWithStringId(IDC_NEW_EMAIL_ALIAS,
                                    IDS_IDC_NEW_EMAIL_ALIAS);
  }
}
#endif  // BUILDFLAG(ENABLE_EMAIL_ALIASES)
