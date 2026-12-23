// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include <cstring>
#include <memory>
#include <string>
#include <vector>

#include "base/time/time.h"
#include "brave/browser/ui/arc/arc_sidebar_view.h"
#include "brave/browser/ui/views/frame/arc_browser_frame_view.h"
#include "brave/browser/ui/views/frame/arc_browser_frame_view_linux.h"
#include "brave/browser/ui/views/frame/arc_browser_frame_view_mac.h"
#include "brave/browser/ui/views/frame/arc_browser_frame_view_win.h"
#include "brave/chromium_src/chrome/browser/ui/views/frame/browser_non_client_frame_view_factory_views.h"
#include "brave/chromium_src/chrome/browser/ui/views/frame/browser_view.h"
#include "brave/components/arc/drm/arc_drm_constants.h"
#include "brave/components/arc/drm/arc_drm_manager.h"
#include "brave/components/arc/drm/arc_drm_test_key_authority.h"
#include "brave/components/arc/drm/arc_drm_types.h"
#include "brave/components/arc/drm/arc_mediafoundation_playready_cdm.h"
#include "brave/components/arc/drm/arc_sample_decryptor.h"
#include "brave/components/arc/drm/arc_widevine_cdm_adapter.h"
#include "brave/components/arc/drm/arc_widevine_vmp_authenticator.h"
#include "chrome/browser/ui/views/frame/browser_non_client_frame_view.h"
#include "testing/gtest/include/gtest/gtest.h"

namespace brave {
namespace {

// =============================================================================
// 1. FRAMELESS WINDOW UNIT TESTS (Requirement R1)
// =============================================================================

TEST(ArcBrowserFrameViewTest, CommonBaseHitTestingAndBorders) {
  ArcBrowserFrameView frame_view;
  frame_view.SetBounds(0, 0, 1000, 700);

  // Resize border tests (restored mode)
  EXPECT_EQ(frame_view.NonClientHitTest(gfx::Point(2, 2)), kHitTestTopLeft);
  EXPECT_EQ(frame_view.NonClientHitTest(gfx::Point(998, 2)), kHitTestTopRight);
  EXPECT_EQ(frame_view.NonClientHitTest(gfx::Point(2, 698)), kHitTestBottomLeft);
  EXPECT_EQ(frame_view.NonClientHitTest(gfx::Point(998, 698)), kHitTestBottomRight);
  EXPECT_EQ(frame_view.NonClientHitTest(gfx::Point(500, 2)), kHitTestTop);
  EXPECT_EQ(frame_view.NonClientHitTest(gfx::Point(2, 350)), kHitTestLeft);
  EXPECT_EQ(frame_view.NonClientHitTest(gfx::Point(998, 350)), kHitTestRight);
  EXPECT_EQ(frame_view.NonClientHitTest(gfx::Point(500, 698)), kHitTestBottom);

  // Top gutter drag test (inside borders, y < 8)
  EXPECT_EQ(frame_view.NonClientHitTest(gfx::Point(500, 5)), kHitTestCaption);

  // Maximized mode disables resize borders
  frame_view.SetMaximized(true);
  EXPECT_NE(frame_view.NonClientHitTest(gfx::Point(2, 2)), kHitTestTopLeft);

  // Fullscreen mode disables gutter drag
  frame_view.SetFullscreen(true);
  EXPECT_EQ(frame_view.NonClientHitTest(gfx::Point(500, 5)), kHitTestClient);
}

TEST(ArcBrowserFrameViewMacTest, TrafficLightsGeometryAndCoordinateConversion) {
  ArcBrowserFrameViewMac mac_frame;
  mac_frame.SetBounds(0, 0, 1200, 800);

  gfx::Rect cluster = mac_frame.GetTrafficLightsBounds();
  EXPECT_EQ(cluster.x(), ArcBrowserFrameViewMac::kTrafficLightsX);
  EXPECT_EQ(cluster.y(), ArcBrowserFrameViewMac::kTrafficLightsY);
  EXPECT_EQ(cluster.width(), ArcBrowserFrameViewMac::kTrafficLightsClusterWidth);
  EXPECT_EQ(cluster.height(), ArcBrowserFrameViewMac::kTrafficLightsClusterHeight);

  // Test round-trip coordinate conversion between AppKit (bottom-left) and Views (top-left)
  gfx::Rect views_rect(12, 13, 12, 12);
  int window_height = 800;
  gfx::Rect cocoa_rect = ArcBrowserFrameViewMac::ViewsToCocoaRect(views_rect, window_height);
  EXPECT_EQ(cocoa_rect.x(), 12);
  EXPECT_EQ(cocoa_rect.y(), 800 - (13 + 12));  // 775

  gfx::Rect recovered_rect = ArcBrowserFrameViewMac::CocoaToViewsRect(cocoa_rect, window_height);
  EXPECT_EQ(recovered_rect, views_rect);
}

TEST(ArcBrowserFrameViewMacTest, TrafficLightsHitTestingAndFullscreenCollapse) {
  ArcBrowserFrameViewMac mac_frame;
  mac_frame.SetBounds(0, 0, 1200, 800);

  // Close, Miniaturize, Zoom button hit-tests
  EXPECT_EQ(mac_frame.NonClientHitTest(gfx::Point(18, 18)), kHitTestClose);
  EXPECT_EQ(mac_frame.NonClientHitTest(gfx::Point(38, 18)), kHitTestMinButton);
  EXPECT_EQ(mac_frame.NonClientHitTest(gfx::Point(58, 18)), kHitTestMaxButton);

  // Hover state toggle
  mac_frame.SetTrafficLightsHovered(true);
  EXPECT_TRUE(mac_frame.is_traffic_lights_hovered());

  // In native fullscreen, traffic lights move to OS menubar
  mac_frame.SetFullscreen(true);
  EXPECT_TRUE(mac_frame.is_fullscreen());
  // Hit-testing former traffic light coordinate in fullscreen returns client, not close
  EXPECT_NE(mac_frame.NonClientHitTest(gfx::Point(18, 18)), kHitTestClose);
}

TEST(ArcBrowserFrameViewWinTest, DwmBackdropAndSnapLayoutsMaximize) {
  ArcBrowserFrameViewWin win_frame;
  win_frame.SetBounds(0, 0, 1200, 800);

  // Verify DWM backdrop & dark mode state
  win_frame.SetBackdropType(DwmBackdropType::kMica);
  EXPECT_EQ(win_frame.backdrop_type(), DwmBackdropType::kMica);
  win_frame.SetBackdropType(DwmBackdropType::kAcrylic);
  EXPECT_EQ(win_frame.backdrop_type(), DwmBackdropType::kAcrylic);
  win_frame.SetImmersiveDarkMode(true);
  EXPECT_TRUE(win_frame.is_immersive_dark_mode());

  // Windows 11 Snap Layouts: Hit testing maximize button returns kHitTestMaxButton (HTMAXBUTTON = 9)
  gfx::Rect max_bounds = win_frame.GetMaximizeButtonBounds();
  gfx::Point max_center(max_bounds.x() + max_bounds.width() / 2,
                        max_bounds.y() + max_bounds.height() / 2);
  EXPECT_EQ(win_frame.NonClientHitTest(max_center), kHitTestMaxButton);

  // Resize border takes priority over caption buttons when unmaximized
  EXPECT_EQ(win_frame.NonClientHitTest(gfx::Point(1198, 2)), kHitTestTopRight);
  EXPECT_EQ(win_frame.NonClientHitTest(gfx::Point(1180, 2)), kHitTestTop);

  // Close button returns kHitTestClose
  EXPECT_EQ(win_frame.NonClientHitTest(gfx::Point(1190, 14)), kHitTestClose);

  // Maximized window adds 8px padding compensation
  win_frame.SetMaximized(true);
  EXPECT_TRUE(win_frame.is_maximized());
  EXPECT_EQ(win_frame.max_button()->button_type(), ArcCaptionButton::Type::kRestore);

  // Maximized close button expands to top-right screen corner (Fitts's Law)
  EXPECT_EQ(win_frame.NonClientHitTest(gfx::Point(1199, 0)), kHitTestClose);
  EXPECT_EQ(win_frame.NonClientHitTest(gfx::Point(1199, 20)), kHitTestClose);
}

TEST(ArcBrowserFrameViewLinuxTest, CsdLayoutAndDynamicButtonOrdering) {
  ArcBrowserFrameViewLinux linux_frame;
  linux_frame.SetBounds(0, 0, 1200, 800);

  // Default ordering ":minimize,maximize,close" (trailing buttons on right)
  EXPECT_FALSE(linux_frame.has_leading_buttons());
  EXPECT_TRUE(linux_frame.has_trailing_buttons());
  EXPECT_EQ(linux_frame.GetEffectiveBorderRadius(), 10);

  // Maximized mode removes rounded corners
  linux_frame.SetMaximized(true);
  EXPECT_EQ(linux_frame.GetEffectiveBorderRadius(), 0);
  linux_frame.SetMaximized(false);

  // Switch to left-aligned button ordering: "close,minimize,maximize:"
  linux_frame.SetButtonOrdering("close,minimize,maximize:");
  EXPECT_TRUE(linux_frame.has_leading_buttons());
  EXPECT_FALSE(linux_frame.has_trailing_buttons());

  // Hit test leading close button
  EXPECT_EQ(linux_frame.NonClientHitTest(gfx::Point(15, 12)), kHitTestClose);

  // Switch to layout string with extra whitespace: " close , minimize : maximize "
  linux_frame.SetButtonOrdering(" close , minimize : maximize ");
  EXPECT_TRUE(linux_frame.has_leading_buttons());
  EXPECT_TRUE(linux_frame.has_trailing_buttons());
  EXPECT_EQ(linux_frame.NonClientHitTest(gfx::Point(15, 12)), kHitTestClose);
}

// =============================================================================
// 2. COMMERCIAL DRM SUBSYSTEM TESTS (Requirement R2)
// =============================================================================

TEST(ArcSampleDecryptorTest, Aes128CtrDecryption) {
  // Test AES-128-CTR with known test vector
  std::vector<uint8_t> key = {
      0x2b, 0x7e, 0x15, 0x16, 0x28, 0xae, 0xd2, 0xa6,
      0xab, 0xf7, 0x15, 0x88, 0x09, 0xcf, 0x4f, 0x3c
  };
  std::vector<uint8_t> iv = {
      0xf0, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7,
      0xf8, 0xf9, 0xfa, 0xfb, 0xfc, 0xfd, 0xfe, 0xff
  };
  std::vector<uint8_t> plain = {
      'R', 'e', '-', 'A', 'r', 'c', ' ', 'D', 'R', 'M', ' ', 'C', 'E', 'N', 'C', '!'
  };

  std::vector<uint8_t> cipher;
  ArcDrmStatusCode status = ArcSampleDecryptor::DecryptAes128Ctr(key, iv, plain, &cipher);
  EXPECT_EQ(status, ArcDrmStatusCode::kSuccess);
  EXPECT_NE(cipher, plain);

  std::vector<uint8_t> recovered;
  status = ArcSampleDecryptor::DecryptAes128Ctr(key, iv, cipher, &recovered);
  EXPECT_EQ(status, ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(recovered, plain);
}

TEST(ArcSampleDecryptorTest, SubsampleMappingAndCbcsPattern) {
  ArcSampleDecryptor decryptor;
  std::vector<uint8_t> key = ArcDrmTestKeyAuthority::GenerateTestKey("cbcs_key");
  std::vector<uint8_t> iv(16, 0x55);

  // Plaintext with 32 bytes (2 blocks of 16)
  std::vector<uint8_t> plain(32);
  for (size_t i = 0; i < plain.size(); ++i) {
    plain[i] = static_cast<uint8_t>(i & 0xFF);
  }

  // 1:9 pattern
  ArcEncryptionPattern pattern{1, 9};
  std::vector<ArcSubsampleEntry> subsamples = {{8, 24}};  // 8 clear bytes, 24 cipher bytes

  std::vector<uint8_t> encrypted = ArcDrmTestKeyAuthority::EncryptSampleForTesting(
      ArcEncryptionScheme::kCbcs, key, iv, plain, subsamples, pattern);
  EXPECT_EQ(encrypted.size(), plain.size());
  // Clear bytes match verbatim
  for (size_t i = 0; i < 8; ++i) {
    EXPECT_EQ(encrypted[i], plain[i]);
  }

  std::vector<uint8_t> decrypted;
  ArcDrmStatusCode status = decryptor.DecryptSample(
      ArcEncryptionScheme::kCbcs, key, iv, encrypted, subsamples, pattern, &decrypted);
  EXPECT_EQ(status, ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(decrypted, plain);
}

TEST(ArcSampleDecryptorTest, SubsampleSafeSubtractionBoundsCheck) {
  ArcSampleDecryptor decryptor;
  std::vector<uint8_t> key(16, 0x42);
  std::vector<uint8_t> iv(16, 0x01);
  std::vector<uint8_t> input(64, 0xAA);
  std::vector<uint8_t> output;

  // Subsample with extreme clear_bytes near overflow
  std::vector<ArcSubsampleEntry> subs = {
      {SIZE_MAX - 10, 16}
  };
  ArcDrmStatusCode status = decryptor.DecryptSample(
      ArcEncryptionScheme::kCenc, key, iv, input, subs, ArcEncryptionPattern{0, 0}, &output);
  EXPECT_EQ(status, ArcDrmStatusCode::kDecryptionFailed);
}

TEST(ArcWidevineVmpAuthenticatorTest, Sha256AndSignatureVerification) {
  ArcWidevineVmpAuthenticator auth;

  std::vector<uint8_t> sample_data = {'A', 'r', 'c', 'B', 'i', 'n', 'a', 'r', 'y'};
  std::vector<uint8_t> digest = ArcWidevineVmpAuthenticator::ComputeSha256(sample_data);
  EXPECT_EQ(digest.size(), 32u);

  // Valid signature matching digest
  ArcVmpStatus status = auth.AuthenticateBinary(sample_data, digest);
  EXPECT_EQ(status, ArcVmpStatus::kAttestedValid);
  EXPECT_TRUE(auth.is_vmp_attested());

  // Corrupted signature
  std::vector<uint8_t> bad_sig = digest;
  bad_sig[0] ^= 0xFF;
  status = auth.AuthenticateBinary(sample_data, bad_sig);
  EXPECT_EQ(status, ArcVmpStatus::kSignatureMismatch);

  // Revocation marker
  std::vector<uint8_t> revoked_sig = {0xDE, 0xAD, 0xBE, 0xEF};
  status = auth.AuthenticateBinary(sample_data, revoked_sig);
  EXPECT_EQ(status, ArcVmpStatus::kBinaryRevoked);
}

TEST(ArcWidevineCdmAdapterTest, EmeSessionLifecycleAndDecryption) {
  ArcWidevineCdmAdapter cdm;
  ArcDrmKeyPolicy policy;
  policy.allow_software_fallback = true;
  cdm.Initialize(policy, nullptr);

  std::vector<uint8_t> test_kid = ArcDrmTestKeyAuthority::GenerateTestKid("wv_test");
  std::vector<uint8_t> pssh = ArcDrmTestKeyAuthority::CreateWidevinePssh(test_kid);

  std::string session_id;
  std::vector<uint8_t> challenge;
  ArcCdmMessageType msg_type;
  ArcDrmStatusCode status = cdm.CreateSessionAndGenerateRequest(
      ArcCdmSessionType::kTemporary, "cenc", pssh, &session_id, &challenge, &msg_type);

  EXPECT_EQ(status, ArcDrmStatusCode::kSuccess);
  EXPECT_FALSE(session_id.empty());
  EXPECT_FALSE(challenge.empty());
  EXPECT_EQ(msg_type, ArcCdmMessageType::kLicenseRequest);
  EXPECT_EQ(cdm.GetSessionState(session_id), ArcCdmSessionState::kWaitingForKey);

  // Process synthetic license challenge offline
  ArcDrmTestKeyAuthority authority;
  std::vector<uint8_t> test_key = ArcDrmTestKeyAuthority::GenerateTestKey("wv_test_key");
  std::vector<uint8_t> license_response;
  status = authority.ProcessLicenseChallenge(
      challenge, test_key, ArcPlayReadySecurityLevel::kSL2000,
      ArcHdcpVersion::kHdcp1_4, base::Days(30), &license_response);
  EXPECT_EQ(status, ArcDrmStatusCode::kSuccess);

  // Update CDM with license
  status = cdm.UpdateSession(session_id, license_response);
  EXPECT_EQ(status, ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(cdm.GetSessionState(session_id), ArcCdmSessionState::kKeyUsable);

  // Decrypt sample buffer
  std::vector<uint8_t> plain = {'W', 'i', 'd', 'e', 'v', 'i', 'n', 'e', 'C', 'D', 'M', 'O', 'K'};
  std::vector<uint8_t> iv(16, 0x11);
  std::vector<uint8_t> encrypted = ArcDrmTestKeyAuthority::EncryptSampleForTesting(
      ArcEncryptionScheme::kCenc, test_key, iv, plain, {}, {});

  ArcDrmSampleBuffer sample;
  sample.scheme = ArcEncryptionScheme::kCenc;
  sample.key_id = test_kid;
  sample.iv = iv;
  sample.data = encrypted;

  std::vector<uint8_t> decrypted;
  status = cdm.DecryptSample(session_id, sample, &decrypted);
  EXPECT_EQ(status, ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(decrypted, plain);

  // Close session
  status = cdm.CloseSession(session_id);
  EXPECT_EQ(status, ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(cdm.GetSessionState(session_id), ArcCdmSessionState::kClosed);

  // Updating a closed session must return kInvalidStateError
  EXPECT_EQ(cdm.UpdateSession(session_id, license_response),
            ArcDrmStatusCode::kInvalidStateError);
}

TEST(ArcPlayReadyCdmTest, Sl2000AndSl3000PolicyNegotiation) {
  ArcMediaFoundationPlayReadyCdm pr_cdm;
  pr_cdm.Initialize(ArcPlayReadySecurityLevel::kSL3000, ArcHdcpVersion::kHdcp2_2, true);

  // SL3000 granted when hardware TEE + HDCP 2.2 available
  ArcPlayReadySecurityLevel granted;
  bool ok = pr_cdm.NegotiateSecurityLevel(
      ArcPlayReadySecurityLevel::kSL3000, true, true, &granted);
  EXPECT_TRUE(ok);
  EXPECT_EQ(granted, ArcPlayReadySecurityLevel::kSL3000);

  // SL3000 gracefully falls back to SL2000 when hardware TEE is missing
  ok = pr_cdm.NegotiateSecurityLevel(
      ArcPlayReadySecurityLevel::kSL3000, false, false, &granted);
  EXPECT_TRUE(ok);
  EXPECT_EQ(granted, ArcPlayReadySecurityLevel::kSL2000);

  // PlayReady EME Session Flow
  std::vector<uint8_t> kid = ArcDrmTestKeyAuthority::GenerateTestKid("pr_test");
  std::vector<uint8_t> pssh = ArcDrmTestKeyAuthority::CreatePlayReadyPssh(kid);

  std::string session_id;
  std::vector<uint8_t> challenge;
  ArcDrmStatusCode status = pr_cdm.CreateSessionAndGenerateRequest(
      ArcCdmSessionType::kTemporary, pssh, &session_id, &challenge);
  EXPECT_EQ(status, ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(pr_cdm.session_state(), ArcCdmSessionState::kWaitingForKey);

  std::vector<uint8_t> key = ArcDrmTestKeyAuthority::GenerateTestKey("pr_test_key");
  ArcDrmTestKeyAuthority authority;
  std::vector<uint8_t> response;
  authority.ProcessLicenseChallenge(
      challenge, key, ArcPlayReadySecurityLevel::kSL2000,
      ArcHdcpVersion::kHdcp1_4, base::Days(30), &response);

  status = pr_cdm.UpdateSession(session_id, response);
  EXPECT_EQ(status, ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(pr_cdm.session_state(), ArcCdmSessionState::kKeyUsable);
}

TEST(ArcDrmManagerTest, KeySystemSupportAndRouting) {
  ArcDrmManager manager;

  EXPECT_TRUE(ArcDrmManager::IsKeySystemSupported(ArcKeySystem::kWidevine));
  EXPECT_TRUE(ArcDrmManager::IsKeySystemSupported(ArcKeySystem::kClearKey));
  EXPECT_TRUE(ArcDrmManager::IsKeySystemSupported(ArcKeySystem::kPlayReady));

  EXPECT_EQ(ArcDrmManager::ParseKeySystemString(kArcWidevineKeySystem), ArcKeySystem::kWidevine);
  EXPECT_EQ(ArcDrmManager::ParseKeySystemString(kArcPlayReadyKeySystem), ArcKeySystem::kPlayReady);
  EXPECT_EQ(ArcDrmManager::ParseKeySystemString(kArcClearKeySystem), ArcKeySystem::kClearKey);
  EXPECT_EQ(ArcDrmManager::ParseKeySystemString(kArcFairPlayKeySystem), ArcKeySystem::kFairPlay);

  ArcDrmKeyPolicy policy;
  auto wv_adapter = manager.CreateWidevineAdapter(policy);
  EXPECT_NE(wv_adapter, nullptr);

  auto pr_cdm = manager.CreatePlayReadyCdm(
      ArcPlayReadySecurityLevel::kSL2000, ArcHdcpVersion::kHdcp1_4);
  EXPECT_NE(pr_cdm, nullptr);
}

// =============================================================================
// 3. ROUND 2 FORENSIC HARDENING & CHROMIUM INTEGRATION TESTS
// =============================================================================

TEST(ArcBrowserFrameFactoryAndLifecycleTest, BrowserNonClientFrameViewInheritanceAndFactory) {
  auto mac_frame = CreateArcBrowserNonClientFrameViewForPlatform(ArcFramePlatform::kMac);
  auto win_frame = CreateArcBrowserNonClientFrameViewForPlatform(ArcFramePlatform::kWindows);
  auto linux_frame = CreateArcBrowserNonClientFrameViewForPlatform(ArcFramePlatform::kLinux);
  auto host_os_frame = CreateArcBrowserNonClientFrameView();

  ASSERT_NE(mac_frame, nullptr);
  ASSERT_NE(win_frame, nullptr);
  ASSERT_NE(linux_frame, nullptr);
  ASSERT_NE(host_os_frame, nullptr);

  // Verify inheritance from BrowserNonClientFrameView and views::NonClientFrameView
  BrowserNonClientFrameView* bnc_mac = mac_frame.get();
  BrowserNonClientFrameView* bnc_win = win_frame.get();
  BrowserNonClientFrameView* bnc_linux = linux_frame.get();
  views::NonClientFrameView* views_nc = host_os_frame.get();
  ASSERT_NE(bnc_mac, nullptr);
  ASSERT_NE(bnc_win, nullptr);
  ASSERT_NE(bnc_linux, nullptr);
  ASSERT_NE(views_nc, nullptr);

  // Exercise BrowserNonClientFrameView virtual interface hooks
  for (BrowserNonClientFrameView* frame : {bnc_mac, bnc_win, bnc_linux}) {
    frame->UpdateWindowIcon();
    frame->UpdateWindowTitle();
    frame->SizeConstraintsChanged();
    frame->ResetWindowControls();
  }

  mac_frame->SetBounds(0, 0, 1200, 800);
  EXPECT_EQ(mac_frame->NonClientHitTest(gfx::Point(18, 18)), kHitTestClose);

  win_frame->SetBounds(0, 0, 1200, 800);
  auto* win_concrete = static_cast<ArcBrowserFrameViewWin*>(win_frame.get());
  gfx::Rect max_rect = win_concrete->GetMaximizeButtonBounds();
  EXPECT_EQ(win_frame->NonClientHitTest(
                gfx::Point(max_rect.x() + 5, max_rect.y() + 5)),
            kHitTestMaxButton);

  linux_frame->SetBounds(0, 0, 1200, 800);
  auto* linux_concrete = static_cast<ArcBrowserFrameViewLinux*>(linux_frame.get());
  EXPECT_EQ(linux_concrete->GetEffectiveBorderRadius(), 10);
  linux_frame->SetMaximized(true);
  EXPECT_EQ(linux_concrete->GetEffectiveBorderRadius(), 0);
}

TEST(ArcBrowserFrameFactoryAndLifecycleTest, ProcessFullscreenAndSafeBidirectionalDestruction) {
  ArcSidebarModel sidebar_model;
  auto coordinator = std::make_unique<SpaceTabModelCoordinator>(&sidebar_model, nullptr);
  ArcCommandBarController cmd_controller(&sidebar_model, nullptr);

  Profile profile("profile_m4_frame");
  auto browser = std::make_unique<Browser>(&profile);
  BraveArcBrowserViewHost host(
      std::move(browser), coordinator.get(), &sidebar_model, &cmd_controller);
  host.SetBounds(0, 0, 1280, 800);

  // 1. Bind macOS frame and verify ProcessFullscreen end-to-end propagation
  auto mac_frame = CreateArcBrowserNonClientFrameViewForPlatform(ArcFramePlatform::kMac, &host);
  mac_frame->SetBounds(0, 0, 1280, 800);
  EXPECT_EQ(mac_frame->browser_view_host(), &host);
  EXPECT_EQ(host.browser_frame_view(), mac_frame.get());
  ASSERT_NE(mac_frame->sidebar_view(), nullptr);
  EXPECT_EQ(mac_frame->sidebar_view()->header_view()->traffic_lights_offset(),
            ArcBrowserFrameViewMac::kHeaderTrafficLightsOffset);

  host.ProcessFullscreen(true);
  EXPECT_TRUE(host.is_fullscreen());
  EXPECT_TRUE(mac_frame->is_fullscreen());
  EXPECT_EQ(mac_frame->sidebar_view()->header_view()->traffic_lights_offset(), 0);

  host.ProcessFullscreen(false);
  EXPECT_FALSE(host.is_fullscreen());
  EXPECT_FALSE(mac_frame->is_fullscreen());
  EXPECT_EQ(mac_frame->sidebar_view()->header_view()->traffic_lights_offset(),
            ArcBrowserFrameViewMac::kHeaderTrafficLightsOffset);

  // 2. Replace with Windows 11 frame; verify old mac_frame safely unlinks AND
  // sidebar header traffic_lights_offset resets from 70px to 0px on Windows 11.
  auto win_frame = CreateArcBrowserNonClientFrameViewForPlatform(ArcFramePlatform::kWindows, &host);
  win_frame->SetBounds(0, 0, 1280, 800);
  EXPECT_EQ(mac_frame->browser_view_host(), nullptr);
  EXPECT_EQ(mac_frame->sidebar_view(), nullptr);
  EXPECT_EQ(host.browser_frame_view(), win_frame.get());
  ASSERT_NE(win_frame->sidebar_view(), nullptr);
  EXPECT_EQ(win_frame->sidebar_view()->header_view()->traffic_lights_offset(), 0);

  auto* win_concrete = static_cast<ArcBrowserFrameViewWin*>(win_frame.get());
  host.ProcessFullscreen(true);
  EXPECT_TRUE(win_frame->is_fullscreen());
  EXPECT_FALSE(win_concrete->min_button()->GetVisible());
  EXPECT_FALSE(win_concrete->max_button()->GetVisible());
  EXPECT_FALSE(win_concrete->close_button()->GetVisible());

  host.ProcessFullscreen(false);
  EXPECT_FALSE(win_frame->is_fullscreen());
  EXPECT_TRUE(win_concrete->min_button()->GetVisible());
  EXPECT_TRUE(win_concrete->max_button()->GetVisible());
  EXPECT_TRUE(win_concrete->close_button()->GetVisible());

  // 3. Destruction order A: Frame destroyed BEFORE Host
  win_frame.reset();
  EXPECT_EQ(host.browser_frame_view(), nullptr);
  host.ProcessFullscreen(true);
  EXPECT_TRUE(host.is_fullscreen());
  host.ProcessFullscreen(false);

  // 4. Destruction order B: Host destroyed BEFORE Frame (zero dangling raw_ptr)
  auto frame_outliving_host =
      CreateArcBrowserNonClientFrameViewForPlatform(ArcFramePlatform::kMac);
  frame_outliving_host->SetBounds(0, 0, 1280, 800);
  {
    auto browser2 = std::make_unique<Browser>(&profile);
    auto transient_host = std::make_unique<BraveArcBrowserViewHost>(
        std::move(browser2), coordinator.get(), &sidebar_model, &cmd_controller);
    transient_host->SetBounds(0, 0, 1280, 800);
    frame_outliving_host->SetBrowserViewHost(transient_host.get());
    EXPECT_EQ(transient_host->browser_frame_view(), frame_outliving_host.get());
    EXPECT_NE(frame_outliving_host->sidebar_view(), nullptr);
  }
  EXPECT_EQ(frame_outliving_host->browser_view_host(), nullptr);
  EXPECT_EQ(frame_outliving_host->sidebar_view(), nullptr);
  frame_outliving_host->SetFullscreen(true);
  frame_outliving_host->SetFullscreen(false);
  frame_outliving_host->Layout();
  EXPECT_EQ(frame_outliving_host->NonClientHitTest(gfx::Point(18, 18)), kHitTestClose);
}

TEST(ArcBrowserFrameFactoryAndLifecycleTest, ExplicitSidebarBindingAndExternalSidebarDestructionNoUAF) {
  ArcSidebarModel sidebar_model;
  auto coordinator = std::make_unique<SpaceTabModelCoordinator>(&sidebar_model, nullptr);
  ArcCommandBarController cmd_controller(&sidebar_model, nullptr);
  Profile profile("profile_m4_sidebar_lifetime");

  // Case A: Factory invoked with BOTH host and host->composite_browser_view()->sidebar_view(),
  // then host is destroyed while frame survives.
  std::unique_ptr<ArcBrowserFrameView> frame_with_both;
  {
    auto browser = std::make_unique<Browser>(&profile);
    auto transient_host = std::make_unique<BraveArcBrowserViewHost>(
        std::move(browser), coordinator.get(), &sidebar_model, &cmd_controller);
    transient_host->SetBounds(0, 0, 1280, 800);
    frame_with_both = CreateArcBrowserNonClientFrameViewForPlatform(
        ArcFramePlatform::kMac,
        transient_host.get(),
        transient_host->composite_browser_view()->sidebar_view());
    frame_with_both->SetBounds(0, 0, 1280, 800);
    ASSERT_NE(frame_with_both->sidebar_view(), nullptr);
  }
  EXPECT_EQ(frame_with_both->browser_view_host(), nullptr);
  EXPECT_EQ(frame_with_both->sidebar_view(), nullptr);
  frame_with_both->SetFullscreen(true);
  frame_with_both->SetFullscreen(false);
  frame_with_both->Layout();
  EXPECT_EQ(frame_with_both->NonClientHitTest(gfx::Point(100, 18)), kHitTestClient);

  // Case B: Standalone externally-owned ArcSidebarView destroyed BEFORE frame.
  auto frame_with_ext_sidebar =
      CreateArcBrowserNonClientFrameViewForPlatform(ArcFramePlatform::kLinux);
  frame_with_ext_sidebar->SetBounds(0, 0, 1280, 800);
  {
    auto external_sidebar =
        std::make_unique<ArcSidebarView>(&sidebar_model, coordinator.get());
    external_sidebar->SetBounds(0, 0, 280, 800);
    frame_with_ext_sidebar->SetSidebarView(external_sidebar.get());
    ASSERT_EQ(frame_with_ext_sidebar->sidebar_view(), external_sidebar.get());
    static_cast<ArcBrowserFrameViewLinux*>(frame_with_ext_sidebar.get())
        ->SetButtonOrdering("close,minimize,maximize:");
    EXPECT_EQ(external_sidebar->header_view()->traffic_lights_offset(), 108);
  }
  EXPECT_EQ(frame_with_ext_sidebar->sidebar_view(), nullptr);
  frame_with_ext_sidebar->SetFullscreen(true);
  frame_with_ext_sidebar->SetFullscreen(false);
  frame_with_ext_sidebar->Layout();
}

TEST(ArcBrowserFrameViewLinuxTest, DynamicButtonRebuild100IterationsZeroLeakAndFullscreen) {
  ArcBrowserFrameViewLinux linux_frame;
  linux_frame.SetBounds(0, 0, 1200, 800);
  ASSERT_EQ(linux_frame.children().size(), 3u);

  const struct {
    const char* ordering;
    size_t expected_children;
  } kConfigs[] = {
      {":minimize,maximize,close", 3u},
      {"close,minimize,maximize:", 3u},
      {"close:maximize", 2u},
      {":", 0u},
      {"minimize:close", 2u},
  };

  for (int iter = 0; iter < 100; ++iter) {
    const auto& cfg = kConfigs[iter % 5];
    linux_frame.SetButtonOrdering(cfg.ordering);
    EXPECT_EQ(linux_frame.children().size(), cfg.expected_children);
  }

  // Rebuilding while fullscreen must keep caption buttons hidden
  linux_frame.SetFullscreen(true);
  linux_frame.SetButtonOrdering("close,minimize,maximize:");
  ASSERT_EQ(linux_frame.children().size(), 3u);
  for (views::View* child : linux_frame.children()) {
    EXPECT_FALSE(child->GetVisible());
  }
  EXPECT_NE(linux_frame.NonClientHitTest(gfx::Point(15, 12)), kHitTestClose);

  linux_frame.SetFullscreen(false);
  for (views::View* child : linux_frame.children()) {
    EXPECT_TRUE(child->GetVisible());
  }
  EXPECT_EQ(linux_frame.NonClientHitTest(gfx::Point(15, 12)), kHitTestClose);
}

namespace {

class MockContentProtectionManager final : public IArcContentProtectionManager {
 public:
  explicit MockContentProtectionManager(ArcHResult hr_to_return)
      : hr_to_return_(hr_to_return) {}

  ArcHResult QueryInterface(const ArcMfGuid& riid, void** ppvObject) override {
    if (!ppvObject) {
      return kArcEInvalidArg;
    }
    if (riid == kIidMfContentProtectionManager) {
      *ppvObject = static_cast<IArcContentProtectionManager*>(this);
      AddRef();
      return kArcSOk;
    }
    *ppvObject = nullptr;
    return kArcENotImpl;
  }

  uint32_t AddRef() override { return ++ref_count_; }
  uint32_t Release() override { return --ref_count_; }

  ArcHResult BeginEnableContent(IArcContentEnabler* pEnabler,
                                IArcAsyncCallback* /*pCallback*/,
                                IArcUnknown* /*punkState*/) override {
    ++begin_call_count;
    if (!pEnabler) {
      return kArcEInvalidArg;
    }
    void* queried = nullptr;
    if (pEnabler->QueryInterface(kIidMfContentEnabler, &queried) == kArcSOk && queried) {
      static_cast<IArcContentEnabler*>(queried)->Release();
    }
    pEnabler->GetEnablerType(&observed_enabler_type);
    uint8_t* raw_ptr = nullptr;
    uint32_t raw_len = 0;
    if (pEnabler->GetEnableData(&raw_ptr, &raw_len) == kArcSOk && raw_ptr && raw_len > 0) {
      observed_enable_data.assign(raw_ptr, raw_ptr + raw_len);
    }
    return hr_to_return_;
  }

  ArcHResult EndEnableContent(IArcAsyncResult* /*pResult*/) override {
    return kArcSOk;
  }

  int begin_call_count = 0;
  ArcMfGuid observed_enabler_type{};
  std::vector<uint8_t> observed_enable_data;

 private:
  ArcHResult hr_to_return_;
  uint32_t ref_count_ = 1;
};

}  // namespace

TEST(ArcPlayReadyCdmTest, ProtectionManagerBeginEnableContentAndHardwareReset) {
  std::vector<uint8_t> kid = ArcDrmTestKeyAuthority::GenerateTestKid("pr_pm_kid");
  std::vector<uint8_t> pssh = ArcDrmTestKeyAuthority::CreatePlayReadyPssh(kid);

  // Case A: Successful COM BeginEnableContent negotiation
  ArcMediaFoundationPlayReadyCdm cdm_ok;
  cdm_ok.Initialize(ArcPlayReadySecurityLevel::kSL3000, ArcHdcpVersion::kHdcp2_2, false);
  auto ok_mgr = std::make_shared<MockContentProtectionManager>(kArcSOk);
  cdm_ok.SetProtectionManagerForTesting(ok_mgr);

  std::string session_id;
  std::vector<uint8_t> challenge;
  EXPECT_EQ(cdm_ok.CreateSessionAndGenerateRequest(
                ArcCdmSessionType::kTemporary, pssh, &session_id, &challenge),
            ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(ok_mgr->begin_call_count, 1);
  EXPECT_EQ(ok_mgr->observed_enabler_type, kMfEnableTypeHttpUrlLicenseAcquisition);
  ASSERT_EQ(ok_mgr->observed_enable_data.size(), sizeof(kPlayReadySystemId) + pssh.size());
  EXPECT_EQ(std::memcmp(ok_mgr->observed_enable_data.data(),
                        kPlayReadySystemId,
                        sizeof(kPlayReadySystemId)),
            0);
  EXPECT_EQ(cdm_ok.session_state(), ArcCdmSessionState::kWaitingForKey);

  // Case B: Hardware PMP failure (< 0) -> kHardwareContextReset & kError
  ArcMediaFoundationPlayReadyCdm cdm_fail;
  cdm_fail.Initialize(ArcPlayReadySecurityLevel::kSL3000, ArcHdcpVersion::kHdcp2_2, false);
  auto fail_mgr = std::make_shared<MockContentProtectionManager>(kArcEFail);
  cdm_fail.SetProtectionManagerForTesting(fail_mgr);

  std::string fail_sid;
  std::vector<uint8_t> fail_challenge;
  EXPECT_EQ(cdm_fail.CreateSessionAndGenerateRequest(
                ArcCdmSessionType::kTemporary, pssh, &fail_sid, &fail_challenge),
            ArcDrmStatusCode::kHardwareContextReset);
  EXPECT_EQ(fail_mgr->begin_call_count, 1);
  EXPECT_EQ(cdm_fail.session_state(), ArcCdmSessionState::kError);
}

TEST(ArcPlayReadyAndWidevineHardeningTest, LiveKeyRotationOutputRestrictionAndExpiration) {
  ArcDrmTestKeyAuthority authority;
  std::vector<uint8_t> kid = ArcDrmTestKeyAuthority::GenerateTestKid("rot_kid_1");
  std::vector<uint8_t> key_v1 = ArcDrmTestKeyAuthority::GenerateTestKey("rot_key_v1");
  std::vector<uint8_t> key_v2 = ArcDrmTestKeyAuthority::GenerateTestKey("rot_key_v2");
  std::vector<uint8_t> iv(16, 0x42);
  std::vector<uint8_t> plain = {'L', 'i', 'v', 'e', 'K', 'e', 'y', 'R', 'o', 't', 'a', 't', 'e', 'O', 'K', '!'};

  std::vector<uint8_t> enc_v1 = ArcDrmTestKeyAuthority::EncryptSampleForTesting(
      ArcEncryptionScheme::kCenc, key_v1, iv, plain, {}, {});
  std::vector<uint8_t> enc_v2 = ArcDrmTestKeyAuthority::EncryptSampleForTesting(
      ArcEncryptionScheme::kCenc, key_v2, iv, plain, {}, {});

  // 1. PlayReady live key rotation (UpdateSession while in kKeyUsable)
  ArcMediaFoundationPlayReadyCdm pr_cdm;
  pr_cdm.Initialize(ArcPlayReadySecurityLevel::kSL3000, ArcHdcpVersion::kHdcp2_2, true);
  std::string pr_sid;
  std::vector<uint8_t> pr_challenge;
  ASSERT_EQ(pr_cdm.CreateSessionAndGenerateRequest(
                ArcCdmSessionType::kTemporary,
                ArcDrmTestKeyAuthority::CreatePlayReadyPssh(kid),
                &pr_sid, &pr_challenge),
            ArcDrmStatusCode::kSuccess);

  std::vector<uint8_t> pr_lic_v1;
  ASSERT_EQ(authority.ProcessLicenseChallenge(
                pr_challenge, key_v1, ArcPlayReadySecurityLevel::kSL3000,
                ArcHdcpVersion::kHdcp2_2, base::Minutes(30), &pr_lic_v1),
            ArcDrmStatusCode::kSuccess);
  ASSERT_EQ(pr_cdm.UpdateSession(pr_sid, pr_lic_v1), ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(pr_cdm.loaded_keys().size(), 1u);

  ArcDrmSampleBuffer sample;
  sample.scheme = ArcEncryptionScheme::kCenc;
  sample.key_id = kid;
  sample.iv = iv;
  sample.data = enc_v1;
  std::vector<uint8_t> dec;
  EXPECT_EQ(pr_cdm.DecryptSample(pr_sid, sample, &dec), ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(dec, plain);

  // Rotate key in-place for same KID while session_state() == kKeyUsable
  std::vector<uint8_t> pr_lic_v2;
  ASSERT_EQ(authority.ProcessLicenseChallenge(
                pr_challenge, key_v2, ArcPlayReadySecurityLevel::kSL3000,
                ArcHdcpVersion::kHdcp2_2, base::Minutes(30), &pr_lic_v2),
            ArcDrmStatusCode::kSuccess);
  ASSERT_EQ(pr_cdm.UpdateSession(pr_sid, pr_lic_v2), ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(pr_cdm.loaded_keys().size(), 1u);

  sample.data = enc_v2;
  EXPECT_EQ(pr_cdm.DecryptSample(pr_sid, sample, &dec), ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(dec, plain);

  // Output-restricted key -> kHdcpLevelInsufficient on PlayReady
  std::vector<uint8_t> pr_lic_restricted = pr_lic_v2;
  pr_lic_restricted[38] = static_cast<uint8_t>(ArcCdmKeyStatus::kOutputRestricted);
  ASSERT_EQ(pr_cdm.UpdateSession(pr_sid, pr_lic_restricted), ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(pr_cdm.DecryptSample(pr_sid, sample, &dec),
            ArcDrmStatusCode::kHdcpLevelInsufficient);

  // Expired TTL -> kDecryptionFailed on PlayReady
  std::vector<uint8_t> pr_lic_expired;
  ASSERT_EQ(authority.ProcessLicenseChallenge(
                pr_challenge, key_v2, ArcPlayReadySecurityLevel::kSL3000,
                ArcHdcpVersion::kHdcp2_2, base::Seconds(-10), &pr_lic_expired),
            ArcDrmStatusCode::kSuccess);
  ASSERT_EQ(pr_cdm.UpdateSession(pr_sid, pr_lic_expired), ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(pr_cdm.DecryptSample(pr_sid, sample, &dec),
            ArcDrmStatusCode::kDecryptionFailed);

  // 2. Widevine live key rotation upsert, output restriction, and TTL expiration
  ArcWidevineCdmAdapter wv_cdm;
  ArcDrmKeyPolicy policy;
  policy.allow_software_fallback = true;
  wv_cdm.Initialize(policy, nullptr);

  std::string wv_sid;
  std::vector<uint8_t> wv_challenge;
  ArcCdmMessageType msg_type;
  ASSERT_EQ(wv_cdm.CreateSessionAndGenerateRequest(
                ArcCdmSessionType::kTemporary, "cenc",
                ArcDrmTestKeyAuthority::CreateWidevinePssh(kid),
                &wv_sid, &wv_challenge, &msg_type),
            ArcDrmStatusCode::kSuccess);

  std::vector<uint8_t> wv_lic_v1;
  ASSERT_EQ(authority.ProcessLicenseChallenge(
                wv_challenge, key_v1, ArcPlayReadySecurityLevel::kSL2000,
                ArcHdcpVersion::kHdcp1_4, base::Minutes(30), &wv_lic_v1),
            ArcDrmStatusCode::kSuccess);
  ASSERT_EQ(wv_cdm.UpdateSession(wv_sid, wv_lic_v1), ArcDrmStatusCode::kSuccess);
  ASSERT_NE(wv_cdm.GetSessionKeys(wv_sid), nullptr);
  EXPECT_EQ(wv_cdm.GetSessionKeys(wv_sid)->size(), 1u);

  std::vector<uint8_t> wv_lic_v2;
  ASSERT_EQ(authority.ProcessLicenseChallenge(
                wv_challenge, key_v2, ArcPlayReadySecurityLevel::kSL2000,
                ArcHdcpVersion::kHdcp1_4, base::Minutes(30), &wv_lic_v2),
            ArcDrmStatusCode::kSuccess);
  ASSERT_EQ(wv_cdm.UpdateSession(wv_sid, wv_lic_v2), ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(wv_cdm.GetSessionKeys(wv_sid)->size(), 1u);

  sample.data = enc_v2;
  EXPECT_EQ(wv_cdm.DecryptSample(wv_sid, sample, &dec), ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(dec, plain);

  // Output-restricted key -> kHdcpLevelInsufficient on Widevine
  std::vector<uint8_t> wv_lic_restricted = wv_lic_v2;
  wv_lic_restricted[38] = static_cast<uint8_t>(ArcCdmKeyStatus::kOutputRestricted);
  ASSERT_EQ(wv_cdm.UpdateSession(wv_sid, wv_lic_restricted), ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(wv_cdm.DecryptSample(wv_sid, sample, &dec),
            ArcDrmStatusCode::kHdcpLevelInsufficient);

  // Expired TTL -> kDecryptionFailed on Widevine
  std::vector<uint8_t> wv_lic_expired;
  ASSERT_EQ(authority.ProcessLicenseChallenge(
                wv_challenge, key_v2, ArcPlayReadySecurityLevel::kSL2000,
                ArcHdcpVersion::kHdcp1_4, base::Seconds(-10), &wv_lic_expired),
            ArcDrmStatusCode::kSuccess);
  ASSERT_EQ(wv_cdm.UpdateSession(wv_sid, wv_lic_expired), ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(wv_cdm.DecryptSample(wv_sid, sample, &dec),
            ArcDrmStatusCode::kDecryptionFailed);
}

TEST(ArcPlayReadyAndWidevineHardeningTest, TruncatedLicMultiKeyAndExpiredRestrictedPrecedence) {
  ArcDrmTestKeyAuthority authority;
  std::vector<uint8_t> kid_a = ArcDrmTestKeyAuthority::GenerateTestKid("multi_kid_a");
  std::vector<uint8_t> kid_b = ArcDrmTestKeyAuthority::GenerateTestKid("multi_kid_b");
  std::vector<uint8_t> kid_unknown = ArcDrmTestKeyAuthority::GenerateTestKid("multi_kid_unknown");
  std::vector<uint8_t> key_a = ArcDrmTestKeyAuthority::GenerateTestKey("multi_key_a");
  std::vector<uint8_t> key_b = ArcDrmTestKeyAuthority::GenerateTestKey("multi_key_b");

  // 1. Truncated & zero-key LIC frames must be rejected
  const std::vector<std::vector<uint8_t>> malformed_lics = {
      {'L', 'I', 'C', 0x01},                                 // < 6 bytes
      {'L', 'I', 'C', 0x01, 0x00, 0x00, 0, 0, 0, 0},         // key_count == 0
      {'L', 'I', 'C', 0x01, 0x00, 0x02, 0xAA, 0xBB, 0xCC},   // truncated key payload
  };

  for (const auto& bad_lic : malformed_lics) {
    std::vector<ArcDecryptionKey> parsed_keys;
    EXPECT_FALSE(ArcDrmTestKeyAuthority::ParseLicenseResponse(
        bad_lic, &parsed_keys, nullptr, nullptr));

    ArcWidevineCdmAdapter wv;
    ArcDrmKeyPolicy pol;
    pol.allow_software_fallback = true;
    wv.Initialize(pol, nullptr);
    std::string wv_sid;
    std::vector<uint8_t> wv_ch;
    ArcCdmMessageType mt;
    ASSERT_EQ(wv.CreateSessionAndGenerateRequest(
                  ArcCdmSessionType::kTemporary, "cenc",
                  ArcDrmTestKeyAuthority::CreateWidevinePssh(kid_a),
                  &wv_sid, &wv_ch, &mt),
              ArcDrmStatusCode::kSuccess);
    EXPECT_EQ(wv.UpdateSession(wv_sid, bad_lic),
              ArcDrmStatusCode::kSignatureVerificationFailed);
    EXPECT_EQ(wv.GetSessionState(wv_sid), ArcCdmSessionState::kError);

    ArcMediaFoundationPlayReadyCdm pr;
    pr.Initialize(ArcPlayReadySecurityLevel::kSL2000, ArcHdcpVersion::kHdcp1_4, true);
    std::string pr_sid;
    std::vector<uint8_t> pr_ch;
    ASSERT_EQ(pr.CreateSessionAndGenerateRequest(
                  ArcCdmSessionType::kTemporary,
                  ArcDrmTestKeyAuthority::CreatePlayReadyPssh(kid_a),
                  &pr_sid, &pr_ch),
              ArcDrmStatusCode::kSuccess);
    EXPECT_EQ(pr.UpdateSession(pr_sid, bad_lic),
              ArcDrmStatusCode::kSignatureVerificationFailed);
    EXPECT_EQ(pr.session_state(), ArcCdmSessionState::kError);
  }

  // 2. Multi-key LIC (kid_a = kOutputRestricted, kid_b = kUsable) + expired restricted precedence
  std::vector<uint8_t> multi_lic = {'L', 'I', 'C', 0x01, 0x00, 0x02};
  multi_lic.insert(multi_lic.end(), kid_a.begin(), kid_a.end());
  multi_lic.insert(multi_lic.end(), key_a.begin(), key_a.end());
  multi_lic.push_back(static_cast<uint8_t>(ArcCdmKeyStatus::kOutputRestricted));
  multi_lic.insert(multi_lic.end(), kid_b.begin(), kid_b.end());
  multi_lic.insert(multi_lic.end(), key_b.begin(), key_b.end());
  multi_lic.push_back(static_cast<uint8_t>(ArcCdmKeyStatus::kUsable));
  // 4-byte TTL = +600s, sec_level = 3000, hdcp = 2
  multi_lic.insert(multi_lic.end(), {0x00, 0x00, 0x02, 0x58, 0x0B, 0xB8, 0x02});

  std::vector<uint8_t> iv(16, 0x11);
  std::vector<uint8_t> plain = {'M', 'u', 'l', 't', 'i', 'K', 'e', 'y', 'S', 't', 'r', 'e', 'a', 'm', 'O', 'K'};
  std::vector<uint8_t> enc_b = ArcDrmTestKeyAuthority::EncryptSampleForTesting(
      ArcEncryptionScheme::kCenc, key_b, iv, plain, {}, {});

  ArcWidevineCdmAdapter wv_multi;
  ArcDrmKeyPolicy pol;
  pol.allow_software_fallback = true;
  wv_multi.Initialize(pol, nullptr);
  std::string sid;
  std::vector<uint8_t> ch;
  ArcCdmMessageType mt;
  ASSERT_EQ(wv_multi.CreateSessionAndGenerateRequest(
                ArcCdmSessionType::kTemporary, "cenc",
                ArcDrmTestKeyAuthority::CreateWidevinePssh(kid_a),
                &sid, &ch, &mt),
            ArcDrmStatusCode::kSuccess);
  ASSERT_EQ(wv_multi.UpdateSession(sid, multi_lic), ArcDrmStatusCode::kSuccess);

  ArcDrmSampleBuffer sample;
  sample.scheme = ArcEncryptionScheme::kCenc;
  sample.iv = iv;
  sample.data = enc_b;
  std::vector<uint8_t> dec;

  sample.key_id = kid_a;
  EXPECT_EQ(wv_multi.DecryptSample(sid, sample, &dec),
            ArcDrmStatusCode::kHdcpLevelInsufficient);
  sample.key_id = kid_b;
  EXPECT_EQ(wv_multi.DecryptSample(sid, sample, &dec), ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(dec, plain);
  sample.key_id = kid_unknown;
  EXPECT_EQ(wv_multi.DecryptSample(sid, sample, &dec),
            ArcDrmStatusCode::kDecryptionFailed);

  // Expired kOutputRestricted key must report kDecryptionFailed (not kHdcpLevelInsufficient)
  std::vector<uint8_t> exp_restricted_lic;
  ASSERT_EQ(authority.ProcessLicenseChallenge(
                ch, key_a, ArcPlayReadySecurityLevel::kSL3000,
                ArcHdcpVersion::kHdcp2_2, base::Seconds(-30), &exp_restricted_lic),
            ArcDrmStatusCode::kSuccess);
  exp_restricted_lic[38] = static_cast<uint8_t>(ArcCdmKeyStatus::kOutputRestricted);
  ASSERT_EQ(wv_multi.UpdateSession(sid, exp_restricted_lic), ArcDrmStatusCode::kSuccess);
  sample.key_id = kid_a;
  EXPECT_EQ(wv_multi.DecryptSample(sid, sample, &dec),
            ArcDrmStatusCode::kDecryptionFailed);
}

TEST(ArcSampleDecryptorTest, InvalidIvLengthsAndUnknownEncryptionSchemeRejection) {
  ArcSampleDecryptor decryptor;
  std::vector<uint8_t> key(16, 0x3C);
  std::vector<uint8_t> data(32, 0xA5);
  std::vector<uint8_t> out;

  // Unknown encryption scheme must return kNotSupportedError
  EXPECT_EQ(decryptor.DecryptSample(
                static_cast<ArcEncryptionScheme>(99),
                key, std::vector<uint8_t>(16, 0x01), data, {}, {}, &out),
            ArcDrmStatusCode::kNotSupportedError);

  // CENC requires 8-byte or 16-byte IV when cipher_bytes > 0
  for (size_t bad_len : {0u, 7u, 12u, 15u, 17u}) {
    EXPECT_EQ(decryptor.DecryptSample(
                  ArcEncryptionScheme::kCenc,
                  key, std::vector<uint8_t>(bad_len, 0x01), data, {}, {}, &out),
              ArcDrmStatusCode::kTypeError);
  }
  EXPECT_EQ(decryptor.DecryptSample(
                ArcEncryptionScheme::kCenc,
                key, std::vector<uint8_t>(8, 0x01), data, {}, {}, &out),
            ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(decryptor.DecryptSample(
                ArcEncryptionScheme::kCenc,
                key, std::vector<uint8_t>(16, 0x01), data, {}, {}, &out),
            ArcDrmStatusCode::kSuccess);

  // CBCS requires strictly 16-byte IV when cipher_bytes > 0
  for (size_t bad_len : {0u, 8u, 12u, 15u, 17u}) {
    EXPECT_EQ(decryptor.DecryptSample(
                  ArcEncryptionScheme::kCbcs,
                  key, std::vector<uint8_t>(bad_len, 0x01), data, {}, {1, 9}, &out),
              ArcDrmStatusCode::kTypeError);
  }
  EXPECT_EQ(decryptor.DecryptSample(
                ArcEncryptionScheme::kCbcs,
                key, std::vector<uint8_t>(16, 0x01), data, {}, {1, 9}, &out),
            ArcDrmStatusCode::kSuccess);

  // Clear-only sample (cipher_bytes == 0) remains valid with empty IV on both CENC & CBCS
  // without triggering null-pointer memcpy UB
  std::vector<ArcSubsampleEntry> clear_only = {{data.size(), 0}};
  EXPECT_EQ(decryptor.DecryptSample(
                ArcEncryptionScheme::kCenc,
                key, {}, data, clear_only, {}, &out),
            ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(out, data);
  EXPECT_EQ(decryptor.DecryptSample(
                ArcEncryptionScheme::kCbcs,
                key, {}, data, clear_only, {1, 9}, &out),
            ArcDrmStatusCode::kSuccess);
  EXPECT_EQ(out, data);

  // Empty-KID / empty-IV PSSH & helper safety under UBSan
  EXPECT_EQ(ArcDrmTestKeyAuthority::CreateWidevinePssh({}).size(), 56u);
  EXPECT_EQ(ArcDrmTestKeyAuthority::CreatePlayReadyPssh({}).size(), 56u);
  EXPECT_EQ(ArcDrmTestKeyAuthority::EncryptSampleForTesting(
                ArcEncryptionScheme::kCbcs, key, {}, data, clear_only, {1, 9}),
            data);
}

}  // namespace
}  // namespace brave
