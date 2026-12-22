"use client";
import { useMemo } from "react";
import { encodeQr } from "../../lib/payments/qr";

/** Offline QR: quiet zone included; svg never fetches an image or stores its payload. */
export function PaymentQr({ value, label }: { value: string; label: string }) {
  const matrix = useMemo(() => encodeQr(value), [value]);
  const side = matrix.length + 8;
  return <svg role="img" aria-label={label} width={260} height={260}
    viewBox={`0 0 ${side} ${side}`} style={{ maxWidth: "100%", height: "auto", background: "#fff", color: "#000" }}>
    <rect width={side} height={side} fill="#fff" />
    {matrix.map((row, y) => row.map((dark, x) =>
      dark ? <rect key={`${x}-${y}`} x={x + 4} y={y + 4} width={1} height={1} fill="#000" /> : null
    ))}
  </svg>;
}
