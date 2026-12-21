# Zero Limit Discord Bot

Node.js bot (`discord.js` v14) by Zero Limit: it builds complete Discord servers from templates or a plain-language request, modifies them later without starting over, welcomes new members, runs tickets, temporary voice channels and role menus, posts announcements, and watches website status and social feeds. Each server keeps its own name, color, logo, welcome message and site: nothing a client's members see says "Zero Limit" unless you set it.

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
| `CLIENT_ID`, `GUILD_ID` | Needed by `npm run register-commands`. `GUILD_ID` is your own (home) server: the `.env` channels, staff roles, site status and socials only apply there. |
| `BOT_OWNER_IDS` | Comma-separated user IDs that own the bot: every command is reserved to them, on every server (a client who becomes owner of the server cannot use them). Members' ticket and role buttons keep working. Empty: any server admin can use the commands. Set it before inviting the bot to client servers. |
| `AUTO_REGISTER_COMMANDS` | `true` (default): at startup and whenever the bot joins a server, its slash commands are registered on that server (they appear instantly). Skipped automatically when global commands exist, to avoid duplicates. `false` to manage registration only with `npm run register-commands`. |
| `PROTECTED_GUILD_IDS` | Comma-separated server IDs where `/server effacer` is always refused. |
| `LIVE_FEATURES` | Default of `/server setup fonctions:`. `false` (default): structure only, the server works without the bot. `true`: tickets, role menus, temporary voice, counters and site status, which need the bot online. |
| `DISCORD_TEMPLATE_EXECUTION_ENABLED` | `true` to allow `/server setup`, `/server modifier` and `/template-create` to modify a server. Default `false`. |
| `DATA_DIR` | Folder for runtime state (guild setups, social watcher, build jobs). Default `.data`. Use a persistent volume in the cloud. |
| `NODE_ENV` | `production` stops writing debug files under `debug/`. |
| `STAFF_ROLE_IDS` | Comma-separated role IDs allowed to use staff commands (on top of Administrator and staff roles bound by the server builder). |
| `WELCOME_CHANNEL_ID` | Welcome channel. Falls back to the channel bound by the server builder. |
| `WELCOME_BANNER_URL`, `WELCOME_LOGO_URL` | Images for the welcome embed. |
| `STATUS_CHANNEL_ID`, `SITE_STATUS_URL`, `STATUS_CHECK_INTERVAL_MS` | Site status monitor (renames a channel). The channel falls back to the server builder binding. |
| `SOCIALS_CHANNEL_ID`, `SOCIAL_FEEDS_JSON`, `SOCIAL_CHECK_INTERVAL_MS` | Social feed auto-post (RSS/Atom). The channel falls back to the server builder binding. |
| `YOUTUBE_CHECK_INTERVAL_MS` | How often `/youtube` channels are checked. Default `300000` (5 minutes), minimum 1 minute. |
| `RULES_BANNER_URL` | Banner on top of `/rules-post`. |
| `AI_PROVIDER` | `lmstudio` (default, local) or `claude` (Anthropic API) for `/build` and `/server modifier demande:`. `AI_FALLBACK_PROVIDER` optionally names the other one, used when the main one is unreachable, misconfigured or times out. |
| `ANTHROPIC_API_KEY`, `CLAUDE_MODEL`, `CLAUDE_EFFORT`, `CLAUDE_MAX_TOKENS`, `CLAUDE_TIMEOUT_MS` | Claude provider. Defaults: `claude-opus-5-5`, effort `high`. Every call is billed to the API account. |
| `LMSTUDIO_*`, `BUILD_*`, `AI_SKILLS_*`, `ATTACHMENT_*` | LM Studio provider and `/build` pipeline settings. |

Environment variables always take priority over what the server builder saved.

## Commands
| Command | Who | What |
| --- | --- | --- |
| `/server templates` | Staff | List available templates. |
| `/server preview template: [style] [couleur]` | Staff | Show the structure, roles and settings of a template and check it can be applied on this server. Changes nothing. |
| `/server setup template: [style] [couleur] [reset] [rollback]` | Staff with Manage Server | Build the server (roles, categories, channels, permissions, messages, server settings) after a confirmation button. |
| `/server modifier [demande] [template] [style] [couleur] [supprimer]` | Staff with Manage Server | Change a server the bot built: preview of what will be created, changed and removed, then a confirmation button. |
| `/server status` | Staff | Show what was built on this server and which bot features are bound to it. |
| `/fonctions voir / reglement / staff / tickets / logs / bienvenue / compteur / vocal / reactions / publier / planning / retirer` | Manage Server | Turn the bot's features on in an existing server, without rebuilding it. See "Server not built by the bot". |
| `/planning image: [debut] [mise_a_jour] [message] [salon] [role]` | Members who can write in the planning channel | Post the week's planning with an uploaded picture or file: week dates in the title, planning role pinged, server color. |
| `/config voir / couleur / nom / pied / logo / profil / bienvenue / site / langue / reinitialiser` | Manage Server | This server's own name, color, footer, logo, welcome message, watched site and language. Panels already posted are updated. `profil` changes the bot's own name, avatar and banner on this server. |
| `/build prompt: [file]` | Staff | Generate a draft template with AI from a request ("fais un Discord pour…"). Drafts appear in `/server templates`. |
| `/youtube ajouter / retirer / liste / tester` | Manage Server | Post this server's chosen YouTube channels' new videos and Shorts in a channel, with an optional role ping. |
| `/announce` | Staff | Post an announcement in this server's colors. |
| `/rules-post`, `/how-to-use-post`, `/links-post` | Staff, home server only | Zero Limit's own posts. |
| `/status` | Everyone | Bot status. |
| `/template-create template: confirm:true [rollback]` | Staff | Apply a template without the confirmation buttons (scripted use). |

Staff commands are hidden by default to members without **Manage Server**. To give them to a staff role, open Server Settings → Integrations → the bot, and allow that role on the commands you want. The bot still checks `STAFF_ROLE_IDS` / Administrator / bound staff roles when a command runs.

## Server Builder

### Typical flow
1. Create an empty Discord server and invite the bot (see below). Discord no longer lets bots create servers themselves, so the bot configures a server you own.
2. Drag the bot's role to the **top** of the role list (Server Settings → Roles). A bot can only manage roles below its own.
3. Set `DISCORD_TEMPLATE_EXECUTION_ENABLED=true`.
4. Run `/server preview template:communaute-esport`, then `/server setup template:communaute-esport reset:true`. Add `style:` to change how every category and channel name looks.

`reset:true` first deletes the default channels Discord creates with a new server. For safety it is refused when the server has more than 10 channels or any custom role, and it never deletes the channel where you typed the command.

### What happens during `/server setup`
1. The template is validated, auto-repaired where possible and dry-run with a mock adapter.
2. A live preflight checks the bot permissions, name collisions, Discord limits, permissions the bot is not allowed to grant, and Community-only channel types.
3. After you confirm, the bot creates roles → categories → channels (with their permission overwrites applied at creation, so private channels are never public), posts the template messages, then applies the server settings.
4. If a role, category or channel creation fails, everything created by this run is deleted again (`rollback:false` keeps it). A failed message or setting is reported but does not cancel the build.
5. The created IDs and the template `bindings` are saved in `DATA_DIR/guild-setups/<guildId>.json`. The welcome message, site status, social feeds and staff checks start using them right away.
6. Ticket and role panels are posted, and counter channels get their first value.

### Official templates
Stored in `templates/discord/`:
- `agence-zero-limit`: agency server with a services showcase, private client space and private team area.
- `communaute-gaming`: gaming community with game channels, voice rooms, a VIP zone and staff area.
- `createur-contenu`: content creator server with video/live announcements, supporters backstage and moderation.
- `boutique-en-ligne`: online shop with product showcase, promos, customer reviews, pre/after-sale support, a VIP space and a private team area.
- `esport-team`: esport team with a private roster area.
- `communaute-esport`: big esport/community server: live statistics, site status, one pole per game, numbered Duo/Trio/Squad voice rooms, "create your channel" hub, tickets, role menu, stage for events, VIP, recruitment and staff areas (waiting room, offices, interviews).

AI drafts from `/build` are saved in `templates/drafts/`. After the AI answers, a feature planner wires what a long-term server needs when the structure calls for it: welcome, rules and logs bindings, staff roles, a private `#logs` channel, a ticket panel, a "create a voice channel" hub and a role menu for notification/game roles. The `/build` report lists what it wired.

### Structure only (default)
`/server setup fonctions:False` (or `LIVE_FEATURES=false`) delivers a server that works without the bot: roles, categories, channels, permissions and welcome/rules messages. Counters, the site status channel and "create a voice channel" hubs are left out; ticket and role channels are kept without the bot's panel, ready for another bot (DraftBot...). The bot posts nothing afterwards (no welcome), `/server modifier` keeps the server structure only, and the bot can be removed once the server is handed over. With `fonctions:True`, the bot's tickets, role menus, temporary voice and counters are set up and the bot must stay online.

### Modifying a built server
`/server modifier` compares the target with what exists (through the IDs saved at setup) and applies only the differences:
- `demande:` a change in plain words ("ajoute un pôle Valorant", "renomme #clips en #highlights"). The AI edits the server's current template, keeping every ID; an answer that rewrites most of the server is refused. The edited template is saved per server (`DATA_DIR/guild-templates/`), so later changes add up.
- `style:` / `couleur:` restyle or recolor everything already built; `template:` switches to another template.
- Objects deleted by hand are recreated. Objects no longer in the template are listed and kept, unless you set `supprimer:True` (the confirmation button then says how many will be deleted).
- Channels, tickets and temporary voice channels the bot did not create from the template are never touched, and permission overwrites added by hand are kept. Each channel gets at most one edit (Discord limits renames to two per 10 minutes per channel).

### Server not built by the bot
`/fonctions` wires the bot's features to channels and roles that already exist, one at a time. Nothing is created, renamed or deleted, except the ticket panel message.
- `reglement salon: message: role: [emoji]`: members who react to the rules message (link or ID) with the emoji (✅ by default) get the role. The bot adds its reaction.
- `staff roles:`: role mentions or IDs that see tickets and pass staff checks.
- `tickets panneau: categorie: [transcripts] [dernier_numero]`: posts the ticket button in `panneau`; tickets open in `categorie`, transcripts go to `transcripts` and by DM with a rating. `dernier_numero` continues the numbering of a previous ticket bot.
- `logs salon: [tout]`, `bienvenue salon:`: server logs and welcome message.
- `compteur salon: [type] [format]`: a voice channel renamed with a live count (`{count}`), at most every few minutes (Discord limit).
- `vocal salon: [mode] [nom] [places]`: joining the channel creates a temporary voice room in the same category, numbered (`{n}`) or named after the member (`{user}`).
- `reactions salon: emojis:`: every new message in the channel (announcements, planning...), the bot's own included, gets these reactions in order. Server emojis can be typed as `:Name:`.
- `publier salon: [actif]`: every new message in this announcement channel, the bot's own included, is published to the servers following it, as if someone clicked "Publish" (Discord allows 10 per hour per channel). `actif:False` stops it.
- `planning salon: [role] [titre] [titre_maj] [style]`: where `/planning` posts, the role it pings, its title (`{semaine}` = the dates, e.g. `21.12 / 27.12`) and its look (embed with the picture inside, or a plain message with the file below). Without a `debut:` date, `/planning` takes this week, or next week from Saturday on.
- `retirer salon:` removes the features of a channel; `voir` lists what is on.

### One bot, many servers
- `/config` sets each server's own name, color (hex or theme: bleu, rouge, violet, vert, orange, rose, turquoise, or, sombre), footer, logo, welcome title/message/banner and the site watched by its status channel. Changing the color can also recolor the roles built by the bot.
- `/config profil` changes the bot itself as a member of that server: `nom`, `icone` (uploaded image) or `icone_du_serveur:True`, and `banniere` (uploaded image). `par_defaut:True` restores the bot's global name, avatar and banner. The bot's automatic role is renamed with it when the bot has another role above that one. The account tag (`Name#1234`) is global and cannot change per server. Discord keeps these per server, so `/config reinitialiser` does not touch them.
- A theme chosen at `/server setup couleur:` colors the roles, panels, welcome and tickets of that server.
- New servers get the commands automatically when the bot starts or joins them (`AUTO_REGISTER_COMMANDS`). Alternatively, register them globally: `npm run register-commands -- --global` (your home server keeps its home-only commands). Add `--dry-run` to see what would be registered without calling Discord. Global commands can take up to an hour to appear and only work in servers, never in DMs.
- Step-by-step live test checklist (French): `docs/TEST-LIVE.md`.

### Languages
The bot understands requests in French, English, Italian, Spanish, Swedish, Polish, German, Dutch and Russian (`src/i18n/`):
- `/build` detects the language of the request; the AI is told to write the whole server in it, and the feature planner names the channels it adds in it (`ouvrir-un-ticket`, `open-a-ticket`, `открыть-тикет`...). Existing channels are recognized in all 9 languages (`règlement`, `rules`, `zasady`, `правила`...).
- `/server modifier demande:` can be written in any of these languages; new names follow the server's language.
- What members see (welcome, ticket panel and messages, role menus, temporary voice channels, counters, number format) follows the server's language: `/config langue`, otherwise the language of the template it was built from, otherwise French for servers built by the bot, otherwise the server's Discord locale. Private replies (ticket and role menu answers) use the member's own Discord language when the bot speaks it. Custom texts and names of existing channels are never translated.
- Builder and admin screens (`/server`, `/config`, `/build`) stay in French.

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

Members who join a server built by the bot get a welcome embed in the welcome channel, in that server's colors, pointing to the rules (`settings.rulesChannelId`), the role menu and the ticket channel. Its title and message come from `/config bienvenue` (variables `{membre}`, `{serveur}`, `{nombre}`, `{pseudo}`). Only the home server keeps the Zero Limit welcome.

`/config bienvenue style:carte` switches to a card: the server's name and logo on top, the title, the message if any, the member's avatar and the banner, without the rules/help links nor the member count (the member is already mentioned above the embed). `image:` uploads the banner; the bot keeps the file in `DATA_DIR/welcome-banners/` and sends it with each welcome, so it never expires. `banniere:aucune` removes it, `style:classique` brings the classic layout back.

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

## Invite The Bot
1. Discord Developer Portal → your application → `OAuth2` → `URL Generator`.
2. Scopes: `bot`, `applications.commands`.
3. Permissions:
   - For the server builder, **Administrator** is the simplest choice: Discord refuses to let a bot grant permissions it does not have itself (moderation permissions included).
   - Minimal alternative: `Manage Roles`, `Manage Channels`, `Manage Server`, `View Channels`, `Send Messages`, `Embed Links`, `Read Message History`, plus every permission your templates grant.
4. Open the generated URL and invite the bot.
5. In the server, move the bot's role to the top of the role list.

## YouTube Notifications
- `/youtube ajouter chaine:@pseudo salon:#annonces [mention:@rôle]` follows a YouTube channel on this server. `chaine` accepts an `@handle`, a channel link or a `UC…` channel ID.
- New videos and Shorts are posted in the chosen channel, in the server's language (`/config langue`) and colors. Videos already online when the channel is added are never posted.
- Free: it reads YouTube's public RSS feed, no API key. Each server has its own list (25 channels max).
- The bot must be online: channels are checked every 5 minutes (`YOUTUBE_CHECK_INTERVAL_MS`). Videos published while the bot was offline are posted when it comes back (3 at most per channel per check).
- `/youtube tester` shows privately what the latest video's announcement looks like, without pinging anyone.
- X and TikTok have no free API: use DraftBot, Pingcord or a similar bot for them.

## Social Auto-Post
- `SOCIAL_FEEDS_JSON` is a JSON array of RSS/Atom feeds:
  ```json
  [{ "platform": "X", "name": "Zero Limit", "username": "@Z0Agency", "url": "URL_FEED_X" }]
  ```
- The bot does not use the X or TikTok APIs. Use any RSS/Atom source (RSSHub or similar).
- On the first successful run, current items are marked as already seen to avoid reposting old content.
- An invalid or unavailable feed is logged and skipped.

## Checks
```bash
npm run verify-safe
```
Runs syntax checks and every offline verification script (template fixtures, execution, server builder, server features and modifications, AI providers, build pipeline guards). No Discord token, LM Studio or API key is needed and no AI call is made. `npm run verify-build-multi-briefs` needs a running LM Studio.

### Maintenance mode: `/server maintenance`

`/server maintenance etat:Activer [message:...]` hides every channel from the members and creates a read-only `🔧・maintenance` channel with the message (a default text otherwise). `etat:Désactiver` restores every channel's permissions exactly as they were and deletes the maintenance channel.

- Still visible during maintenance: the server owner, roles at or above the bot, the bot, and roles with Administrator (Discord lets them see everything; they are listed in the reply).
- Community channels (rules, updates) are left untouched.
- Permissions are saved in `DATA_DIR/maintenance/` before any change, so a restart in between loses nothing. Channels deleted in between are skipped; channels created in between keep their own permissions.
- Rebuild flow: `/server maintenance etat:Activer` → `/server effacer` (keeps the maintenance channel and Community channels) → `/server setup` → `/server maintenance etat:Désactiver`. Channels created by `/server setup` during maintenance are hidden as soon as the build ends (members can glimpse them while it runs) and revealed with their own permissions when maintenance ends.

### Full wipe: `/server effacer`

`/server effacer confirmation:<exact server name> [roles:False]` deletes every channel and category and, by default, every role the bot can delete, then recreates an empty `#général` and posts the report there. Use it before rebuilding an existing server with `/server setup`.

- Owner-only, needs `DISCORD_TEMPLATE_EXECUTION_ENABLED=true`, "Manage Server" and a confirmation button. Message history is lost; members stay.
- Never deleted: `@everyone`, integration roles (bots, boosts), roles at or above the bot's highest role.
- Discord refuses to delete the rules and community-updates channels while Community is on: they are kept and reported.
- Servers listed in `PROTECTED_GUILD_IDS` are always refused.
- During maintenance, the maintenance channel is kept, no `#général` is created and the report is sent privately.

### Polls: `/sondage`

`/sondage question:<text> choix:<A ; B ; C> [duree:<hours>] [multiple:True] [salon:#channel] [mention:@role]` posts a native Discord poll. Discord counts the votes and shows the results, so the poll keeps running while the bot is offline; nothing is stored by the bot.

- 2 to 10 choices separated by `;` (or `|`, or new lines), 55 characters each; a leading emoji becomes the choice's emoji (`🔥 Valorant`).
- Duration 1 to 768 hours (32 days), 24 by default.
- The bot needs "Send Polls" in the channel (and "Mention all roles" for a non-mentionable role).

