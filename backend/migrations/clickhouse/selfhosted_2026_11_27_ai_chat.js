const createAiChatTable = (dbName) => `CREATE TABLE IF NOT EXISTS ${dbName}.ai_chat (
    id FixedString(36),
    projectId FixedString(12),
    userId Nullable(String),
    name Nullable(String) CODEC(ZSTD(3)),
    messages String CODEC(ZSTD(3)),
    pinned UInt8 DEFAULT 0,
    tags Array(String),
    parentChatId Nullable(String),
    created DateTime('UTC') DEFAULT now(),
    updated DateTime('UTC') DEFAULT now()
  ) ENGINE = MergeTree()
  ORDER BY (projectId, id)`

module.exports = { createAiChatTable }

if (require.main === module) {
  const { queriesRunner, dbName } = require('./setup')
  queriesRunner([createAiChatTable(dbName)])
}
