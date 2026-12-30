import readline from 'node:readline';
import { LanguageModel, UserDictionary } from './lm.js';
import { ViterbiDecoder } from './decoder.js';

const BENCHMARK_CASES = [
  // Core ambiguous sentences
  { input: 'hom nay toi co viec ban', expected: 'hôm nay tôi có việc bận' },
  { input: 'Hom nay toi co viec ban.', expected: 'Hôm nay tôi có việc bận.' },
  { input: 'toi co mot nguoi ban than', expected: 'tôi có một người bạn thân' },
  { input: 'co ay rat dam dang', expected: 'cô ấy rất đảm đang' },
  { input: 'toi muon uong ca phe sua da', expected: 'tôi muốn uống cà phê sữa đá' },
  { input: 'bo me toi dang o nha', expected: 'bố mẹ tôi đang ở nhà' },
  { input: 'ngay mai troi nang dep', expected: 'ngày mai trời nắng đẹp' },
  { input: 'ban co the giup toi khong', expected: 'bạn có thể giúp tôi không' },
  { input: 'tieng viet rat giau va dep', expected: 'tiếng Việt rất giàu và đẹp' },
  { input: 'toi dang lam viec tren may tinh', expected: 'tôi đang làm việc trên máy tính' },
  { input: 'hoc lap trinh voi tri tue nhan tao', expected: 'học lập trình với trí tuệ nhân tạo' },
  { input: 'xin chao cac ban', expected: 'xin chào các bạn' },
  { input: 'chuc mung nam moi', expected: 'chúc mừng năm mới' },
  { input: 'toi song o ha noi va lam viec tai viet nam', expected: 'tôi sống ở Hà Nội và làm việc tại Việt Nam' },
  { input: 'hom nay toi test code tren server', expected: 'hôm nay tôi test code trên server' },
  { input: 'toi khong biet bay gio la may gio roi', expected: 'tôi không biết bây giờ là mấy giờ rồi' },

  // Open-domain / whole-sentence context contrast pairs
  { input: 'toi nghi rang giai phap nay rat hop ly', expected: 'tôi nghĩ rằng giải pháp này rất hợp lý' },
  { input: 'hom nay la ngay nghi cuoi tuan', expected: 'hôm nay là ngày nghỉ cuối tuần' },
  { input: 'chung toi se di du lich vao mua he', expected: 'chúng tôi sẽ đi du lịch vào mùa hè' },
  { input: 'hoc sinh dang lam bai tap trong lop', expected: 'học sinh đang làm bài tập trong lớp' },
  { input: 'moi nguoi deu co co hoi thanh cong', expected: 'mọi người đều có cơ hội thành công' },
  { input: 'lich su va van hoa cua dan toc viet nam', expected: 'lịch sử và văn hoá của dân tộc Việt Nam' },
  { input: 'con duong nay dan ra san bay quoc te', expected: 'con đường này dẫn ra sân bay quốc tế' },
  { input: 'anh ay la mot ky su phan mem gioi', expected: 'anh ấy là một kỹ sư phần mềm giỏi' },
];

function runBenchmark() {
  const tLoad = performance.now();
  const lm = new LanguageModel();
  const loadMs = performance.now() - tLoad;
  const userDict = new UserDictionary();
  const decoder = new ViterbiDecoder(lm, userDict);

  console.log('=== Vietnamese Pinyin IME Prototype Benchmark ===');
  console.log(`LM load time: ${loadMs.toFixed(1)} ms`);
  console.log('LM stats:', lm.stats());
  console.log('');

  let exactMatches = 0;
  let totalWords = 0;
  let correctWords = 0;
  const latencies = [];

  for (const tc of BENCHMARK_CASES) {
    const res = decoder.decode(tc.input);
    latencies.push(res.latencyMs);

    const exact = res.decoded === tc.expected;
    if (exact) exactMatches++;

    const gotWords = res.decoded.split(/\s+/);
    const expWords = tc.expected.split(/\s+/);
    for (let i = 0; i < expWords.length; i++) {
      totalWords++;
      if (gotWords[i] === expWords[i]) correctWords++;
    }

    const mark = exact ? 'PASS' : 'DIFF';
    console.log(`[${mark}] (${res.latencyMs.toFixed(3)} ms)`);
    console.log(`  in : ${tc.input}`);
    console.log(`  out: ${res.decoded}`);
    if (!exact) {
      console.log(`  exp: ${tc.expected}`);
    }
  }

  const avgMs = latencies.reduce((a, b) => a + b, 0) / latencies.length;
  const maxMs = Math.max(...latencies);
  console.log('');
  console.log(
    `Sentence exact match : ${exactMatches}/${BENCHMARK_CASES.length} (${((exactMatches / BENCHMARK_CASES.length) * 100).toFixed(1)}%)`
  );
  console.log(
    `Word accuracy        : ${correctWords}/${totalWords} (${((correctWords / totalWords) * 100).toFixed(1)}%)`
  );
  console.log(`Latency (avg / max)  : ${avgMs.toFixed(3)} ms / ${maxMs.toFixed(3)} ms`);
}

function runRepl() {
  const lm = new LanguageModel();
  const userDict = new UserDictionary();
  const decoder = new ViterbiDecoder(lm, userDict);

  console.log('Vietnamese Pinyin IME CLI (type unaccented Vietnamese, Ctrl+C to exit)');
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: 'khong dau> ',
  });
  rl.prompt();
  rl.on('line', (line) => {
    const res = decoder.decode(line.trim());
    console.log(`  => ${res.decoded}  [${res.latencyMs.toFixed(3)} ms]`);
    rl.prompt();
  });
}

if (process.argv.includes('--bench')) {
  runBenchmark();
} else {
  runRepl();
}
