import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import type { Server } from "node:http";
import { getResourceFilePath } from "./workspace-store";

let server: Server | null = null;
let serverAddress = "";
let accessToken = "";

/** 启动只监听本机回环地址的资源服务，支持图片预览和视频分段读取。 */
async function ensureServer(): Promise<string> {
  if (server && serverAddress) return serverAddress;
  accessToken = randomBytes(32).toString("hex");
  server = createServer(async (request, response) => {
    const parts = new URL(request.url ?? "/", "http://127.0.0.1").pathname
      .split("/")
      .filter(Boolean);
    if (
      parts.length !== 3 ||
      parts[0] !== accessToken ||
      parts[1] !== "asset" ||
      !/^[0-9a-f-]{36}$/i.test(parts[2]!)
    ) {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    try {
      const resource = await getResourceFilePath(parts[2]!);
      const file = await stat(resource.path);
      let start = 0;
      let end = file.size - 1;
      let status = 200;
      const rangeHeader = request.headers.range;
      if (rangeHeader) {
        const range = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
        if (!range) {
          response
            .writeHead(416, { "Content-Range": `bytes */${file.size}` })
            .end();
          return;
        }
        if (range[1]) start = Number(range[1]);
        if (range[2]) end = Number(range[2]);
        if (start > end || start >= file.size) {
          response
            .writeHead(416, { "Content-Range": `bytes */${file.size}` })
            .end();
          return;
        }
        end = Math.min(end, file.size - 1);
        status = 206;
      }
      const headers: Record<string, string> = {
        "Accept-Ranges": "bytes",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers":
          "Content-Length, Content-Range, Accept-Ranges",
        "Cache-Control": "private, max-age=300",
        "Content-Length": String(end - start + 1),
        "Content-Type": resource.mimeType,
        "Cross-Origin-Resource-Policy": "cross-origin",
      };
      if (status === 206)
        headers["Content-Range"] = `bytes ${start}-${end}/${file.size}`;
      response.writeHead(status, headers);
      if (request.method === "HEAD") response.end();
      else createReadStream(resource.path, { start, end }).pipe(response);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("本地资源服务启动失败");
  server.unref();
  serverAddress = `http://127.0.0.1:${address.port}/${accessToken}`;
  return serverAddress;
}

/** 返回资源库素材的短期本地访问地址，不向 Renderer 暴露磁盘路径。 */
export async function getResourceUrl(resourceId: string): Promise<string> {
  const baseUrl = await ensureServer();
  return `${baseUrl}/asset/${resourceId}`;
}
