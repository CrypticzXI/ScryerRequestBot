import { randomBytes } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../config.js';
import { readSettings, restartSoon, writeSettings } from '../settings.js';
import { applyLayout, describePlan, planLayout, postRulesIfEmpty, settingsFromIds } from '../setup/build.js';

/**
 * /setup create  – build the whole server layout (roles, channels, permissions,
 *                  forum tags, rules post, status webhook) and save the IDs.
 * /setup adopt   – use channels/roles you already have; save their IDs.
 * /setup repair  – put every saved channel's permissions back.
 * Owner/Administrator only. Saves to data/settings.json, then restarts the bot.
 */

const ACCENT = 0xe50914;
const PREFIX = 'setup';
const pending = new Map(); // token -> { userId, mode, opts, saved, expires }

export const data = new SlashCommandBuilder()
  .setName('setup')
  .setDescription('Build or adopt the server layout for this bot (admins only)')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .addSubcommand((sub) =>
    sub
      .setName('create')
      .setDescription('Create the roles and channels (reuses any that already exist)')
      .addStringOption((o) => o.setName('brand').setDescription('What your users call the service, e.g. MyFlix').setRequired(true).setMaxLength(40))
      .addStringOption((o) => o.setName('bot_nickname').setDescription("The bot's name in this server, e.g. MyFlixBot").setMaxLength(32))
      .addStringOption((o) => o.setName('guest_role').setDescription('Role for people who accepted the rules (default Guest)').setMaxLength(50))
      .addStringOption((o) => o.setName('member_role').setDescription('Role that can request (default Member)').setMaxLength(50))
      .addStringOption((o) => o.setName('mod_role').setDescription('Role that can approve (default mod)').setMaxLength(50))
      .addBooleanOption((o) => o.setName('forum').setDescription('Requests forum (one post per request). Default on'))
      .addBooleanOption((o) => o.setName('queue').setDescription('Approval queue channel for mods. Default on'))
      .addBooleanOption((o) => o.setName('releases').setDescription('New releases / upcoming channel. Default on')),
  )
  .addSubcommand((sub) =>
    sub
      .setName('adopt')
      .setDescription('Use channels and roles you already have, and save them')
      .addStringOption((o) => o.setName('brand').setDescription('What your users call the service').setRequired(true).setMaxLength(40))
      .addChannelOption((o) => o.setName('rules').setDescription('Rules channel').setRequired(true).addChannelTypes(ChannelType.GuildText))
      .addChannelOption((o) => o.setName('general').setDescription('Where people use /request').setRequired(true).addChannelTypes(ChannelType.GuildText))
      .addRoleOption((o) => o.setName('guest_role').setDescription('Role the Accept button gives').setRequired(true))
      .addRoleOption((o) => o.setName('member_role').setDescription('Role that can request').setRequired(true))
      .addRoleOption((o) => o.setName('mod_role').setDescription('Role that can approve').setRequired(true))
      .addChannelOption((o) => o.setName('requests_forum').setDescription('Requests forum').addChannelTypes(ChannelType.GuildForum))
      .addChannelOption((o) => o.setName('request_queue').setDescription('Approval queue channel').addChannelTypes(ChannelType.GuildText))
      .addChannelOption((o) => o.setName('new_releases').setDescription('New releases / upcoming channel').addChannelTypes(ChannelType.GuildText))
      .addChannelOption((o) => o.setName('server_status').setDescription('Server status channel').addChannelTypes(ChannelType.GuildText))
      .addChannelOption((o) => o.setName('announcements').setDescription('Announcements channel').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addChannelOption((o) => o.setName('help').setDescription('Help channel').addChannelTypes(ChannelType.GuildText, ChannelType.GuildForum))
      .addBooleanOption((o) => o.setName('fix_permissions').setDescription("Also apply the standard permissions (default: only the bot's own)"))
      .addStringOption((o) => o.setName('bot_nickname').setDescription("The bot's name in this server").setMaxLength(32)),
  )
  .addSubcommand((sub) => sub.setName('repair').setDescription('Put the standard permissions back on every saved channel'));

function isAdmin(interaction) {
  return interaction.guild.ownerId === interaction.user.id || interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
}

function previewEmbed(title, body, footer) {
  return new EmbedBuilder().setColor(ACCENT).setTitle(title).setDescription(body.slice(0, 4000)).setFooter({ text: footer });
}

function buttons(token, label) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${PREFIX}:go:${token}`).setLabel(label).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`${PREFIX}:cancel:${token}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
  );
}

function optsFromCreate(o) {
  return {
    brand: o.getString('brand', true).trim(),
    botNickname: o.getString('bot_nickname')?.trim() || null,
    guestRole: o.getString('guest_role')?.trim() || 'Guest',
    memberRole: o.getString('member_role')?.trim() || 'Member',
    modRole: o.getString('mod_role')?.trim() || 'mod',
    forum: o.getBoolean('forum') ?? true,
    queue: o.getBoolean('queue') ?? true,
    releases: o.getBoolean('releases') ?? true,
  };
}

function optsFromAdopt(o) {
  const guest = o.getRole('guest_role', true);
  const member = o.getRole('member_role', true);
  const mod = o.getRole('mod_role', true);
  const picked = {
    'channel:rules': o.getChannel('rules', true).id,
    'channel:general': o.getChannel('general', true).id,
    'channel:requests': o.getChannel('requests_forum')?.id,
    'channel:queue': o.getChannel('request_queue')?.id,
    'channel:releases': o.getChannel('new_releases')?.id,
    'channel:status': o.getChannel('server_status')?.id,
    'channel:announcements': o.getChannel('announcements')?.id,
    'channel:help': o.getChannel('help')?.id,
    'role:guest': guest.id,
    'role:member': member.id,
    'role:mod': mod.id,
  };
  return {
    opts: {
      brand: o.getString('brand', true).trim(),
      botNickname: o.getString('bot_nickname')?.trim() || null,
      guestRole: guest.name,
      memberRole: member.name,
      modRole: mod.name,
      forum: Boolean(picked['channel:requests']),
      queue: Boolean(picked['channel:queue']),
      releases: Boolean(picked['channel:releases']),
        fixPermissions: o.getBoolean('fix_permissions') ?? false,
    },
    saved: Object.fromEntries(Object.entries(picked).filter(([, v]) => v)),
  };
}

export async function execute(interaction) {
  if (!isAdmin(interaction)) {
    await interaction.reply({ content: 'Only the server owner or an Administrator can run setup.', flags: MessageFlags.Ephemeral });
    return;
  }
  const me = interaction.guild.members.me ?? (await interaction.guild.members.fetchMe());
  if (!me.permissions.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply({
      content:
        "Setup needs the bot to have **Administrator** while it runs (Discord won't let a bot grant permissions it doesn't have). " +
        'Turn it on for the bot\'s role in Server Settings → Roles, run setup, then turn it off again.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.guild.channels.fetch();
  await interaction.guild.roles.fetch();
  const sub = interaction.options.getSubcommand();
  const token = randomBytes(6).toString('hex');
  const savedIds = readSettings().layoutIds ?? {};

  if (sub === 'repair') {
    const s = readSettings();
    if (!s.layoutIds) {
      await interaction.reply({ content: 'Nothing saved yet. Run `/setup create` or `/setup adopt` first.', flags: MessageFlags.Ephemeral });
      return;
    }
    const opts = {
      brand: config.brandName,
      guestRole: 'Guest',
      memberRole: config.requestRoleName,
      modRole: config.managerRoleName,
      forum: Boolean(s.layoutIds['channel:requests']),
      queue: Boolean(s.layoutIds['channel:queue']),
      releases: Boolean(s.layoutIds['channel:releases']),
    };
    pending.set(token, { userId: interaction.user.id, mode: 'repair', opts, saved: s.layoutIds, expires: Date.now() + 600_000 });
    const plan = planLayout(interaction.guild, opts, s.layoutIds);
    await interaction.reply({
      embeds: [previewEmbed('Repair permissions', describePlan(plan, 'repair'), 'Sets the standard permissions on everything listed as "use". Other overrides stay.')],
      components: [buttons(token, 'Repair')],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const { opts, saved } = sub === 'create' ? { opts: optsFromCreate(interaction.options), saved: savedIds } : optsFromAdopt(interaction.options);
  pending.set(token, { userId: interaction.user.id, mode: sub, opts, saved, expires: Date.now() + 600_000 });
  const plan = planLayout(interaction.guild, opts, saved);
  const footer =
    sub === 'create'
      ? 'Nothing is deleted. Existing items are reused; their permissions are only changed for the bot.'
      : opts.fixPermissions
        ? 'Saves these IDs and applies the standard permissions to them. Nothing is created or deleted.'
        : "Saves these IDs and only adds the bot's own permissions. Nothing is created or deleted.";
  await interaction.reply({
    embeds: [previewEmbed(sub === 'create' ? `Set up ${opts.brand}` : `Adopt existing layout for ${opts.brand}`, describePlan(plan, sub), footer)],
    components: [buttons(token, sub === 'create' ? 'Create' : 'Save')],
    flags: MessageFlags.Ephemeral,
  });
}

export function isSetupInteraction(interaction) {
  return interaction.isButton() && interaction.customId.startsWith(`${PREFIX}:`);
}

export async function handleSetupInteraction(interaction) {
  const [, action, token] = interaction.customId.split(':');
  const job = pending.get(token);
  if (!job || job.expires < Date.now() || job.userId !== interaction.user.id) {
    await interaction.update({ content: 'This setup preview has expired. Run the command again.', embeds: [], components: [] });
    return;
  }
  pending.delete(token);
  if (action === 'cancel') {
    await interaction.update({ content: 'Setup cancelled. Nothing changed.', embeds: [], components: [] });
    return;
  }

  await interaction.update({ content: '⏳ Working…', embeds: [], components: [] });
  const guild = interaction.guild;
  try {
    await guild.channels.fetch();
    await guild.roles.fetch();
    const plan = planLayout(guild, job.opts, job.saved);
    const result = await applyLayout(guild, plan, job.mode, job.opts);
    const notes = [...result.log];

    if (job.mode === 'repair') {
      await interaction.editReply(`✅ Permissions repaired on ${Object.keys(result.ids).length} saved items.`);
      return;
    }

    if (job.opts.botNickname) {
      await guild.members.me.setNickname(job.opts.botNickname, '/setup').catch((e) => notes.push(`⚠️ nickname: ${e.message}`));
    }

    let webhookUrl = null;
    const status = result.channelRefs.status;
    if (job.mode === 'create' && status && result.created.has('status')) {
      const hook = await status.createWebhook({ name: `${job.opts.brand} Status`, reason: '/setup' });
      webhookUrl = hook.url;
    }

    const rules = result.channelRefs.rules;
    if (rules && (await postRulesIfEmpty(rules, job.opts.brand, interaction.client.user.id))) {
      notes.push(`📜 posted the rules in #${rules.name} (long-press → Apps → Edit bot post to change them)`);
    }

    const settings = settingsFromIds(result.ids, plan, job.opts);
    writeSettings(settings, { updatedBy: interaction.user.tag });

    const lines = [
      `✅ **${job.opts.brand}** is set up. Saved to \`data/settings.json\`.`,
      notes.length ? `\n${notes.join('\n')}` : '',
      webhookUrl ? `\n**#server-status webhook** (for Uptime Kuma etc., keep it private):\n${webhookUrl}` : '',
      '\n🔁 Restarting the bot to apply the settings (back in a few seconds; the Accept button is posted then).',
      "-# Remember to take Administrator off the bot's role again.",
    ];
    await interaction.editReply(lines.join('\n').slice(0, 2000));
    console.log(`/setup ${job.mode} by ${interaction.user.tag}: ${result.log.length} changes; restarting.`);
    restartSoon();
  } catch (error) {
    console.error('/setup failed:', error);
    await interaction.editReply(`⚠️ Setup stopped: ${error.message}\nAnything already created stays; run it again to finish.`);
  }
}
