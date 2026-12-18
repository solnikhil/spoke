const { buildConfig } = require('./releaseConfig.cjs');

module.exports = buildConfig(require('./builder.json'), process.env);
