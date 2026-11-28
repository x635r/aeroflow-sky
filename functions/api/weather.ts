/**
 * Cloudflare Pages Function：机场天气代理（METAR / TAF）
 * ---------------------------------------------------------------------------
 * 上游 aviationweather.gov（NOAA/NWS）不返回 Access-Control-Allow-Origin，
 * 浏览器直连会被 CORS 拦；同时它要求把 User-Agent 标识清楚，
 * 这两件事都只能放在边缘做。
 *
 * 路由：GET /api/weather?kind=metar|taf&ids=KJFK[,KLAX]
 *
 * 缓存：
 *   METAR 每小时 50 分左右发布 → 10 分钟足够新，且能挡住突发流量
 *   TAF   每 6 小时发布        → 1 小时
 *
 * 上游偶发 5xx 时不要缓存，否则一次抽风会让整个缓存周期都是坏的。
 */

const CACHE_METAR = 600; // 秒
const CACHE_TAF = 3600;
const UPSTREAM_TIMEOUT_MS = 8000;

type Env = Record<string, never>;

function json(data: unknown, status: number, maxAge: number): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': `public, max-age=${maxAge}`,
      'access-control-allow-origin': '*',
    },
  });
}

/**
 * ICAO 码校验：4 位字母数字，**只允许 1 个**，防注入也防滥用。
 *
 * 限制为单机场是刻意的：上游 aviationweather.gov 是公共服务，
 * 本站只需要「用户点开某座机场时查它的天气」这一个场景。
 * 放开批量会诱使前端做预取/轮询，那不是这类公共数据源该承受的用法。
 */
function sanitizeIds(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^[A-Z0-9]{4}$/.test(s))
    .slice(0, 1);
}

export const onRequestGet = async (context: {
  request: Request;
  env: Env;
}): Promise<Response> => {
  const url = new URL(context.request.url);
  const kind = url.searchParams.get('kind') === 'taf' ? 'taf' : 'metar';
  const rawIds = url.searchParams.get('ids');
  const ids = sanitizeIds(rawIds);

  if (!ids.length) {
    return json({ error: '缺少或非法的 ids 参数（需要单个 4 位 ICAO 码）' }, 400, 0);
  }

  // 明确拒绝批量请求，而不是静默只取第一个 —— 让调用方知道这条接口
  // 的边界是「一次一个机场」，不要指望用它做批量预取。
  const requested = (rawIds ?? '').split(',').filter((x) => x.trim()).length;
  if (requested > 1) {
    return json(
      { error: '本接口一次只接受一个 ICAO 码（批量查询请勿使用）' },
      400,
      0,
    );
  }

  const maxAge = kind === 'taf' ? CACHE_TAF : CACHE_METAR;

  // 缓存键必须是真正的 Request 对象（字符串 key 会静默 miss）。
  //
  // ⚠ 实测结论：这套 caches API 在**本地 wrangler** 下有效
  //   （连打 6 次 TAF：首次 5.17s，之后 0.010–0.014s），
  //   但在 Cloudflare Pages 线上环境**不生效**——同一个 LAX colo
  //   连打 6 次仍是 ~1.0s，与直连上游 1.0s 无差别。
  //   也试过 fetch 的 cf.cacheTtl / cacheEverything，同样无效
  //   （Function 包装后的 Response 不进入 CDN 缓存）。
  //
  // 所以边缘缓存只是"尽力而为"：命中就快，没命中也不会错。
  // 真正兜住调用量的是客户端那层 10 分钟去重缓存（见 weather.ts），
  // 以及「一次只查一个机场」的接口约束。
  const cacheKey = new Request(
    `https://aeroflow.internal/weather/${kind}/${ids[0]}`,
    { method: 'GET' },
  );

  const store = await caches.open('aeroflow-weather-v1');
  const hit = await store.match(cacheKey);
  if (hit) {
    const age = Date.now() - Number(hit.headers.get('x-fetched-at') ?? 0);
    if (age < maxAge * 1000) return hit;
  }

  // hours 参数只对 METAR 有效；TAF 带上它会返回 HTTP 400（实测）。
  const upstream =
    `https://aviationweather.gov/api/data/${kind}` +
    `?ids=${ids.join(',')}&format=json` +
    (kind === 'metar' ? '&hours=2' : '');

  let res: Response;
  try {
    res = await fetch(upstream, {
      headers: {
        accept: 'application/json',
        // NOAA 要求带可识别的 UA，否则可能被拒
        'user-agent': 'aeroflow-sky/1.0 (educational visualization)',
      },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (e) {
    const msg = (e as Error)?.name === 'TimeoutError' ? '上游超时' : String((e as Error)?.message ?? e);
    return json({ error: `上游不可用：${msg}` }, 503, 0);
  }

  if (!res.ok) {
    return json({ error: `上游 HTTP ${res.status}` }, 502, 0);
  }

  const body = await res.text();
  // 只缓存成功且非空的响应
  if (body.trim() === '[]') {
    return json([], 200, 60);
  }

  const out = new Response(body, {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': `public, max-age=${maxAge}`,
      'access-control-allow-origin': '*',
      'x-fetched-at': String(Date.now()),
    },
  });

  // clone 后写入缓存，原响应保持可读
  await store.put(cacheKey, out.clone()).catch(() => {});
  return out;
};

export const onRequestOptions = async (): Promise<Response> =>
  new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'content-type',
    },
  });
