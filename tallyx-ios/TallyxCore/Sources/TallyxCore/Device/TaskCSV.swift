import Foundation
import DevsyncCore

/// The CSV for other apps, the same file as the web's and the Mac's (src/lib/backup/spreadsheet.ts): one row per
/// task, a row of its own for a list or tag with no task, and readable again by the web and Mac Import.
public enum TaskCSV {
    public static let columns = [
        "Title", "List", "Due date", "Due time", "Priority", "Notes", "Tags", "Completed", "Completed on",
        "Important", "Archived", "Difficulty", "Duration (minutes)", "Reminder", "Repeat", "Created",
        "Parent", "ID", "Parent ID", "Repeat rule",
    ]

    /// A spreadsheet runs a cell that starts like a formula, so those get a leading apostrophe.
    private static let formula = try! NSRegularExpression(pattern: "^'*(?:\\s*[=+\\-@＝＋－＠]|[\\t\\r\\n])")

    private static func cell(_ value: String) -> String {
        var v = value
        if formula.firstMatch(in: v, range: NSRange(v.startIndex..., in: v)) != nil { v = "'" + v }
        let needsQuotes = v.unicodeScalars.contains { "\",\r\n\t;".unicodeScalars.contains($0) } || v.hasPrefix(" ") || v.hasSuffix(" ")
        return needsQuotes ? "\"" + v.replacingOccurrences(of: "\"", with: "\"\"") + "\"" : v
    }

    private static func join(_ names: [String], _ separator: String, _ character: String) -> String {
        names.map { $0.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: character, with: "\\" + character) }
            .joined(separator: separator)
    }

    private static func repeats(_ rule: JSON) -> String {
        let every = rule["interval"]?.safeInt ?? 1
        func plain(_ unit: String) -> String { every == 1 ? "Every \(unit)" : "Every \(every) \(unit)s" }
        switch rule["pattern"]?.stringValue {
        case "daily": return plain("day")
        case "weekly":
            let names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
            let days = (rule["weekDays"]?.arrayValue ?? []).compactMap(\.safeInt).filter(names.indices.contains).map { names[$0] }
            return days.isEmpty ? plain("week") : "\(plain("week")) on \(days.joined(separator: ", "))"
        case "monthly":
            if rule["monthDay"]?.stringValue == "last" { return "\(plain("month")) on the last day" }
            guard let day = rule["monthDay"]?.safeInt else { return plain("month") }
            let suffix = (11...13).contains(day % 100) ? "th" : [1: "st", 2: "nd", 3: "rd"][day % 10] ?? "th"
            return "\(plain("month")) on the \(day)\(suffix)"
        case "yearly": return plain("year")
        default: return "Repeats"
        }
    }

    public static func build(_ state: State, timeZone: TimeZone = .current) -> String {
        let reader = StateReader(state)
        func rows(_ coll: Key) -> [(id: String, row: RowJSON)] {
            (state.colls[coll] ?? [:]).keys.compactMap { key in TaskRegisters.row(coll: coll, id: key.value, reader: reader).map { (key.value, $0) } }
                .sorted { a, b in
                    let x = a.row["sortOrder"]?.numberValue ?? 0, y = b.row["sortOrder"]?.numberValue ?? 0
                    return x != y ? x < y : a.id < b.id
                }
        }
        let categories = rows(TallyxSchema.categories), tags = rows(TallyxSchema.tags), tasks = rows(TallyxSchema.tasks)
        let categoryById = Dictionary(uniqueKeysWithValues: categories.map { ($0.id, $0.row) })
        let tagNames = Dictionary(uniqueKeysWithValues: tags.map { ($0.id, $0.row["name"]?.stringValue ?? "") })
        let titles = Dictionary(uniqueKeysWithValues: tasks.map { ($0.id, $0.row["title"]?.stringValue ?? "") })

        func chain(_ id: String?) -> [String] {
            var out: [String] = []
            var seen: Set<String> = []
            var next = id
            while let c = next, let row = categoryById[c], seen.insert(c).inserted {
                out.insert(c, at: 0)
                next = row["parentId"]?.stringValue
            }
            return out
        }
        func listPath(_ ids: [String]) -> String { join(ids.map { categoryById[$0]?["name"]?.stringValue ?? "" }, " / ", "/") }

        let clock = DateFormatter()
        clock.locale = Locale(identifier: "en_US_POSIX")
        clock.calendar = Calendar(identifier: .gregorian)
        clock.timeZone = timeZone
        clock.dateFormat = "yyyy-MM-dd HH:mm"
        func when(_ v: JSON?) -> String { v?.stringValue.flatMap { ServerDate.parse($0) }.map { clock.string(from: $0) } ?? "" }

        var usedLists: Set<String> = [], usedTags: Set<String> = []
        var out: [[String: String]] = tasks.map { id, t in
            func text(_ k: Key) -> String { t[k]?.stringValue ?? "" }
            func yes(_ k: Key) -> String { t[k]?.boolValue == true ? "yes" : "no" }
            let tagIds = (t["tagIds"]?.arrayValue ?? []).compactMap(\.stringValue).filter { tagNames[$0] != nil }
            usedTags.formUnion(tagIds)
            let list = chain(t["categoryId"]?.stringValue)
            usedLists.formUnion(list)
            let rule = t["recurrence"].flatMap { $0.objectValue == nil ? nil : $0 }
            return [
                "Title": text("title"), "List": listPath(list), "Due date": String(text("dueDate").prefix(10)),
                "Due time": text("dueTime"), "Priority": text("priority") == "none" ? "" : text("priority"),
                "Notes": notesPlainText(t["notes"]) ?? "",
                "Tags": join(tagIds.map { tagNames[$0]! }, "; ", ";"),
                "Completed": yes("isCompleted"), "Completed on": t["isCompleted"]?.boolValue == true ? when(t["completedAt"]) : "",
                "Important": yes("isImportant"), "Archived": yes("isArchived"), "Difficulty": text("difficulty"),
                "Duration (minutes)": t["duration"]?.safeInt.flatMap { $0 == 0 ? nil : String($0) } ?? "",
                "Reminder": when(t["reminderAt"]), "Repeat": rule.map(repeats) ?? "", "Created": when(t["createdAt"]),
                "Parent": titles[text("parentTaskId")] ?? "", "ID": id, "Parent ID": text("parentTaskId"),
                "Repeat rule": rule.map(canonicalJson) ?? "",
            ]
        }
        for c in categories where !usedLists.contains(c.id) { out.append(["List": listPath(chain(c.id))]) }
        for t in tags where !usedTags.contains(t.id) { out.append(["Tags": join([tagNames[t.id]!], "; ", ";")]) }

        let lines = [columns.joined(separator: ",")] + out.map { row in columns.map { cell(row[$0] ?? "") }.joined(separator: ",") }
        // The byte-order mark is how Excel knows the file is UTF-8.
        return "\u{FEFF}" + lines.joined(separator: "\r\n") + "\r\n"
    }
}
