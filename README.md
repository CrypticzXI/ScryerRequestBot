# Scryer Request Bot

A Discord bot for your self-hosted [Scryer](https://github.com/scryer-media/scryer). Your friends can request movies, TV shows and anime from Discord, browse what's new, and managers can kick off searches.

## What you get

| Command | Who | What it does |
|---|---|---|
| `/request` | Scryer Request | Search for a movie, show or anime, pick it, choose quality / folder / monitoring / seasons, and it's added to Scryer. |
| `/discovery` | Scryer Manager | Pick a channel and the bot posts **Movies**, **TV Shows** and **Anime** feeds from Scryer's Discovery page. They refresh daily and after every request, and anyone with Scryer Request can request straight from them. |
| `/forcesearch` | Scryer Manager | Tell Scryer to search for everything missing, or for one title (`query`), and see what it grabbed. |

The bot creates the **Scryer Request** and **Scryer Manager** roles itself. Admins can always use everything.

## Approval queue and request forum

Optional, switched on from `.env`:

- **Approval queue** (`REQUEST_QUEUE_CHANNEL_ID`): requests from people without
  the manager role are posted to a managers-only channel with **Approve** /
  **Dismiss** buttons. Nothing is added to Scryer until a manager approves, and
  the requester gets a DM either way. A title that is already waiting can't be
  requested twice. Managers' own requests skip the queue (`MANAGERS_SKIP_QUEUE`).
  Buttons keep working after a restart; the queue is saved in `data/requests.json`.
- **Request forum** (`REQUEST_FORUM_CHANNEL_ID`): every request gets its own
  bot-created forum post (title, poster, requester) tagged **Pending**, then
  **Approved** or **Dismissed**, then **Available** once Scryer has imported it.
  Managers' own requests get a post too.
  The bot creates the four tags if it has Manage Channels on the forum; otherwise
  add them yourself. In the forum the bot needs View Channel, Send Messages,
  Send Messages in Threads, Embed Links, Attach Files, Read Message History and
  Manage Threads. **Available** is set when the new-releases feed
  (`NEW_RELEASES_CHANNEL_ID`) sees the title arrive.
- **Quality allowlist** (`REQUEST_QUALITY_PROFILES`): non-managers only see these
  profiles in the request form, and the bot rejects anything else.

The queue channel needs the bot to have View Channel, Send Messages, Embed Links
and Attach Files. For DMs, members need "Direct messages from server members" on.

## Setup (about 5 minutes)

### 1. Make the Discord bot
1. Go to https://discord.com/developers/applications → **New Application**.
2. Copy the **Application ID** from *General Information*.
3. Open **Bot** → **Reset Token** → copy the token.
4. Open **OAuth2 → URL Generator**:
   - Scopes: `bot`, `applications.commands`
   - Bot permissions: `View Channels`, `Send Messages`, `Attach Files`, `Embed Links`, `Manage Roles`
5. Open the generated link and add the bot to your server.

### 2. Get a Scryer API key
In Scryer go to **Settings → API Keys** and create one. It starts with `ska`.

### 3. Configure
Copy `.env.example` to `.env` and fill in:

```env
DISCORD_TOKEN=your-bot-token
DISCORD_CLIENT_ID=your-application-id
DISCORD_GUILD_ID=your-server-id
SCRYER_URL=http://localhost:8080
SCRYER_API_TOKEN=ska...
```

To get IDs like `DISCORD_GUILD_ID`, turn on *Developer Mode* in Discord (Settings → Advanced), then right-click your server → **Copy Server ID**.

### 4. Run it

With Node.js 22+:

```bash
npm install
npm start
```

Or with Docker, using the prebuilt image (amd64 + arm64). Put your `.env` next to [`docker-compose.yml`](docker-compose.yml), then run:

```bash
docker compose up -d
```

Or without compose:

```bash
docker run -d --name scryer-request-bot --restart unless-stopped --env-file .env -e DATA_DIR=/app/data -v ./data:/app/data ghcr.io/crypticzxi/scryerrequestbot:latest
```

To update: `docker compose pull && docker compose up -d`.

### 5. In Discord
1. Give people the **Scryer Request** role, and yourself or your mods **Scryer Manager**.
2. Run `/discovery channel:#discovery` and pick which feeds you want.
3. Try `/request`.

## Optional settings

| Setting | Default | What it does |
|---|---|---|
| `REQUEST_CHANNEL_IDS` | any channel | Only allow `/request` in these channels (comma-separated IDs) |
| `REQUEST_SHOW_OPTIONS` | `true` | Show the library / quality / monitoring form on Confirm. `false` skips it and uses Scryer's defaults: default library and root folder, that library's quality profile, monitored (whole show for series). |
| `REQUEST_TAGS` | none | Scryer tags added to every title requested from Discord (comma-separated), e.g. `discord-request` |
| `REQUEST_USER_TAG_PREFIX` | none | Also tag each title with this prefix + the requester's Discord username, e.g. `discord-` → `discord-dave` |

Scryer only accepts tags that are defined in Settings → Tags. The bot creates missing ones itself if its API key can manage catalog settings; otherwise it requests without them.
| `DISCOVERY_REFRESH_HOURS` | `24` | How often the discovery feeds refresh |
| `DISCOVERY_MAX_ITEMS` | `50` | Titles per feed (5 per page) |
| `SCRYER_LANGUAGE` | `eng` | Metadata language |
| `REQUEST_ROLE_NAME` / `MANAGER_ROLE_NAME` | `Scryer Request` / `Scryer Manager` | Use different role names |

## Feeds

- **Discovery** (`/discovery`): pick a text channel, or a **forum** to get one
  pinned, locked **Discover** post holding every feed, which stays at the top of
  the forum (the bot needs Manage Posts there to pin, lock and un-archive it).
  Scryer builds personalised discovery slowly the first time, so discovery waits
  up to `DISCOVERY_TIMEOUT_SECONDS` (180). A failed refresh keeps the current post
  and retries after `DISCOVERY_RETRY_MINUTES` (15); a feed that doesn't load in
  time doesn't block the others.
- **New releases** (`NEW_RELEASES_CHANNEL_ID`): polls Scryer's import history and
  posts new arrivals with posters. A show's episodes are batched into one post
  (`NEW_RELEASES_SETTLE_MINUTES`), upgrades are skipped, and the existing backlog
  isn't posted on first start. Other code can listen for `importEvents` →
  `available` ({ titleId, name }).
- **Upcoming** (`UPCOMING_CHANNEL_ID`, `UPCOMING_DAY`, `UPCOMING_HOUR`,
  `UPCOMING_DAYS`, `UPCOMING_MONITORED_ONLY`): a weekly "Coming to …" post from
  Scryer's calendar. `/upcoming` shows the same list on demand.
- `BRAND_NAME` sets the name used in these posts (default `Scryer`).
## Server management

Optional tools for running the Discord server the bot lives in.

- **Rules gate** (`RULES_CHANNEL_ID` + `MEMBER_ROLE_ID`): posts an **Accept rules**
  button in your rules channel that gives the member role (for example a Guest
  role). Hide the rest of the server from `@everyone` and open it to that role.
  The bot's role must sit above that role. Change the text with `RULES_BUTTON_TEXT`.
- **`/promote`**, or right-click a member → Apps → **Promote to …**: gives someone
  the request role (`REQUEST_ROLE_NAME`) and DMs them. Managers only. If the rules
  gate is on, they must have accepted the rules first.
- **`/post`** and right-click a bot message → Apps → **Edit bot post**: managers
  post or edit messages as the bot through a form (useful for rules and
  announcements). Hidden from members by default (Manage Messages).

### `/setup` and `data/settings.json`

`/setup` (Administrator only) builds or fixes the server layout from a template:
roles (mod / Member / Guest), START HERE (rules, announcements), CHAT (general,
requests forum, new releases, voice) and SUPPORT (help, server status, request
queue), with the standard permission overwrites. It shows a preview with
Apply / Cancel before changing anything.

- `/setup create brand:<name>`: create what's missing. Turn off parts you don't
  use with `forum:false`, `queue:false` or `releases:false`.
- `/setup adopt`: point the bot at channels and roles you already have. Only the
  bot's own permissions are changed unless you add `fix_permissions:true`.
- `/setup repair`: put the standard permissions back on every saved channel.

The resulting channel/role IDs and names are saved to `data/settings.json`, which
takes priority over `.env` for those settings (the log lists which ones it uses).
Delete the file to go back to `.env` only. Tokens and URLs always stay in `.env`.
The forum, queue and releases channels are only used if those features are
present.

## Troubleshooting

- **Commands don't show up:** set `DISCORD_GUILD_ID`. Without it, Discord can take up to an hour to show the commands.
- **Roles weren't created:** the bot needs **Manage Roles**. You can also create the two roles yourself with those exact names.
- **No posters:** the bot needs **Attach Files** in that channel.
- **"Could not reach Scryer":** check `SCRYER_URL`. In Docker, use Scryer's container name instead of `localhost`, e.g. `http://scryer:8080`.
