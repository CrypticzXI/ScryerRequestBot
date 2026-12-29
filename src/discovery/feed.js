import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  ThreadAutoArchiveDuration,
  MessageFlags,
  PermissionFlagsBits,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from 'discord.js';
import { config } from '../config.js';
import { fetchDiscovery, metadataResultFromDiscovery } from '../scryer.js';
import { startRequestForResult } from '../commands/request.js';
import { loadPosters, withPosters } from '../images.js';
import * as store from '../store.js';

/**
 * Discovery feed posts: one persistent Components V2 message per selected
 * facet in a guild's discovery channel, paginated in place, with a select to
 * request any title on the current page. Custom IDs: `dsc:<FACET>:<action>[:<arg>]`.
 */

export const FACETS = {
  MOVIE: { label: 'Movies', emoji: '🎬', accent: 0xe5a00d },
  SERIES: { label: 'TV Shows', emoji: '📺', accent: 0x3b82f6 },
  ANIME: { label: 'Anime', emoji: '🌸', accent: 0xec4899 },
};
export const FACET_ORDER = ['MOVIE', 'SERIES', 'ANIME'];

const PREFIX = 'dsc';
const PAGE_SIZE = 5;

/** facet -> { items, fetchedAt, version } */
const feeds = new Map();
/** messageId -> current page, so refreshes keep people where they were */
const pages = new Map();

function truncate(text, max) {
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function formatRating(rating) {
  if (rating == null) return null;
  return rating <= 10 ? `⭐ ${rating.toFixed(1)}` : `⭐ ${Math.round(rating)}%`;
}

async function loadFeed(facet) {
  const items = await fetchDiscovery(facet, config.discoveryMaxItems);
  const fetchedAt = Date.now();
  const feed = { items, fetchedAt, version: fetchedAt.toString(36) };
  feeds.set(facet, feed);
  return feed;
}

async function ensureFeed(facet) {
  return feeds.get(facet) ?? loadFeed(facet);
}

function pageCount(feed) {
  return Math.max(1, Math.ceil(feed.items.length / PAGE_SIZE));
}

export async function renderFeed(facet, feed, page = 0) {
  const meta = FACETS[facet];
  const pages = pageCount(feed);
  page = Math.min(Math.max(0, page), pages - 1);
  const start = page * PAGE_SIZE;
  const visible = feed.items.slice(start, start + PAGE_SIZE);
  const refreshed = `<t:${Math.floor(feed.fetchedAt / 1000)}:R>`;
  const posters = await loadPosters(visible.map((item) => item.posterUrl), 'w250');

  const container = new ContainerBuilder()
    .setAccentColor(meta.accent)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `## ${meta.emoji} Discover ${meta.label}\n-# Refreshed ${refreshed}` +
          (feed.items.length ? ` · Page ${page + 1} / ${pages} · ${feed.items.length} titles` : ''),
      ),
    );

  if (!visible.length) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`Nothing new to discover in ${meta.label.toLowerCase()} right now. Check back after the next refresh.`),
    );
    return withPosters({ flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } }, posters);
  }

  for (const [offset, item] of visible.entries()) {
    const facts = [item.year, formatRating(item.rating), item.sectionTitle].filter(Boolean).join(' · ');
    const text = new TextDisplayBuilder().setContent(
      `### ${start + offset + 1}. ${truncate(item.displayTitle, 150)}` +
        (facts ? `\n-# ${truncate(facts, 200)}` : '') +
        (item.overview ? `\n${truncate(item.overview, 220)}` : ''),
    );
    container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small));
    const poster = posters.ref(item.posterUrl);
    if (poster) {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(text)
          .setThumbnailAccessory(new ThumbnailBuilder().setURL(poster).setDescription(truncate(item.displayTitle, 1000))),
      );
    } else {
      container.addTextDisplayComponents(text);
    }
  }

  const select = new StringSelectMenuBuilder()
    .setCustomId(`${PREFIX}:${facet}:request:${feed.version}`)
    .setPlaceholder('Request one of these…')
    .addOptions(
      visible.map((item, offset) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(truncate(`${start + offset + 1}. ${item.displayTitle}${item.year ? ` (${item.year})` : ''}`, 100))
          .setValue(String(start + offset)),
      ),
    );

  const nav = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${PREFIX}:${facet}:page:${page - 1}`)
      .setLabel('Previous')
      .setEmoji('◀️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page === 0),
    new ButtonBuilder()
      .setCustomId(`${PREFIX}:${facet}:noop`)
      .setLabel(`Page ${page + 1} / ${pages}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(`${PREFIX}:${facet}:page:${page + 1}`)
      .setLabel('Next')
      .setEmoji('▶️')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= pages - 1),
  );

  container
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small))
    .addActionRowComponents(new ActionRowBuilder().addComponents(select), nav);

  return withPosters({ flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } }, posters);
}

const POST_NAME = 'Discover something to watch';
const DISCOVER_TAG = { name: 'Discover', emoji: { id: null, name: '🔎' } };

async function fetchRaw(client, id) {
  try {
    return await client.channels.fetch(id);
  } catch {
    return null;
  }
}

function isForum(channel) {
  return channel?.type === ChannelType.GuildForum;
}

function introText() {
  return (
    `## 🔎 ${POST_NAME}\n` +
    `Browse what's trending below: **Movies**, **TV Shows** and **Anime**, refreshed daily. ` +
    `Pick a title from a list's menu to request it, or use \`/request\` in chat to search for anything.`
  );
}

/** Finds or creates the forum's Discover tag. Returns its ID, or null if it can't. */
async function discoverTagId(forum) {
  const norm = (name) => name.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
  const existing = forum.availableTags.find((tag) => norm(tag.name) === norm(DISCOVER_TAG.name));
  if (existing) return existing.id;
  try {
    const updated = await forum.setAvailableTags([...forum.availableTags, DISCOVER_TAG], 'Discovery post tag');
    return updated.availableTags.find((tag) => norm(tag.name) === norm(DISCOVER_TAG.name))?.id ?? null;
  } catch (error) {
    console.warn(`Discovery: couldn't create the Discover tag in <#${forum.id}>: ${error.message}`);
    return null;
  }
}

/** Creates the Discover post in a forum: intro starter message, pinned and locked. Returns { thread, warnings }. */
async function createForumPost(forum) {
  const warnings = [];
  const tagId = await discoverTagId(forum);
  const thread = await forum.threads.create({
    name: POST_NAME,
    autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek,
    appliedTags: tagId ? [tagId] : [],
    message: { content: introText(), allowedMentions: { parse: [] } },
    reason: 'Discovery feeds',
  });
  try {
    await thread.pin('Keep discovery at the top of the forum');
  } catch (error) {
    // Forums allow one pinned post.
    warnings.push(`couldn't pin the post (${error.message}). If another post is pinned, unpin it and pin this one`);
  }
  try {
    await thread.setLocked(true, 'Only the bot and mods post here');
  } catch (error) {
    warnings.push(`couldn't lock the post (${error.message})`);
  }
  return { thread, warnings };
}

/**
 * Where a guild's feed messages go: the text channel, or the Discover post in a
 * forum (re-created if it was deleted, un-archived if it went quiet).
 */
const resolving = new Map(); // guildId -> in-flight resolve, so parallel refreshes don't create two posts

function resolveTarget(client, guildId) {
  if (!resolving.has(guildId)) {
    resolving.set(guildId, resolveTargetNow(client, guildId).finally(() => resolving.delete(guildId)));
  }
  return resolving.get(guildId);
}

async function resolveTargetNow(client, guildId) {
  const setup = store.getGuild(guildId);
  if (!setup) return null;
  const channel = await fetchRaw(client, setup.channelId);
  if (!channel) return null;
  if (!isForum(channel)) return channel.isTextBased() ? channel : null;

  let thread = setup.threadId ? await fetchRaw(client, setup.threadId) : null;
  if (!thread || thread.parentId !== channel.id) {
    ({ thread } = await createForumPost(channel));
    store.setGuild(guildId, { ...setup, threadId: thread.id, messages: {} });
    console.log(`Discovery: created the Discover post in forum ${channel.id}.`);
  } else if (thread.archived) {
    await thread.setArchived(false, 'Refreshing discovery feeds');
  }
  return thread;
}

/** Throws a user-facing error if the bot can't post in the channel (or create the post in a forum). */
export function assertCanPost(channel, me) {
  const perms = channel.permissionsFor(me);
  if (isForum(channel)) {
    const needed = [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.SendMessagesInThreads,
      PermissionFlagsBits.AttachFiles,
      PermissionFlagsBits.ManageThreads,
    ];
    if (!perms?.has(needed)) {
      throw new Error(
        `In <#${channel.id}> I need **View Channel**, **Create Posts**, **Send Messages in Posts**, **Attach Files** ` +
          'and **Manage Posts** (to pin, lock and wake the Discover post).',
      );
    }
    return;
  }
  const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles];
  if (channel.isThread?.()) needed.push(PermissionFlagsBits.SendMessagesInThreads);
  if (!perms?.has(needed)) {
    throw new Error(`I need **View Channel**, **Send Messages** and **Attach Files** (for posters) in <#${channel.id}>.`);
  }
}

/** Edits this guild's post for `facet`, or sends a new one if it's gone. */
async function publish(client, guildId, facet, feed) {
  const target = await resolveTarget(client, guildId);
  if (!target) {
    console.warn(`Discovery channel for guild ${guildId} is unavailable.`);
    return;
  }
  const messageId = store.getGuild(guildId)?.messages?.[facet];
  if (messageId) {
    try {
      const message = await target.messages.fetch(messageId);
      await message.edit(await renderFeed(facet, feed, pages.get(messageId) ?? 0));
      return;
    } catch (error) {
      if (error.code !== 10008) throw error; // 10008 = Unknown Message: it was deleted, post again.
    }
  }
  const message = await target.send(await renderFeed(facet, feed, 0));
  store.setMessageId(guildId, facet, message.id);
}

const refreshing = new Map(); // facet -> { running: Promise, again: boolean }
const retries = new Map(); // facet -> timeout for the next attempt after a failed refresh

function scheduleRetry(client, facet) {
  if (retries.has(facet)) return;
  const timer = setTimeout(() => {
    retries.delete(facet);
    refreshFacet(client, facet).catch((error) => console.error('Discovery retry failed:', error));
  }, config.discoveryRetryMs);
  timer.unref();
  retries.set(facet, timer);
}

function clearRetry(facet) {
  clearTimeout(retries.get(facet));
  retries.delete(facet);
}

/** Re-fetches one facet from Scryer and updates every guild's post for it. Concurrent calls coalesce. */
export function refreshFacet(client, facet) {
  const state = refreshing.get(facet);
  if (state) {
    state.again = true;
    return state.running;
  }
  const entry = { again: false };
  entry.running = (async () => {
    do {
      entry.again = false;
      const setups = store.allGuilds().filter((setup) => setup.facets.includes(facet));
      if (!setups.length) {
        feeds.delete(facet);
        break;
      }
      let feed;
      try {
        feed = await loadFeed(facet);
      } catch (error) {
        console.error(`Refreshing ${facet} discovery failed (keeping the current post, retrying in ${Math.round(config.discoveryRetryMs / 60_000)} min):`, error.message);
        scheduleRetry(client, facet);
        break;
      }
      clearRetry(facet);
      for (const setup of setups) {
        await publish(client, setup.guildId, facet, feed).catch((error) =>
          console.error(`Updating ${facet} discovery post in guild ${setup.guildId} failed:`, error.message),
        );
      }
    } while (entry.again);
  })().finally(() => refreshing.delete(facet));
  refreshing.set(facet, entry);
  return entry.running;
}

export async function refreshAll(client) {
  const facets = new Set(store.allGuilds().flatMap((setup) => setup.facets));
  for (const facet of FACET_ORDER.filter((f) => facets.has(f))) {
    await refreshFacet(client, facet);
  }
}

/** Deletes a setup's feed messages; with `wholePost`, deletes its forum post instead. */
async function deletePosts(client, setup, { wholePost = false } = {}) {
  if (!setup) return;
  for (const messageId of Object.values(setup.messages ?? {})) pages.delete(messageId);
  if (setup.threadId) {
    const thread = await fetchRaw(client, setup.threadId);
    if (!thread) return;
    if (wholePost) {
      await thread.delete('Discovery moved or removed').catch(() => {});
      return;
    }
    if (thread.archived) await thread.setArchived(false).catch(() => {});
    for (const messageId of Object.values(setup.messages ?? {})) {
      await thread.messages.delete(messageId).catch(() => {});
    }
    return;
  }
  const channel = await fetchRaw(client, setup.channelId);
  if (!channel?.isTextBased()) return;
  for (const messageId of Object.values(setup.messages ?? {})) {
    await channel.messages.delete(messageId).catch(() => {});
  }
}

/**
 * Saves a guild's discovery channel + facets and (re)posts the feeds there in a fixed order.
 * A forum gets one pinned, locked Discover post holding all the feeds; picking the same
 * forum again reuses that post.
 */
export async function configureGuild(client, guildId, channelId, facets) {
  const ordered = FACET_ORDER.filter((facet) => facets.includes(facet));
  const previous = store.getGuild(guildId);
  const channel = await fetchRaw(client, channelId);
  const warnings = [];

  let threadId = null;
  if (isForum(channel)) {
    const keep = previous?.threadId && previous.channelId === channelId ? await fetchRaw(client, previous.threadId) : null;
    await deletePosts(client, previous, { wholePost: !keep });
    if (keep) {
      threadId = keep.id;
    } else {
      const created = await createForumPost(channel);
      threadId = created.thread.id;
      warnings.push(...created.warnings);
    }
  } else {
    await deletePosts(client, previous, { wholePost: true });
  }
  store.setGuild(guildId, { channelId, ...(threadId ? { threadId } : {}), facets: ordered, messages: {} });

  const failed = [];
  for (const facet of ordered) {
    let feed;
    try {
      feed = await ensureFeed(facet);
    } catch (error) {
      // One slow facet shouldn't stop the others; the retry posts it once Scryer answers.
      console.error(`Loading ${facet} discovery failed during setup:`, error.message);
      failed.push(facet);
      scheduleRetry(client, facet);
      continue;
    }
    await publish(client, guildId, facet, feed);
  }
  return { failed, warnings, threadId };
}

export async function removeGuild(client, guildId) {
  await deletePosts(client, store.getGuild(guildId), { wholePost: true });
  store.deleteGuild(guildId);
}

async function wakeThread(channel) {
  if (channel?.isThread?.() && channel.archived) await channel.setArchived(false).catch(() => {});
}

export function isFeedInteraction(interaction) {
  return 'customId' in interaction && interaction.customId.startsWith(`${PREFIX}:`);
}

export async function handleFeedInteraction(interaction) {
  const [, facet, action, arg] = interaction.customId.split(':');
  if (!FACETS[facet]) return interaction.deferUpdate();

  const feed = await ensureFeed(facet);

  if (action === 'page') {
    // Posters download while rendering, so acknowledge first.
    await interaction.deferUpdate();
    await wakeThread(interaction.channel);
    const page = Number(arg);
    pages.set(interaction.message.id, page);
    await interaction.editReply(await renderFeed(facet, feed, page));
    return;
  }

  if (action === 'request') {
    wakeThread(interaction.channel); // fire and forget: the reply below must come within 3 s
    const item = arg === feed.version ? feed.items[Number(interaction.values[0])] : null;
    if (!item) {
      // The list refreshed since this message was rendered; show the fresh one.
      await interaction.deferUpdate();
      await interaction.editReply(await renderFeed(facet, feed, pages.get(interaction.message.id) ?? 0));
      await interaction.followUp({ content: 'This list was just refreshed. Please pick again.', flags: MessageFlags.Ephemeral });
      return;
    }
    await startRequestForResult(interaction, metadataResultFromDiscovery(item), facet);
    // Reset the select so the same title can be picked again by someone else.
    await renderFeed(facet, feed, pages.get(interaction.message.id) ?? 0)
      .then((payload) => interaction.message.edit(payload))
      .catch(() => {});
    return;
  }

  await interaction.deferUpdate();
}

/** Refreshes every configured feed now, then every `DISCOVERY_REFRESH_HOURS`. */
export function startDailyRefresh(client) {
  refreshAll(client).catch((error) => console.error('Discovery refresh failed:', error));
  setInterval(() => {
    refreshAll(client).catch((error) => console.error('Discovery refresh failed:', error));
  }, config.discoveryRefreshMs).unref();
}
