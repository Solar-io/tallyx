/**
 * The disclaimer, in one place. README.md carries the same words (a test compares them); the
 * iPhone app has its own copy in tallyx-ios/TallyxApp/Views/Legal/.
 * Every claim here must stay true of the code.
 */

export interface DisclaimerSection {
  title: string;
  formal: string;
  light: string;
}

export const DISCLAIMER_SECTIONS: DisclaimerSection[] = [
  {
    title: 'No warranty.',
    formal:
      'Tallyx is provided "as is", without warranty of any kind, express or implied, including fitness for a particular purpose. There is no guarantee that it works, keeps working, or meets your needs.',
    light: "In other words: it's a side project we're sharing because it might be useful to you too.",
  },
  {
    title: 'No support.',
    formal:
      'No support, maintenance or updates are promised. In the web, Mac and iPhone apps, "Report a problem" (Settings, About) sends your report to us in official builds; other builds only let you copy the text. There is no commitment to reply, fix or respond within any timeframe.',
    light: 'We do read what reaches us. Good ideas have a way of showing up in the next version.',
  },
  {
    title: 'Your data and backups.',
    formal:
      'Your tasks are stored on your own device and you are solely responsible for backing them up. Software can fail, and an update, a bug or a mistake could damage or delete your data. We do not keep backups of your data and cannot recover it. The Mac app saves backup copies by itself on the Mac and can copy them to a folder you choose. In a browser, automatic copies stay in the browser\'s own storage unless you choose a folder, and clearing site data removes them. The iPhone app keeps backup copies by itself inside the app, which deleting the app removes; it can also save a backup file when you ask it to. Backup files are not encrypted.',
    light: 'Save a backup now and then, and keep it somewhere safe.',
  },
  {
    title: 'Privacy.',
    formal:
      'We cannot see the content you create in Tallyx. Where Tallyx syncs between your devices, your tasks are encrypted before they leave your device, and the sync relay stores only data it cannot read; a relay that signs you in by email learns that address. An AI program you connect can read and change your tasks, under its own provider\'s terms. A report you choose to send carries what you write, your email address if you type one, the app version, your platform and, unless you untick them, the type and code location of recent errors, not their messages. Tallyx sends no usage information. The Mac app asks GitHub now and then for the latest version number; you can turn that off in Settings, What\'s New.',
    light: 'Your stuff is your stuff.',
  },
  {
    title: 'Limitation of liability.',
    formal:
      'To the fullest extent permitted by law, the authors are not liable for any direct, indirect or consequential loss or damage, including loss of data, arising from your use of, or inability to use, Tallyx.',
    light: '',
  },
];

export const DISCLAIMER_ACCEPTANCE = 'By using Tallyx, you accept these terms.';
export const DISCLAIMER_SIGN_OFF = 'Thanks for trying it. We hope it makes your day a little easier.';

/** Not `tallyx-*`, so signing out does not bring the notice back. */
export const DISCLAIMER_KEY = 'txdisclaimer-accepted';

export function disclaimerAccepted(): boolean {
  try {
    return localStorage.getItem(DISCLAIMER_KEY) !== null;
  } catch {
    return false;
  }
}

export function acceptDisclaimer(): void {
  try {
    localStorage.setItem(DISCLAIMER_KEY, new Date().toISOString());
  } catch {
    // no storage: it is shown again next time
  }
}
