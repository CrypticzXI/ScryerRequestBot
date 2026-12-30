import {
  ApplicationCommandType,
  ContextMenuCommandBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../config.js';
import { Access, ROLE_NAMES, hasAccess } from '../roles.js';

/**
 * /promote (or right-click a member → Apps → "Promote to Member"): gives the
 * request role (REQUEST_ROLE_NAME, e.g. Member) to someone who has accepted the
 * rules (has MEMBER_ROLE_ID, e.g. Guest). Already a Member: nothing changes.
 * Mods are still granted by hand. Managers only.
 */

export const data = new SlashCommandBuilder()
  .setName('promote')
  .setDescription(`Give someone the ${ROLE_NAMES[Access.REQUEST]} role (mods only)`)
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
  .addUserOption((option) => option.setName('user').setDescription('Who to promote').setRequired(true));

export const userContextData = new ContextMenuCommandBuilder()
  .setName(`Promote to ${ROLE_NAMES[Access.REQUEST]}`.slice(0, 32))
  .setType(ApplicationCommandType.User)
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles);

async function promote(interaction, user) {
  const ephemeral = { flags: MessageFlags.Ephemeral };
  if (!hasAccess(interaction, Access.MANAGER)) {
    await interaction.reply({ content: 'Only mods and admins can promote people.', ...ephemeral });
    return;
  }
  if (user.bot) {
    await interaction.reply({ content: "Bots don't need promoting.", ...ephemeral });
    return;
  }

  const guild = interaction.guild;
  const roles = await guild.roles.fetch();
  const memberRole = roles.find((role) => role.name === ROLE_NAMES[Access.REQUEST]);
  if (!memberRole) {
    await interaction.reply({ content: `There's no **${ROLE_NAMES[Access.REQUEST]}** role in this server.`, ...ephemeral });
    return;
  }

  let target;
  try {
    target = await guild.members.fetch(user.id);
  } catch {
    await interaction.reply({ content: `${user} isn't in this server.`, ...ephemeral });
    return;
  }

  if (target.roles.cache.has(memberRole.id)) {
    await interaction.reply({ content: `${target} is already **${memberRole.name}**. Nothing changed.`, ...ephemeral });
    return;
  }
  if (config.memberRoleId && !target.roles.cache.has(config.memberRoleId)) {
    await interaction.reply({
      content: `${target} hasn't accepted the rules yet. They need to hit **Accept rules** in <#${config.rulesChannelId}> first.`,
      ...ephemeral,
    });
    return;
  }

  const me = guild.members.me ?? (await guild.members.fetchMe());
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles) || me.roles.highest.comparePositionTo(memberRole) <= 0) {
    await interaction.reply({
      content: `I can't give **${memberRole.name}**: I need Manage Roles, and my role has to be above it in Server Settings → Roles.`,
      ...ephemeral,
    });
    return;
  }

  await target.roles.add(memberRole, `Promoted by ${interaction.user.tag}`);
  console.log(`${interaction.user.tag} promoted ${target.user.tag} to ${memberRole.name}.`);

  let dmNote = '';
  try {
    await target.send(
      `🎉 You've been made a **${memberRole.name}** on **${interaction.guild.name}**! You can now request movies and shows with \`/request\`.`,
    );
  } catch {
    dmNote = ' (couldn\'t DM them; their DMs are closed)';
  }
  await interaction.reply({ content: `✅ ${target} is now **${memberRole.name}**.${dmNote}`, ...ephemeral });
}

export async function execute(interaction) {
  await promote(interaction, interaction.options.getUser('user', true));
}

export async function executeUserContext(interaction) {
  await promote(interaction, interaction.targetUser);
}
