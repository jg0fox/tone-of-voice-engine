// Adedayo Agarau's tone decider, copied from https://agarau.dev/tone-decider.mjs.
// The only change: `export` is removed so the page can load it as a plain script.

// Tone decider. Pure function, no dependencies. Load model.json and decider.json, then call decide(situation).
// situation keys: screen_state, stakes, risk (array), cause, reversibility, user_mindset, user_emotion,
// journey_stage, trigger, audience, role, voice (a key of rules.voices or a 7-number vector).

const clamp = (x, lo = -2, hi = 2) => Math.max(lo, Math.min(hi, x));

function matches(when, s) {
  return Object.entries(when).every(([k, v]) => {
    const have = s[k];
    const want = Array.isArray(v) ? v : [v];
    if (Array.isArray(have)) return have.some((h) => want.includes(h));
    return want.includes(have);
  });
}

function featureEntries(s, rules) {
  const out = [];
  for (const [name, table] of Object.entries(rules.features)) {
    const vals = name === "risk" ? (s.risk || []) : (s[name] != null ? [s[name]] : []);
    for (const v of vals) if (table[v]) out.push({ feature: name, value: v, ...table[v] });
  }
  return out;
}

function decide(s, model, rules) {
  const axes = rules.axes, n = rules.neutral, ix = Object.fromEntries(axes.map((a, i) => [a, i]));
  const entries = featureEntries(s, rules);

  // 1. Moment target: neutral voice plus every feature's push.
  const push = n.map(() => 0), count = n.map(() => 0);
  const trace = [];
  for (const e of entries) {
    const d = Object.entries(e.delta);
    for (const [a, v] of d) { push[ix[a]] += v; count[ix[a]] += 1; }
    if (d.length || Object.keys(e.band).length) trace.push({ feature: e.feature, value: e.value, delta: e.delta, band: e.band, why: e.why || "" });
  }
  // Related signals overlap (a frustrated user on an error screen is one fact seen twice), so divide by sqrt(count).
  const t = n.map((x, i) => clamp(x + (count[i] ? push[i] / Math.sqrt(count[i]) : 0)));

  // 2. Bands: intersect every feature's fence. Each end remembers who set it.
  const lo = axes.map(() => ({ v: -2, by: null })), hi = axes.map(() => ({ v: 2, by: null }));
  for (const e of entries) for (const [a, [l, h]] of Object.entries(e.band)) {
    const i = ix[a];
    if (l != null && l > lo[i].v) lo[i] = { v: l, by: e };
    if (h != null && h < hi[i].v) hi[i] = { v: h, by: e };
  }
  for (let i = 0; i < axes.length; i++) if (lo[i].v > hi[i].v) hi[i] = { v: lo[i].v, by: lo[i].by }; // safety end wins

  // 3. Voice: the brand pulls the tone toward itself, less as stakes rise, never outside the bands.
  const voiceKey = typeof s.voice === "string" ? s.voice : null;
  const v = Array.isArray(s.voice) ? s.voice : (rules.voices[voiceKey || "plain"] || rules.voices.plain).vector;
  let f = rules.flex[s.stakes || "low"] ?? rules.flex.low;
  if (["error", "confirming"].includes(s.screen_state)) f = Math.min(f, rules.flex.medium);
  const out = t.map((x, i) => clamp(x + f * (v[i] - n[i]), lo[i].v, hi[i].v));
  const voicePull = t.map((x, i) => +(out[i] - x).toFixed(2));

  // 4. Name it: score words by weighted distance; axes the moment moved most count most.
  const w = out.map((x, i) => 1 + Math.abs(x - n[i]));
  const dist = (a, b) => Math.sqrt(a.reduce((acc, x, i) => acc + w[i] * (x - b[i]) ** 2, 0));
  const violation = (x) => x.reduce((acc, xi, i) => acc + Math.max(0, lo[i].v - xi, xi - hi[i].v), 0);
  const W = model.words;
  const ctx = rules.word_contexts || {};
  const eligible = (k) => !ctx[k] || ctx[k].any.some((c) => matches(c, s));
  // Prior from shipped copy: a word rarely heard in real interfaces costs a little more, so rare tones need a stronger case.
  const prior = { beta: 0, cost: {}, max: 0, ...(rules.word_prior || {}) };
  const usableLabels = model.label_set.filter((k) => W[k].ui_fit === "label" && eligible(k) && violation(W[k].vector) <= 0.75);
  let best = null;
  for (let a = 0; a < usableLabels.length; a++) for (let b = a + 1; b < usableLabels.length; b++) {
    const x = W[usableLabels[a]].vector, y = W[usableLabels[b]].vector;
    if (dist(x, y) < 0.75) continue; // near-synonyms add nothing
    const mid = x.map((xi, i) => (xi + y[i]) / 2);
    const score = dist(mid, out) + 0.25 * (dist(x, out) + dist(y, out)) / 2 + 0.3 * (violation(x) + violation(y))
      + prior.beta * ((prior.cost[usableLabels[a]] ?? prior.max) + (prior.cost[usableLabels[b]] ?? prior.max));
    if (!best || score < best.score) best = { score, pair: [usableLabels[a], usableLabels[b]] };
  }
  const tones = best.pair.sort((p, q) => dist(W[p].vector, out) - dist(W[q].vector, out));
  const also = Object.keys(W).filter((k) => W[k].ui_fit === "usable" && violation(W[k].vector) <= 0.5 && !tones.includes(k))
    .sort((p, q) => dist(W[p].vector, out) - dist(W[q].vector, out)).slice(0, 4);

  // 5. Wrong for this moment: label tones that break a fence, and the misfires that sit closest (the tempting mistakes).
  const breaks = model.label_set.filter((k) => W[k].ui_fit === "label").map((k) => {
    const x = W[k].vector; let worst = null;
    x.forEach((xi, i) => {
      const over = Math.max(lo[i].v - xi, xi - hi[i].v);
      if (over > 0 && (!worst || over > worst.over)) worst = { over, axis: axes[i], end: lo[i].v - xi > 0 ? lo[i] : hi[i] };
    });
    return worst ? { word: k, over: worst.over, axis: worst.axis, reason: `${worst.axis} must stay ${worst.end === lo[axes.indexOf(worst.axis)] ? "at or above" : "at or below"} ${worst.end.v} here (${worst.end.by.feature}: ${worst.end.by.value}${worst.end.by.why ? ", " + worst.end.by.why : ""})` } : null;
  }).filter(Boolean).sort((p, q) => q.over - p.over).slice(0, 4);
  const tempting = (rules.tempting_set || []).filter((k) => W[k])
    .sort((p, q) => dist(W[p].vector, out) - dist(W[q].vector, out)).slice(0, 3)
    .map((k) => ({ word: k, reason: W[k].why_avoid }));

  const pick = (list, key) => (list.find((r) => matches(r.when, s)) || {})[key];
  const instruction = pick(rules.instructions, "text") || null; // no rule matched: no instruction, rather than a generic one
  const cap = (x) => x[0].toUpperCase() + x.slice(1);
  return {
    target: out.map((x) => +x.toFixed(2)),
    moment_only: t.map((x) => +x.toFixed(2)),
    voice_pull: voicePull, flex: f,
    band: axes.map((a, i) => ({ axis: a, min: lo[i].v, max: hi[i].v, min_by: lo[i].by && `${lo[i].by.feature}: ${lo[i].by.value}`, max_by: hi[i].by && `${hi[i].by.feature}: ${hi[i].by.value}` })),
    tones, also_fits: also, wrong: breaks, tempting,
    instruction,
    register: pick(rules.register_rules, "register"),
    purpose: pick(rules.purpose_rules, "purpose"),
    mood: pick(rules.mood_rules, "mood"),
    brief: `${cap(tones[0])} and ${tones[1]}.` + (instruction ? ` ${instruction}` : ""),
    trace,
  };
}
