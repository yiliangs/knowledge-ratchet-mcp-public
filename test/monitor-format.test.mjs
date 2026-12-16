import assert from "node:assert/strict";
import test from "node:test";
import { formatPortalDate } from "../monitor/date-format.js";

test("formats a verification date without shifting its calendar day", () => {
  assert.equal(formatPortalDate("2026-08-09", "en-US"), "Aug 9, 2026");
});
