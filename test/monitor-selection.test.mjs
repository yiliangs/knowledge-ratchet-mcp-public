import assert from "node:assert/strict";
import test from "node:test";
import { DetailRequestTracker, resolveVisibleSelection } from "../monitor/selection-state.js";

test("reloads the prior selection after an empty filter is cleared", () => {
  const hidden = resolveVisibleSelection([], "kr-selected", "kr-selected");
  const restored = resolveVisibleSelection(["kr-selected"], hidden.selectedId, hidden.detailId);

  assert.deepEqual(hidden, {
    selectedId: "kr-selected",
    detailId: "",
    loadId: "",
  });
  assert.deepEqual(restored, {
    selectedId: "kr-selected",
    detailId: "",
    loadId: "kr-selected",
  });
});

test("rejects stale detail responses after selection changes or clears", () => {
  const tracker = new DetailRequestTracker();
  const older = tracker.begin("kr-older");
  const newer = tracker.begin("kr-newer");

  assert.equal(tracker.isCurrent(older, "kr-newer"), false);
  assert.equal(tracker.isCurrent(newer, "kr-newer"), true);
  tracker.cancel();
  assert.equal(tracker.isCurrent(newer, "kr-newer"), false);
});
