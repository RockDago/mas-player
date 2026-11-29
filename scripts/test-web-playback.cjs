const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Exercise the real manager while controlling media events and IndexedDB timing.
const source = fs.readFileSync(path.join(__dirname, '../src/services/playerManager.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
let audio;
let resolveLookup;
const frames = new Map();
let frameId = 0;
class Audio {
  paused = true;
  ended = false;
  duration = 10;
  currentTime = 0;
  constructor() { audio = this; }
  load() {}
  async play() { this.paused = false; this.onplaying(); }
  pause() { this.paused = true; this.onpause?.(); }
}
class WebAudioEngine {
  static isSupported() { return true; }
  setVolume() {}
  setEqualizer() {}
  setBalance() {}
  setStereoWidth() {}
  setReverb() {}
  setLimiter() {}
  destroy() {}
}
const modules = {
  'react-native': { Platform: { OS: 'web' } },
  'expo-audio': {},
  'expo-modules-core': {},
  '../constants/presets': {},
  './beatStore': { beatStore: { reset() {}, setSource() {}, setPlaying() {} } },
  './webAudioEngine': { WebAudioEngine },
  './webAudioStorage': {
    getLiveWebTrackUri: () => new Promise(resolve => { resolveLookup = resolve; }),
  },
};
const context = {
  exports: {}, Audio, console, require: id => modules[id],
  requestAnimationFrame: callback => { frames.set(++frameId, callback); return frameId; },
  cancelAnimationFrame: id => frames.delete(id),
};
vm.runInNewContext(outputText, context);
const manager = context.exports.playerManager;

async function run() {
  const slow = manager.loadTrack('old', true, undefined, 8, undefined, 'old-id');
  await Promise.resolve();
  const events = [];
  await manager.loadTrack('new', true, status => events.push(status), 2);
  resolveLookup('stale-url');
  await slow;
  assert.equal(audio.src, 'new');
  audio.onloadedmetadata();
  assert.equal(audio.currentTime, 2);
  assert.equal(frames.size, 1);
  audio.currentTime = 9.95;
  audio.ontimeupdate();
  assert.equal(events.at(-1).didFinish, false);
  audio.pause();
  assert.equal(frames.size, 0);
  await audio.play();
  assert.equal(frames.size, 1);
  audio.ended = true;
  audio.onended();
  assert.equal(events.filter(event => event.didFinish).length, 1);
  assert.equal(frames.size, 0);

  const pending = manager.loadTrack('pending', true, undefined, 0, undefined, 'pending-id');
  await Promise.resolve();
  await manager.stop();
  resolveLookup('late-url');
  await pending;
  assert.equal(audio.src, 'new');
  manager.release();
  console.log('Web playback lifecycle OK');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
