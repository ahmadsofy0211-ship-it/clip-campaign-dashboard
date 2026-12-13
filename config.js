// Clip Campaign Bot dashboard settings.
// MODE "local": served by `python -m ccb dashboard` on this PC (127.0.0.1 only).
// MODE "supabase": hosted page (GitHub/Cloudflare Pages) that reads synced data from Supabase.
// The Supabase URL and anon key are PUBLIC values protected by Row Level Security.
// Never put the service-role key here.
window.CCB_CONFIG = {
  MODE: location.hostname === "127.0.0.1" || location.hostname === "localhost" ? "local" : "supabase",
  SUPABASE_URL: "https://wctfqqzcktuzvwrmcbkp.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndjdGZxcXpja3R1enZ3cm1jYmtwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcxMjUxNzQsImV4cCI6MjExMjcwMTE3NH0.dMzpv6cfv43GXy1XBY1C2gkZdEGtXbpnf3zkhVpkFLU",
  PREVIEWS_BUCKET: "previews",
};
