import { onRequest } from 'firebase-functions/v2/https';
import { MongoClient } from 'mongodb';

import openrouterAPIKey from './openrouterAPIKey.json' with { type: "json" } ;
// { "key": "..." } = secret API_KEY của Worker law-embed (gitignored, như openrouterAPIKey.json)
import embedWorkerKey from './embedWorkerKey.json' with { type: "json" } ;

const EMBED_WORKER_URL = 'https://law-embed.lawmachine.workers.dev/api/embed';
// LLM qua Workers AI (cùng Worker, cùng x-key). Worker cho LLM dùng tới 9.000 neuron/ngày, embedding
// 1.000. LLM vượt mức trả 429 -> askLawAI tự chuyển sang OpenRouter. Embed vượt mức trả 429
// "embed_quota" -> askLawAI DỪNG, không chuyển OpenRouter.
const WORKER_CHAT_URL = 'https://law-embed.lawmachine.workers.dev/v1/chat/completions';

// URI đọc từ functions/.env (gitignored, Firebase tự nạp khi deploy).
// Hiện trỏ Mongo Oracle (user lawapp: chỉ đọc, ghi được AILawJobs).
// Oracle chết -> đổi 2 biến này về URI Mongo công ty rồi deploy lại.
// Lúc firebase CLI phân tích code để deploy, .env chưa được nạp -> chỉ bắt buộc khi chạy thật
// (K_SERVICE do Cloud Run đặt). Placeholder không kết nối gì vì MongoClient chỉ nối khi dùng.
function requireEnv(k) {
  const v = process.env[k];
  if (v) return v;
  if (process.env.K_SERVICE) throw new Error(`Thiếu biến môi trường ${k} (functions/.env)`);
  return 'mongodb://127.0.0.1:1/?directConnection=true';
}

// Mongo metadata (LawCollection, LawSearchContent, LawSearchDescription).
const client = new MongoClient(requireEnv('MONGODB_URI'));

// Mongo ragdb: collection `chunks` + index $vectorSearch — nguồn RAG cho askLawAI
const ragClient = new MongoClient(requireEnv('MONGODB_URI_RAG'));
const RAG_DB = 'ragdb';
const RAG_CHUNKS = 'chunks';
const RAG_VECTOR_INDEX = 'vector_index';


function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ── Job câu trả lời AI ───────────────────────────────────────────────────────
// Khi user out ra app khác, HĐH đóng băng JS của app và ngắt kết nối HTTP, nên
// app KHÔNG THỂ tự nhận nốt câu trả lời. Vì vậy askLawAI luôn chạy tiếp cho
// xong (kể cả khi client đã ngắt) và ghi câu trả lời vào collection này; lúc
// user quay lại app thì app gọi getLawAIAnswer để lấy về.
// Doc: { _id: jobId, status: 'running'|'done'|'error', text, error, code,
//        createdAt, updatedAt }
const AI_JOBS = 'AILawJobs';
const AI_JOB_TTL_SECONDS = 24 * 60 * 60; // job cũ tự hết hạn, không cần cron
const VALID_JOB_ID = /^[A-Za-z0-9_-]{8,64}$/;

let aiJobsIndexReady = null;
async function aiJobsCol() {
  const col = client.db('LawMachine').collection(AI_JOBS);
  if (!aiJobsIndexReady) {
    // createIndex là idempotent -> gọi 1 lần mỗi instance là đủ.
    aiJobsIndexReady = col
      .createIndex({ createdAt: 1 }, { expireAfterSeconds: AI_JOB_TTL_SECONDS })
      .catch(e => console.warn('AILawJobs TTL index:', e?.message));
  }
  await aiJobsIndexReady;
  return col;
}

// Điều kiện lọc theo khoảng ngày ký (info.lawDaySign lưu dạng chuỗi ISO,
// so sánh chuỗi ISO theo thứ tự từ điển là hợp lệ).
function buildDateCondition(dateFrom, dateTo) {
  const range = {};
  if (dateFrom) range.$gte = dateFrom;
  if (dateTo) range.$lte = dateTo;
  return Object.keys(range).length ? { 'info.lawDaySign': range } : null;
}

// Điều kiện lọc theo cơ quan ban hành: mã viết tắt nằm trong số hiệu (_id),
// ví dụ 221/2026/NĐ-CP -> CP, 11/2026/TT-BCA -> BCA.
// Riêng Quốc hội, số hiệu có số khóa đi kèm (59/2020/QH14, 80/2025/QH15),
// nên cho phép có chữ số ngay sau mã; chỉ chặn khi theo sau là chữ cái
// để tránh khớp nhầm với mã dài hơn.
function buildAgencyCondition(agencies) {
  if (!Array.isArray(agencies) || !agencies.length) return null;
  return {
    $or: agencies.map(code => ({
      _id: new RegExp(`[-/]${escapeRegex(code)}\\d*(?![A-Za-z])`, 'i'),
    })),
  };
}


export const searchLawDescription = onRequest(async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json([]);
    return;
  }
  try {
    const database = client.db('LawMachine');
    const LawContent = database.collection('LawSearchDescription');

    const conditions = [];

    const input = (req.body.input || '').trim();
    if (input) {
      const keywords = input.split(/\s+/).filter(Boolean);
      keywords.forEach(word => {
        conditions.push({
          $or: [
            { _id: new RegExp(word, 'i') },
            { 'info.lawDescription': new RegExp(word, 'i') },
            { 'info.lawNameDisplay': new RegExp(word, 'i') },
          ],
        });
      });
    }

    const dateCond = buildDateCondition(req.body.dateFrom, req.body.dateTo);
    if (dateCond) conditions.push(dateCond);

    const agencyCond = buildAgencyCondition(req.body.agencies);
    if (agencyCond) conditions.push(agencyCond);

    // ← Thêm filter loại văn bản
    const lawTypeCond = buildLawTypeCondition(req.body.lawTypes);
    if (lawTypeCond) conditions.push(lawTypeCond);

    const query = conditions.length ? { $and: conditions } : {};

    const result = await LawContent.find(query)
      .project({ info: 1 })
      .sort({ 'info.lawDaySign': -1 })
      .limit(300)
      .allowDiskUse(true)
      .toArray();

    res.json(result);
  } catch (e) {
    console.error('searchLawDescription error:', e);
    res.status(500).json([]);
  }
});

// ← Thêm hàm này
function buildLawTypeCondition(lawTypes) {
  if (!Array.isArray(lawTypes)) {
    return null; // Không gửi lawTypes -> không filter
  }

  // Bỏ chọn cả 4 loại -> không trả văn bản nào (giống lọc phía client cũ)
  if (lawTypes.length === 0) {
    return { _id: { $in: [] } };
  }

  // Nếu chọn tất cả 4 loại, không cần filter
  if (lawTypes.length === 4) {
    return null;
  }

  const patterns = [];

  if (lawTypes.includes(0)) {
    patterns.push(/^(Luật|Bộ luật)/i);
  }
  if (lawTypes.includes(1)) {
    patterns.push(/^Nghị định/i);
  }
  if (lawTypes.includes(2)) {
    patterns.push(/^Thông tư/i);
  }
  if (lawTypes.includes(3)) {
    // Loại "Khác" - không match 3 loại trên
    patterns.push(/^(?!(Luật|Bộ luật|Nghị định|Thông tư))/i);
  }

  // Tạo $or điều kiện: match một trong các pattern
  return {
    $or: patterns.map(pattern => ({
      'info.lawNameDisplay': pattern,
    })),
  };
}

export const countAllLaw = onRequest(async (req, res) => {
  if (req.method === 'POST') {
    try {
      const database = client.db('LawMachine');
      const LawContent = database.collection('LawSearchDescription');

      const estimate = await LawContent.countDocuments();

      res.json(estimate);
    } finally {
    }
  }
});


export const searchContent = onRequest(async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json([]);
    return;
  }
  try {
    const database = client.db('LawMachine');
    const LawSearch = database.collection('LawSearchContent');

    const conditions = [];

    const input = (req.body.input || '').trim();
    if (input) {
      conditions.push({ fullText: new RegExp(`${input}`, 'i') });
    }

    const dateCond = buildDateCondition(req.body.dateFrom, req.body.dateTo);
    if (dateCond) conditions.push(dateCond);

    const agencyCond = buildAgencyCondition(req.body.agencies);
    if (agencyCond) conditions.push(agencyCond);

    // ← Thêm filter loại văn bản
    const lawTypeCond = buildLawTypeCondition(req.body.lawTypes);
    if (lawTypeCond) conditions.push(lawTypeCond);

    const query = conditions.length ? { $and: conditions } : {};

    const result = await LawSearch.find(query)
      .project({ info: 1 })
      .sort({ 'info.lawDaySign': -1 })
      .limit(300)
      .allowDiskUse(true)
      .toArray();

    res.json(result);
  } catch (e) {
    console.error('searchContent error:', e);
    res.status(500).json([]);
  }
});

export const callOneLaw = onRequest(async (req, res) => {
  if (req.method === 'POST') {
    let a;

    try {
      const database = client.db('LawMachine');
      const LawContent = database.collection('LawCollection');
      // Query for a movie that has the title 'Back to the Future'

      a = await LawContent.findOne({ _id: req.body.screen });
    } finally {
    }

    res.json(a);
  }
});

// Văn bản app TỰ TẢI về máy ở lần mở đầu tiên sau khi cài (DefaultLaws, sửa
// bằng màn "Tải sẵn" của lawRNTool). Doc: { _id: lawId, order, addedAt }.
// Trả { ids } theo order; bỏ id không còn trong LawCollection.
export const getDefaultLaws = onRequest(async (req, res) => {
  try {
    const db = client.db('LawMachine');
    const docs = await db
      .collection('DefaultLaws')
      .find({}, { projection: { _id: 1 } })
      .sort({ order: 1, addedAt: 1 })
      .toArray();
    const ids = docs.map(d => d._id);
    const found = await db
      .collection('LawCollection')
      .find({ _id: { $in: ids } }, { projection: { _id: 1 } })
      .toArray();
    const ok = new Set(found.map(d => d._id));
    res.json({ ids: ids.filter(id => ok.has(id)) });
  } catch (e) {
    console.error('getDefaultLaws error:', e);
    res.status(500).json({ ids: [], error: e?.message || String(e) });
  }
});

// Văn bản ký trong N ngày gần nhất (mặc định 30), không giới hạn số lượng.
export const getlastedlaws = onRequest(async (req, res) => {
  if (req.method === 'POST') {
    try {
      const days = Number(req.body?.days) > 0 ? Number(req.body.days) : 30;
      const from = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      from.setUTCHours(0, 0, 0, 0);

      const LawContent = client
        .db('LawMachine')
        .collection('LawSearchDescription');
      const o = await LawContent.find(buildDateCondition(from.toISOString()))
        .project({ info: 1 })
        .sort({ 'info.lawDaySign': -1 })
        .toArray();
      res.json(o);
    } catch (e) {
      console.error('getlastedlaws error:', e);
      res.status(500).json([]);
    }
  }
});



// ── Dữ liệu gợi ý (suggest) cho tab "Tìm văn bản" ────────────────────────
// Client tải & cache toàn bộ { _id, lawDescription } để gợi ý ngay khi gõ
// (không gọi server mỗi phím). Đồng bộ RẺ theo 3 mức:
//   1) countAllLaw (đã có) -> gate: chỉ vài byte, gọi mỗi lần mở app.
//   2) getSuggestIds -> khi count đổi, tải danh sách _id (nhẹ) để tìm phần thiếu.
//   3) getSuggestDescs -> chỉ tải lawDescription của các _id còn thiếu.
// getSuggestData: tải FULL 1 lần lúc cài / khi mất cache.
// Dùng key ngắn i=_id, d=lawDescription để nhẹ payload.

export const getSuggestData = onRequest(async (req, res) => {
  try {
    const col = client.db('LawMachine').collection('LawSearchDescription');
    const rows = await col
      .find({}, { projection: { 'info.lawDescription': 1 } })
      .toArray();
    const data = rows.map(r => ({ i: r._id, d: r.info?.lawDescription || '' }));
    res.json({ count: data.length, data });
  } catch (e) {
    console.error('getSuggestData error:', e);
    res.status(500).json({ count: 0, data: [] });
  }
});

export const getSuggestIds = onRequest(async (req, res) => {
  try {
    const col = client.db('LawMachine').collection('LawSearchDescription');
    const rows = await col.find({}, { projection: { _id: 1 } }).toArray();
    res.json({ count: rows.length, ids: rows.map(r => r._id) });
  } catch (e) {
    console.error('getSuggestIds error:', e);
    res.status(500).json({ count: 0, ids: [] });
  }
});

export const getSuggestDescs = onRequest(async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json([]);
    return;
  }
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    if (!ids.length) {
      res.json([]);
      return;
    }
    const col = client.db('LawMachine').collection('LawSearchDescription');
    const rows = await col
      .find({ _id: { $in: ids } }, { projection: { 'info.lawDescription': 1 } })
      .toArray();
    res.json(rows.map(r => ({ i: r._id, d: r.info?.lawDescription || '' })));
  } catch (e) {
    console.error('getSuggestDescs error:', e);
    res.status(500).json([]);
  }
});


export const askLawAI = onRequest(
  // timeoutSeconds cao hơn mặc định (60s) vì hàm phải chạy tiếp cho xong câu
  // trả lời ngay cả khi client đã ngắt kết nối (user out ra app khác).
  { memory: '256MiB', timeoutSeconds: 180 },
  async (req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }

    const { question, history = [], plan = 'free' } = req.body;
    if (!question) { res.status(400).json({ error: 'Missing question' }); return; }

    const isPremium = plan === 'premium';

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    // ── Ghi câu trả lời ra AILawJobs để app lấy lại sau ───────────────────
    const jobId = VALID_JOB_ID.test(String(req.body.jobId || ''))
      ? String(req.body.jobId)
      : null;
    let jobCol = null;
    if (jobId) {
      try {
        jobCol = await aiJobsCol();
        await jobCol.updateOne(
          { _id: jobId },
          {
            $set: {
              status: 'running',
              text: '',
              error: null,
              code: null,
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
          { upsert: true },
        );
      } catch (e) {
        // Không lưu được job thì vẫn phải trả lời bình thường.
        console.warn('AILawJobs init:', e?.message);
        jobCol = null;
      }
    }

    let answer = '';
    const saveJob = async fields => {
      if (!jobCol) return;
      try {
        await jobCol.updateOne(
          { _id: jobId },
          { $set: { ...fields, updatedAt: new Date() } },
        );
      } catch (e) {
        console.warn('AILawJobs save:', e?.message);
      }
    };

    // Client ngắt giữa đường (app xuống background) -> ngừng ghi ra socket
    // nhưng KHÔNG dừng việc sinh câu trả lời.
    let clientGone = false;
    res.on('close', () => {
      if (!res.writableEnded) clientGone = true;
    });
    res.on('error', () => { clientGone = true; });

    const sseWrite = line => {
      if (clientGone || res.writableEnded) return;
      try {
        res.write(line);
      } catch (_) {
        clientGone = true;
      }
    };
    const sse = payload => sseWrite(`data: ${JSON.stringify(payload)}\n\n`);
    const sseDone = () => {
      sseWrite('data: [DONE]\n\n');
      if (!res.writableEnded) {
        try { res.end(); } catch (_) {}
      }
    };

    // Model miễn phí (mặc định) cho người dùng bản Free.
    // Lưu ý: slug ':free' có thể bị OpenRouter khai tử bất cứ lúc nào (trả 404
    // kèm gợi ý dùng bản trả phí) -> đã bỏ 'qwen/qwen3-next-80b-a3b-instruct:free'.
    // Tên bắt đầu '@cf/' = Workers AI (miễn phí trong hạn mức ngày), còn lại = OpenRouter.
    const WORKER_FREE_MODEL = '@cf/google/gemma-4-26b-a4b-it';
    const WORKER_PREMIUM_MODEL = '@cf/qwen/qwen3.8-27b';
    const OPENROUTER_FREE_MODELS = [
      'google/gemma-4-31b-it:free',
      'google/gemma-4-26b-a4b-it:free',
      // 'qwen/qwen3.8-27b:free',
    ];
    // Free (đã hết 3 lượt dùng thử): CHỈ OpenRouter :free, không dùng Workers AI, để dành neuron
    // Workers AI cho 3 lượt dùng thử + người trả phí (người dùng chốt 2026-12-01).
    const FREE_MODELS = [...OPENROUTER_FREE_MODELS];

    // Model trả phí trên OpenRouter. gemma-4-26b bản TRẢ PHÍ (không ':free', ~20đ/câu) là chốt
    // chặn: Premium + 3 lượt dùng thử (app gửi plan 'premium') KHÔNG được rơi xuống ':free'
    // (hay hết lượt) chỉ vì qwen quá tải / Worker đã chạm mức neuron.
    const PAID_MODELS = [
    'qwen/qwen3.8-27b',
    'google/gemma-4-26b-a4b-it',
  ];

    // Premium + lượt dùng thử: Worker qwen -> OpenRouter qwen -> OpenRouter gemma (trả phí)
    // -> Worker gemma -> OpenRouter :free, để không bao giờ trả lỗi trắng.
    const PREMIUM_MODELS = [
      WORKER_PREMIUM_MODEL,
      ...PAID_MODELS,
      WORKER_FREE_MODEL,
      ...OPENROUTER_FREE_MODELS,
    ];

    const MODELS = isPremium ? PREMIUM_MODELS : FREE_MODELS;
    console.log(`Plan: ${plan} → dùng ${MODELS.length} model`);

    try {
      // ── BƯỚC 1: Embed câu hỏi ────────────────────────────────────────
      // Ưu tiên Cloudflare Worker `law-embed` (Workers AI @cf/baai/bge-m3, code
      // ở lawRNTool/embed-worker/, cần header x-key). Worker lỗi (timeout 3046,
      // hết hạn mức ngày, sự cố...) thì nhảy sang OpenRouter baai/bge-m3. Cả hai
      // CÙNG model bge-m3 (1024 chiều, cos = 1.0000 so với vector đã lưu) nên
      // vẫn khớp embedding trong ragdb.chunks.
      // ⚠️ Model phải khớp với lawRNTool/functions/lib/convert.js (embedText):
      // câu hỏi và chunk phải cùng một model, khác model là tra cứu sai hết.
      //
      // Luôn đọc body dạng text rồi tự parse: khi dịch vụ lỗi, body có thể là
      // TEXT (Cloudflare "error code: 1033"...) -> gọi thẳng .json() sẽ ném
      // SyntaxError và lỗi kỹ thuật đó lọt nguyên văn ra bubble chat.
      // Câu hỏi nối tiếp ("còn trường hợp kia thì sao?") thường cụt, tự nó
      // không đủ nghĩa để tìm đúng Điều luật -> tìm thêm bằng câu hỏi TRƯỚC
      // ghép với câu mới, rồi gộp 2 kết quả (mỗi chunk lấy điểm cao hơn). Đổi
      // chủ đề thì vector của riêng câu mới vẫn thắng nên không bị kéo lệch.
      const prevQuestion = [...(Array.isArray(history) ? history : [])]
        .reverse()
        .find(m => m?.role === 'user' && typeof m.content === 'string' && m.content.trim())
        ?.content.trim();
      const embedInputs = prevQuestion
        ? [question, `${prevQuestion.slice(0, 1000)}\n${question}`]
        : [question];

      const embedVia = async (label, url, init, pick) => {
        const res = await fetch(url, init);
        const body = await res.text();
        if (!res.ok) {
          throw new Error(`${label} HTTP ${res.status}: ${body.slice(0, 200)}`);
        }
        const vs = pick(JSON.parse(body));
        if (
          !Array.isArray(vs) ||
          vs.length !== embedInputs.length ||
          !vs.every(v => Array.isArray(v) && v.length)
        ) {
          throw new Error(`${label} trả vector rỗng: ${body.slice(0, 200)}`);
        }
        return vs;
      };

      let queryVectors = null;
      let embedQuota = false;
      try {
        queryVectors = await embedVia(
          'Worker',
          EMBED_WORKER_URL,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-key': embedWorkerKey.key,
            },
            body: JSON.stringify({ model: 'bge-m3', input: embedInputs }),
            signal: AbortSignal.timeout(10000),
          },
          d => d?.embeddings,
        );
      } catch (e) {
        // Worker hết hạn mức embed trong ngày -> dừng luôn, KHÔNG chuyển OpenRouter.
        embedQuota = /embed_quota/.test(e?.message || '');
        if (embedQuota) console.error('Embed Worker hết hạn mức ngày, dừng:', e?.message);
        else console.error('Embed Worker lỗi, chuyển sang OpenRouter:', e?.message);
        if (!embedQuota) try {
          queryVectors = await embedVia(
            'OpenRouter',
            'https://openrouter.ai/api/v1/embeddings',
            {
              method: 'POST',
              headers: {
                Authorization: `${openrouterAPIKey.openrouter_api_key}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ model: 'baai/bge-m3', input: embedInputs }),
              signal: AbortSignal.timeout(20000),
            },
            // OpenRouter trả data[] kèm index -> xếp lại cho chắc đúng thứ tự.
            d =>
              Array.isArray(d?.data)
                ? [...d.data]
                    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
                    .map(x => x?.embedding)
                : null,
          );
        } catch (e2) {
          console.error('Embed OpenRouter cũng lỗi:', e2?.message);
          queryVectors = null;
        }
      }
      if (!Array.isArray(queryVectors) || !queryVectors.length) {
        // Không embed được thì không thể tra cứu -> báo bằng lời người dùng hiểu
        // được, kèm code để app tự chọn câu chữ phù hợp.
        const payload = {
          error: embedQuota
            ? 'Hệ thống tra cứu đã hết lượt trong hôm nay, vui lòng thử lại sau 7 giờ sáng mai.'
            : 'Hệ thống tra cứu tạm thời gián đoạn, vui lòng thử lại sau ít phút.',
          code: 'SERVICE_UNAVAILABLE',
          upgrade: false,
        };
        await saveJob({
          status: 'error',
          error: payload.error,
          code: payload.code,
        });
        sse(payload);
        sseDone();
        return;
      }

      // ── BƯỚC 2: Vector search + re-rank ───────────────────────────────
      // Lấy DƯ ứng viên (40) rồi re-rank theo THỨ TỰ ƯU TIÊN CỨNG:
      //   1) Đúng nội dung (semantic similarity) — quyết định trước.
      //   2) Chỉ khi mức đúng xem như tương đương (chênh <= SEMANTIC_TIE)
      //      mới xét tới ngày hiệu lực để lấy văn bản MỚI NHẤT.
      // Nhờ vậy recency không bao giờ đẩy một chunk kém liên quan lên trên
      // một chunk đúng hơn (khác với cách cộng điểm có trọng số trước đây).
      const CANDIDATES = 40;    // số chunk lấy về để re-rank
      const TOP_CONTEXT = 6;    // số chunk cuối cùng đưa vào context
      const SEMANTIC_TIE = 0.02; // chênh lệch cosine coi như "đúng ngang nhau"

      const ragCol = ragClient.db(RAG_DB).collection(RAG_CHUNKS);
      const searchBy = queryVector => ragCol.aggregate([
        {
          $vectorSearch: {
            index: RAG_VECTOR_INDEX,
            path: 'embedding',
            queryVector,
            numCandidates: Math.max(CANDIDATES * 10, 200), // rộng hơn limit để tăng recall
            limit: CANDIDATES,
          },
        },
        {
          $project: {
            _id: 1, article: 1, fullText: 1, lawId: 1,
            lawDescription: 1, lawDayActive: 1, lawdateSign: 1,
            score: { $meta: 'vectorSearchScore' }, // cosine similarity, càng cao càng giống
          },
        },
      ]).toArray();

      // Gộp kết quả các vector (câu mới / câu trước + câu mới): cùng chunk thì
      // giữ điểm cao hơn. Điểm đều là cosine nên so trực tiếp được.
      const merged = new Map();
      for (const list of await Promise.all(queryVectors.map(searchBy))) {
        for (const d of list) {
          const key = String(d._id);
          const old = merged.get(key);
          if (!old || (d.score ?? 0) > (old.score ?? 0)) merged.set(key, d);
        }
      }
      const docs = [...merged.values()];

      if (!docs.length) {
        answer = 'Không tìm thấy dữ liệu.';
        await saveJob({ status: 'done', text: answer });
        sse({ text: answer });
        sseDone();
        return;
      }

      // Parse ngày linh hoạt: Firestore Timestamp | ISO string | Date | epoch.
      const toTime = v => {
        if (!v) return NaN;
        if (typeof v === 'object') {
          if (typeof v.toDate === 'function') return v.toDate().getTime();
          if (typeof v._seconds === 'number') return v._seconds * 1000;
          if (typeof v.seconds === 'number') return v.seconds * 1000;
        }
        const t = new Date(v).getTime();
        return Number.isNaN(t) ? NaN : t;
      };
      const NOW = Date.now();

      // Gom ứng viên + tính điểm thành phần.
      let cands = docs.map(d => {
        const activeT = toTime(d.lawDayActive);
        const signT = toTime(d.lawdateSign);
        const recencyT = !Number.isNaN(activeT) ? activeT : signT; // ưu tiên hiệu lực
        return {
          data: d,
          semantic: d.score ?? 0, // vectorSearchScore (cosine) — càng cao càng giống
          recencyT,
          activeT,
          notYetEffective: !Number.isNaN(activeT) && activeT > NOW,
        };
      });

      // Văn bản CHƯA có hiệu lực KHÔNG bị loại nữa: có câu hỏi chỉ văn bản
      // sắp có hiệu lực mới trả lời được (vd NĐ 417/2026 về hệ thống hải quan
      // thương mại điện tử, hiệu lực 01/03/2027). Chúng chỉ bị xếp SAU văn bản
      // đang có hiệu lực khi đúng ngang nhau, và được ghi nhãn trong CONTEXT để
      // LLM nói rõ ngày bắt đầu có hiệu lực.

      // Chia "bậc đúng": mỗi bậc rộng SEMANTIC_TIE tính từ chunk giống nhất.
      // Cùng bậc = đúng ngang nhau -> lúc đó mới so ngày hiệu lực.
      const topSemantic = Math.max(...cands.map(c => c.semantic));
      for (const c of cands) {
        c.tier = Math.floor((topSemantic - c.semantic) / SEMANTIC_TIE);
      }

      // So sánh: (1) bậc đúng, (2) đang có hiệu lực trước chưa có hiệu lực,
      // (3) ngày hiệu lực mới nhất, (4) semantic thô.
      const byRelevanceThenRecency = (a, b) => {
        if (a.tier !== b.tier) return a.tier - b.tier;
        if (a.notYetEffective !== b.notYetEffective) return a.notYetEffective ? 1 : -1;
        const ta = Number.isNaN(a.recencyT) ? 0 : a.recencyT;
        const tb = Number.isNaN(b.recencyT) ? 0 : b.recencyT;
        if (tb !== ta) return tb - ta;
        return b.semantic - a.semantic;
      };

      // Khử trùng theo lawId + article: giữ chunk tốt nhất mỗi (luật, điều)
      // -> tránh nhiều bản/phiên bản của cùng một điều luật lấn át context.
      const bestByKey = new Map();
      for (const c of cands) {
        const key = `${c.data.lawId || ''}|${c.data.article || ''}`;
        const prev = bestByKey.get(key);
        if (!prev || byRelevanceThenRecency(c, prev) < 0) bestByKey.set(key, c);
      }

      // Xếp hạng cuối: đúng nhất lên đầu (recency chỉ phá thế trong cùng bậc).
      // Giữ nguyên thứ tự này khi đưa vào context để LLM đọc chunk đúng nhất
      // trước; ngày hiệu lực vẫn ghi kèm từng chunk để LLM tự so sánh.
      const picked = [...bestByKey.values()]
        .sort(byRelevanceThenRecency)
        .slice(0, TOP_CONTEXT);

      // Văn bản có trong CONTEXT -> app dùng để biến số văn bản trong câu trả
      // lời thành link mở Detail5 (lawId = _id của văn bản trong LawMachine).
      // Kèm tiêu đề các Điều trong context ("Điều 5. ...") -> app biến "Điều 5"
      // trong câu trả lời thành link mở thẳng tới Điều đó.
      const sources = [];
      for (const c of picked) {
        const id = c.data.lawId;
        if (!id) continue;
        let src = sources.find(s => s.id === id);
        if (!src) {
          src = { id, articles: [] };
          sources.push(src);
        }
        const art = c.data.article;
        if (art && !src.articles.includes(art)) src.articles.push(art);
      }

      const fmt = t => (Number.isNaN(t) ? '(không rõ)' : new Date(t).toLocaleDateString('vi-VN'));
      const context = picked
        .map(
          (c, i) =>
            // Không bọc [ ] quanh đoạn: model hay chép nguyên dấu ngoặc ra câu trả lời.
            `ĐOẠN ${i + 1}\nSố văn bản: ${c.data.lawId}\nVăn bản ký ngày ${fmt(toTime(c.data.lawdateSign))}, có hiệu lực ngày ${fmt(c.activeT)}${c.notYetEffective ? `\nCHƯA CÓ HIỆU LỰC: văn bản này bắt đầu có hiệu lực từ ngày ${fmt(c.activeT)}.` : ''}\n${c.data.fullText}`,
        )
        .join('\n\n');

      // ── BƯỚC 3: Gọi LLM với fallback ─────────────────────────────────
      const systemMsg = {
        role: 'system',
        content: `Bạn là AI tư vấn pháp luật Việt Nam.
Nhiệm vụ:
- Chỉ dùng thông tin trong CONTEXT bên dưới.
- CONTEXT được sắp xếp theo mức LIÊN QUAN tới câu hỏi (đúng nhất ở trên).
  Hãy ưu tiên dùng những đoạn ĐÚNG nội dung câu hỏi trước.
- Chỉ khi nhiều văn bản cùng điều chỉnh một vấn đề hoặc mâu thuẫn nhau thì mới
  xét ngày: ưu tiên văn bản có ngày hiệu lực GẦN NHẤT (mới nhất) và bỏ qua quy
  định đã bị thay thế.
- Trả lời NGẮN GỌN, dễ hiểu.
- Hãy diễn giải lại bằng ngôn ngữ tự nhiên.
- Không được bịa số điều, khoản hoặc tên văn bản. Chỉ sử dụng thông tin có trong CONTEXT.
- Thuật ngữ mà người dùng hỏi phảu nguyên vẹn, không được thay đổi chữ nào.
- Đoạn nào ghi "CHƯA CÓ HIỆU LỰC" là văn bản chưa có hiệu lực tại thời điểm hỏi.
  Nếu trả lời bằng văn bản đó thì BẮT BUỘC nói rõ văn bản chưa có hiệu lực và
  ngày bắt đầu có hiệu lực (vd: "Nghị định này có hiệu lực từ ngày 01/03/2027").
  Nếu có văn bản đang có hiệu lực điều chỉnh cùng vấn đề thì trình bày văn bản
  đang có hiệu lực trước, rồi mới nêu quy định sắp có hiệu lực.

Khi câu trả lời có căn cứ pháp luật, trình bày theo thứ tự:
1. Dòng căn cứ: tên văn bản, số văn bản, ngày ký, ngày có hiệu lực.
2. Xuống dòng, ghi số Điều và tên Điều.
3. Mỗi khoản, mỗi điểm trích dẫn nằm trên MỘT DÒNG RIÊNG, giữ nguyên số khoản (1. 2. 3.) và chữ điểm (a) b) c)) như trong văn bản.
4. Để một dòng trống, rồi giải thích bằng lời văn tự nhiên.
Nếu dùng nhiều văn bản thì lặp lại mục 1 đến 3 cho từng văn bản, cách nhau một dòng trống.

Ví dụ đúng định dạng:
Căn cứ Bộ luật Lao động số 45/2019/QH14 ngày 20/11/2019, có hiệu lực từ ngày 01/01/2021.
Điều 25. Thời gian thử việc
Thời gian thử việc do hai bên thỏa thuận căn cứ vào tính chất và mức độ phức tạp của công việc nhưng chỉ được thử việc một lần đối với một công việc và bảo đảm điều kiện sau đây:
1. Không quá 180 ngày đối với công việc của người quản lý doanh nghiệp;
2. Không quá 60 ngày đối với công việc có chức danh nghề nghiệp cần trình độ chuyên môn, kỹ thuật từ cao đẳng trở lên;

Như vậy, thời gian thử việc dài nhất là 180 ngày và chỉ áp dụng cho người quản lý doanh nghiệp.

Định dạng đầu ra:
- Chỉ xuất văn bản thuần, xuống dòng bằng ký tự xuống dòng bình thường.
- KHÔNG dùng ký tự Markdown hay trang trí: * ** # _ > \` ~ | và gạch đầu dòng "-".
- KHÔNG thêm ngoặc vuông [ ], ngoặc nhọn { }, dấu ngoặc kép bao quanh đoạn trích, hay dấu "..." nếu văn bản gốc không có.
- Chỉ giữ dấu câu có trong văn bản được trích dẫn và dấu câu thông thường của tiếng Việt.

Nếu không đủ thông tin thì trả lời:
Không tìm thấy thông tin phù hợp.

CONTEXT:
${context}`,
      };

      const userMsg = {
        role: 'user',
        // CONTEXT đã nằm trong systemMsg -> không lặp lại ở đây (gấp đôi token).
        content: `Câu hỏi:\n${question}\nHãy trả lời ngắn gọn và diễn giải lại.`,
      };

      let llmRes = null;
      let usedModel = null;

      // MỌI lỗi từ model đều chỉ ghi log rồi thử model kế tiếp — không ném ra
      // ngoài. Lý do: OpenRouter trả nhiều mã khác nhau cho cùng một tình huống
      // "model này không dùng được nữa": 429 rate limit, 400, 404 khi slug
      // :free bị chuyển thành trả phí, 402 hết credit, 5xx quá tải... Người
      // dùng không cần biết chi tiết kỹ thuật; hết model thì báo nâng cấp.
      for (const model of MODELS) {
        console.log(`Thử model: ${model}`);
        const onWorker = model.startsWith('@cf/');
        let r;
        try {
          r = await fetch(onWorker ? WORKER_CHAT_URL : 'https://openrouter.ai/api/v1/chat/completions', {
            method: 'POST',
            headers: onWorker
              ? { 'x-key': embedWorkerKey.key, 'Content-Type': 'application/json' }
              : {
                  Authorization: `${openrouterAPIKey.openrouter_api_key}`,
                  'Content-Type': 'application/json',
                },
            body: JSON.stringify({
              model,
              // System đứng đầu để model bám quy tắc định dạng; lượt trước
              // nằm giữa làm bối cảnh cho câu hỏi nối tiếp.
              messages: [systemMsg, ...history, userMsg],
              temperature: 0.2,
              // 500 token chỉ ~1.500 ký tự tiếng Việt -> câu dài bị cắt ngang.
              max_tokens: 4096,
              // Model reasoning (qwen3.8...) nghĩ trước khi viết: câu khó thì
              // phần nghĩ ăn hết max_tokens (finish_reason 'length') -> 0 chữ
              // trả lời -> báo "bận". Tắt hẳn để chữ ra ngay.
              reasoning: { enabled: false },
              stream: true,
            }),
          });
        } catch (e) {
          console.warn(`Model ${model} không gọi được, thử tiếp:`, e?.message);
          continue;
        }

        if (!r.ok || !r.body) {
          const errText = await r.text().catch(() => '');
          console.warn(`Model ${model} lỗi ${r.status}, thử tiếp:`, errText);
          continue;
        }

        llmRes = r;
        usedModel = model;
        break;
      }

      if (!llmRes) {
        // Hết lượt model: người dùng Free được mời nâng cấp (model trả phí có
        // hạn mức riêng); người dùng Premium thì đúng là đang quá tải thật.
        const payload = isPremium
          ? {
              error: 'Các model AI đang quá tải, vui lòng thử lại sau ít phút.',
              code: 'RATE_LIMIT',
              upgrade: false,
            }
          : {
              error:
                'Bạn đã dùng hết lượt của model miễn phí. Vui lòng nâng cấp bản có phí để tiếp tục sử dụng AI.',
              code: 'RATE_LIMIT',
              upgrade: true,
            };
        await saveJob({
          status: 'error',
          error: payload.error,
          code: payload.code,
        });
        sse(payload);
        sseDone();
        return;
      }

      console.log(`Dùng model: ${usedModel}`);

      // Gửi danh sách văn bản trước khi stream chữ (app cũ bỏ qua vì không có text).
      sse({ sources });
      saveJob({ sources }); // fire-and-forget

      // ── BƯỚC 4: Stream response về client ────────────────────────────
      // Model có thể nhận request (HTTP 200) nhưng không sinh ra chữ nào:
      // slug :free hết lượt, model tạm ngừng, hoặc trả lỗi NGAY TRONG stream.
      // Khi đó phải báo cho người dùng, không được kết thúc im lặng khiến
      // khung chat chỉ hiện "..." rồi tắt.
      const finishStream = async () => {
        if (answer.trim()) {
          await saveJob({ status: 'done', text: answer });
          sseDone();
          return;
        }
        const msg = isPremium
          ? 'Máy chủ AI đang bận, vui lòng thử lại sau ít phút.'
          : 'Máy chủ AI đang bận. Vui lòng nâng cấp để sử dụng đầy đủ tính năng.';
        console.warn(`Model ${usedModel} không sinh ra chữ nào -> báo bận`);
        await saveJob({ status: 'error', error: msg, code: 'MODEL_BUSY' });
        sse({ error: msg, code: 'MODEL_BUSY', upgrade: !isPremium });
        sseDone();
      };

      const reader = llmRes.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      // Lưu tiến độ định kỳ (không phải mỗi token) để user quay lại giữa lúc
      // đang sinh vẫn thấy được phần đã có, mà không nện Mongo mỗi chunk.
      let lastProgressSave = 0;
      const PROGRESS_SAVE_MS = 2000;

      // Lỗi giữa stream -> thoát cả hai vòng lặp rồi để finishStream báo ra.
      let streamFailed = false;

      while (!streamFailed) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          // trim: mot so nha cung cap gui CRLF nen chuoi [DONE] kem CR se khong khop.
          const data = line.slice(6).trim();
          if (!data) continue;
          if (data === '[DONE]') {
            await finishStream();
            return;
          }
          try {
            const json = JSON.parse(data);
            // OpenRouter trả lỗi ngay trong stream với HTTP 200 (model :free
            // hết lượt / bị gỡ). Trước đây chunk này bị bỏ qua -> im lặng.
            if (json.error) {
              console.warn(
                `Model ${usedModel} lỗi trong stream:`,
                JSON.stringify(json.error),
              );
              streamFailed = true;
              break;
            }
            // Mỗi model để chữ ở một chỗ khác nhau: model chat thường dùng
            // delta.content, một số model trả nguyên message.content hoặc text.
            const choice = json.choices?.[0];
            const text =
              choice?.delta?.content ?? choice?.message?.content ?? choice?.text;
            if (text) {
              answer += text;
              sse({ text });
              const now = Date.now();
              if (now - lastProgressSave > PROGRESS_SAVE_MS) {
                lastProgressSave = now;
                saveJob({ text: answer }); // fire-and-forget, không chặn stream
              }
            }
          } catch (_) {}
        }
      }

      await finishStream();

    } catch (err) {
      console.error('askLawAI error:', err);
      // KHÔNG gửi err.message ra client: đó là chữ của JS (SyntaxError,
      // TypeError...) và người dùng cuối không hiểu gì. Chi tiết đã có trong log.
      const errorText =
        'Hệ thống tra cứu tạm thời gián đoạn, vui lòng thử lại sau ít phút.';
      // Đã sinh được một phần trước khi lỗi -> vẫn coi là done để app lấy về
      // phần đó, thay vì mất trắng.
      await saveJob(
        answer
          ? { status: 'done', text: answer }
          : { status: 'error', error: errorText, code: 'SERVICE_UNAVAILABLE' },
      );
      sse({ error: errorText, code: 'SERVICE_UNAVAILABLE' });
      sseDone();
    }
  }
);

// ─── getLawAIAnswer ──────────────────────────────────────────────────────────
// App gọi khi quay lại foreground mà kết nối stream đã bị HĐH ngắt: lấy câu trả
// lời mà askLawAI vẫn sinh tiếp ở server.
// Body: { jobId }
// Trả: { status: 'running'|'done'|'error'|'unknown', text, error, code }
//   running -> app hiện 3 dấu chấm và hỏi lại sau ~1.5s
//   done    -> text là câu trả lời đầy đủ
//   unknown -> server không có job (đã hết hạn / chưa kịp tạo) -> app tự gửi lại
export const getLawAIAnswer = onRequest(async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
  if (req.method !== 'POST') {
    res.status(405).json({ status: 'unknown' });
    return;
  }

  const jobId = String(req.body?.jobId || '');
  if (!VALID_JOB_ID.test(jobId)) {
    res.status(400).json({ status: 'unknown' });
    return;
  }

  try {
    const col = await aiJobsCol();
    const doc = await col.findOne({ _id: jobId });
    if (!doc) {
      res.json({ status: 'unknown', text: '', error: null, code: null });
      return;
    }
    res.json({
      status: doc.status || 'running',
      text: doc.text || '',
      error: doc.error || null,
      code: doc.code || null,
      sources: doc.sources || [],
    });
  } catch (e) {
    console.error('getLawAIAnswer error:', e);
    // Lỗi đọc DB: báo 'running' để app thử lại chứ không vội kết luận mất job.
    res.status(500).json({ status: 'running', text: '', error: null, code: null });
  }
});

// ─── appConfig (ĐỌC) ─────────────────────────────────────────────────────────
// Nguồn cấu hình cập nhật cho app. Doc Mongo LawMachine.AppConfig, _id = 'update':
//   {
//     _id: 'update',
//     forceUpdate: false,                // ADMIN: true -> app cũ hơn bản khuyến nghị bị CHẶN
//     shouldUpdate: true,                // ADMIN: true -> nhắc mềm (vẫn dùng/tắt được)
//     recommendedVersionAndroid: '2.94', // ADMIN: bản Android khuyến nghị
//     recommendedVersioniOS: '2.960',    // ADMIN: bản iOS khuyến nghị
//     message: ''                        // ADMIN (tuỳ chọn): nội dung khung nhắc; trống = câu mặc định
//   }
// Mọi field do admin sửa (lawRNTool ▸ AppConfig); app chỉ ĐỌC, không ghi lên nữa.
// App chỉ nhắc/chặn khi version của nó < recommendedVersion* của nền tảng đó;
// để trống = không nhắc. Thiếu doc -> trả mặc định "không làm gì".
//
// Doc _id = 'aiQuota' (lượt AI Premium miễn phí, trả ra ở field aiQuota):
//   { _id: 'aiQuota', mode: 'daily' | 'install', total: 3 }
//   daily = mỗi ngày `total` lượt; install = chỉ `total` lượt đầu sau khi cài; total 0 = tắt.
// Thiếu doc/sai kiểu -> null: app giữ cấu hình đã lưu (mặc định 3 lượt/ngày).
function toAiQuota(d) {
  const total = Math.floor(Number(d?.total));
  if (!d || !Number.isFinite(total) || total < 0) return null;
  return { mode: d.mode === 'install' ? 'install' : 'daily', total };
}

export const appConfig = onRequest(async (req, res) => {
  try {
    const col = client.db('LawMachine').collection('AppConfig');
    const [doc, quotaDoc] = await Promise.all([
      col.findOne({ _id: 'update' }),
      col.findOne({ _id: 'aiQuota' }),
    ]);
    const androidVer = String(doc?.recommendedVersionAndroid ?? '').trim();
    const iosVer = String(doc?.recommendedVersioniOS ?? '').trim();
    res.json({
      forceUpdate: doc?.forceUpdate === true,
      shouldUpdate: doc?.shouldUpdate === true,
      recommendedVersionAndroid: androidVer,
      recommendedVersioniOS: iosVer,
      // Tương thích app bản cũ (đọc latestVersion* khi Store trả rỗng).
      latestVersionAndroid: androidVer,
      latestVersioniOS: iosVer,
      message: doc?.message ?? '',
      aiQuota: toAiQuota(quotaDoc),
    });
  } catch (e) {
    console.error('appConfig error:', e);
    // Lỗi backend không được phép chặn app -> trả mặc định an toàn.
    res.json({
      forceUpdate: false,
      shouldUpdate: false,
      recommendedVersionAndroid: '',
      recommendedVersioniOS: '',
      latestVersionAndroid: '',
      latestVersioniOS: '',
      message: '',
      aiQuota: null,
    });
  }
});