import { Check, Copy } from 'lucide-react';
import { useMemo, useState } from 'react';
import { generateQrMatrix } from '../../lib/qr-code';
import { Button } from '../ui/Button';

export interface QrCodeCardProps {
  readonly url: string;
  readonly matchId: string;
  readonly size?: 'md' | 'lg';
}

export function QrCodeCard({ url, matchId, size = 'md' }: QrCodeCardProps) {
  const [copied, setCopied] = useState(false);

  const matrix = useMemo(() => {
    try {
      return generateQrMatrix(url);
    } catch {
      return null;
    }
  }, [url]);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be unavailable in non-HTTPS contexts.
    }
  };

  const qrDimension = size === 'lg' ? 236 : 164;

  return (
    <div className="flex flex-col items-center gap-4 text-center">
      {matrix ? (
        <div className="rounded-2xl bg-white p-3.5 shadow-[0_18px_40px_-18px_rgba(0,0,0,0.75)]">
          <svg
            width={qrDimension}
            height={qrDimension}
            viewBox={`0 0 ${matrix.length + 2} ${matrix.length + 2}`}
            role="img"
            aria-label={`QR code to join match ${matchId}`}
            shapeRendering="crispEdges"
          >
            <rect width={matrix.length + 2} height={matrix.length + 2} fill="#ffffff" />
            {matrix.map((row, r) =>
              row.map((dark, c) =>
                dark ? (
                  <rect key={`${r}-${c}`} x={c + 1} y={r + 1} width={1} height={1} fill="#050814" />
                ) : null,
              ),
            )}
          </svg>
        </div>
      ) : null}

      <div className="space-y-1">
        <p className="text-xs font-medium text-slate-400">Match code</p>
        <p className="font-mono text-lg font-bold tracking-wider text-cyan-200 tabular-nums sm:text-xl">
          {matchId}
        </p>
      </div>

      <Button
        variant="secondary"
        size="sm"
        onClick={() => void copyLink()}
        leftIcon={copied ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
      >
        {copied ? 'Join link copied' : 'Copy student join link'}
      </Button>
    </div>
  );
}
