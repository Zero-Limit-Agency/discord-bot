const { checkSpam } = require('../services/antiSpamService');
const { addStarRating } = require('../services/starRatingService');
const { addAutoReactions, autoPublish } = require('../services/autoReactionService');

module.exports = {
  name: 'messageCreate',
  async execute(message) {
    if (!(await checkSpam(message))) {
      await addStarRating(message);
      await addAutoReactions(message);
      void autoPublish(message).catch(error => require('../utils/logger').warn('Publication impossible', { error: error.message }));
    }
  },
};
