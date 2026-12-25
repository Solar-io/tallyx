# Tallyx on a Mac

1. Open the `.dmg` you downloaded and drag **Tallyx** onto **Applications**.
2. Open Tallyx from Applications and add your tasks. No account and no network are needed.

Needs macOS 27 or later (Apple silicon). Tallyx does not update itself. It tells you when
a new version is out: press **Download**, then drag the new one into Applications over the old one.
Your tasks stay. You can switch the notice off in Settings, What's New.

- **Closing the window** keeps Tallyx running so reminders arrive. Click its Dock icon to bring it
  back. **Quit** (Cmd-Q) stops it, and no reminders arrive until you open it again.
- **Reminders** are Mac notifications. Allow them when macOS asks; you can change this later in
  System Settings, under Notifications.
- **Backups** are made by themselves, a few seconds after something changes, in
  `~/Library/Application Support/online.tallyx.desktop/backups`. Settings, Backup also lets you
  choose a second folder, such as one your cloud drive copies. If Tallyx ever opens empty, it
  offers to restore.
- **If macOS will not open it** ("cannot be checked for malicious software"), you have a build that
  was not signed for release. Open System Settings, Privacy & Security, and choose **Open Anyway**.

To remove Tallyx, drag it from Applications to the Trash. Your tasks and backups stay on the Mac
until you also delete the `online.tallyx.desktop` folders in your Library.

## Sync through this Mac

In Settings, Where your tasks live, turn on Sync through this Mac, then pair the other Mac or your
iPhone with the code. The other devices sync only while the hosting Mac
is awake with Tallyx open. It stays on until you stop it, on whatever network the Mac joins.

### What someone else on the same network can and cannot do

The connection is plain http, and devices find the Mac by its `.local` name, which nothing verifies.
The same applies to syncing through an iPhone, which is reached by its network address.

- **Cannot** read your tasks, or write changes of their own: everything is sealed with the library
  key, which is only in the pairing code and on your devices. It is never sent over the network.
- **Cannot** get a password or key to reuse: each request carries a signature for that request alone,
  which the host refuses after five minutes. Within that time a captured request can be repeated: a
  read returns sealed data, and a repeated write adds nothing. Old changes served again do not undo
  newer ones on a device that already has them.
- **Can** see that Tallyx is syncing, the Mac's name, a random identifier of the library and of each
  device, and how much is sent and when.
- **Can**, by posing as the Mac, stop syncing, or accept a change and throw it away. The device that
  sent it keeps it and does not send it again, so the others may not get it until that task is edited
  again. A device pairing for the first time could be given an empty or old copy.

Stop syncing through this Mac before you use a network you do not trust.
