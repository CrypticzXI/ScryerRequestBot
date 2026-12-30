import { readSettings } from './settings.js';

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`Missing required environment variable: ${name}`);
    process.exit(1);
  }
  return value;
}

function list(name) {
  return (process.env[name] ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}

function graphqlEndpoint(baseUrl) {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return trimmed.endsWith('/graphql') ? trimmed : `${trimmed}/graphql`;
}

export const config = {
  discordToken: required('DISCORD_TOKEN'),
  discordClientId: required('DISCORD_CLIENT_ID'),
  // When set, commands register to this guild instantly; otherwise globally.
  discordGuildId: process.env.DISCORD_GUILD_ID?.trim() || null,

  scryerUrl: required('SCRYER_URL').replace(/\/+$/, ''),
  scryerGraphqlUrl: graphqlEndpoint(required('SCRYER_URL')),
  scryerApiToken: required('SCRYER_API_TOKEN'),
  scryerLanguage: process.env.SCRYER_LANGUAGE?.trim() || 'eng',

  // Channels where /request may be used. Empty = any channel.
  requestChannelIds: list('REQUEST_CHANNEL_IDS'),
  // Show the library / quality / monitoring form when someone presses Confirm (default true).
  // false: every request uses Scryer's defaults (default library + root folder, that
  // library's quality profile, monitored; whole show for series).
  requestShowOptions: (process.env.REQUEST_SHOW_OPTIONS ?? 'true').trim().toLowerCase() !== 'false',
  // Tags added in Scryer to every title requested from Discord (empty = none).
  requestTags: list('REQUEST_TAGS'),
  // Adds a per-requester tag: prefix + Discord username, e.g. discord-dave (empty = none).
  requestUserTagPrefix: process.env.REQUEST_USER_TAG_PREFIX?.trim() || '',

  sessionTtlMs: Number(process.env.SESSION_TTL_MINUTES || 15) * 60_000,

  // Where the /discovery channel setup is saved.
  dataDir: process.env.DATA_DIR?.trim() || './data',
  discoveryRefreshMs: Number(process.env.DISCOVERY_REFRESH_HOURS || 24) * 3_600_000,
  // Names of the request and manager roles (data/settings.json can override them).
  requestRoleName: process.env.REQUEST_ROLE_NAME?.trim() || 'Scryer Request',
  managerRoleName: process.env.MANAGER_ROLE_NAME?.trim() || 'Scryer Manager',
  // Server status channel (created by /setup, for a status bot or webhook).
  statusChannelId: process.env.STATUS_CHANNEL_ID?.trim() || null,
  // Rules gate: posts an "Accept" button in this channel that gives the member role.
  rulesChannelId: process.env.RULES_CHANNEL_ID?.trim() || null,
  memberRoleId: process.env.MEMBER_ROLE_ID?.trim() || null,
  rulesButtonText:
    process.env.RULES_BUTTON_TEXT?.trim() || '**Read the rules above, then hit Accept to unlock the server.**',
  discoveryMaxItems: Math.min(Math.max(Number(process.env.DISCOVERY_MAX_ITEMS || 50), 5), 125),
  // Scryer builds personalized discovery slowly the first time (over a minute for
  // movies on a cold cache), so discovery gets a much longer limit than other calls.
  discoveryTimeoutMs: Math.min(Math.max(Number(process.env.DISCOVERY_TIMEOUT_SECONDS || 180), 20), 600) * 1000,
  discoveryRetryMs: Math.max(Number(process.env.DISCOVERY_RETRY_MINUTES || 15), 1) * 60_000,

  // What users call the service, in feed posts ("New on …", "Coming to …").
  brandName: process.env.BRAND_NAME?.trim() || 'Scryer',

  // New releases: titles Scryer imports are posted here. Episodes of one show are
  // gathered until none have arrived for the settle window, so a season is one post.
  newReleasesChannelId: process.env.NEW_RELEASES_CHANNEL_ID?.trim() || null,
  newReleasesPollMs: Math.max(Number(process.env.NEW_RELEASES_POLL_MINUTES || 5), 1) * 60_000,
  newReleasesSettleMs: Math.max(Number(process.env.NEW_RELEASES_SETTLE_MINUTES || 20), 0) * 60_000,

  // Upcoming: weekly post of what's coming from Scryer's calendar.
  upcomingChannelId: process.env.UPCOMING_CHANNEL_ID?.trim() || null,
  upcomingDay: Math.min(Math.max(Number(process.env.UPCOMING_DAY ?? 1), 0), 6),
  upcomingHour: Math.min(Math.max(Number(process.env.UPCOMING_HOUR ?? 9), 0), 23),
  upcomingDays: Math.min(Math.max(Number(process.env.UPCOMING_DAYS || 7), 1), 31),
  upcomingMonitoredOnly: (process.env.UPCOMING_MONITORED_ONLY ?? 'true').trim().toLowerCase() !== 'false',

  // Approval queue: when set, requests from non-managers are held here for a
  // manager to Approve/Dismiss instead of being added to Scryer straight away.
  requestQueueChannelId: process.env.REQUEST_QUEUE_CHANNEL_ID?.trim() || null,
  // Request forum: the bot creates one post per requested title here, tagged
  // Pending / Approved / Available / Dismissed. Members comment; only the bot posts.
  requestForumChannelId: process.env.REQUEST_FORUM_CHANNEL_ID?.trim() || null,
  // Managers' own requests skip the queue (default true).
  managersSkipQueue: (process.env.MANAGERS_SKIP_QUEUE ?? 'true').trim().toLowerCase() !== 'false',
  // Quality profiles (names or IDs) non-managers may pick. Empty = all.
  allowedQualityProfiles: list('REQUEST_QUALITY_PROFILES').map((value) => value.toLowerCase()),
};

// Channel/role IDs and names saved by /setup in data/settings.json take priority over .env.
const fromFile = readSettings();
Object.assign(config, fromFile);
export const settingsInUse = Object.keys(fromFile);
