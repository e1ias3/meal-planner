// Household Meals photo and recipe reader.
// Runs on Supabase Edge Functions so the Anthropic API key stays on the server.
// Secrets (Supabase dashboard > Edge Functions > Secrets):
//   ANTHROPIC_API_KEY            required
//   AI_MODEL                     optional, default claude-haiku-5-5
//   AI_DAILY_LIMIT_PER_PERSON    optional, default 60 calls per person per day
//   ALLOWED_ORIGIN               optional, e.g. https://e1ias3.github.io (default *)
import Anthropic from "npm:@anthropic-ai/sdk@1.20.0";
import { createClient } from "npm:@supabase/supabase-js@2.120.0";

const MODEL = Deno.env.get("AI_MODEL") || "claude-haiku-5-5";
const DAILY_LIMIT = Number(Deno.env.get("AI_DAILY_LIMIT_PER_PERSON") || 60);
const ORIGIN = Deno.env.get("ALLOWED_ORIGIN") || "*";
const MAX_IMAGES = 4;
const MAX_IMAGE_B64 = 6_500_000; // about 5 MB of JPEG
const MAX_PROMPT = 60_000;

const cors = {
  "Access-Control-Allow-Origin": ORIGIN,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}
function fail(status: number, code: string, message = "") {
  return reply(status, { error: { code, message } });
}

const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

// ── Recipe pages ────────────────────────────────────────────────

function blockedHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (h.startsWith("[") || h.includes(":")) return true; // IPv6 literals
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

async function fetchPage(raw: string): Promise<string> {
  let url = new URL(raw);
  for (let hop = 0; hop < 5; hop++) {
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("bad_url");
    if (blockedHost(url.hostname)) throw new Error("bad_url");
    const res = await fetch(url, {
      redirect: "manual",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; HouseholdMeals recipe import)",
        "Accept": "text/html,application/xhtml+xml",
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location")!, url);
      await res.body?.cancel();
      continue;
    }
    if (!res.ok) throw new Error("fetch_failed:" + res.status);
    const reader = res.body!.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size < 3_000_000) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
    await reader.cancel().catch(() => {});
    const buf = new Uint8Array(size);
    let off = 0;
    for (const c of chunks) { buf.set(c.subarray(0, Math.min(c.length, size - off)), off); off += c.length; if (off >= size) break; }
    return new TextDecoder().decode(buf);
  }
  throw new Error("fetch_failed:redirects");
}

// deno-lint-ignore no-explicit-any
function findRecipe(node: any): any {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const n of node) { const r = findRecipe(n); if (r) return r; }
    return null;
  }
  const t = node["@type"];
  if (t === "Recipe" || (Array.isArray(t) && t.includes("Recipe"))) return node;
  return findRecipe(node["@graph"]) || findRecipe(node.mainEntity) || null;
}

// deno-lint-ignore no-explicit-any
function stepsText(x: any): string[] {
  if (!x) return [];
  if (typeof x === "string") return [x];
  if (Array.isArray(x)) return x.flatMap(stepsText);
  if (typeof x === "object") {
    if (x.itemListElement) return [x.name ? "## " + x.name : "", ...stepsText(x.itemListElement)].filter(Boolean);
    if (x.text) return [String(x.text)];
    if (x.name) return [String(x.name)];
  }
  return [];
}

function decodeEntities(s: string) {
  return s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function pageToRecipeText(html: string): string {
  const scripts = html.matchAll(/<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi);
  for (const m of scripts) {
    try {
      const r = findRecipe(JSON.parse(m[1].trim()));
      if (r) {
        const site = (r.publisher && (r.publisher.name || r.publisher)) || (r.author && (r.author.name || (Array.isArray(r.author) && r.author[0]?.name))) || "";
        return decodeEntities(JSON.stringify({
          title: r.name, yield: r.recipeYield, prepTime: r.prepTime, cookTime: r.cookTime, totalTime: r.totalTime,
          ingredients: r.recipeIngredient || r.ingredients, steps: stepsText(r.recipeInstructions),
          diet: r.suitableForDiet, source: typeof site === "string" ? site : "",
        }));
      }
    } catch { /* not valid JSON, keep looking */ }
  }
  const text = html
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/li|\/h\d|\/div|\/tr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(text).replace(/[ \t\f\r]+/g, " ").replace(/\n\s*\n+/g, "\n").trim().slice(0, 40_000);
}

// ── Model call ──────────────────────────────────────────────────

function parseJson(text: string) {
  const s = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  try { return JSON.parse(s); } catch { /* fall through */ }
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a !== -1 && b > a) return JSON.parse(s.slice(a, b + 1));
  throw new Error("invalid_json");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail(405, "method");

  // Who is asking, and are they in a household?
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return fail(401, "session_expired");
  const { data: who, error: authErr } = await admin.auth.getUser(token);
  if (authErr || !who?.user) return fail(401, "session_expired");
  const { data: mem } = await admin.from("household_members").select("household_id").eq("user_id", who.user.id).limit(1);
  if (!mem || !mem.length) return fail(403, "not_member");

  // deno-lint-ignore no-explicit-any
  let body: any;
  try { body = await req.json(); } catch { return fail(400, "bad_request"); }
  let prompt = typeof body?.prompt === "string" ? body.prompt.slice(0, MAX_PROMPT) : "";
  const images: string[] = Array.isArray(body?.images) ? body.images.slice(0, MAX_IMAGES) : [];
  if (!prompt) return fail(400, "bad_request");
  if (images.some((b) => typeof b !== "string" || b.length > MAX_IMAGE_B64)) return fail(413, "image_rejected");

  if (!Deno.env.get("ANTHROPIC_API_KEY")) return fail(503, "not_configured");

  const { data: allowed, error: usageErr } = await admin.rpc("bump_ai_usage", { p_user: who.user.id, p_limit: DAILY_LIMIT });
  if (usageErr) return fail(500, "server_error", usageErr.message);
  if (allowed === false) return fail(429, "daily_limit");

  if (typeof body.url === "string" && body.url) {
    try {
      const page = await fetchPage(body.url);
      prompt = "Recipe web page " + body.url + ":\n\n" + pageToRecipeText(page) + "\n\n" + prompt;
    } catch (e) {
      return fail(422, "fetch_failed", String((e as Error).message || e));
    }
  }

  const content: Anthropic.ContentBlockParam[] = images.map((data) => ({
    type: "image",
    source: { type: "base64", media_type: "image/jpeg", data },
  }));
  content.push({ type: "text", text: prompt });

  try {
    const client = new Anthropic();
    const msg = await client.messages.create({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: body.quick || !images.length ? "low" : "medium" },
      messages: [{ role: "user", content }],
    });
    if (msg.stop_reason === "refusal") return fail(422, "refused");
    const text = msg.content.filter((b) => b.type === "text").map((b) => (b as Anthropic.TextBlock).text).join("");
    if (!text.trim()) return fail(502, "empty_completion");
    try {
      return reply(200, { data: parseJson(text), usage: msg.usage });
    } catch {
      return fail(502, "invalid_json");
    }
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return fail(503, "not_configured", "The Anthropic API key was refused");
    if (e instanceof Anthropic.RateLimitError) return fail(429, "rate_limited");
    if (e instanceof Anthropic.BadRequestError) {
      const m = String(e.message || "");
      if (/credit|billing|balance/i.test(m)) return fail(402, "no_credit", m);
      return fail(400, images.length && /image/i.test(m) ? "image_rejected" : "bad_request", m);
    }
    if (e instanceof Anthropic.APIError) return fail(e.status && e.status >= 500 ? 503 : 502, "rate_limited", String(e.message || ""));
    return fail(500, "server_error", String((e as Error)?.message || e));
  }
});
