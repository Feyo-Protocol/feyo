"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { parseScannedFeyoLink } from "@/lib/payments/scan";

type DetectedCode = { rawValue: string };
type Detector = { detect(video: HTMLVideoElement): Promise<DetectedCode[]> };
type DetectorConstructor = new (options: { formats: string[] }) => Detector;

/** Scanner is inactive until a click and never stores or uploads video frames. */
export function PaymentQrScanner() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const sequenceRef = useRef(0);
  const busyRef = useRef(false);
  const [active, setActive] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [supported, setSupported] = useState<boolean | null>(null);

  const stop = useCallback(() => {
    sequenceRef.current++;
    if (timerRef.current !== null) clearInterval(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) { videoRef.current.pause(); videoRef.current.srcObject = null; }
    busyRef.current = false;
    setActive(false);
  }, []);
  useEffect(() => {
    const detector = (globalThis as typeof globalThis & { BarcodeDetector?: DetectorConstructor }).BarcodeDetector;
    setSupported(typeof detector === "function" && !!navigator.mediaDevices?.getUserMedia);
    return () => stop();
  }, [stop]);

  async function start() {
    const DetectorClass = (globalThis as typeof globalThis & { BarcodeDetector?: DetectorConstructor }).BarcodeDetector;
    if (!DetectorClass || !navigator.mediaDevices?.getUserMedia) {
      setFeedback("This browser cannot scan QR codes. Open the code with your phone's camera app instead.");
      return;
    }
    stop();
    const token = sequenceRef.current;
    setFeedback("Requesting camera permission…");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    } catch (error) {
      if (sequenceRef.current === token)
        setFeedback(error instanceof DOMException && error.name === "NotAllowedError"
          ? "Camera permission was denied. Use your phone's camera app instead."
          : "No usable camera was found. Use your phone's camera app instead.");
      return;
    }
    if (sequenceRef.current !== token) { stream.getTracks().forEach((track) => track.stop()); return; }
    streamRef.current = stream;
    const video = videoRef.current;
    if (!video) { stop(); return; }
    video.srcObject = stream;
    video.playsInline = true;
    try { await video.play(); } catch { stop(); setFeedback("Could not start the camera. Try your phone's camera app."); return; }
    if (sequenceRef.current !== token) { stop(); return; }
    const detector = new DetectorClass({ formats: ["qr_code"] });
    setActive(true);
    setFeedback("Camera on. Point it at a Feyo Testnet request or receipt QR code.");
    timerRef.current = setInterval(async () => {
      if (busyRef.current || sequenceRef.current !== token) return;
      busyRef.current = true;
      try {
        const codes = await detector.detect(video);
        if (sequenceRef.current !== token || !codes.length) return;
        const scanned = codes[0].rawValue;
        const result = parseScannedFeyoLink(scanned, window.location.origin);
        stop();
        if (result.ok) window.location.assign(result.href);
        else setFeedback("Unrecognized QR text (not opened): " + scanned.slice(0, 120));
      } catch {
        if (sequenceRef.current === token) {
          stop();
          setFeedback("QR detection failed. Open the link using your phone's camera app.");
        }
      } finally {
        busyRef.current = false;
      }
    }, 250);
  }
  return <section aria-label="Scan a Feyo QR code">
    <h3>Scan a payment request</h3>
    <p>Scanning only opens the standard review. It never creates, signs or sends a payment.</p>
    <video ref={videoRef} muted aria-label="Live QR camera preview"
      style={{ display: active ? "block" : "none", width: "100%", maxWidth: 350 }} />
    {active ? <button type="button" className="refresh-button" onClick={() => { stop(); setFeedback("Camera stopped."); }}>Stop camera</button>
      : <button type="button" className="refresh-button" onClick={start} disabled={supported === null}>Scan</button>}
    <p role="status">{feedback || (supported === false
      ? "Camera scanning is unsupported here. Your phone's camera app can read Feyo QR codes."
      : "")}</p>
  </section>;
}
