import { ChannelType, PermissionsBitField } from 'discord.js';
import { buildLayout, rulesText } from './layout.js';

/**
 * Plans and builds the layout from layout.js. Nothing is ever deleted: existing
 * roles/channels are reused (matched by saved ID, then by name), only missing
 * ones are created, and permissions are edited role by role (other overrides on
 * a channel are left alone).
 */

const normalise = (name) => (name ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function findRole(guild, savedId, name) {
  return guild.roles.cache.get(savedId) ?? guild.roles.cache.find((r) => normalise(r.name) === normalise(name)) ?? null;
}

function findChannel(guild, savedId, name, type, parentId) {
  const byId = savedId && guild.channels.cache.get(savedId);
  if (byId) return byId;
  const candidates = guild.channels.cache.filter((c) => c.type === type && normalise(c.name) === normalise(name));
  return candidates.find((c) => !parentId || c.parentId === parentId) ?? candidates.first() ?? null;
}

/** What /setup would create vs reuse. `saved` is settings.layoutIds. */
export function planLayout(guild, opts, saved = {}) {
  const layout = buildLayout(opts);
  const roles = layout.roles.map((r) => ({ ...r, existing: findRole(guild, saved[`role:${r.key}`], r.name) }));
  const categories = layout.categories.map((c) => ({
    ...c,
    existing: findChannel(guild, saved[`category:${c.key}`], c.name, ChannelType.GuildCategory),
  }));
  const channels = layout.channels.map((ch) => {
    const category = categories.find((c) => c.key === ch.category);
    return { ...ch, existing: findChannel(guild, saved[`channel:${ch.key}`], ch.name, ch.type, category.existing?.id) };
  });
  return { layout, roles, categories, channels };
}

export function describePlan(plan, mode = 'create') {
  const missing = mode === 'create' ? '➕ create' : '⚪ not found, skipped';
  const line = (item, label) => `${item.existing ? '♻️ use' : missing} ${label}`;
  return [
    '**Roles**',
    ...plan.roles.map((r) => line(r, `**${r.name}**`)),
    '',
    '**Channels**',
    ...plan.categories.flatMap((c) => [
      line(c, `📁 ${c.name}`),
      ...plan.channels.filter((ch) => ch.category === c.key).map((ch) => `　${line(ch, ch.type === ChannelType.GuildVoice ? `🔊 ${ch.name}` : `#${ch.name}`)}`),
    ]),
  ].join('\n');
}

function roleIdFor(key, ctx) {
  if (key === 'everyone') return ctx.guild.roles.everyone.id;
  if (key === 'bot') return ctx.botRoleId;
  return ctx.roleIds[key];
}

function overwritesFor(perms, ctx) {
  return Object.entries(perms)
    .map(([key, { allow, deny }]) => ({ id: roleIdFor(key, ctx), allow, deny }))
    .filter((o) => o.id);
}

/** Applies one channel's permissions role by role (merging; other roles untouched). */
async function editOverwrites(channel, perms, ctx, keys = Object.keys(perms)) {
  for (const key of keys) {
    const id = roleIdFor(key, ctx);
    if (!id || !perms[key]) continue;
    const options = {};
    for (const flag of perms[key].allow) options[new PermissionsBitField(flag).toArray()[0]] = true;
    for (const flag of perms[key].deny) options[new PermissionsBitField(flag).toArray()[0]] = false;
    await channel.permissionOverwrites.edit(id, options, { reason: '/setup' });
  }
}

function botRoleId(guild) {
  const me = guild.members.me;
  return me?.roles?.botRole?.id ?? me?.roles?.highest?.id ?? null;
}

/**
 * Builds or repairs the layout.
 * @param mode 'create' | 'repair' | 'adopt'
 *   create: create missing items, set full permissions on new ones, bot permissions on reused ones
 *   repair: full permissions on everything that exists; creates nothing
 *   adopt:  like repair but only the bot's own permissions (unless opts.fixPermissions)
 */
export async function applyLayout(guild, plan, mode, opts = {}) {
  const log = [];
  const ctx = { guild, roleIds: {}, botRoleId: botRoleId(guild) };
  const ids = {};

  for (const role of plan.roles) {
    let r = role.existing;
    if (!r && mode === 'create') {
      r = await guild.roles.create({ name: role.name, color: role.color, hoist: role.hoist, permissions: role.permissions, reason: '/setup' });
      log.push(`➕ role ${role.name}`);
    }
    if (r) ctx.roleIds[role.key] = ids[`role:${role.key}`] = r.id;
  }

  const created = new Set();
  for (const category of plan.categories) {
    let c = category.existing;
    if (!c && mode === 'create') {
      c = await guild.channels.create({
        name: category.name,
        type: ChannelType.GuildCategory,
        permissionOverwrites: overwritesFor(category.perms, ctx),
        reason: '/setup',
      });
      log.push(`➕ category ${category.name}`);
    } else if (c && mode === 'repair') {
      await editOverwrites(c, category.perms, ctx);
    }
    if (c) ids[`category:${category.key}`] = c.id;
    category.channelRef = c;
  }

  const channelRefs = {};
  for (const ch of plan.channels) {
    let c = ch.existing;
    const parent = plan.categories.find((x) => x.key === ch.category).channelRef;
    if (!c && mode === 'create') {
      c = await guild.channels.create({
        name: ch.name,
        type: ch.type,
        parent: parent?.id,
        topic: ch.topic,
        availableTags: ch.tags,
        permissionOverwrites: overwritesFor(ch.perms, ctx),
        reason: '/setup',
      });
      created.add(ch.key);
      log.push(`➕ ${ch.type === ChannelType.GuildVoice ? '🔊' : '#'}${ch.name}`);
    } else if (c) {
      const full = mode === 'repair' || (mode === 'adopt' && opts.fixPermissions);
      await editOverwrites(c, ch.perms, ctx, full ? undefined : ['bot']);
      if (ch.tags && c.type === ChannelType.GuildForum) {
        const have = new Set(c.availableTags.map((t) => normalise(t.name)));
        const missing = ch.tags.filter((t) => !have.has(normalise(t.name)));
        if (missing.length) {
          await c.setAvailableTags([...c.availableTags, ...missing], '/setup');
          log.push(`🏷️ added ${missing.map((t) => t.name).join(', ')} to #${c.name}`);
        }
      }
    }
    if (c) {
      ids[`channel:${ch.key}`] = c.id;
      channelRefs[ch.key] = c;
    }
  }

  return { ids, channelRefs, created, log };
}

/** Posts the generic rules (only into a rules channel with no bot posts yet). */
export async function postRulesIfEmpty(channel, brand, botUserId) {
  const recent = await channel.messages.fetch({ limit: 20 }).catch(() => null);
  if (recent?.some((m) => m.author.id === botUserId)) return false;
  await channel.send({ content: rulesText(brand), allowedMentions: { parse: [] } });
  return true;
}

/** settings.json values for what was built. */
export function settingsFromIds(ids, plan, opts) {
  const ch = (key) => ids[`channel:${key}`] ?? null;
  const role = (key) => plan.roles.find((r) => r.key === key);
  return {
    brandName: opts.brand,
    requestRoleName: role('member').name,
    managerRoleName: role('mod').name,
    memberRoleId: ids['role:guest'] ?? null,
    rulesChannelId: ch('rules'),
    requestChannelIds: ch('general') ? [ch('general')] : null,
    requestForumChannelId: ch('requests'),
    requestQueueChannelId: ch('queue'),
    newReleasesChannelId: ch('releases'),
    upcomingChannelId: ch('releases'),
    statusChannelId: ch('status'),
    layoutIds: ids,
  };
}
