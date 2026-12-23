'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SHIM_C_PATH = path.join(ROOT, 'app/native/omni_helium_omnibox_tab.c');
const FLAKE_PATH = path.join(ROOT, 'flake.nix');

test('Pure C decision engine: Row 0 inline/website/search, second Tab, Shift+Tab, modifiers & omnibox name matcher', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-helium-tab-test-'));
  const harnessPath = path.join(tmpDir, 'harness.c');
  const binPath = path.join(tmpDir, 'harness');

  const harnessCode = `
#include <assert.h>
#include <stdio.h>

#define OMNI_HELIUM_OMNIBOX_UNIT_TEST 1
#include ${JSON.stringify(SHIM_C_PATH)}

int main(void) {
  /* 1. Omnibox accessible name matcher */
  assert(omni_is_omnibox_name("Address and search bar") == 1);
  assert(omni_is_omnibox_name("Address and search") == 1);
  assert(omni_is_omnibox_name("Web Address") == 1);
  assert(omni_is_omnibox_name("URL bar") == 1);
  assert(omni_is_omnibox_name("Location bar") == 1);
  assert(omni_is_omnibox_name("Omnibox") == 1);
  assert(omni_is_omnibox_name("Thanh \\xc4\\x91\\xe1\\xbb\\x8b" "a ch\\xe1\\xbb\\x89 v\\xc3\\xa0 t\\xc3\\xacm ki\\xe1\\xba\\xbfm") == 1);
  assert(omni_is_omnibox_name("Search Google or type a URL") == 0);
  assert(omni_is_omnibox_name("Username") == 0);
  assert(omni_is_omnibox_name(NULL) == 0);

  /* 2. Label classifier */
  assert(omni_label_is_website_match("Facebook https://www.facebook.com location from history") == 1);
  assert(omni_label_is_website_match("Google Search https://www.google.com location from history") == 1);
  assert(omni_label_is_website_match("GraphProtocol https://vnknowledge2014.github.io/GraphProtocol/ bookmark") == 1);
  assert(omni_label_is_website_match("facebook.com, press Tab to search") == 1);
  assert(omni_label_is_website_match("vnknowledge2014.github.io/GraphProtocol/") == 1);
  assert(omni_label_is_website_match("http://127.0.0.1:8080") == 1);
  assert(omni_label_is_website_match("127.0.0.1:18923/omni-tab-test.html") == 1);
  assert(omni_label_is_website_match("graph search") == 0);
  assert(omni_label_is_website_match("graph protocol search suggestion") == 0);
  assert(omni_label_is_website_match("colima search from history") == 0);
  assert(omni_label_is_website_match("site:github.com foo search suggestion") == 0);
  assert(omni_label_is_website_match("graph search, press Tab to Remove suggestion, 1 of 6") == 0);

  /* 3. Row 0 inline autocomplete -> Right */
  assert(omni_decide_tab_action(1, 1, 0, 0, 0, 0, 1, "facebook.com", 6) == OMNI_TAB_TO_RIGHT);

  /* 4. Row 0 second Tab -> Down to Row 1 */
  assert(omni_decide_tab_action(1, 1, 0, 0, 0, 1, 1, "facebook.com", 6) == OMNI_TAB_TO_DOWN);

  /* 5. Row 0 history website while IME preedit active (has_inline_selection=0) -> Right */
  assert(omni_decide_tab_action(
      1, 1, 0, 0, 0, 0, 0,
      "Facebook https://www.facebook.com location from history", 6) == OMNI_TAB_TO_RIGHT);

  /* 6. Row 0 bookmark website -> Right */
  assert(omni_decide_tab_action(
      1, 1, 0, 0, 0, 0, 0,
      "GraphProtocol https://vnknowledge2014.github.io/GraphProtocol/ bookmark", 6) == OMNI_TAB_TO_RIGHT);

  /* 7. Row 0 verbatim search / search suggestion / search history -> Down to Row 1 */
  assert(omni_decide_tab_action(1, 1, 0, 0, 0, 0, 0, "graph search", 6) == OMNI_TAB_TO_DOWN);
  assert(omni_decide_tab_action(1, 1, 0, 0, 0, 0, 0, "graph protocol search suggestion", 6) == OMNI_TAB_TO_DOWN);
  assert(omni_decide_tab_action(1, 1, 0, 0, 0, 0, 0, "colima search from history", 6) == OMNI_TAB_TO_DOWN);

  /* 8. Row >= 1 -> Down */
  assert(omni_decide_tab_action(1, 1, 0, 0, 1, 0, 0, "anything", 6) == OMNI_TAB_TO_DOWN);
  assert(omni_decide_tab_action(1, 1, 0, 0, 2, 1, 0, "anything", 6) == OMNI_TAB_TO_DOWN);

  /* 9. Shift+Tab while popup open -> Up with Shift stripped */
  assert(omni_decide_tab_action(1, 1, 1, 0, 1, 0, 0, "anything", 6) == OMNI_TAB_TO_UP_STRIP_SHIFT);
  assert(omni_decide_tab_action(1, 1, 1, 0, 0, 1, 0, "facebook.com", 6) == OMNI_TAB_TO_UP_STRIP_SHIFT);

  /* 10. Modifier chords / outside popup / unfocus -> Passthrough */
  assert(omni_decide_tab_action(1, 1, 0, 1, 0, 0, 0, "facebook.com", 6) == OMNI_TAB_PASSTHROUGH);
  assert(omni_decide_tab_action(1, 0, 0, 0, 0, 0, 0, "facebook.com", 6) == OMNI_TAB_PASSTHROUGH);
  assert(omni_decide_tab_action(0, 1, 0, 0, 0, 0, 0, "facebook.com", 6) == OMNI_TAB_PASSTHROUGH);
  assert(omni_decide_tab_action(1, 1, 0, 0, 0, 0, 0, "facebook.com", 0) == OMNI_TAB_PASSTHROUGH);

  /* 11. OmniFocusState lifecycle: Chromium SetActiveDescendant sequence */
  OmniFocusState fs;
  omni_focus_state_reset(&fs);

  /* Case 1: Focus omnibox -> expand popup -> blur omnibox + focus result_0 + select result_0 */
  omni_focus_state_on_focus(&fs, 1, 1, 0, 0, -1, 0);
  assert(fs.omnibox_focused == 1 && fs.popup_open == 0);
  assert(omni_focus_state_on_expanded(&fs, 1, 0) == 1);
  assert(fs.popup_open == 1 && fs.selected_row_index == 0);
  omni_focus_state_on_focus(&fs, 0, 1, 0, 0, -1, 0); /* omnibox blurs for active descendant */
  assert(fs.omnibox_just_blurred == 1);
  omni_focus_state_on_focus(&fs, 1, 0, 1, 1, 0, 0); /* result_0 receives ATK focus */
  assert(omni_focus_state_on_selected(&fs, 1, 0) == 1);
  assert(fs.omnibox_focused == 1 && fs.popup_open == 1 && fs.selected_row_index == 0);
  assert(omni_decide_tab_action(
      fs.omnibox_focused, fs.popup_open, 0, 0, fs.selected_row_index,
      fs.tab_confirmed_row0, 0, "facebook.com", 6) == OMNI_TAB_TO_RIGHT);

  /* Case 2: Second Tab at Row 0 */
  fs.tab_confirmed_row0 = 1;
  assert(omni_decide_tab_action(
      fs.omnibox_focused, fs.popup_open, 0, 0, fs.selected_row_index,
      fs.tab_confirmed_row0, 1, "facebook.com", 6) == OMNI_TAB_TO_DOWN);

  /* Case 3: Blur result_0 + focus result_1 + select result_1 */
  omni_focus_state_on_focus(&fs, 0, 0, 1, 1, 0, 0);
  omni_focus_state_on_focus(&fs, 1, 0, 1, 1, 1, 0);
  assert(omni_focus_state_on_selected(&fs, 1, 1) == 1);
  assert(fs.omnibox_focused == 1 && fs.selected_row_index == 1 && fs.tab_confirmed_row0 == 0);
  assert(omni_decide_tab_action(
      fs.omnibox_focused, fs.popup_open, 0, 0, fs.selected_row_index,
      fs.tab_confirmed_row0, 0, "anything", 6) == OMNI_TAB_TO_DOWN);
  assert(omni_decide_tab_action(
      fs.omnibox_focused, fs.popup_open, 1, 0, fs.selected_row_index,
      fs.tab_confirmed_row0, 0, "anything", 6) == OMNI_TAB_TO_UP_STRIP_SHIFT);

  /* Case 4: Collapse popup + blur result_1 + focus omnibox -> Passthrough */
  assert(omni_focus_state_on_expanded(&fs, 0, 1) == 1);
  assert(fs.popup_open == 0 && fs.selected_row_index == -1);
  omni_focus_state_on_focus(&fs, 0, 0, 1, 1, 1, 0);
  omni_focus_state_on_focus(&fs, 1, 1, 0, 0, -1, 0);
  assert(fs.popup_open == 0 && fs.omnibox_focused == 1);
  assert(omni_decide_tab_action(
      fs.omnibox_focused, fs.popup_open, 0, 0, fs.selected_row_index,
      fs.tab_confirmed_row0, 0, "facebook.com", 0) == OMNI_TAB_PASSTHROUGH);

  /* Case 5: Blur omnibox + focus web document + expand web <select> listbox -> NOT hijacked */
  omni_focus_state_on_focus(&fs, 0, 1, 0, 0, -1, 0);
  omni_focus_state_on_focus(&fs, 1, 0, 0, 0, -1, 0); /* focus web document */
  assert(fs.omnibox_focused == 0 && fs.omnibox_just_blurred == 0);
  assert(omni_focus_state_on_expanded(&fs, 1, 0) == 0);
  assert(fs.omnibox_focused == 0 && fs.popup_open == 0);

  /* Case 6: Out-of-order SetActiveDescendant adopts popup cleanly */
  omni_focus_state_reset(&fs);
  omni_focus_state_on_focus(&fs, 1, 1, 0, 0, -1, 0);
  omni_focus_state_on_focus(&fs, 0, 1, 0, 0, -1, 0);
  assert(omni_focus_state_on_focus(&fs, 1, 0, 0, 1, 0, 1) == 1);
  assert(fs.popup_open == 1 && fs.omnibox_focused == 1 && fs.selected_row_index == 0);

  printf("OMNI_HELIUM_OMNIBOX_C_UNIT_PASS\\n");
  return 0;
}
`;

  try {
    fs.writeFileSync(harnessPath, harnessCode, 'utf8');
    execFileSync('cc', ['-Wall', '-Wextra', '-Werror', '-O2', harnessPath, '-o', binPath], {
      stdio: 'pipe',
    });
    const out = execFileSync(binPath, [], { encoding: 'utf8' });
    assert.match(out, /OMNI_HELIUM_OMNIBOX_C_UNIT_PASS/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Static C shim & flake.nix contracts: child skip, XInput2/core KeyRelease pairing, zero relation calls, Nix wrapper isolation', () => {
  const shimSrc = fs.readFileSync(SHIM_C_PATH, 'utf8');
  const flakeSrc = fs.readFileSync(FLAKE_PATH, 'utf8');

  // C shim safety & X11/ATK invariants
  assert.match(shimSrc, /strncmp\(arg,\s*"--type=",\s*7\)\s*==\s*0/);
  assert.match(shimSrc, /strcmp\(base,\s*"helium"\)\s*!=\s*0/);
  assert.doesNotMatch(shimSrc, /strstr\(base,\s*"helium"\)/);
  assert.match(shimSrc, /OMNI_HELIUM_DISABLE_OMNIBOX_TAB_SHIM/);
  assert.match(shimSrc, /OMNI_HELIUM_INTERNAL_ATK_ONLY/);
  assert.match(shimSrc, /atk_add_key_event_listener/);
  assert.match(shimSrc, /omni_is_descendant_of/);
  assert.match(shimSrc, /omni_find_ancestor_listbox/);
  assert.match(shimSrc, /XInputExtension/);
  assert.match(shimSrc, /xcb_connect/);
  assert.match(shimSrc, /xcb_disconnect/);
  assert.match(shimSrc, /p_xcb_query_extension\(priv,/);
  assert.match(shimSrc, /omni_resolve_x11_keycodes\(priv\)/);
  assert.doesNotMatch(shimSrc, /p_xcb_query_extension\(c,/);
  assert.doesNotMatch(shimSrc, /omni_resolve_x11_keycodes\(c\)/);
  assert.match(shimSrc, /xcb_get_keyboard_mapping/);
  assert.match(shimSrc, /XCB_INPUT_KEY_PRESS/);
  assert.match(shimSrc, /XCB_INPUT_KEY_RELEASE/);
  assert.match(shimSrc, /xcb_poll_for_event/);
  assert.match(shimSrc, /xcb_poll_for_queued_event/);
  assert.match(shimSrc, /g_pending_tab_release_kc/);
  assert.match(shimSrc, /g_pending_tab_strip_shift/);
  assert.match(shimSrc, /~OMNI_X11_MOD_SHIFT/);
  assert.match(shimSrc, /state == ATK_STATE_FOCUSED/);
  assert.match(shimSrc, /state == ATK_STATE_EXPANDED/);
  assert.match(shimSrc, /state == ATK_STATE_SELECTED/);
  assert.match(shimSrc, /grandparent == popup/);
  assert.match(shimSrc, /great_grandparent == popup/);

  // Must NEVER call expensive ATK relations/attributes that trigger full web a11y
  assert.doesNotMatch(shimSrc, /atk_object_ref_relation_set/);
  assert.doesNotMatch(shimSrc, /atk_object_get_attributes/);

  // flake.nix packaging & wrapper wiring
  assert.match(flakeSrc, /mkOmniHeliumOmniboxTabShim\s*=\s*heliumPkgs:/);
  assert.match(flakeSrc, /-Wl,--as-needed\s+-ldl/);
  assert.match(flakeSrc, /omni_helium_omnibox_tab\.c/);
  assert.match(flakeSrc, /OMNIBOX_TAB_SHIM_SO="\$\{omniboxTabShim\}\/lib\/libomni_helium_omnibox_tab\.so"/);
  assert.match(flakeSrc, /--force-renderer-accessibility=form-controls/);
  assert.match(flakeSrc, /export OMNI_HELIUM_INTERNAL_ATK_ONLY=1/);
  assert.match(flakeSrc, /omni-helium-omnibox-tab-shim\s*=\s*omniboxTabShim;/);
});
