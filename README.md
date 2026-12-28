# Tallyx

**A to-do list that stays yours. Open it and type.**

No subscription, and nothing to sign up for: only syncing over the internet asks for an email code. Your
tasks are stored on your own computer, the app works without the internet, and your AI assistant can
use the list if you want it to.

Type the way you think and Tallyx fills in the rest: `call mum tomorrow 5pm` sets a date and a
reminder, `report !high *30m` sets priority and time needed, `water plants every week` repeats, and
`#name` files it in a list or adds a tag that you already have. The web, Mac and iPhone apps read the
same things.

## Install on a Mac

You need macOS 27 or later.

1. Open the [latest release](https://github.com/solar-io/tallyx/releases/latest) and download the
   file that ends in `.dmg`.
2. Open the file and drag **Tallyx** onto **Applications**.
3. Open Tallyx from Applications and type your first task.

That is all. If macOS says it cannot check the app, open **System Settings**, then **Privacy &
Security**, and choose **Open Anyway**.

Tallyx does not update itself. It tells you when a new version is out; download it and drag it over
the old one. Your tasks stay. More detail: [Tallyx on a Mac](docs/INSTALL_MAC.md).

## What you get

- Your choice of layout: a simple list, a full table, or just the columns you tick
  ([how](#choose-your-layout))
- Lists inside lists, tags, subtasks, notes, due dates, reminders and repeats
- My Day, Important, Planned and All tasks views
- Search across titles, notes and tags
- Keyboard shortcuts (press `?`) and actions on many tasks at once
- Automatic backups, plus restore, and a CSV export for spreadsheets and other apps
- Import from Todoist, TickTick, Microsoft To Do or a CSV file ([how](docs/IMPORTING.md))
- Light and dark

Reminders arrive while Tallyx is running. Closing the window keeps it running; Quit stops it.

## Choose your layout

Tallyx opens as a simple list: each task and when it is due. To see more, press **Layout** at the
top right of the list, or open **Settings**, then **Layout**.

- **Simple** or **Full**: a clean list, or a table with every column plus sorting, grouping and counts.
- **On each task**: tick the columns you want, such as list, duration, reminder, tags or priority.
- **Above the list**, **Row height** and **Task details**: what else is on screen, and how much room it takes.

Changes apply right away, on that device only.

## Use it with your AI assistant

In Tallyx, open **Settings**, then **Connect my AI**, and press **Connect** next to Claude, Claude
Code or Codex. Restart that program, then ask it to "add milk to my list". Other programs that
support MCP can be set up there too. Tallyx itself makes no AI calls and works fine without this.

Connecting works in the Mac app. To have what your assistant adds reach your iPhone, turn on sync on
the Mac and pair the iPhone ([below](#sync-between-your-devices)); the tasks arrive when Tallyx is
open on the phone.

## Sync between your devices

Sync is off until you turn it on, in **Settings**, then **Where your tasks live**. Your tasks are
encrypted on your device before they are sent through the relay at `relay.tallyx.io`, which
cannot read them. The first device confirms an email address with a six-digit code; other devices
join with a pairing code. Or, with no internet or email, turn on **Sync through this Mac** and your
other devices sync over your Wi-Fi while the Mac is awake with Tallyx open.

There is no iPhone app in the App Store yet. Its source is in [`tallyx-ios/`](tallyx-ios/) for
people who build apps with Xcode.

## Report a problem

In the web, Mac or iPhone app, open **Settings**, then **About**, and press **Report a problem**. A
report holds what you write, your email address if you type one, the app version and your platform.
It can also attach the type and code location of recent errors (not their messages). You see what it holds before anything goes, and it never holds your tasks or a
screenshot. Official builds can send it; a copy you build yourself sends nothing and offers **Copy
report text**.

## Build it yourself

This part is for developers. The source here builds the web app and the Mac app; it has no server to
run. You need [Node.js](https://nodejs.org) 22.18 or later.

```bash
npm ci
npm run build:static     # the web app, written to ./out
npx serve out            # then open the address it prints
```

The Mac app: `desktop/scripts/build.sh` (also needs [Rust](https://rustup.rs) and Apple's command
line tools). Unless you have your own report server for "Report a problem", build it with
`TALLYX_ALLOW_NO_REPORT=1 desktop/scripts/build.sh`.

Tests: `npm run typecheck` and `npm run test:unit`. See [CONTRIBUTING.md](CONTRIBUTING.md), and
report security problems privately as described in [SECURITY.md](SECURITY.md).

## About using Tallyx

**No warranty.** Tallyx is provided "as is", without warranty of any kind, express or implied,
including fitness for a particular purpose. There is no guarantee that it works, keeps working, or
meets your needs.
*In other words: it's a side project we're sharing because it might be useful to you too.*

**No support.** No support, maintenance or updates are promised. In the web, Mac and iPhone apps, "Report a
problem" (Settings, About) sends your report to us in official builds; other builds only let you
copy the text. There is no commitment to reply, fix or respond within any timeframe.
*We do read what reaches us. Good ideas have a way of showing up in the next version.*

**Your data and backups.** Your tasks are stored on your own device and you are solely responsible for backing them up. Software can fail, and an update, a bug or a mistake could damage or delete your
data. We do not keep backups of your data and cannot recover it. The Mac app saves backup copies by itself on the Mac and can copy them to a folder you choose. In a browser, automatic copies stay in
the browser's own storage unless you choose a folder, and clearing site data removes them. The iPhone app keeps backup copies by itself inside the app, which deleting the app removes; it can also save
a backup file when you ask it to. Backup files are not encrypted.
*Save a backup now and then, and keep it somewhere safe.*

**Privacy.** We cannot see the content you create in Tallyx. Where Tallyx syncs between your
devices, your tasks are encrypted before they leave your device, and the sync relay stores only
data it cannot read; a relay that signs you in by email learns that address. An AI program
you connect can read and change your tasks, under its own provider's terms. A report you choose to
send carries what you write, your email address if you type one, the app version, your platform
and, unless you untick them, the type and code location of recent errors, not their messages.
Tallyx sends no usage information. The Mac app asks GitHub now and then for the latest version
number; you can turn that off in Settings, What's New.
*Your stuff is your stuff.*

**Limitation of liability.** To the fullest extent permitted by law, the authors are not liable for
any direct, indirect or consequential loss or damage, including loss of data, arising from your use
of, or inability to use, Tallyx.

By using Tallyx, you accept these terms.
*Thanks for trying it. We hope it makes your day a little easier.*

## License

[GNU Affero General Public License v3.0 only](LICENSE). If you run a modified version as a network
service, you must offer its source to the people using it. Bundled third-party work is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
