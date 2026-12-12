import type { Context } from 'hono';

/** Strict ?offset=&limit= (and ?status= when allowed) for owner list routes; undefined when malformed. */
export function pageQuery(c: Context, withStatus: boolean) {
  const params = new URL(c.req.url).searchParams;
  const keys = [...params.keys()];
  if (new Set(keys).size !== keys.length || keys.some(k => !['limit', 'offset', ...(withStatus ? ['status'] : [])].includes(k))) return undefined;
  const offset = params.get('offset') ?? '0', limit = params.get('limit') ?? '20';
  if (!/^\d{1,8}$/.test(offset) || ! /^(?:[1-9]|1[0-9]|20)$/.test(limit)) return undefined;
  return { offset: Number(offset), limit: Number(limit) };
}
