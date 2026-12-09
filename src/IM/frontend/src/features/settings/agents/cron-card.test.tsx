import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { CronCard } from "./agent-detail-page";
import { i18n } from "../../../i18n";
import { formatSchedule } from "./schedule-display";

vi.mock("./im-agent-config-api", async importOriginal => ({
  ...await importOriginal<object>(),
  deleteAgentCronJob: vi.fn().mockResolvedValue(undefined),
  getAgentSettingsSection: vi.fn().mockResolvedValue({ source: "current", data: [] }),
}));
import { deleteAgentCronJob } from "./im-agent-config-api";

type Status = "active" | "paused" | "ended";

const job = (
  id: string,
  status: Status,
  schedule: Record<string, unknown> = { kind: "after", scheduledAt: "2020-01-01T00:00:00Z" },
) => ({
  id,
  name: id,
  instruction: "Saved instructions",
  status,
  enabled: status === "active",
  schedule,
  delete_after_run: false,
});

function show(jobs: ReturnType<typeof job>[]) {
  const client = new QueryClient();
  client.setQueryData(["settings", "agents", "a", "cron"], { source: "current", data: jobs });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <CronCard
          readOnly={false}
          operationReadOnly={false}
          agentId="a"
          draft={{ features: { cron_scheduling: true } }}
          onToggle={() => {}}
          hideEnableToggle
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("current plans", () => {
  it("shows active and paused plans, hides ended plans, omits stale timestamp on paused, and cancels by id", async () => {
    show([
      job("ended-job", "ended"),
      job("active-daily", "active", {
        kind: "rrule",
        rrule: "DTSTART;TZID=Asia/Shanghai:20260701T090000\nRRULE:FREQ=DAILY",
        scheduledAt: "2026-07-01T01:00:00Z",
      }),
      job("paused-weekly", "paused", {
        kind: "rrule",
        rrule: "DTSTART;TZID=Asia/Shanghai:20260701T093000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR",
        scheduledAt: "2020-01-01T00:00:00Z",
      }),
      job("once-rrule", "active", {
        kind: "rrule",
        rrule: "DTSTART;TZID=Asia/Shanghai:20260701T090000\nRRULE:FREQ=DAILY;COUNT=1",
        scheduledAt: "2026-07-01T01:00:00Z",
      }),
    ]);

    expect(screen.queryByText("ended-job")).not.toBeInTheDocument();

    const activeRow = screen.getByTestId("cron-job-active-daily");
    expect(within(activeRow).getByText("Active")).toBeInTheDocument();
    expect(within(activeRow).getByText("Repeating")).toBeInTheDocument();
    expect(within(activeRow).getByText("Daily at 09:00 (Asia/Shanghai)")).toBeInTheDocument();
    expect(activeRow.querySelector("time")).not.toBeNull();

    const pausedRow = screen.getByTestId("cron-job-paused-weekly");
    expect(within(pausedRow).getByText("Paused")).toBeInTheDocument();
    expect(within(pausedRow).getByText("Repeating")).toBeInTheDocument();
    expect(within(pausedRow).getByText("Weekly on Mon, Wed, Fri at 09:30 (Asia/Shanghai)")).toBeInTheDocument();
    expect(within(pausedRow).getByText("Paused (resumes when reactivated)")).toBeInTheDocument();
    expect(pausedRow.querySelector("time")).toBeNull();
    expect(pausedRow.textContent).not.toContain("2020");

    const onceRow = screen.getByTestId("cron-job-once-rrule");
    expect(within(onceRow).getByText("Active")).toBeInTheDocument();
    expect(within(onceRow).getByText("Once")).toBeInTheDocument();
    expect(within(onceRow).queryByText("Repeating")).not.toBeInTheDocument();

    const details = activeRow.querySelector("details")!;
    expect(details).not.toHaveAttribute("open");
    fireEvent.click(within(activeRow).getByText("View details"));
    expect(details).toHaveAttribute("open");
    expect(within(activeRow).getByText(/DTSTART;TZID=Asia\/Shanghai:20260701T090000/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancel plan active-daily" }));
    await waitFor(() => expect(deleteAgentCronJob).toHaveBeenCalledWith("a", "active-daily"));
  });

  it("shows the empty state when only ended history remains", () => {
    show([job("expired", "ended")]);
    expect(screen.getByText("No scheduled tasks pending")).toBeInTheDocument();
  });

  it("formats recurring native and legacy schedule kinds without exposing JSON", () => {
    const format = (s: Record<string, unknown>) =>
      formatSchedule({ scheduledAt: "2026-11-01T10:00:00Z", ...s }, "en", i18n.t.bind(i18n)).rule;
    expect(format({ kind: "every", everySeconds: 3600 })).toBe("Every 1 hour");
    expect(format({ kind: "daily", time: "18:00:00.000", timeZone: "Asia/Shanghai" })).toBe("Daily at 18:00 (Asia/Shanghai)");
    expect(format({ kind: "weekly", weekdays: [1, 7], time: "18:00:00.000", timeZone: "UTC" })).toBe("Weekly on Mon, Sun at 18:00 (UTC)");
    expect(format({ kind: "cron", expression: "0 18 * * *", timeZone: "UTC" })).toBe("Custom recurrence");
  });
});
