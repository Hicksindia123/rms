import React from 'react';
import { AlertOctagon, ShieldAlert } from 'lucide-react';
import { Callout } from '@/components/ui';
import { cn } from '@/lib/utils';

interface HazardBannerProps {
  hazardQty?: number;
  message?: string;
  className?: string;
}

/** Mercury hazard alert (G-xx hazard quarantine): danger Callout, role="alert" kept. */
export const HazardBanner: React.FC<HazardBannerProps> = ({ hazardQty, message, className }) => {
  return (
    <Callout
      tone="danger"
      role="alert"
      className={cn('border-2 shadow-xs', className)}
      icon={<AlertOctagon size={24} className="text-danger" aria-hidden="true" />}
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-extrabold tracking-wide">
            MERCURY HAZARD — QUARANTINE PROTOCOL ACTIVATED
          </span>
          {hazardQty !== undefined && hazardQty > 0 && (
            <span className="rounded-full bg-danger px-2 py-0.5 text-xs font-bold text-primary-foreground">
              {hazardQty} {hazardQty === 1 ? 'piece' : 'pieces'}
            </span>
          )}
        </span>
      }
    >
      <p className="m-0 leading-snug">
        {message ||
          'Item will be segregated and locked into HAZARD_QUARANTINE. Safety team & RM will be alerted immediately. Downstream operational flow to functional stores is strictly blocked.'}
      </p>
      <p className="m-0 mt-1 flex items-center gap-1.5 text-xs font-semibold">
        <ShieldAlert size={14} aria-hidden="true" />
        <span>Non-bypassable Safety Guard Active</span>
      </p>
    </Callout>
  );
};
