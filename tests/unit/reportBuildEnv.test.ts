// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reportBuildEnv } from '@/lib/report/buildEnv';
import { reportSettingsFromEnv } from '@/lib/report/settings';

const KEY = 'ab'.repeat(32);
const FILE = `# a comment
TALLYX_REPORT_ENDPOINT=https://reports.example.com/v1/reports
TALLYX_REPORT_PUBKEY=cHVibGljLWtleQ==
TALLYX_REPORT_KEY_ID=3
TALLYX_REPORT_HMAC=${KEY}
OTHER=ignored
`;

describe('report build settings', () => {
  let home = '';
  beforeAll(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'tallyx-report-env-'));
    mkdirSync(path.join(home, '.config/tallyx'), { recursive: true });
    writeFileSync(path.join(home, '.config/tallyx/report.env'), FILE);
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it('come from the file in the home directory when the environment has none', () => {
    const env = reportBuildEnv({}, home);
    expect(reportSettingsFromEnv(env)).toEqual({
      endpoint: 'https://reports.example.com/v1/reports', publicKey: 'cHVibGljLWtleQ==', keyId: 3, signingKey: KEY,
    });
    expect(env.OTHER).toBeUndefined();
  });

  it('come from TALLYX_REPORT_ENV_FILE when it names one', () => {
    const file = path.join(home, 'other.env');
    writeFileSync(file, FILE.replace('KEY_ID=3', 'KEY_ID=7'));
    expect(reportSettingsFromEnv(reportBuildEnv({ TALLYX_REPORT_ENV_FILE: file }, home))?.keyId).toBe(7);
  });

  it('are the environment alone when it sets any of the four, so nothing is mixed', () => {
    expect(reportSettingsFromEnv(reportBuildEnv({ TALLYX_REPORT_KEY_ID: '9' }, home))).toBeNull();
    expect(reportSettingsFromEnv(reportBuildEnv({ TALLYX_REPORT_ENDPOINT: '' }, home))).toBeNull();
  });

  it('are none on a machine with no file: a build from source sends nothing', () => {
    expect(reportSettingsFromEnv(reportBuildEnv({}, path.join(home, 'nobody')))).toBeNull();
  });

  it('are none under next dev, so a dev build cannot file real reports', () => {
    expect(reportSettingsFromEnv(reportBuildEnv({ NODE_ENV: 'development' }, home))).toBeNull();
    expect(reportSettingsFromEnv(reportBuildEnv({ NODE_ENV: 'production' }, home))?.keyId).toBe(3);
  });
});
