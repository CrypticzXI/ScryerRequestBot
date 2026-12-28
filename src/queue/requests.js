import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from 'discord.js';
import { config } from '../config.js';
import { Access, hasAccess } from '../roles.js';
import { addTitle } from '../scryer.js';
import { loadPosters, withPosters } from '../images.js';
import { createRequestPost, updateRequestPost } from './forum.js';

/**
 * Approval queue for Discord requests.
 *
 * A non-manager's request is saved here (data/requests.json) and posted to
 * REQUEST_QUEUE_CHANNEL_ID with Approve / Dismiss buttons. Approving calls
 * Scryer's addTitle, so nothing reaches Scryer until a manager says so. Button custom IDs carry the
 * request ID, so the buttons keep working across bot restarts.
 */

const PREFIX = 'rq';
const STATUS = { PENDING: 'pending', APPROVED: 'approved', DISMISSED: 'dismissed', FAILED: 'failed' };
const COLORS = { pending: 0xf59e0b, approved: 0x22c55e, dismissed: 0x6b7280, failed: 0xef4444 };
const FACET_LABELS = { MOVIE: 'Movie', SERIES: 'Series', ANIME: 'Anime' };

// ---------- persistence ----------

const file = path.resolve(config.dataDir, 'requests.json');
let requests = {};
try {
  requests = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') console.error(`Could not read ${file}, starting empty:`, error.message);
}

function save() {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(requests, null, 2));
  fs.renameSync(tmp, file);
}

// ---------- helpers ----------

export function queueEnabled() {
  return Boolean(config.requestQueueChannelId);
}


function subjectKey(facet, result) {
  const id = result.tmdbId ?? result.tvdbId ?? result.imdbId ?? `${result.name}|${result.year ?? ''}`;
  return `${facet}:${id}`.toLowerCase();
}

/** A still-pending request for the same title, if any. */
export function findPending(facet, result) {
  const key = subjectKey(facet, result);
  return Object.values(requests).find((r) => r.status === STATUS.PENDING && r.key === key) ?? null;
}

function displayName(request) {
  return request.result.year ? `${request.result.name} (${request.result.year})` : request.result.name;
}

function describeChoice(request) {
  const { choice, labels } = request;
  return [
    `**Quality Profile:** ${labels.profile}`,
    `**Root Folder:** \`${labels.root}\``,
    `**Monitored Status:** ${labels.monitor}`,
    labels.seasons ? `**Seasons:** ${labels.seasons}` : null,
  ].filter(Boolean);
}

async function renderCard(request) {
  const posters = await loadPosters([request.result.posterUrl], 'w250');
  const poster = posters.ref(request.result.posterUrl);
  const ts = (iso) => `<t:${Math.floor(new Date(iso).getTime() / 1000)}:R>`;

  const statusLine = {
    [STATUS.PENDING]: `🕒 **Pending approval** · requested ${ts(request.createdAt)}`,
    [STATUS.APPROVED]: `✅ **Approved** by <@${request.decidedBy}> ${ts(request.decidedAt)}`,
    [STATUS.DISMISSED]: `🚫 **Dismissed** by <@${request.decidedBy}> ${ts(request.decidedAt)}`,
    [STATUS.FAILED]: `⚠️ **Approval failed:** ${request.error ?? 'unknown error'}`,
  }[request.status];

  const lines = [
    `### ${displayName(request)}`,
    `${FACET_LABELS[request.facet]} · requested by <@${request.userId}>${request.threadId ? ` · <#${request.threadId}>` : ''}`,
    '',
    ...describeChoice(request),
    '',
    statusLine,
  ];

  const text = new TextDisplayBuilder().setContent(lines.join('\n'));
  const container = new ContainerBuilder().setAccentColor(COLORS[request.status]);
  if (poster) {
    container.addSectionComponents(
      new SectionBuilder().addTextDisplayComponents(text).setThumbnailAccessory(new ThumbnailBuilder().setURL(poster)),
    );
  } else {
    container.addTextDisplayComponents(text);
  }

  if (request.status === STATUS.PENDING || request.status === STATUS.FAILED) {
    container.addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`${PREFIX}:${request.id}:approve`)
          .setLabel(request.status === STATUS.FAILED ? 'Retry approve' : 'Approve')
          .setEmoji('✅')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`${PREFIX}:${request.id}:dismiss`)
          .setLabel('Dismiss')
          .setEmoji('🚫')
          .setStyle(ButtonStyle.Secondary),
      ),
    );
  }

  return withPosters(
    // Mention the requester in text without pinging them in the queue channel.
    { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } },
    posters,
  );
}

async function notifyRequester(client, request, content) {
  try {
    const user = await client.users.fetch(request.userId);
    await user.send(content);
  } catch (error) {
    // DMs closed or user left; not fatal.
    console.warn(`Couldn't DM ${request.userId} about request ${request.id}: ${error.message}`);
  }
}

// ---------- public API ----------

/**
 * Saves a pending request and posts it to the queue channel.
 * @returns the stored request
 */
export async function enqueue(client, { user, guildId, facet, result, choice, labels }) {
  const request = {
    id: randomBytes(6).toString('hex'),
    key: subjectKey(facet, result),
    status: STATUS.PENDING,
    guildId,
    userId: user.id,
    username: user.username,
    facet,
    // Keep only what addTitle and the card need.
    result: {
      name: result.name,
      year: result.year,
      status: result.status,
      overview: result.overview,
      posterUrl: result.posterUrl,
      externalIds: result.externalIds,
      smgId: result.smgId,
      tvdbId: result.tvdbId,
      tmdbId: result.tmdbId,
      imdbId: result.imdbId,
      sortTitle: result.sortTitle,
      slug: result.slug,
      runtimeMinutes: result.runtimeMinutes,
      language: result.language,
    },
    choice,
    labels,
    createdAt: new Date().toISOString(),
  };

  request.threadId = await createRequestPost(client, request, 'pending');
  const channel = await client.channels.fetch(config.requestQueueChannelId);
  const message = await channel.send(await renderCard(request));
  request.channelId = channel.id;
  request.messageId = message.id;
  requests[request.id] = request;
  save();
  return request;
}

/**
 * Records a request that skipped the queue (a manager's own), so it gets a forum
 * post and can be marked Available like any other.
 */
export async function recordDirectAdd(client, { user, guildId, facet, result, labels, titleId }) {
  if (!titleId) return null;
  const id = randomBytes(6).toString('hex');
  const now = new Date().toISOString();
  const request = {
    id,
    key: subjectKey(facet, result),
    status: STATUS.APPROVED,
    direct: true,
    guildId,
    userId: user.id,
    username: user.username,
    facet,
    result: {
      name: result.name,
      year: result.year,
      overview: result.overview,
      posterUrl: result.posterUrl,
      tmdbId: result.tmdbId,
      tvdbId: result.tvdbId,
      imdbId: result.imdbId,
    },
    labels,
    titleId,
    createdAt: now,
    decidedAt: now,
    decidedBy: user.id,
  };
  requests[id] = request;
  save();
  request.threadId = await createRequestPost(client, request, 'approved');
  save();
  return request;
}

/** Approved requests for a Scryer title that haven't been told it's available yet. */
export function approvedAwaitingImport(titleId) {
  return Object.values(requests).filter(
    (r) => r.status === STATUS.APPROVED && r.titleId === titleId && !r.notifiedAvailableAt,
  );
}

/** Any approved request for a Scryer title (most recent first). */
export function approvedRequestsFor(titleId) {
  return Object.values(requests)
    .filter((r) => r.status === STATUS.APPROVED && r.titleId === titleId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function markNotifiedAvailable(requestId) {
  const request = requests[requestId];
  if (!request) return;
  request.notifiedAvailableAt = new Date().toISOString();
  save();
}

/**
 * Called when Scryer has imported a title: flips the forum posts of approved
 * requests waiting for it to Available. Needs something watching Scryer's imports
 * to call it (the new-releases feed does).
 */
export async function onTitleAvailable(client, titleId, titleName) {
  for (const request of approvedAwaitingImport(titleId)) {
    await updateRequestPost(client, request.threadId, 'available', `🍿 **${titleName}** is now available. Enjoy!`);
    markNotifiedAvailable(request.id);
  }
}

export function isQueueInteraction(interaction) {
  return interaction.isButton() && interaction.customId.startsWith(`${PREFIX}:`);
}

/** Emits nothing itself; `onApproved` lets index.js refresh discovery feeds. */
export async function handleQueueInteraction(interaction, { onApproved } = {}) {
  const [, requestId, action] = interaction.customId.split(':');
  const request = requests[requestId];

  if (!request) {
    await interaction.reply({ content: 'That request no longer exists.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (!hasAccess(interaction, Access.MANAGER)) {
    await interaction.reply({ content: 'Only managers can approve or dismiss requests.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (request.status === STATUS.APPROVED || request.status === STATUS.DISMISSED) {
    await interaction.update(await renderCard(request));
    return;
  }

  // Acknowledge now: addTitle and poster rendering can exceed Discord's 3s window.
  await interaction.deferUpdate();
  request.decidedBy = interaction.user.id;
  request.decidedAt = new Date().toISOString();

  if (action === 'dismiss') {
    request.status = STATUS.DISMISSED;
    save();
    await interaction.editReply(await renderCard(request));
    await updateRequestPost(interaction.client, request.threadId, 'dismissed', "🚫 This request wasn't approved this time.");
    await notifyRequester(
      interaction.client,
      request,
      `🚫 Your request for **${displayName(request)}** wasn't approved this time.`,
    );
    return;
  }

  if (action === 'approve') {
    try {
      const added = await addTitle(request.result, request.choice);
      request.status = STATUS.APPROVED;
      request.titleId = added.title?.id ?? null;
      request.reusedExistingTitle = Boolean(added.reusedExistingTitle);
      delete request.error;
      if (added.reusedExistingTitle) request.notifiedAvailableAt = new Date().toISOString();
      save();
      await interaction.editReply(await renderCard(request));
      await updateRequestPost(
        interaction.client,
        request.threadId,
        added.reusedExistingTitle ? 'available' : 'approved',
        added.reusedExistingTitle
          ? '📚 Already in the library. Enjoy!'
          : "✅ Approved. It'll be marked **Available** once it's downloaded.",
      );
      onApproved?.({ facet: request.facet, titleId: request.titleId });
      await notifyRequester(
        interaction.client,
        request,
        added.reusedExistingTitle
          ? `📚 **${displayName(request)}** is already on the server. Enjoy!`
          : `✅ Your request for **${displayName(request)}** was approved and is on its way. 🍿`,
      );
    } catch (error) {
      console.error(`Approving request ${request.id} failed:`, error);
      request.status = STATUS.FAILED;
      request.error = error.message;
      save();
      await interaction.editReply(await renderCard(request));
    }
  }
}
