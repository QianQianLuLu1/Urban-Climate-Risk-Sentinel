// 多智能体 LLM 代理 Edge Function 入口（Deno）。逻辑在 core.mjs（与本地 serve.mjs 共用）。
// 部署：supabase functions deploy llm --project-ref <project-ref>
// 密钥模型：LLM_API_KEY / LLM_PROVIDER / LLM_MODEL / LLM_BASE_URL 经 supabase secrets 注入；
// 未配置密钥时 exchange 返回 demo 语义，其余安全矩阵（白名单/限流/钳制）与本地完全一致。
import { handleLlmRoute } from './core.mjs';

Deno.serve((req: Request) => handleLlmRoute(req));
