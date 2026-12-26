// Makes the reader of shell text throw, for test/reader-breaks.js: every function in SILO_BREAKS (module:name, several
// with a comma) throws for a text with BREAK in it. For a child process: node --require this file.
const path = require('node:path');

function breaks(list, projectDir = path.join(__dirname, '../..')) {
  const undo = [];
  const threw = { times: 0 };
  for (const one of list.split(',').filter(Boolean)) {
    const [file, name] = one.split(':');
    const module = require(path.join(projectDir, 'dist/main/permissions', file));
    const real = module[name];
    if (typeof real !== 'function') throw new Error(`${one} is no function`);
    module[name] = (text, ...rest) => {
      if (!String(text).includes('BREAK')) return real(text, ...rest);
      threw.times++;
      throw new TypeError("Cannot read properties of undefined (reading 'raw')");
    };
    undo.push(() => (module[name] = real));
  }
  return { threw, mend: () => undo.forEach((f) => f()) };
}

if (process.env.SILO_BREAKS) breaks(process.env.SILO_BREAKS, process.env.SILO_BREAKS_IN);
module.exports = { breaks };
