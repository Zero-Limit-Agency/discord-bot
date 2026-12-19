/*
 * What the bot can actually put in a server, shared by every prompt that
 * generates a template. Keep it short: local models have small contexts.
 * The feature planner (src/services/featurePlanner.js) wires anything the
 * model forgets, so these lines are guidance, not a contract.
 */

module.exports = [
  'What this bot can build and run in a server (use it when it fits the brief):',
  '- Channel types: text, voice, announcement, forum, stage, plus layout types: "separator" (locked divider), "counter" (locked voice channel the bot keeps updated, with "counter": "members" | "online" | "voice" | "boosts" and a name containing {count}), "status" (site status channel).',
  '- Names: give a plain "name" and an "emoji" field; the chosen naming style combines them, so do not add decorations yourself.',
  '- "count": N on a channel creates a numbered series (Duo 1 ... Duo 5); "userLimit" caps a voice channel.',
  '- "ticketPanel": {"title","description"} on a read-only text channel posts a button that opens a private ticket with the staff.',
  '- "tempVoice": {"name": "Salon de {user}", "userLimit": N} on a voice channel makes it a hub: joining creates a personal voice channel, deleted when empty.',
  '- "rolePanel": {"title","description","roles":[role ids]} on a read-only text channel posts a menu where members pick opt-in roles (notifications, games). Never put staff roles in it.',
  '- Top-level "bindings": {"welcomeChannelId","rulesChannelId","logsChannelId","staffRoleIds":[...]} tells the bot where to welcome members, where the rules are, where to log tickets and who the staff is.',
  'A long-term server usually has: a welcome and rules area, a role menu, community channels, voice rooms with a temporary voice hub, a support channel with tickets, and a private staff area with a logs channel.',
  'Write every visible name, topic and text in the language of the brief (French by default).',
].join('\n');
