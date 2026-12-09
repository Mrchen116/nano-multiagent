import type { TFunction } from "i18next";

export type ScheduleLifecycleStatus = "active" | "paused" | "ended";

export interface FormattedSchedule {
  rule: string;
  next: string;
  recurring: boolean;
  rawRule: string | null;
}

const WEEKDAY_CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;
const WEEKDAY_ZH: Record<string, string> = {
  MO: "周一",
  TU: "周二",
  WE: "周三",
  TH: "周四",
  FR: "周五",
  SA: "周六",
  SU: "周日",
};
const WEEKDAY_EN: Record<string, string> = {
  MO: "Mon",
  TU: "Tue",
  WE: "Wed",
  TH: "Thu",
  FR: "Fri",
  SA: "Sat",
  SU: "Sun",
};
const MONTH_EN = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WORKDAYS = new Set(["MO", "TU", "WE", "TH", "FR"]);

/** Determine whether a saved schedule should appear in settings lists. */
export function isVisibleScheduleStatus(status: unknown): status is "active" | "paused" {
  return status === "active" || status === "paused";
}

/** Determine whether a saved schedule should show its next scheduled timestamp. */
export function showsNextRun(status: unknown): boolean {
  return status === "active";
}

function isZh(language: string): boolean {
  return language.toLowerCase().startsWith("zh");
}

function formatTimeToken(hh: string, mm: string, ss: string): string {
  return ss === "00" ? `${hh}:${mm}` : `${hh}:${mm}:${ss}`;
}

function formatTimeWithZone(time: string | null, timeZone: string | null, zh: boolean): string {
  if (!time) return "";
  if (timeZone) return zh ? `${time}（${timeZone}）` : `${time} (${timeZone})`;
  return time;
}

function appendTime(base: string, time: string | null, timeZone: string | null, zh: boolean): string {
  const formatted = formatTimeWithZone(time, timeZone, zh);
  if (!formatted) return base;
  return zh ? `${base} ${formatted}` : `${base} at ${formatted}`;
}

function parsePositiveInt(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function formatUntilDate(value: string | undefined): string | null {
  if (!value) return null;
  const match = value.match(/^(\d{4})(\d{2})(\d{2})/);
  if (!match) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function parseRRuleString(raw: string): {
  time: string | null;
  timeZone: string | null;
  params: Record<string, string>;
} | null {
  let time: string | null = null;
  let timeZone: string | null = null;
  let ruleBody: string | null = null;

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.toUpperCase().startsWith("DTSTART")) {
      const tzMatch = line.match(/^DTSTART;TZID=([^:]+):(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/i);
      if (tzMatch) {
        timeZone = tzMatch[1];
        time = formatTimeToken(tzMatch[5], tzMatch[6], tzMatch[7]);
        continue;
      }
      const utcMatch = line.match(/^DTSTART:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i);
      if (utcMatch) {
        timeZone = "UTC";
        time = formatTimeToken(utcMatch[4], utcMatch[5], utcMatch[6]);
        continue;
      }
      const localMatch = line.match(/^DTSTART:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/i);
      if (localMatch) {
        time = formatTimeToken(localMatch[4], localMatch[5], localMatch[6]);
      }
      continue;
    }
    if (line.toUpperCase().startsWith("RRULE:")) {
      ruleBody = line.slice(6).trim();
    } else if (line.toUpperCase().startsWith("FREQ=")) {
      ruleBody = line;
    }
  }

  if (!ruleBody) return null;
  const params: Record<string, string> = {};
  for (const part of ruleBody.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) return null;
    params[trimmed.slice(0, eq).toUpperCase()] = trimmed.slice(eq + 1).trim();
  }
  return { time, timeZone, params };
}

function parseBoundedInt(value: string | undefined, min: number, max: number): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function resolveRRuleTime(
  dtstartTime: string | null,
  params: Record<string, string>,
): { ok: true; time: string | null } | { ok: false } {
  const hasExplicit = params.BYHOUR !== undefined || params.BYMINUTE !== undefined || params.BYSECOND !== undefined;
  if (!hasExplicit) return { ok: true, time: dtstartTime };

  const baseParts = dtstartTime ? dtstartTime.split(":") : [];
  let hour: number | null = baseParts[0] !== undefined ? parseBoundedInt(baseParts[0], 0, 23) : null;
  let minute: number | null = baseParts[1] !== undefined ? parseBoundedInt(baseParts[1], 0, 59) : null;
  let second: number | null = baseParts[2] !== undefined ? parseBoundedInt(baseParts[2], 0, 59) : 0;

  if (params.BYHOUR !== undefined) {
    hour = parseBoundedInt(params.BYHOUR, 0, 23);
    if (hour === null) return { ok: false };
    if (params.BYMINUTE === undefined && minute === null) minute = 0;
  }
  if (params.BYMINUTE !== undefined) {
    minute = parseBoundedInt(params.BYMINUTE, 0, 59);
    if (minute === null) return { ok: false };
  }
  if (params.BYSECOND !== undefined) {
    second = parseBoundedInt(params.BYSECOND, 0, 59);
    if (second === null) return { ok: false };
  }
  if (hour === null || minute === null || second === null) return { ok: false };
  return { ok: true, time: formatTimeToken(pad2(hour), pad2(minute), pad2(second)) };
}

function formatRRule(raw: string, language: string): { rule: string; recurring: boolean } {
  const zh = isZh(language);
  const parsed = parseRRuleString(raw);
  if (!parsed) {
    return { rule: zh ? "自定义周期" : "Custom recurrence", recurring: true };
  }
  const { time: dtstartTime, timeZone, params } = parsed;
  const freq = params.FREQ?.toUpperCase();
  const count = params.COUNT !== undefined ? parsePositiveInt(params.COUNT) : null;
  if (count === 1) {
    return { rule: zh ? "单次" : "Once", recurring: false };
  }

  const interval = params.INTERVAL !== undefined ? parsePositiveInt(params.INTERVAL) : 1;
  if (!freq || interval === null) {
    return { rule: zh ? "自定义周期" : "Custom recurrence", recurring: true };
  }

  const unsupportedKeys = Object.keys(params).filter(
    k => ![
      "FREQ", "INTERVAL", "COUNT", "UNTIL", "WKST",
      "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS",
      "BYHOUR", "BYMINUTE", "BYSECOND",
    ].includes(k),
  );
  if (unsupportedKeys.length > 0) {
    return { rule: zh ? "自定义周期" : "Custom recurrence", recurring: true };
  }

  const hasExplicitTime = params.BYHOUR !== undefined || params.BYMINUTE !== undefined || params.BYSECOND !== undefined;
  const resolvedTime = resolveRRuleTime(dtstartTime, params);
  if (!resolvedTime.ok) {
    return { rule: zh ? "自定义周期" : "Custom recurrence", recurring: true };
  }
  const time = resolvedTime.time;

  const byDay = params.BYDAY ? params.BYDAY.split(",").map(s => s.trim().toUpperCase()).filter(Boolean) : [];
  const byMonthDay = params.BYMONTHDAY ? params.BYMONTHDAY.split(",").map(s => s.trim()).filter(Boolean) : [];
  const byMonth = params.BYMONTH ? params.BYMONTH.split(",").map(s => s.trim()).filter(Boolean) : [];
  const bySetPos = params.BYSETPOS ? params.BYSETPOS.split(",").map(s => s.trim()).filter(Boolean) : [];

  let base: string | null = null;

  if (freq === "DAILY" && byDay.length === 0 && byMonthDay.length === 0 && byMonth.length === 0 && bySetPos.length === 0) {
    const label = interval === 1
      ? (zh ? "每天" : "Daily")
      : (zh ? `每 ${interval} 天` : `Every ${interval} days`);
    base = appendTime(label, time, timeZone, zh);
  } else if (freq === "WEEKLY" && byMonthDay.length === 0 && byMonth.length === 0 && bySetPos.length === 0) {
    if (byDay.length === 0) {
      const label = interval === 1
        ? (zh ? "每周" : "Weekly")
        : (zh ? `每 ${interval} 周` : `Every ${interval} weeks`);
      base = appendTime(label, time, timeZone, zh);
    } else if (byDay.every(code => code in WEEKDAY_EN)) {
      const days = byDay.map(code => (zh ? WEEKDAY_ZH[code] : WEEKDAY_EN[code])).join(zh ? "、" : ", ");
      const label = interval === 1
        ? (zh ? `每周${days}` : `Weekly on ${days}`)
        : (zh ? `每 ${interval} 周${days}` : `Every ${interval} weeks on ${days}`);
      base = appendTime(label, time, timeZone, zh);
    }
  } else if (freq === "MONTHLY" && byMonth.length === 0) {
    if (
      byMonthDay.length === 0
      && byDay.length === 5
      && byDay.every(code => WORKDAYS.has(code))
      && new Set(byDay).size === 5
      && bySetPos.length === 1
      && (bySetPos[0] === "-1" || bySetPos[0] === "1")
    ) {
      const isLast = bySetPos[0] === "-1";
      const label = interval === 1
        ? (zh ? (isLast ? "每月最后一个工作日" : "每月第一个工作日") : (isLast ? "Last weekday of every month" : "First weekday of every month"))
        : (zh ? `每 ${interval} 个月${isLast ? "最后一个工作日" : "第一个工作日"}` : `${isLast ? "Last" : "First"} weekday every ${interval} months`);
      base = appendTime(label, time, timeZone, zh);
    } else if (byDay.length === 0 && bySetPos.length === 0) {
      if (byMonthDay.length === 0) {
        const label = interval === 1
          ? (zh ? "每月" : "Monthly")
          : (zh ? `每 ${interval} 个月` : `Every ${interval} months`);
        base = appendTime(label, time, timeZone, zh);
      } else if (byMonthDay.length === 1 && /^-?\d+$/.test(byMonthDay[0])) {
        const day = Number.parseInt(byMonthDay[0], 10);
        if (day === -1) {
          const label = interval === 1
            ? (zh ? "每月最后一天" : "Monthly on the last day")
            : (zh ? `每 ${interval} 个月最后一天` : `Every ${interval} months on the last day`);
          base = appendTime(label, time, timeZone, zh);
        } else if (day >= 1 && day <= 31) {
          const label = interval === 1
            ? (zh ? `每月 ${day} 日` : `Monthly on day ${day}`)
            : (zh ? `每 ${interval} 个月 ${day} 日` : `Every ${interval} months on day ${day}`);
          base = appendTime(label, time, timeZone, zh);
        }
      }
    }
  } else if (freq === "YEARLY" && byDay.length === 0 && bySetPos.length === 0) {
    if (byMonth.length === 0 && byMonthDay.length === 0) {
      const label = interval === 1
        ? (zh ? "每年" : "Yearly")
        : (zh ? `每 ${interval} 年` : `Every ${interval} years`);
      base = appendTime(label, time, timeZone, zh);
    } else if (byMonth.length === 1 && byMonthDay.length === 1) {
      const month = parsePositiveInt(byMonth[0]);
      const day = parsePositiveInt(byMonthDay[0]);
      if (month && month >= 1 && month <= 12 && day && day >= 1 && day <= 31) {
        const label = interval === 1
          ? (zh ? `每年 ${month} 月 ${day} 日` : `Yearly on ${MONTH_EN[month]} ${day}`)
          : (zh ? `每 ${interval} 年 ${month} 月 ${day} 日` : `Every ${interval} years on ${MONTH_EN[month]} ${day}`);
        base = appendTime(label, time, timeZone, zh);
      }
    }
  } else if (freq === "HOURLY" && !hasExplicitTime && byDay.length === 0 && byMonthDay.length === 0 && byMonth.length === 0 && bySetPos.length === 0) {
    base = interval === 1 ? (zh ? "每小时" : "Hourly") : (zh ? `每 ${interval} 小时` : `Every ${interval} hours`);
  } else if (freq === "MINUTELY" && !hasExplicitTime && byDay.length === 0 && byMonthDay.length === 0 && byMonth.length === 0 && bySetPos.length === 0) {
    base = interval === 1 ? (zh ? "每分钟" : "Every minute") : (zh ? `每 ${interval} 分钟` : `Every ${interval} minutes`);
  }

  if (!base) {
    return { rule: zh ? "自定义周期" : "Custom recurrence", recurring: true };
  }

  let result = base;
  if (count !== null && count > 1) {
    result += zh ? `，共 ${count} 次` : `, ${count} times`;
  } else if (params.UNTIL) {
    const untilDate = formatUntilDate(params.UNTIL);
    if (untilDate) {
      result += zh ? `，至 ${untilDate}` : `, until ${untilDate}`;
    }
  }
  return { rule: result, recurring: true };
}

function formatLegacyEvery(seconds: number, zh: boolean): string {
  const [divisor, unitZh, unitEnSingular, unitEnPlural] = seconds % 86400 === 0
    ? [86400, "天", "day", "days"]
    : seconds % 3600 === 0
      ? [3600, "小时", "hour", "hours"]
      : seconds % 60 === 0
        ? [60, "分钟", "minute", "minutes"]
        : [1, "秒", "second", "seconds"];
  const amount = seconds / divisor;
  if (zh) return `每 ${amount} ${unitZh}`;
  return `Every ${amount} ${amount === 1 ? unitEnSingular : unitEnPlural}`;
}

/** Describe a saved plan; active overdue entries still need delivery. */
export function formatSchedule(schedule: Record<string, unknown>, language: string, t?: TFunction): FormattedSchedule {
  const zh = isZh(language);
  const key = "agents.form.cron.";
  let rule = zh ? "单次" : "Once";
  let recurring = false;
  let rawRule: string | null = null;

  if (schedule.kind === "rrule") {
    const raw = typeof schedule.rrule === "string" ? schedule.rrule : "";
    rawRule = raw || null;
    const formatted = formatRRule(raw, language);
    rule = formatted.rule;
    recurring = formatted.recurring;
  } else if (schedule.kind === "every") {
    recurring = true;
    rule = formatLegacyEvery(Number(schedule.everySeconds), zh);
  } else if (schedule.kind === "daily") {
    recurring = true;
    const time = String(schedule.time ?? "").replace(/:00\.000$/, "").replace(/\.000$/, "");
    const zone = typeof schedule.timeZone === "string" && schedule.timeZone ? schedule.timeZone : null;
    rule = appendTime(zh ? "每天" : "Daily", time || null, zone, zh);
  } else if (schedule.kind === "weekly") {
    recurring = true;
    const time = String(schedule.time ?? "").replace(/:00\.000$/, "").replace(/\.000$/, "");
    const zone = typeof schedule.timeZone === "string" && schedule.timeZone ? schedule.timeZone : null;
    const weekdays = Array.isArray(schedule.weekdays) ? schedule.weekdays : [];
    const days = weekdays
      .map(day => WEEKDAY_CODES[Number(day) - 1])
      .filter((code): code is typeof WEEKDAY_CODES[number] => Boolean(code))
      .map(code => (zh ? WEEKDAY_ZH[code] : WEEKDAY_EN[code]))
      .join(zh ? "、" : ", ");
    const label = days ? (zh ? `每周${days}` : `Weekly on ${days}`) : (zh ? "每周" : "Weekly");
    rule = appendTime(label, time || null, zone, zh);
  } else if (schedule.kind === "cron") {
    recurring = true;
    rule = zh ? "自定义周期" : "Custom recurrence";
    if (typeof schedule.expression === "string") {
      rawRule = typeof schedule.timeZone === "string" && schedule.timeZone
        ? `${schedule.expression} · ${schedule.timeZone}`
        : schedule.expression;
    }
  } else if (schedule.kind !== "at" && schedule.kind !== "after") {
    recurring = false;
  }

  const date = new Date(String(schedule.scheduledAt));
  const unknown = t ? t(`${key}unknownTime`) : (zh ? "时间未知" : "Unknown time");
  const next = Number.isNaN(date.getTime()) ? unknown : new Intl.DateTimeFormat(language, {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short",
  }).format(date);
  return { rule, next, recurring, rawRule };
}
