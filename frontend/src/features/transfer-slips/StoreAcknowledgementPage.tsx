/**
 * Phase P6 (DEC-66): "Acknowledge Transfer Slips" for the Intermediate Store users. The API returns
 * only the slips of the store(s) whose role the user holds; the list opens on the slips still
 * waiting for acknowledgement. A slip opens the slip view, where the store acknowledges it in full
 * or reports a discrepancy.
 */
import React, { useState } from 'react';
import { ClipboardCheck, RefreshCw } from 'lucide-react';

import { Button } from '@/components/ui';
import { PageHeader, QueueLayout } from '@/components/erp';

import { SlipsTab } from './TransferSlipsPage';

interface Props {
  onOpenSlip: (id: string) => void;
}

export const StoreAcknowledgementPage: React.FC<Props> = ({ onOpenSlip }) => {
  const [key, setKey] = useState(0);
  return (
    <QueueLayout
      testId="store-ack-page"
      header={
        <PageHeader
          title="Acknowledge Transfer Slips"
          icon={<ClipboardCheck size={20} />}
          subtitle="Transfer slips sent to your Intermediate Store. Open one, check the goods and acknowledge receipt."
          actions={
            <Button
              type="button"
              variant="outline"
              leftIcon={<RefreshCw size={16} aria-hidden="true" />}
              onClick={() => {
                setKey((k) => k + 1);
              }}
            >
              Refresh
            </Button>
          }
        />
      }
    >
      <SlipsTab key={key} onOpenSlip={onOpenSlip} initialStatus="GENERATED" />
    </QueueLayout>
  );
};
