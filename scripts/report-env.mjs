#!/usr/bin/env node
// Prints this machine's report build settings as KEY=value lines (nothing if there are none), for
// builds that run somewhere else: the production host and an offloaded Mac build.
const { reportBuildEnv } = await import(new URL('../src/lib/report/buildEnv.ts', import.meta.url).href);
const { reportSettingsFromEnv } = await import(new URL('../src/lib/report/settings.ts', import.meta.url).href);
const settings = reportBuildEnv(process.env);
if (reportSettingsFromEnv(settings)) {
  for (const key of ['ENDPOINT', 'PUBKEY', 'KEY_ID', 'HMAC']) console.log(`TALLYX_REPORT_${key}=${settings[`TALLYX_REPORT_${key}`].trim()}`);
}
