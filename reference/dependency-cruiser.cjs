// Rules and options both come from the layer table in scripts/arch/layers.cjs.
const { forbiddenRules, cruiseOptions } = require('./scripts/arch/layers.cjs');

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: forbiddenRules(''),
  options: cruiseOptions(''),
};
