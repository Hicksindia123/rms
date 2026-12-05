import { ArrowRight, ShieldAlert } from 'lucide-react';
import { useCallback } from 'react';

import { Button, Callout } from '@/components/ui';
import { useAuth } from '@/features/auth/useAuth';
import { useApiQuery } from '@/hooks/useApiQuery';
import { apiRequest } from '@/lib/api/client';
import type { TodayAuditData } from './types';

interface BannerProps {
  onOpenAudit?: (() => void) | undefined;
}

export function AuditBanner({ onOpenAudit }: BannerProps) {
  const { status, me, can } = useAuth();
  const signedIn = status === 'signed-in';

  const isVerifier =
    Boolean(me?.profile.is_super_admin) ||
    Boolean(
      me?.roles.some((r) => r.code === 'INWARD_VERIFIER' || r.code === 'REPLACEMENT_MANAGER'),
    ) ||
    can('container_audit', 'edit');

  // Only query when the API will allow it (GET /container-audits/today needs container_audit.view);
  // otherwise every other role gets a 403 on My Work (P2-08 fix).
  if (!signedIn || !isVerifier || !can('container_audit', 'view')) {
    return null;
  }
  return <TodayAuditBanner onOpenAudit={onOpenAudit} />;
}

function TodayAuditBanner({ onOpenAudit }: BannerProps) {
  const fetcher = useCallback(() => {
    return apiRequest<TodayAuditData>('/container-audits/today');
  }, []);

  const { data } = useApiQuery<TodayAuditData>(fetcher);

  // Data not loaded, or already confirmed -> do not show banner
  if (!data || data.day.confirmed) {
    return null;
  }

  // DEC-79 §7: warning Callout (the old amber-500 heading failed contrast on the light canvas).
  return (
    <Callout
      role="alert"
      tone="warning"
      icon={<ShieldAlert size={20} aria-hidden="true" />}
      title="Daily DMT Container Audit Pending"
      actions={
        <Button
          variant="primary"
          size="sm"
          onClick={onOpenAudit}
          rightIcon={<ArrowRight size={16} aria-hidden="true" />}
        >
          Open Daily Register
        </Button>
      }
    >
      All active DMT containers must be counted and checked on a daily basis, with sellable
      packaging separated. Today&apos;s audit has not been confirmed yet.
    </Callout>
  );
}
