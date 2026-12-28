import { Client, Events, GatewayIntentBits, MessageFlags, REST, Routes } from 'discord.js';
import { config, settingsInUse } from './config.js';
import * as request from './commands/request.js';
import * as discovery from './commands/discovery.js';
import * as forcesearch from './commands/forcesearch.js';
import * as upcoming from './commands/upcoming.js';
import { importEvents, startAnnouncements } from './announcements.js';
import * as post from './commands/post.js';
import * as promote from './commands/promote.js';
import * as setup from './commands/setup.js';
import { handleFeedInteraction, isFeedInteraction, refreshFacet, startDailyRefresh } from './discovery/feed.js';
import { handleSelectionInteraction, isSelectionInteraction } from './ui/selection.js';
import { ROLE_NAMES, setupRoles } from './roles.js';
import { setupForum } from './queue/forum.js';
import { handleQueueInteraction, isQueueInteraction, onTitleAvailable, queueEnabled } from './queue/requests.js';
import { ensureRulesButton, handleRulesInteraction, isRulesInteraction, rulesGateEnabled } from './rulesGate.js';

const commands = new Map([request, discovery, forcesearch, upcoming, post, promote, setup].map((command) => [command.data.name, command]));

async function registerCommands() {
  const rest = new REST().setToken(config.discordToken);
  const body = [
    ...[...commands.values()].map((command) => command.data.toJSON()),
    post.editData.toJSON(),
    promote.userContextData.toJSON(),
  ];
  const route = config.discordGuildId
    ? Routes.applicationGuildCommands(config.discordClientId, config.discordGuildId)
    : Routes.applicationCommands(config.discordClientId);
  await rest.put(route, { body });
  console.log(`Registered ${body.length} command(s) ${config.discordGuildId ? `in guild ${config.discordGuildId}` : 'globally'}.`);
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, async (ready) => {
  console.log(`Logged in as ${ready.user.tag}. Scryer: ${config.scryerGraphqlUrl}`);
  if (settingsInUse.length) console.log(`Using data/settings.json for: ${settingsInUse.join(', ')}`);
  if (config.requestChannelIds.length) {
    console.log(`/request restricted to channel(s): ${config.requestChannelIds.join(', ')}`);
  }
  console.log(`Access roles: ${Object.values(ROLE_NAMES).join(', ')} (Administrators always have access)`);
  if (queueEnabled()) console.log(`Approval queue: <#${config.requestQueueChannelId}>`);
  if (rulesGateEnabled()) console.log(`Rules gate: <#${config.rulesChannelId}> -> role ${config.memberRoleId}`);
  setupRoles(client);
  ensureRulesButton(client);
  try {
    await registerCommands();
  } catch (error) {
    console.error('Failed to register slash commands:', error);
  }
  startDailyRefresh(client);
  startAnnouncements(client);
  setupForum(client);
});

// When the new-releases feed sees a title arrive, mark its requests' forum posts Available.
importEvents.on('available', ({ titleId, name }) => {
  onTitleAvailable(client, titleId, name).catch((error) => console.error('Marking request available failed:', error));
});

// A new request changes what's "new" for that media type, so refresh its feed (debounced).
const pendingRefresh = new Map();
request.requestEvents.on('requested', ({ facet }) => {
  clearTimeout(pendingRefresh.get(facet));
  pendingRefresh.set(
    facet,
    setTimeout(() => {
      pendingRefresh.delete(facet);
      refreshFacet(client, facet).catch((error) => console.error('Discovery refresh failed:', error));
    }, 5_000),
  );
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      await commands.get(interaction.commandName)?.execute(interaction);
    } else if (interaction.isMessageContextMenuCommand() && interaction.commandName === post.editData.name) {
      await post.executeContext(interaction);
    } else if (interaction.isUserContextMenuCommand() && interaction.commandName === promote.userContextData.name) {
      await promote.executeUserContext(interaction);
    } else if (post.isPostModal(interaction)) {
      await post.handlePostModal(interaction);
    } else if (setup.isSetupInteraction(interaction)) {
      await setup.handleSetupInteraction(interaction);
    } else if (isRulesInteraction(interaction)) {
      await handleRulesInteraction(interaction);
    } else if (interaction.isMessageComponent() && isSelectionInteraction(interaction)) {
      await handleSelectionInteraction(interaction);
    } else if (interaction.isMessageComponent() && isFeedInteraction(interaction)) {
      await handleFeedInteraction(interaction);
    } else if (interaction.isMessageComponent() && discovery.isDiscoveryConfigInteraction(interaction)) {
      await discovery.handleConfigInteraction(interaction);
    } else if (isQueueInteraction(interaction)) {
      await handleQueueInteraction(interaction, { onApproved: (event) => request.requestEvents.emit('requested', event) });
    } else if (request.isRequestModal(interaction)) {
      await request.handleModalSubmit(interaction);
    }
  } catch (error) {
    console.error('Interaction failed:', error);
    if (!interaction.isRepliable()) return;
    const payload = { content: `⚠️ Something went wrong: ${error.message}`, flags: MessageFlags.Ephemeral };
    await (interaction.replied || interaction.deferred ? interaction.followUp(payload) : interaction.reply(payload)).catch(() => {});
  }
});

process.on('unhandledRejection', (error) => console.error('Unhandled rejection:', error));

client.login(config.discordToken);
