// lib/stream.ts
import type { AudioStreamItem, StreamResponseData } from "./types.js";

const INNERTUBE_URL = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
const REQUEST_TIMEOUT_MS = 15_000;

interface InnertubeClient {
  name: string;
  clientNameId: string;
  clientVersion: string;
  userAgent: string;
  context: Record<string, unknown>;
}

const CLIENTS: InnertubeClient[] = [
  {
    name: "ANDROID_VR",
    clientNameId: "28",
    clientVersion: "1.60.19",
    userAgent:
      "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12; en_US; Quest 3; Build/SQ3A.220605.009.A1; Cronet/132.0.6808.3)",
    context: {
      clientName: "ANDROID_VR",
      clientVersion: "1.60.19",
      deviceMake: "Oculus",
      deviceModel: "Quest 3",
      osName: "Android",
      osVersion: "12",
      androidSdkVersion: 32,
      hl: "en",
      gl: "IN",
    },
  },
  {
    name: "IOS",
    clientNameId: "5",
    clientVersion: "20.10.4",
    userAgent:
      "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
    context: {
      clientName: "IOS",
      clientVersion: "20.10.4",
      deviceMake: "Apple",
      deviceModel: "iPhone16,2",
      osName: "iPhone",
      osVersion: "18.3.2.22D82",
      hl: "en",
      gl: "IN",
    },
  },
];

interface RawFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  averageBitrate?: number;
  contentLength?: string;
  audioQuality?: string;
  quality?: string;
}

interface PlayerResponse {
  playabilityStatus?: { status?: string; reason?: string };
  videoDetails?: { title?: string };
  streamingData?: { adaptiveFormats?: RawFormat[] };
}

async function fetchPlayer(
  videoId: string,
  client: InnertubeClient
): Promise<PlayerResponse> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": client.userAgent,
    "X-YouTube-Client-Name": client.clientNameId,
    "X-YouTube-Client-Version": client.clientVersion,
    Origin: "https://www.youtube.com",
    "Accept-Language": "en-IN,en;q=0.9",
  };

  const cookie = process.env.YOUTUBE_COOKIE;
  if (cookie && cookie.trim()) {
    headers["Cookie"] = cookie.trim();
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(INNERTUBE_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({
        context: { client: client.context },
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`InnerTube ${client.name} responded with HTTP ${res.status}`);
    }

    return (await res.json()) as PlayerResponse;
  } finally {
    clearTimeout(timer);
  }
}

function extractAudioStreams(data: PlayerResponse): AudioStreamItem[] {
  const formats = data.streamingData?.adaptiveFormats ?? [];
  const streams: AudioStreamItem[] = [];

  for (const f of formats) {
    if (!f.url || !f.mimeType || !f.mimeType.startsWith("audio/")) continue;

    const item: AudioStreamItem = {
      url: f.url,
      mimeType: f.mimeType,
      bitrate: f.bitrate ?? f.averageBitrate ?? 0,
      quality: f.audioQuality ?? f.quality ?? "unknown",
    };

    if (f.contentLength) {
      item.contentLength = f.contentLength;
    }

    streams.push(item);
  }

  streams.sort((a, b) => b.bitrate - a.bitrate);
  return streams;
}

export async function resolveStream(
  videoId: string,
  startSeconds: number = 0
): Promise<StreamResponseData> {
  const start = Number.isFinite(startSeconds)
    ? Math.max(0, Math.floor(startSeconds))
    : 0;

  const embedUrl = `https://www.youtube.com/embed/${encodeURIComponent(
    videoId
  )}?start=${start}&autoplay=1`;

  let title = "";
  let audioStreams: AudioStreamItem[] = [];
  let lastError: unknown = null;

  for (const client of CLIENTS) {
    try {
      const data = await fetchPlayer(videoId, client);

      if (!title && data.videoDetails?.title) {
        title = data.videoDetails.title;
      }

      const streams = extractAudioStreams(data);
      if (streams.length > 0) {
        audioStreams = streams;
        break;
      }

      const status = data.playabilityStatus?.status ?? "UNKNOWN";
      const reason = data.playabilityStatus?.reason
        ? ` - ${data.playabilityStatus.reason}`
        : "";
      lastError = new Error(`${client.name}: no audio streams (${status}${reason})`);
    } catch (err) {
      lastError = err;
    }
  }

  if (audioStreams.length === 0 && !title) {
    const msg = lastError instanceof Error ? lastError.message : "Unknown error";
    throw new Error(`Failed to resolve stream for ${videoId}: ${msg}`);
  }

  return {
    id: videoId,
    title,
    audioStreams,
    bestAudio: audioStreams[0] || null,
    embedUrl,
  };
}
