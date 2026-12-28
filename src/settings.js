import fs from 'node:fs';
import path from 'node:path';

/**
 * data/settings.json: server-specific settings written by /setup (brand name,
 * role names, channel and role IDs). Anything set here overrides the matching
 * .env value; anything missing falls back to .env. Secrets and connection
 * details (Discord token, Scryer URL/key) stay in .env only.
 */

export const SETTING_KEYS = [
  'brandName',
  'requestRoleName',
  'managerRoleName',
  'memberRoleId',
  'rulesChannelId',
  'requestChannelIds',
  'requestForumChannelId',
  'requestQueueChannelId',
  'newReleasesChannelId',
  'upcomingChannelId',
  'statusChannelId',
  // channel/role key -> ID for everything /setup manages (used by /setup repair)
  'layoutIds',
];

export const settingsFile = path.resolve(process.env.DATA_DIR?.trim() || './data', 'settings.json');

export function readSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    return Object.fromEntries(Object.entries(raw).filter(([key]) => SETTING_KEYS.includes(key)));
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(`Could not read ${settingsFile}; using .env only:`, error.message);
    return {};
  }
}

/** Merges `changes` into settings.json (null/undefined values are left out). */
export function writeSettings(changes, meta = {}) {
  const current = readSettings();
  for (const [key, value] of Object.entries(changes)) {
    if (!SETTING_KEYS.includes(key)) continue;
    if (value === null || value === undefined || value === '') delete current[key];
    else current[key] = value;
  }
  const output = { ...current, updatedAt: new Date().toISOString(), ...meta };
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  const tmp = `${settingsFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(output, null, 2));
  fs.renameSync(tmp, settingsFile);
  return output;
}

/** Restarts the bot so new settings take effect (Docker's restart policy brings it back). */
export function restartSoon(delayMs = 2000) {
  setTimeout(() => {
    console.log('Restarting to apply new settings.');
    process.exit(0);
  }, delayMs).unref?.();
}
