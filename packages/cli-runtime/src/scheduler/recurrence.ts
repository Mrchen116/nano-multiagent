/**
 * Pure TypeScript, zero-DSH recurrence and IANA timezone/DST calculation engine for
 * `HostScheduler`, supporting all 7 Nano `ScheduleRecord` kinds (`after`, `at`, `every`,
 * `daily`, `weekly`, `cron`, `rrule`).
 */

export const MAX_SCHEDULE_TITLE_LENGTH = 120;
export const MAX_RRULE_COUNT = 1000;
export const MAX_PERIOD_CANDIDATES = 10080;
export const MAX_BYSETPOS_VALUES = 31;

export type ScheduleErrorCode =
  | 'invalid_prompt'
  | 'invalid_selector'
  | 'invalid_rule'
  | 'invalid_time_zone'
  | 'not_future'
  | 'time_out_of_range'
  | 'frequency_too_high'
  | 'subagent_session'
  | 'internal_error';

export class HostScheduleInputError extends Error {
  constructor(readonly code: ScheduleErrorCode, message: string) {
    super(message);
    this.name = 'HostScheduleInputError';
  }
}

export type HostScheduleRecord =
  | { id: string; kind: 'after'; title: string; prompt: string; afterSeconds: number; scheduledAt: string }
  | { id: string; kind: 'at'; title: string; prompt: string; scheduledAt: string }
  | { id: string; kind: 'every'; title: string; prompt: string; everySeconds: number; scheduledAt: string }
  | { id: string; kind: 'daily'; title: string; prompt: string; time: string; timeZone: string; scheduledAt: string }
  | { id: string; kind: 'weekly'; title: string; prompt: string; time: string; timeZone: string; weekdays: number[]; scheduledAt: string }
  | { id: string; kind: 'cron'; title: string; prompt: string; expression: string; timeZone: string; scheduledAt: string }
  | { id: string; kind: 'rrule'; title: string; prompt: string; rrule: string; scheduledAt: string };

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const WEEKDAY_MAP: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let fmt = FORMATTER_CACHE.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    FORMATTER_CACHE.set(timeZone, fmt);
  }
  return fmt;
}

/** Validate and normalize an IANA time zone name; throws `invalid_time_zone` on invalid names. */
export function validateTimeZone(tz: string): string {
  if (!tz || typeof tz !== 'string') {
    throw new HostScheduleInputError('invalid_time_zone', 'Time zone must be a non-empty IANA identifier.');
  }
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    throw new HostScheduleInputError('invalid_time_zone', `Unknown IANA time zone: ${tz}`);
  }
}

/** True when `ms` formats to a valid four-digit UTC year (1000..9999). */
export function isFourDigitYearInstant(ms: number): boolean {
  if (!Number.isFinite(ms)) return false;
  const year = new Date(ms).getUTCFullYear();
  return year >= 1000 && year <= 9999;
}

/** Decompose a UTC epoch timestamp into wall-clock components in `timeZone`. */
export function toLocalParts(ms: number, timeZone: string): LocalParts {
  const parts = formatterFor(timeZone).formatToParts(new Date(ms));
  const num = (t: string) => Number(parts.find(p => p.type === t)?.value ?? '0');
  const h = num('hour');
  return {
    year: num('year'),
    month: num('month'),
    day: num('day'),
    hour: h === 24 ? 0 : h,
    minute: num('minute'),
    second: num('second'),
  };
}

/**
 * Resolve a wall-clock local date/time in `timeZone` to a UTC instant in ms.
 *
 * Follows RFC 5545 / DSH DST semantics:
 * - Nonexistent local times (spring-forward gap) return `undefined` (skipped).
 * - Repeated local times (fall-back overlap) return the EARLIER UTC instant.
 */
export function localPartsToUtcMs(p: LocalParts, timeZone: string): number | undefined {
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') {
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  }
  const approxUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  // Probe offsets around the local instant (-14h..+14h covered via 3 surrounding probe points).
  const candidateOffsets = new Set<number>();
  for (const probeDelta of [-3 * 3600_000, 0, 3 * 3600_000]) {
    const probeMs = approxUtc + probeDelta;
    const lp = toLocalParts(probeMs, timeZone);
    const asUtc = Date.UTC(lp.year, lp.month - 1, lp.day, lp.hour, lp.minute, lp.second);
    candidateOffsets.add(asUtc - probeMs);
  }
  const matches: number[] = [];
  for (const offsetMs of candidateOffsets) {
    const candidate = approxUtc - offsetMs;
    const check = toLocalParts(candidate, timeZone);
    if (
      check.year === p.year &&
      check.month === p.month &&
      check.day === p.day &&
      check.hour === p.hour &&
      check.minute === p.minute &&
      check.second === p.second
    ) {
      matches.push(candidate);
    }
  }
  if (matches.length === 0) return undefined;
  matches.sort((a, b) => a - b);
  return matches[0];
}

/** Format a UTC ISO instant in `timeZone` with explicit numeric offset (or `Z` for UTC). */
export function formatInstantInTimeZone(isoOrMs: string | number, timeZone?: string): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return String(isoOrMs);
  if (!timeZone || timeZone === 'UTC' || timeZone === 'Etc/UTC') {
    return new Date(ms).toISOString();
  }
  const p = toLocalParts(ms, timeZone);
  const utcEquiv = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const offsetMin = Math.round((utcEquiv - Math.floor(ms / 1000) * 1000) / 60_000);
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** Format a schedule record's `scheduledAt` instant in the record's declared time zone. */
export function formatScheduleLocalTime(record: HostScheduleRecord, scheduledAtIso: string): string {
  if (record.kind === 'daily' || record.kind === 'weekly' || record.kind === 'cron') {
    return formatInstantInTimeZone(scheduledAtIso, record.timeZone);
  }
  if (record.kind === 'rrule') {
    const match = /^DTSTART;TZID=([^:\r\n]+):/m.exec(record.rrule);
    if (match?.[1]) {
      try {
        return formatInstantInTimeZone(scheduledAtIso, match[1]);
      } catch {
        // Fallback to UTC ISO.
      }
    }
  }
  return formatInstantInTimeZone(scheduledAtIso, 'UTC');
}

/** Validate and normalize a schedule title. */
export function normalizeScheduleTitle(title: unknown): string {
  if (typeof title !== 'string' || title.trim().length === 0) {
    throw new HostScheduleInputError('invalid_prompt', 'title must be non-empty after trimming.');
  }
  const trimmed = title.trim();
  if (trimmed.length > MAX_SCHEDULE_TITLE_LENGTH) {
    throw new HostScheduleInputError('invalid_prompt', `title must be at most ${MAX_SCHEDULE_TITLE_LENGTH} characters.`);
  }
  return trimmed;
}

/** True when the schedule kind is recurring (repeats after delivery). */
export function isRecurringKind(record: HostScheduleRecord): boolean {
  return record.kind === 'every' || record.kind === 'daily' || record.kind === 'weekly' || record.kind === 'cron' || record.kind === 'rrule';
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function dayOfWeek(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function addDays(year: number, month: number, day: number, delta: number): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + delta));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function parseHHMM(time: string): { hour: number; minute: number; second: number } {
  const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(time.trim());
  if (!m) throw new HostScheduleInputError('invalid_rule', `Invalid time "${time}", expected HH:MM.`);
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = m[3] ? Number(m[3]) : 0;
  if (hour > 23 || minute > 59 || second > 59) {
    throw new HostScheduleInputError('invalid_rule', `Time out of range: "${time}".`);
  }
  return { hour, minute, second };
}

// ---------------------------------------------------------------------------
// 5-field Cron expression evaluator (minute hour dom month dow)
// ---------------------------------------------------------------------------

function parseCronField(field: string, min: number, max: number, map7To0 = false): Set<number> {
  const out = new Set<number>();
  for (const rawPart of field.split(',')) {
    const part = rawPart.trim();
    if (!part) throw new HostScheduleInputError('invalid_rule', `Empty cron field part in "${field}".`);
    const [rangeStr, stepStr] = part.split('/');
    const step = stepStr !== undefined ? Number(stepStr) : 1;
    if (!Number.isInteger(step) || step < 1) {
      throw new HostScheduleInputError('invalid_rule', `Invalid cron step in "${field}".`);
    }
    let start: number;
    let end: number;
    if (rangeStr === '*') {
      start = min;
      end = max;
    } else if (rangeStr!.includes('-')) {
      const [a, b] = rangeStr!.split('-').map(Number);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a! < min || b! > max || a! > b!) {
        throw new HostScheduleInputError('invalid_rule', `Invalid cron range in "${field}".`);
      }
      start = a!;
      end = b!;
    } else {
      const val = Number(rangeStr);
      if (!Number.isInteger(val) || val < min || val > max) {
        throw new HostScheduleInputError('invalid_rule', `Invalid cron value "${rangeStr}" in "${field}".`);
      }
      start = val;
      end = stepStr !== undefined ? max : val;
    }
    for (let v = start; v <= end; v += step) {
      out.add(map7To0 && v === 7 ? 0 : v);
    }
  }
  if (out.size === 0) throw new HostScheduleInputError('invalid_rule', `Cron field "${field}" matched no values.`);
  return out;
}

function nextCronOccurrence(expression: string, timeZone: string, afterMs: number): number | undefined {
  const tz = validateTimeZone(timeZone);
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new HostScheduleInputError('invalid_rule', `Cron expression must have 5 fields, got "${expression}".`);
  }
  const minutes = parseCronField(fields[0]!, 0, 59);
  const hours = parseCronField(fields[1]!, 0, 23);
  const domAny = fields[2] === '*';
  const doms = parseCronField(fields[2]!, 1, 31);
  const months = parseCronField(fields[3]!, 1, 12);
  const dowAny = fields[4] === '*';
  const dows = parseCronField(fields[4]!, 0, 7, true);

  const sortedHours = [...hours].sort((a, b) => a - b);
  const sortedMinutes = [...minutes].sort((a, b) => a - b);

  // Start checking from the local day of `afterMs`, scanning up to 5 years (~1830 days).
  const startLocal = toLocalParts(afterMs, tz);
  let cur = { year: startLocal.year, month: startLocal.month, day: startLocal.day };
  for (let dayOffset = 0; dayOffset <= 1830; dayOffset++) {
    if (months.has(cur.month)) {
      const dow = dayOfWeek(cur.year, cur.month, cur.day);
      const dayMatch =
        domAny && dowAny
          ? true
          : domAny
            ? dows.has(dow)
            : dowAny
              ? doms.has(cur.day)
              : doms.has(cur.day) || dows.has(dow);
      if (dayMatch) {
        for (const hour of sortedHours) {
          for (const minute of sortedMinutes) {
            const utc = localPartsToUtcMs(
              { year: cur.year, month: cur.month, day: cur.day, hour, minute, second: 0 },
              tz,
            );
            if (utc !== undefined && utc > afterMs) return utc;
          }
        }
      }
    }
    cur = addDays(cur.year, cur.month, cur.day, 1);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// RFC 5545 DTSTART + RRULE subset parser & iterator
// ---------------------------------------------------------------------------

export interface ParsedRRule {
  expression: string;
  timeZone: string;
  dtstart: LocalParts;
  dtstartMs: number;
  freq: 'MINUTELY' | 'HOURLY' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count?: number;
  untilMs?: number;
  byMonth?: number[];
  byMonthDay?: number[];
  byYearDay?: number[];
  byWeekNo?: number[];
  byDay?: Array<{ ord?: number; dow: number }>;
  byHour?: number[];
  byMinute?: number[];
  bySecond?: number;
  bySetPos?: number[];
  wkst: number;
}

function parseIntList(raw: string, min: number, max: number, allowZero = true): number[] {
  const vals = raw.split(',').map(v => {
    if (!/^-?\d+$/.test(v)) throw new HostScheduleInputError('invalid_rule', `Invalid integer "${v}" in RRULE.`);
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n < min || n > max || (!allowZero && n === 0)) {
      throw new HostScheduleInputError('invalid_rule', `Integer ${n} out of range [${min}, ${max}].`);
    }
    return n;
  });
  return [...new Set(vals)].sort((a, b) => a - b);
}

/** Parse and validate Nano's supported RFC 5545 DTSTART + RRULE subset. */
export function parseRRule(raw: string): ParsedRRule {
  if (typeof raw !== 'string') {
    throw new HostScheduleInputError('invalid_rule', 'rrule must be a string.');
  }
  const lines = raw.trim().replace(/\r\n/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length !== 2) {
    throw new HostScheduleInputError('invalid_rule', 'rrule must contain one DTSTART line, a newline, and one RRULE line.');
  }
  const dtLine = lines[0]!;
  const rrLine = lines[1]!;

  let timeZone = 'UTC';
  let dtStamp: string;
  const utcMatch = /^DTSTART:(\d{8}T\d{6})Z$/.exec(dtLine);
  const tzMatch = /^DTSTART;TZID=([^:]+):(\d{8}T\d{6})$/.exec(dtLine);
  if (utcMatch) {
    timeZone = 'UTC';
    dtStamp = utcMatch[1]!;
  } else if (tzMatch) {
    timeZone = validateTimeZone(tzMatch[1]!);
    dtStamp = tzMatch[2]!;
  } else {
    throw new HostScheduleInputError('invalid_rule', 'DTSTART must end in Z for UTC or specify TZID=<IANA zone>.');
  }

  const dtstart: LocalParts = {
    year: Number(dtStamp.slice(0, 4)),
    month: Number(dtStamp.slice(4, 6)),
    day: Number(dtStamp.slice(6, 8)),
    hour: Number(dtStamp.slice(9, 11)),
    minute: Number(dtStamp.slice(11, 13)),
    second: Number(dtStamp.slice(13, 15)),
  };
  if (
    dtstart.month < 1 || dtstart.month > 12 ||
    dtstart.day < 1 || dtstart.day > daysInMonth(dtstart.year, dtstart.month) ||
    dtstart.hour > 23 || dtstart.minute > 59 || dtstart.second > 59
  ) {
    throw new HostScheduleInputError('invalid_rule', 'DTSTART does not name a valid calendar date/time.');
  }
  const dtstartMs = localPartsToUtcMs(dtstart, timeZone);
  if (dtstartMs === undefined || !isFourDigitYearInstant(dtstartMs)) {
    throw new HostScheduleInputError('invalid_rule', 'DTSTART must name an existing local time in its zone.');
  }

  if (!rrLine.startsWith('RRULE:')) {
    throw new HostScheduleInputError('invalid_rule', 'Second line must start with RRULE:.');
  }
  const parts = new Map<string, string>();
  for (const token of rrLine.slice(6).split(';')) {
    if (!token) continue;
    const eq = token.indexOf('=');
    if (eq <= 0) throw new HostScheduleInputError('invalid_rule', `Malformed RRULE part "${token}".`);
    const k = token.slice(0, eq).toUpperCase();
    const v = token.slice(eq + 1);
    if (parts.has(k)) throw new HostScheduleInputError('invalid_rule', `Duplicate RRULE key "${k}".`);
    parts.set(k, v);
  }

  const freqRaw = parts.get('FREQ');
  if (freqRaw === 'SECONDLY') {
    throw new HostScheduleInputError('frequency_too_high', 'SECONDLY frequency is not supported.');
  }
  if (!freqRaw || !['MINUTELY', 'HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freqRaw)) {
    throw new HostScheduleInputError('invalid_rule', `Unsupported or missing FREQ "${freqRaw ?? ''}".`);
  }
  const freq = freqRaw as ParsedRRule['freq'];

  let interval = 1;
  if (parts.has('INTERVAL')) {
    const iv = Number(parts.get('INTERVAL'));
    if (!Number.isSafeInteger(iv) || iv < 1 || iv > 10000) {
      throw new HostScheduleInputError('invalid_rule', 'INTERVAL must be a positive integer.');
    }
    interval = iv;
  }

  if (parts.has('COUNT') && parts.has('UNTIL')) {
    throw new HostScheduleInputError('invalid_rule', 'RRULE cannot combine COUNT and UNTIL.');
  }
  let count: number | undefined;
  if (parts.has('COUNT')) {
    const c = Number(parts.get('COUNT'));
    if (!Number.isSafeInteger(c) || c < 1 || c > MAX_RRULE_COUNT) {
      throw new HostScheduleInputError('invalid_rule', `COUNT must be between 1 and ${MAX_RRULE_COUNT}.`);
    }
    count = c;
  }
  let untilMs: number | undefined;
  if (parts.has('UNTIL')) {
    const u = parts.get('UNTIL')!;
    const um = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(u);
    if (!um) throw new HostScheduleInputError('invalid_rule', 'UNTIL must be a UTC instant ending in Z (YYYYMMDDTHHMMSSZ).');
    untilMs = Date.UTC(Number(um[1]), Number(um[2]) - 1, Number(um[3]), Number(um[4]), Number(um[5]), Number(um[6]));
  }

  let byMonth: number[] | undefined;
  let byMonthDay: number[] | undefined;
  let byYearDay: number[] | undefined;
  let byWeekNo: number[] | undefined;
  let byDay: Array<{ ord?: number; dow: number }> | undefined;
  let byHour: number[] | undefined;
  let byMinute: number[] | undefined;
  let bySecond: number | undefined;
  let bySetPos: number[] | undefined;
  let wkst = 1; // MO

  for (const [k, v] of parts) {
    if (['FREQ', 'INTERVAL', 'COUNT', 'UNTIL'].includes(k)) continue;
    if (k === 'WKST') {
      const wd = WEEKDAY_MAP[v.toUpperCase()];
      if (wd === undefined) throw new HostScheduleInputError('invalid_rule', `Invalid WKST "${v}".`);
      wkst = wd;
      continue;
    }
    if (freq === 'MINUTELY' || freq === 'HOURLY') {
      throw new HostScheduleInputError('invalid_rule', `${freq} accepts no BY parts.`);
    }
    if (k === 'BYMONTH') byMonth = parseIntList(v, 1, 12);
    else if (k === 'BYMONTHDAY') {
      if (freq !== 'MONTHLY' && freq !== 'YEARLY') {
        throw new HostScheduleInputError('invalid_rule', 'BYMONTHDAY requires MONTHLY or YEARLY.');
      }
      byMonthDay = parseIntList(v, -31, 31, false);
    } else if (k === 'BYYEARDAY') {
      if (freq !== 'YEARLY') throw new HostScheduleInputError('invalid_rule', 'BYYEARDAY requires YEARLY.');
      byYearDay = parseIntList(v, -366, 366, false);
    } else if (k === 'BYWEEKNO') {
      if (freq !== 'YEARLY') throw new HostScheduleInputError('invalid_rule', 'BYWEEKNO requires YEARLY.');
      byWeekNo = parseIntList(v, -53, 53, false);
    } else if (k === 'BYDAY') {
      byDay = v.split(',').map(item => {
        const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(item.trim());
        if (!m) throw new HostScheduleInputError('invalid_rule', `Invalid BYDAY item "${item}".`);
        const ord = m[1] !== undefined ? Number(m[1]) : undefined;
        if (ord !== undefined) {
          if (ord === 0 || ord < -53 || ord > 53) {
            throw new HostScheduleInputError('invalid_rule', `BYDAY ordinal ${ord} out of range.`);
          }
          if (freq !== 'MONTHLY' && freq !== 'YEARLY') {
            throw new HostScheduleInputError('invalid_rule', 'Ordinal BYDAY requires MONTHLY or YEARLY.');
          }
        }
        return { ...(ord !== undefined ? { ord } : {}), dow: WEEKDAY_MAP[m[2]!.toUpperCase()]! };
      });
    } else if (k === 'BYHOUR') byHour = parseIntList(v, 0, 23);
    else if (k === 'BYMINUTE') byMinute = parseIntList(v, 0, 59);
    else if (k === 'BYSECOND') {
      const secs = parseIntList(v, 0, 59);
      if (secs.length !== 1) throw new HostScheduleInputError('invalid_rule', 'BYSECOND accepts at most one value.');
      bySecond = secs[0];
    } else if (k === 'BYSETPOS') {
      bySetPos = parseIntList(v, -366, 366, false);
      if (bySetPos.length > MAX_BYSETPOS_VALUES) {
        throw new HostScheduleInputError('invalid_rule', `BYSETPOS accepts at most ${MAX_BYSETPOS_VALUES} values.`);
      }
    } else {
      throw new HostScheduleInputError('invalid_rule', `Unsupported RRULE part "${k}".`);
    }
  }

  if (byWeekNo && byDay?.some(d => d.ord !== undefined)) {
    throw new HostScheduleInputError('invalid_rule', 'Ordinal BYDAY cannot combine with BYWEEKNO.');
  }

  const normalizedExpr = `${dtLine}\n${rrLine}`;
  return {
    expression: normalizedExpr,
    timeZone,
    dtstart,
    dtstartMs,
    freq,
    interval,
    count,
    untilMs,
    byMonth,
    byMonthDay,
    byYearDay,
    byWeekNo,
    byDay,
    byHour,
    byMinute,
    bySecond,
    bySetPos,
    wkst,
  };
}

function expandTimes(rule: ParsedRRule): Array<{ hour: number; minute: number; second: number }> {
  const hours = rule.byHour ?? [rule.dtstart.hour];
  const minutes = rule.byMinute ?? [rule.dtstart.minute];
  const second = rule.bySecond ?? rule.dtstart.second;
  const times: Array<{ hour: number; minute: number; second: number }> = [];
  for (const hour of hours) {
    for (const minute of minutes) {
      times.push({ hour, minute, second });
    }
  }
  return times;
}

function applyBySetPos(dates: number[], bySetPos?: number[]): number[] {
  if (!bySetPos || bySetPos.length === 0) return dates;
  const out: number[] = [];
  const seen = new Set<number>();
  for (const pos of bySetPos) {
    const idx = pos > 0 ? pos - 1 : dates.length + pos;
    if (idx >= 0 && idx < dates.length) {
      const val = dates[idx]!;
      if (!seen.has(val)) {
        seen.add(val);
        out.push(val);
      }
    }
  }
  return out.sort((a, b) => a - b);
}

function candidateInstantsForDays(
  rule: ParsedRRule,
  days: Array<{ year: number; month: number; day: number }>,
  times: Array<{ hour: number; minute: number; second: number }>,
): number[] {
  if (days.length * times.length > MAX_PERIOD_CANDIDATES) {
    throw new HostScheduleInputError('frequency_too_high', 'Period candidate count exceeds 10080.');
  }
  const raw: number[] = [];
  for (const d of days) {
    for (const t of times) {
      const ms = localPartsToUtcMs(
        { year: d.year, month: d.month, day: d.day, hour: t.hour, minute: t.minute, second: t.second },
        rule.timeZone,
      );
      if (ms !== undefined) raw.push(ms);
    }
  }
  raw.sort((a, b) => a - b);
  return applyBySetPos(raw, rule.bySetPos);
}

function daysOfMonthMatching(rule: ParsedRRule, year: number, month: number): Array<{ year: number; month: number; day: number }> {
  const total = daysInMonth(year, month);
  let days: number[] = [];
  if (rule.byMonthDay) {
    const s = new Set<number>();
    for (const md of rule.byMonthDay) {
      const resolved = md > 0 ? md : total + 1 + md;
      if (resolved >= 1 && resolved <= total) s.add(resolved);
    }
    days = [...s].sort((a, b) => a - b);
    if (rule.byDay) {
      const allowedDows = new Set(rule.byDay.map(d => d.dow));
      days = days.filter(day => allowedDows.has(dayOfWeek(year, month, day)));
    }
  } else if (rule.byDay) {
    const s = new Set<number>();
    for (const spec of rule.byDay) {
      const matching: number[] = [];
      for (let d = 1; d <= total; d++) {
        if (dayOfWeek(year, month, d) === spec.dow) matching.push(d);
      }
      if (spec.ord === undefined) {
        for (const d of matching) s.add(d);
      } else {
        const idx = spec.ord > 0 ? spec.ord - 1 : matching.length + spec.ord;
        if (idx >= 0 && idx < matching.length) s.add(matching[idx]!);
      }
    }
    days = [...s].sort((a, b) => a - b);
  } else if (rule.dtstart.day <= total) {
    days = [rule.dtstart.day];
  }
  return days.map(day => ({ year, month, day }));
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInCalendarYear(year: number): number {
  return isLeapYear(year) ? 366 : 365;
}

/**
 * Compute the 0-based day offset from Jan 1 of `year` where RFC 5545 Week 1 begins
 * (the first `wkst`-aligned week containing at least 4 days in `year`, in `[-3, 3]`).
 */
function week1StartOffset(year: number, wkst: number): number {
  const jan1Dow = dayOfWeek(year, 1, 1);
  const offset = (jan1Dow - wkst + 7) % 7;
  return offset <= 3 ? -offset : 7 - offset;
}

/**
 * Test whether 0-based `dayIndex` (`0` = Jan 1) of calendar `year` falls in any of the
 * positive (`1..53`) or negative (`-53..-1`) RFC 5545 week numbers in `byWeekNoSet`.
 */
function dayMatchesByWeekNo(
  year: number,
  dayIndex: number,
  wkst: number,
  byWeekNoSet: ReadonlySet<number>,
): boolean {
  const yearDays = daysInCalendarYear(year);
  const w1Curr = week1StartOffset(year, wkst);
  const w1Next = yearDays + week1StartOffset(year + 1, wkst);

  let weekNo: number;
  let totalWeeks: number;
  if (dayIndex < w1Curr) {
    const prevYearDays = daysInCalendarYear(year - 1);
    const w1Prev = week1StartOffset(year - 1, wkst);
    const w1CurrFromPrev = prevYearDays + w1Curr;
    totalWeeks = (w1CurrFromPrev - w1Prev) / 7;
    weekNo = Math.floor((prevYearDays + dayIndex - w1Prev) / 7) + 1;
  } else if (dayIndex >= w1Next) {
    const w1NextRel = week1StartOffset(year + 1, wkst);
    const w1Next2Rel = daysInCalendarYear(year + 1) + week1StartOffset(year + 2, wkst);
    totalWeeks = (w1Next2Rel - w1NextRel) / 7;
    weekNo = Math.floor((dayIndex - w1Next) / 7) + 1;
  } else {
    totalWeeks = (w1Next - w1Curr) / 7;
    weekNo = Math.floor((dayIndex - w1Curr) / 7) + 1;
  }

  const negWeekNo = weekNo - totalWeeks - 1;
  return byWeekNoSet.has(weekNo) || byWeekNoSet.has(negWeekNo);
}

function daysOfYearMatching(rule: ParsedRRule, year: number): Array<{ year: number; month: number; day: number }> {
  const totalDays = daysInCalendarYear(year);
  const months = rule.byMonth ?? (rule.byYearDay || rule.byWeekNo ? undefined : [rule.dtstart.month]);
  const weekNoSet = rule.byWeekNo ? new Set(rule.byWeekNo) : undefined;

  if (rule.byYearDay) {
    const out: Array<{ year: number; month: number; day: number }> = [];
    const seen = new Set<number>();
    for (const yd of rule.byYearDay) {
      const idx = yd > 0 ? yd : totalDays + 1 + yd;
      if (idx < 1 || idx > totalDays || seen.has(idx)) continue;
      const dayIndex = idx - 1;
      if (weekNoSet && !dayMatchesByWeekNo(year, dayIndex, rule.wkst, weekNoSet)) continue;
      const d = addDays(year, 1, 1, dayIndex);
      if (months && !months.includes(d.month)) continue;
      if (rule.byMonthDay) {
        const mTotal = daysInMonth(d.year, d.month);
        const matchesMd = rule.byMonthDay.some(md => (md > 0 ? md : mTotal + 1 + md) === d.day);
        if (!matchesMd) continue;
      }
      if (rule.byDay && !rule.byDay.some(bd => bd.dow === dayOfWeek(d.year, d.month, d.day))) continue;
      seen.add(idx);
      out.push(d);
    }
    return out.sort((a, b) => a.month - b.month || a.day - b.day);
  }

  if (weekNoSet) {
    const allowedDows = rule.byDay ? new Set(rule.byDay.map(d => d.dow)) : undefined;
    const out: Array<{ year: number; month: number; day: number }> = [];
    for (let dayIndex = 0; dayIndex < totalDays; dayIndex++) {
      if (!dayMatchesByWeekNo(year, dayIndex, rule.wkst, weekNoSet)) continue;
      const d = addDays(year, 1, 1, dayIndex);
      if (months && !months.includes(d.month)) continue;
      if (rule.byMonthDay) {
        const mTotal = daysInMonth(d.year, d.month);
        const matchesMd = rule.byMonthDay.some(md => (md > 0 ? md : mTotal + 1 + md) === d.day);
        if (!matchesMd) continue;
      }
      if (allowedDows && !allowedDows.has(dayOfWeek(d.year, d.month, d.day))) continue;
      out.push(d);
    }
    return out;
  }

  if (rule.byMonth || rule.byMonthDay || !rule.byDay) {
    const targetMonths = months ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const out: Array<{ year: number; month: number; day: number }> = [];
    for (const m of targetMonths) {
      out.push(...daysOfMonthMatching(rule, year, m));
    }
    return out;
  }

  // YEARLY with BYDAY (no BYMONTH): ordinals count within the full year.
  const allDays: Array<{ year: number; month: number; day: number }> = [];
  for (let i = 0; i < totalDays; i++) allDays.push(addDays(year, 1, 1, i));
  const selected = new Set<number>();
  for (const spec of rule.byDay) {
    const matching = allDays
      .map((d, idx) => ({ d, idx }))
      .filter(({ d }) => dayOfWeek(d.year, d.month, d.day) === spec.dow);
    if (spec.ord === undefined) {
      for (const m of matching) selected.add(m.idx);
    } else {
      const i = spec.ord > 0 ? spec.ord - 1 : matching.length + spec.ord;
      if (i >= 0 && i < matching.length) selected.add(matching[i]!.idx);
    }
  }
  return [...selected].sort((a, b) => a - b).map(i => allDays[i]!);
}

/**
 * Compute the first RRULE occurrence strictly greater than `afterMs`, or `undefined`
 * if the rule has ended (COUNT / UNTIL exhausted).
 */
export function nextRRuleOccurrence(rule: ParsedRRule, afterMs: number): number | undefined {
  if (rule.untilMs !== undefined && afterMs >= rule.untilMs) return undefined;

  if (rule.freq === 'MINUTELY' || rule.freq === 'HOURLY') {
    const stepMs = (rule.freq === 'MINUTELY' ? 60_000 : 3_600_000) * rule.interval;
    let index = 0;
    if (afterMs >= rule.dtstartMs) {
      index = Math.floor((afterMs - rule.dtstartMs) / stepMs) + 1;
    }
    if (rule.count !== undefined && index >= rule.count) return undefined;
    const candidate = rule.dtstartMs + index * stepMs;
    if (rule.untilMs !== undefined && candidate > rule.untilMs) return undefined;
    if (!isFourDigitYearInstant(candidate)) return undefined;
    return candidate;
  }

  const times = expandTimes(rule);
  let emitted = 0;

  if (rule.freq === 'DAILY') {
    let day = { year: rule.dtstart.year, month: rule.dtstart.month, day: rule.dtstart.day };
    // Fast-forward when no COUNT cap requires counting prior occurrences.
    if (rule.count === undefined && !rule.byMonth && !rule.byDay && afterMs > rule.dtstartMs + 2 * 86_400_000) {
      const approxDays = Math.floor((afterMs - rule.dtstartMs) / (86_400_000 * rule.interval)) - 1;
      if (approxDays > 0) day = addDays(day.year, day.month, day.day, approxDays * rule.interval);
    }
    for (let iter = 0; iter < 50_000; iter++) {
      if (rule.byMonth && !rule.byMonth.includes(day.month)) {
        day = addDays(day.year, day.month, day.day, rule.interval);
        continue;
      }
      if (rule.byDay && !rule.byDay.some(bd => bd.dow === dayOfWeek(day.year, day.month, day.day))) {
        day = addDays(day.year, day.month, day.day, rule.interval);
        continue;
      }
      const instants = candidateInstantsForDays(rule, [day], times);
      for (const inst of instants) {
        if (inst < rule.dtstartMs) continue;
        if (rule.untilMs !== undefined && inst > rule.untilMs) return undefined;
        emitted++;
        if (rule.count !== undefined && emitted > rule.count) return undefined;
        if (inst > afterMs) return isFourDigitYearInstant(inst) ? inst : undefined;
        if (rule.count !== undefined && emitted >= rule.count) return undefined;
      }
      day = addDays(day.year, day.month, day.day, rule.interval);
    }
    return undefined;
  }

  if (rule.freq === 'WEEKLY') {
    const startDow = dayOfWeek(rule.dtstart.year, rule.dtstart.month, rule.dtstart.day);
    const offsetFromWkst = (startDow - rule.wkst + 7) % 7;
    let weekStart = addDays(rule.dtstart.year, rule.dtstart.month, rule.dtstart.day, -offsetFromWkst);
    const targetDows = rule.byDay ? new Set(rule.byDay.map(d => d.dow)) : new Set([startDow]);

    if (rule.count === undefined && afterMs > rule.dtstartMs + 14 * 86_400_000) {
      const approxWeeks = Math.floor((afterMs - rule.dtstartMs) / (7 * 86_400_000 * rule.interval)) - 1;
      if (approxWeeks > 0) weekStart = addDays(weekStart.year, weekStart.month, weekStart.day, approxWeeks * 7 * rule.interval);
    }
    for (let iter = 0; iter < 10_000; iter++) {
      const days: Array<{ year: number; month: number; day: number }> = [];
      for (let i = 0; i < 7; i++) {
        const d = addDays(weekStart.year, weekStart.month, weekStart.day, i);
        if (rule.byMonth && !rule.byMonth.includes(d.month)) continue;
        if (targetDows.has(dayOfWeek(d.year, d.month, d.day))) days.push(d);
      }
      const instants = candidateInstantsForDays(rule, days, times);
      for (const inst of instants) {
        if (inst < rule.dtstartMs) continue;
        if (rule.untilMs !== undefined && inst > rule.untilMs) return undefined;
        emitted++;
        if (rule.count !== undefined && emitted > rule.count) return undefined;
        if (inst > afterMs) return isFourDigitYearInstant(inst) ? inst : undefined;
        if (rule.count !== undefined && emitted >= rule.count) return undefined;
      }
      weekStart = addDays(weekStart.year, weekStart.month, weekStart.day, 7 * rule.interval);
    }
    return undefined;
  }

  if (rule.freq === 'MONTHLY') {
    let year = rule.dtstart.year;
    let month = rule.dtstart.month;
    for (let iter = 0; iter < 5_000; iter++) {
      if (!rule.byMonth || rule.byMonth.includes(month)) {
        const days = daysOfMonthMatching(rule, year, month);
        const instants = candidateInstantsForDays(rule, days, times);
        for (const inst of instants) {
          if (inst < rule.dtstartMs) continue;
          if (rule.untilMs !== undefined && inst > rule.untilMs) return undefined;
          emitted++;
          if (rule.count !== undefined && emitted > rule.count) return undefined;
          if (inst > afterMs) return isFourDigitYearInstant(inst) ? inst : undefined;
          if (rule.count !== undefined && emitted >= rule.count) return undefined;
        }
      }
      const totalMonths = (year * 12 + (month - 1)) + rule.interval;
      year = Math.floor(totalMonths / 12);
      month = (totalMonths % 12) + 1;
      if (year > 9999) return undefined;
    }
    return undefined;
  }

  // YEARLY
  let year = rule.dtstart.year;
  for (let iter = 0; iter < 500; iter++) {
    const days = daysOfYearMatching(rule, year);
    const instants = candidateInstantsForDays(rule, days, times);
    for (const inst of instants) {
      if (inst < rule.dtstartMs) continue;
      if (rule.untilMs !== undefined && inst > rule.untilMs) return undefined;
      emitted++;
      if (rule.count !== undefined && emitted > rule.count) return undefined;
      if (inst > afterMs) return isFourDigitYearInstant(inst) ? inst : undefined;
      if (rule.count !== undefined && emitted >= rule.count) return undefined;
    }
    year += rule.interval;
    if (year > 9999) return undefined;
  }
  return undefined;
}

/**
 * Compute the next occurrence strictly after `afterMs` for any of the 7 `HostScheduleRecord` kinds.
 *
 * Args:
 *   record: Persisted schedule record.
 *   afterMs: Reference UTC epoch timestamp in milliseconds.
 * Returns:
 *   ISO UTC string for the next occurrence, or `undefined` when ended/one-shot past.
 */
export function nextOccurrenceForRecord(record: HostScheduleRecord, afterMs: number): string | undefined {
  switch (record.kind) {
    case 'after':
    case 'at': {
      const scheduled = Date.parse(record.scheduledAt);
      return Number.isFinite(scheduled) && scheduled > afterMs ? new Date(scheduled).toISOString() : undefined;
    }
    case 'every': {
      const stepMs = Math.max(1, record.everySeconds) * 1000;
      const base = Date.parse(record.scheduledAt);
      if (!Number.isFinite(base)) return undefined;
      if (base > afterMs) return new Date(base).toISOString();
      const steps = Math.floor((afterMs - base) / stepMs) + 1;
      return new Date(base + steps * stepMs).toISOString();
    }
    case 'daily': {
      const tz = validateTimeZone(record.timeZone);
      const t = parseHHMM(record.time);
      const lp = toLocalParts(afterMs, tz);
      let day = { year: lp.year, month: lp.month, day: lp.day };
      for (let i = 0; i < 400; i++) {
        const ms = localPartsToUtcMs({ ...day, ...t }, tz);
        if (ms !== undefined && ms > afterMs) return new Date(ms).toISOString();
        day = addDays(day.year, day.month, day.day, 1);
      }
      return undefined;
    }
    case 'weekly': {
      const tz = validateTimeZone(record.timeZone);
      const t = parseHHMM(record.time);
      const allowed = new Set(record.weekdays.map(w => ((w % 7) + 7) % 7));
      if (allowed.size === 0) return undefined;
      const lp = toLocalParts(afterMs, tz);
      let day = { year: lp.year, month: lp.month, day: lp.day };
      for (let i = 0; i < 400; i++) {
        if (allowed.has(dayOfWeek(day.year, day.month, day.day))) {
          const ms = localPartsToUtcMs({ ...day, ...t }, tz);
          if (ms !== undefined && ms > afterMs) return new Date(ms).toISOString();
        }
        day = addDays(day.year, day.month, day.day, 1);
      }
      return undefined;
    }
    case 'cron': {
      const ms = nextCronOccurrence(record.expression, record.timeZone, afterMs);
      return ms !== undefined ? new Date(ms).toISOString() : undefined;
    }
    case 'rrule': {
      const parsed = parseRRule(record.rrule);
      const ms = nextRRuleOccurrence(parsed, afterMs);
      return ms !== undefined ? new Date(ms).toISOString() : undefined;
    }
  }
}

/**
 * Resolve missed occurrences when advancing from `record.scheduledAt` to `nowMs`.
 * Coalesces multiple missed occurrences into only the LATEST missed instant (matching DSH semantics),
 * using closed-form arithmetic for `every` and exact monotonic binary search for calendar/RRULE kinds
 * so arbitrarily long offline sleeps never stall at a fixed iteration cap.
 */
export function resolveDueOccurrence(
  record: HostScheduleRecord,
  nowMs: number,
): { dueScheduledAt: string; nextScheduledAt?: string } | undefined {
  const currentMs = Date.parse(record.scheduledAt);
  if (!Number.isFinite(currentMs) || currentMs > nowMs) return undefined;

  if (!isRecurringKind(record)) {
    return { dueScheduledAt: record.scheduledAt, nextScheduledAt: undefined };
  }

  if (record.kind === 'every') {
    const stepMs = Math.max(1, record.everySeconds) * 1000;
    const steps = Math.floor((nowMs - currentMs) / stepMs);
    const dueMs = currentMs + steps * stepMs;
    const nextMs = dueMs + stepMs;
    return {
      dueScheduledAt: new Date(dueMs).toISOString(),
      nextScheduledAt: isFourDigitYearInstant(nextMs) ? new Date(nextMs).toISOString() : undefined,
    };
  }

  // Fast path: 0 or 1 missed occurrence covers the common case with a single probe.
  const firstNextIso = nextOccurrenceForRecord(record, currentMs);
  if (!firstNextIso) {
    return { dueScheduledAt: record.scheduledAt, nextScheduledAt: undefined };
  }
  const firstNextMs = Date.parse(firstNextIso);
  if (!Number.isFinite(firstNextMs) || firstNextMs > nowMs) {
    return { dueScheduledAt: record.scheduledAt, nextScheduledAt: firstNextIso };
  }

  // Invariant: `bestMs` is a valid occurrence in [currentMs, nowMs], `lo === bestMs <= hi <= nowMs`,
  // and no occurrence exists in `(hi, nowMs]`. Monotonicity of `nextOccurrenceForRecord` guarantees
  // exact convergence in O(log(nowMs - currentMs)) probes.
  let bestMs = firstNextMs;
  let lo = firstNextMs;
  let hi = nowMs;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    const candIso = nextOccurrenceForRecord(record, mid);
    const candMs = candIso ? Date.parse(candIso) : Number.NaN;
    if (Number.isFinite(candMs) && candMs <= nowMs) {
      bestMs = candMs;
      lo = candMs;
    } else {
      hi = mid;
    }
  }
  return {
    dueScheduledAt: new Date(bestMs).toISOString(),
    nextScheduledAt: nextOccurrenceForRecord(record, bestMs),
  };
}
