import { ChannelType, PermissionFlagsBits as P } from 'discord.js';

/**
 * The server layout /setup builds: roles, categories, channels, and who can do
 * what in each channel. Permissions are written per role key:
 *   everyone · guest (accepted the rules) · member (can request) · mod · bot
 */

const RW = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AddReactions, P.EmbedLinks, P.AttachFiles, P.UseApplicationCommands];
const READ_ONLY = {
  allow: [P.ViewChannel, P.ReadMessageHistory, P.AddReactions],
  deny: [P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.CreatePrivateThreads],
};
const HIDDEN = { allow: [], deny: [P.ViewChannel] };
const BOT = {
  allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ReadMessageHistory, P.SendMessagesInThreads, P.ManageThreads, P.AddReactions],
  deny: [],
};
const MOD = { allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.ManageMessages, P.ManageThreads], deny: [] };
const VOICE = { allow: [P.ViewChannel, P.Connect, P.Speak, P.Stream, P.UseVAD], deny: [] };

export const FORUM_TAGS = [
  { name: 'Pending', emoji: { id: null, name: '🕒' } },
  { name: 'Approved', emoji: { id: null, name: '✅' } },
  { name: 'Available', emoji: { id: null, name: '🍿' } },
  { name: 'Dismissed', emoji: { id: null, name: '🚫' } },
  { name: 'Discover', emoji: { id: null, name: '🔎' } },
];

/**
 * @param {{ guestRole: string, memberRole: string, modRole: string,
 *           forum: boolean, queue: boolean, releases: boolean }} opts
 */
export function buildLayout(opts) {
  const roles = [
    { key: 'mod', name: opts.modRole, color: 0x3b82f6, hoist: true, permissions: [P.ManageMessages, P.ManageThreads, P.ModerateMembers, P.ManageNicknames] },
    { key: 'member', name: opts.memberRole, color: 0xe50914, hoist: false, permissions: [] },
    { key: 'guest', name: opts.guestRole, color: 0x99aab5, hoist: false, permissions: [] },
  ];

  const categories = [
    {
      key: 'start',
      name: 'START HERE',
      perms: {},
      channels: [
        { key: 'rules', name: 'rules', type: ChannelType.GuildText, topic: 'Read these, then hit Accept to get in.', perms: { everyone: READ_ONLY, bot: BOT, mod: MOD } },
        {
          key: 'announcements',
          name: 'announcements',
          type: ChannelType.GuildText,
          topic: 'News and maintenance notices.',
          perms: { everyone: READ_ONLY, bot: { allow: [...BOT.allow, P.MentionEveryone], deny: [] }, mod: MOD },
        },
      ],
    },
    {
      key: 'chat',
      name: 'CHAT',
      perms: { everyone: HIDDEN },
      channels: [
        { key: 'general', name: 'general', type: ChannelType.GuildText, topic: 'Chat, and /request things to watch.', perms: { everyone: HIDDEN, guest: { allow: RW, deny: [] }, member: { allow: RW, deny: [] }, bot: BOT, mod: MOD } },
        opts.forum && {
          key: 'requests',
          name: 'requests',
          type: ChannelType.GuildForum,
          topic: 'One post per request. Comment on any of them; use /request in #general to add one.',
          tags: FORUM_TAGS,
          perms: {
            everyone: HIDDEN,
            member: {
              allow: [P.ViewChannel, P.ReadMessageHistory, P.SendMessagesInThreads, P.AddReactions],
              deny: [P.SendMessages, P.CreatePublicThreads, P.CreatePrivateThreads],
            },
            bot: { allow: [...BOT.allow, P.ManageChannels], deny: [] },
            mod: MOD,
          },
        },
        opts.releases && { key: 'releases', name: 'new-releases', type: ChannelType.GuildText, topic: 'New arrivals and what is coming soon.', perms: { everyone: HIDDEN, member: READ_ONLY, bot: BOT, mod: MOD } },
        { key: 'voice', name: 'Voice Chat', type: ChannelType.GuildVoice, perms: { everyone: HIDDEN, guest: VOICE, member: VOICE, mod: VOICE } },
      ].filter(Boolean),
    },
    {
      key: 'support',
      name: 'SUPPORT',
      perms: { everyone: HIDDEN },
      channels: [
        { key: 'help', name: 'help', type: ChannelType.GuildText, topic: 'Something not working? Say what, on which device.', perms: { everyone: HIDDEN, guest: { allow: RW, deny: [] }, member: { allow: RW, deny: [] }, bot: BOT, mod: MOD } },
        { key: 'status', name: 'server-status', type: ChannelType.GuildText, topic: 'Automatic up/down notices.', perms: { everyone: HIDDEN, member: READ_ONLY, bot: BOT, mod: MOD } },
        opts.queue && { key: 'queue', name: 'request-queue', type: ChannelType.GuildText, topic: 'Requests waiting for approval (mods only).', perms: { everyone: HIDDEN, bot: BOT, mod: MOD } },
      ].filter(Boolean),
    },
  ];

  return { roles, categories, channels: categories.flatMap((c) => c.channels.map((ch) => ({ ...ch, category: c.key }))) };
}

/** Generic rules, posted as a normal bot message so "Edit bot post" can change it. */
export function rulesText(brand) {
  return `## 🎬 Welcome to ${brand}

Private server, friends only. Keep it that way and we're all good.

**1. Keep it private.** Don't share invite links, the ${brand} address or your login. If someone wants in, ask an admin.
**2. Your account is yours.** One person per account. No lending logins.
**3. Requests go through /request.** Use \`/request\` in #general. It checks what's already on ${brand} and queues it properly. Requests may need approval, so give it time.
**4. Be reasonable.** Request things you'll actually watch, not whole back catalogues "just in case".
**5. No spoilers.** Wrap them like ||this||, or keep them in the request's post.
**6. Something broken? Post in #help.** Say what you were watching, on what device, and what happened.
**7. It's a hobby, not a subscription.** Things go down for maintenance sometimes. Check #server-status first.
**8. Be decent.** No abuse, no spam, no NSFW.

Breaking these gets a warning, then access removed. 🍿`;
}
