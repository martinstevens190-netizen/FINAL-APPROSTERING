import { getStore } from '@netlify/blobs';

const STORE_NAME = 'earthroster-sync';
const STATE_KEY = 'shared-app-state-v1';
const ALLOWED_KEYS = new Set([
  'company','users','clients','shifts','clockRecords','clockApprovals','manualRequests','documents','alerts','alertReadByUser','threads','sharedUpdatedAt'
]);

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }
  });
}

function sanitizeState(input) {
  const source = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const key of ALLOWED_KEYS) {
    if (key in source) out[key] = source[key];
  }
  out.sharedUpdatedAt = out.sharedUpdatedAt || new Date().toISOString();
  return out;
}

export default async (request) => {
  const store = getStore(STORE_NAME);

  if (request.method === 'GET') {
    const state = await store.getJSON(STATE_KEY);
    return json({ ok: true, state: state || null });
  }

  if (request.method === 'POST') {
    let body = {};
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: 'Invalid JSON body.' }, 400);
    }

    const state = sanitizeState(body.state);
    await store.setJSON(STATE_KEY, state);
    return json({ ok: true, state });
  }

  return json({ ok: false, error: 'Method not allowed.' }, 405);
};
