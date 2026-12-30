import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCasePattern,
  isValidVietnameseAscii,
  stripAccents,
} from '../src/phonology.js';
import { LanguageModel, UserDictionary } from '../src/lm.js';
import { ViterbiDecoder } from '../src/decoder.js';
import { IMEEngine } from '../src/imeEngine.js';

test('phonology strips accents and preserves case', () => {
  assert.equal(stripAccents('Hôm nay tôi có việc bận'), 'Hom nay toi co viec ban');
  assert.equal(stripAccents('Đà Nẵng'), 'Da Nang');
  assert.equal(applyCasePattern('việt', 'Viet'), 'Việt');
  assert.equal(applyCasePattern('đảm', 'DAM'), 'ĐẢM');
  assert.equal(applyCasePattern('hôm', 'hom'), 'hôm');
});

test('phonotactics filters non-Vietnamese English syllables', () => {
  assert.equal(isValidVietnameseAscii('server'), false);
  assert.equal(isValidVietnameseAscii('script'), false);
  assert.equal(isValidVietnameseAscii('world'), false);
  assert.equal(isValidVietnameseAscii('ban'), true);
  assert.equal(isValidVietnameseAscii('nghien'), true);
});

test('Viterbi decoder restores ambiguous Vietnamese sentences accurately', () => {
  const lm = new LanguageModel();
  const userDict = new UserDictionary();
  const decoder = new ViterbiDecoder(lm, userDict);

  const cases = [
    ['hom nay toi co viec ban', 'hôm nay tôi có việc bận'],
    ['Hom nay toi co viec ban.', 'Hôm nay tôi có việc bận.'],
    ['co ay rat dam dang', 'cô ấy rất đảm đang'],
    ['toi muon uong ca phe sua da', 'tôi muốn uống cà phê sữa đá'],
    ['tieng viet rat giau va dep', 'tiếng Việt rất giàu và đẹp'],
    ['hoc lap trinh voi tri tue nhan tao', 'học lập trình với trí tuệ nhân tạo'],
    ['toi song o ha noi va lam viec tai viet nam', 'tôi sống ở Hà Nội và làm việc tại Việt Nam'],
    ['hom nay toi test code tren server', 'hôm nay tôi test code trên server'],
    ['toi co mot nguoi ban than', 'tôi có một người bạn thân'],
    ['toi nghi rang giai phap nay rat hop ly', 'tôi nghĩ rằng giải pháp này rất hợp lý'],
    ['hom nay la ngay nghi cuoi tuan', 'hôm nay là ngày nghỉ cuối tuần'],
    ['con duong nay dan ra san bay quoc te', 'con đường này dẫn ra sân bay quốc tế'],
    ['lich su va van hoa cua dan toc viet nam', 'lịch sử và văn hoá của dân tộc Việt Nam'],
  ];

  // Warm up V8 JIT paths before asserting per-sentence latency
  decoder.decode('xin chao cac ban');

  const latencies = [];
  for (const [input, expected] of cases) {
    const res = decoder.decode(input);
    assert.equal(res.decoded, expected);
    latencies.push(res.latencyMs);
  }
  const avgLatency = latencies.reduce((a, b) => a + b, 0) / latencies.length;
  assert.ok(avgLatency < 15, `Expected avg latency < 15ms, got ${avgLatency.toFixed(2)}ms`);
});

test('Whole-sentence context disambiguates identical ASCII words differently by sentence meaning', () => {
  const lm = new LanguageModel();
  const userDict = new UserDictionary();
  const decoder = new ViterbiDecoder(lm, userDict);

  // "ban" -> "bận" vs "bạn" vs "bán"
  assert.equal(decoder.decode('hom nay toi co viec ban').decoded, 'hôm nay tôi có việc bận');
  assert.equal(decoder.decode('toi co mot nguoi ban than').decoded, 'tôi có một người bạn thân');
  assert.equal(decoder.decode('cua hang nay ban rat nhieu do').decoded, 'cửa hàng này bán rất nhiều đồ');

  // "nghi" -> "nghĩ" vs "nghỉ"
  assert.equal(decoder.decode('toi nghi rang dieu do dung').decoded, 'tôi nghĩ rằng điều đó đúng');
  assert.equal(decoder.decode('hom nay la ngay nghi le').decoded, 'hôm nay là ngày nghỉ lễ');
});

test('Viterbi decoder preserves URLs, emails, and identifiers verbatim', () => {
  const lm = new LanguageModel();
  const userDict = new UserDictionary();
  const decoder = new ViterbiDecoder(lm, userDict);

  const res = decoder.decode('toi gui tin nhan qua https://example.com/vi_VN cho user_id');
  assert.equal(
    res.decoded,
    'tôi gửi tin nhắn qua https://example.com/vi_VN cho user_id'
  );
});

test('IMEEngine state machine supports Space-boundary decoding, Esc raw mode, pinning, and commit', () => {
  const lm = new LanguageModel();
  const userDict = new UserDictionary();
  const decoder = new ViterbiDecoder(lm, userDict);
  const ime = new IMEEngine(decoder, userDict, { decodeOnSpace: true });

  // Trailing word stays pending until Space
  ime.typeString('hom nay toi co viec ba');
  let state = ime.getState();
  assert.equal(state.preEditText, 'hôm nay tôi có việc ba');
  assert.equal(state.words.at(-1).pending, true);

  // Completing with 'n ' decodes 'ban' -> 'bận' in context
  ime.typeString('n ');
  state = ime.getState();
  assert.equal(state.preEditText, 'hôm nay tôi có việc bận ');

  // Esc toggles raw ASCII mode
  ime.handleKey('Escape');
  assert.equal(ime.getState().rawMode, true);
  assert.equal(ime.getState().preEditText, 'hom nay toi co viec ban ');

  // Esc toggles back to decoded mode
  ime.handleKey('Escape');
  assert.equal(ime.getState().rawMode, false);
  assert.equal(ime.getState().preEditText, 'hôm nay tôi có việc bận ');

  // Manual pin overrides word #5 ("ban") to "bạn"
  state = ime.selectCandidate(5, 'bạn');
  assert.equal(state.words[5].chosen, 'bạn');
  assert.equal(state.words[5].pinned, true);

  // Period commits composition and learns in UserDictionary
  ime.handleKey('Backspace');
  ime.handleKey('.');
  state = ime.getState();
  assert.equal(state.rawBuffer, '');
  assert.equal(state.committedText, 'hôm nay tôi có việc bạn.');
  assert.ok(state.userDictStats.unigrams > 0);
});

test('Conversational context keeps "với bạn" when followed by "được"', () => {
  const lm = new LanguageModel();
  const userDict = new UserDictionary();
  const decoder = new ViterbiDecoder(lm, userDict);

  assert.equal(decoder.decode('uong ca phe voi ban').decoded, 'uống cà phê với bạn');
  assert.equal(decoder.decode('uong ca phe voi ban duoc').decoded, 'uống cà phê với bạn được');
  assert.equal(
    decoder.decode('Hom nay toi co viec ban, nen toi khong the di uong ca phe voi ban duoc.').decoded,
    'Hôm nay tôi có việc bận, nên tôi không thể đi uống cà phê với bạn được.'
  );
});

test('Accent placement toggle supports both modern and traditional styles', () => {
  const lm = new LanguageModel();
  const userDict = new UserDictionary();
  const decoder = new ViterbiDecoder(lm, userDict);

  assert.equal(
    decoder.decode('hoa binh va toa an uy ban', { accentStyle: 'modern' }).decoded,
    'hoà bình và toà án uỷ ban'
  );
  assert.equal(
    decoder.decode('hoa binh va toa an uy ban', { accentStyle: 'traditional' }).decoded,
    'hòa bình và tòa án ủy ban'
  );
});

test('Telex forcing lets users pin candidates inline without breaking English words', () => {
  const lm = new LanguageModel();
  const userDict = new UserDictionary();
  const decoder = new ViterbiDecoder(lm, userDict);

  const res = decoder.decode('uong ca phe voi banj dduowcj va test server now', {
    telexForce: true,
  });
  assert.equal(res.decoded, 'uống cà phê với bạn được và test server now');
  assert.equal(res.words[4].telexForced, true);
  assert.equal(res.words[5].telexForced, true);

  const forcedBusy = decoder.decode('baanj vieecj vieets code', { telexForce: true });
  assert.equal(forcedBusy.decoded, 'bận việc viết code');
});

test('Linear-time decoder handles 600-word input quickly without quadratic slowdown', () => {
  const lm = new LanguageModel();
  const userDict = new UserDictionary();
  const decoder = new ViterbiDecoder(lm, userDict);

  // Warm up JIT
  decoder.decode('hom nay toi co viec ban');

  // 600 words in a single run-on block (worst case without sentence breaks)
  const chunk = 'hom nay toi co viec ban nen toi khong the di choi';
  const longRunOn = Array.from({ length: 50 }, () => chunk).join(' ');
  const res = decoder.decode(longRunOn);
  assert.equal(res.words.length, 600);
  assert.ok(res.latencyMs < 250, `Expected < 250ms for 600-word cold decode, got ${res.latencyMs}ms`);

  // Realistic 600-word multi-sentence essay: incremental typing on the final sentence stays < 15ms
  const essayBase = Array.from({ length: 49 }, () => `${chunk}.`).join(' ');
  decoder.decode(`${essayBase} hom nay toi`);
  const incremental = decoder.decode(`${essayBase} hom nay toi co viec ban`);
  assert.ok(
    incremental.latencyMs < 15,
    `Expected < 15ms for incremental 600-word edit, got ${incremental.latencyMs}ms`
  );
});
