import Link from "next/link";

export function BrandMark({ light = false }: { light?: boolean }) {
  return (
    <Link href="/" className={`brand-mark${light ? " brand-mark-light" : ""}`}>
      <span className="brand-mark-symbol" aria-hidden="true">f</span>
      <span>feyo</span><span className="sr-only"> home</span>
    </Link>
  );
}
