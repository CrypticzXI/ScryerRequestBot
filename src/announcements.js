import fs from 'node:fs';
import path from 'node:path';
import { ContainerBuilder, MessageFlags, SectionBuilder, TextDisplayBuilder, ThumbnailBuilder } from 'discord.js';
import { config } from './config.js';
import { fetchCalendar, fetchImportHistory, fetchTitleSummary } from './scryer.js';
import { loadPosters, withPosters } from './images.js';
import { EventEmitter } from 'node:events';

/**
 * Announcements, all from Scryer:
 *
 * - New releases: polls importHistory, gathers a title's imports until none have
 *   arrived for NEW_RELEASES_SETTLE_MINUTES (so a season drop is one post), then
 *   posts it to NEW_RELEASES_CHANNEL_ID and DMs whoever requested it. Upgrades of
 *   something already announced are skipped.
 * - Upcoming: once a week (UPCOMING_DAY at UPCOMING_HOUR, container time zone)
 *   posts the next UPCOMING_DAYS of Scryer's calendar to UPCOMING_CHANNEL_ID.
 *
 * State lives in data/announcements.json. On first start it only records what's
 * already imported, so it never back-fills old imports into the channel.
 */

const ACCENT = 0xe50914;
const TEXT_LIMIT = 3800; // Discord allows 4000 characters per text display.
const NEW_CONTENT_IMPORT_TYPES = new Set(['MOVIE_DOWNLOAD', 'SERIES_DOWNLOAD', 'MANUAL_IMPORT']);
const IN_PROGRESS = new Set(['PENDING', 'RUNNING', 'PROCESSING']);
const MAX_SEEN = 2000;

// ---------- state ----------

const file = path.resolve(config.dataDir, 'announcements.json');

/**
 * Emits `available` ({ titleId, name }) once a newly imported title settles, so
 * other features (e.g. request tracking) can react without polling Scryer again.
 */
export const importEvents = new EventEmitter();
let state = { primed: false, seen: [], pending: {}, announced: {}, lastUpcoming: null };
try {
  state = { ...state, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
} catch (error) {
  if (error.code !== 'ENOENT') console.error(`Could not read ${file}, starting empty:`, error.message);
}
let seen = new Set(state.seen);

function save() {
  state.seen = [...seen].slice(-MAX_SEEN);
  seen = new Set(state.seen);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file);
}

// ---------- shared helpers ----------

async function fetchTextChannel(client, channelId) {
  try {
    const channel = await client.channels.fetch(channelId);
    return channel?.isTextBased() ? channel : null;
  } catch {
    return null;
  }
}

function clip(text, max) {
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** Local-time YYYY-MM-DD (the container's TZ). */
function isoDate(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseIsoDate(value) {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function epKey(season, episode) {
  return `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
}

/**
 * "S01E01–E03, S01E05 · S02E01": seasons separated by " · ", consecutive
 * episodes collapsed into ranges.
 */
export function formatEpisodes(pairs) {
  const bySeason = new Map();
  for (const [season, episode] of pairs) {
    if (!bySeason.has(season)) bySeason.set(season, new Set());
    bySeason.get(season).add(episode);
  }
  return [...bySeason.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([season, episodes]) => {
      const sorted = [...episodes].sort((a, b) => a - b);
      const parts = [];
      for (let i = 0; i < sorted.length; i++) {
        let j = i;
        while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
        parts.push(
          j > i
            ? `${epKey(season, sorted[i])}–E${String(sorted[j]).padStart(2, '0')}`
            : epKey(season, sorted[i]),
        );
        i = j;
      }
      return parts.join(', ');
    })
    .join(' · ');
}

// ---------- new releases ----------

export function newReleasesEnabled() {
  return Boolean(config.newReleasesChannelId);
}

/** Episode keys like "S01E02" from a release or file name; handles S01E02E03, S01E02-E03 and 1x02. */
export function parseEpisodeKeys(...names) {
  for (const name of names) {
    if (!name) continue;
    const base = name.split(/[\\/]/).pop();
    let match = base.match(/S(\d{1,3})[ ._-]?E(\d{1,4})(?:[ ._-]?-?[ ._-]?E?(\d{1,4}))?(?!\d)/i);
    if (!match) match = base.match(/(?<!\d)(\d{1,2})x(\d{2,3})(?!\d)/i);
    if (!match) continue;
    const season = Number(match[1]);
    const first = Number(match[2]);
    const last = match[3] && Number(match[3]) > first && Number(match[3]) - first < 10 ? Number(match[3]) : first;
    const keys = [];
    for (let episode = first; episode <= last; episode++) keys.push(epKey(season, episode));
    return keys;
  }
  return [];
}

function isNewContentImport(record) {
  return (
    record.status === 'COMPLETED' &&
    record.decision === 'IMPORTED' &&
    record.titleId &&
    NEW_CONTENT_IMPORT_TYPES.has(record.importType)
  );
}

function keysFor(record) {
  if (record.facet === 'MOVIE') return ['movie'];
  const keys = parseEpisodeKeys(record.sourceTitle, record.destPath);
  if (keys.length) return keys;
  // Scryer leaves facet null until an import is classified; a release name with
  // no episode number is almost always a movie.
  return record.facet ? [`import:${record.id}`] : ['movie'];
}

/** Checks Scryer for new imports and queues them; returns how many were queued. */
async function collectImports() {
  const records = await fetchImportHistory(state.primed ? 200 : 500);

  if (!state.primed) {
    // First run: remember everything already imported, post nothing.
    for (const record of records) {
      if (IN_PROGRESS.has(record.status)) continue;
      seen.add(record.id);
      if (isNewContentImport(record)) {
        const announced = new Set(state.announced[record.titleId] ?? []);
        keysFor(record).forEach((key) => announced.add(key));
        state.announced[record.titleId] = [...announced];
      }
    }
    state.primed = true;
    save();
    console.log(`New releases: primed with ${records.length} existing import(s); only new imports will be posted.`);
    return 0;
  }

  let queued = 0;
  // importHistory is newest first; walk oldest first so posts come out in order.
  for (const record of [...records].reverse()) {
    if (seen.has(record.id)) continue;
    if (IN_PROGRESS.has(record.status)) continue; // look again next poll
    seen.add(record.id);
    if (!isNewContentImport(record)) continue;

    const announced = new Set(state.announced[record.titleId] ?? []);
    const fresh = keysFor(record).filter((key) => !announced.has(key));
    if (!fresh.length) continue; // an upgrade of something already announced

    const entry = (state.pending[record.titleId] ??= { facet: record.facet, keys: [], firstSeen: Date.now() });
    entry.keys = [...new Set([...entry.keys, ...fresh])];
    entry.lastSeen = Date.now();
    queued++;
  }
  save();
  return queued;
}

async function renderNewRelease(titleId, entry) {
  const title = await fetchTitleSummary(titleId);
  if (!title) return null;

  const name = title.year ? `${title.name} (${title.year})` : title.name;
  // The title's own facet is authoritative; import records can have none.
  const facet = title.facet ?? entry.facet;
  const lines = [];
  if (facet === 'MOVIE') {
    lines.push(`### 🎬 New on ${config.brandName}`, `**${name}**`);
    if (title.overview) lines.push('', clip(title.overview, 350));
  } else {
    const pairs = entry.keys
      .map((key) => key.match(/^S(\d+)E(\d+)$/))
      .filter(Boolean)
      .map((m) => [Number(m[1]), Number(m[2])]);
    const unparsed = entry.keys.length - pairs.length;
    const count = entry.keys.length;
    lines.push(
      `### ${facet === 'ANIME' ? '🍥' : '📺'} New episode${count === 1 ? '' : 's'} on ${config.brandName}`,
      `**${title.name}**`,
    );
    if (pairs.length) lines.push(formatEpisodes(pairs));
    if (unparsed) lines.push(`${pairs.length ? '+ ' : ''}${unparsed} episode${unparsed === 1 ? '' : 's'}`);
  }
  const posters = await loadPosters([title.posterUrl], 'w250');
  const poster = posters.ref(title.posterUrl);
  const text = new TextDisplayBuilder().setContent(clip(lines.join('\n'), TEXT_LIMIT));
  const container = new ContainerBuilder().setAccentColor(ACCENT);
  if (poster) {
    container.addSectionComponents(
      new SectionBuilder().addTextDisplayComponents(text).setThumbnailAccessory(new ThumbnailBuilder().setURL(poster)),
    );
  } else {
    container.addTextDisplayComponents(text);
  }
  return {
    title,
    payload: withPosters(
      { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } },
      posters,
    ),
  };
}

/** Posts every pending title that has been quiet for the settle window. */
async function flushPending(client, { force = false } = {}) {
  const due = Object.entries(state.pending).filter(
    ([, entry]) => force || Date.now() - entry.lastSeen >= config.newReleasesSettleMs,
  );
  if (!due.length) return;

  const channel = await fetchTextChannel(client, config.newReleasesChannelId);
  if (!channel) {
    console.warn(`New releases channel ${config.newReleasesChannelId} is unavailable.`);
    return;
  }

  for (const [titleId, entry] of due) {
    try {
      const rendered = await renderNewRelease(titleId, entry);
      if (rendered) {
        await channel.send(rendered.payload);
        importEvents.emit('available', { titleId, name: rendered.title.name });
      }
      state.announced[titleId] = [...new Set([...(state.announced[titleId] ?? []), ...entry.keys])];
      delete state.pending[titleId];
      save();
    } catch (error) {
      console.error(`Posting new release for title ${titleId} failed (will retry):`, error.message);
    }
  }
}

async function pollNewReleases(client) {
  await collectImports();
  await flushPending(client);
}

// ---------- upcoming ----------

export function upcomingEnabled() {
  return Boolean(config.upcomingChannelId);
}

/**
 * Renders the next `days` days of Scryer's calendar as one message.
 * @param {{ days?: number, monitoredOnly?: boolean, ephemeral?: boolean }} options
 */
export async function renderUpcoming({ days = config.upcomingDays, monitoredOnly = config.upcomingMonitoredOnly, ephemeral = false } = {}) {
  const start = new Date();
  const end = new Date(start);
  end.setDate(end.getDate() + days - 1);
  const entries = (await fetchCalendar(isoDate(start), isoDate(end)))
    .filter((entry) => entry.airDate && (!monitoredOnly || entry.monitored));

  // date -> titleId -> { name, facet, estimated, episodes: [[s, e, episodeTitle, available]] }
  const byDate = new Map();
  for (const entry of entries) {
    if (!byDate.has(entry.airDate)) byDate.set(entry.airDate, new Map());
    const titles = byDate.get(entry.airDate);
    if (!titles.has(entry.titleId)) {
      titles.set(entry.titleId, {
        name: entry.titleName,
        facet: entry.titleFacet,
        estimated: entry.airDateEstimated,
        available: entry.mediaAvailability?.state === 'AVAILABLE',
        episodes: [],
      });
    }
    const item = titles.get(entry.titleId);
    if (entry.titleFacet !== 'movie' && entry.seasonNumber != null && entry.episodeNumber != null) {
      item.episodes.push({
        season: Number(entry.seasonNumber),
        episode: Number(entry.episodeNumber),
        title: entry.episodeTitle,
        available: entry.mediaAvailability?.state === 'AVAILABLE',
      });
    }
  }

  const fmtDay = (iso) =>
    parseIsoDate(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' });
  const header = `## 📅 Coming to ${config.brandName}\n-# ${fmtDay(isoDate(start))} – ${fmtDay(isoDate(end))}`;

  const blocks = [];
  for (const iso of [...byDate.keys()].sort()) {
    const items = [...byDate.get(iso).values()].sort((a, b) => a.name.localeCompare(b.name));
    const lines = items.map((item) => {
      if (item.facet === 'movie') {
        return `🎬 **${item.name}**${item.estimated ? ' *(estimated)*' : ''}${item.available ? ' ✅' : ''}`;
      }
      const icon = item.facet === 'anime' ? '🍥' : '📺';
      const eps = formatEpisodes(item.episodes.map((e) => [e.season, e.episode]));
      const single = item.episodes.length === 1 && item.episodes[0].title ? ` *${item.episodes[0].title}*` : '';
      const allAvailable = item.episodes.length && item.episodes.every((e) => e.available);
      return `${icon} **${item.name}** ${eps}${single}${allAvailable ? ' ✅' : ''}`;
    });
    blocks.push(`**${fmtDay(iso)}**\n${lines.join('\n')}`);
  }

  let body = blocks.length ? '' : 'Nothing scheduled. Time to request something! 🍿';
  let shown = 0;
  for (const block of blocks) {
    const next = body ? `${body}\n\n${block}` : block;
    if (header.length + next.length + 40 > TEXT_LIMIT) break;
    body = next;
    shown++;
  }
  if (shown < blocks.length) body += `\n\n…and ${blocks.length - shown} more day(s).`;
  if (blocks.length) body += `\n\n-# ✅ = already on ${config.brandName}`;

  const container = new ContainerBuilder()
    .setAccentColor(ACCENT)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`${header}\n\n${body}`));
  return {
    flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
    components: [container],
    allowedMentions: { parse: [] },
  };
}

async function postUpcoming(client) {
  const channel = await fetchTextChannel(client, config.upcomingChannelId);
  if (!channel) {
    console.warn(`Upcoming channel ${config.upcomingChannelId} is unavailable.`);
    return;
  }
  await channel.send(await renderUpcoming());
}

async function checkUpcomingSchedule(client) {
  const now = new Date();
  if (now.getDay() !== config.upcomingDay || now.getHours() !== config.upcomingHour) return;
  const today = isoDate(now);
  if (state.lastUpcoming === today) return;
  await postUpcoming(client);
  state.lastUpcoming = today;
  save();
  console.log('Posted the weekly upcoming list.');
}

// ---------- start ----------

export function startAnnouncements(client) {
  if (newReleasesEnabled()) {
    console.log(
      `New releases: <#${config.newReleasesChannelId}> (poll ${config.newReleasesPollMs / 60_000}m, settle ${config.newReleasesSettleMs / 60_000}m)`,
    );
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        await pollNewReleases(client);
      } catch (error) {
        console.error('New releases poll failed:', error.message);
      } finally {
        running = false;
      }
    };
    tick();
    setInterval(tick, config.newReleasesPollMs).unref();
  }

  if (upcomingEnabled()) {
    const day = new Date(2024, 0, 7 + config.upcomingDay).toLocaleDateString('en-GB', { weekday: 'long' });
    console.log(`Upcoming: <#${config.upcomingChannelId}> every ${day} at ${String(config.upcomingHour).padStart(2, '0')}:00`);
    const tick = () => checkUpcomingSchedule(client).catch((error) => console.error('Upcoming post failed:', error.message));
    tick();
    setInterval(tick, 60_000).unref();
  }
}

// Exposed for the /announce command.
export { postUpcoming, flushPending, pollNewReleases };
