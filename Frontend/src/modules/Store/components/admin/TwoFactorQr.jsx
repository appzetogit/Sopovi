import { useEffect, useState } from "react";
import QRCode from "qrcode";

// QR code for an authenticator app, with the key to type in by hand as a fallback.
export default function TwoFactorQr({ otpauthUrl, secret }) {
  const [src, setSrc] = useState("");

  useEffect(() => {
    let live = true;
    if (!otpauthUrl) return undefined;
    QRCode.toDataURL(otpauthUrl, { width: 200, margin: 1 })
      .then((url) => live && setSrc(url))
      .catch(() => live && setSrc(""));
    return () => {
      live = false;
    };
  }, [otpauthUrl]);

  const grouped = String(secret || "").replace(/(.{4})/g, "$1 ").trim();

  return (
    <div className="space-y-3 text-sm text-slate-700">
      <ol className="list-decimal pl-5 space-y-1">
        <li>Open an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, Authy…).</li>
        <li>Delete any older “Sopovi Admin” entry in the app; its codes won't work.</li>
        <li>Scan this QR code, or type the key below.</li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      <div className="flex flex-col items-center gap-2">
        {src ? <img src={src} alt="QR code for your authenticator app" className="w-48 h-48 border rounded-lg" /> : null}
        <code className="text-xs bg-slate-100 rounded px-2 py-1 select-all break-all text-center">{grouped}</code>
        {otpauthUrl ? (
          <a href={otpauthUrl} className="text-xs text-indigo-600 underline sm:hidden">
            Open in authenticator app
          </a>
        ) : null}
      </div>
    </div>
  );
}

export function BackupCodes({ codes = [] }) {
  if (!codes.length) return null;
  const copy = () => navigator.clipboard?.writeText(codes.join("\n")).catch(() => {});
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2">
      <p className="text-sm font-semibold text-amber-900">Save these backup codes now</p>
      <p className="text-xs text-amber-800">
        Each one signs you in once if you lose your phone. They won't be shown again.
      </p>
      <div className="grid grid-cols-2 gap-1 font-mono text-sm text-slate-900">
        {codes.map((c) => (
          <span key={c}>{c}</span>
        ))}
      </div>
      <button type="button" onClick={copy} className="text-xs px-2 py-1 rounded border border-amber-400 bg-white">
        Copy codes
      </button>
    </div>
  );
}
