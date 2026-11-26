import { open, type FileHandle } from "node:fs/promises";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { pipeline } from "node:stream/promises";
import type { Server } from "node:http";
import { getAudioFilePath, getResourceFilePath } from "./workspace-store";

let server: Server | null = null;
let serverAddress = "";
let accessToken = "";

/** 启动只监听本机回环地址的资源服务，支持图片预览和视频分段读取。 */
async function ensureServer(): Promise<string> {
  if (server && serverAddress) return serverAddress;
  accessToken = randomBytes(32).toString("hex");
  server = createServer(async (request, response) => {
    const url = URL.parse(request.url ?? "/", "http://127.0.0.1");
    const parts = url?.pathname.split("/").filter(Boolean) ?? [];
    const isAsset = parts.length === 3 && parts[1] === "asset";
    const isAudio = parts.length === 4 && parts[1] === "audio";
    if (
      parts[0] !== accessToken ||
      (!isAsset && !isAudio) ||
      (isAsset && !/^[0-9a-f-]{36}$/i.test(parts[2]!)) ||
      (isAudio &&
        (!/^[0-9a-f-]{36}$/i.test(parts[2]!) ||
          !/^[0-9a-f-]{36}$/i.test(parts[3]!)))
    ) {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    let handle: FileHandle | undefined;
    try {
      const resource = isAsset
        ? await getResourceFilePath(parts[2]!)
        : await getAudioFilePath(parts[2]!, parts[3]!);
      if (response.destroyed) return;
      handle = await open(resource.path, "r");
      const file = await handle.stat();
      if (response.destroyed) return;
      if (!file.isFile()) {
        response.writeHead(404).end();
        return;
      }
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
      if (request.method === "HEAD" || file.size === 0) {
        response.end();
        return;
      }
      await pipeline(handle.createReadStream({ start, end }), response);
    } catch (error) {
      if (response.destroyed || response.writableEnded) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const code = (error as NodeJS.ErrnoException | null)?.code;
      response
        .writeHead(code === "ENOENT" || code === "ENOTDIR" ? 404 : 500)
        .end();
    } finally {
      await handle?.close().catch(() => undefined);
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

/** 返回歌曲音频的短期本地访问地址，不暴露磁盘路径。 */
export async function getAudioUrl(
  taskId: string,
  audioAssetId: string,
): Promise<string> {
  const baseUrl = await ensureServer();
  return `${baseUrl}/audio/${taskId}/${audioAssetId}`;
}
