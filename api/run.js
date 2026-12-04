// POST /api/run: sends one brief to a Claude model and returns the copy it writes.
// The Tone lab calls this once per brief per run, all at the same time.
//
// Environment variables (set them in Vercel → Project → Settings → Environment Variables):
//   ANTHROPIC_API_KEY  required. Never sent to the browser.
//   LAB_ACCESS_CODE    optional but recommended. When set, the lab asks for this code
//                      before it can run anything, so a shared link can't spend your credits.
//   LAB_MOCK=1         optional, for local testing. Returns fake copy without calling the API.

import Anthropic from "@anthropic-ai/sdk";
import { timingSafeEqual } from "node:crypto";

// Lower-cost models only. Prices are USD per million tokens (input, output), used for the lab's cost estimate.
export const MODELS = {
  "claude-haiku-5-5": { label: "Claude Haiku 5.5", input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { label: "Claude Sonnet 5.5", input: 2, output: 10 },
};

const MAX_BRIEF_CHARS = 8000;

// Kept neutral on purpose: tone guidance belongs in the brief being tested, not here.
const SYSTEM =
  "You write interface copy for apps and websites. Follow the brief you're given. " +
  "Reply with only the copy itself: no preamble, notes, labels, or alternative versions.";

let client;
const getClient = () => (client ??= new Anthropic());

function codeMatches(given, expected) {
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Use POST." });
  }

  const required = process.env.LAB_ACCESS_CODE;
  if (required && !codeMatches(req.headers["x-lab-code"] || "", required)) {
    return res.status(401).json({ error: "Enter the lab's access code to run tests.", needsCode: true });
  }

  const { brief, model } = req.body || {};
  if (!MODELS[model]) {
    return res.status(400).json({ error: `Choose one of: ${Object.keys(MODELS).join(", ")}.` });
  }
  if (typeof brief !== "string" || !brief.trim()) {
    return res.status(400).json({ error: "The brief is empty." });
  }
  if (brief.length > MAX_BRIEF_CHARS) {
    return res.status(400).json({ error: `Keep the brief under ${MAX_BRIEF_CHARS} characters.` });
  }

  if (process.env.LAB_MOCK === "1") {
    await new Promise(r => setTimeout(r, 400 + Math.random() * 1200));
    return res.status(200).json({
      text: `[Mock reply from ${MODELS[model].label}] Your bank declined this payment. You haven't been charged. Try another card.`,
      model, stopReason: "end_turn", usage: { input: Math.ceil(brief.length / 4), output: 30 }, mock: true,
    });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(500).json({ error: "The server has no ANTHROPIC_API_KEY set." });
  }

  const params = {
    model,
    max_tokens: 4096,
    system: SYSTEM,
    output_config: { effort: "low" }, // short UX copy doesn't need deep reasoning
    messages: [{ role: "user", content: brief }],
  };

  try {
    // Sonnet 5.5 supports server-side refusal fallbacks; Haiku 5.5 does not.
    const response = model === "claude-sonnet-5-5"
      ? await getClient().beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
      : await getClient().messages.create(params);

    const usage = { input: response.usage.input_tokens, output: response.usage.output_tokens };

    if (response.stop_reason === "refusal") {
      return res.status(200).json({
        refused: true, model: response.model, stopReason: "refusal", usage,
        error: "The model declined to write this one.",
      });
    }

    const text = response.content.filter(b => b.type === "text").map(b => b.text).join("").trim();
    return res.status(200).json({ text, model: response.model, stopReason: response.stop_reason, usage });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      return res.status(502).json({ error: "The server's API key was rejected. Check ANTHROPIC_API_KEY." });
    }
    if (error instanceof Anthropic.RateLimitError) {
      return res.status(429).json({ error: "Rate limited by the API. Wait a moment and try again." });
    }
    if (error instanceof Anthropic.BadRequestError) {
      return res.status(400).json({ error: `The API rejected the request: ${error.message}` });
    }
    if (error instanceof Anthropic.APIError) {
      return res.status(502).json({ error: `API error ${error.status ?? ""}. Try again.`.trim() });
    }
    console.error(error);
    return res.status(500).json({ error: "Something went wrong on the server." });
  }
}
