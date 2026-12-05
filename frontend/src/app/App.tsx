import { DialogProvider, ToastProvider } from '@/components/ui';
import { AuthProvider } from '@/features/auth/AuthContext';
import { Shell } from '@/app/Shell';

export function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        {/* DEC-79: useConfirm / usePrompt (replace window.confirm / prompt) */}
        <DialogProvider>
          <Shell />
        </DialogProvider>
      </ToastProvider>
    </AuthProvider>
  );
}
