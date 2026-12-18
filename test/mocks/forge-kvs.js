/** In-memory stand-in for @forge/kvs (get/set/delete and key-prefix queries). */
export const store = new Map();
export const WhereConditions = { beginsWith: (value) => ({ condition: 'BEGINS_WITH', value }) };

const query = () => {
  const q = { prefix: '', max: 100, from: 0 };
  const api = {
    where(_p, c) { q.prefix = c.value; return api; },
    limit(n) { q.max = n; return api; },
    cursor(c) { q.from = Number(c); return api; },
    async getMany() {
      const all = [...store.keys()].filter((k) => k.startsWith(q.prefix)).sort();
      const page = all.slice(q.from, q.from + q.max);
      const next = q.from + q.max < all.length ? String(q.from + q.max) : undefined;
      return { results: page.map((key) => ({ key, value: structuredClone(store.get(key)) })), nextCursor: next };
    },
  };
  return api;
};

export const kvs = {
  async get(k) { return store.has(k) ? structuredClone(store.get(k)) : undefined; },
  async set(k, v) { store.set(k, structuredClone(v)); },
  async delete(k) { store.delete(k); },
  query,
};
export default kvs;
