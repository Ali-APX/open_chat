'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const requireFromProject = createRequire(path.join(process.cwd(), 'package.json'));
const engineIoEntry = requireFromProject.resolve('engine.io');
const engineIoBuildDir = path.dirname(engineIoEntry);
const engineIoRoot = path.dirname(engineIoBuildDir);
const packageJson = JSON.parse(
  fs.readFileSync(path.join(engineIoRoot, 'package.json'), 'utf8'),
);
const serverFile = path.join(engineIoBuildDir, 'server.js');

if (!fs.existsSync(serverFile)) {
  throw new Error('Cannot find Engine.IO server implementation at ' + serverFile);
}

let source = fs.readFileSync(serverFile, 'utf8');
const methodPattern = /handleUpgrade\s*\(\s*req\s*,\s*socket\s*,\s*upgradeHead\s*\)\s*\{/m;
const methodMatch = methodPattern.exec(source);

if (!methodMatch) {
  throw new Error(
    'Unexpected Engine.IO ' + packageJson.version +
      ' server implementation; review the security backport before building.',
  );
}

const bodyStart = methodMatch.index + methodMatch[0].length;
const prepareIndex = source.indexOf('this.prepare(engineRequest);', bodyStart);

if (prepareIndex < 0) {
  throw new Error('Could not locate Engine.IO handleUpgrade() initialization.');
}

const methodPrefix = source.slice(bodyStart, prepareIndex);
const hasEarlySocketErrorHandler = /socket\.on\s*\(\s*["']error["']/.test(methodPrefix);

if (!hasEarlySocketErrorHandler) {
  if (packageJson.version !== '6.6.13') {
    throw new Error(
      'Engine.IO ' + packageJson.version +
        ' does not contain the expected upstream fix and is not covered by this backport.',
    );
  }

  // Backport of socketio/socket.io commit 1b36316641054dca64be2d0426e993688572e6fc.
  // It attaches an error listener before asynchronous upgrade verification starts.
  const insertion = [
    '',
    '    socket.on("error", function onSocketError() {',
    '      this.destroy();',
    '    });',
    '',
    '    ',
  ].join('\n');

  source = source.slice(0, bodyStart) + insertion + source.slice(bodyStart);
  fs.writeFileSync(serverFile, source);
}

const patchedSource = fs.readFileSync(serverFile, 'utf8');
const patchedMatch = methodPattern.exec(patchedSource);

if (!patchedMatch) {
  throw new Error('Could not re-read patched Engine.IO handleUpgrade() method.');
}

const patchedBodyStart = patchedMatch.index + patchedMatch[0].length;
const patchedPrepareIndex = patchedSource.indexOf(
  'this.prepare(engineRequest);',
  patchedBodyStart,
);
const patchedPrefix = patchedSource.slice(patchedBodyStart, patchedPrepareIndex);

if (!/socket\.on\s*\(\s*["']error["']/.test(patchedPrefix)) {
  throw new Error('Engine.IO security backport verification failed.');
}

console.log(
  'Verified early WebSocket upgrade error handling in engine.io@' +
    packageJson.version + '.',
);
