import { describe, expect, it } from "vitest";
import vectors from "../../../../../shared/schedule-display-vectors.json";
import { formatSchedule, isVisibleScheduleStatus, showsNextRun } from "./schedule-display";

describe("shared schedule display parity vectors", () => {
  it("matches visibility and next-run rules for active/paused/ended statuses", () => {
    for (const item of vectors.visibility) {
      expect(isVisibleScheduleStatus(item.status), item.status).toBe(item.visible);
      expect(showsNextRun(item.status), item.status).toBe(item.showsNextRun);
    }
  });

  it("matches zh/en rule descriptions, recurring classification, and rawRule for all shared cases", () => {
    for (const item of vectors.cases) {
      const zh = formatSchedule(item.schedule, "zh-CN");
      const en = formatSchedule(item.schedule, "en-US");
      expect(zh.recurring, `${item.name} zh recurring`).toBe(item.recurring);
      expect(en.recurring, `${item.name} en recurring`).toBe(item.recurring);
      expect(zh.rawRule, `${item.name} zh rawRule`).toBe(item.rawRule);
      expect(en.rawRule, `${item.name} en rawRule`).toBe(item.rawRule);
      expect(zh.rule, `${item.name} zh rule`).toBe(item.zh);
      expect(en.rule, `${item.name} en rule`).toBe(item.en);
    }
  });
});
