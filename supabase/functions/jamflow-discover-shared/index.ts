import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-jamflow-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const secretKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
const SERVICE_KEY = secretKeys ? JSON.parse(secretKeys).default : Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const PUBLISHABLE_KEYS = Deno.env.get("SUPABASE_PUBLISHABLE_KEYS");
const PUBLISHABLE_KEY = PUBLISHABLE_KEYS ? JSON.parse(PUBLISHABLE_KEYS).default : Deno.env.get("SUPABASE_ANON_KEY");
const admin = createClient(SUPABASE_URL, SERVICE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
const artists = ["Grateful Dead", "Phish", "String Cheese Incident", "Widespread Panic"];
const CREATOR_ALIASES: Record<string, string[]> = {
  "Grateful Dead": ["Grateful Dead"],
  "Phish": ["Phish"],
  "String Cheese Incident": ["String Cheese Incident", "The String Cheese Incident"],
  "Widespread Panic": ["Widespread Panic"],
};
const SOURCE = "internet_archive_live_music_archive";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
function normalize(value: unknown) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}
function exactCreator(value: unknown, artist: string) {
  const values = Array.isArray(value) ? value : [value];
  const aliases = CREATOR_ALIASES[artist] ?? [artist];
  return values.some((v) => aliases.some((alias) => normalize(v) === normalize(alias)));
}
function safeText(value: unknown, fallback = "") {
  return String(value ?? fallback).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 500);
}
function parseDuration(value: unknown): number | null {
  if (value == null || value === "") return null;
  const raw = String(value).trim();
  if (raw.includes(":")) {
    const parts = raw.split(":").map(Number);
    if (parts.every(Number.isFinite)) return Math.round(parts.reduce((sum, n) => sum * 60 + n, 0));
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 && n < 86400 ? Math.round(n) : null;
}
function trackMood(title: string) {
  if (/shakedown|fire on the mountain|moma dance|sneakin.? sally|boogie on|funky bitch|gumbo|bertha|feel like a stranger|dancin.? in the streets/i.test(title)) return "funky";
  if (/dark star|space|feedback|ambient|2001|echoes/i.test(title)) return "spacey";
  if (/blues|soul|sugaree|deal/i.test(title)) return "bluesy";
  if (/fire|playin|playing|tweezer|carini|disease|cavern|run like hell/i.test(title)) return "energetic";
  if (/eyes|bird song|divided sky|reba|terrapin|rider|wish you were here/i.test(title)) return "melodic";
  if (/other one|cryptical|melt|dark|mike's/i.test(title)) return "dark";
  return "journey";
}
function trackEnergy(title: string) {
  let n = 5;
  if (/fire|tweezer|carini|disease|cavern|melt|sugar magnolia|run like hell/i.test(title)) n += 3;
  if (/dark star|space|feedback|drums|other one|2001|echoes/i.test(title)) n += 2;
  if (/ballad|brokedown|morning dew|ripple|attics|wading|wish you were here/i.test(title)) n -= 2;
  if (/acoustic|slow|sleep/i.test(title)) n--;
  return Math.max(1, Math.min(10, n));
}
function archiveURL(identifier: string, filename: string) {
  return "https://archive.org/download/" + encodeURIComponent(identifier) + "/" +
    filename.split("/").map(encodeURIComponent).join("/");
}
async function getJson(url: string) {
  const response = await fetch(url, { headers: { "User-Agent": "JamFlow/1.0 (live concert discovery)" } });
  if (!response.ok) throw new Error("Internet Archive returned HTTP " + response.status);
  return await response.json();
}
async function searchPage(artist: string, page: number) {
  const p = new URLSearchParams();
  const creatorTerms = (CREATOR_ALIASES[artist] ?? [artist]).map((name) => 'creator:"' + name + '"');
  const creatorClause = creatorTerms.length > 1 ? '(' + creatorTerms.join(" OR ") + ')' : creatorTerms[0];
  const collectionClause = artist === "Phish" ? "(collection:etree OR collection:taperssection)" : "collection:etree";
  let query = collectionClause + " AND mediatype:etree AND " + creatorClause;
  if (artist === "Phish") {
    query += ' AND NOT creator:"Jazz Is Phish" AND NOT creator:"Dead Phish Orchestra" AND NOT creator:"Big Eyed Phish" AND NOT creator:"Phish Tribute"';
  }
  p.set("q", query);
  ["identifier", "title", "date", "year", "venue", "downloads", "creator"].forEach((f) => p.append("fl[]", f));
  p.set("rows", "50");
  p.set("page", String(page));
  p.set("output", "json");
  p.append("sort[]", "downloads desc");
  const data = await getJson("https://archive.org/advancedsearch.php?" + p.toString());
  return data.response?.docs ?? [];
}
async function inspectShow(item: any, artist: string, founderId: string) {
  const data = await getJson("https://archive.org/metadata/" + encodeURIComponent(item.identifier));
  const meta = data.metadata ?? {};
  const creator = meta.creator ?? item.creator;
  if (!exactCreator(creator, artist)) throw new Error("Creator did not exactly verify " + artist + "; Archive metadata creator=" + JSON.stringify(creator).slice(0,300));
  const files = (data.files ?? []).filter((f: any) =>
    /\.mp3$/i.test(String(f.name ?? "")) &&
    f.private !== true && f.private !== "true" &&
    f.source !== "original_private" &&
    !String(f.name ?? "").startsWith("__")
  );
  return files.map((file: any) => {
    const title = safeText(file.title || String(file.name).split("/").pop().replace(/\.[^.]+$/, "").replace(/_/g, " "), "Untitled track");
    return {
      source: SOURCE,
      archive_identifier: item.identifier,
      filename: file.name,
      artist,
      archive_creator: artist,
      archive_creator_raw: Array.isArray(creator) ? creator.map((v: unknown) => safeText(v)).join("; ") : safeText(creator),
      archive_rights: safeText(meta.rights || "") || null,
      archive_license_url: safeText(meta.licenseurl || "") || null,
      source_size_bytes: Number.isFinite(Number(file.size)) ? Number(file.size) : null,
      source_md5: safeText(file.md5 || "") || null,
      show_title: safeText(meta.title || item.title || item.identifier),
      show_date: safeText(meta.date || item.date || "") || null,
      venue: safeText(meta.venue || item.venue || "") || null,
      track_title: title,
      source_url: archiveURL(item.identifier, file.name),
      duration_seconds: parseDuration(file.length),
      mood: trackMood(title),
      energy: trackEnergy(title),
      verified_artist: true,
      created_by: founderId,
    };
  });
}
async function delay(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "POST required" }, 405);

  try {
    const { data: config, error: configError } = await admin
      .from("jamflow_discovery_config").select("cron_secret").eq("singleton", true).single();
    if (configError || !config?.cron_secret) throw new Error("Discovery configuration is unavailable.");

    const cronSecret = req.headers.get("x-jamflow-cron-secret") ?? "";
    let founderId: string | null = null;
    if (cronSecret && cronSecret === config.cron_secret) {
      const { data: founder, error } = await admin.from("profiles").select("user_id")
        .eq("is_founder", true).limit(1).single();
      if (error || !founder) throw new Error("Founder profile is unavailable.");
      founderId = founder.user_id;
    } else {
      const authHeader = req.headers.get("Authorization") ?? "";
      const token = authHeader.replace(/^Bearer\s+/i, "");
      if (!token || !PUBLISHABLE_KEY) return json({ error: "Founder sign-in required." }, 401);
      const userClient = createClient(SUPABASE_URL, PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
      const { data: authData, error: authError } = await userClient.auth.getUser(token);
      if (authError || !authData.user) return json({ error: "Invalid sign-in." }, 401);
      const { data: profile, error: profileError } = await admin.from("profiles")
        .select("user_id,is_founder").eq("user_id", authData.user.id).single();
      if (profileError || profile?.is_founder !== true) return json({ error: "Founder access only." }, 403);
      founderId = profile.user_id;
    }

    const requestBody = await req.json().catch(() => ({}));
    const maxShowsPerArtist = Math.max(1, Math.min(4, Number(requestBody.maxShowsPerArtist) || 3));
    const summary: any[] = [];

    for (const artist of artists) {
      const { data: state, error: stateError } = await admin.from("jamflow_discovery_state")
        .select("next_page,next_index,total_shows_checked,total_tracks_added")
        .eq("artist", artist).single();
      if (stateError || !state) throw new Error("Missing discovery state for " + artist);

      let page = Number(state.next_page) || 1;
      let index = Number(state.next_index) || 0;
      let checked = 0;
      let inserted = 0;
      const errors: string[] = [];
      const docs = await searchPage(artist, page);

      if (!docs.length) {
        page = 1;
        index = 0;
        await admin.from("jamflow_discovery_state").update({
          next_page: page, next_index: index, last_scan_at: new Date().toISOString(),
          last_error: "Reached end of current Archive search results; restarting at page 1.",
          updated_at: new Date().toISOString(),
        }).eq("artist", artist);
        summary.push({ artist, checked: 0, inserted: 0, message: "Search cycle completed; next run restarts at the newest results." });
        continue;
      }

      const showIds = docs.map((d: any) => d.identifier).filter(Boolean);
      const { data: existing, error: existingError } = await admin.from("recordings")
        .select("archive_identifier").eq("artist", artist).in("archive_identifier", showIds);
      if (existingError) throw existingError;
      const known = new Set((existing ?? []).map((r: any) => r.archive_identifier));
      const batchRows: any[] = [];

      while (index < docs.length && checked < maxShowsPerArtist) {
        const item = docs[index++];
        if (!item.identifier || known.has(item.identifier)) continue; // Verify the authoritative creator metadata in inspectShow().
        try {
          await delay(300);
          const rows = await inspectShow(item, artist, founderId!);
          batchRows.push(...rows);
          checked++;
        } catch (error) {
          errors.push(String(error).slice(0, 240));
          checked++;
        }
      }
      if (index >= docs.length) {
        page++;
        index = 0;
      }

      if (batchRows.length) {
        const { data: saved, error: saveError } = await admin.from("recordings")
          .upsert(batchRows, { onConflict: "source,archive_identifier,filename", ignoreDuplicates: true })
          .select("id");
        if (saveError) throw saveError;
        inserted = saved?.length ?? 0;
      }

      const { error: updateError } = await admin.from("jamflow_discovery_state").update({
        next_page: page, next_index: index,
        last_scan_at: new Date().toISOString(),
        total_shows_checked: Number(state.total_shows_checked || 0) + checked,
        total_tracks_added: Number(state.total_tracks_added || 0) + inserted,
        last_error: errors.length ? errors.join(" | ").slice(0, 1000) : null,
        updated_at: new Date().toISOString(),
      }).eq("artist", artist);
      if (updateError) throw updateError;
      summary.push({ artist, page, nextIndex: index, checked, inserted, errors });
    }

    return json({ ok: true, summary, ranAt: new Date().toISOString() });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
});
