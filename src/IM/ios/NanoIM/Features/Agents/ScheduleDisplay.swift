import Foundation

struct FormattedSchedule: Equatable, Sendable {
    let rule: String
    let next: String
    let recurring: Bool
    let rawRule: String?
}

enum ScheduleDisplay {
    private static let weekdayCodes = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]
    private static let weekdayZh: [String: String] = [
        "MO": "周一", "TU": "周二", "WE": "周三", "TH": "周四", "FR": "周五", "SA": "周六", "SU": "周日",
    ]
    private static let weekdayEn: [String: String] = [
        "MO": "Mon", "TU": "Tue", "WE": "Wed", "TH": "Thu", "FR": "Fri", "SA": "Sat", "SU": "Sun",
    ]
    private static let monthEn = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    private static let workdays: Set<String> = ["MO", "TU", "WE", "TH", "FR"]
    private static let supportedRRuleKeys: Set<String> = [
        "FREQ", "INTERVAL", "COUNT", "UNTIL", "WKST", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS",
        "BYHOUR", "BYMINUTE", "BYSECOND",
    ]

    static func isVisible(status: String) -> Bool {
        status == "active" || status == "paused"
    }

    static func showsNextRun(status: String) -> Bool {
        status == "active"
    }

    static func isZh(_ language: String) -> Bool {
        language.lowercased().hasPrefix("zh")
    }

    static func format(
        schedule: [String: JSONValue],
        language: String = L("zh-CN", "en-US"),
        locale: Locale? = nil
    ) -> FormattedSchedule {
        let zh = isZh(language)
        let kind = schedule["kind"]?.stringValue ?? ""
        var rule = zh ? "单次" : "Once"
        var recurring = false
        var rawRule: String? = nil

        switch kind {
        case "rrule":
            let raw = schedule["rrule"]?.stringValue ?? ""
            rawRule = raw.isEmpty ? nil : raw
            let formatted = formatRRule(raw, zh: zh)
            rule = formatted.rule
            recurring = formatted.recurring
        case "every":
            recurring = true
            let seconds = schedule["everySeconds"]?.intValue ?? 0
            rule = formatLegacyEvery(seconds: seconds, zh: zh)
        case "daily":
            recurring = true
            let rawTime = schedule["time"]?.stringValue ?? ""
            let time = stripFractionalSeconds(rawTime)
            let zone = schedule["timeZone"]?.stringValue.flatMap { $0.isEmpty ? nil : $0 }
            rule = appendTime(base: zh ? "每天" : "Daily", time: time.isEmpty ? nil : time, timeZone: zone, zh: zh)
        case "weekly":
            recurring = true
            let rawTime = schedule["time"]?.stringValue ?? ""
            let time = stripFractionalSeconds(rawTime)
            let zone = schedule["timeZone"]?.stringValue.flatMap { $0.isEmpty ? nil : $0 }
            let rawDays = schedule["weekdays"]?.arrayValue ?? []
            let days = rawDays.compactMap { entry -> String? in
                guard let number = entry.intValue else { return nil }
                let idx = number - 1
                guard idx >= 0 && idx < weekdayCodes.count else { return nil }
                let code = weekdayCodes[idx]
                return zh ? weekdayZh[code] : weekdayEn[code]
            }.joined(separator: zh ? "、" : ", ")
            let base = days.isEmpty ? (zh ? "每周" : "Weekly") : (zh ? "每周\(days)" : "Weekly on \(days)")
            rule = appendTime(base: base, time: time.isEmpty ? nil : time, timeZone: zone, zh: zh)
        case "cron":
            recurring = true
            rule = zh ? "自定义周期" : "Custom recurrence"
            if let expression = schedule["expression"]?.stringValue, !expression.isEmpty {
                if let zone = schedule["timeZone"]?.stringValue, !zone.isEmpty {
                    rawRule = "\(expression) · \(zone)"
                } else {
                    rawRule = expression
                }
            }
        default:
            recurring = false
        }

        let next = formatNextTimestamp(schedule["scheduledAt"]?.stringValue, zh: zh, locale: locale ?? Locale(identifier: language))
        return FormattedSchedule(rule: rule, next: next, recurring: recurring, rawRule: rawRule)
    }

    static func rowSubtitle(
        schedule: [String: JSONValue],
        status: String,
        language: String = L("zh-CN", "en-US"),
        locale: Locale? = nil
    ) -> String {
        let formatted = format(schedule: schedule, language: language, locale: locale)
        guard showsNextRun(status: status) else {
            return formatted.rule
        }
        let zh = isZh(language)
        if formatted.recurring {
            return "\(formatted.rule) · \(zh ? "下次 " : "Next ")\(formatted.next)"
        }
        return "\(formatted.rule) · \(formatted.next)"
    }

    private static func stripFractionalSeconds(_ raw: String) -> String {
        if raw.hasSuffix(":00.000") {
            return String(raw.dropLast(7))
        }
        if raw.hasSuffix(".000") {
            return String(raw.dropLast(4))
        }
        return raw
    }

    private static func formatTimeToken(_ hh: String, _ mm: String, _ ss: String) -> String {
        ss == "00" ? "\(hh):\(mm)" : "\(hh):\(mm):\(ss)"
    }

    private static func formatTimeWithZone(time: String?, timeZone: String?, zh: Bool) -> String {
        guard let time, !time.isEmpty else { return "" }
        if let timeZone, !timeZone.isEmpty {
            return zh ? "\(time)（\(timeZone)）" : "\(time) (\(timeZone))"
        }
        return time
    }

    private static func appendTime(base: String, time: String?, timeZone: String?, zh: Bool) -> String {
        let formatted = formatTimeWithZone(time: time, timeZone: timeZone, zh: zh)
        guard !formatted.isEmpty else { return base }
        return zh ? "\(base) \(formatted)" : "\(base) at \(formatted)"
    }

    private static func parsePositiveInt(_ value: String?) -> Int? {
        guard let value, !value.isEmpty, value.allSatisfy(\.isASCII), value.allSatisfy(\.isNumber),
              let parsed = Int(value), parsed > 0 else { return nil }
        return parsed
    }

    private static func formatUntilDate(_ value: String?) -> String? {
        guard let value, value.count >= 8 else { return nil }
        let prefix = String(value.prefix(8))
        guard prefix.allSatisfy(\.isNumber) else { return nil }
        let y = prefix.prefix(4)
        let m = prefix.dropFirst(4).prefix(2)
        let d = prefix.dropFirst(6).prefix(2)
        return "\(y)-\(m)-\(d)"
    }

    private static func parseRRuleString(_ raw: String) -> (time: String?, timeZone: String?, params: [String: String])? {
        var time: String? = nil
        var timeZone: String? = nil
        var ruleBody: String? = nil

        for rawLine in raw.components(separatedBy: .newlines) {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty { continue }
            let upper = line.uppercased()
            if upper.hasPrefix("DTSTART") {
                if let match = matchRegex(#"^DTSTART;TZID=([^:]+):(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$"#, in: line) {
                    timeZone = match[1]
                    time = formatTimeToken(match[5], match[6], match[7])
                } else if let match = matchRegex(#"^DTSTART:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$"#, in: line) {
                    timeZone = "UTC"
                    time = formatTimeToken(match[4], match[5], match[6])
                } else if let match = matchRegex(#"^DTSTART:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$"#, in: line) {
                    time = formatTimeToken(match[4], match[5], match[6])
                }
                continue
            }
            if upper.hasPrefix("RRULE:") {
                ruleBody = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
            } else if upper.hasPrefix("FREQ=") {
                ruleBody = line
            }
        }

        guard let body = ruleBody, !body.isEmpty else { return nil }
        var params: [String: String] = [:]
        for part in body.split(separator: ";") {
            let trimmed = part.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty { continue }
            guard let eq = trimmed.firstIndex(of: "="), eq > trimmed.startIndex else { return nil }
            let key = String(trimmed[..<eq]).uppercased()
            let value = String(trimmed[trimmed.index(after: eq)...]).trimmingCharacters(in: .whitespaces)
            params[key] = value
        }
        return (time, timeZone, params)
    }

    private static func matchRegex(_ pattern: String, in input: String) -> [String]? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
        let range = NSRange(input.startIndex..<input.endIndex, in: input)
        guard let match = regex.firstMatch(in: input, options: [], range: range) else { return nil }
        var groups: [String] = []
        for idx in 0..<match.numberOfRanges {
            guard let groupRange = Range(match.range(at: idx), in: input) else { return nil }
            groups.append(String(input[groupRange]))
        }
        return groups
    }

    private static func parseBoundedInt(_ value: String?, min: Int, max: Int) -> Int? {
        guard let value, !value.isEmpty, value.allSatisfy(\.isASCII), value.allSatisfy(\.isNumber),
              let parsed = Int(value), parsed >= min && parsed <= max else { return nil }
        return parsed
    }

    private static func pad2(_ value: Int) -> String {
        value < 10 ? "0\(value)" : "\(value)"
    }

    private static func resolveRRuleTime(dtstartTime: String?, params: [String: String]) -> (ok: Bool, time: String?) {
        let hasExplicit = params["BYHOUR"] != nil || params["BYMINUTE"] != nil || params["BYSECOND"] != nil
        if !hasExplicit { return (true, dtstartTime) }

        let baseParts = dtstartTime?.split(separator: ":").map(String.init) ?? []
        var hour = baseParts.count > 0 ? parseBoundedInt(baseParts[0], min: 0, max: 23) : nil
        var minute = baseParts.count > 1 ? parseBoundedInt(baseParts[1], min: 0, max: 59) : nil
        var second = baseParts.count > 2 ? parseBoundedInt(baseParts[2], min: 0, max: 59) : 0

        if let rawHour = params["BYHOUR"] {
            guard let parsedHour = parseBoundedInt(rawHour, min: 0, max: 23) else { return (false, nil) }
            hour = parsedHour
            if params["BYMINUTE"] == nil && minute == nil { minute = 0 }
        }
        if let rawMinute = params["BYMINUTE"] {
            guard let parsedMinute = parseBoundedInt(rawMinute, min: 0, max: 59) else { return (false, nil) }
            minute = parsedMinute
        }
        if let rawSecond = params["BYSECOND"] {
            guard let parsedSecond = parseBoundedInt(rawSecond, min: 0, max: 59) else { return (false, nil) }
            second = parsedSecond
        }
        guard let h = hour, let m = minute, let s = second else { return (false, nil) }
        return (true, formatTimeToken(pad2(h), pad2(m), pad2(s)))
    }

    private static func formatRRule(_ raw: String, zh: Bool) -> (rule: String, recurring: Bool) {
        let fallback = zh ? "自定义周期" : "Custom recurrence"
        guard let parsed = parseRRuleString(raw) else { return (fallback, true) }
        let params = parsed.params
        let count = params["COUNT"].flatMap { parsePositiveInt($0) }
        if count == 1 {
            return (zh ? "单次" : "Once", false)
        }
        guard let freq = params["FREQ"]?.uppercased() else { return (fallback, true) }
        let interval: Int
        if let rawInterval = params["INTERVAL"] {
            guard let parsedInterval = parsePositiveInt(rawInterval) else { return (fallback, true) }
            interval = parsedInterval
        } else {
            interval = 1
        }
        if params.keys.contains(where: { !supportedRRuleKeys.contains($0) }) {
            return (fallback, true)
        }

        let hasExplicitTime = params["BYHOUR"] != nil || params["BYMINUTE"] != nil || params["BYSECOND"] != nil
        let resolvedTime = resolveRRuleTime(dtstartTime: parsed.time, params: params)
        guard resolvedTime.ok else { return (fallback, true) }
        let displayTime = resolvedTime.time

        let byDay = (params["BYDAY"] ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).uppercased() }.filter { !$0.isEmpty }
        let byMonthDay = (params["BYMONTHDAY"] ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let byMonth = (params["BYMONTH"] ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let bySetPos = (params["BYSETPOS"] ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }

        var base: String? = nil

        if freq == "DAILY" && byDay.isEmpty && byMonthDay.isEmpty && byMonth.isEmpty && bySetPos.isEmpty {
            let label = interval == 1 ? (zh ? "每天" : "Daily") : (zh ? "每 \(interval) 天" : "Every \(interval) days")
            base = appendTime(base: label, time: displayTime, timeZone: parsed.timeZone, zh: zh)
        } else if freq == "WEEKLY" && byMonthDay.isEmpty && byMonth.isEmpty && bySetPos.isEmpty {
            if byDay.isEmpty {
                let label = interval == 1 ? (zh ? "每周" : "Weekly") : (zh ? "每 \(interval) 周" : "Every \(interval) weeks")
                base = appendTime(base: label, time: displayTime, timeZone: parsed.timeZone, zh: zh)
            } else if byDay.allSatisfy({ weekdayEn[$0] != nil }) {
                let days = byDay.compactMap { zh ? weekdayZh[$0] : weekdayEn[$0] }.joined(separator: zh ? "、" : ", ")
                let label = interval == 1
                    ? (zh ? "每周\(days)" : "Weekly on \(days)")
                    : (zh ? "每 \(interval) 周\(days)" : "Every \(interval) weeks on \(days)")
                base = appendTime(base: label, time: displayTime, timeZone: parsed.timeZone, zh: zh)
            }
        } else if freq == "MONTHLY" && byMonth.isEmpty {
            if byMonthDay.isEmpty && byDay.count == 5 && Set(byDay) == workdays && bySetPos.count == 1 && (bySetPos[0] == "-1" || bySetPos[0] == "1") {
                let isLast = bySetPos[0] == "-1"
                let label = interval == 1
                    ? (zh ? (isLast ? "每月最后一个工作日" : "每月第一个工作日") : (isLast ? "Last weekday of every month" : "First weekday of every month"))
                    : (zh ? "每 \(interval) 个月\(isLast ? "最后一个工作日" : "第一个工作日")" : "\(isLast ? "Last" : "First") weekday every \(interval) months")
                base = appendTime(base: label, time: displayTime, timeZone: parsed.timeZone, zh: zh)
            } else if byDay.isEmpty && bySetPos.isEmpty {
                if byMonthDay.isEmpty {
                    let label = interval == 1 ? (zh ? "每月" : "Monthly") : (zh ? "每 \(interval) 个月" : "Every \(interval) months")
                    base = appendTime(base: label, time: displayTime, timeZone: parsed.timeZone, zh: zh)
                } else if byMonthDay.count == 1, let day = Int(byMonthDay[0]) {
                    if day == -1 {
                        let label = interval == 1 ? (zh ? "每月最后一天" : "Monthly on the last day") : (zh ? "每 \(interval) 个月最后一天" : "Every \(interval) months on the last day")
                        base = appendTime(base: label, time: displayTime, timeZone: parsed.timeZone, zh: zh)
                    } else if day >= 1 && day <= 31 {
                        let label = interval == 1 ? (zh ? "每月 \(day) 日" : "Monthly on day \(day)") : (zh ? "每 \(interval) 个月 \(day) 日" : "Every \(interval) months on day \(day)")
                        base = appendTime(base: label, time: displayTime, timeZone: parsed.timeZone, zh: zh)
                    }
                }
            }
        } else if freq == "YEARLY" && byDay.isEmpty && bySetPos.isEmpty {
            if byMonth.isEmpty && byMonthDay.isEmpty {
                let label = interval == 1 ? (zh ? "每年" : "Yearly") : (zh ? "每 \(interval) 年" : "Every \(interval) years")
                base = appendTime(base: label, time: displayTime, timeZone: parsed.timeZone, zh: zh)
            } else if byMonth.count == 1 && byMonthDay.count == 1,
                      let month = parsePositiveInt(byMonth[0]), month >= 1 && month <= 12,
                      let day = parsePositiveInt(byMonthDay[0]), day >= 1 && day <= 31 {
                let label = interval == 1
                    ? (zh ? "每年 \(month) 月 \(day) 日" : "Yearly on \(monthEn[month]) \(day)")
                    : (zh ? "每 \(interval) 年 \(month) 月 \(day) 日" : "Every \(interval) years on \(monthEn[month]) \(day)")
                base = appendTime(base: label, time: displayTime, timeZone: parsed.timeZone, zh: zh)
            }
        } else if freq == "HOURLY" && !hasExplicitTime && byDay.isEmpty && byMonthDay.isEmpty && byMonth.isEmpty && bySetPos.isEmpty {
            base = interval == 1 ? (zh ? "每小时" : "Hourly") : (zh ? "每 \(interval) 小时" : "Every \(interval) hours")
        } else if freq == "MINUTELY" && !hasExplicitTime && byDay.isEmpty && byMonthDay.isEmpty && byMonth.isEmpty && bySetPos.isEmpty {
            base = interval == 1 ? (zh ? "每分钟" : "Every minute") : (zh ? "每 \(interval) 分钟" : "Every \(interval) minutes")
        }

        guard var result = base else { return (fallback, true) }
        if let count, count > 1 {
            result += zh ? "，共 \(count) 次" : ", \(count) times"
        } else if let untilDate = formatUntilDate(params["UNTIL"]) {
            result += zh ? "，至 \(untilDate)" : ", until \(untilDate)"
        }
        return (result, true)
    }

    private static func formatLegacyEvery(seconds: Int, zh: Bool) -> String {
        let divisor: Int
        let unitZh: String
        let unitEnSingular: String
        let unitEnPlural: String
        if seconds > 0 && seconds % 86400 == 0 {
            divisor = 86400; unitZh = "天"; unitEnSingular = "day"; unitEnPlural = "days"
        } else if seconds > 0 && seconds % 3600 == 0 {
            divisor = 3600; unitZh = "小时"; unitEnSingular = "hour"; unitEnPlural = "hours"
        } else if seconds > 0 && seconds % 60 == 0 {
            divisor = 60; unitZh = "分钟"; unitEnSingular = "minute"; unitEnPlural = "minutes"
        } else {
            divisor = 1; unitZh = "秒"; unitEnSingular = "second"; unitEnPlural = "seconds"
        }
        let amount = seconds / divisor
        if zh { return "每 \(amount) \(unitZh)" }
        return "Every \(amount) \(amount == 1 ? unitEnSingular : unitEnPlural)"
    }

    private static func formatNextTimestamp(_ iso: String?, zh: Bool, locale: Locale) -> String {
        let unknown = zh ? "时间未知" : "Unknown time"
        guard let iso, !iso.isEmpty else { return unknown }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let standard = ISO8601DateFormatter()
        standard.formatOptions = [.withInternetDateTime]
        guard let date = fractional.date(from: iso) ?? standard.date(from: iso) else { return unknown }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        return formatter.string(from: date)
    }
}
