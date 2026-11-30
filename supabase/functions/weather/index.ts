// Supabase Edge Function：天气代理（Open-Meteo）
// 部署：supabase functions deploy weather --project-ref <project-ref>
// 本地调试：supabase functions serve weather
import { handleWeather } from './core.mjs';

Deno.serve((req: Request) => handleWeather(req));
