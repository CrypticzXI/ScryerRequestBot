import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { config } from './config.js';

/**
 * Rules gate: posts one "Accept rules" button in RULES_CHANNEL_ID; clicking it
 * gives MEMBER_ROLE_ID. Lock the rest of the server to that role, so new members
 * only see #rules until they accept. The bot's own role must sit above the
 * member role (Discord only lets bots assign roles below their own).
 */

const BUTTON_ID = 'rules:accept';

export function rulesGateEnabled() {
  return Boolean(config.rulesChannelId && config.memberRoleId);
}

function buttonRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(BUTTON_ID).setLabel('Accept rules').setEmoji('🍿').setStyle(ButtonStyle.Danger),
  );
}

/** Posts the button once; on restart it finds the existing post instead of posting again. */
export async function ensureRulesButton(client) {
  if (!rulesGateEnabled()) return;
  try {
    const channel = await client.channels.fetch(config.rulesChannelId);
    const recent = await channel.messages.fetch({ limit: 50 });
    const existing = recent.find(
      (message) =>
        message.author.id === client.user.id &&
        message.components.some((row) => row.components?.some((component) => component.customId === BUTTON_ID)),
    );
    if (existing) return;
    await channel.send({ content: config.rulesButtonText, components: [buttonRow()] });
    console.log(`Posted the Accept rules button in #${channel.name}.`);
  } catch (error) {
    console.error(`Couldn't set up the rules button in ${config.rulesChannelId}:`, error.message);
  }
}

export function isRulesInteraction(interaction) {
  return interaction.isButton() && interaction.customId === BUTTON_ID;
}

export async function handleRulesInteraction(interaction) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!interaction.inGuild() || !rulesGateEnabled()) {
    await interaction.reply({ content: 'The rules gate is not set up.', ...ephemeral });
    return;
  }

  const member = await interaction.guild.members.fetch(interaction.user.id);
  if (member.roles.cache.has(config.memberRoleId)) {
    await interaction.reply({ content: "You've already accepted. Enjoy! 🍿", ...ephemeral });
    return;
  }

  const me = interaction.guild.members.me ?? (await interaction.guild.members.fetchMe());
  const role = await interaction.guild.roles.fetch(config.memberRoleId);
  if (!role || !me.permissions.has(PermissionFlagsBits.ManageRoles) || me.roles.highest.comparePositionTo(role) <= 0) {
    console.error('Rules gate: missing Manage Roles, MEMBER_ROLE_ID is wrong, or the bot role is below the member role.');
    await interaction.reply({ content: "I couldn't give you access. Let an admin know.", ...ephemeral });
    return;
  }

  await member.roles.add(role, 'Accepted the server rules');
  console.log(`Rules accepted by ${interaction.user.tag}; gave ${role.name}.`);
  await interaction.reply({ content: 'Welcome in! 🎬 The rest of the server is unlocked.', ...ephemeral });
}
