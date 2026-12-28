/**
 * sentinel-vision: Ultra-lean local ONNX visual embedding sidecar for Sentinel.
 *
 * Uses quantized DINOv2-small (q8, ~23 MB on disk, ~110–140 MB RSS on x86_64 AVX2)
 * via `@huggingface/transformers` + `onnxruntime-node`.
 * Runs strictly on-demand when Sentinel sends a cropped Protect detection thumbnail
 * (0% idle CPU, zero cloud calls).
 */
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import { env, pipeline, RawImage } from "@huggingface/transformers";

const HOST = process.env.SENTINEL_VISION_HOST || "127.0.0.1";
const PORT = Number(process.env.SENTINEL_VISION_PORT || 5582);
const MODEL_ID = process.env.SENTINEL_VISION_MODEL || "Xenova/dinov2-small";
const CACHE_DIR =
  process.env.SENTINEL_VISION_CACHE_DIR ||
  path.join(process.env.HOME || "/tmp", ".local", "share", "sentinel", "vision", "models");
const EMBEDDER_ID = `onnx-${MODEL_ID.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-q8`;

fs.mkdirSync(CACHE_DIR, { recursive: true });
env.cacheDir = CACHE_DIR;
env.allowLocalModels = true;

type ExtractorFn = (input: unknown, opts?: Record<string, unknown>) => Promise<{ data: Float32Array | number[] }>;

let extractor: ExtractorFn | null = null;
let loadingError: string | null = null;
let ready = false;

export function l2Normalize(vec: number[]): number[] {
  let normSq = 0;
  for (const v of vec) normSq += v * v;
  if (normSq <= 1e-12) return vec;
  const inv = 1 / Math.sqrt(normSq);
  return vec.map((v) => Number((v * inv).toFixed(6)));
}

async function loadModel(): Promise<void> {
  try {
    console.log(`[sentinel-vision] Loading quantized ONNX model ${MODEL_ID} into ${CACHE_DIR}…`);
    const fn = await pipeline("image-feature-extraction", MODEL_ID, {
      dtype: "q8",
    });
    extractor = fn as unknown as ExtractorFn;
    ready = true;
    loadingError = null;
    console.log(`[sentinel-vision] Ready (${EMBEDDER_ID})`);
  } catch (err) {
    loadingError = err instanceof Error ? err.message : String(err);
    console.error(`[sentinel-vision] Model load failed: ${loadingError}`);
  }
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 4 * 1024 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

export function createVisionServer(): http.Server {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);

    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, {
        ok: !loadingError,
        ready,
        embedder_id: EMBEDDER_ID,
        models: [MODEL_ID],
        error: loadingError,
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/embed") {
      if (!ready || !extractor) {
        sendJson(res, 503, { error: loadingError || "vision model still loading" });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const b64Raw = typeof body.image_base64 === "string" ? body.image_base64.trim() : "";
        if (!b64Raw) {
          sendJson(res, 400, { error: "image_base64 is required" });
          return;
        }
        const cleanB64 = b64Raw.includes("base64,") ? b64Raw.split("base64,")[1] : b64Raw;
        const buf = Buffer.from(cleanB64, "base64");
        const blob = new Blob([buf], { type: "image/jpeg" });
        const img = await RawImage.fromBlob(blob);
        const out = await extractor(img, { pooling: "mean", normalize: true });
        const embedding = l2Normalize(Array.from(out.data, Number));
        sendJson(res, 200, {
          embedder_id: EMBEDDER_ID,
          dim: embedding.length,
          embedding,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        sendJson(res, 500, { error: msg });
      }
      return;
    }

    sendJson(res, 404, { error: "not found" });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = createVisionServer();
  server.listen(PORT, HOST, () => {
    console.log(`[sentinel-vision] Listening on http://${HOST}:${PORT}`);
  });
  void loadModel();
}
