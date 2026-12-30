import {
  ApplicationCommandType,
  ChannelType,
  ContextMenuCommandBuilder,
  EmbedBuilder,
  InteractionContextType,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { Access, hasAccess } from '../roles.js';

/**
 * Mod tools: post announcements as the bot (/post) and edit them later
 * (long-press / right-click a bot message → Apps → "Edit bot post").
 * Only managers (MANAGER_ROLE_NAME, admins, server owner) can use them; the
 * commands are also hidden from anyone without Manage Messages by default.
 */

const ACCENT = 0xe50914;
const PREFIX = 'post';
const PINGS = { none: null, here: '@here', everyone: '@everyone' };

export const data = new SlashCommandBuilder()
  .setName('post')
  .setDescription('Post a message or announcement as the bot (mods only)')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
  .addChannelOption((option) =>
    option
      .setName('channel')
      .setDescription('Where to post (default: this channel)')
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
  )
  .addStringOption((option) =>
    option
      .setName('style')
      .setDescription('Card (embed with a title) or plain text (default: card)')
      .addChoices({ name: 'Card', value: 'embed' }, { name: 'Plain text', value: 'plain' }),
  )
  .addStringOption((option) =>
    option
      .setName('ping')
      .setDescription('Notify people (default: nobody)')
      .addChoices({ name: 'Nobody', value: 'none' }, { name: '@here', value: 'here' }, { name: '@everyone', value: 'everyone' }),
  );

export const editData = new ContextMenuCommandBuilder()
  .setName('Edit bot post')
  .setType(ApplicationCommandType.Message)
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages);

function modal({ customId, title, heading = '', body = '', bodyRequired = true, style }) {
  const headingInput = new TextInputBuilder()
    .setCustomId('heading')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(256);
  if (heading) headingInput.setValue(heading);
  const bodyInput = new TextInputBuilder()
    .setCustomId('body')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(bodyRequired)
    .setMaxLength(style === 'plain' ? 2000 : 4000);
  if (body) bodyInput.setValue(body);

  const m = new ModalBuilder().setCustomId(customId).setTitle(title);
  if (style === 'embed') {
    m.addLabelComponents(new LabelBuilder().setLabel('Title (optional)').setTextInputComponent(headingInput));
  }
  m.addLabelComponents(
    new LabelBuilder()
      .setLabel('Message')
      .setDescription('Markdown works: **bold**, *italic*, lists, links, <#channel> and <@&role> mentions.')
      .setTextInputComponent(bodyInput),
  );
  return m;
}

function buildPayload(style, heading, body, ping) {
  const pingText = PINGS[ping] ?? null;
  const allowedMentions = { parse: pingText ? ['everyone'] : [] };
  if (style === 'plain') {
    const content = [pingText, body].filter(Boolean).join('\n');
    return { content, embeds: [], allowedMentions };
  }
  const embed = new EmbedBuilder().setColor(ACCENT).setDescription(body);
  if (heading) embed.setTitle(heading);
  return { content: pingText ?? '', embeds: [embed], allowedMentions };
}

async function denyUnlessManager(interaction) {
  if (hasAccess(interaction, Access.MANAGER)) return false;
  await interaction.reply({ content: 'Only mods and admins can do that.', flags: MessageFlags.Ephemeral });
  return true;
}

function missingPermissions(channel, me, style) {
  const needed = [
    [PermissionFlagsBits.ViewChannel, 'View Channel'],
    [PermissionFlagsBits.SendMessages, 'Send Messages'],
    ...(style === 'embed' ? [[PermissionFlagsBits.EmbedLinks, 'Embed Links']] : []),
  ];
  const perms = channel.permissionsFor(me);
  return needed.filter(([flag]) => !perms?.has(flag)).map(([, name]) => name);
}

// ---------- /post ----------

export async function execute(interaction) {
  if (await denyUnlessManager(interaction)) return;
  const channel = interaction.options.getChannel('channel') ?? interaction.channel;
  const style = interaction.options.getString('style') ?? 'embed';
  const ping = interaction.options.getString('ping') ?? 'none';

  if (![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel?.type)) {
    await interaction.reply({ content: 'Pick a text or announcement channel.', flags: MessageFlags.Ephemeral });
    return;
  }
  const missing = missingPermissions(channel, interaction.guild.members.me, style);
  if (missing.length) {
    await interaction.reply({
      content: `I can't post in <#${channel.id}>: I'm missing **${missing.join(', ')}** there.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.showModal(
    modal({ customId: `${PREFIX}:new:${channel.id}:${style}:${ping}`, title: `Post in #${channel.name}`.slice(0, 45), style }),
  );
}

// ---------- Edit bot post (message context menu) ----------

export async function executeContext(interaction) {
  if (await denyUnlessManager(interaction)) return;
  const message = interaction.targetMessage;

  if (message.author.id !== interaction.client.user.id || message.webhookId) {
    await interaction.reply({
      content: message.webhookId
        ? "That was posted by a webhook, not the bot, so the bot can't edit it. Delete it and repost with `/post`."
        : 'I can only edit messages I posted.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (message.flags.has(MessageFlags.IsComponentsV2) || message.components.length || message.thread || message.channel.isThread?.()) {
    await interaction.reply({
      content: 'That post is managed automatically by the bot, so it can only be edited by the bot itself.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const embed = message.embeds[0];
  const style = embed ? 'embed' : 'plain';
  // Keep any @here/@everyone line out of the editable text; it's preserved below.
  const pingLine = (message.content.match(/^@(here|everyone)$/m) ?? [])[0] ?? null;
  const ping = pingLine === '@here' ? 'here' : pingLine === '@everyone' ? 'everyone' : 'none';
  const body = embed ? (embed.description ?? '') : message.content.replace(/^@(here|everyone)\n?/m, '');

  await interaction.showModal(
    modal({
      customId: `${PREFIX}:edit:${message.channelId}:${message.id}:${style}:${ping}`,
      title: 'Edit bot post',
      heading: embed?.title ?? '',
      body,
      style,
    }),
  );
}

// ---------- modal submit ----------

export function isPostModal(interaction) {
  return interaction.isModalSubmit() && interaction.customId.startsWith(`${PREFIX}:`);
}

export async function handlePostModal(interaction) {
  if (await denyUnlessManager(interaction)) return;
  const parts = interaction.customId.split(':');
  const action = parts[1];
  const heading = interaction.fields.fields.has('heading') ? interaction.fields.getTextInputValue('heading').trim() : '';
  const body = interaction.fields.getTextInputValue('body').trim();

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (action === 'new') {
    const [, , channelId, style, ping] = parts;
    const channel = await interaction.client.channels.fetch(channelId);
    const sent = await channel.send(buildPayload(style, heading, body, ping));
    await interaction.editReply(`✅ Posted in <#${channelId}>: ${sent.url}\n-# To change it later: long-press / right-click it → Apps → **Edit bot post**.`);
    console.log(`${interaction.user.tag} posted ${sent.url}`);
    return;
  }

  if (action === 'edit') {
    const [, , channelId, messageId, style, ping] = parts;
    const channel = await interaction.client.channels.fetch(channelId);
    const message = await channel.messages.fetch(messageId);
    // Editing never re-pings: keep the original ping line, but don't notify again.
    const payload = buildPayload(style, heading, body, ping);
    payload.allowedMentions = { parse: [] };
    await message.edit(payload);
    await interaction.editReply(`✏️ Updated: ${message.url}`);
    console.log(`${interaction.user.tag} edited ${message.url}`);
  }
}
