import { SERV_MODEL } from "@/serv/prompt";
import { graphConfigFromEnv } from "@/serv/graphs/config";

export const runtime = "nodejs";

export function GET() {
  const key = process.env.SERV_API_KEY?.trim() ?? "";
  const servConfigured = key.length > 0 && !/^paste|^your[-_]?key|^sk-your/i.test(key);
  const graphs = graphConfigFromEnv();
  return Response.json({
    ok: true,
    servConfigured,
    model: SERV_MODEL,
    graphSharding: graphs.state === "ok",
    graphShardingError: graphs.state === "error" ? graphs.error : null,
    demo: !servConfigured,
  });
}
