# Importing from other apps

Settings > Import (also linked from an empty task list). It works in the web and Mac apps.
The file is read on your device; you see counts and a sample before anything is saved.

Only new rows are added. Existing tasks, lists and tags are never changed or removed. Lists and
tags with the same name are reused. Each imported task gets an id derived from the source
(list, parent, title, creation time where the file has one, or the generic CSV's `id` column),
so importing the same file again skips what is already there, even if you have since edited it.
A task renamed or moved to another list in the source app counts as new; a task you deleted in
Tallyx comes back if you import it again (the preview counts it as "to add").

Limits: 5 MB and 5000 tasks at a time; titles 500, list names 100, tags 50 characters; 20 tags
and 20,000 characters of notes per task; subtasks 8 deep.

## Formats and how sure we are

The TickTick and Todoist parsers have been run over real backups; the Outlook and generic ones
have not. The fixtures in `tests/fixtures/import/` are invented.

| Source | Based on | Imported | Not confirmed or not imported |
|---|---|---|---|
| Todoist | [Vendor help article](https://www.todoist.com/help/articles/format-a-csv-file-to-import-into-todoist-UVUXTmm6) and a real backup | project (file name), sections, labels (`@name`), priority, due date and time, repeating dates, duration in minutes, description and comments, sub-tasks. The backup `.zip` can be chosen as it is | Completed tasks are not in the file. Worded dates other than the repeats below go to the notes. Reminders are not in the file. |
| TickTick | A real backup (format 7.x), and other importers ([Super Productivity](https://github.com/super-productivity/super-productivity/tree/master/packages/plugin-dev/ticktick-import/src/parse)); undocumented by the vendor | folder/list, tags, priority (0/1/3/5), content, checklist items as sub-tasks, sub-tasks, time zone and all-day dates, completed and abandoned state, repeat rules, reminders (open tasks) | English column names only. The handling of all-day tasks spanning several days is inferred, as is counting reminders from the start date when it differs from the due date. |
| Microsoft To Do | Microsoft To Do has **no file export**. We read the Tasks CSV that classic Outlook for Windows writes; the column names match several open-source Outlook exporters | subject, due date, completed, notes, priority, categories as tags, list (file name) | Date order follows the Windows locale, so it is detected from the file, and flagged when it is a guess. Steps, attachments and reminders are not in the file. English column names only. |
| Generic CSV | Our own | `title` (required), `list`, `due date`, `due time`, `priority` (high/medium/low or 1-3), `notes`, `tags` (comma or semicolon separated), `parent` (the parent's `id` or title), `completed`, `id` | Comma, semicolon or tab separated. |

## Reminders (TickTick)

The `Reminder` column holds offsets such as `PT0S` (on time) or `-PT30M`, one per line. They are
counted from the task's start date (the same as the due date unless the task spans a time). For an
all-day task they count from midnight: `P0DT9H0M0S` is 09:00 that day, `-P0DT15H0M0S` is 09:00 the
day before. The reminder keeps the same clock time as the due time it belongs to.

- Tallyx holds one reminder per task: the first one still to come is kept.
- Only open tasks get one. A task with no date gets none.
- A reminder that has already passed is left out, except on a repeating task, where the next
  task's reminder is worked out from it. A device library shows reminders missed in the last 24
  hours, so such a task can notify once after the import.
- Tasks imported before reminders were supported are skipped as already imported, so importing
  again does not add their reminders.

## Tallyx's own CSV

The file Settings > Backup & Restore > Export CSV makes (`src/lib/backup/spreadsheet.ts`), read by
**Other (CSV)** and recognised by its `ID`, `Parent ID` and `Repeat rule` columns. It also brings
back important, archived, difficulty, duration, reminder, repeat, created and completed times,
list paths and subtasks. A row whose `ID` is a task still here is skipped. Rows with no title
(lists and tags that hold no task) are skipped.

## Repeating tasks

Open tasks arrive as Tallyx repeating tasks, so completing one creates the next. Completed tasks
never repeat.

- **TickTick** (`RRULE`): daily, weekly (with weekdays), monthly on a day or the last day, yearly,
  any interval, and an end date (`UNTIL`).
- **Todoist** (English): `every day / week / month / year`, `every 3 months`, `every other sat`,
  `every mon, wed`, `every weekday`, `every 15th`, `every last day`, `every December 23`, an
  `at 4pm` or `at 17:00` time, and `every!` (counted from completion). The export holds no next
  date, so it is the first match from the day you import; `every 3 months` starts that day.
  Check those dates.

A rule Tallyx cannot express exactly (for example TickTick's "skip weekends", a count of
repeats, or "every 3rd Friday") stays in the notes, and the preview says how many.

Lists whose names differ only by a space after an emoji are treated as one.
