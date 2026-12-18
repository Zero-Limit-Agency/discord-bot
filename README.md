# Zero Limit Agency Discord Bot

Node.js bot (`discord.js` v14) for Zero Limit Agency: it builds complete Discord servers from templates, welcomes new members, posts announcements, and watches the website status and social feeds.

## Installation
1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env`.
3. Fill in the environment variables you need.
4. Register the slash commands, then start the bot:
   ```bash
   npm run register-commands
   npm start
   ```

For development with automatic restart: `npm run dev`.

## Configuration
Only `DISCORD_TOKEN` is required to boot. Every other variable is optional: the matching feature turns itself off and logs why.

| Variable | Purpose |
| --- | --- |
| `DISCORD_TOKEN` | Bot token (required). |
| `CLIENT_ID`, `GUILD_ID` | Needed by `npm run register-commands` (guild-scoped commands). |
| `DISCORD_TEMPLATE_EXECUTION_ENABLED` | `true` to allow `/server setup` and `/template-create` to modify a server. Default `false`. |
| `DATA_DIR` | Folder for runtime state (guild setups, social watcher, build jobs). Default `.data`. Use a persistent volume in the cloud. |
| `NODE_ENV` | `production` stops writing debug files under `debug/`. |
| `STAFF_ROLE_IDS` | Comma-separated role IDs allowed to use staff commands (on top of Administrator and staff roles bound by the server builder). |
| `WELCOME_CHANNEL_ID` | Welcome channel. Falls back to the channel bound by the server builder. |
| `WELCOME_BANNER_URL`, `WELCOME_LOGO_URL` | Images for the welcome embed. |
| `STATUS_CHANNEL_ID`, `SITE_STATUS_URL`, `STATUS_CHECK_INTERVAL_MS` | Site status monitor (renames a channel). The channel falls back to the server builder binding. |
| `SOCIALS_CHANNEL_ID`, `SOCIAL_FEEDS_JSON`, `SOCIAL_CHECK_INTERVAL_MS` | Social feed auto-post (RSS/Atom). The channel falls back to the server builder binding. |
| `RULES_BANNER_URL` | Banner on top of `/rules-post`. |
| `LMSTUDIO_*`, `BUILD_*`, `AI_SKILLS_*`, `ATTACHMENT_*` | AI template generation with `/build` (needs a local LM Studio). |

Environment variables always take priority over what the server builder saved.

## Commands
| Command | Who | What |
| --- | --- | --- |
| `/server templates` | Staff | List available templates. |
| `/server preview template:` | Staff | Show the structure, roles and settings of a template and check it can be applied on this server. Changes nothing. |
| `/server setup template: [reset] [rollback]` | Staff with Manage Server | Build the server (roles, categories, channels, permissions, messages, server settings) after a confirmation button. |
| `/server status` | Staff | Show what was built on this server and which bot features are bound to it. |
| `/build prompt: [file]` | Staff | Generate a draft template with AI (LM Studio). Drafts appear in `/server templates`. |
| `/announce`, `/rules-post`, `/how-to-use-post`, `/links-post` | Staff | Post branded embeds. |
| `/status` | Everyone | Bot status. |
| `/template-create template: confirm:true [rollback]` | Staff | Apply a template without the confirmation buttons (scripted use). |

Staff commands are hidden by default to members without **Manage Server**. To give them to a staff role, open Server Settings → Integrations → the bot, and allow that role on the commands you want. The bot still checks `STAFF_ROLE_IDS` / Administrator / bound staff roles when a command runs.

## Server Builder

### Typical flow
1. Create an empty Discord server and invite the bot (see below). Discord no longer lets bots create servers themselves, so the bot configures a server you own.
2. Drag the bot's role to the **top** of the role list (Server Settings → Roles). A bot can only manage roles below its own.
3. Set `DISCORD_TEMPLATE_EXECUTION_ENABLED=true`.
4. Run `/server preview template:agence-zero-limit`, then `/server setup template:agence-zero-limit reset:true`.

`reset:true` first deletes the default channels Discord creates with a new server. For safety it is refused when the server has more than 10 channels or any custom role, and it never deletes the channel where you typed the command.

### What happens during `/server setup`
1. The template is validated, auto-repaired where possible and dry-run with a mock adapter.
2. A live preflight checks the bot permissions, name collisions, Discord limits, permissions the bot is not allowed to grant, and Community-only channel types.
3. After you confirm, the bot creates roles → categories → channels (with their permission overwrites applied at creation, so private channels are never public), posts the template messages, then applies the server settings.
4. If a role, category or channel creation fails, everything created by this run is deleted again (`rollback:false` keeps it). A failed message or setting is reported but does not cancel the build.
5. The created IDs and the template `bindings` are saved in `DATA_DIR/guild-setups/<guildId>.json`. The welcome message, site status, social feeds and staff checks start using them right away.

### Official templates
Stored in `templates/discord/`:
- `agence-zero-limit`: agency server with a services showcase, private client space and private team area.
- `communaute-gaming`: gaming community with game channels, voice rooms, a VIP zone and staff area.
- `createur-contenu`: content creator server with video/live announcements, supporters backstage and moderation.
- `boutique-en-ligne`: online shop with product showcase, promos, customer reviews, pre/after-sale support, a VIP space and a private team area.
- `esport-team`: esport team with a private roster area.

AI drafts from `/build` are saved in `templates/drafts/`.

### Template format
```jsonc
{
  "name": "My Server",
  "description": "Optional.",
  "roles": [
    { "id": "staff", "name": "Staff", "color": "#7A1632", "hoist": true, "mentionable": true,
      "permissions": ["view_channel", "kick_members", "moderate_members", "manage_messages"] }
  ],
  "categories": [
    { "id": "team", "name": "TEAM",
      "permissions": [
        { "target": "@everyone", "deny": ["view_channel"] },
        { "target": "staff", "allow": ["view_channel", "connect", "speak"] }
      ] }
  ],
  "channels": [
    { "id": "staff-chat", "name": "staff-chat", "type": "text", "categoryId": "team",
      "topic": "Optional", "slowmode": 5, "nsfw": false,
      "permissions": [{ "target": "staff", "deny": ["mention_everyone"] }] },
    { "id": "staff-voice", "name": "Staff Voice", "type": "voice", "categoryId": "team", "userLimit": 5 }
  ],
  "welcomeEmbeds": [
    { "channelId": "staff-chat", "title": "Welcome", "description": "Text", "color": "#7A1632",
      "fields": [{ "name": "Tip", "value": "Text", "inline": true }] }
  ],
  "onboardingChannelId": "staff-chat",
  "settings": {
    "serverName": "Optional new server name",
    "verificationLevel": "none | low | medium | high | very_high",
    "explicitContentFilter": "disabled | members_without_roles | all_members",
    "defaultNotifications": "all_messages | only_mentions",
    "systemChannelId": "channel id from this template",
    "rulesChannelId": "Community servers only",
    "publicUpdatesChannelId": "Community servers only",
    "afkChannelId": "voice channel id", "afkTimeout": 900,
    "preferredLocale": "fr"
  },
  "bindings": {
    "welcomeChannelId": "channel id", "statusChannelId": "channel id",
    "socialsChannelId": "channel id", "logsChannelId": "channel id",
    "staffRoleIds": ["staff"]
  }
}
```

Notes:
- Channel types: `text`, `voice`, `announcement`, `forum`. Announcement and forum channels need a Community server; otherwise they are created as text channels with a warning.
- Channels inherit their category permissions. Their own `permissions` are merged on top (channel wins). Set `"syncWithCategory": false` to ignore the category.
- References can use ids or names; names are resolved automatically.
- Permission names are snake_case and accept common aliases (`manage_server`, `timeout_members`, `Manage Roles`, `ManageRoles`...). Full list: `src/services/discordTemplateMapper.js`.
- Server-wide permissions (`administrator`, `kick_members`, `ban_members`, `moderate_members`, `manage_nicknames`, `view_audit_log`, `manage_guild`...) only work on roles and are dropped from channel overwrites.

## Invite The Bot
1. Discord Developer Portal → your application → `OAuth2` → `URL Generator`.
2. Scopes: `bot`, `applications.commands`.
3. Permissions:
   - For the server builder, **Administrator** is the simplest choice: Discord refuses to let a bot grant permissions it does not have itself (moderation permissions included).
   - Minimal alternative: `Manage Roles`, `Manage Channels`, `Manage Server`, `View Channels`, `Send Messages`, `Embed Links`, `Read Message History`, plus every permission your templates grant.
4. Open the generated URL and invite the bot.
5. In the server, move the bot's role to the top of the role list.

## Social Auto-Post
- `SOCIAL_FEEDS_JSON` is a JSON array of RSS/Atom feeds:
  ```json
  [{ "platform": "X", "name": "Zero Limit Agency", "username": "@Z0Agency", "url": "URL_FEED_X" }]
  ```
- The bot does not use the X or TikTok APIs. Use any RSS/Atom source (RSSHub or similar).
- On the first successful run, current items are marked as already seen to avoid reposting old content.
- An invalid or unavailable feed is logged and skipped.

## Checks
```bash
npm run verify-safe
```
Runs syntax checks and every offline verification script (template fixtures, execution, server builder, build pipeline guards). No Discord token or LM Studio is needed. `npm run verify-build-multi-briefs` needs a running LM Studio.
