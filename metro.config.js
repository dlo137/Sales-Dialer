const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

// drizzle/migrations.js imports the raw .sql migration files so the schema can be
// built on-device at first launch. Metro does not treat .sql as a source
// extension by default, so the bundle fails to resolve ./0000_init.sql without this.
config.resolver.sourceExts.push("sql");

module.exports = config;
