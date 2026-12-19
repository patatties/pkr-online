// voices.test.mjs — voice pack integrity (manifest <-> files on disk) + PKRAudio voice helpers.
// The .vox files are Ogg Vorbis (ElevenLabs voice pack copied from Velvet Table, see LICENSE.txt).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PKRAudio } from '../app/js/audio/audio.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VOICES = path.resolve(HERE, '../app/assets/voices');
const manifest = JSON.parse(fs.readFileSync(path.join(VOICES, 'voices.json'), 'utf8'));

const EXPECTED_IDS = ['dealer', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'];
const DEALER_REQUIRED = ['d_flop', 'd_turn', 'd_river', 'd_showdown', 'd_wins', 'd_win_you', 'd_split', 'd_your_turn', 'c_As', 'c_2c',
  'd_new_hand', 'd_pot', 'd_seat', 'd_you'];
const PLAYER_REQUIRED = ['check_0', 'call_0', 'raise_0', 'fold_0', 'allin_0', 'win_0', 'win_big_0', 'bust_0', 'nice_hand_0', 'unlucky_0', 'greet_0',
  'bet_0', 'think_0', 'split_0', 'callallin_0', 'fold_chat_0', 'raise_to_0', 'hundred', 'thousand', 'n1', 'n25', 'n99'];

test('voices: manifest lists dealer + 16 voices in order with label and gender', () => {
  assert.deepEqual(Object.keys(manifest.voices), EXPECTED_IDS);
  assert.equal(Object.keys(manifest.voices).length, 17);
  assert.equal(manifest.voices.dealer.dealer, true);
  assert.equal(manifest.voices.dealer.gender, 'd');
  assert.equal(manifest.voices.dealer.label, 'Dealer');
  for (const id of EXPECTED_IDS.slice(1)) {
    const v = manifest.voices[id];
    assert.equal(v.dealer, false, id + ' dealer flag');
    assert.equal(v.gender, id[0], id + ' gender');
    assert.ok(typeof v.label === 'string' && v.label.length > 1, id + ' label');
  }
  assert.equal(manifest.sample_rate, 44100);
});

test('voices: dealer_lines (64) and lines (141) are complete and unique', () => {
  assert.ok(Array.isArray(manifest.dealer_lines) && Array.isArray(manifest.lines));
  assert.equal(manifest.dealer_lines.length, 64);
  assert.equal(manifest.lines.length, 141);
  assert.equal(new Set(manifest.dealer_lines).size, 64, 'dealer_lines unique');
  assert.equal(new Set(manifest.lines).size, 141, 'lines unique');
  // 52 card lines c_<rank><suit>
  const cards = manifest.dealer_lines.filter((k) => k.startsWith('c_'));
  assert.equal(cards.length, 52);
  assert.equal(new Set(cards).size, 52);
  for (const k of DEALER_REQUIRED) assert.ok(manifest.dealer_lines.includes(k), 'dealer_lines missing ' + k);
  for (const k of PLAYER_REQUIRED) assert.ok(manifest.lines.includes(k), 'lines missing ' + k);
  for (let n = 1; n <= 99; n++) assert.ok(manifest.lines.includes('n' + n), 'missing n' + n);
  // no key appears in both lists
  const overlap = manifest.dealer_lines.filter((k) => manifest.lines.includes(k));
  assert.deepEqual(overlap, []);
});

test('voices: every folder holds every manifest key as a .vox and nothing else', () => {
  const dealerKeys = manifest.dealer_lines.concat(manifest.lines).sort(); // dealer says all player lines too
  let totalFiles = 0;
  let totalBytes = 0;
  for (const id of EXPECTED_IDS) {
    const dir = path.join(VOICES, id);
    assert.ok(fs.existsSync(dir), 'missing folder ' + id);
    const files = fs.readdirSync(dir).sort();
    const want = (id === 'dealer' ? dealerKeys : manifest.lines.slice().sort()).map((k) => k + '.vox');
    assert.deepEqual(files, want, id + ' file set differs from manifest');
    assert.equal(files.length, id === 'dealer' ? 205 : 141, id + ' file count');
    for (const f of files) {
      const st = fs.statSync(path.join(dir, f));
      assert.ok(st.size > 800, `${id}/${f} suspiciously small (${st.size})`);
      totalFiles++;
      totalBytes += st.size;
    }
  }
  assert.equal(totalFiles, 205 + 16 * 141);
  assert.equal(totalFiles, 2461);
  assert.ok(totalBytes > 25 * 1024 * 1024 && totalBytes < 35 * 1024 * 1024, 'pack size ~28 MB, got ' + totalBytes);
});

test('voices: every .vox is Ogg Vorbis mono 44.1 kHz (OggS magic + vorbis ident header)', () => {
  let checked = 0;
  for (const id of EXPECTED_IDS) {
    const dir = path.join(VOICES, id);
    const files = fs.readdirSync(dir);
    for (const f of files) {
      const fd = fs.openSync(path.join(dir, f), 'r');
      const head = Buffer.alloc(96);
      const n = fs.readSync(fd, head, 0, 96, 0);
      fs.closeSync(fd);
      assert.ok(n >= 48, `${id}/${f} short read`);
      assert.equal(head.subarray(0, 4).toString('latin1'), 'OggS', `${id}/${f} OggS magic`);
      // Ogg page header = 27 bytes + segment table (head[26] segments); ident packet = 0x01 'vorbis' ...
      const off = 27 + head[26];
      assert.equal(head.subarray(off, off + 7).toString('latin1'), '\x01vorbis', `${id}/${f} vorbis ident packet`);
      const channels = head[off + 11];
      const rate = head.readUInt32LE(off + 12);
      assert.equal(channels, 1, `${id}/${f} channels`);
      assert.equal(rate, manifest.sample_rate, `${id}/${f} sample rate ${rate}`);
      assert.equal(rate, 44100);
      checked++;
    }
  }
  assert.equal(checked, 2461);
  const lic = fs.readFileSync(path.join(VOICES, 'LICENSE.txt'), 'utf8');
  assert.ok(/ElevenLabs/.test(lic) && /commercial-use license/i.test(lic), 'LICENSE.txt present and documents ElevenLabs licence');
});

test('voices: PKRAudio voice helpers (manifest via fetch stub, no AudioContext needed)', async () => {
  const a = new PKRAudio({ muted: false });
  assert.equal(a.available, true);
  assert.deepEqual(a.listVoices(), []);
  assert.equal(a.voiceLine('m1', 'check'), null);

  // serve only the manifest; nothing in loadVoices() should decode audio
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url) === 'assets/voices/voices.json') return { ok: true, status: 200, json: async () => manifest };
    return { ok: false, status: 404 };
  };
  try {
    const t0 = Date.now();
    const ok = await a.loadVoices();
    assert.equal(ok, true);
    assert.ok(Date.now() - t0 < 500, 'loadVoices resolves quickly (manifest only)');
    assert.deepEqual(calls, ['assets/voices/voices.json'], 'only the manifest is fetched');
    assert.equal(a.getDebugInfo().voices.loaded, true);
    assert.equal(a.getDebugInfo().voices.voices, 17);
    assert.equal(a.getDebugInfo().voices.dealerLines, 64);
    assert.equal(a.getDebugInfo().voices.playerLines, 141);

    const list = a.listVoices();
    assert.equal(list.length, 17);
    assert.deepEqual(list.map((v) => v.id), EXPECTED_IDS);
    assert.deepEqual(list[0], { id: 'dealer', label: 'Dealer', gender: 'd', dealer: true });
    assert.equal(list.filter((v) => v.dealer).length, 1);
    assert.deepEqual(Object.keys(list[4]).sort(), ['dealer', 'gender', 'id', 'label']);

    // exact keys resolve to themselves
    for (const k of ['check_0', 'nice_hand_0', 'n25', 'hundred', 'win_big_1']) assert.equal(a.voiceLine('m1', k), k);
    assert.equal(a.voiceLine('dealer', 'd_flop'), 'd_flop');
    assert.equal(a.voiceLine('dealer', 'c_As'), 'c_As');
    // bases resolve to an existing variant
    const seen = new Set();
    for (let i = 0; i < 60; i++) {
      const k = a.voiceLine('m2', 'check');
      assert.ok(['check_0', 'check_1', 'check_2'].includes(k), 'check variant: ' + k);
      seen.add(k);
      assert.ok(['nice_hand_0', 'nice_hand_1', 'nice_hand_2'].includes(a.voiceLine('f3', 'nice_hand')));
      assert.ok(['greet_0', 'greet_1', 'greet_2'].includes(a.voiceLine('f8', 'greet')));
    }
    assert.ok(seen.size >= 2, 'random variant pick spreads over the variants');
    assert.ok(manifest.lines.includes(a.voiceLine('m1', 'fold_chat')));
    assert.ok(manifest.lines.includes(a.voiceLine('m1', 'callallin')));
    assert.equal(a.voiceLine('m1', 'nope_0'), null);
    assert.equal(a.voiceLine('m1', 'd_flop'), null);
    assert.equal(a.voiceLine('dealer', 'check'), null);
    assert.equal(a.voiceLine('x9', 'check'), null);

    // numberLine: only existing keys
    assert.deepEqual(a.numberLine(1), ['n1']);
    assert.deepEqual(a.numberLine(25), ['n25']);
    assert.deepEqual(a.numberLine(99), ['n99']);
    assert.deepEqual(a.numberLine(100), ['hundred']);
    assert.deepEqual(a.numberLine(125), ['hundred', 'n25']);
    assert.deepEqual(a.numberLine(999), ['n9', 'hundred', 'n99']);
    assert.deepEqual(a.numberLine(1000), ['thousand']);
    assert.deepEqual(a.numberLine(2500), ['n2', 'thousand', 'n5', 'hundred']);
    assert.deepEqual(a.numberLine(0), []);
    assert.deepEqual(a.numberLine(-5), []);
    assert.deepEqual(a.numberLine('abc'), []);
    for (let n = 1; n <= 999; n++) {
      for (const k of a.numberLine(n)) assert.ok(manifest.lines.includes(k), `numberLine(${n}) -> unknown ${k}`);
    }

    // no AudioContext in Node and no network: voice calls fail softly without throwing
    assert.equal(a.dealerVoice('d_flop'), false);
    assert.equal(a.playerVoice('m1', 'check'), false);
    assert.equal(a.previewVoice('f1'), false);
    a.stopVoices();
    assert.equal(a.dealerVoice('nope'), false);
    assert.equal(a.playerVoice('nobody', 'check'), false);
    const d = a.getDebugInfo();
    assert.equal(d.voices.active, 0);
    assert.equal(d.voices.decoded, 0);
    assert.deepEqual(d.errors, []);
    assert.equal(a.voiceLog.length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});
