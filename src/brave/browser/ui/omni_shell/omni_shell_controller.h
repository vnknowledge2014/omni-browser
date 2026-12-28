// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_OMNI_SHELL_OMNI_SHELL_CONTROLLER_H_
#define BRAVE_BROWSER_UI_OMNI_SHELL_OMNI_SHELL_CONTROLLER_H_

#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "base/containers/flat_map.h"
#include "base/containers/flat_set.h"
#include "base/functional/callback.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "base/scoped_observation.h"
#include "base/time/time.h"
#include "base/timer/timer.h"
#include "base/values.h"
#include "brave/browser/ui/omni_shell/omni_shell_host.h"
#include "chrome/browser/notifications/notification_display_service.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "chrome/browser/ui/tabs/tab_strip_model_observer.h"
#include "components/download/content/public/all_download_item_notifier.h"
#include "third_party/skia/include/core/SkRegion.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/gfx/geometry/rounded_corners_f.h"
#include "ui/views/view_tracker.h"
#include "url/gurl.h"

class BrowserView;
class BrowserWindowInterface;
class TabStripModel;

namespace content {
enum class KeyboardEventProcessingResult;
class WebContents;
}  // namespace content

namespace input {
struct NativeWebKeyboardEvent;
}  // namespace input

namespace views {
class Label;
class WebView;
class Widget;
}  // namespace views

namespace omni_shell {

class OmniPeekWebView;
class OmniShellWebView;
class OmniSplitPaneWebView;

// Coordinates Omni Browser's native Spatial WebUI shell (chrome://omni-shell/),
// MultiContentsView stage bounds, 120Hz View/NSView z-order layering,
// Peek preview WebView, Mach kernel memory stats, shortcuts, and TabStripModel
// synchronization for a single BrowserView window.
class OmniShellController : public OmniShellHost,
                            public TabStripModelObserver,
                            public NotificationDisplayService::Observer,
                            public download::AllDownloadItemNotifier::Observer {
 public:
  enum class ShellMode {
    kMain,
    kWorkspace,
    kLittleArc,
    kPrivate,
    kTor,
  };

  explicit OmniShellController(BrowserView* browser_view);
  OmniShellController(const OmniShellController&) = delete;
  OmniShellController& operator=(const OmniShellController&) = delete;
  ~OmniShellController() override;

  // Called during BraveBrowserView::AddedToWidget / layout / events:
  void Initialize();
  void Shutdown();

  bool IsActive() const { return active_; }
  ShellMode shell_mode() const { return shell_mode_; }
  bool IsOverlayActive() const { return overlay_active_; }
  bool IsSidebarHidden() const { return sidebar_hidden_; }
  bool IsPointInDraggableRegion(const gfx::Point& point_in_browser_view) const;

  gfx::Rect GetStageBounds(const gfx::Rect& client_bounds) const;

  void LayoutViews();
  void OnWidgetBoundsChanged(const gfx::Rect& bounds);
  void OnWidgetActivationChanged(bool active);
  void OnFullscreenStateChanged(bool fullscreen);
  void OnWindowMouseMoved(const gfx::Point& point_in_browser_view);

  // Intercepts global Chrome IDC_* commands and raw WebContents key events so
  // Omni shortcuts work smoothly across both Omni UI and web pages.
  bool MaybeHandleBrowserCommand(int command_id);
  bool MaybeHandleKeyboardEvent(const input::NativeWebKeyboardEvent& event);

  void UpdateDraggableRegion(const SkRegion& region);
  void OpenUrlFromShell(const GURL& url, bool background = false);
  void EmitZoomChangedEvent(content::WebContents* wc,
                            const std::string& tab_id,
                            base::DictValue* out_res = nullptr);

  // OmniShellHost:
  BrowserWindowInterface* GetBrowserWindow() override;
  bool OwnsWebContents(content::WebContents* contents) const override;
  bool IsMainWorkspaceHost() const override;
  void SyncViewport(const base::DictValue& layout_spec) override;
  void SetOverlayActive(const base::DictValue& payload) override;
  base::DictValue EnsureWebPaneInteractive(
      const base::DictValue& payload) override;
  void NotifySidebarHoverState(const base::DictValue& payload) override;
  base::DictValue GetLayerHitTestState() const override;

  base::DictValue HandleTabAction(const base::DictValue& payload) override;
  base::DictValue HandlePeekNavAction(const base::DictValue& payload) override;
  base::DictValue HandleWindowControl(
      const base::DictValue& payload) override;
  base::DictValue GetWindowMetrics() const override;

  void SetWindowBackgroundColor(const std::string& hex_or_theme) override;
  void ToggleTrafficLights(bool visible) override;

  void OpenLittleArc(const GURL& url) override;
  base::DictValue SyncLittleArc(const base::DictValue& payload) override;
  void PromoteLittleArc(const base::DictValue& payload) override;

  void OpenActiveDevTools(const std::string& tab_id,
                          const base::DictValue& opts) override;
  base::DictValue GetDevToolsState(const std::string& tab_id) const override;

  base::DictValue GetMemoryStats() const override;
  base::DictValue GetOptimizerState() const override;
  base::DictValue SetOptimizerMode(const std::string& mode) override;
  base::DictValue HibernateInactiveTabs() override;
  bool ToggleReaderMode(const std::string& tab_id,
                        std::optional<bool> force_state) override;
  bool SetMobileLite(const std::string& tab_id, bool enabled) override;
  base::DictValue GetTabModes(const std::string& tab_id) const override;

  base::ListValue CaptureLiveSnapshots() override;
  base::DictValue GetMruSnapshots(const base::ListValue& tab_ids) override;
  void CapturePageSnapshotAsync(
      const std::string& tab_id,
      base::OnceCallback<void(base::DictValue)> callback) override;
  void CaptureFullPageSnapshotAsync(
      const std::string& tab_id,
      base::OnceCallback<void(base::DictValue)> callback) override;
  void StartElementCapturePicker(const std::string& tab_id) override;
  void OnElementCapturePicked(const std::string& tab_id,
                              const base::DictValue& rect_payload) override;
  content::WebContents* GetWebContentsForOmniTabId(
      const std::string& tab_id) const override;
  content::WebContents* GetActiveWebContents() const override;
  std::vector<content::WebContents*> GetAllOpenTabWebContents() const override;

  void OpenNewWorkspaceWindow(const base::DictValue& opts) override;
  void OpenPrivateOrTorWindow(bool tor, const GURL& initial_url) override;

  base::DictValue HandlePrivateAction(
      const base::DictValue& payload) override;
  base::DictValue HandleWorkspaceAction(
      const base::DictValue& payload) override;

  bool ResolvePermissionPrompt(const std::string& prompt_id,
                               const std::string& decision) override;

  void OnTabStateUpdated(content::WebContents* contents) override;
  void OnFindResult(const std::string& tab_id,
                    int matches,
                    int active_ordinal) override;
  void OnTargetUrlChanged(content::WebContents* source,
                          const GURL& url) override;
  void OnWebContentsPaneFocused(const std::string& tab_id) override;
  void OnSplitPaneWebViewFocused(const std::string& tab_id);

  void DispatchOmniEvent(const std::string& channel,
                         base::Value payload) override;
  void SendOmniCommand(const std::string& command,
                       base::DictValue payload = base::DictValue()) override;
  void ShowNativeToast(const std::string& message) override;
  void ActivateMainWindow() override;
  std::string GetWindowModeString() const override;
  base::DictValue GetAuxiliarySummary() const override;

  // TabStripModelObserver:
  void OnTabStripModelChanged(
      TabStripModel* tab_strip_model,
      const TabStripModelChange& change,
      const TabStripSelectionChange& selection) override;
  void OnTabStripModelDestroyed(TabStripModel* tab_strip_model) override;

  // NotificationDisplayService::Observer:
  void OnNotificationDisplayed(
      const message_center::Notification& notification,
      const NotificationCommon::Metadata* metadata) override;
  void OnNotificationClosed(const std::string& notification_id) override;
  void OnNotificationDisplayServiceDestroyed(
      NotificationDisplayService* service) override;

  // download::AllDownloadItemNotifier::Observer:
  void OnDownloadCreated(content::DownloadManager* manager,
                         download::DownloadItem* item) override;
  void OnDownloadUpdated(content::DownloadManager* manager,
                         download::DownloadItem* item) override;

 private:
  GURL DefaultAuxiliaryUrl() const;
  std::string ResolveDevToolsMode(content::WebContents* wc) const;
  void CopyActiveCleanUrlWithToast();
  void CycleAuxiliaryTab(int delta);
  void BurnPrivateSession();
  void EnsureAuxiliaryInitialTab();
  void UpdateZOrder();
  void FocusWebContents(content::WebContents* wc);
  void FocusShellWebView();
  bool IsShellWebViewFocused() const;
  void FocusPeekWebView();
  bool IsPeekWebViewFocused() const;
  void CheckTopEdgeMousePosition();
  void StartOrStopShellOverlayWatchdog();
  void CheckShellOverlayWatchdog();
  void ClearSplitChromeHover(bool notify_shell);
  void PushTorBootstrapPoll();
  content::WebContents* EnsureTabForOmniId(const std::string& tab_id,
                                           const GURL& url,
                                           bool activate,
                                           bool initial_muted = false);
  void MaybeAdoptUnclaimedMainTab(content::WebContents* wc,
                                  bool foreground_hint);
  int FindTabIndexByOmniId(const std::string& tab_id) const;
  GURL NormalizeOmniUrl(const std::string& raw) const;
  void CaptureMruThumbnailForTab(content::WebContents* wc,
                                 const std::string& tab_id);
  base::DictValue BuildAuxiliaryTabsList(
      std::string* out_active_id) const;
  base::DictValue BuildPrivateStateDict() const;
  base::DictValue BuildWorkspaceStateDict() const;
  void PushAuxiliaryState();
  void CloseBrowserTabOrWindow(content::WebContents* wc);
  void DetachWebContentsFromSplitPaneViews(content::WebContents* wc);
  void DetachAllSplitPaneViews();
  bool IsPointInSplitChromeZone(const gfx::Point& pt,
                                bool sticky,
                                std::string* out_zone = nullptr,
                                std::string* out_hovered_pane_id = nullptr) const;
  void HideToastWidget();

  struct SplitPaneLayoutItem {
    SplitPaneLayoutItem();
    ~SplitPaneLayoutItem();
    SplitPaneLayoutItem(const SplitPaneLayoutItem&);
    SplitPaneLayoutItem& operator=(const SplitPaneLayoutItem&);
    SplitPaneLayoutItem(SplitPaneLayoutItem&&);
    SplitPaneLayoutItem& operator=(SplitPaneLayoutItem&&);
    std::string tab_id;
    gfx::Rect bounds;
    raw_ptr<content::WebContents> wc = nullptr;
  };

  raw_ptr<BrowserView> browser_view_ = nullptr;
  raw_ptr<OmniShellWebView> omni_shell_web_view_ = nullptr;
  raw_ptr<OmniPeekWebView> peek_web_view_ = nullptr;
  std::vector<raw_ptr<OmniSplitPaneWebView>> split_pane_views_;
  std::vector<SplitPaneLayoutItem> secondary_split_panes_;
  std::vector<gfx::Rect> split_pane_rects_;
  std::vector<std::string> split_pane_tab_ids_;
  std::vector<gfx::Rect> split_gutter_rects_;
  bool split_chrome_hover_ = false;
  bool split_bar_pinned_ = false;
  std::string split_chrome_zone_;
  std::string split_hovered_pane_tab_id_;
  std::string focused_split_tab_id_;
  bool split_dragging_ = false;
  std::unique_ptr<views::Widget> toast_widget_;
  views::ViewTracker toast_label_tracker_;
  base::OneShotTimer toast_timer_;
  base::OneShotTimer preview_hover_timer_;
  base::RepeatingTimer top_edge_watchdog_timer_;
  base::RepeatingTimer shell_overlay_watchdog_timer_;
  base::RepeatingTimer tor_status_poll_timer_;
  int split_hover_outside_ticks_ = 0;
  int floating_outside_ticks_ = 0;
  GURL pending_preview_url_;
  std::string pending_preview_tab_id_;
  bool shift_preview_visible_ = false;

  bool active_ = false;
  bool initialized_ = false;
  ShellMode shell_mode_ = ShellMode::kMain;
  GURL initial_url_;
  std::string window_id_;
  std::string workspace_space_id_;
  std::string dev_tools_mode_ = "closed";
  std::string optimizer_mode_ = "balanced";

  gfx::Rect stage_bounds_;
  bool has_explicit_stage_bounds_ = false;
  int sidebar_offset_ = 268;
  int top_inset_ = 8;
  int dia_right_inset_ = 0;

  bool sidebar_hidden_ = false;
  bool floating_open_ = false;
  bool top_edge_hover_ = false;
  int top_edge_outside_ticks_ = 0;
  int sidebar_width_ = 260;
  bool auxiliary_sidebar_collapsed_ = false;
  int auxiliary_sidebar_width_ = 244;

  bool overlay_active_ = false;
  bool top_peek_active_ = false;
  bool top_peek_input_focused_ = false;
  bool studio_active_ = false;
  std::optional<gfx::RoundedCornersF> last_mcv_radii_;
  bool command_above_peek_ = false;
  bool peek_visible_ = false;
  bool fullscreen_ = false;
  bool aux_find_bar_open_ = false;
  int aux_devtools_size_ = 0;
  std::string last_pushed_tor_state_;
  gfx::Rect peek_bounds_;
  std::string peek_url_;

  int last_z_state_ = -1;
  int next_aux_tab_seq_ = 1;
  int next_adopted_tab_seq_ = 1;
  std::string pending_adopted_tab_id_;
  base::TimeTicks pending_adopted_until_;
  bool creating_omni_tab_ = false;
  bool syncing_viewport_ = false;
  SkRegion draggable_region_;
  std::vector<base::WeakPtr<content::WebContents>> unclaimed_startup_tabs_;
  base::flat_map<std::string, bool> reader_mode_tabs_;
  base::flat_map<std::string, bool> mobile_lite_tabs_;
  base::flat_set<std::string> restored_tab_state_ids_;
  base::flat_map<std::string, std::string> mru_snapshots_;
  raw_ptr<TabStripModel> observed_tab_strip_model_ = nullptr;
  base::ScopedObservation<NotificationDisplayService,
                          NotificationDisplayService::Observer>
      notification_observation_{this};
  std::unique_ptr<download::AllDownloadItemNotifier> download_notifier_;
  base::flat_set<uint32_t> active_download_ids_;
  base::flat_set<uint32_t> completed_download_ids_;

  base::WeakPtrFactory<OmniShellController> weak_factory_{this};
};

}  // namespace omni_shell

#endif  // BRAVE_BROWSER_UI_OMNI_SHELL_OMNI_SHELL_CONTROLLER_H_
