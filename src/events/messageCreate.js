const { checkSpam } = require('../services/antiSpamService');
const { addStarRating } = require('../services/starRatingService');

module.exports = {
  name: 'messageCreate',
  async execute(message) {
    if (!(await checkSpam(message))) {
      await addStarRating(message);
    }
  },
};
