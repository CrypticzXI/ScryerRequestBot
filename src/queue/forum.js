import { ChannelType, EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import { config } from '../config.js';
import { loadPosters, withPosters } from '../images.js';

/**
 * Request forum: one bot-created post per requested title, tagged with its
 * status (Pending → Approved → Available, or Dismissed). Members can't create
 * posts, only comment, so the forum only ever holds real requests.
 *
 * The bot finds the four status tags on the forum by name (emoji and case are
 * ignored). Missing tags are created if the bot has Manage Channels on the forum;
 * otherwise create them yourself: Pending, Approved, Available, Dismissed.
 */

export const STATUS_TAGS = {
  pending: { name: 'Pending', emoji: '🕒' },
  approved: { name: 'Approved', emoji: '✅' },
  available: { name: 'Available', emoji: '🍿' },
  dismissed: { name: 'Dismissed', emoji: '🚫' },
};
const COLORS = { pending: 0xf59e0b, approved: 0x22c55e, available: 0xe50914, dismissed: 0x6b7280 };
const FACET_LABELS = { MOVIE: 'Movie', SERIES: 'Series', ANIME: 'Anime' };

const tagIds = {};

export function forumEnabled() {
  return Boolean(config.requestForumChannelId);
}

const normalise = (name) => name.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

async function fetchForum(client) {
  const channel = await client.channels.fetch(config.requestForumChannelId);
  if (channel?.type !== ChannelType.GuildForum) {
    throw new Error(`REQUEST_FORUM_CHANNEL_ID ${config.requestForumChannelId} is not a forum channel`);
  }
  return channel;
}

/** Maps the status tags to the forum's tag IDs, creating any that are missing if allowed. */
export async function setupForum(client) {
  if (!forumEnabled()) return;
  try {
    const forum = await fetchForum(client);
    const find = (key) => forum.availableTags.find((tag) => normalise(tag.name) === normalise(STATUS_TAGS[key].name));
    const missing = Object.keys(STATUS_TAGS).filter((key) => !find(key));

    if (missing.length) {
      const me = forum.guild.members.me ?? (await forum.guild.members.fetchMe());
      if (forum.permissionsFor(me).has(PermissionFlagsBits.ManageChannels)) {
        await forum.setAvailableTags(
          [
            ...forum.availableTags,
            ...missing.map((key) => ({ name: STATUS_TAGS[key].name, emoji: { id: null, name: STATUS_TAGS[key].emoji } })),
          ],
          'Request status tags',
        );
        console.log(`Request forum: created tags ${missing.map((k) => STATUS_TAGS[k].name).join(', ')}.`);
      } else {
        console.warn(
          `Request forum: missing tags ${missing.map((k) => STATUS_TAGS[k].name).join(', ')}. ` +
            'Create them on the forum, or give the bot Manage Channels there.',
        );
      }
    }

    const fresh = await fetchForum(client);
    for (const key of Object.keys(STATUS_TAGS)) {
      const tag = fresh.availableTags.find((t) => normalise(t.name) === normalise(STATUS_TAGS[key].name));
      if (tag) tagIds[key] = tag.id;
    }
    console.log(`Request forum: <#${fresh.id}> (tags: ${Object.keys(tagIds).join(', ') || 'none'})`);
  } catch (error) {
    console.error('Request forum setup failed:', error.message);
  }
}

function displayName(request) {
  return request.result.year ? `${request.result.name} (${request.result.year})` : request.result.name;
}

async function starterMessage(request, status) {
  const posters = await loadPosters([request.result.posterUrl], 'w250');
  const poster = posters.ref(request.result.posterUrl);
  const embed = new EmbedBuilder()
    .setColor(COLORS[status])
    .setTitle(displayName(request))
    .setDescription(
      [
        request.result.overview ? request.result.overview.slice(0, 600) : null,
        '',
        `**${FACET_LABELS[request.facet] ?? request.facet}** · requested by <@${request.userId}>`,
        request.labels?.seasons ? `**Seasons:** ${request.labels.seasons}` : null,
      ]
        .filter((line) => line !== null)
        .join('\n')
        .trim(),
    )
    .setFooter({ text: 'Chat about this request below 👇' });
  if (poster) embed.setThumbnail(poster);
  // Mentioning the requester adds them to the post, so they see replies.
  return withPosters({ embeds: [embed], allowedMentions: { users: [request.userId] } }, posters);
}

/** Creates the forum post for a request and returns its thread ID (or null on failure). */
export async function createRequestPost(client, request, status) {
  if (!forumEnabled()) return null;
  try {
    const forum = await fetchForum(client);
    const thread = await forum.threads.create({
      name: displayName(request).slice(0, 100),
      message: await starterMessage(request, status),
      appliedTags: tagIds[status] ? [tagIds[status]] : [],
      reason: `Request by ${request.username}`,
    });
    return thread.id;
  } catch (error) {
    console.error(`Creating forum post for "${displayName(request)}" failed:`, error.message);
    return null;
  }
}

/** Sets the post's status tag (keeping any non-status tags) and optionally posts a note in it. */
export async function updateRequestPost(client, threadId, status, note) {
  if (!forumEnabled() || !threadId) return;
  try {
    const thread = await client.channels.fetch(threadId);
    if (!thread?.isThread()) return;
    if (thread.archived) await thread.setArchived(false, 'Request status changed');
    const statusIds = new Set(Object.values(tagIds));
    const keep = thread.appliedTags.filter((id) => !statusIds.has(id));
    if (tagIds[status]) await thread.setAppliedTags([...keep, tagIds[status]].slice(0, 5));
    if (note) await thread.send({ content: note, allowedMentions: { parse: [] } });
  } catch (error) {
    console.error(`Updating forum post ${threadId} failed:`, error.message);
  }
}
