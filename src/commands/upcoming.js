import { InteractionContextType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { Access, hasAccess, requireAccess } from '../roles.js';
import { postUpcoming, renderUpcoming, upcomingEnabled } from '../announcements.js';

export const data = new SlashCommandBuilder()
  .setName('upcoming')
  .setDescription("See what's coming to the server soon")
  .setContexts(InteractionContextType.Guild)
  .addIntegerOption((option) =>
    option.setName('days').setDescription('How many days ahead (default 7)').setMinValue(1).setMaxValue(31),
  )
  .addBooleanOption((option) =>
    option.setName('post').setDescription('Managers: post the weekly list to the upcoming channel now'),
  );

export async function execute(interaction) {
  if (!(await requireAccess(interaction, Access.REQUEST))) return;
  const post = interaction.options.getBoolean('post') ?? false;

  if (post) {
    if (!hasAccess(interaction, Access.MANAGER)) {
      await interaction.reply({ content: 'Only managers can post the upcoming list.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (!upcomingEnabled()) {
      await interaction.reply({ content: 'Set `UPCOMING_CHANNEL_ID` first.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await postUpcoming(interaction.client);
    await interaction.editReply('📅 Posted.');
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const days = interaction.options.getInteger('days') ?? 7;
  const payload = await renderUpcoming({ days });
  // deferReply already set ephemeral; editReply only needs the Components V2 flag.
  await interaction.editReply({ ...payload, flags: MessageFlags.IsComponentsV2 });
}
