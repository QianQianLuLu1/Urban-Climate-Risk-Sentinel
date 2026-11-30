// Supabase Edge Function：气候风险数据工具箱（SDG 13）
// 部署：supabase functions deploy climate --project-ref <project-ref>
// 本地调试：supabase functions serve climate
// 说明：/api/climate/sdg 依赖本地版本化快照（serve.mjs 经文件系统注入 snapshotProvider）；
// Edge 侧未捆绑快照，sdg 路由将返回 snapshot_missing 语义，其余八条路由全部可用。
import { handleClimateRoute } from './core.mjs';

Deno.serve((req: Request) => handleClimateRoute(req, async () => {
  throw new Error('snapshot not bundled in edge runtime');
}));
