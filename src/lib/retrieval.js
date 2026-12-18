/**
 * Retrieval engine for nonconformance history: BM25F (field-weighted BM25) with bigrams.
 *
 * Why BM25F and not keyword overlap: rare, specific terms ("luer", "delamination",
 * "chiller") must count far more than common ones ("housing", "inspection"), and a match
 * in the summary is stronger evidence than one deep in a description. BM25F does both,
 * needs no training data, no vocabulary and no external service, and every score can be
 * explained by the terms that produced it.
 *
 * Robertson & Zaragoza, "The Probabilistic Relevance Framework: BM25 and Beyond" (2009).
 */

// Function words in English and Russian. Domain words are never listed here: their weight
// comes from the corpus (IDF), so a word that is everywhere in one plant's tickets fades
// automatically while staying meaningful in another plant's.
const STOP = new Set(
  (
    'a an and are as at be been but by for from had has have he her his i if in into is it its of on or our she so than that the their them then there ' +
    'these they this those to was we were what when where which while who will with would you your about after again all also any because before ' +
    'being both can could did do does during each few further here how just more most no nor not now off once only other out over own same should ' +
    'some such too under until up very ' +
    'и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь когда ' +
    'даже ну вдруг ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы ' +
    'тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого какой совсем ним здесь этом один почти мой ' +
    'тем чтобы нее сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая ' +
    'много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между'
  ).split(/\s+/)
);

/** Light, language-agnostic stemming: strips common English and Russian inflections. */
export function stem(word) {
  let w = word;
  if (/^[a-z0-9]+$/.test(w)) {
    if (w.length > 5 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
    if (w.length > 4 && /(ss|x|ch|sh)es$/.test(w)) w = w.slice(0, -2);
    else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) w = w.slice(0, -1);
    if (w.length > 6 && w.endsWith('ing')) w = w.slice(0, -3);
    else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
    return w;
  }
  // Cyrillic: drop the longest matching ending, keep at least 4 letters of stem.
  const m = w.match(/(иями|ями|ами|ого|его|ому|ему|ыми|ими|иях|ах|ях|ов|ев|ей|ой|ий|ый|ая|яя|ое|ее|ые|ие|ую|юю|ом|ем|ам|ям|ии|ия|ью|а|я|ы|и|о|е|у|ю|ь)$/);
  if (m && w.length - m[0].length >= 4) w = w.slice(0, -m[0].length);
  return w;
}

/** Tokens: unicode words, lowercased, stopwords and pure numbers removed, stemmed. */
export function tokenize(text) {
  const out = [];
  const words = String(text || '').toLowerCase().match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu) || [];
  for (const raw of words) {
    for (const part of raw.split('-')) {
      if (part.length < 3 || STOP.has(part) || /^\d+$/.test(part)) continue;
      out.push(stem(part));
    }
  }
  return out;
}

/** Unigrams plus adjacent bigrams ("luer thread", "mold temperature"): phrases are stronger evidence. */
export function terms(text) {
  const toks = tokenize(text);
  const out = [...toks];
  for (let i = 0; i + 1 < toks.length; i += 1) out.push(`${toks[i]} ${toks[i + 1]}`);
  return out;
}

const count = (list) => {
  const m = new Map();
  list.forEach((t) => m.set(t, (m.get(t) || 0) + 1));
  return m;
};

/** Field weights: a summary is written to describe the problem; descriptions add noise. */
export const DEFAULT_FIELDS = { summary: 3, rootCause: 2, description: 1 };
const K1 = 1.2;
const B = 0.75;

/**
 * Builds a BM25F index over documents { key, summary, description, rootCause }.
 * Returns an object with search(queryDoc) -> [{ key, score, similarity, matched }].
 */
export function buildIndex(docs, fieldWeights = DEFAULT_FIELDS) {
  const fields = Object.keys(fieldWeights);
  const indexed = docs.map((d) => {
    const tf = {};
    const len = {};
    fields.forEach((f) => {
      const t = terms(d[f]);
      tf[f] = count(t);
      len[f] = t.length;
    });
    return { key: d.key, tf, len };
  });
  const avgLen = {};
  fields.forEach((f) => {
    avgLen[f] = indexed.reduce((s, d) => s + d.len[f], 0) / Math.max(1, indexed.length) || 1;
  });
  const df = new Map();
  indexed.forEach((d) => {
    const seen = new Set();
    fields.forEach((f) => d.tf[f].forEach((_, t) => seen.add(t)));
    seen.forEach((t) => df.set(t, (df.get(t) || 0) + 1));
  });
  const N = indexed.length;
  // BM25+ style IDF that stays positive even for terms in most documents.
  const idf = (t) => Math.log(1 + (N - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5));

  /** Pseudo term frequency of a term in a document, summed over weighted, length-normalised fields. */
  const weightedTf = (d, t) =>
    fields.reduce((s, f) => {
      const raw = d.tf[f].get(t) || 0;
      if (!raw) return s;
      const norm = 1 - B + (B * d.len[f]) / avgLen[f];
      return s + (fieldWeights[f] * raw) / norm;
    }, 0);

  function search(query, { exclude = new Set() } = {}) {
    // The query is a whole ticket: weight its own terms by field too, so its summary dominates.
    const q = new Map();
    fields.forEach((f) => terms(query[f]).forEach((t) => q.set(t, Math.max(q.get(t) || 0, fieldWeights[f]))));
    const qTerms = [...q.keys()];
    // Upper bound of the score: every query term saturated in a document. Used to map
    // scores into [0, 1] so a fixed similarity threshold means the same in any corpus.
    const ideal = qTerms.reduce((s, t) => s + idf(t) * q.get(t), 0) || 1;
    return indexed
      .filter((d) => !exclude.has(d.key))
      .map((d) => {
        let score = 0;
        const matched = [];
        for (const t of qTerms) {
          const wtf = weightedTf(d, t);
          if (!wtf) continue;
          const contribution = idf(t) * q.get(t) * (wtf / (K1 + wtf));
          score += contribution;
          matched.push({ term: t, contribution });
        }
        matched.sort((a, b) => b.contribution - a.contribution);
        return { key: d.key, score, similarity: score / ideal, matched: matched.slice(0, 6).map((m) => m.term) };
      })
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score);
  }

  return { search, size: N, idf };
}
