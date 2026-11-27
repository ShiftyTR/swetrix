// Key-value store for instance-wide settings that can be edited from the dashboard
// (instead of .env). Values are upserted by inserting a row with a higher version.
const createInstanceSettingTable = (dbName) => `CREATE TABLE IF NOT EXISTS ${dbName}.instance_setting (
    key String,
    value String CODEC(ZSTD(3)),
    version UInt64,
    updated DateTime('UTC') DEFAULT now()
  ) ENGINE = ReplacingMergeTree(version)
  ORDER BY key`

module.exports = { createInstanceSettingTable }

if (require.main === module) {
  const { queriesRunner, dbName } = require('./setup')
  queriesRunner([createInstanceSettingTable(dbName)])
}
