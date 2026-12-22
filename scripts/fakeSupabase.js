/*
 * In-memory stand-in for the Supabase calls of src/services/store/supabase.js
 * (same rules as supabase/migrations). `state.fault` can break the network:
 * it receives the call and may throw or return a Response.
 */
module.exports = () => {
  const rows = new Map();
  const objects = new Map();
  const state = { change: 0, calls: [], fault: null };
  const answer = (url, method, body) => {
    const object = url.split('/storage/v1/object/')[1];
    if (object?.startsWith('list/')) {
      const { prefix } = JSON.parse(body);
      return Response.json([...objects.keys()].map((key) => key.split('/').slice(1)).filter(([guild]) => guild === prefix).map(([, name]) => ({ name })));
    }
    if (object) {
      if (method === 'GET') return objects.has(object) ? new Response(objects.get(object)) : new Response('', { status: 404 });
      if (method === 'DELETE') (body ? JSON.parse(body).prefixes.map((name) => `${object}/${name}`) : [object]).forEach((key) => objects.delete(key));
      else objects.set(object, body);
      return new Response('{}');
    }
    const { g, k, v, expected, since } = JSON.parse(body);
    if (url.endsWith('zl_bot_read')) {
      return Response.json({ cursor: state.change, documents: [...rows.values()].filter((row) => row.change > since).map(({ change, ...row }) => row) });
    }
    if (!url.endsWith('zl_bot_write')) return new Response(null, { status: 204 });
    const id = `${g}/${k}`;
    const version = rows.get(id)?.revision ?? 0;
    if (version !== expected) return new Response('', { status: 409 });
    state.change += 1;
    rows.set(id, { guild_id: g, domain: k, payload: v, revision: version + 1, change: state.change });
    return Response.json(version + 1);
  };
  const transport = async (url, { method, body }) => {
    const call = { url, name: url.split('/').at(-1), method, body };
    state.calls.push(call);
    const broken = state.fault && await state.fault(call, () => answer(url, method, body));
    return broken || answer(url, method, body);
  };
  return { rows, objects, state, transport };
};
