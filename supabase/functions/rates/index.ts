// Supabase Edge Function：汇率代理（ExchangeRate-API / Frankfurter）
import { handleRates } from './core.mjs';
Deno.serve((req: Request) => handleRates(req));
