#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CTRL="${ROOT_DIR}/src/brave/browser/ui/omni_shell/omni_shell_controller.cc"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# 1. Zero raw WebContents::Discard(...) calls (triggers NOTREACHED() on Desktop when kWebContentsDiscard is off)
if grep -nE 'wc->Discard\(|GetWebContents\(\)->Discard\(' "${CTRL}"; then
  fail "Found forbidden raw WebContents::Discard() call in omni_shell_controller.cc"
fi

# 2. Safe discard helper uses Chromium's TabLifecycleUnitExternal::FromWebContents
grep -q 'TabLifecycleUnitExternal::FromWebContents(wc)' "${CTRL}" \
  || fail "Missing TabLifecycleUnitExternal::FromWebContents(wc)"
grep -q '::mojom::LifecycleUnitDiscardReason::EXTERNAL' "${CTRL}" \
  || fail "Missing LifecycleUnitDiscardReason::EXTERNAL"
grep -q 'DiscardWebContentsSafely(' "${CTRL}" \
  || fail "Missing DiscardWebContentsSafely helper"

# 3. kReplaced transfers OmniTabHelper (omni_tab_id + announced_to_shell) to new_wc
python3 - "${CTRL}" <<'PY'
import sys
src = open(sys.argv[1], encoding="utf-8").read()

kr = src.find("TabStripModelChange::kReplaced")
assert kr != -1, "Missing kReplaced handler"
block = src[kr:kr + 1200]
assert "new_contents" in block, "kReplaced must inspect new_contents"
assert "SetOmniTabId(transferred_tid)" in block, "kReplaced must preserve omni_tab_id on new_wc"
assert "set_announced_to_shell(was_announced)" in block, "kReplaced must preserve announced_to_shell on new_wc"

# 4. SyncViewport reloads discarded tabs when woken
sv = src.find("OmniShellController::SyncViewport")
assert sv != -1, "Missing SyncViewport"
sv_block = src[sv:sv + 6500]
assert "wc->WasDiscarded()" in sv_block and "SetNeedsReload()" in sv_block and "LoadIfNecessary()" in sv_block, \
    "SyncViewport must reload WasDiscarded() tabs when woken"

# 5. HibernateInactiveTabs extracts omni_tab_id & detaches BEFORE DiscardWebContentsSafely
hi = src.find("OmniShellController::HibernateInactiveTabs")
assert hi != -1, "Missing HibernateInactiveTabs"
hi_block = src[hi:hi + 1200]
pos_helper = hi_block.find("OmniTabHelper::FromWebContents(wc)")
pos_detach = hi_block.find("DetachWebContentsFromSplitPaneViews(wc)")
pos_discard = hi_block.find("DiscardWebContentsSafely(wc,")
assert 0 < pos_helper < pos_discard, "HibernateInactiveTabs must read OmniTabHelper BEFORE discard (avoid UAF)"
assert 0 < pos_detach < pos_discard, "HibernateInactiveTabs must detach split pane BEFORE discard (avoid UAF)"
print("PASS: safe discard, kReplaced OmniTabHelper transfer, wake reload, and UAF-safe ordering verified.")
PY
