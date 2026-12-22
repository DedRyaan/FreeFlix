import jsQR from "jsqr";
import { Camera, ImagePlus, Loader2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { extractSyncCode } from "../lib/syncCode";

interface QrScannerViewProps {
  onDetected: (code: string) => void;
  onCancel: () => void;
}

export function QrScannerView({ onDetected, onCancel }: QrScannerViewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const detectedRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);

  const [starting, setStarting] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timerId: number | null = null;
    let frameCount = 0;

    const stopStream = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {
            // ignore
          }
        });
        streamRef.current = null;
      }
    };

    const handleRawResult = (raw: string) => {
      if (detectedRef.current) return;
      const code = extractSyncCode(raw);
      if (code.length < 12 || code.length > 128) {
        setError("That QR code isn't a valid FreeFlix sync code.");
        return;
      }
      detectedRef.current = true;
      try {
        navigator.vibrate?.(40);
      } catch {
        // ignore
      }
      stopStream();
      onDetected(raw);
    };

    const scanLoop = () => {
      if (cancelled || detectedRef.current) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && video.readyState >= video.HAVE_CURRENT_DATA && video.videoWidth > 0) {
        const scale = Math.min(1, 640 / video.videoWidth);
        const w = Math.max(1, Math.round(video.videoWidth * scale));
        const h = Math.max(1, Math.round(video.videoHeight * scale));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, w, h);
          const imageData = ctx.getImageData(0, 0, w, h);
          frameCount += 1;
          const result = jsQR(imageData.data, w, h, {
            inversionAttempts: frameCount % 4 === 0 ? "attemptBoth" : "dontInvert",
          });
          if (result?.data) {
            handleRawResult(result.data);
            return;
          }
        }
      }
      timerId = window.setTimeout(scanLoop, 120);
    };

    const startCamera = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setStarting(false);
        setError("Live camera isn't available here. Upload a QR screenshot below instead.");
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setStarting(false);
        setError(null);
        scanLoop();
      } catch (err: unknown) {
        if (cancelled) return;
        setStarting(false);
        const name =
          typeof err === "object" && err !== null && "name" in err
            ? String((err as { name: unknown }).name)
            : "";
        if (name === "NotAllowedError" || name === "PermissionDeniedError") {
          setError(
            "Camera permission denied. Allow Camera in app settings, or pick a QR image below."
          );
        } else {
          setError(
            "Could not open camera on this device. Try picking a QR image below or entering the word code."
          );
        }
      }
    };

    startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [onDetected]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = canvasRef.current || document.createElement("canvas");
        const scale = Math.min(1, 1024 / Math.max(img.width, img.height, 1));
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const result = jsQR(data.data, canvas.width, canvas.height, {
          inversionAttempts: "attemptBoth",
        });
        if (!result?.data) {
          setError("No QR code found in that image. Try a clearer photo or screenshot.");
          return;
        }
        const code = extractSyncCode(result.data);
        if (code.length < 12 || code.length > 128) {
          setError("That QR code isn't a valid FreeFlix sync code.");
          return;
        }
        detectedRef.current = true;
        onDetected(result.data);
      };
      img.onerror = () => setError("Could not read that image.");
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-bold text-white flex items-center gap-2">
          <Camera className="w-4 h-4 text-[#E50914]" />
          Scan FreeFlix QR Code
        </p>
        <button
          type="button"
          onClick={onCancel}
          className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/8 hover:bg-white/15 text-xs font-medium text-[#F0F0F0] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
          <span>Back</span>
        </button>
      </div>

      <div className="relative w-full aspect-square max-h-[320px] rounded-xl overflow-hidden bg-black border border-[var(--ff-border-strong)] flex items-center justify-center">
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className={`w-full h-full object-cover ${starting || error ? "opacity-25" : "opacity-100"}`}
        />

        {/* Viewfinder corner frame */}
        {!error && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="relative w-52 h-52 sm:w-56 sm:h-56">
              <span className="absolute top-0 left-0 w-7 h-7 border-t-4 border-l-4 border-[#E50914] rounded-tl-xl" />
              <span className="absolute top-0 right-0 w-7 h-7 border-t-4 border-r-4 border-[#E50914] rounded-tr-xl" />
              <span className="absolute bottom-0 left-0 w-7 h-7 border-b-4 border-l-4 border-[#E50914] rounded-bl-xl" />
              <span className="absolute bottom-0 right-0 w-7 h-7 border-b-4 border-r-4 border-[#E50914] rounded-br-xl" />
            </div>
          </div>
        )}

        {starting && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-[#F0F0F0] bg-black/45">
            <Loader2 className="w-6 h-6 animate-spin text-[#E50914]" />
            <p className="text-xs font-medium">Opening camera...</p>
          </div>
        )}

        <canvas ref={canvasRef} className="hidden" />
      </div>

      <p className="text-xs text-[#A3A3A3] text-center">
        Point at the QR code shown inside <span className="text-white font-medium">Sync</span> on your other device.
      </p>

      {error && (
        <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-xl px-3 py-2 text-center">
          {error}
        </p>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={handleFileChange}
        className="hidden"
      />
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/8 hover:bg-white/15 border border-[var(--ff-border-strong)] text-xs font-semibold text-[#FFFFFF] cursor-pointer"
      >
        <ImagePlus className="w-4 h-4 text-[#E50914]" />
        <span>Pick QR Image / Screenshot</span>
      </button>
    </div>
  );
}
