/*
 * Omni Helium Browser — X11 Omnibox Tab->Enter Suggestion Navigation Shim
 *
 * Fixes two interacting Chromium/Helium Omnibox issues on Linux/NixOS X11:
 *   1. fcitx5-bamboo IME preedit holds inline URL prefixes in composition state,
 *      causing Down arrow / Enter to reset Row 0 or jump past Row 0 website matches.
 *   2. Chromium's OnTabPressed steps by Step::kStateOrLine (trapping focus on
 *      Keyword Mode chips, action buttons, or the Remove "X" button).
 *
 * Behavior while the Helium Omnibox popup is open:
 *   - Tracks ATK active-descendant focus transitions across OmniboxViewViews,
 *     OmniboxPopupViewViews, and OmniboxResultView rows so popup open does NOT
 *     drop omnibox focus tracking.
 *   - Pressing Tab at Row 0 on a website / inline-autocompleted match sends Right
 *     (accepts inline completion / commits IME preedit while staying on Row 0);
 *     pressing Tab a second time (or from a verbatim search Row 0) steps Down to Row 1.
 *   - Pressing Tab at Row >= 1 steps Down by whole rows (never into Keyword Mode / "X").
 *   - Pressing Shift+Tab steps Up by whole rows (with ShiftMask cleared so Chromium
 *     does not treat Shift+Up as text selection).
 *   - Pressing Ctrl+Tab, Alt+Tab, Super+Tab, or Tab outside the open Omnibox popup
 *     passes through untouched.
 *   - Child processes (--type=renderer/gpu/utility/zygote) and non-browser binaries
 *     (e.g. helium_crashpad_handler) skip all hooks immediately.
 */

#include <ctype.h>
#include <stdint.h>
#include <string.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum OmniTabAction {
  OMNI_TAB_PASSTHROUGH = 0,
  OMNI_TAB_TO_RIGHT = 1,
  OMNI_TAB_TO_DOWN = 2,
  OMNI_TAB_TO_UP_STRIP_SHIFT = 3
} OmniTabAction;

typedef struct OmniFocusState {
  int omnibox_focused;
  int omnibox_just_blurred;
  int popup_open;
  int selected_row_index;
  int tab_confirmed_row0;
} OmniFocusState;

static int omni_ascii_tolower(unsigned char c) {
  if (c >= 'A' && c <= 'Z') {
    return c + ('a' - 'A');
  }
  return c;
}

static const char* omni_find_icontains(const char* haystack, const char* needle) {
  size_t i, nlen;
  if (!haystack || !needle) {
    return NULL;
  }
  nlen = strlen(needle);
  if (nlen == 0) {
    return haystack;
  }
  for (i = 0; haystack[i] != '\0'; ++i) {
    size_t j = 0;
    while (j < nlen && haystack[i + j] != '\0' &&
           omni_ascii_tolower((unsigned char)haystack[i + j]) ==
               omni_ascii_tolower((unsigned char)needle[j])) {
      ++j;
    }
    if (j == nlen) {
      return haystack + i;
    }
  }
  return NULL;
}

static int omni_str_icontains(const char* haystack, const char* needle) {
  return omni_find_icontains(haystack, needle) != NULL;
}

static int omni_str_iends_with_or_comma_len(const char* haystack,
                                            size_t max_len,
                                            const char* suffix) {
  size_t i, slen;
  if (!haystack || !suffix) {
    return 0;
  }
  slen = strlen(suffix);
  if (slen == 0 || max_len < slen) {
    return 0;
  }
  for (i = 0; i + slen <= max_len; ++i) {
    size_t j = 0;
    while (j < slen &&
           omni_ascii_tolower((unsigned char)haystack[i + j]) ==
               omni_ascii_tolower((unsigned char)suffix[j])) {
      ++j;
    }
    if (j == slen) {
      if (i + slen == max_len || haystack[i + slen] == ',') {
        return 1;
      }
    }
  }
  return 0;
}

static int omni_has_domain_token(const char* s) {
  static const char* const kTlds[] = {
      ".com", ".org", ".net", ".io",  ".vn",  ".dev", ".ai", ".app",
      ".co",  ".edu", ".gov", ".me",  ".gg",  ".tv",  ".xyz", ".info",
      ".uk",  ".de",  ".jp",  ".fr",  ".ca",  ".au",  ".ru",  ".local"};
  size_t k;
  if (!s) {
    return 0;
  }
  if (omni_str_icontains(s, "localhost:") || omni_str_icontains(s, "127.0.0.1:")) {
    return 1;
  }
  for (k = 0; k < sizeof(kTlds) / sizeof(kTlds[0]); ++k) {
    const char* tld = kTlds[k];
    size_t tlen = strlen(tld);
    size_t i;
    for (i = 0; s[i] != '\0'; ++i) {
      size_t j = 0;
      if (i == 0 || !isalnum((unsigned char)s[i - 1])) {
        continue;
      }
      while (j < tlen && s[i + j] != '\0' &&
             omni_ascii_tolower((unsigned char)s[i + j]) ==
                 omni_ascii_tolower((unsigned char)tld[j])) {
        ++j;
      }
      if (j == tlen) {
        unsigned char after = (unsigned char)s[i + tlen];
        if (after == '\0' || after == '/' || after == ':' || after == '?' ||
            after == '#' || after == '.' || isspace(after) || after == ',') {
          return 1;
        }
      }
    }
  }
  return 0;
}

int omni_is_omnibox_name(const char* name) {
  if (!name || !*name) {
    return 0;
  }
  if ((omni_str_icontains(name, "address") &&
       (omni_str_icontains(name, "bar") || omni_str_icontains(name, "search"))) ||
      omni_str_icontains(name, "web address") ||
      (omni_str_icontains(name, "url") && omni_str_icontains(name, "bar")) ||
      (omni_str_icontains(name, "location") && omni_str_icontains(name, "bar")) ||
      omni_str_icontains(name, "omnibox")) {
    return 1;
  }
  /* Vietnamese Chromium UI translation for Address and search bar */
  if (strstr(name, "\xc4\x91\xe1\xbb\x8b" "a ch\xe1\xbb\x89") != NULL ||
      omni_str_icontains(name, "thanh \xc4\x91")) {
    return 1;
  }
  return 0;
}

int omni_label_is_website_match(const char* label) {
  const char* press_tab;
  size_t base_len;
  if (!label || !*label) {
    return 0;
  }
  /* Positive structural URL indicators from Chromium's IDS_ACC_AUTOCOMPLETE_* */
  if (omni_str_icontains(label, "location from history") ||
      omni_str_icontains(label, "bookmark") ||
      omni_str_icontains(label, "clipboard url") ||
      omni_str_icontains(label, "http://") ||
      omni_str_icontains(label, "https://") ||
      omni_str_icontains(label, "localhost:") ||
      omni_str_icontains(label, "127.0.0.1:")) {
    return 1;
  }
  base_len = strlen(label);
  press_tab = omni_find_icontains(label, ", press tab");
  if (press_tab != NULL) {
    base_len = (size_t)(press_tab - label);
  }
  /* Search match suffixes ("<q> search", "<q> search suggestion", "<q> search from history") */
  if (omni_str_iends_with_or_comma_len(label, base_len, " search suggestion") ||
      omni_str_iends_with_or_comma_len(label, base_len, " search from history") ||
      omni_str_iends_with_or_comma_len(label, base_len, " search") ||
      omni_str_icontains(label, "t\xc3\xacm ki\xe1\xba\xbfm")) {
    return 0;
  }
  if (omni_has_domain_token(label)) {
    return 1;
  }
  return 0;
}

void omni_focus_state_reset(OmniFocusState* s) {
  if (!s) {
    return;
  }
  s->omnibox_focused = 0;
  s->omnibox_just_blurred = 0;
  s->popup_open = 0;
  s->selected_row_index = -1;
  s->tab_confirmed_row0 = 0;
}

int omni_focus_state_on_focus(OmniFocusState* s,
                              int value,
                              int is_omnibox_entry,
                              int is_popup_descendant,
                              int is_list_item,
                              int row_index_in_popup,
                              int can_adopt_listbox) {
  if (!s) {
    return 0;
  }
  if (value != 0) {
    if (is_omnibox_entry) {
      s->omnibox_focused = 1;
      s->omnibox_just_blurred = 0;
      s->tab_confirmed_row0 = 0;
      return 0;
    }
    if (is_popup_descendant) {
      s->omnibox_focused = 1;
      s->omnibox_just_blurred = 0;
      if (is_list_item && row_index_in_popup >= 0) {
        s->selected_row_index = row_index_in_popup;
        if (row_index_in_popup != 0) {
          s->tab_confirmed_row0 = 0;
        }
      }
      return 0;
    }
    if ((s->omnibox_focused || s->omnibox_just_blurred) && is_list_item &&
        can_adopt_listbox) {
      s->popup_open = 1;
      s->omnibox_focused = 1;
      s->omnibox_just_blurred = 0;
      s->selected_row_index =
          row_index_in_popup >= 0 ? row_index_in_popup : 0;
      s->tab_confirmed_row0 = 0;
      return 1;
    }
    s->omnibox_focused = 0;
    s->omnibox_just_blurred = 0;
    s->tab_confirmed_row0 = 0;
    return 0;
  }

  if (is_omnibox_entry || is_popup_descendant) {
    s->omnibox_focused = 0;
    s->omnibox_just_blurred = 1;
    s->tab_confirmed_row0 = 0;
  }
  return 0;
}

int omni_focus_state_on_expanded(OmniFocusState* s,
                                 int value,
                                 int is_tracked_popup) {
  if (!s) {
    return 0;
  }
  if (value != 0) {
    if (s->omnibox_focused || s->omnibox_just_blurred) {
      s->popup_open = 1;
      s->selected_row_index = 0;
      s->tab_confirmed_row0 = 0;
      return 1;
    }
    return 0;
  }
  if (is_tracked_popup) {
    s->popup_open = 0;
    s->selected_row_index = -1;
    s->tab_confirmed_row0 = 0;
    return 1;
  }
  return 0;
}

int omni_focus_state_on_selected(OmniFocusState* s,
                                 int value,
                                 int row_index_in_popup) {
  if (!s) {
    return 0;
  }
  if (value != 0 && s->popup_open && row_index_in_popup >= 0) {
    s->selected_row_index = row_index_in_popup;
    if (row_index_in_popup != 0) {
      s->tab_confirmed_row0 = 0;
    }
    return 1;
  }
  return 0;
}

OmniTabAction omni_decide_tab_action(int omnibox_focused,
                                     int popup_open,
                                     int shift_down,
                                     int other_mods_down,
                                     int selected_row_index,
                                     int tab_confirmed_row0,
                                     int has_inline_selection,
                                     const char* row0_label,
                                     int popup_row_count) {
  if (!omnibox_focused || !popup_open || other_mods_down) {
    return OMNI_TAB_PASSTHROUGH;
  }
  if (popup_row_count == 0) {
    return OMNI_TAB_PASSTHROUGH;
  }
  if (shift_down) {
    return OMNI_TAB_TO_UP_STRIP_SHIFT;
  }
  if (selected_row_index <= 0) {
    if (tab_confirmed_row0) {
      return OMNI_TAB_TO_DOWN;
    }
    if (has_inline_selection || omni_label_is_website_match(row0_label)) {
      return OMNI_TAB_TO_RIGHT;
    }
    return OMNI_TAB_TO_DOWN;
  }
  return OMNI_TAB_TO_DOWN;
}

#ifdef __cplusplus
}
#endif

#ifndef OMNI_HELIUM_OMNIBOX_UNIT_TEST

#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include <dlfcn.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

#include <atk/atk.h>
#include <glib-object.h>
#include <xcb/xcb.h>
#include <xcb/xinput.h>

enum {
  OMNI_X11_DEFAULT_KC_TAB = 23,
  OMNI_X11_DEFAULT_KC_RETURN = 36,
  OMNI_X11_DEFAULT_KC_SHIFT_L = 50,
  OMNI_X11_DEFAULT_KC_SHIFT_R = 62,
  OMNI_X11_DEFAULT_KC_KP_ENTER = 104,
  OMNI_X11_DEFAULT_KC_UP = 111,
  OMNI_X11_DEFAULT_KC_RIGHT = 114,
  OMNI_X11_DEFAULT_KC_DOWN = 116
};

enum {
  OMNI_XK_TAB = 0xff09u,
  OMNI_XK_RETURN = 0xff0du,
  OMNI_XK_UP = 0xff52u,
  OMNI_XK_RIGHT = 0xff53u,
  OMNI_XK_DOWN = 0xff54u,
  OMNI_XK_KP_ENTER = 0xff8du,
  OMNI_XK_SHIFT_L = 0xffe1u,
  OMNI_XK_SHIFT_R = 0xffe2u
};

enum {
  OMNI_X11_MOD_SHIFT = (1u << 0),
  OMNI_X11_MOD_OTHER = (1u << 2) | (1u << 3) | (1u << 6)
};

typedef void (*fn_atk_notify_state_change_t)(AtkObject* accessible,
                                             AtkState state,
                                             gboolean value);
typedef int (*fn_atk_bridge_adaptor_init_t)(int* argc, char** argv[]);
typedef guint (*fn_atk_add_key_event_listener_t)(AtkKeySnoopFunc listener,
                                                 gpointer data);
typedef AtkRole (*fn_atk_object_get_role_t)(AtkObject* accessible);
typedef const gchar* (*fn_atk_object_get_name_t)(AtkObject* accessible);
typedef AtkObject* (*fn_atk_object_get_parent_t)(AtkObject* accessible);
typedef gint (*fn_atk_object_get_n_children_t)(AtkObject* accessible);
typedef AtkObject* (*fn_atk_object_ref_child_t)(AtkObject* accessible, gint i);
typedef gint (*fn_atk_object_get_index_in_parent_t)(AtkObject* accessible);
typedef GType (*fn_atk_text_get_type_t)(void);
typedef gchar* (*fn_atk_text_get_selection_t)(AtkText* text,
                                              gint selection_num,
                                              gint* start_offset,
                                              gint* end_offset);
typedef gboolean (*fn_g_type_check_instance_is_a_t)(GTypeInstance* instance,
                                                    GType iface_type);
typedef void (*fn_g_object_weak_ref_t)(gpointer object,
                                       GWeakNotify notify,
                                       gpointer data);
typedef void (*fn_g_object_weak_unref_t)(gpointer object,
                                         GWeakNotify notify,
                                         gpointer data);
typedef void (*fn_g_object_unref_t)(gpointer object);
typedef void (*fn_g_free_t)(gpointer mem);

typedef xcb_generic_event_t* (*fn_xcb_poll_for_event_t)(xcb_connection_t* c);
typedef xcb_generic_event_t* (*fn_xcb_poll_for_queued_event_t)(
    xcb_connection_t* c);
typedef xcb_query_extension_cookie_t (*fn_xcb_query_extension_t)(
    xcb_connection_t* c,
    uint16_t name_len,
    const char* name);
typedef xcb_query_extension_reply_t* (*fn_xcb_query_extension_reply_t)(
    xcb_connection_t* c,
    xcb_query_extension_cookie_t cookie,
    xcb_generic_error_t** e);
typedef const xcb_setup_t* (*fn_xcb_get_setup_t)(xcb_connection_t* c);
typedef xcb_get_keyboard_mapping_cookie_t (*fn_xcb_get_keyboard_mapping_t)(
    xcb_connection_t* c,
    xcb_keycode_t first_keycode,
    uint8_t count);
typedef xcb_get_keyboard_mapping_reply_t* (*fn_xcb_get_keyboard_mapping_reply_t)(
    xcb_connection_t* c,
    xcb_get_keyboard_mapping_cookie_t cookie,
    xcb_generic_error_t** e);
typedef xcb_keysym_t* (*fn_xcb_get_keyboard_mapping_keysyms_t)(
    const xcb_get_keyboard_mapping_reply_t* r);
typedef xcb_connection_t* (*fn_xcb_connect_t)(const char* displayname,
                                              int* screenp);
typedef int (*fn_xcb_connection_has_error_t)(xcb_connection_t* c);
typedef void (*fn_xcb_disconnect_t)(xcb_connection_t* c);

static int g_active = 0;
static int g_debug = 0;

static pthread_mutex_t g_state_lock = PTHREAD_MUTEX_INITIALIZER;
static AtkObject* g_omnibox_obj = NULL;
static AtkObject* g_popup_obj = NULL;
static AtkObject* g_selected_row_obj = NULL;
static OmniFocusState g_focus_state = {0, 0, 0, -1, 0};

static uint8_t g_pending_tab_release_kc = 0;
static int g_pending_tab_strip_shift = 0;

static uint8_t g_xi_opcode = 0;
static int g_x11_initialized = 0;
static int g_in_xi_query = 0;

static uint8_t g_kc_tab = OMNI_X11_DEFAULT_KC_TAB;
static uint8_t g_kc_return = OMNI_X11_DEFAULT_KC_RETURN;
static uint8_t g_kc_shift_l = OMNI_X11_DEFAULT_KC_SHIFT_L;
static uint8_t g_kc_shift_r = OMNI_X11_DEFAULT_KC_SHIFT_R;
static uint8_t g_kc_kp_enter = OMNI_X11_DEFAULT_KC_KP_ENTER;
static uint8_t g_kc_up = OMNI_X11_DEFAULT_KC_UP;
static uint8_t g_kc_right = OMNI_X11_DEFAULT_KC_RIGHT;
static uint8_t g_kc_down = OMNI_X11_DEFAULT_KC_DOWN;

/* Dynamically resolved external functions (zero DT_NEEDED beyond libc/libdl) */
static fn_atk_notify_state_change_t real_atk_object_notify_state_change = NULL;
static fn_atk_bridge_adaptor_init_t real_atk_bridge_adaptor_init = NULL;
static fn_atk_add_key_event_listener_t p_atk_add_key_event_listener = NULL;
static fn_atk_object_get_role_t p_atk_object_get_role = NULL;
static fn_atk_object_get_name_t p_atk_object_get_name = NULL;
static fn_atk_object_get_parent_t p_atk_object_get_parent = NULL;
static fn_atk_object_get_n_children_t p_atk_object_get_n_children = NULL;
static fn_atk_object_ref_child_t p_atk_object_ref_child = NULL;
static fn_atk_object_get_index_in_parent_t p_atk_object_get_index_in_parent =
    NULL;
static fn_atk_text_get_type_t p_atk_text_get_type = NULL;
static fn_atk_text_get_selection_t p_atk_text_get_selection = NULL;
static fn_g_type_check_instance_is_a_t p_g_type_check_instance_is_a = NULL;
static fn_g_object_weak_ref_t p_g_object_weak_ref = NULL;
static fn_g_object_weak_unref_t p_g_object_weak_unref = NULL;
static fn_g_object_unref_t p_g_object_unref = NULL;
static fn_g_free_t p_g_free = NULL;

static fn_xcb_poll_for_event_t real_xcb_poll_for_event = NULL;
static fn_xcb_poll_for_queued_event_t real_xcb_poll_for_queued_event = NULL;
static fn_xcb_query_extension_t p_xcb_query_extension = NULL;
static fn_xcb_query_extension_reply_t p_xcb_query_extension_reply = NULL;
static fn_xcb_get_setup_t p_xcb_get_setup = NULL;
static fn_xcb_get_keyboard_mapping_t p_xcb_get_keyboard_mapping = NULL;
static fn_xcb_get_keyboard_mapping_reply_t p_xcb_get_keyboard_mapping_reply =
    NULL;
static fn_xcb_get_keyboard_mapping_keysyms_t
    p_xcb_get_keyboard_mapping_keysyms = NULL;
static fn_xcb_connect_t p_xcb_connect = NULL;
static fn_xcb_connection_has_error_t p_xcb_connection_has_error = NULL;
static fn_xcb_disconnect_t p_xcb_disconnect = NULL;

static void* omni_dlsym_any(const char* name) {
  void* p = dlsym(RTLD_NEXT, name);
  if (!p) {
    p = dlsym(RTLD_DEFAULT, name);
  }
  return p;
}

static void omni_ensure_atk_syms(void) {
  if (!p_atk_object_get_role) {
    p_atk_object_get_role =
        (fn_atk_object_get_role_t)omni_dlsym_any("atk_object_get_role");
  }
  if (!p_atk_object_get_name) {
    p_atk_object_get_name =
        (fn_atk_object_get_name_t)omni_dlsym_any("atk_object_get_name");
  }
  if (!p_atk_object_get_parent) {
    p_atk_object_get_parent =
        (fn_atk_object_get_parent_t)omni_dlsym_any("atk_object_get_parent");
  }
  if (!p_atk_object_get_n_children) {
    p_atk_object_get_n_children = (fn_atk_object_get_n_children_t)omni_dlsym_any(
        "atk_object_get_n_accessible_children");
  }
  if (!p_atk_object_ref_child) {
    p_atk_object_ref_child =
        (fn_atk_object_ref_child_t)omni_dlsym_any("atk_object_ref_accessible_child");
  }
  if (!p_atk_object_get_index_in_parent) {
    p_atk_object_get_index_in_parent =
        (fn_atk_object_get_index_in_parent_t)omni_dlsym_any(
            "atk_object_get_index_in_parent");
  }
  if (!p_atk_text_get_type) {
    p_atk_text_get_type =
        (fn_atk_text_get_type_t)omni_dlsym_any("atk_text_get_type");
  }
  if (!p_atk_text_get_selection) {
    p_atk_text_get_selection =
        (fn_atk_text_get_selection_t)omni_dlsym_any("atk_text_get_selection");
  }
  if (!p_g_type_check_instance_is_a) {
    p_g_type_check_instance_is_a = (fn_g_type_check_instance_is_a_t)omni_dlsym_any(
        "g_type_check_instance_is_a");
  }
  if (!p_g_object_weak_ref) {
    p_g_object_weak_ref =
        (fn_g_object_weak_ref_t)omni_dlsym_any("g_object_weak_ref");
  }
  if (!p_g_object_weak_unref) {
    p_g_object_weak_unref =
        (fn_g_object_weak_unref_t)omni_dlsym_any("g_object_weak_unref");
  }
  if (!p_g_object_unref) {
    p_g_object_unref = (fn_g_object_unref_t)omni_dlsym_any("g_object_unref");
  }
  if (!p_g_free) {
    p_g_free = (fn_g_free_t)omni_dlsym_any("g_free");
  }
}

static void omni_weak_notify_cb(gpointer data, GObject* where_the_object_was) {
  (void)data;
  pthread_mutex_lock(&g_state_lock);
  if ((gpointer)g_omnibox_obj == (gpointer)where_the_object_was) {
    g_omnibox_obj = NULL;
    g_focus_state.omnibox_focused = 0;
    g_focus_state.omnibox_just_blurred = 0;
    g_focus_state.tab_confirmed_row0 = 0;
  }
  if ((gpointer)g_popup_obj == (gpointer)where_the_object_was) {
    g_popup_obj = NULL;
    g_focus_state.popup_open = 0;
    g_focus_state.selected_row_index = -1;
    g_focus_state.tab_confirmed_row0 = 0;
  }
  if ((gpointer)g_selected_row_obj == (gpointer)where_the_object_was) {
    g_selected_row_obj = NULL;
    g_focus_state.selected_row_index = -1;
  }
  pthread_mutex_unlock(&g_state_lock);
}

static void omni_set_weak_target(AtkObject** slot, AtkObject* next) {
  if (*slot == next) {
    return;
  }
  if (*slot && p_g_object_weak_unref) {
    p_g_object_weak_unref(*slot, omni_weak_notify_cb, NULL);
  }
  *slot = next;
  if (*slot && p_g_object_weak_ref) {
    p_g_object_weak_ref(*slot, omni_weak_notify_cb, NULL);
  }
}

static int omni_should_activate_process(void) {
  int fd;
  char buf[8192];
  ssize_t n;
  ssize_t i = 0;
  const char* argv0 = NULL;
  const char* base = NULL;
  const char* disable_env = getenv("OMNI_HELIUM_DISABLE_OMNIBOX_TAB_SHIM");

  if (disable_env && strcmp(disable_env, "1") == 0) {
    return 0;
  }

  fd = open("/proc/self/cmdline", O_RDONLY);
  if (fd < 0) {
    return 0;
  }
  n = read(fd, buf, sizeof(buf) - 1);
  close(fd);
  if (n <= 0) {
    return 0;
  }
  buf[n] = '\0';

  argv0 = buf;
  base = strrchr(argv0, '/');
  base = base ? base + 1 : argv0;
  if (strcmp(base, "helium") != 0 && strcmp(base, "helium-browser") != 0 &&
      strcmp(base, "chrome") != 0 && strcmp(base, "chromium") != 0) {
    return 0;
  }

  /* Main browser process has no --type= flag; skip renderer/gpu/zygote/utility */
  i = (ssize_t)strlen(argv0) + 1;
  while (i < n) {
    const char* arg = buf + i;
    if (strncmp(arg, "--type=", 7) == 0) {
      return 0;
    }
    i += (ssize_t)strlen(arg) + 1;
  }
  return 1;
}

__attribute__((constructor)) static void omni_omnibox_tab_init(void) {
  const char* dbg = getenv("OMNI_HELIUM_OMNIBOX_DEBUG");
  g_debug = (dbg && *dbg) ? atoi(dbg) : 0;
  g_active = omni_should_activate_process();
  if (g_active && g_debug >= 1) {
    fprintf(stderr, "[omni-helium-omnibox] active pid=%d\n", (int)getpid());
  }
}

static gint omni_noop_atk_key_snoop(AtkKeyEventStruct* event,
                                    gpointer func_data) {
  (void)event;
  (void)func_data;
  return 0;
}

int atk_bridge_adaptor_init(int* argc, char** argv[]) {
  if (!real_atk_bridge_adaptor_init) {
    real_atk_bridge_adaptor_init =
        (fn_atk_bridge_adaptor_init_t)dlsym(RTLD_NEXT, "atk_bridge_adaptor_init");
  }

  if (g_active) {
    const char* internal_only = getenv("OMNI_HELIUM_INTERNAL_ATK_ONLY");
    if (internal_only && strcmp(internal_only, "1") == 0) {
      if (!p_atk_add_key_event_listener) {
        p_atk_add_key_event_listener =
            (fn_atk_add_key_event_listener_t)omni_dlsym_any(
                "atk_add_key_event_listener");
      }
      if (p_atk_add_key_event_listener) {
        p_atk_add_key_event_listener(omni_noop_atk_key_snoop, NULL);
      }
      if (g_debug >= 1) {
        fprintf(stderr,
                "[omni-helium-omnibox] atk_bridge_adaptor_init internal-only "
                "OK\n");
      }
      return 0;
    }
  }

  if (real_atk_bridge_adaptor_init) {
    return real_atk_bridge_adaptor_init(argc, argv);
  }
  return 0;
}

static int omni_is_omnibox_entry_obj(AtkObject* obj) {
  AtkRole role;
  const gchar* name;
  if (!obj || !p_atk_object_get_role || !p_atk_object_get_name) {
    return 0;
  }
  role = p_atk_object_get_role(obj);
  if (role != ATK_ROLE_ENTRY && role != ATK_ROLE_COMBO_BOX &&
      role != ATK_ROLE_TEXT) {
    return 0;
  }
  name = p_atk_object_get_name(obj);
  return omni_is_omnibox_name(name);
}

static int omni_is_descendant_of(AtkObject* node,
                                 AtkObject* ancestor,
                                 int max_depth) {
  AtkObject* cur = node;
  int d;
  if (!node || !ancestor || !p_atk_object_get_parent) {
    return 0;
  }
  for (d = 0; d < max_depth && cur != NULL; ++d) {
    AtkObject* parent = p_atk_object_get_parent(cur); /* borrowed */
    if (!parent) {
      return 0;
    }
    if (parent == ancestor) {
      return 1;
    }
    cur = parent;
  }
  return 0;
}

static AtkObject* omni_find_ancestor_listbox(AtkObject* node, int max_depth) {
  AtkObject* cur = node;
  int d;
  if (!node || !p_atk_object_get_parent || !p_atk_object_get_role) {
    return NULL;
  }
  for (d = 0; d < max_depth && cur != NULL; ++d) {
    AtkObject* parent = p_atk_object_get_parent(cur); /* borrowed */
    if (!parent) {
      return NULL;
    }
    if (p_atk_object_get_role(parent) == ATK_ROLE_LIST_BOX) {
      return parent;
    }
    cur = parent;
  }
  return NULL;
}

static int omni_resolve_row_index_in_popup(AtkObject* item, AtkObject* popup) {
  AtkObject* parent;
  AtkObject* grandparent;
  AtkObject* great_grandparent;
  if (!item || !popup || !p_atk_object_get_parent ||
      !p_atk_object_get_index_in_parent) {
    return -1;
  }
  parent = p_atk_object_get_parent(item); /* borrowed */
  if (!parent) {
    return -1;
  }
  if (parent == popup) {
    return (int)p_atk_object_get_index_in_parent(item);
  }
  grandparent = p_atk_object_get_parent(parent); /* borrowed */
  if (!grandparent) {
    return -1;
  }
  if (grandparent == popup) {
    return (int)p_atk_object_get_index_in_parent(parent);
  }
  great_grandparent = p_atk_object_get_parent(grandparent); /* borrowed */
  if (great_grandparent == popup) {
    int group_idx = (int)p_atk_object_get_index_in_parent(grandparent);
    int inner_idx = (int)p_atk_object_get_index_in_parent(parent);
    if (group_idx < 0 || inner_idx < 0) {
      return -1;
    }
    return group_idx + inner_idx;
  }
  return -1;
}

void atk_object_notify_state_change(AtkObject* accessible,
                                    AtkState state,
                                    gboolean value) {
  if (!real_atk_object_notify_state_change) {
    real_atk_object_notify_state_change =
        (fn_atk_notify_state_change_t)dlsym(RTLD_NEXT,
                                            "atk_object_notify_state_change");
  }

  if (g_active && accessible) {
    omni_ensure_atk_syms();

    if (g_debug >= 2 &&
        (state == ATK_STATE_FOCUSED || state == ATK_STATE_EXPANDED ||
         state == ATK_STATE_SELECTED)) {
      AtkRole dbg_role = p_atk_object_get_role ? p_atk_object_get_role(accessible)
                                               : ATK_ROLE_INVALID;
      const gchar* dbg_name =
          p_atk_object_get_name ? p_atk_object_get_name(accessible) : NULL;
      fprintf(stderr,
              "[omni-helium-omnibox] atk state=%llu val=%d role=%d name=\"%s\" "
              "obj=%p\n",
              (unsigned long long)state, value ? 1 : 0, (int)dbg_role,
              dbg_name ? dbg_name : "", (void*)accessible);
    }

    if (state == ATK_STATE_FOCUSED) {
      AtkRole role = p_atk_object_get_role ? p_atk_object_get_role(accessible)
                                           : ATK_ROLE_INVALID;
      int is_entry = omni_is_omnibox_entry_obj(accessible);
      int is_list_item = (role == ATK_ROLE_LIST_ITEM);
      pthread_mutex_lock(&g_state_lock);
      {
        int is_known_entry =
            is_entry || (g_omnibox_obj != NULL && accessible == g_omnibox_obj);
        int is_desc = (g_popup_obj != NULL &&
                       (accessible == g_popup_obj ||
                        omni_is_descendant_of(accessible, g_popup_obj, 6)));
        int row_idx = -1;
        AtkObject* adopt_listbox = NULL;
        int adopt = 0;

        if (is_desc && is_list_item && g_popup_obj) {
          row_idx = omni_resolve_row_index_in_popup(accessible, g_popup_obj);
        } else if (!is_known_entry && !is_desc && is_list_item &&
                   (g_focus_state.omnibox_focused ||
                    g_focus_state.omnibox_just_blurred)) {
          adopt_listbox = omni_find_ancestor_listbox(accessible, 4);
          if (adopt_listbox) {
            row_idx =
                omni_resolve_row_index_in_popup(accessible, adopt_listbox);
          }
        }

        adopt = omni_focus_state_on_focus(
            &g_focus_state, value ? 1 : 0, is_known_entry, is_desc, is_list_item,
            row_idx, adopt_listbox != NULL);

        if (value) {
          if (is_known_entry) {
            omni_set_weak_target(&g_omnibox_obj, accessible);
            if (g_debug >= 1) {
              fprintf(stderr, "[omni-helium-omnibox] omnibox focused=1\n");
            }
          } else if (adopt && adopt_listbox) {
            omni_set_weak_target(&g_popup_obj, adopt_listbox);
            omni_set_weak_target(&g_selected_row_obj, accessible);
            if (g_debug >= 1) {
              const gchar* nm = p_atk_object_get_name
                                    ? p_atk_object_get_name(accessible)
                                    : NULL;
              fprintf(stderr,
                      "[omni-helium-omnibox] popup adopted row=%d label=\"%s\"\n",
                      g_focus_state.selected_row_index, nm ? nm : "");
            }
          } else if (is_desc && is_list_item && row_idx >= 0) {
            omni_set_weak_target(&g_selected_row_obj, accessible);
            if (g_debug >= 1) {
              const gchar* nm = p_atk_object_get_name
                                    ? p_atk_object_get_name(accessible)
                                    : NULL;
              fprintf(stderr,
                      "[omni-helium-omnibox] focus-desc row=%d label=\"%s\"\n",
                      row_idx, nm ? nm : "");
            }
          } else if (!is_desc && !adopt && g_debug >= 1) {
            fprintf(stderr, "[omni-helium-omnibox] omnibox focused=0\n");
          }
        } else if ((is_known_entry || is_desc) && g_debug >= 1) {
          fprintf(stderr,
                  "[omni-helium-omnibox] omnibox blurred (pending=%d)\n",
                  g_focus_state.omnibox_just_blurred);
        }
      }
      pthread_mutex_unlock(&g_state_lock);
    } else if (state == ATK_STATE_EXPANDED) {
      AtkRole role = p_atk_object_get_role ? p_atk_object_get_role(accessible)
                                           : ATK_ROLE_INVALID;
      if (role == ATK_ROLE_LIST_BOX) {
        pthread_mutex_lock(&g_state_lock);
        {
          int is_tracked = (accessible == g_popup_obj);
          int changed = omni_focus_state_on_expanded(
              &g_focus_state, value ? 1 : 0, is_tracked);
          if (changed && value) {
            omni_set_weak_target(&g_popup_obj, accessible);
            if (g_debug >= 1) {
              fprintf(stderr, "[omni-helium-omnibox] popup expanded=1\n");
            }
          } else if (changed && !value) {
            omni_set_weak_target(&g_selected_row_obj, NULL);
            if (g_debug >= 1) {
              fprintf(stderr, "[omni-helium-omnibox] popup expanded=0\n");
            }
          }
        }
        pthread_mutex_unlock(&g_state_lock);
      }
    } else if (state == ATK_STATE_SELECTED && value) {
      AtkRole role = p_atk_object_get_role ? p_atk_object_get_role(accessible)
                                           : ATK_ROLE_INVALID;
      if (role == ATK_ROLE_LIST_ITEM) {
        pthread_mutex_lock(&g_state_lock);
        if ((g_focus_state.omnibox_focused || g_focus_state.omnibox_just_blurred) &&
            g_focus_state.popup_open && g_popup_obj) {
          int idx = omni_resolve_row_index_in_popup(accessible, g_popup_obj);
          if (omni_focus_state_on_selected(&g_focus_state, 1, idx)) {
            omni_set_weak_target(&g_selected_row_obj, accessible);
            if (g_debug >= 1) {
              const gchar* nm =
                  p_atk_object_get_name ? p_atk_object_get_name(accessible) : NULL;
              fprintf(stderr,
                      "[omni-helium-omnibox] selected row=%d label=\"%s\"\n",
                      idx, nm ? nm : "");
            }
          }
        }
        pthread_mutex_unlock(&g_state_lock);
      }
    }
  }

  if (real_atk_object_notify_state_change) {
    real_atk_object_notify_state_change(accessible, state, value);
  }
}

static int omni_check_inline_selection(AtkObject* omnibox) {
  gint start_off = 0;
  gint end_off = 0;
  gchar* sel;
  int has_inline = 0;
  if (!omnibox || !p_g_type_check_instance_is_a || !p_atk_text_get_type ||
      !p_atk_text_get_selection) {
    return 0;
  }
  if (!p_g_type_check_instance_is_a((GTypeInstance*)omnibox,
                                    p_atk_text_get_type())) {
    return 0;
  }
  sel = p_atk_text_get_selection((AtkText*)omnibox, 0, &start_off, &end_off);
  if (sel != NULL) {
    gint lo = start_off < end_off ? start_off : end_off;
    gint hi = start_off > end_off ? start_off : end_off;
    if (lo > 0 && hi > lo) {
      has_inline = 1;
    }
    if (p_g_free) {
      p_g_free(sel);
    } else {
      free(sel);
    }
  }
  return has_inline;
}

static AtkObject* omni_find_list_item_ref(AtkObject* node) {
  gint n;
  gint i;
  if (!node || !p_atk_object_get_role || !p_atk_object_get_n_children ||
      !p_atk_object_ref_child) {
    return NULL;
  }
  if (p_atk_object_get_role(node) == ATK_ROLE_LIST_ITEM) {
    return NULL; /* handled by caller without extra ref */
  }
  n = p_atk_object_get_n_children(node);
  for (i = 0; i < n; ++i) {
    AtkObject* child = p_atk_object_ref_child(node, i);
    if (!child) {
      continue;
    }
    if (p_atk_object_get_role(child) == ATK_ROLE_LIST_ITEM) {
      return child; /* caller must unref */
    }
    if (p_g_object_unref) {
      p_g_object_unref(child);
    }
  }
  return NULL;
}

static void omni_read_row0_label_and_count(AtkObject* popup,
                                           AtkObject* selected_row_obj,
                                           int selected_row_index,
                                           char* out_label,
                                           size_t out_label_cap,
                                           int* out_row_count) {
  gint count = 0;
  out_label[0] = '\0';
  *out_row_count = -1;

  if (popup && p_atk_object_get_n_children) {
    count = p_atk_object_get_n_children(popup);
    *out_row_count = (int)count;
  }

  if (selected_row_index == 0 && selected_row_obj && p_atk_object_get_name) {
    const gchar* nm = p_atk_object_get_name(selected_row_obj);
    if (nm && *nm) {
      snprintf(out_label, out_label_cap, "%s", nm);
      return;
    }
  }

  if (popup && count > 0 && p_atk_object_ref_child && p_atk_object_get_role &&
      p_atk_object_get_name) {
    AtkObject* child0 = p_atk_object_ref_child(popup, 0);
    if (child0) {
      if (p_atk_object_get_role(child0) == ATK_ROLE_LIST_ITEM) {
        const gchar* nm = p_atk_object_get_name(child0);
        if (nm && *nm) {
          snprintf(out_label, out_label_cap, "%s", nm);
        }
      } else {
        AtkObject* item0 = omni_find_list_item_ref(child0);
        if (item0) {
          const gchar* nm = p_atk_object_get_name(item0);
          if (nm && *nm) {
            snprintf(out_label, out_label_cap, "%s", nm);
          }
          if (p_g_object_unref) {
            p_g_object_unref(item0);
          }
        }
      }
      if (p_g_object_unref) {
        p_g_object_unref(child0);
      }
    }
  }
}

static void omni_resolve_x11_keycodes(xcb_connection_t* c) {
  const xcb_setup_t* setup;
  int min_kc;
  int max_kc;
  int span;
  xcb_get_keyboard_mapping_cookie_t km_cookie;
  xcb_get_keyboard_mapping_reply_t* km_reply;
  xcb_keysym_t* keysyms;
  int syms_per_kc;
  int num_keycodes;
  int found_tab = 0, found_ret = 0, found_kp_ret = 0;
  int found_shift_l = 0, found_shift_r = 0;
  int found_up = 0, found_right = 0, found_down = 0;
  int idx;

  if (!p_xcb_get_setup) {
    p_xcb_get_setup = (fn_xcb_get_setup_t)omni_dlsym_any("xcb_get_setup");
  }
  if (!p_xcb_get_keyboard_mapping) {
    p_xcb_get_keyboard_mapping = (fn_xcb_get_keyboard_mapping_t)omni_dlsym_any(
        "xcb_get_keyboard_mapping");
  }
  if (!p_xcb_get_keyboard_mapping_reply) {
    p_xcb_get_keyboard_mapping_reply =
        (fn_xcb_get_keyboard_mapping_reply_t)omni_dlsym_any(
            "xcb_get_keyboard_mapping_reply");
  }
  if (!p_xcb_get_keyboard_mapping_keysyms) {
    p_xcb_get_keyboard_mapping_keysyms =
        (fn_xcb_get_keyboard_mapping_keysyms_t)omni_dlsym_any(
            "xcb_get_keyboard_mapping_keysyms");
  }

  if (!p_xcb_get_setup || !p_xcb_get_keyboard_mapping ||
      !p_xcb_get_keyboard_mapping_reply ||
      !p_xcb_get_keyboard_mapping_keysyms) {
    return;
  }

  setup = p_xcb_get_setup(c);
  if (!setup) {
    return;
  }
  min_kc = (int)setup->min_keycode;
  max_kc = (int)setup->max_keycode;
  if (min_kc < 8) {
    min_kc = 8;
  }
  if (max_kc < min_kc) {
    return;
  }
  span = max_kc - min_kc + 1;
  if (span > 248) {
    span = 248;
  }

  km_cookie = p_xcb_get_keyboard_mapping(c, (xcb_keycode_t)min_kc, (uint8_t)span);
  km_reply = p_xcb_get_keyboard_mapping_reply(c, km_cookie, NULL);
  if (!km_reply) {
    return;
  }

  syms_per_kc = (int)km_reply->keysyms_per_keycode;
  keysyms = p_xcb_get_keyboard_mapping_keysyms(km_reply);
  if (keysyms && syms_per_kc > 0 && km_reply->length > 0) {
    num_keycodes = (int)(km_reply->length / (uint32_t)syms_per_kc);
    if (num_keycodes > span) {
      num_keycodes = span;
    }
    for (idx = 0; idx < num_keycodes; ++idx) {
      uint8_t kc = (uint8_t)(min_kc + idx);
      xcb_keysym_t sym = keysyms[idx * syms_per_kc];
      if (!found_tab && sym == OMNI_XK_TAB) {
        g_kc_tab = kc;
        found_tab = 1;
      } else if (!found_ret && sym == OMNI_XK_RETURN) {
        g_kc_return = kc;
        found_ret = 1;
      } else if (!found_kp_ret && sym == OMNI_XK_KP_ENTER) {
        g_kc_kp_enter = kc;
        found_kp_ret = 1;
      } else if (!found_shift_l && sym == OMNI_XK_SHIFT_L) {
        g_kc_shift_l = kc;
        found_shift_l = 1;
      } else if (!found_shift_r && sym == OMNI_XK_SHIFT_R) {
        g_kc_shift_r = kc;
        found_shift_r = 1;
      } else if (!found_up && sym == OMNI_XK_UP) {
        g_kc_up = kc;
        found_up = 1;
      } else if (!found_right && sym == OMNI_XK_RIGHT) {
        g_kc_right = kc;
        found_right = 1;
      } else if (!found_down && sym == OMNI_XK_DOWN) {
        g_kc_down = kc;
        found_down = 1;
      }
    }
  }
  free(km_reply);
}

static void omni_ensure_x11_state(void) {
  xcb_connection_t* priv = NULL;
  xcb_query_extension_cookie_t cookie;
  xcb_query_extension_reply_t* reply;
  if (g_x11_initialized || g_in_xi_query) {
    return;
  }
  if (!p_xcb_connect) {
    p_xcb_connect = (fn_xcb_connect_t)omni_dlsym_any("xcb_connect");
  }
  if (!p_xcb_connection_has_error) {
    p_xcb_connection_has_error = (fn_xcb_connection_has_error_t)omni_dlsym_any(
        "xcb_connection_has_error");
  }
  if (!p_xcb_disconnect) {
    p_xcb_disconnect = (fn_xcb_disconnect_t)omni_dlsym_any("xcb_disconnect");
  }
  if (!p_xcb_query_extension) {
    p_xcb_query_extension =
        (fn_xcb_query_extension_t)omni_dlsym_any("xcb_query_extension");
  }
  if (!p_xcb_query_extension_reply) {
    p_xcb_query_extension_reply = (fn_xcb_query_extension_reply_t)omni_dlsym_any(
        "xcb_query_extension_reply");
  }

  g_in_xi_query = 1;
  g_xi_opcode = 0;
  /* NEVER send requests on Chromium's xcb_connection_t (desyncs x11::Connection sequence tracking). */
  if (p_xcb_connect && p_xcb_disconnect) {
    priv = p_xcb_connect(NULL, NULL);
    if (priv && (!p_xcb_connection_has_error ||
                 p_xcb_connection_has_error(priv) == 0)) {
      if (p_xcb_query_extension && p_xcb_query_extension_reply) {
        cookie = p_xcb_query_extension(priv, 15, "XInputExtension");
        reply = p_xcb_query_extension_reply(priv, cookie, NULL);
        if (reply) {
          if (reply->present) {
            g_xi_opcode = reply->major_opcode;
          }
          free(reply);
        }
      }
      omni_resolve_x11_keycodes(priv);
    }
    if (priv) {
      p_xcb_disconnect(priv);
    }
  }
  g_in_xi_query = 0;

  g_x11_initialized = 1;

  if (g_debug >= 1) {
    fprintf(stderr,
            "[omni-helium-omnibox] xi_opcode=%u kc(tab=%u up=%u right=%u "
            "down=%u ret=%u kp_ret=%u)\n",
            (unsigned)g_xi_opcode, (unsigned)g_kc_tab, (unsigned)g_kc_up,
            (unsigned)g_kc_right, (unsigned)g_kc_down, (unsigned)g_kc_return,
            (unsigned)g_kc_kp_enter);
  }
}

static uint8_t omni_action_to_keycode(OmniTabAction action) {
  switch (action) {
    case OMNI_TAB_TO_RIGHT:
      return g_kc_right;
    case OMNI_TAB_TO_DOWN:
      return g_kc_down;
    case OMNI_TAB_TO_UP_STRIP_SHIFT:
      return g_kc_up;
    case OMNI_TAB_PASSTHROUGH:
    default:
      return 0;
  }
}

static void omni_handle_key_event(uint8_t* detail_p,
                                  int is_press,
                                  uint32_t mods,
                                  uint32_t* xi_mods_base,
                                  uint32_t* xi_mods_latched,
                                  uint32_t* xi_mods_effective,
                                  uint16_t* core_state) {
  uint8_t kc = *detail_p;

  if (!is_press) {
    if (kc == g_kc_tab && g_pending_tab_release_kc != 0) {
      *detail_p = g_pending_tab_release_kc;
      if (g_pending_tab_strip_shift) {
        if (core_state) {
          *core_state &= (uint16_t)(~OMNI_X11_MOD_SHIFT);
        }
        if (xi_mods_base) {
          *xi_mods_base &= ~((uint32_t)OMNI_X11_MOD_SHIFT);
        }
        if (xi_mods_latched) {
          *xi_mods_latched &= ~((uint32_t)OMNI_X11_MOD_SHIFT);
        }
        if (xi_mods_effective) {
          *xi_mods_effective &= ~((uint32_t)OMNI_X11_MOD_SHIFT);
        }
      }
      g_pending_tab_release_kc = 0;
      g_pending_tab_strip_shift = 0;
    }
    return;
  }

  /* Any real typing/navigation key inside the omnibox resets Row-0 confirm latch */
  if (kc != g_kc_tab && kc != g_kc_shift_l &&
      kc != g_kc_shift_r && kc != g_kc_return &&
      kc != g_kc_kp_enter) {
    pthread_mutex_lock(&g_state_lock);
    if (g_focus_state.omnibox_focused) {
      g_focus_state.tab_confirmed_row0 = 0;
    }
    pthread_mutex_unlock(&g_state_lock);
    return;
  }

  if (kc != g_kc_tab) {
    return;
  }

  omni_ensure_atk_syms();

  {
    int focused = 0;
    int popup_open = 0;
    int row_idx = -1;
    int confirmed_row0 = 0;
    int has_inline = 0;
    int row_count = -1;
    char row0_label[512];
    int shift_down = (mods & OMNI_X11_MOD_SHIFT) != 0;
    int other_mods = (mods & OMNI_X11_MOD_OTHER) != 0;
    OmniTabAction action;
    uint8_t target_kc;

    pthread_mutex_lock(&g_state_lock);
    focused = g_focus_state.omnibox_focused;
    popup_open = g_focus_state.popup_open;
    row_idx = g_focus_state.selected_row_index;
    confirmed_row0 = g_focus_state.tab_confirmed_row0;
    if (focused && popup_open) {
      has_inline = omni_check_inline_selection(g_omnibox_obj);
      omni_read_row0_label_and_count(g_popup_obj, g_selected_row_obj, row_idx,
                                     row0_label, sizeof(row0_label),
                                     &row_count);
    } else {
      row0_label[0] = '\0';
    }

    action = omni_decide_tab_action(focused, popup_open, shift_down, other_mods,
                                    row_idx, confirmed_row0, has_inline,
                                    row0_label, row_count);
    target_kc = omni_action_to_keycode(action);
    if (target_kc != 0 && row_idx <= 0 &&
        (action == OMNI_TAB_TO_RIGHT || action == OMNI_TAB_TO_DOWN)) {
      g_focus_state.tab_confirmed_row0 = 1;
    } else if (action == OMNI_TAB_TO_UP_STRIP_SHIFT) {
      g_focus_state.tab_confirmed_row0 = 0;
    }
    pthread_mutex_unlock(&g_state_lock);

    if (g_debug >= 1) {
      fprintf(stderr,
              "[omni-helium-omnibox] focus=%d popup=%d row=%d count=%d "
              "inline=%d shift=%d mods=0x%x label=\"%s\" action=%d->kc=%u\n",
              focused, popup_open, row_idx, row_count, has_inline, shift_down,
              (unsigned)mods, row0_label, (int)action, (unsigned)target_kc);
    }

    if (target_kc == 0) {
      g_pending_tab_release_kc = 0;
      g_pending_tab_strip_shift = 0;
      return;
    }

    *detail_p = target_kc;
    g_pending_tab_release_kc = target_kc;
    g_pending_tab_strip_shift = (action == OMNI_TAB_TO_UP_STRIP_SHIFT) ? 1 : 0;

    if (g_pending_tab_strip_shift) {
      if (core_state) {
        *core_state &= (uint16_t)(~OMNI_X11_MOD_SHIFT);
      }
      if (xi_mods_base) {
        *xi_mods_base &= ~((uint32_t)OMNI_X11_MOD_SHIFT);
      }
      if (xi_mods_latched) {
        *xi_mods_latched &= ~((uint32_t)OMNI_X11_MOD_SHIFT);
      }
      if (xi_mods_effective) {
        *xi_mods_effective &= ~((uint32_t)OMNI_X11_MOD_SHIFT);
      }
    }
  }
}

static void omni_process_xcb_event(xcb_generic_event_t* ev) {
  uint8_t rtype;
  if (!g_active || !ev) {
    return;
  }
  rtype = ev->response_type & 0x7fu;

  if (rtype == XCB_KEY_PRESS || rtype == XCB_KEY_RELEASE) {
    xcb_key_press_event_t* kev = (xcb_key_press_event_t*)ev;
    uint8_t kc = kev->detail;
    omni_ensure_x11_state();
    if (g_debug >= 2 && rtype == XCB_KEY_PRESS) {
      fprintf(stderr,
              "[omni-helium-omnibox] xcb core KeyPress detail=%u state=0x%x\n",
              (unsigned)kc, (unsigned)kev->state);
    }
    omni_handle_key_event(&kc, rtype == XCB_KEY_PRESS, (uint32_t)kev->state,
                          NULL, NULL, NULL, &kev->state);
    kev->detail = kc;
    return;
  }

  if (rtype == XCB_GE_GENERIC) {
    xcb_ge_generic_event_t* gev = (xcb_ge_generic_event_t*)ev;
    omni_ensure_x11_state();
    if (g_xi_opcode != 0 && gev->extension == g_xi_opcode &&
        (gev->event_type == XCB_INPUT_KEY_PRESS ||
         gev->event_type == XCB_INPUT_KEY_RELEASE)) {
      xcb_input_key_press_event_t* xkev = (xcb_input_key_press_event_t*)ev;
      uint32_t mods = xkev->mods.effective | xkev->mods.base |
                      xkev->mods.latched;
      if (g_debug >= 2 && gev->event_type == XCB_INPUT_KEY_PRESS) {
        fprintf(stderr,
                "[omni-helium-omnibox] xcb XI2 KeyPress ext=%u evtype=%u "
                "detail=%u mods=0x%x\n",
                (unsigned)gev->extension, (unsigned)gev->event_type,
                (unsigned)xkev->detail, (unsigned)mods);
      }
      if (xkev->detail <= 255u) {
        uint8_t kc = (uint8_t)xkev->detail;
        omni_handle_key_event(&kc, gev->event_type == XCB_INPUT_KEY_PRESS, mods,
                              &xkev->mods.base, &xkev->mods.latched,
                              &xkev->mods.effective, NULL);
        xkev->detail = (uint32_t)kc;
      }
    }
  }
}

xcb_generic_event_t* xcb_poll_for_event(xcb_connection_t* c) {
  xcb_generic_event_t* ev;
  if (!real_xcb_poll_for_event) {
    real_xcb_poll_for_event =
        (fn_xcb_poll_for_event_t)dlsym(RTLD_NEXT, "xcb_poll_for_event");
  }
  ev = real_xcb_poll_for_event ? real_xcb_poll_for_event(c) : NULL;
  omni_process_xcb_event(ev);
  return ev;
}

xcb_generic_event_t* xcb_poll_for_queued_event(xcb_connection_t* c) {
  xcb_generic_event_t* ev;
  if (!real_xcb_poll_for_queued_event) {
    real_xcb_poll_for_queued_event =
        (fn_xcb_poll_for_queued_event_t)dlsym(RTLD_NEXT,
                                              "xcb_poll_for_queued_event");
  }
  ev = real_xcb_poll_for_queued_event ? real_xcb_poll_for_queued_event(c)
                                      : NULL;
  omni_process_xcb_event(ev);
  return ev;
}

#endif /* !OMNI_HELIUM_OMNIBOX_UNIT_TEST */
