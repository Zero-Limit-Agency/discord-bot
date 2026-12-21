const { ROLE_SELECT_PREFIX, TICKET_OPEN_ID } = require('../services/featurePanels');
const {
  TICKET_CLOSE_CONFIRM_ID,
  TICKET_CLOSE_ID,
  TICKET_RATE_PREFIX,
  closeTicket,
  confirmCloseTicket,
  openTicket,
  rateTicket,
} = require('../services/ticketService');
const { handleRoleSelect } = require('../services/rolePanelService');

/*
 * Routes persistent buttons and menus posted by the bot (ticket and role
 * panels). Components owned by a command collector (for example the
 * /server setup confirmation) are not listed here and are left alone.
 */

const findComponentHandler = (interaction) => {
  const customId = interaction.customId || '';

  if (interaction.isButton?.()) {
    if (customId === TICKET_OPEN_ID) {
      return openTicket;
    }

    if (customId === TICKET_CLOSE_ID) {
      return closeTicket;
    }

    if (customId === TICKET_CLOSE_CONFIRM_ID) {
      return confirmCloseTicket;
    }

    if (customId.startsWith(TICKET_RATE_PREFIX) && /^\d{1,20}:\d{1,20}:\d{1,20}:[1-5]$/.test(customId.slice(TICKET_RATE_PREFIX.length))) {
      return rateTicket;
    }
  }

  if (interaction.isStringSelectMenu?.() && customId.startsWith(ROLE_SELECT_PREFIX)) {
    if (!/^(0|[1-9]\d{0,3})$/.test(customId.slice(ROLE_SELECT_PREFIX.length))) return null;
    const panelIndex = Number.parseInt(customId.slice(ROLE_SELECT_PREFIX.length), 10);
    return Number.isInteger(panelIndex) ? (current) => handleRoleSelect(current, panelIndex) : null;
  }

  return null;
};

module.exports = {
  findComponentHandler,
};
