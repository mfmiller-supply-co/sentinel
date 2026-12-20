import { useCallback, useEffect, useRef, useState } from "react";

interface ManagedMediaSourceWindow extends Window {
    ManagedMediaSource?: typeof MediaSource;
}

type ExtendedVideoElement = HTMLVideoElement & {
    preservesPitch?: boolean;
};

export type LiveTransportMode = "connecting" | "h264" | "mjpeg";

export interface LiveStreamTelemetry {
    latencyMs: number;
    fps: number;
    kbps: number;
    width: number;
    height: number;
}

function getMseConstructor(): typeof MediaSource | undefined {
    if (typeof window === "undefined") return undefined;
    const win = window as ManagedMediaSourceWindow;
    return win.ManagedMediaSource ?? (typeof MediaSource !== "undefined" ? MediaSource : undefined);
}

function concatChunks(chunks: Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer> {
    const first = chunks[0];
    if (chunks.length === 1 && first) return first;
    let total = 0;
    for (const c of chunks) total += c.byteLength;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
        merged.set(c, offset);
        offset += c.byteLength;
    }
    return merged;
}

/**
 * Single isolated hardware-decoded H.264 + AAC live video slot.
 *
 * Uses a sub-second playout cushion (~110ms target), coalesced GOP + queue appends,
 * and smooth `playbackRate` gliding (0.96x–1.15x) so live playback locks right onto
 * the real-time camera edge without stalls or micro-freezes.
 */
function H264LiveSlot({
    cameraId,
    lens = "main",
    alt,
    muted,
    active,
    fit = "contain",
    onFrameReady,
    onStalled,
    onFatalError,
    onVideoMount,
    onTelemetry,
}: {
    cameraId: string;
    lens?: "main" | "package";
    alt: string;
    muted: boolean;
    active: boolean;
    fit?: "contain" | "cover";
    onFrameReady: () => void;
    onStalled: () => void;
    onFatalError: () => void;
    onVideoMount: (el: HTMLVideoElement | null) => void;
    onTelemetry?: (t: LiveStreamTelemetry) => void;
}) {
    const videoRef = useRef<ExtendedVideoElement | null>(null);
    const callbacksRef = useRef({ onFrameReady, onStalled, onFatalError, onVideoMount, onTelemetry });
    useEffect(() => {
        callbacksRef.current = { onFrameReady, onStalled, onFatalError, onVideoMount, onTelemetry };
    });

    useEffect(() => {
        const video = videoRef.current;
        if (!video) return;
        video.muted = !active || muted;
        if (active) {
            callbacksRef.current.onVideoMount(video);
        }
    }, [active, muted]);

    useEffect(() => {
        const MseCtor = getMseConstructor();
        if (!MseCtor) {
            callbacksRef.current.onFatalError();
            return;
        }

        const win = window as ManagedMediaSourceWindow;
        let disposed = false;
        let ws: WebSocket | null = null;
        let ms: MediaSource | null = null;
        let sb: SourceBuffer | null = null;
        let objectUrl: string | null = null;
        let hasSignaledReady = false;
        let firstFragmentAt = 0;
        let lastFrameAdvanceAt = Date.now();
        let lastObservedTime = -1;
        let vfcHandle: number | null = null;
        let bytesWindow = 0;
        let lastStatsAt = Date.now();
        let lastFramesTotal = 0;
        let initSegment: Uint8Array<ArrayBuffer> | null = null;
        let initAppended = false;
        let receivedLiveMarker = false;
        const queue: Uint8Array<ArrayBuffer>[] = [];

        const TARGET_LATENCY_S = lens === "package" ? 0.06 : 0.11;
        const HARD_SEEK_S = lens === "package" ? 1.2 : 0.7;
        const STALL_THRESHOLD_MS = lens === "package" ? 8_500 : 5_500;

        const fail = () => {
            if (disposed) return;
            if (!hasSignaledReady) {
                callbacksRef.current.onFatalError();
            } else {
                callbacksRef.current.onStalled();
            }
        };

        const startupTimeout = window.setTimeout(
            () => {
                if (!disposed && !hasSignaledReady) {
                    callbacksRef.current.onFatalError();
                }
            },
            lens === "package" ? 9_000 : 7_500,
        );

        // Background stall watchdog + live stream telemetry sampler (latency / FPS / bitrate)
        const stallWatchdog = window.setInterval(() => {
            if (disposed || !hasSignaledReady) return;
            // Browsers intentionally throttle hidden video frames; pause stall detection while backgrounded.
            if (typeof document !== "undefined" && document.visibilityState === "hidden") {
                lastFrameAdvanceAt = Date.now();
                return;
            }
            const video = videoRef.current;
            if (!video) return;
            if (video.currentTime !== lastObservedTime) {
                lastObservedTime = video.currentTime;
                lastFrameAdvanceAt = Date.now();
            } else if (Date.now() - lastFrameAdvanceAt > STALL_THRESHOLD_MS) {
                lastFrameAdvanceAt = Date.now();
                callbacksRef.current.onStalled();
            }

            const now = Date.now();
            const dtMs = now - lastStatsAt;
            if (dtMs >= 1_400 && callbacksRef.current.onTelemetry) {
                const qual =
                    typeof video.getVideoPlaybackQuality === "function"
                        ? video.getVideoPlaybackQuality()
                        : null;
                const totalFrames = qual?.totalVideoFrames ?? 0;
                const fps =
                    totalFrames >= lastFramesTotal && dtMs > 0
                        ? Math.round(((totalFrames - lastFramesTotal) * 1000) / dtMs)
                        : 0;
                lastFramesTotal = totalFrames;
                const kbps = Math.round((bytesWindow * 8) / dtMs);
                bytesWindow = 0;
                lastStatsAt = now;
                let latencyMs = 0;
                if (video.buffered.length > 0) {
                    const end = video.buffered.end(video.buffered.length - 1);
                    latencyMs = Math.max(0, Math.round((end - video.currentTime) * 1000));
                }
                callbacksRef.current.onTelemetry({
                    latencyMs,
                    fps,
                    kbps,
                    width: video.videoWidth || 0,
                    height: video.videoHeight || 0,
                });
            }
        }, 900);

        const signalDecodedFrame = () => {
            if (disposed || hasSignaledReady) return;
            hasSignaledReady = true;
            lastFrameAdvanceAt = Date.now();
            window.clearTimeout(startupTimeout);
            callbacksRef.current.onFrameReady();
        };

        const cleanupMedia = () => {
            if (ws) {
                ws.onopen = null;
                ws.onmessage = null;
                ws.onerror = null;
                ws.onclose = null;
                if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
                    ws.close();
                }
                ws = null;
            }
            const video = videoRef.current;
            if (video) {
                if (vfcHandle !== null && video.cancelVideoFrameCallback) {
                    video.cancelVideoFrameCallback(vfcHandle);
                    vfcHandle = null;
                }
                try {
                    video.pause();
                    video.srcObject = null;
                    video.removeAttribute("src");
                    video.load();
                } catch {
                    // ignore teardown error
                }
            }
            if (objectUrl) {
                URL.revokeObjectURL(objectUrl);
                objectUrl = null;
            }
            sb = null;
            ms = null;
            initSegment = null;
            initAppended = false;
            queue.length = 0;
        };

        const glideLiveEdge = () => {
            const video = videoRef.current;
            if (!video || video.buffered.length === 0) return;

            // Always anchor to the LATEST contiguous buffered range so seeks can never land
            // inside a discontinuity gap between two MSE TimeRanges.
            const lastRangeIdx = video.buffered.length - 1;
            const rangeStart = video.buffered.start(lastRangeIdx);
            const end = video.buffered.end(lastRangeIdx);

            // Wait for the coalesced GOP burst + "live" marker (or 180ms max fallback) so
            // playback launches directly at the true live edge (`end - 110ms`), never seconds behind.
            if (!hasSignaledReady) {
                const waitedMs = firstFragmentAt ? Date.now() - firstFragmentAt : 0;
                if (!receivedLiveMarker && waitedMs < 180) {
                    return;
                }
                if (queue.length > 0 && waitedMs < 180) {
                    return;
                }
                try {
                    video.currentTime = Math.max(rangeStart, end - TARGET_LATENCY_S);
                } catch {
                    // ignore before metadata
                }
                video.playbackRate = 1.0;
                if (video.paused) {
                    void video.play().catch(() => {});
                }
                return;
            }

            const latency = end - video.currentTime;

            // Snap straight back to the live edge if we ever drift past HARD_SEEK_S or fall behind rangeStart
            if (latency > HARD_SEEK_S || video.currentTime < rangeStart) {
                try {
                    video.currentTime = Math.max(rangeStart, end - TARGET_LATENCY_S);
                } catch {
                    // ignore
                }
                video.playbackRate = 1.0;
            } else if (latency > 0.34) {
                // Fast, imperceptible catch-up (zero jump, zero freeze)
                video.preservesPitch = true;
                video.playbackRate = 1.15;
            } else if (latency > 0.21) {
                video.preservesPitch = true;
                video.playbackRate = 1.06;
            } else if (latency < 0.045) {
                // Micro-cushion protection so playhead doesn't starve between 30–40ms packets
                video.preservesPitch = true;
                video.playbackRate = 0.96;
            } else if (video.playbackRate !== 1.0) {
                video.playbackRate = 1.0;
            }

            if (video.paused && latency > 0.05) {
                void video.play().catch(() => {});
            }
        };

        const pumpQueue = () => {
            if (disposed || !sb || !ms || ms.readyState !== "open" || sb.updating) return;

            const video = videoRef.current;
            if (video && video.buffered.length > 0) {
                const start = video.buffered.start(0);
                const end = video.buffered.end(video.buffered.length - 1);
                // Only evict buffer safely >= 10s behind the active playhead so decoder GOP never stalls
                const safeRemoveEnd = Math.min(video.currentTime - 10, end - 14);
                if (end - start > 26 && safeRemoveEnd - start > 8) {
                    try {
                        sb.remove(start, safeRemoveEnd);
                        return;
                    } catch {
                        // ignore eviction race
                    }
                }
            }

            if (!initAppended) {
                if (!initSegment) return;
                initAppended = true;
                try {
                    sb.appendBuffer(initSegment);
                } catch {
                    fail();
                }
                return;
            }

            if (queue.length === 0) return;
            // Coalesce all pending fragments into ONE appendBuffer() IPC call so 30ms chunks
            // never accumulate MSE updateend backlog on Safari or Chrome.
            const batch = queue.splice(0, queue.length);
            const merged = concatChunks(batch);
            try {
                sb.appendBuffer(merged);
            } catch (err) {
                if (err instanceof DOMException && err.name === "QuotaExceededError") {
                    if (video && video.buffered.length > 0) {
                        const start = video.buffered.start(0);
                        const safeEnd = Math.max(start, video.currentTime - 3);
                        if (safeEnd > start + 1) {
                            try {
                                sb.remove(start, safeEnd);
                                queue.unshift(merged);
                                return;
                            } catch {
                                // ignore
                            }
                        }
                    }
                }
                fail();
            }
        };

        const attachMediaSource = (mime: string) => {
            const video = videoRef.current;
            if (!video || disposed) return;
            if (!MseCtor.isTypeSupported(mime)) {
                callbacksRef.current.onFatalError();
                return;
            }

            const source = new MseCtor();
            ms = source;

            const isManaged = Boolean(win.ManagedMediaSource && source instanceof win.ManagedMediaSource);
            if (isManaged) {
                video.disableRemotePlayback = true;
            }

            source.addEventListener("sourceopen", () => {
                if (disposed || !ms || ms.readyState !== "open") return;
                try {
                    const buffer = ms.addSourceBuffer(mime);
                    buffer.mode = "segments";
                    buffer.addEventListener("updateend", () => {
                        glideLiveEdge();
                        pumpQueue();
                    });
                    buffer.addEventListener("error", () => {
                        fail();
                    });
                    sb = buffer;
                    pumpQueue();
                } catch {
                    fail();
                }
            });

            if (isManaged && "srcObject" in video) {
                try {
                    (video as unknown as { srcObject: MediaSource | null }).srcObject = source;
                } catch {
                    objectUrl = URL.createObjectURL(source);
                    video.src = objectUrl;
                }
            } else {
                objectUrl = URL.createObjectURL(source);
                video.src = objectUrl;
            }
        };

        const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
        const lensQuery = lens === "package" ? "?lens=package" : "";
        const wsUrl = `${wsProto}//${window.location.host}/api/v1/resources/${encodeURIComponent(cameraId)}/live-ws${lensQuery}`;

        const socket = new WebSocket(wsUrl);
        socket.binaryType = "arraybuffer";
        ws = socket;

        socket.onmessage = (event: MessageEvent) => {
            if (disposed) return;
            if (typeof event.data === "string") {
                try {
                    const msg = JSON.parse(event.data) as { type?: string; mime?: string };
                    if (msg.type === "init" && msg.mime) {
                        attachMediaSource(msg.mime);
                    } else if (msg.type === "live") {
                        receivedLiveMarker = true;
                        if (sb && !sb.updating) {
                            glideLiveEdge();
                            pumpQueue();
                        }
                    } else if (msg.type === "reset") {
                        // Server worker auto-healed with a fresh ftyp+moov init segment;
                        // silently crossfade onto a fresh standby slot with zero black flash.
                        callbacksRef.current.onStalled();
                    } else if (msg.type === "error") {
                        fail();
                    }
                } catch {
                    // ignore malformed control message
                }
                return;
            }
            if (event.data instanceof ArrayBuffer) {
                bytesWindow += event.data.byteLength;
                const chunk = new Uint8Array(event.data);
                if (!initSegment) {
                    // First binary message from sentinel camera_hub is ALWAYS the ftyp+moov init segment.
                    // Never drop it when trimming backlog!
                    initSegment = chunk;
                    pumpQueue();
                    return;
                }
                if (firstFragmentAt === 0) {
                    firstFragmentAt = Date.now();
                }
                // Never slice mid-GOP out of the queue (would corrupt H.264 decoding);
                // if browser fell far behind, trigger clean standby-slot crossfade instead.
                if (queue.length > 240) {
                    queue.length = 0;
                    fail();
                    return;
                }
                queue.push(chunk);
                pumpQueue();
            }
        };

        socket.onerror = () => {
            fail();
        };

        socket.onclose = () => {
            if (!disposed) {
                fail();
            }
        };

        const video = videoRef.current;
        const onPlaying = () => {
            if (disposed || !video) return;
            // Reveal immediately once a decoded frame is ready in the compositor
            if (lens === "package" || video.readyState >= 2) {
                signalDecodedFrame();
                return;
            }
            if (video.requestVideoFrameCallback) {
                vfcHandle = video.requestVideoFrameCallback(() => {
                    vfcHandle = null;
                    signalDecodedFrame();
                });
            } else {
                signalDecodedFrame();
            }
        };
        const onLoadedData = () => {
            if (disposed || !video) return;
            if (video.paused) {
                void video.play().catch(() => {});
            }
            if (lens === "package" || receivedLiveMarker) {
                signalDecodedFrame();
            }
        };
        video?.addEventListener("playing", onPlaying);
        video?.addEventListener("loadeddata", onLoadedData);
        video?.addEventListener("canplay", onLoadedData);

        // Instant wake recovery when returning to tab / unlocking iPhone PWA or regaining Wi-Fi
        const handleWake = () => {
            if (disposed) return;
            if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
            lastFrameAdvanceAt = Date.now();
            if (!ws || ws.readyState !== WebSocket.OPEN) {
                fail();
                return;
            }
            const vid = videoRef.current;
            if (vid && vid.buffered.length > 0) {
                const lastIdx = vid.buffered.length - 1;
                const rangeStart = vid.buffered.start(lastIdx);
                const end = vid.buffered.end(lastIdx);
                if (end - vid.currentTime > 0.6 || vid.currentTime < rangeStart) {
                    try {
                        vid.currentTime = Math.max(rangeStart, end - TARGET_LATENCY_S);
                    } catch {
                        // ignore seek race
                    }
                }
                vid.playbackRate = 1.0;
                if (vid.paused) {
                    void vid.play().catch(() => {
                        fail();
                    });
                }
            }
        };
        document.addEventListener("visibilitychange", handleWake);
        window.addEventListener("online", handleWake);

        return () => {
            disposed = true;
            window.clearTimeout(startupTimeout);
            window.clearInterval(stallWatchdog);
            document.removeEventListener("visibilitychange", handleWake);
            window.removeEventListener("online", handleWake);
            video?.removeEventListener("playing", onPlaying);
            video?.removeEventListener("loadeddata", onLoadedData);
            video?.removeEventListener("canplay", onLoadedData);
            cleanupMedia();
        };
    }, [cameraId, lens]);

    return (
        <video
            ref={videoRef}
            aria-label={alt}
            autoPlay
            muted={!active || muted}
            playsInline
            controls={false}
            className={`absolute inset-0 h-full w-full ${
                fit === "cover" ? "object-cover" : "object-contain"
            } transition-opacity duration-150 ease-out ${
                active ? "z-10 opacity-100" : "pointer-events-none z-0 opacity-0"
            }`}
        />
    );
}

/**
 * Dual-slot zero-freeze hardware H.264 + AAC live camera player with Liquid-Glass
 * veil reveal.
 *
 * - On initial open: renders the instant RAM poster behind a frosted Liquid-Glass
 *   veil that smoothly dissolves over 650ms once live H.264 frames are painting.
 * - On any stall or network hiccup: keeps the live frame visible and pre-buffers a
 *   fresh stream silently in the secondary background slot, then crossfades cleanly
 *   with zero black flash or frozen UI.
 */
export function LiveCameraPlayer({
    cameraId,
    lens = "main",
    alt,
    muted,
    fallbackQuality,
    fit = "contain",
    compact = false,
    paused = false,
    autoPauseOffscreen = false,
    onTransportChange,
    onReady,
    onVideoElement,
    onTelemetry,
}: {
    cameraId: string;
    lens?: "main" | "package";
    alt: string;
    muted: boolean;
    fallbackQuality: "mobile" | "hd";
    fit?: "contain" | "cover";
    compact?: boolean;
    paused?: boolean;
    autoPauseOffscreen?: boolean;
    onTransportChange?: (mode: LiveTransportMode) => void;
    onReady?: () => void;
    onVideoElement?: (el: HTMLVideoElement | null) => void;
    onTelemetry?: (t: LiveStreamTelemetry) => void;
}) {
    const [useFallbackMjpeg, setUseFallbackMjpeg] = useState(() => !getMseConstructor());
    const [activeSlotId, setActiveSlotId] = useState<number>(1);
    const [standbySlotId, setStandbySlotId] = useState<number | null>(null);
    const [firstFramePainted, setFirstFramePainted] = useState(false);
    const [mjpegReady, setMjpegReady] = useState(false);
    const [mjpegNonce, setMjpegNonce] = useState(0);
    const [isInView, setIsInView] = useState(
        () => !autoPauseOffscreen || typeof IntersectionObserver === "undefined",
    );
    const observerRef = useRef<HTMLDivElement | null>(null);
    const nextSlotIdRef = useRef(2);
    const lastRecoveryRef = useRef(0);
    const initialRetryCountRef = useRef(0);

    const onTransportRef = useRef(onTransportChange);
    const onReadyRef = useRef(onReady);
    const onVideoElementRef = useRef(onVideoElement);
    const onTelemetryRef = useRef(onTelemetry);
    useEffect(() => {
        onTransportRef.current = onTransportChange;
        onReadyRef.current = onReady;
        onVideoElementRef.current = onVideoElement;
        onTelemetryRef.current = onTelemetry;
    });

    useEffect(() => {
        if (!autoPauseOffscreen || typeof IntersectionObserver === "undefined") {
            return;
        }
        const node = observerRef.current;
        if (!node) return;
        const obs = new IntersectionObserver(
            (entries) => {
                const entry = entries[0];
                if (entry) {
                    setIsInView(entry.isIntersecting);
                }
            },
            { rootMargin: "120px" },
        );
        obs.observe(node);
        return () => obs.disconnect();
    }, [autoPauseOffscreen]);

    const effectivelyPaused = paused || (autoPauseOffscreen && !isInView);

    useEffect(() => {
        if (effectivelyPaused) return;
        if (useFallbackMjpeg) {
            onTransportRef.current?.("mjpeg");
            onVideoElementRef.current?.(null);
        } else {
            onTransportRef.current?.(firstFramePainted ? "h264" : "connecting");
        }
    }, [effectivelyPaused, firstFramePainted, useFallbackMjpeg]);

    // Trigger invisible background re-buffering in the standby slot (throttled to >= 5s)
    const scheduleBackgroundRecovery = useCallback(() => {
        const now = Date.now();
        if (now - lastRecoveryRef.current < 5_000) return;
        lastRecoveryRef.current = now;
        setStandbySlotId((existing) => {
            if (existing !== null) return existing;
            const id = nextSlotIdRef.current++;
            return id;
        });
    }, []);

    const handleActiveReady = useCallback(() => {
        initialRetryCountRef.current = 0;
        setFirstFramePainted(true);
        onTransportRef.current?.("h264");
        onReadyRef.current?.();
    }, []);

    const handleStandbyReady = useCallback((readyId: number) => {
        // Atomic crossfade swap: promote freshly buffered background slot to active
        initialRetryCountRef.current = 0;
        setActiveSlotId(readyId);
        setStandbySlotId(null);
        setFirstFramePainted(true);
        onTransportRef.current?.("h264");
        onReadyRef.current?.();
    }, []);

    const handleFatalError = useCallback(() => {
        if (!firstFramePainted) {
            // Give initial H.264 startup one clean fast retry before downgrading to MJPEG
            if (initialRetryCountRef.current < 1 && getMseConstructor()) {
                initialRetryCountRef.current += 1;
                window.setTimeout(() => {
                    setActiveSlotId(nextSlotIdRef.current++);
                }, 1_200);
                return;
            }
            setUseFallbackMjpeg(true);
        } else {
            scheduleBackgroundRecovery();
        }
    }, [firstFramePainted, scheduleBackgroundRecovery]);

    // If a transient hiccup forced MJPEG fallback on an MSE-capable browser, automatically
    // attempt upgrading back to hardware H.264 on wake/online or after 30s.
    useEffect(() => {
        if (!useFallbackMjpeg || effectivelyPaused || !getMseConstructor()) return;
        const tryUpgradeH264 = () => {
            if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
            initialRetryCountRef.current = 0;
            setFirstFramePainted(false);
            setActiveSlotId(nextSlotIdRef.current++);
            setUseFallbackMjpeg(false);
        };
        const timer = window.setTimeout(tryUpgradeH264, 30_000);
        document.addEventListener("visibilitychange", tryUpgradeH264);
        window.addEventListener("online", tryUpgradeH264);
        return () => {
            window.clearTimeout(timer);
            document.removeEventListener("visibilitychange", tryUpgradeH264);
            window.removeEventListener("online", tryUpgradeH264);
        };
    }, [useFallbackMjpeg, effectivelyPaused]);

    const handleVideoMount = useCallback((el: HTMLVideoElement | null) => {
        onVideoElementRef.current?.(el);
    }, []);

    const handleTelemetry = useCallback((t: LiveStreamTelemetry) => {
        onTelemetryRef.current?.(t);
    }, []);

    const isClear = !effectivelyPaused && (useFallbackMjpeg ? mjpegReady : firstFramePainted);
    const isBackgroundSyncing =
        !effectivelyPaused && !useFallbackMjpeg && firstFramePainted && standbySlotId !== null;

    return (
        <div ref={observerRef} className="pointer-events-none absolute inset-0">
            {!effectivelyPaused &&
                (useFallbackMjpeg ? (
                    <img
                        key={`${cameraId}-${lens}-${fallbackQuality}-${mjpegNonce}`}
                        src={`/api/v1/resources/${encodeURIComponent(cameraId)}/stream?quality=${fallbackQuality}${lens === "package" ? "&lens=package" : ""}${mjpegNonce > 0 ? `&r=${mjpegNonce}` : ""}`}
                        alt={alt}
                        draggable={false}
                        onLoad={() => {
                            setMjpegReady(true);
                            onReadyRef.current?.();
                        }}
                        onError={() => {
                            setMjpegReady(false);
                            window.setTimeout(() => {
                                setMjpegNonce((n) => n + 1);
                            }, 3_500);
                        }}
                        className={`absolute inset-0 z-10 h-full w-full ${
                            fit === "cover" ? "object-cover" : "object-contain"
                        } transition-opacity duration-500 ease-out ${mjpegReady ? "opacity-100" : "opacity-0"}`}
                    />
                ) : (
                    <>
                        <H264LiveSlot
                            key={`${activeSlotId}-${lens}`}
                            cameraId={cameraId}
                            lens={lens}
                            alt={alt}
                            muted={muted}
                            active={firstFramePainted}
                            fit={fit}
                            onFrameReady={handleActiveReady}
                            onStalled={scheduleBackgroundRecovery}
                            onFatalError={handleFatalError}
                            onVideoMount={handleVideoMount}
                            onTelemetry={handleTelemetry}
                        />
                        {standbySlotId !== null && (
                            <H264LiveSlot
                                key={`${standbySlotId}-${lens}`}
                                cameraId={cameraId}
                                lens={lens}
                                alt={alt}
                                muted
                                active={false}
                                fit={fit}
                                onFrameReady={() => handleStandbyReady(standbySlotId)}
                                onStalled={() => setStandbySlotId(null)}
                                onFatalError={() => setStandbySlotId(null)}
                                onVideoMount={() => {}}
                            />
                        )}
                    </>
                ))}

            {/* Liquid-Glass Frosted Veil (skipped in compact grid mode so poster smoothly morphs into 30fps video) */}
            {!compact && !effectivelyPaused && (
                <div
                    aria-hidden={isClear}
                    data-clear={isClear ? "true" : "false"}
                    className="sentinel-glass-veil pointer-events-none absolute inset-0 z-20 flex items-center justify-center overflow-hidden"
                >
                    <div className="sentinel-glass-sheen absolute inset-y-0 left-0 w-1/2" />
                    <div className="sentinel-canvas-hud relative flex items-center gap-2.5 rounded-full px-4 py-2 text-[13px] font-medium text-[var(--text-primary)]">
                        <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]" />
                        <span>{useFallbackMjpeg ? "Loading live feed…" : "Connecting · H.264"}</span>
                    </div>
                </div>
            )}

            {/* Subtle unobtrusive background re-sync indicator */}
            {!compact && isBackgroundSyncing && (
                <div className="sentinel-canvas-hud pointer-events-none absolute right-4 bottom-4 z-30 flex items-center gap-2 rounded-full px-3 py-1 text-[11.5px] font-medium text-[var(--text-primary)]">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--status-warn)]" />
                    <span>Syncing live edge</span>
                </div>
            )}
        </div>
    );
}
