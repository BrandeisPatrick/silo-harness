// The config a headless suite runs with: the app's defaultConfig() with the suite's fields over it. ollama and portkey
// are merged over the defaults' sections, so a suite names only what it changes there.
const path = require('node:path');

const projectDir = process.argv[2] || path.join(__dirname, '..', '..');

function testConfig(fields = {}) {
  const d = require(path.join(projectDir, 'dist/main/config/config.js')).defaultConfig();
  return { ...d, ...fields, ollama: { ...d.ollama, ...fields.ollama }, portkey: { ...d.portkey, ...fields.portkey } };
}

module.exports = { testConfig };
