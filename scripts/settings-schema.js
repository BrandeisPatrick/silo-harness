// Writes docs/settings.schema.json from the app's own validation code (settingsSchema() in src/main/config/settings-file.ts), so
// the schema an editor checks settings.json against is the one the app applies, and docs/managed-settings.schema.json, the
// same for an organisation's file (managed-schema.ts). test/providers.js and test/managed-samples.js fail when a file is
// out of date. Run after a build: node scripts/settings-schema.js
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const { settingsSchema } = require(path.join(root, 'dist', 'main', 'config', 'settings.js'));
const { managedSchema } = require(path.join(root, 'dist', 'main', 'config', 'managed-schema.js'));
for (const [name, schema] of [['settings', settingsSchema()], ['managed-settings', managedSchema()]]) {
  const file = path.join(root, 'docs', `${name}.schema.json`);
  fs.writeFileSync(file, JSON.stringify(schema, null, 2) + '\n');
  console.log(`wrote ${path.relative(root, file)}`);
}
