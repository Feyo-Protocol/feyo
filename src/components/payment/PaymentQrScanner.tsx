"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { parseScannedFeyoLink } from "@/lib/payments/scan";

type DetectedCode = { rawValue: string };
type Detector = { detect(video: HTMLVideoElement): Promise<DetectedCode[]> };
type DetectorConstructor = { new(options: {formats:string[]}): Detector; getSupportedFormats?: () => Promise<string[]> };
function stopTracks(stream: MediaStream | null) { stream?.getTracks().forEach(track => { if (track.readyState !== "ended") track.stop(); }); }

/** No camera request before a click; frames are never persisted or uploaded. */
export function PaymentQrScanner() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const sequenceRef = useRef(0);
  const busyRef = useRef(false);
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [feedback, setFeedback] = useState("");
  const stop = useCallback((update = true) => {
    sequenceRef.current++;
    if (timerRef.current !== null) clearInterval(timerRef.current);
    timerRef.current = null;
    stopTracks(streamRef.current); streamRef.current = null;
    if (videoRef.current) { videoRef.current.pause(); videoRef.current.srcObject = null; }
    busyRef.current = false;
    if (update) { setActive(false); setStarting(false); }
  }, []);
  useEffect(() => {
    const hide = () => { stop(); setFeedback("Camera stopped."); };
    const visibility = () => { if (document.hidden) hide(); };
    window.addEventListener("pagehide",hide); document.addEventListener("visibilitychange",visibility);
    return () => { window.removeEventListener("pagehide",hide); document.removeEventListener("visibilitychange",visibility); stop(false); };
  },[stop]);
  async function start() {
    const DetectorClass = (globalThis as typeof globalThis & {BarcodeDetector?:DetectorConstructor}).BarcodeDetector;
    if (!DetectorClass || !navigator.mediaDevices?.getUserMedia) {
      setFeedback("This browser cannot scan QR codes. Open the code with your phone's camera app instead."); return;
    }
    stop(); const token = sequenceRef.current; setStarting(true); setFeedback("Requesting camera permission…");
    try {
      if (DetectorClass.getSupportedFormats && !(await DetectorClass.getSupportedFormats()).includes("qr_code")) throw Error("QR format unavailable");
      if (sequenceRef.current !== token) return;
      const stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"}},audio:false});
      if (sequenceRef.current !== token) { stopTracks(stream); return; }
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) throw Error("Preview unavailable");
      video.srcObject = stream; video.playsInline = true; await video.play();
      if (sequenceRef.current !== token) return;
      // Detector construction can throw even when the API exists. Cleanup covers it.
      const detector = new DetectorClass({formats:["qr_code"]});
      setStarting(false); setActive(true); setFeedback("Camera on. Point it at a Feyo Testnet request or receipt QR code.");
      timerRef.current = setInterval(async () => {
        if (busyRef.current || sequenceRef.current !== token) return;
        busyRef.current = true;
        try {
          const codes = await detector.detect(video);
          if (sequenceRef.current !== token || !codes.length) return;
          const scanned = codes[0].rawValue, result = parseScannedFeyoLink(scanned,window.location.origin);
          stop();
          if (result.ok) window.location.assign(result.href);
          else setFeedback("Unrecognized QR text (not opened): " + scanned.slice(0,120));
        } catch {
          if (sequenceRef.current === token) { stop(); setFeedback("QR detection failed. Open the link using your phone's camera app."); }
        } finally { if (sequenceRef.current === token) busyRef.current = false; }
      },250);
    } catch (error) {
      if (sequenceRef.current !== token) return;
      stop();
      setFeedback(error instanceof DOMException && error.name === "NotAllowedError" ? "Camera permission was denied. Use your phone's camera app instead."
        : error instanceof DOMException && error.name === "NotFoundError" ? "No usable camera was found. Use your phone's camera app instead."
        : "Could not start QR scanning. Camera stopped; try your phone's camera app.");
    }
  }
  return <section aria-label="Scan a Feyo QR code"><h3>Scan a payment request</h3>
    <p>Scanning only opens the standard review. It never creates, signs or sends a payment.</p>
    <video ref={videoRef} muted aria-label="Live QR camera preview" style={{display:active?"block":"none",width:"100%",maxWidth:350}} />
    {active || starting ? <button type="button" className="refresh-button" onClick={() => {stop();setFeedback("Camera stopped.");}}>Stop camera</button>
      : <button type="button" className="refresh-button" onClick={() => void start()}>Scan</button>}
    {feedback && <p role="status">{feedback}</p>}
  </section>;
}
