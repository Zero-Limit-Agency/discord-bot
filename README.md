# Zero Limit Discord Bot

Multi-guild Discord automation for an agency operator. Node.js 20+, CommonJS and discord.js 14. The bot can build a standalone server or stay online for tickets, role menus, voice rooms, counters, feeds and welcome messages. Operators use slash commands and a local CLI. Members use components in the channels they can access.

[Guide en français](docs/GUIDE.md) · [Local CLI](docs/CLI.md) · [Security review](docs/SECURITY-AUDIT.md) · [Manual checks](docs/TEST-LIVE.md)

## Local development

1. Install with `npm ci`. Copy `.env.example` to an untracked `.env`. Keep tokens, backups and client data outside the repository.
2. Run `npm run verify-safe` offline. Tests use synthetic guilds and mocked transports. Run `npm audit` separately with registry access.
3. For live operation set `DISCORD_TOKEN`, `CLIENT_ID` and comma-separated `BOT_OWNER_IDS`. An empty owner list blocks commands and autocomplete. Set `PROTECTED_GUILD_IDS` before deployment. Use the bot and applications.commands scopes. Enable Server Members Intent and enable Message Content for message-based features. Grant only the permissions needed by the selected features. Position the bot above the roles it must manage.
4. Inspect `npm run register-commands -- --global --dry-run`. Only after approval run the same command without `--dry-run`. Registration replaces commands in its target scopes. Review per-guild overrides and `AUTO_REGISTER_COMMANDS` before restarting.
5. Start with `node index.js`. WispByte pulls main, installs dependencies and runs the entry point without a build step. Keep `DATA_DIR` persistent and set `NODE_ENV=production`. Only merge reviewed changes.

## Storage and upgrades

With both Supabase variables absent the bot keeps the existing JSON layout in `DATA_DIR` (default `.data`). Use one writer per directory. A PC copy is a separate database. File mode retains legacy home settings for compatibility.

For shared state, follow the [import procedure](docs/GUIDE.md) before enabling the remote backend. The operator applies the SQL in `supabase/migrations/` once. The private `discord_bot` schema stores versioned JSON documents per guild and domain, plus an action log. Three invoker RPCs in public are restricted to service_role. Keep the private schema out of exposed schemas. Welcome banners and uploaded logos use a private Storage bucket. Never ship this key to a client. It grants broad access across the project.

`src/services/store/` selects the backend. The running process asks every 15 seconds for the documents changed since its last read, and nothing else. During an outage every server keeps working from memory and pending saves are retried until they succeed. They are lost if the process stops first. Revision checks reject stale writes: only the refused document goes back to the shared version, and the command reports it.

`/server oublier` deletes what the bot stores about one server (documents, images, action log, drafts, build history). An empty marker with the guild ID stays in Supabase so that other running copies see the removal. `src/services/ownerAlerts.js` sends the owner a private message when a feature breaks. Its entries match log messages word for word, and `scripts/verifyReliability.js` checks that they still exist. Discord edits and database writes cannot be committed together. Never switch to a stale local copy after remote changes. Drafts and build progress stay local. For legacy drafts, copy only verified files to `DATA_DIR/drafts/<guildId>/` without replacing existing files.

## Commands and modules

- `/config` opens the owner panel. Configure the profile, bot identity, language, welcome and site there. `/announce` opens a channel selector and form.
- `/bienvenue`, `/compteur`, `/logs`, `/vocal`, `/tickets`, `/reglement`, `/reactions`, `/publier` and `/planning-config` bind existing channels. Use `actif:false` to disconnect a feature. Use `/maintenance` for temporary lockdowns.
- `/server templates` and `/server preview` inspect a build. Reserve `/server setup` for unconfigured guilds. `/server modifier` previews changes and preserves manual bindings. Review every field and leave deletion off. Live execution requires `DISCORD_TEMPLATE_EXECUTION_ENABLED=true`. Keep `LIVE_FEATURES` off for standalone delivery.
- `/build` generates drafts. Use a local model for private briefs. Paid Claude calls, including fallback, require explicit opt-in via `ALLOW_PAID_AI=true` and credentials. Review generated permissions before deployment.
- `npm run zl -- --help` describes the PC entry point. Plans simulate by default. Even simulation reads Discord. The older live-setup script also defaults to a check and requires `--apply` for changes and `--confirm <id>` for reset.

Command registration and runtime both use the same expansion in `src/services/directCommands.js`. Internal subcommand handlers remain shared. Server workflows live in `src/commands/server/`, draft generation in `src/services/generateBuild.js`, and presentation in `src/embeds/renderBuild.js`. Member-facing translations live in `src/i18n/`. Use French for owner controls.

## Server builder

### Official templates
Stored in `templates/discord/`:
- `agence-zero-limit`: agency server with a services showcase, private client space and private team area.
- `communaute-gaming`: gaming community with game channels, voice rooms, a VIP zone and staff area.
- `createur-contenu`: content creator server with video/live announcements, supporters backstage and moderation.
- `boutique-en-ligne`: online shop with product showcase, promos, customer reviews, pre/after-sale support, a VIP space and a private team area.
- `esport-team`: esport team with a private roster area.
- `communaute-esport`: big esport/community server: live statistics, site status, one pole per game, numbered Duo/Trio/Squad voice rooms, "create your channel" hub, tickets, role menu, stage for events, VIP, recruitment and staff areas (waiting room, offices, interviews).

### Template format
```jsonc
{
  "name": "My Server",
  "description": "Optional.",
  "roles": [
    { "id": "staff", "name": "Staff", "color": "#0461EA", "hoist": true, "mentionable": true,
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
    { "channelId": "staff-chat", "title": "Welcome", "description": "Text", "color": "#0461EA",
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
- Channel types: `text`, `voice`, `stage`, `announcement`, `forum`. Stage, announcement and forum channels need a Community server; otherwise stage becomes voice and the others become text, with a warning.
- Channels inherit their category permissions. Their own `permissions` are merged on top (channel wins). Set `"syncWithCategory": false` to ignore the category.
- References can use ids or names; names are resolved automatically.
- Permission names are snake_case and accept common aliases (`manage_server`, `timeout_members`, `Manage Roles`, `ManageRoles`...). Full list: `src/services/discordTemplateMapper.js`.
- Server-wide permissions (`administrator`, `kick_members`, `ban_members`, `moderate_members`, `manage_nicknames`, `view_audit_log`, `manage_guild`...) only work on roles and are dropped from channel overwrites.

### Layout helpers
These keys are expanded before validation, so a short template can describe a big server.

**Naming styles.** Give categories and channels an `emoji` and a plain `name`; the style builds the final name. Items without an `emoji` key keep their exact name.
```jsonc
"style": "zla",                       // preset, or pass style: to /server setup
"categoryStyle": "etoiles",           // optional fine-tuning
"channelStyle": "crochets",
"categories": [{ "id": "infos", "emoji": "📢", "name": "Informations" }],
"channels":   [{ "id": "rules", "emoji": "📜", "name": "règles", "type": "text", "categoryId": "infos" }]
```
Presets: `zla` (`╭・📢 INFORMATIONS` / `📜・règles`), `pipe`, `point`, `etoiles` (`✦ • INFORMATIONS • ✦`), `arc` (`╭──╯ INFORMATIONS ╰──╮`), `pole` (`—— Informations ——` / `「📜」règles`), `crochet`, `crochets`, `arbre` (`┌ 📜┊règles`), `miroir`, `bandeau`, `simple`. Text channel names cannot contain spaces in Discord, so text channels use a compact variant of each style.

**Numbered series.** `"count"` repeats a channel (max 50). `"numbering"`: `arabic` (default, `Duo 1`), `roman` (`Salle IV`), `superscript` (`Graph²`), `padded` (`Bureau 03`).
```jsonc
{ "id": "duo", "emoji": "👥", "name": "Duo", "type": "voice", "categoryId": "voice", "count": 10, "userLimit": 2 }
```

**Poles.** The same channels repeated for each item (max 15), each in its own category. `{name}`, `{NAME}`, `{key}` and `{emoji}` are replaced.
```jsonc
"poles": {
  "items": [{ "name": "FPS", "emoji": "🎯" }, "MOBA"],
  "category": { "name": "Pôle {name}" },
  "channels": [
    { "key": "chat", "emoji": "💬", "name": "chat-{key}", "type": "text" },
    { "key": "vocal", "emoji": "🎧", "name": "{name}", "type": "voice", "count": 3, "userLimit": 5 }
  ]
}
```

**Special channels** (all created as locked voice channels nobody can join):
- `{ "type": "separator" }`: a `━━━━━━━━━━━━━━` divider.
- `{ "type": "counter", "counter": "members | online | voice | boosts", "name": "👥 Membres : {count}" }`: kept up to date by the bot (at most once every 6 minutes, Discord rate limit).
- `{ "type": "status" }`: site status indicator, bound automatically as `statusChannelId` and renamed by the site status monitor.

### Live features
Add one of these keys to a channel:
- `"tempVoice": { "name": "🎮 Salon de {user}", "userLimit": 5 }` on a voice channel: joining it creates a personal voice channel (the owner can rename, move and mute), deleted once empty. If the member leaves before being moved, the new channel is removed right away. With `{n}` in the name (`"💎・Premium {n}"`), the hub makes shared rooms numbered from the lowest free number, with the permissions and bitrate of the hub and no owner.
- `"ticketPanel": { "title", "description", "buttonLabel", "categoryId", "premium" }` on a text channel: posts a button that opens a private `ticket-0001` channel for the member and the staff roles. Closing asks for a confirmation; a transcript (`ticket-0001.txt`) is then posted in `bindings.transcriptsChannelId` (or `bindings.logsChannelId`, where openings are logged) and sent in private to the member who opened the ticket. With `"premium": true`, the channel and the transcript are named `premium-ticket-0001` and every title says "Premium". The private copy has 1 to 5 star buttons: the rating is added to the staff copy of the transcript.
- `bindings.starChannelIds`: the bot adds a ⭐ under every link or file posted in these channels, so members can vote (portfolios).
- `bindings.portfolioOfMonthChannelId`: on the 1st of each month at 18:00 (Paris), the post of the previous month with the most stars is shown in this channel. The stars of the bot and of the author do not count; nothing is posted without a vote.
- `bindings.antiSpam: true`: the same message sent in 3 channels, or 5 times, within 30 seconds is deleted and its author muted for an hour, except for the staff. The alert goes to `bindings.alertsChannelId`, else the logs channel.
- `"rolePanel": { "title", "description", "roles": ["role-id", ...] }` on a text channel: posts a menu of up to 25 roles. Picking a role toggles it (added if missing, removed if present); roles left unpicked are never touched. Roles with admin or moderation permissions are never given.

Members who join a server built by the bot get a welcome embed in the welcome channel, in that server's colors, pointing to the rules (`settings.rulesChannelId`), the role menu and the ticket channel. Its title and message come from `/config → Bienvenue` (variables `{membre}`, `{serveur}`, `{nombre}`, `{pseudo}`). Only the home server keeps the Zero Limit welcome.

Select the card layout with `carte` in the welcome form or return to `classique`. Uploaded welcome banners are stored with the selected backend.

When a server's setup (`DATA_DIR/guild-setups/<guildId>.json`) has `bindings.memberRoleId`, every human who joins gets that role, after the rules screening if there is one. Members who joined while the bot was off get it at the next start.

With `bindings.rulesReaction: { "channelId", "messageId", "emoji" }`, that role is only given to members who click this reaction under the rules. Hide the channels from `@everyone` and show them to the member role: the server opens with that click. Clicks made while the bot was off are caught up at the next start. It uses the `GuildMessageReactions` intent (not privileged).

**Full server logs** (opt-in): with `bindings.logEverything: true`, the channel `bindings.logsChannelId` receives edited and deleted messages, voice activity, commands, and every action on channels, categories, roles, permissions and settings from Discord's audit log, with its author. Keep that channel private, it copies messages. It needs **View Audit Log** and the **Message Content** intent (Developer Portal > Bot); without that intent the bot still starts, but the text of messages is missing.

The bot needs **Move Members** for temporary voice channels (Administrator covers it). The `GuildVoiceStates` intent is used; it is not privileged.

### Native Discord features (work without the bot)
Set at build time and kept by Discord itself, so they keep working on structure-only servers, after the hand-over and with the bot offline. They are not removed by `fonctions:non`.

**AutoMod** (needs Manage Server, works on any server):
```jsonc
"automod": {
  "spam": true,                          // Discord's spam filter
  "mentionSpam": 6,                      // block + 10 min timeout above 6 mentions (true = 6)
  "invites": true,                       // block invite links to other servers
  "words": ["*free nitro*"],             // blocked words, * = wildcard (max 1000)
  "presets": ["profanity", "sexual", "slurs"], // Discord's lists (English)
  "alertChannelId": "logs",              // staff alerts
  "exemptRoles": ["admin", "modo"],
  "exemptChannels": ["partenaires"],     // e.g. invites allowed there
  "message": "Message bloqué par la modération automatique."
}
```
Discord allows one spam rule, one mention rule, one preset rule and six keyword rules per server.

**Onboarding** (questions shown to new members; needs a **Community** server):
```jsonc
"onboarding": {
  "defaultChannels": ["bienvenue", "regles", "general"],
  "prompts": [
    { "title": "À quels jeux joues-tu ?", "single": false, "required": false,
      "options": [{ "title": "FPS", "emoji": "🎯", "description": "Le pôle FPS",
                    "roles": ["jeu-fps"], "channels": ["chat-fps"] }] }
  ]
}
```
Each option must give at least one role or channel. Discord only enables onboarding once there are at least 7 default channels, 5 of which members can write in; otherwise it is saved disabled and the owner switches it on in Server Settings → Onboarding. Without Community it is skipped: enable Community on the server **before** `/server setup` (Server Settings → Enable Community), which also keeps forums, announcement and stage channels.

**Forum settings** (on `"type": "forum"` channels):
```jsonc
{ "id": "suggestions", "name": "suggestions", "type": "forum", "topic": "Guidelines shown to posters",
  "tags": ["Idée", { "name": "Acceptée", "emoji": "✅", "moderated": true }],  // max 20; moderated = staff only
  "defaultReaction": "👍", "layout": "list | gallery", "sortOrder": "latest | creation", "requireTag": true }
```

`/server modifier` does not change AutoMod rules or onboarding yet: adjust them in Server Settings.

## YouTube Notifications
- `/youtube ajouter chaine:@pseudo salon:#annonces [mention:@rôle]` follows a YouTube channel on this server. `chaine` accepts an `@handle`, a channel link or a `UC…` channel ID.
- New videos and Shorts are posted in the chosen channel, in the server's language (`/config → Langue`) and colors. Videos already online when the channel is added are never posted.
- Free: it reads YouTube's public RSS feed, no API key. Each server has its own list (25 channels max).
- The bot must be online: channels are checked every 5 minutes (`YOUTUBE_CHECK_INTERVAL_MS`). Videos published while the bot was offline are posted when it comes back (3 at most per channel per check).
- `/youtube tester` shows privately what the latest video's announcement looks like, without pinging anyone.
- X and TikTok have no free API: use DraftBot, Pingcord or a similar bot for them.
