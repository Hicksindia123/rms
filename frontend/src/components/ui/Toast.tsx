import React, { useState, useCallback, useEffect } from 'react';
import { CheckCircle2, AlertTriangle, AlertCircle, Info, X, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  TOAST_DISMISS_EVENT,
  ToastContext,
  setGlobalToastHandler,
  type ToastItem,
  type ToastOptions,
} from './toast-api';

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const addToast = useCallback((options: ToastOptions): string => {
    const id =
      options.id || `toast-${String(Date.now())}-${Math.random().toString(36).slice(2, 7)}`;
    const newToast: ToastItem = {
      id,
      title: options.title,
      ...(options.description !== undefined ? { description: options.description } : {}),
      type: options.type || 'info',
      duration: options.duration ?? (options.type === 'error' ? 6000 : 4000),
    };

    setToasts((prev) => {
      const filtered = prev.filter((t) => t.id !== id);
      return [...filtered, newToast];
    });

    return id;
  }, []);

  useEffect(() => {
    setGlobalToastHandler(addToast);
    const handleDismiss = (e: Event) => {
      const customEvent = e as CustomEvent<{ id: string } | null>;
      if (customEvent.detail?.id) {
        removeToast(customEvent.detail.id);
      }
    };
    window.addEventListener(TOAST_DISMISS_EVENT, handleDismiss);
    return () => {
      setGlobalToastHandler(null);
      window.removeEventListener(TOAST_DISMISS_EVENT, handleDismiss);
    };
  }, [addToast, removeToast]);

  return (
    <ToastContext.Provider value={{ toasts, addToast, removeToast }}>
      {children}
      <ToasterContainer toasts={toasts} onDismiss={removeToast} />
    </ToastContext.Provider>
  );
};

const ToasterContainer: React.FC<{
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;

  return (
    <div
      role="region"
      aria-label="Notifications"
      // DEC-79: top-right on desktop, top-centre on phones (clear of the bottom navigation).
      className="fixed top-3 left-1/2 -translate-x-1/2 sm:left-auto sm:right-4 sm:top-[4.5rem] sm:translate-x-0 z-[9999] flex flex-col gap-2 w-[calc(100vw-1.5rem)] max-w-sm pointer-events-none"
    >
      {toasts.map((item) => (
        <ToastCard
          key={item.id}
          item={item}
          onDismiss={() => {
            onDismiss(item.id);
          }}
        />
      ))}
    </div>
  );
};

const ToastCard: React.FC<{
  item: ToastItem;
  onDismiss: () => void;
}> = ({ item, onDismiss }) => {
  useEffect(() => {
    if (item.type === 'loading' || item.duration === 0) return;
    const timer = setTimeout(() => {
      onDismiss();
    }, item.duration);
    return () => {
      clearTimeout(timer);
    };
  }, [item, onDismiss]);

  const icons = {
    success: <CheckCircle2 className="w-5 h-5 text-success flex-shrink-0" aria-hidden="true" />,
    error: <AlertCircle className="w-5 h-5 text-danger flex-shrink-0" aria-hidden="true" />,
    warning: <AlertTriangle className="w-5 h-5 text-warning flex-shrink-0" aria-hidden="true" />,
    info: <Info className="w-5 h-5 text-brand-600 flex-shrink-0" aria-hidden="true" />,
    loading: (
      <Loader2
        className="w-5 h-5 text-brand-600 animate-spin flex-shrink-0 motion-reduce:animate-none"
        aria-hidden="true"
      />
    ),
  };

  const borders = {
    success: 'border-l-success',
    error: 'border-l-danger',
    warning: 'border-l-warning',
    info: 'border-l-brand-600',
    loading: 'border-l-brand-600',
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'pointer-events-auto flex items-start gap-3 p-3.5 rounded-card border border-border border-l-4 bg-surface/95 backdrop-blur shadow-elev-lg animate-fade-up motion-reduce:animate-none',
        borders[item.type],
      )}
    >
      {icons[item.type]}
      <div className="flex-1 min-w-0 pt-0.5">
        <p className="m-0 text-sm font-semibold text-ink-950 leading-tight">{item.title}</p>
        {item.description && (
          <p className="m-0 text-xs text-foreground-muted mt-1 leading-normal break-words">
            {item.description}
          </p>
        )}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Close notification"
        className="text-ink-400 hover:text-ink-800 hover:bg-raised rounded-input transition-colors -mr-1.5 -mt-1.5 grid h-8 w-8 place-items-center pointer-coarse:h-11 pointer-coarse:w-11 focus-visible:shadow-focus focus-visible:outline-none"
      >
        <X size={15} aria-hidden="true" />
      </button>
    </div>
  );
};
